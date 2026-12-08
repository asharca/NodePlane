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
	Config       map[string]any
	SubName      string
	RawName      string
	TaggedName   string
	Country      string
	SpeedKbps    int
	LatencyMs    int
	HasLatency   bool
	Alive        bool
	Platforms    map[string]PlatformOutcome
	UnlockedKeys []string
	Score        float64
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
func nodeIdentityKey(alias string) string {
	return "CASE WHEN COALESCE(" + alias + ".node_config->>'server','') <> '' " +
		"THEN (" + alias + ".node_config->>'server') || ':' || COALESCE(" + alias + ".node_config->>'port','') " +
		"ELSE " + alias + ".node_name END"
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
	if !alive {
		return -1
	}
	speedScore := math.Log10(float64(max(speedKbps, 1))+10.0) * 25.0
	latencyScore := 10.0
	if hasLatency && latencyMs > 0 {
		latencyScore = math.Max(0, 45.0-float64(latencyMs)/40.0)
	}
	unlockScore := float64(min(unlockedCount, 12)) * 3.0
	return speedScore + latencyScore + unlockScore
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
		WITH latest_platform_kv AS (
			SELECT DISTINCT ON (` + key2 + `, kv.key) ` + key2 + ` AS node_key, kv.key AS key, kv.value AS value
			FROM check_results cr2
			JOIN check_jobs cj2 ON cj2.id = cr2.job_id
			CROSS JOIN LATERAL jsonb_each(cr2.platforms) AS kv(key, value)
			WHERE cj2.subscription_id = $2 AND cr2.platforms IS NOT NULL AND cr2.platforms <> '{}'::jsonb
			ORDER BY ` + key2 + `, kv.key, cr2.checked_at DESC
		),
		merged_platforms AS (
			SELECT node_key, jsonb_object_agg(key, value) AS platforms
			FROM latest_platform_kv
			GROUP BY node_key
		),
		r AS (
			SELECT COALESCE(n.config, cr.node_config) AS config,
			       COALESCE(n.name, cr.node_name) AS node_name,
			       cr.alive,
			       CASE WHEN cr.country <> '' THEN cr.country
			            ELSE COALESCE((
			                SELECT cr2.country FROM check_results cr2
			                JOIN check_jobs cj2 ON cj2.id = cr2.job_id
			                WHERE ` + key2 + ` = ` + key + ` AND cj2.subscription_id = $2 AND cr2.country <> ''
			                ORDER BY cr2.checked_at DESC LIMIT 1
			            ), '')
			       END AS country,
			       COALESCE(mp.platforms, cr.platforms, '{}'::jsonb) AS platforms,
			       CASE WHEN cr.speed_kbps > 0 THEN cr.speed_kbps
			            ELSE COALESCE((
			                SELECT cr2.speed_kbps FROM check_results cr2
			                JOIN check_jobs cj2 ON cj2.id = cr2.job_id
			                WHERE ` + key2 + ` = ` + key + ` AND cj2.subscription_id = $2 AND cr2.speed_kbps > 0
			                ORDER BY cr2.checked_at DESC LIMIT 1
			            ), 0)
			       END AS speed_kbps,
			       cr.latency_ms
			FROM check_results cr
			LEFT JOIN nodes n ON n.id = cr.node_id
			LEFT JOIN merged_platforms mp ON mp.node_key = ` + key + `
			WHERE cr.job_id = $1 AND ` + aliveClause + `COALESCE(n.enabled, true) = true
		)
		SELECT config, node_name, alive, country, platforms, speed_kbps, latency_ms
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
			configJSON    []byte
			name          string
			alive         bool
			country       string
			platformsJSON []byte
			speedKbps     int
			latencyMs     sql.NullInt64
		)
		if err := rows.Scan(&configJSON, &name, &alive, &country, &platformsJSON, &speedKbps, &latencyMs); err != nil {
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
		out = append(out, exportedNode{
			Config:       nodeCfg,
			SubName:      subNamePrefix,
			RawName:      name,
			TaggedName:   fullName,
			Country:      strings.ToUpper(strings.TrimSpace(country)),
			SpeedKbps:    speedKbps,
			LatencyMs:    lat,
			HasLatency:   latencyMs.Valid,
			Alive:        alive,
			Platforms:    platforms,
			UnlockedKeys: unlockedKeys,
			Score:        computeNodeScore(speedKbps, lat, latencyMs.Valid, alive, len(unlockedKeys)),
		})
	}

	return out, nil
}

func applyExportFilter(nodes []exportedNode, filter ExportFilter) []map[string]any {
	matched := applyExportFilterNodes(nodes, filter)
	out := make([]map[string]any, len(matched))
	for i, n := range matched {
		out[i] = n.Config
	}
	return out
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

	// 1. Structural filtering (subscription inclusions/exclusions + name regex).
	structural := make([]exportedNode, 0, len(nodes))
	for _, n := range nodes {
		subLower := strings.ToLower(n.SubName)
		if len(filter.IncludeSubs) > 0 && !slices.Contains(filter.IncludeSubs, subLower) {
			continue
		}
		if len(filter.ExcludeSubs) > 0 && slices.Contains(filter.ExcludeSubs, subLower) {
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
		filter.Sort == "score"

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
		if len(filter.Platforms) > 0 && !hasAllPlatforms(n.Platforms, filter.Platforms) {
			continue
		}
		matched = append(matched, n)
	}

	capN := filter.Top
	if len(matched) == 0 && filter.FallbackTop > 0 {
		matched = append(matched, pool...)
		capN = filter.FallbackTop
	}

	if filter.Sort != "" {
		sortExportedNodes(matched, filter.Sort)
	}
	if capN > 0 && len(matched) > capN {
		matched = matched[:capN]
	}

	return matched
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
	sort.SliceStable(nodes, func(i, j int) bool {
		a, b := nodes[i], nodes[j]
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
