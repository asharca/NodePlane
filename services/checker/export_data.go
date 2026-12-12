package checker

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	settingssvc "subs-check-re/services/settings"
	subsvc "subs-check-re/services/subscription"
)

// exportPrefs are the per-subscription export options resolved from the
// subscription record.
type exportPrefs struct {
	IncludeDead bool
	Sort        string // "speed_desc" | "latency_asc"
}

type exportedNode struct {
	Config          map[string]any
	SubName         string
	RawName         string
	TaggedName      string
	Country         string
	IP              string
	HasIPPurity     bool
	IPHosting       bool
	IPProxy         bool
	IPISP           string
	SpeedKbps       int
	UploadSpeedKbps int
	LatencyMs       int
	JitterMs        int
	PacketLossPct   int
	UptimeRatio     float64
	HasLatency      bool
	Alive           bool
	Platforms       map[string]PlatformOutcome
	UnlockedKeys    []string
	Score           float64
	AICleanScore    float64
}

var infoNodeNameRe = regexp.MustCompile(`(?i)(用户ID|套餐过期|剩余流量|流量重置|上次更新|联系客服|官网|查看公告|回家页|到期时间|过期时间|重置时间|最新网址|官方网址|电报群|官方群|失联|公告)`)

func isInfoNodeName(name string) bool {
	return infoNodeNameRe.MatchString(name)
}

func orderClause(s string) string {
	if s == "latency_asc" {
		return "latency_ms ASC NULLS LAST, speed_kbps DESC NULLS LAST"
	}
	return "speed_kbps DESC NULLS LAST, latency_ms ASC NULLS LAST"
}

// nodeIdentityKey returns a SQL expression yielding a stable cross-job identity
// for the check_results row at the given alias. Real subscriptions embed live
// counters (remaining traffic, expiry) in node names, so the name changes on
// every fetch; matching on the connection endpoint (server:port from
// node_config) lets unmeasured dimensions inherit across renames of the same
// node. Falls back to node_name for legacy rows that have no node_config.
// alias is a hardcoded table alias ("cr"/"cr2"), never user input.
func identityKeyExpr(cfgExpr, fallbackNameExpr string) string {
	return "CASE WHEN COALESCE(" + cfgExpr + "->>'server','') <> '' " +
		"THEN (" + cfgExpr + "->>'server') || ':' || COALESCE(" + cfgExpr + "->>'port','') || " +
		"COALESCE('|' || NULLIF(CONCAT_WS('|', " +
		"NULLIF(COALESCE(" + cfgExpr + "->>'uuid', " + cfgExpr + "->>'password', ''), ''), " +
		"NULLIF(COALESCE(" + cfgExpr + "->>'sni', " + cfgExpr + "->>'servername', ''), ''), " +
		"NULLIF(COALESCE(" + cfgExpr + "->'ws-opts'->>'path', " + cfgExpr + "->'grpc-opts'->>'grpc-service-name', ''), ''), " +
		"NULLIF(COALESCE(" + cfgExpr + "->'ws-opts'->'headers'->>'Host', ''), '')), ''), '') " +
		"ELSE " + fallbackNameExpr + " END"
}

func nodeIdentityKey(alias string) string {
	return identityKeyExpr(alias+".node_config", alias+".node_name")
}

// taggedName appends country / platform / speed tags to a node name per cfg.
// Order: country, built-in platforms (cfg order), custom platforms (sorted by
// key), speed. A platform is tagged when its outcome is Unlocked.
func taggedName(name, country string, platforms map[string]PlatformOutcome, speedKbps int, cfg settingssvc.ExportTagConfig) string {
	tags := []string{}

	if cfg.ShowCountry && country != "" {
		tags = append(tags, country)
	}

	unlocked := func(key string) bool {
		o, ok := platforms[key]
		return ok && o.Unlocked
	}

	cfgByKey := map[string]settingssvc.PlatformTag{}
	for _, p := range cfg.Platforms {
		cfgByKey[p.Key] = p
	}

	for _, p := range cfg.Platforms {
		if !builtinKeys[p.Key] || !p.Enabled {
			continue
		}
		if p.Key == "youtube" {
			if unlocked("youtube_premium") {
				tags = append(tags, p.Label+"+")
			} else if unlocked("youtube") {
				tags = append(tags, p.Label)
			}
			continue
		}
		if unlocked(p.Key) {
			tags = append(tags, p.Label)
		}
	}

	keys := make([]string, 0, len(platforms))
	for k, o := range platforms {
		if o.Unlocked && !builtinKeys[k] {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	for _, k := range keys {
		if p, ok := cfgByKey[k]; ok {
			if !p.Enabled {
				continue
			}
			tags = append(tags, p.Label)
		} else {
			tags = append(tags, k)
		}
	}

	if cfg.ShowSpeed && speedKbps > 0 {
		if speedKbps >= 1024 {
			tags = append(tags, fmt.Sprintf("%.1fMB", float64(speedKbps)/1024))
		} else {
			tags = append(tags, fmt.Sprintf("%dKB", speedKbps))
		}
	}

	if len(tags) == 0 {
		return name
	}
	return name + "|" + strings.Join(tags, "|")
}

// computeNodeScore produces a composite quality score balancing download speed,
// latency, and unlocked streaming/AI platform breadth. Dead nodes score -1.
func computeNodeScore(speedKbps, latencyMs int, hasLatency, alive bool, unlockedCount int) float64 {
	return computeNodeScoreDetailed(speedKbps, 0, latencyMs, 0, 0, 1.0, hasLatency, alive, unlockedCount)
}

// computeNodeScoreDetailed scores a node using throughput (download + upload),
// steady-state latency, jitter, packet loss, historical uptime, and unlock breadth.
func computeNodeScoreDetailed(speedKbps, uploadSpeedKbps, latencyMs, jitterMs, packetLossPct int, uptimeRatio float64, hasLatency, alive bool, unlockedCount int) float64 {
	if !alive {
		return -1
	}
	speedScore := 0.0
	if speedKbps > 0 {
		speedScore = math.Log10(float64(speedKbps)+10.0) * 25.0
	}
	uploadScore := 0.0
	if uploadSpeedKbps > 0 {
		uploadScore = math.Min(18.0, math.Log10(float64(uploadSpeedKbps)+10.0)*5.0)
	}
	latencyScore := 10.0
	if hasLatency && latencyMs > 0 {
		latencyScore = math.Max(0, 45.0-float64(latencyMs)/20.0)
	}
	stabilityPenalty := 0.0
	if jitterMs > 30 {
		stabilityPenalty += math.Min(15.0, float64(jitterMs-30)/10.0)
	}
	if packetLossPct > 0 {
		stabilityPenalty += math.Min(35.0, float64(packetLossPct)*0.6)
	}
	if uptimeRatio > 0 && uptimeRatio < 1.0 {
		stabilityPenalty += (1.0 - uptimeRatio) * 30.0
	}
	unlockScore := float64(min(unlockedCount, 12)) * 3.0
	return speedScore + uploadScore + latencyScore + unlockScore - stabilityPenalty
}

// ipPurityRank ranks IP cleanliness for AI workloads:
// 3 = verified clean (non-hosting, non-proxy), 2 = datacenter/hosting,
// 1 = unknown (lookup failed / rate-limited), 0 = proxy-flagged.
// Keeping unknown below hosting prevents rate-limited/failed lookups from
// outranking properly classified datacenter nodes.
func ipPurityRank(hasIPPurity, ipHosting, ipProxy bool) int {
	if !hasIPPurity {
		return 1
	}
	if ipProxy {
		return 0
	}
	if ipHosting {
		return 2
	}
	return 3
}

// computeAICleanScore scores AI nodes with download speed first, balanced by
// latency, stability, AI unlock coverage, and a light IP purity tie-breaker
// (rather than letting IP purity override faster nodes).
func computeAICleanScore(speedKbps, latencyMs int, hasLatency, alive bool, platforms map[string]PlatformOutcome, unlockedCount int, hasIPPurity, ipHosting, ipProxy bool) float64 {
	return computeAICleanScoreDetailed(speedKbps, latencyMs, 0, 0, 1.0, hasLatency, alive, platforms, unlockedCount, hasIPPurity, ipHosting, ipProxy)
}

func computeAICleanScoreDetailed(speedKbps, latencyMs, jitterMs, packetLossPct int, uptimeRatio float64, hasLatency, alive bool, platforms map[string]PlatformOutcome, unlockedCount int, hasIPPurity, ipHosting, ipProxy bool) float64 {
	if !alive {
		return -1
	}
	speedScore := 0.0
	if speedKbps > 0 {
		speedScore = math.Log10(float64(speedKbps)+10.0) * 35.0
	}
	latencyScore := 10.0
	if hasLatency && latencyMs > 0 {
		latencyScore = math.Max(0, 45.0-float64(latencyMs)/25.0)
	}
	stabilityPenalty := 0.0
	if jitterMs > 30 {
		stabilityPenalty += math.Min(15.0, float64(jitterMs-30)/10.0)
	}
	if packetLossPct > 0 {
		stabilityPenalty += math.Min(40.0, float64(packetLossPct)*0.7)
	}
	if uptimeRatio > 0 && uptimeRatio < 1.0 {
		stabilityPenalty += (1.0 - uptimeRatio) * 35.0
	}
	unlockScore := float64(min(unlockedCount, 12)) * 2.0
	if o, ok := platforms["gemini"]; ok && o.Unlocked {
		unlockScore += 6.0
	}
	if o, ok := platforms["openai"]; ok && o.Unlocked {
		unlockScore += 5.0
	}
	if o, ok := platforms["youtube_premium"]; ok && o.Unlocked {
		unlockScore += 3.0
	}
	purityBonus := 0.0
	switch ipPurityRank(hasIPPurity, ipHosting, ipProxy) {
	case 3:
		purityBonus = 15.0
	case 2:
		purityBonus = 0.0
	case 1:
		purityBonus = -5.0
	case 0:
		purityBonus = -25.0
	}
	return speedScore + latencyScore + unlockScore + purityBonus - stabilityPenalty
}

// latestUsableProxies returns the alive, enabled nodes from the latest completed job
// for the given subscription, with names tagged (NF/GPT/CL/YT+...) and sorted by speed.
func latestUsableProxies(ctx context.Context, subscriptionID, userID string, cfg settingssvc.ExportTagConfig, prefs exportPrefs) ([]map[string]any, error) {
	return latestUsableProxiesFiltered(ctx, subscriptionID, userID, cfg, prefs, ExportFilter{})
}

func latestUsableProxiesFiltered(ctx context.Context, subscriptionID, userID string, cfg settingssvc.ExportTagConfig, prefs exportPrefs, filter ExportFilter) ([]map[string]any, error) {
	var jobID string
	if err := db.QueryRow(ctx, `
		SELECT id FROM check_jobs
		WHERE subscription_id=$1 AND user_id=$2 AND status='completed'
		ORDER BY created_at DESC LIMIT 1
	`, subscriptionID, userID).Scan(&jobID); err != nil {
		return nil, fmt.Errorf("no completed check found")
	}
	rows, err := loadJobNodeRows(ctx, jobID, subscriptionID, "", cfg, prefs)
	if err != nil {
		return nil, err
	}
	return applyExportFilter(rows, filter), nil
}

// latestUsableProxiesAcrossAllSubs aggregates alive nodes from the latest completed job
// of every subscription owned by the user; each node's name is prefixed with its
// subscription name so they remain disambiguated in clients.
func latestUsableProxiesAcrossAllSubs(ctx context.Context, userID string, cfg settingssvc.ExportTagConfig) ([]map[string]any, error) {
	return latestUsableProxiesAcrossAllSubsFiltered(ctx, userID, cfg, ExportFilter{})
}

func latestUsableProxiesAcrossAllSubsFiltered(ctx context.Context, userID string, cfg settingssvc.ExportTagConfig, filter ExportFilter) ([]map[string]any, error) {
	rows, err := loadLatestNodeRowsAcrossAllSubs(ctx, userID, cfg)
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return applyExportFilter(rows, filter), nil
}

func loadLatestNodeRowsAcrossAllSubs(ctx context.Context, userID string, cfg settingssvc.ExportTagConfig) ([]exportedNode, error) {
	rows, err := db.Query(ctx, `
		SELECT DISTINCT ON (subscription_id) id AS job_id, subscription_id
		FROM check_jobs
		WHERE user_id = $1 AND status = 'completed'
		ORDER BY subscription_id, created_at DESC
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	type jobSub struct{ jobID, subscriptionID string }
	var jobs []jobSub
	for rows.Next() {
		var js jobSub
		if rows.Scan(&js.jobID, &js.subscriptionID) == nil {
			jobs = append(jobs, js)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(jobs) == 0 {
		return nil, nil
	}

	var all []exportedNode
	for _, js := range jobs {
		sub, err := subsvc.GetSubscriptionByID(ctx, &subsvc.GetByIDParams{ID: js.subscriptionID})
		if err != nil || sub.Name == "" {
			continue
		}
		prefs := exportPrefs{IncludeDead: sub.ExportIncludeDead, Sort: sub.ExportSort}
		nodes, _ := loadJobNodeRows(ctx, js.jobID, js.subscriptionID, sub.Name, cfg, prefs)
		all = append(all, nodes...)
	}
	return all, nil
}

// loadJobProxies returns the node configs for the given job, tagged + sorted per prefs.
// If subNamePrefix is non-empty, each name is prefixed with "<subName>|" for cross-sub aggregation.
func loadJobProxies(ctx context.Context, jobID, subscriptionID, subNamePrefix string, cfg settingssvc.ExportTagConfig, prefs exportPrefs) ([]map[string]any, error) {
	rows, err := loadJobNodeRows(ctx, jobID, subscriptionID, subNamePrefix, cfg, prefs)
	if err != nil {
		return nil, err
	}
	out := make([]map[string]any, len(rows))
	for i, r := range rows {
		out[i] = r.Config
	}
	return out, nil
}

func loadJobNodeRows(ctx context.Context, jobID, subscriptionID, subNamePrefix string, cfg settingssvc.ExportTagConfig, prefs exportPrefs) ([]exportedNode, error) {
	aliveClause := "cr.alive = true AND "
	if prefs.IncludeDead {
		aliveClause = ""
	}
	key, key2 := nodeIdentityKey("cr"), nodeIdentityKey("cr2")
	query := `
		WITH hist AS (
			SELECT ` + key2 + ` AS node_key, cr2.alive, cr2.country, cr2.ip, cr2.ip_hosting, cr2.ip_proxy, cr2.ip_isp,
			       cr2.speed_kbps, cr2.upload_speed_kbps, cr2.platforms, cr2.checked_at
			FROM check_results cr2
			JOIN check_jobs cj2 ON cj2.id = cr2.job_id
			WHERE cj2.subscription_id = $2 AND cr2.checked_at >= NOW() - INTERVAL '7 days'
		),
		recent_ranked AS (
			SELECT node_key, alive,
			       ROW_NUMBER() OVER (PARTITION BY node_key ORDER BY checked_at DESC) AS rn
			FROM hist
		),
		node_uptime AS (
			SELECT node_key, AVG(CASE WHEN alive THEN 1.0 ELSE 0.0 END) AS uptime_ratio
			FROM recent_ranked
			WHERE rn <= 10
			GROUP BY node_key
		),
		latest_platform_kv AS (
			SELECT DISTINCT ON (node_key, kv.key) node_key, kv.key AS key, kv.value AS value
			FROM hist
			CROSS JOIN LATERAL jsonb_each(hist.platforms) AS kv(key, value)
			WHERE hist.platforms IS NOT NULL AND hist.platforms <> '{}'::jsonb
			ORDER BY node_key, kv.key, hist.checked_at DESC
		),
		merged_platforms AS (
			SELECT node_key, jsonb_object_agg(key, value) AS platforms
			FROM latest_platform_kv
			GROUP BY node_key
		),
		latest_country AS (
			SELECT DISTINCT ON (node_key) node_key, country
			FROM hist WHERE country <> ''
			ORDER BY node_key, checked_at DESC
		),
		latest_ip AS (
			SELECT DISTINCT ON (node_key) node_key, ip
			FROM hist WHERE ip <> ''
			ORDER BY node_key, checked_at DESC
		),
		latest_purity AS (
			SELECT DISTINCT ON (node_key) node_key, ip_hosting, ip_proxy, ip_isp
			FROM hist WHERE ip_hosting IS NOT NULL
			ORDER BY node_key, checked_at DESC
		),
		latest_speed AS (
			SELECT DISTINCT ON (node_key) node_key, speed_kbps
			FROM hist WHERE speed_kbps > 0
			ORDER BY node_key, checked_at DESC
		),
		latest_upload AS (
			SELECT DISTINCT ON (node_key) node_key, upload_speed_kbps
			FROM hist WHERE upload_speed_kbps > 0
			ORDER BY node_key, checked_at DESC
		),
		r AS (
			SELECT COALESCE(n.config, cr.node_config) AS config,
			       COALESCE(n.name, cr.node_name) AS node_name,
			       cr.alive,
			       CASE WHEN cr.country <> '' THEN cr.country ELSE COALESCE(lc.country, '') END AS country,
			       CASE WHEN cr.ip <> '' THEN cr.ip ELSE COALESCE(li.ip, '') END AS ip,
			       CASE WHEN cr.ip_hosting IS NOT NULL THEN cr.ip_hosting ELSE lp.ip_hosting END AS ip_hosting,
			       CASE WHEN cr.ip_proxy IS NOT NULL THEN cr.ip_proxy ELSE lp.ip_proxy END AS ip_proxy,
			       CASE WHEN cr.ip_isp <> '' THEN cr.ip_isp ELSE COALESCE(lp.ip_isp, '') END AS ip_isp,
			       COALESCE(mp.platforms, cr.platforms, '{}'::jsonb) AS platforms,
			       CASE WHEN cr.speed_tested THEN cr.speed_kbps
			            WHEN cr.speed_kbps > 0 THEN cr.speed_kbps
			            ELSE COALESCE(ls.speed_kbps, 0)
			       END AS speed_kbps,
			       CASE WHEN cr.upload_tested THEN cr.upload_speed_kbps
			            WHEN cr.upload_speed_kbps > 0 THEN cr.upload_speed_kbps
			            ELSE COALESCE(lu.upload_speed_kbps, 0)
			       END AS upload_speed_kbps,
			       cr.latency_ms,
			       COALESCE(cr.jitter_ms, 0) AS jitter_ms,
			       COALESCE(cr.packet_loss_pct, 0) AS packet_loss_pct,
			       COALESCE(nu.uptime_ratio, 1.0) AS uptime_ratio
			FROM check_results cr
			LEFT JOIN nodes n ON n.id = cr.node_id
			LEFT JOIN merged_platforms mp ON mp.node_key = ` + key + `
			LEFT JOIN latest_country lc ON lc.node_key = ` + key + `
			LEFT JOIN latest_ip li ON li.node_key = ` + key + `
			LEFT JOIN latest_purity lp ON lp.node_key = ` + key + `
			LEFT JOIN latest_speed ls ON ls.node_key = ` + key + `
			LEFT JOIN latest_upload lu ON lu.node_key = ` + key + `
			LEFT JOIN node_uptime nu ON nu.node_key = ` + key + `
			WHERE cr.job_id = $1 AND ` + aliveClause + `COALESCE(n.enabled, true) = true
		)
		SELECT config, node_name, alive, country, ip, ip_hosting, ip_proxy, ip_isp, platforms,
		       speed_kbps, upload_speed_kbps, latency_ms, jitter_ms, packet_loss_pct, uptime_ratio
		FROM r
		ORDER BY ` + orderClause(prefs.Sort)
	rows, err := db.Query(ctx, query, jobID, subscriptionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []exportedNode
	for rows.Next() {
		var (
			configJSON      []byte
			name            string
			alive           bool
			country         string
			ip              string
			ipHosting       sql.NullBool
			ipProxy         sql.NullBool
			ipISP           string
			platformsJSON   []byte
			speedKbps       int
			uploadSpeedKbps int
			latencyMs       sql.NullInt64
			jitterMs        int
			packetLossPct   int
			uptimeRatio     float64
		)
		if err := rows.Scan(
			&configJSON, &name, &alive, &country, &ip, &ipHosting, &ipProxy, &ipISP,
			&platformsJSON, &speedKbps, &uploadSpeedKbps, &latencyMs, &jitterMs, &packetLossPct, &uptimeRatio,
		); err != nil {
			continue
		}
		if len(configJSON) == 0 {
			continue
		}
		var nodeCfg map[string]any
		if json.Unmarshal(configJSON, &nodeCfg) != nil {
			continue
		}
		var platforms map[string]PlatformOutcome
		if len(platformsJSON) > 0 {
			_ = json.Unmarshal(platformsJSON, &platforms)
		}
		unlockedKeys := make([]string, 0, len(platforms))
		for k, v := range platforms {
			if v.Unlocked {
				unlockedKeys = append(unlockedKeys, k)
			}
		}
		sort.Strings(unlockedKeys)

		tagged := taggedName(name, country, platforms, speedKbps, cfg)
		fullName := tagged
		if subNamePrefix != "" {
			fullName = subNamePrefix + "|" + tagged
		}
		nodeCfg["name"] = fullName

		lat := 0
		if latencyMs.Valid {
			lat = int(latencyMs.Int64)
		}
		hasPurity := ipHosting.Valid && ipProxy.Valid
		out = append(out, exportedNode{
			Config:          nodeCfg,
			SubName:         subNamePrefix,
			RawName:         name,
			TaggedName:      fullName,
			Country:         strings.ToUpper(strings.TrimSpace(country)),
			IP:              strings.TrimSpace(ip),
			HasIPPurity:     hasPurity,
			IPHosting:       ipHosting.Valid && ipHosting.Bool,
			IPProxy:         ipProxy.Valid && ipProxy.Bool,
			IPISP:           strings.TrimSpace(ipISP),
			SpeedKbps:       speedKbps,
			UploadSpeedKbps: uploadSpeedKbps,
			LatencyMs:       lat,
			JitterMs:        jitterMs,
			PacketLossPct:   packetLossPct,
			UptimeRatio:     uptimeRatio,
			HasLatency:      latencyMs.Valid,
			Alive:           alive,
			Platforms:       platforms,
			UnlockedKeys:    unlockedKeys,
			Score:           computeNodeScoreDetailed(speedKbps, uploadSpeedKbps, lat, jitterMs, packetLossPct, uptimeRatio, latencyMs.Valid, alive, len(unlockedKeys)),
			AICleanScore:    computeAICleanScoreDetailed(speedKbps, lat, jitterMs, packetLossPct, uptimeRatio, latencyMs.Valid, alive, platforms, len(unlockedKeys), hasPurity, ipHosting.Valid && ipHosting.Bool, ipProxy.Valid && ipProxy.Bool),
		})
	}

	return out, nil
}

func applyExportFilter(nodes []exportedNode, filter ExportFilter) []map[string]any {
	matched := applyExportFilterNodes(nodes, filter)
	out := make([]map[string]any, len(matched))
	seenNames := make(map[string]int, len(matched))
	for i, n := range matched {
		if !filter.StableName {
			out[i] = n.Config
			continue
		}
		cloned := make(map[string]any, len(n.Config))
		for k, v := range n.Config {
			cloned[k] = v
		}
		base := stableExportNodeName(n)
		seenNames[base]++
		if seenNames[base] > 1 {
			cloned["name"] = fmt.Sprintf("%s #%d", base, seenNames[base])
		} else {
			cloned["name"] = base
		}
		out[i] = cloned
	}
	return out
}

func stableExportNodeName(n exportedNode) string {
	raw := strings.TrimSpace(n.RawName)
	if raw == "" {
		raw = strings.TrimSpace(n.TaggedName)
	}
	if sub := strings.TrimSpace(n.SubName); sub != "" {
		return sub + "|" + raw
	}
	return raw
}

func applyExportFilterNodes(nodes []exportedNode, filter ExportFilter) []exportedNode {
	if !filter.active() {
		out := make([]exportedNode, len(nodes))
		copy(out, nodes)
		return out
	}

	if filter.ExcludeName != "" && filter.excludeRe == nil {
		if re, err := regexp.Compile(filter.ExcludeName); err == nil {
			filter.excludeRe = re
		}
	}

	// 1. Structural filtering (subscription inclusions/exclusions + name regex + info placeholders).
	structural := make([]exportedNode, 0, len(nodes))
	for _, n := range nodes {
		subLower := strings.ToLower(n.SubName)
		if len(filter.IncludeSubs) > 0 && !slices.Contains(filter.IncludeSubs, subLower) {
			continue
		}
		if len(filter.ExcludeSubs) > 0 && slices.Contains(filter.ExcludeSubs, subLower) {
			continue
		}
		if filter.ExcludeInfo && (isInfoNodeName(n.RawName) || isInfoNodeName(n.TaggedName)) {
			continue
		}
		if filter.excludeRe != nil && (filter.excludeRe.MatchString(n.TaggedName) || filter.excludeRe.MatchString(n.RawName)) {
			continue
		}
		structural = append(structural, n)
	}

	// Quality-gating filters always require alive nodes.
	hasQualityGate := filter.Top > 0 || filter.FallbackTop > 0 ||
		filter.MinSpeedKbps > 0 || filter.MaxLatencyMs > 0 ||
		len(filter.Platforms) > 0 || len(filter.Countries) > 0 ||
		len(filter.ExcludeCountries) > 0 || len(filter.PreferCountries) > 0 ||
		filter.CleanIP || filter.PerSubMax > 0 || filter.PerCountryMax > 0 || filter.PerServerMax > 0 ||
		filter.Sort == "score" || filter.Sort == "ai_clean"

	pool := structural
	if hasQualityGate {
		aliveOnly := make([]exportedNode, 0, len(structural))
		for _, n := range structural {
			if n.Alive {
				aliveOnly = append(aliveOnly, n)
			}
		}
		pool = aliveOnly
	}

	// 2. Strict quality predicates.
	matched := make([]exportedNode, 0, len(pool))
	for _, n := range pool {
		if filter.MinSpeedKbps > 0 && n.SpeedKbps < filter.MinSpeedKbps {
			continue
		}
		if filter.MaxLatencyMs > 0 && (!n.HasLatency || n.LatencyMs <= 0 || n.LatencyMs > filter.MaxLatencyMs) {
			continue
		}
		if len(filter.Countries) > 0 && !slices.Contains(filter.Countries, n.Country) {
			continue
		}
		if len(filter.ExcludeCountries) > 0 && n.Country != "" && slices.Contains(filter.ExcludeCountries, n.Country) {
			continue
		}
		if len(filter.Platforms) > 0 && !hasAllPlatforms(n.Platforms, filter.Platforms) {
			continue
		}
		if filter.CleanIP && (!n.HasIPPurity || n.IPHosting || n.IPProxy) {
			continue
		}
		matched = append(matched, n)
	}

	capN := filter.Top
	if len(matched) == 0 && filter.FallbackTop > 0 {
		// Tier 1a fallback: when countries is requested, first try keeping both
		// countries and platforms/exclude_countries while relaxing clean_ip/speed/latency.
		if len(filter.Countries) > 0 {
			for _, n := range pool {
				if !slices.Contains(filter.Countries, n.Country) {
					continue
				}
				if len(filter.ExcludeCountries) > 0 && n.Country != "" && slices.Contains(filter.ExcludeCountries, n.Country) {
					continue
				}
				if len(filter.Platforms) > 0 && !hasAllPlatforms(n.Platforms, filter.Platforms) {
					continue
				}
				matched = append(matched, n)
			}
		}
		// Tier 1b fallback: relax countries as well, but keep platform unlock
		// requirements and excluded countries so blocked regions never leak.
		if len(matched) == 0 && (len(filter.Platforms) > 0 || len(filter.ExcludeCountries) > 0) {
			for _, n := range pool {
				if len(filter.ExcludeCountries) > 0 && n.Country != "" && slices.Contains(filter.ExcludeCountries, n.Country) {
					continue
				}
				if len(filter.Platforms) > 0 && !hasAllPlatforms(n.Platforms, filter.Platforms) {
					continue
				}
				matched = append(matched, n)
			}
		}
		// Tier 2 fallback: only if Tier 1 is empty, fall back to all alive structural nodes.
		if len(matched) == 0 {
			matched = append(matched, pool...)
		}
		capN = filter.FallbackTop
	}

	if filter.Sort != "" || len(filter.PreferCountries) > 0 {
		sortExportedNodesWithPrefs(matched, filter.Sort, filter.PreferCountries)
	}

	if filter.DedupIP {
		seen := make(map[string]struct{}, len(matched))
		deduped := make([]exportedNode, 0, len(matched))
		for _, n := range matched {
			key := nodeDedupKey(n)
			if _, dup := seen[key]; dup {
				continue
			}
			seen[key] = struct{}{}
			deduped = append(deduped, n)
		}
		matched = deduped
	}

	if filter.PerSubMax > 0 || filter.PerCountryMax > 0 || filter.PerServerMax > 0 {
		subCount := make(map[string]int)
		countryCount := make(map[string]int)
		serverCount := make(map[string]int)
		diverse := make([]exportedNode, 0, len(matched))
		for _, n := range matched {
			subKey := strings.ToLower(strings.TrimSpace(n.SubName))
			if filter.PerSubMax > 0 && subKey != "" && subCount[subKey] >= filter.PerSubMax {
				continue
			}
			countryKey := strings.ToUpper(strings.TrimSpace(n.Country))
			if filter.PerCountryMax > 0 && countryKey != "" && countryCount[countryKey] >= filter.PerCountryMax {
				continue
			}
			serverKey := nodeServerKey(n)
			if filter.PerServerMax > 0 && serverKey != "" && serverCount[serverKey] >= filter.PerServerMax {
				continue
			}
			if subKey != "" {
				subCount[subKey]++
			}
			if countryKey != "" {
				countryCount[countryKey]++
			}
			if serverKey != "" {
				serverCount[serverKey]++
			}
			diverse = append(diverse, n)
			if capN > 0 && len(diverse) >= capN {
				break
			}
		}
		matched = diverse
	}
	if filter.StickyHead && len(matched) > 1 {
		matched = applyStickyHead(matched, filter)
	}

	if capN > 0 && len(matched) > capN {
		matched = matched[:capN]
	}

	return matched
}

type stickyHeadRecord struct {
	key      string
	pinnedAt time.Time
}

var (
	stickyHeadMu       sync.Mutex
	stickyHeadByFilter = map[string]stickyHeadRecord{}
	stickyHeadNowFn    = time.Now
)

const stickyHeadCooldown = 10 * time.Minute

func stickyHeadFilterKey(f ExportFilter) string {
	return strings.Join([]string{
		f.Sort,
		strings.Join(f.Platforms, ","),
		strings.Join(f.Countries, ","),
		strings.Join(f.ExcludeCountries, ","),
		strings.Join(f.PreferCountries, ","),
		fmt.Sprintf("clean=%v", f.CleanIP),
	}, "|")
}

// applyStickyHead keeps the previously exported #1 node at index 0 across
// refreshes as long as it remains alive in the filtered pool and has not
// severely degraded relative to the new #1, preventing Mihomo native fallback
// from drifting exit IPs on minor speed/latency fluctuations.
func applyStickyHead(matched []exportedNode, f ExportFilter) []exportedNode {
	fkey := stickyHeadFilterKey(f)
	now := stickyHeadNowFn()
	top := matched[0]
	topKey := nodeDedupKey(top)

	stickyHeadMu.Lock()
	defer stickyHeadMu.Unlock()

	rec, ok := stickyHeadByFilter[fkey]
	if !ok || rec.key == "" || rec.key == topKey {
		stickyHeadByFilter[fkey] = stickyHeadRecord{key: topKey, pinnedAt: now}
		return matched
	}

	pinnedIdx := -1
	for i, n := range matched {
		if n.Alive && nodeDedupKey(n) == rec.key {
			pinnedIdx = i
			break
		}
	}
	if pinnedIdx <= 0 {
		stickyHeadByFilter[fkey] = stickyHeadRecord{key: topKey, pinnedAt: now}
		return matched
	}

	cur := matched[pinnedIdx]
	inCooldown := now.Sub(rec.pinnedAt) < stickyHeadCooldown
	latDegraded := cur.LatencyMs >= 1000 && top.LatencyMs > 0 &&
		cur.LatencyMs-top.LatencyMs >= 350 &&
		float64(cur.LatencyMs) >= float64(top.LatencyMs)*1.5
	speedDegraded := top.SpeedKbps >= cur.SpeedKbps*2 && top.SpeedKbps-cur.SpeedKbps >= 500

	if !inCooldown && (latDegraded || speedDegraded) {
		stickyHeadByFilter[fkey] = stickyHeadRecord{key: topKey, pinnedAt: now}
		return matched
	}

	out := make([]exportedNode, 0, len(matched))
	out = append(out, cur)
	out = append(out, matched[:pinnedIdx]...)
	out = append(out, matched[pinnedIdx+1:]...)
	return out
}

func nodeServerKey(n exportedNode) string {
	if n.Config == nil {
		return ""
	}
	srv, _ := n.Config["server"].(string)
	return strings.ToLower(strings.TrimSpace(srv))
}

func nodeDedupKey(n exportedNode) string {
	if ip := strings.TrimSpace(n.IP); ip != "" {
		return "ip:" + ip
	}
	if n.Config != nil {
		if srv, _ := n.Config["server"].(string); strings.TrimSpace(srv) != "" {
			return fmt.Sprintf("ep:%s:%d", strings.ToLower(strings.TrimSpace(srv)), proxyPort(n.Config))
		}
	}
	return "name:" + n.TaggedName
}

func preferCountryRank(country string, prefer []string) int {
	if len(prefer) == 0 {
		return 0
	}
	c := strings.ToUpper(strings.TrimSpace(country))
	for i, p := range prefer {
		if c == p {
			return i
		}
	}
	return len(prefer)
}

func hasAllPlatforms(platforms map[string]PlatformOutcome, required []string) bool {
	for _, key := range required {
		o, ok := platforms[key]
		if !ok || !o.Unlocked {
			return false
		}
	}
	return true
}

func sortExportedNodes(nodes []exportedNode, mode string) {
	sortExportedNodesWithPrefs(nodes, mode, nil)
}

func sortExportedNodesWithPrefs(nodes []exportedNode, mode string, preferCountries []string) {
	sort.SliceStable(nodes, func(i, j int) bool {
		a, b := nodes[i], nodes[j]
		if mode == "ai_clean" {
			if len(preferCountries) > 0 {
				ra := preferCountryRank(a.Country, preferCountries)
				rb := preferCountryRank(b.Country, preferCountries)
				if ra != rb {
					return ra < rb
				}
			}
			if a.SpeedKbps != b.SpeedKbps {
				return a.SpeedKbps > b.SpeedKbps
			}
			sa, sb := a.AICleanScore, b.AICleanScore
			if sa == 0 && a.Alive {
				sa = computeAICleanScore(a.SpeedKbps, a.LatencyMs, a.HasLatency, a.Alive, a.Platforms, len(a.UnlockedKeys), a.HasIPPurity, a.IPHosting, a.IPProxy)
			}
			if sb == 0 && b.Alive {
				sb = computeAICleanScore(b.SpeedKbps, b.LatencyMs, b.HasLatency, b.Alive, b.Platforms, len(b.UnlockedKeys), b.HasIPPurity, b.IPHosting, b.IPProxy)
			}
			if sa != sb {
				return sa > sb
			}
			return compareLatencyAsc(a, b)
		}
		if len(preferCountries) > 0 {
			ra := preferCountryRank(a.Country, preferCountries)
			rb := preferCountryRank(b.Country, preferCountries)
			if ra != rb {
				return ra < rb
			}
		}

		switch mode {
		case "score":
			if a.Score != b.Score {
				return a.Score > b.Score
			}
			return a.SpeedKbps > b.SpeedKbps
		case "speed_desc":
			if a.SpeedKbps != b.SpeedKbps {
				return a.SpeedKbps > b.SpeedKbps
			}
			return compareLatencyAsc(a, b)
		case "latency_asc":
			if a.HasLatency != b.HasLatency {
				return a.HasLatency
			}
			if a.LatencyMs != b.LatencyMs {
				return a.LatencyMs < b.LatencyMs
			}
			return a.SpeedKbps > b.SpeedKbps
		default:
			return false
		}
	})
}

func compareLatencyAsc(a, b exportedNode) bool {
	if a.HasLatency != b.HasLatency {
		return a.HasLatency
	}
	return a.LatencyMs < b.LatencyMs
}

// latestServerAddresses returns the distinct server hostnames/IPs of enabled nodes
// for the subscription (or all subscriptions when subscriptionID == "all").
// notFound is true when the subscription does not belong to the user.
func latestServerAddresses(ctx context.Context, subscriptionID, userID string) (servers []string, notFound bool, err error) {
	if subscriptionID == "all" {
		rows, qErr := db.Query(ctx, `
			SELECT DISTINCT n.server
			FROM nodes n
			INNER JOIN (
				SELECT DISTINCT subscription_id FROM check_jobs WHERE user_id = $1
			) owned ON owned.subscription_id = n.subscription_id
			WHERE n.server != '' AND n.enabled = true
			ORDER BY n.server
		`, userID)
		if qErr != nil {
			return nil, false, qErr
		}
		defer rows.Close()
		for rows.Next() {
			var s string
			if rows.Scan(&s) == nil && s != "" {
				servers = append(servers, s)
			}
		}
		return servers, false, rows.Err()
	}

	var count int
	if scanErr := db.QueryRow(ctx,
		`SELECT COUNT(*) FROM check_jobs WHERE subscription_id=$1 AND user_id=$2`,
		subscriptionID, userID).Scan(&count); scanErr != nil || count == 0 {
		return nil, true, nil
	}

	rows, qErr := db.Query(ctx, `
		SELECT DISTINCT server FROM nodes
		WHERE subscription_id = $1 AND server != '' AND enabled = true
		ORDER BY server
	`, subscriptionID)
	if qErr != nil {
		return nil, false, qErr
	}
	defer rows.Close()
	for rows.Next() {
		var s string
		if rows.Scan(&s) == nil && s != "" {
			servers = append(servers, s)
		}
	}
	return servers, false, rows.Err()
}

// logExport records an export request (best effort — failures are silent).
func logExport(ctx context.Context, subscriptionID, userID, ip string) {
	_, _ = db.Exec(ctx, `
		INSERT INTO export_logs (id, subscription_id, user_id, ip, requested_at)
		VALUES ($1, $2, $3, $4, $5)
	`, uuid.New().String(), subscriptionID, userID, ip, time.Now())
}
