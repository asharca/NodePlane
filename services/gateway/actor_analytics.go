package gateway

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"encore.dev/beta/errs"
	"encore.dev/rlog"
)

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ActorKind string

const (
	ActorKindLAN   ActorKind = "lan_device"
	ActorKindProxy ActorKind = "proxy_account"
)

type ActorSummary struct {
	Kind          ActorKind `json:"kind"`
	Key           string    `json:"key"`
	DisplayName   string    `json:"display_name"`
	Site          string    `json:"site"`
	Online        bool      `json:"online"`
	OnlineCount   int       `json:"online_count"`
	CurrentHost   string    `json:"current_host"`
	CurrentBrand  string    `json:"current_brand"`
	RangeBytes    int64     `json:"range_bytes"`
	DomesticBytes int64     `json:"domestic_bytes"`
	OverseasBytes int64     `json:"overseas_bytes"`
	RangeHits     int64     `json:"range_hits"`
	LastActiveAt  string    `json:"last_active_at"`
	ClientIPs     []string  `json:"client_ips"`
	TopCategories []string  `json:"top_categories"`
}

type LiveActivityItem struct {
	ActorKind  ActorKind `json:"actor_kind"`
	ActorKey   string    `json:"actor_key"`
	ActorName  string    `json:"actor_name"`
	ActorSite  string    `json:"actor_site"`
	Host       string    `json:"host"`
	Brand      string    `json:"brand"`
	Category   string    `json:"category"`
	Outbound   string    `json:"outbound"`
	RuleGroup  string    `json:"rule_group"`
	Network    string    `json:"network"`
	Port       string    `json:"port"`
	Upload     int64     `json:"upload"`
	Download   int64     `json:"download"`
	Hits       int64     `json:"hits"`
	StartedAt  string    `json:"started_at"`
	LastSeenAt string    `json:"last_seen_at"`
	SourceIP   string    `json:"source_ip"`
	Instances  []string  `json:"instances"`
}

type LiveActivityResponse struct {
	Items         []LiveActivityItem `json:"items"`
	SourcesStatus []ProxySourceStatus `json:"sources_status"`
	UpdatedAt     string              `json:"updated_at"`
}

type SiteVisitSummary struct {
	Host          string `json:"host"`
	Brand         string `json:"brand"`
	Category      string `json:"category"`
	Hits          int64  `json:"hits"`
	UploadBytes   int64  `json:"upload_bytes"`
	DownloadBytes int64  `json:"download_bytes"`
	TotalBytes    int64  `json:"total_bytes"`
	DomesticBytes int64  `json:"domestic_bytes"`
	OverseasBytes int64  `json:"overseas_bytes"`
	Route         string `json:"route"` // "domestic" | "overseas" | "mixed"
	LastSeenAt    string `json:"last_seen_at"`
}

type CategoryBreakdown struct {
	Category      string  `json:"category"`
	Hits          int64   `json:"hits"`
	Bytes         int64   `json:"bytes"`
	DomesticBytes int64   `json:"domestic_bytes"`
	OverseasBytes int64   `json:"overseas_bytes"`
	Pct           float64 `json:"pct"`
}

type HourBucket struct {
	Hour          int   `json:"hour"`
	Hits          int64 `json:"hits"`
	Bytes         int64 `json:"bytes"`
	DomesticBytes int64 `json:"domestic_bytes"`
	OverseasBytes int64 `json:"overseas_bytes"`
}

type IPTrailEntry struct {
	IP        string   `json:"ip"`
	Region    string   `json:"region"`
	IsPublic  bool     `json:"is_public"`
	Active    bool     `json:"active"`
	FirstSeen string   `json:"first_seen"`
	LastSeen  string   `json:"last_seen"`
	Instances []string `json:"instances"`
}

type ActorsResponse struct {
	Range  string         `json:"range"`
	Actors []ActorSummary `json:"actors"`
}

type ActorDetailResponse struct {
	Range          string              `json:"range"`
	Actor          ActorSummary        `json:"actor"`
	LiveSessions   []LiveActivityItem  `json:"live_sessions"`
	TopSites       []SiteVisitSummary  `json:"top_sites"`
	Categories     []CategoryBreakdown `json:"categories"`
	HourlyHeatmap  []HourBucket        `json:"hourly_heatmap"`
	IPTrail        []IPTrailEntry      `json:"ip_trail"`
}

// ---------------------------------------------------------------------------
// Hysteria Activity Bucket Polling
// ---------------------------------------------------------------------------

type hy2ActivityEndpoint struct {
	URL string
}

func parseHysteriaActivityEndpoints(raw string) []hy2ActivityEndpoint {
	var out []hy2ActivityEndpoint
	for _, part := range strings.Split(raw, ",") {
		u := strings.TrimRight(strings.TrimSpace(part), "/")
		if u != "" {
			out = append(out, hy2ActivityEndpoint{URL: u})
		}
	}
	return out
}

type hy2ActivityBucket struct {
	BucketTS      string `json:"bucket_ts"`
	Account       string `json:"account"`
	ClientIP      string `json:"client_ip"`
	Host          string `json:"host"`
	Hits          int    `json:"hits"`
	UploadBytes   int64  `json:"upload_bytes"`
	DownloadBytes int64  `json:"download_bytes"`
}

type hy2ActivityBucketsResponse struct {
	Buckets []hy2ActivityBucket `json:"buckets"`
}

type activityAggKey struct {
	BucketTS string
	Account  string
	ClientIP string
	Host     string
}

type activityAggVal struct {
	Hits          int
	UploadBytes   int64
	DownloadBytes int64
}

func pollHysteriaActivityBucketsOnce(ctx context.Context) {
	endpoints := parseHysteriaActivityEndpoints(os.Getenv("HYSTERIA_ACTIVITY_ENDPOINTS"))
	if len(endpoints) == 0 || db == nil {
		return
	}
	secret := strings.TrimSpace(os.Getenv("HYSTERIA_STATS_SECRET"))
	client := &http.Client{Timeout: 5 * time.Second}

	sinceStr := time.Now().UTC().Add(-2 * time.Hour).Format(time.RFC3339)

	// Aggregate across all endpoints in memory first.
	agg := make(map[activityAggKey]*activityAggVal)

	for _, ep := range endpoints {
		u := ep.URL + "/activity/buckets?since=" + sinceStr
		var resp hy2ActivityBucketsResponse
		if err := fetchHysteriaJSON(ctx, client, u, secret, &resp); err != nil {
			rlog.Warn("failed to fetch hysteria activity buckets", "url", u, "err", err)
			continue
		}
		for _, b := range resp.Buckets {
			host := normalizeTrafficHost(b.Host)
			if isNoiseTrafficHost(host) {
				continue
			}
			k := activityAggKey{
				BucketTS: b.BucketTS,
				Account:  b.Account,
				ClientIP: b.ClientIP,
				Host:     host,
			}
			v := agg[k]
			if v == nil {
				v = &activityAggVal{}
				agg[k] = v
			}
			v.Hits += b.Hits
			v.UploadBytes += b.UploadBytes
			v.DownloadBytes += b.DownloadBytes
		}
	}

	if len(agg) == 0 {
		return
	}

	tx, err := db.Begin(ctx)
	if err != nil {
		rlog.Warn("failed to begin tx for activity buckets", "err", err)
		return
	}
	defer tx.Rollback()

	for k, v := range agg {
		_, err := tx.Exec(ctx, `
			INSERT INTO proxy_account_host_minute_stats (bucket_ts, account, client_ip, host, hits, upload_bytes, download_bytes)
			VALUES ($1, $2, $3, $4, $5, $6, $7)
			ON CONFLICT (bucket_ts, account, client_ip, host)
			DO UPDATE SET
				hits = GREATEST(proxy_account_host_minute_stats.hits, EXCLUDED.hits),
				upload_bytes = GREATEST(proxy_account_host_minute_stats.upload_bytes, EXCLUDED.upload_bytes),
				download_bytes = GREATEST(proxy_account_host_minute_stats.download_bytes, EXCLUDED.download_bytes)
		`, k.BucketTS, k.Account, k.ClientIP, k.Host, v.Hits, v.UploadBytes, v.DownloadBytes)
		if err != nil {
			rlog.Warn("failed to upsert activity bucket", "err", err)
		}
	}

	if err := tx.Commit(); err != nil {
		rlog.Warn("failed to commit activity buckets", "err", err)
	}
}

// ---------------------------------------------------------------------------
// Infrastructure IP set
// ---------------------------------------------------------------------------

var infraHardcoded = map[string]bool{
	"127.0.0.1":     true,
	"192.168.122.1": true,
	"Inner":         true,
}

func loadInfrastructureIPSet(ctx context.Context) map[string]bool {
	out := make(map[string]bool, len(infraHardcoded)+4)
	for k := range infraHardcoded {
		out[k] = true
	}
	if db == nil {
		return out
	}
	rows, err := db.Query(ctx, `SELECT ip FROM gateway_device_aliases WHERE is_infrastructure = true`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var ip string
		if err := rows.Scan(&ip); err == nil {
			out[ip] = true
		}
	}
	return out
}

// ---------------------------------------------------------------------------
// Hysteria2 live activity types
// ---------------------------------------------------------------------------

type hy2LiveItem struct {
	Instance  string `json:"instance"`
	Account   string `json:"account"`
	ClientIP  string `json:"client_ip"`
	Host      string `json:"host"`
	Port      string `json:"port"`
	Network   string `json:"network"`
	Outbound  string `json:"outbound"`
	RuleGroup string `json:"rule_group"`
	Upload    int64  `json:"upload"`
	Download  int64  `json:"download"`
	Hits      int64  `json:"hits"`
	StartedAt string `json:"started_at"`
	LastSeen  string `json:"last_seen"`
}

type hy2LiveResponse struct {
	Items []hy2LiveItem `json:"items"`
}

// ---------------------------------------------------------------------------
// Live activity fan-out
// ---------------------------------------------------------------------------

// liveKey groups connections for merging.
type liveKey struct {
	Kind ActorKind
	Key  string
	Host string
}

func fetchLiveActivity(ctx context.Context, userID string) *LiveActivityResponse {
	type sourceResult struct {
		items  []LiveActivityItem
		status ProxySourceStatus
	}

	cfg, secret := loadActiveGatewayConfig(ctx)
	infraIPs := loadInfrastructureIPSet(ctx)
	deviceMap := loadDeviceAliasMap(ctx)
	userMap := loadAccountUserMap(ctx)

	var wg sync.WaitGroup
	var mu sync.Mutex
	allItems := make([]LiveActivityItem, 0)
	statuses := make([]ProxySourceStatus, 0, 2)

	// 1. Mihomo /connections
	wg.Add(1)
	go func() {
		defer wg.Done()
		tctx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()

		mc := newMihomoClient(cfg.MihomoAPIURL, secret)
		resp, err := mc.GetConnections(tctx)
		st := ProxySourceStatus{Source: "mihomo", Label: "Mihomo 网关"}
		if err != nil {
			st.Detail = err.Error()
			mu.Lock()
			statuses = append(statuses, st)
			mu.Unlock()
			return
		}
		st.Available = true
		st.Detail = fmt.Sprintf("%d 活跃连接", len(resp.Connections))

		var items []LiveActivityItem
		for _, c := range resp.Connections {
			srcIP := strings.TrimSpace(c.Metadata.SourceIP)
			if srcIP == "" || infraIPs[srcIP] {
				continue
			}
			host := normalizeTrafficHost(c.Metadata.Host)
			if isNoiseTrafficHost(host) {
				continue
			}
			outbound := ""
			ruleGroup := ""
			if len(c.Chains) > 0 {
				outbound = c.Chains[0]
			}
			if len(c.Chains) > 1 {
				ruleGroup = c.Chains[len(c.Chains)-1]
			}
			brand, category := classifySite(host, outbound, ruleGroup)

			name := ""
			site := ""
			if dev, ok := deviceMap[srcIP]; ok {
				name = dev.DisplayName
				site = dev.Site
			}
			if site == "" {
				site = inferSiteFromIP(srcIP)
			}

			items = append(items, LiveActivityItem{
				ActorKind: ActorKindLAN,
				ActorKey:  srcIP,
				ActorName: name,
				ActorSite: site,
				Host:      host,
				Brand:     brand,
				Category:  category,
				Outbound:  outbound,
				RuleGroup: ruleGroup,
				Network:   c.Metadata.Network,
				Port:      c.Metadata.DestinationPort,
				Upload:    c.Upload,
				Download:  c.Download,
				Hits:      1,
				StartedAt: c.Start,
				LastSeenAt: c.Start,
				SourceIP:  srcIP,
			})
		}

		mu.Lock()
		allItems = append(allItems, items...)
		statuses = append(statuses, st)
		mu.Unlock()
	}()

	// 2. Hysteria2 activity/live endpoints
	activityEPs := parseHysteriaActivityEndpoints(os.Getenv("HYSTERIA_ACTIVITY_ENDPOINTS"))
	if len(activityEPs) > 0 {
		hySecret := strings.TrimSpace(os.Getenv("HYSTERIA_STATS_SECRET"))
		wg.Add(1)
		go func() {
			defer wg.Done()
			st := ProxySourceStatus{Source: "hysteria2_live", Label: "Hysteria2 实时活动"}
			client := &http.Client{Timeout: 2 * time.Second}
			var items []LiveActivityItem
			fetched := 0
			for _, ep := range activityEPs {
				tctx, cancel := context.WithTimeout(ctx, 2*time.Second)
				var resp hy2LiveResponse
				err := fetchHysteriaJSON(tctx, client, ep.URL+"/activity/live", hySecret, &resp)
				cancel()
				if err != nil {
					continue
				}
				fetched++
				for _, it := range resp.Items {
					acc := strings.TrimSpace(it.Account)
					if acc == "" {
						continue
					}
					host := normalizeTrafficHost(it.Host)
					if isNoiseTrafficHost(host) {
						continue
					}
					brand, category := classifySite(host, it.Outbound, it.RuleGroup)

					name := ""
					if info, ok := userMap[acc]; ok {
						name = info.DisplayName
					}

					insts := []string{}
					if ins := strings.TrimSpace(it.Instance); ins != "" {
						insts = []string{ins}
					}

					items = append(items, LiveActivityItem{
						ActorKind:  ActorKindProxy,
						ActorKey:   acc,
						ActorName:  name,
						ActorSite:  "",
						Host:       host,
						Brand:      brand,
						Category:   category,
						Outbound:   it.Outbound,
						RuleGroup:  it.RuleGroup,
						Network:    it.Network,
						Port:       it.Port,
						Upload:     it.Upload,
						Download:   it.Download,
						Hits:       it.Hits,
						StartedAt:  it.StartedAt,
						LastSeenAt: it.LastSeen,
						SourceIP:   it.ClientIP,
						Instances:  insts,
					})
				}
			}
			st.Available = fetched > 0
			st.Detail = fmt.Sprintf("%d 个端点 · %d 条目", len(activityEPs), len(items))

			mu.Lock()
			allItems = append(allItems, items...)
			statuses = append(statuses, st)
			mu.Unlock()
		}()
	}

	// 3. SmartDNS LAN live activity
	if loadSmartDNSEndpoint() != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			items, st := fetchSmartDNSLive(ctx, infraIPs, deviceMap)
			mu.Lock()
			allItems = append(allItems, items...)
			statuses = append(statuses, st)
			mu.Unlock()
		}()
	}

	wg.Wait()

	// Merge by (actor_kind, actor_key, host).
	merged := mergeActivityItems(allItems)

	return &LiveActivityResponse{
		Items:         merged,
		SourcesStatus: statuses,
		UpdatedAt:     time.Now().UTC().Format(time.RFC3339),
	}
}

func mergeActivityItems(items []LiveActivityItem) []LiveActivityItem {
	type mergeVal struct {
		item LiveActivityItem
		inst map[string]bool
	}
	m := make(map[liveKey]*mergeVal)
	// Preserve insertion order for stable output.
	var keys []liveKey
	for _, it := range items {
		k := liveKey{Kind: it.ActorKind, Key: it.ActorKey, Host: it.Host}
		v, ok := m[k]
		if !ok {
			instSet := make(map[string]bool)
			for _, ins := range it.Instances {
				if trimmed := strings.TrimSpace(ins); trimmed != "" {
					instSet[trimmed] = true
				}
			}
			m[k] = &mergeVal{item: it, inst: instSet}
			keys = append(keys, k)
			continue
		}
		v.item.Upload += it.Upload
		v.item.Download += it.Download
		v.item.Hits += it.Hits
		for _, ins := range it.Instances {
			if trimmed := strings.TrimSpace(ins); trimmed != "" {
				v.inst[trimmed] = true
			}
		}
		if it.StartedAt != "" && (v.item.StartedAt == "" || it.StartedAt < v.item.StartedAt) {
			v.item.StartedAt = it.StartedAt
		}
		if it.LastSeenAt != "" && it.LastSeenAt > v.item.LastSeenAt {
			v.item.LastSeenAt = it.LastSeenAt
		}
		// Promote Mihomo connection metadata (outbound/rule_group/port) over DNS-only entries.
		if v.item.Outbound == "" && it.Outbound != "" {
			v.item.Outbound = it.Outbound
			v.item.RuleGroup = it.RuleGroup
			if it.Network != "" {
				v.item.Network = it.Network
			}
			if it.Port != "" {
				v.item.Port = it.Port
			}
			if it.Brand != "" {
				v.item.Brand = it.Brand
			}
			if it.Category != "" {
				v.item.Category = it.Category
			}
		}
	}

	out := make([]LiveActivityItem, 0, len(keys))
	for _, k := range keys {
		v := m[k]
		sorted := make([]string, 0, len(v.inst))
		for ins := range v.inst {
			sorted = append(sorted, ins)
		}
		sort.Strings(sorted)
		v.item.Instances = sorted
		out = append(out, v.item)
	}
	return out
}

// isBetterLiveSession picks the primary "currently visiting" site for an actor.
// Non-infrastructure sites outrank background infrastructure traffic, then bytes,
// then hits (needed when byte counters are 0, e.g. journal-derived Hysteria2 sessions),
// and finally recency.
func isBetterLiveSession(cand, best LiveActivityItem, hasBest bool) bool {
	if !hasBest {
		return true
	}
	candInfra := cand.Category == "基础设施"
	bestInfra := best.Category == "基础设施"
	if candInfra != bestInfra {
		return !candInfra
	}
	cb := cand.Upload + cand.Download
	bb := best.Upload + best.Download
	if cb != bb {
		return cb > bb
	}
	if cand.Hits != best.Hits {
		return cand.Hits > best.Hits
	}
	return cand.LastSeenAt > best.LastSeenAt
}

// ---------------------------------------------------------------------------
// API: GET /gateway/traffic/live
// ---------------------------------------------------------------------------

type LiveActivityParams struct {
	Kind      string `query:"kind"`
	ActorKey  string `query:"actor_key"`
	Search    string `query:"search"`
	HideNoise bool   `query:"hide_noise"`
}

//encore:api auth method=GET path=/gateway/traffic/live
func GetLiveActivity(ctx context.Context, p *LiveActivityParams) (*LiveActivityResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}

	live := fetchLiveActivity(ctx, claims.UserID)

	filtered := make([]LiveActivityItem, 0, len(live.Items))
	search := strings.ToLower(strings.TrimSpace(p.Search))

	for _, it := range live.Items {
		if p.Kind != "" && string(it.ActorKind) != p.Kind {
			continue
		}
		if p.ActorKey != "" && it.ActorKey != p.ActorKey {
			continue
		}
		if p.HideNoise && it.Category == "基础设施" {
			continue
		}
		if search != "" {
			haystack := strings.ToLower(it.ActorName + "|" + it.ActorKey + "|" + it.Host + "|" + it.Brand + "|" + it.SourceIP)
			if !strings.Contains(haystack, search) {
				continue
			}
		}
		filtered = append(filtered, it)
	}

	sort.Slice(filtered, func(i, j int) bool {
		bi, bj := filtered[i].Download+filtered[i].Upload, filtered[j].Download+filtered[j].Upload
		if bi != bj {
			return bi > bj
		}
		if filtered[i].LastSeenAt != filtered[j].LastSeenAt {
			return filtered[i].LastSeenAt > filtered[j].LastSeenAt
		}
		return filtered[i].Hits > filtered[j].Hits
	})

	if len(filtered) > 200 {
		filtered = filtered[:200]
	}

	live.Items = filtered
	return live, nil
}

// ---------------------------------------------------------------------------
// API: GET /gateway/traffic/actors
// ---------------------------------------------------------------------------

type ListTrafficActorsParams struct {
	Range  string `query:"range"`
	Kind   string `query:"kind"`
	Search string `query:"search"`
}

//encore:api auth method=GET path=/gateway/traffic/actors
func ListTrafficActors(ctx context.Context, p *ListTrafficActorsParams) (*ActorsResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}

	since, until, _, _ := resolveTimeWindow(p.Range)
	live := fetchLiveActivity(ctx, claims.UserID)

	// Build online map from live data.
	type actorOnline struct {
		count   int
		hasBest bool
		best    LiveActivityItem
	}
	actorOnlines := make(map[string]*actorOnline) // "kind:key"
	for _, it := range live.Items {
		if strings.TrimSpace(it.ActorKey) == "" {
			continue
		}
		ak := fmt.Sprintf("%s:%s", it.ActorKind, it.ActorKey)
		ao := actorOnlines[ak]
		if ao == nil {
			ao = &actorOnline{}
			actorOnlines[ak] = ao
		}
		ao.count++
		if isBetterLiveSession(it, ao.best, ao.hasBest) {
			ao.best = it
			ao.hasBest = true
		}
	}

	infraIPs := loadInfrastructureIPSet(ctx)
	deviceMap := loadDeviceAliasMap(ctx)
	userMap := loadAccountUserMap(ctx)

	actors := make(map[string]*ActorSummary) // "kind:key"
	addActor := func(kind ActorKind, key string) *ActorSummary {
		ak := fmt.Sprintf("%s:%s", kind, key)
		if a, ok := actors[ak]; ok {
			return a
		}
		a := &ActorSummary{
			Kind:          kind,
			Key:           key,
			ClientIPs:     []string{},
			TopCategories: []string{},
		}
		actors[ak] = a
		return a
	}

	// --- LAN actors from traffic_minute_stats ---
	if p.Kind == "" || p.Kind == string(ActorKindLAN) {
		if db != nil {
			rows, err := db.Query(ctx, `
				SELECT source_ip,
					COALESCE(SUM(upload_bytes + download_bytes), 0),
					COALESCE(SUM(conn_hits), 0),
					MAX(bucket_ts)
				FROM traffic_minute_stats
				WHERE bucket_ts >= $1 AND bucket_ts <= $2
				GROUP BY source_ip
			`, since, until)
			if err == nil {
				for rows.Next() {
					var ip string
					var bytes, hits int64
					var lastTS time.Time
					if err := rows.Scan(&ip, &bytes, &hits, &lastTS); err != nil {
						continue
					}
					ip = strings.TrimSpace(ip)
					if ip == "" || infraIPs[ip] {
						continue
					}
					a := addActor(ActorKindLAN, ip)
					a.OverseasBytes = bytes
					a.RangeBytes = bytes
					a.RangeHits = hits
					a.LastActiveAt = lastTS.UTC().Format(time.RFC3339)
				}
				rows.Close()
			}

			// Merge LAN NetFlow stats from lan_netflow_host_minute_stats (RouterOS IP Traffic Flow).
			nfRows, err := db.Query(ctx, `
				SELECT source_ip,
					COALESCE(SUM(upload_bytes + download_bytes), 0),
					COALESCE(SUM(flow_hits), 0),
					MAX(bucket_ts)
				FROM lan_netflow_host_minute_stats
				WHERE bucket_ts >= $1 AND bucket_ts <= $2
				GROUP BY source_ip
			`, since, until)
			if err == nil {
				for nfRows.Next() {
					var ip string
					var bytes, hits int64
					var lastTS time.Time
					if err := nfRows.Scan(&ip, &bytes, &hits, &lastTS); err != nil {
						continue
					}
					ip = strings.TrimSpace(ip)
					if ip == "" || infraIPs[ip] {
						continue
					}
					a := addActor(ActorKindLAN, ip)
					a.DomesticBytes += bytes
					a.RangeBytes += bytes
					if a.RangeHits == 0 {
						a.RangeHits += hits
					}
					if lt := lastTS.UTC().Format(time.RFC3339); lt > a.LastActiveAt {
						a.LastActiveAt = lt
					}
				}
				nfRows.Close()
			}

			// Merge LAN DNS actors from lan_dns_host_minute_stats (covers domestic-only devices).
			dnsRows, err := db.Query(ctx, `
				SELECT client_ip,
					COALESCE(SUM(hits), 0),
					MAX(bucket_ts)
				FROM lan_dns_host_minute_stats
				WHERE bucket_ts >= $1 AND bucket_ts <= $2
				GROUP BY client_ip
			`, since, until)
			if err == nil {
				for dnsRows.Next() {
					var ip string
					var hits int64
					var lastTS time.Time
					if err := dnsRows.Scan(&ip, &hits, &lastTS); err != nil {
						continue
					}
					ip = strings.TrimSpace(ip)
					if ip == "" || infraIPs[ip] {
						continue
					}
					a := addActor(ActorKindLAN, ip)
					a.RangeHits += hits
					if lt := lastTS.UTC().Format(time.RFC3339); lt > a.LastActiveAt {
						a.LastActiveAt = lt
					}
				}
				dnsRows.Close()
			}
		}

		// Ensure online LAN devices appear even with 0 range bytes.
		for _, it := range live.Items {
			if it.ActorKind != ActorKindLAN || strings.TrimSpace(it.ActorKey) == "" {
				continue
			}
			addActor(ActorKindLAN, it.ActorKey)
		}

		// Enrich LAN actors.
		for ak, a := range actors {
			if a.Kind != ActorKindLAN {
				continue
			}
			if dev, ok := deviceMap[a.Key]; ok {
				a.DisplayName = dev.DisplayName
				a.Site = dev.Site
			}
			if a.Site == "" {
				a.Site = inferSiteFromIP(a.Key)
			}
			if ao, ok := actorOnlines[ak]; ok {
				a.Online = true
				a.OnlineCount = ao.count
				if ao.hasBest {
					a.CurrentHost = ao.best.Host
					a.CurrentBrand = ao.best.Brand
				}
			}
		}

		// Compute TopCategories for LAN actors from traffic_minute_stats.
		if db != nil {
			for ak, a := range actors {
				if a.Kind != ActorKindLAN {
					continue
				}
				a.TopCategories = queryLANTopCategories(ctx, a.Key, since, until)
				_ = ak
			}
		}
	}

	// --- Proxy account actors ---
	if p.Kind == "" || p.Kind == string(ActorKindProxy) {
		if db != nil {
			// proxy_account_minute_stats for range bytes
			rows, err := db.Query(ctx, `
				SELECT account,
					COALESCE(SUM(upload_bytes + download_bytes), 0),
					MAX(bucket_ts)
				FROM proxy_account_minute_stats
				WHERE source = 'hysteria2' AND bucket_ts >= $1 AND bucket_ts <= $2
				GROUP BY account
			`, since, until)
			if err == nil {
				for rows.Next() {
					var acc string
					var bytes int64
					var lastTS time.Time
					if err := rows.Scan(&acc, &bytes, &lastTS); err != nil {
						continue
					}
					acc = strings.TrimSpace(acc)
					if acc == "" {
						continue
					}
					a := addActor(ActorKindProxy, acc)
					a.OverseasBytes += bytes
					a.RangeBytes += bytes
					if lt := lastTS.UTC().Format(time.RFC3339); lt > a.LastActiveAt {
						a.LastActiveAt = lt
					}
				}
				rows.Close()
			}

			// proxy_account_host_minute_stats for range hits
			rows, err = db.Query(ctx, `
				SELECT account,
					COALESCE(SUM(hits), 0),
					MAX(bucket_ts)
				FROM proxy_account_host_minute_stats
				WHERE bucket_ts >= $1 AND bucket_ts <= $2
				GROUP BY account
			`, since, until)
			if err == nil {
				for rows.Next() {
					var acc string
					var hits int64
					var lastTS time.Time
					if err := rows.Scan(&acc, &hits, &lastTS); err != nil {
						continue
					}
					acc = strings.TrimSpace(acc)
					if acc == "" {
						continue
					}
					a := addActor(ActorKindProxy, acc)
					a.RangeHits += hits
					if lt := lastTS.UTC().Format(time.RFC3339); lt > a.LastActiveAt {
						a.LastActiveAt = lt
					}
				}
				rows.Close()
			}

			// proxy_account_client_ips for top 3 public IPs
			rows, err = db.Query(ctx, `
				SELECT account, client_ip
				FROM proxy_account_client_ips
				WHERE last_seen_at >= $1 AND first_seen_at <= $2
				ORDER BY account, last_seen_at DESC
			`, since, until)
			if err == nil {
				ipsByAccount := make(map[string][]string)
				for rows.Next() {
					var acc, ip string
					if rows.Scan(&acc, &ip) == nil && isPublicClientIP(ip) {
						acc = strings.TrimSpace(acc)
						if acc == "" {
							continue
						}
						ips := ipsByAccount[acc]
						if len(ips) < 3 {
							ipsByAccount[acc] = append(ips, ip)
						}
					}
				}
				rows.Close()
				for acc, ips := range ipsByAccount {
					ak := fmt.Sprintf("%s:%s", ActorKindProxy, acc)
					if a, ok := actors[ak]; ok {
						a.ClientIPs = ips
					}
				}
			}
		}

		// Ensure online proxy accounts appear.
		for _, it := range live.Items {
			if it.ActorKind != ActorKindProxy || strings.TrimSpace(it.ActorKey) == "" {
				continue
			}
			addActor(ActorKindProxy, it.ActorKey)
		}

		// Enrich proxy actors.
		for ak, a := range actors {
			if a.Kind != ActorKindProxy {
				continue
			}
			if info, ok := userMap[a.Key]; ok {
				a.DisplayName = info.DisplayName
			}
			if ao, ok := actorOnlines[ak]; ok {
				a.Online = true
				a.OnlineCount = ao.count
				if ao.hasBest {
					a.CurrentHost = ao.best.Host
					a.CurrentBrand = ao.best.Brand
				}
			}

			// TopCategories from proxy_account_host_minute_stats.
			if db != nil {
				a.TopCategories = queryProxyTopCategories(ctx, a.Key, since, until)
			}
		}
	}

	// Filter & sort.
	search := strings.ToLower(strings.TrimSpace(p.Search))
	result := make([]ActorSummary, 0, len(actors))
	for _, a := range actors {
		if p.Kind != "" && string(a.Kind) != p.Kind {
			continue
		}
		if search != "" {
			haystack := strings.ToLower(a.DisplayName + "|" + a.Key + "|" + a.Site + "|" + a.CurrentHost + "|" + strings.Join(a.ClientIPs, "|"))
			if !strings.Contains(haystack, search) {
				continue
			}
		}
		result = append(result, *a)
	}

	sort.Slice(result, func(i, j int) bool {
		if result[i].Online != result[j].Online {
			return result[i].Online
		}
		if result[i].RangeBytes != result[j].RangeBytes {
			return result[i].RangeBytes > result[j].RangeBytes
		}
		if result[i].RangeHits != result[j].RangeHits {
			return result[i].RangeHits > result[j].RangeHits
		}
		return result[i].DisplayName < result[j].DisplayName
	})

	return &ActorsResponse{
		Range:  p.Range,
		Actors: result,
	}, nil
}

func queryLANTopCategories(ctx context.Context, ip string, since, until time.Time) []string {
	type hostStat struct {
		cat   string
		bytes int64
		hits  int64
	}
	byHost := make(map[string]*hostStat)
	mergeHost := func(host, cat string, b, h int64) {
		hs := byHost[host]
		if hs == nil {
			hs = &hostStat{cat: cat}
			byHost[host] = hs
		}
		hs.bytes += b
		if h > hs.hits {
			hs.hits = h
		}
		if hs.cat == "" || hs.cat == "其他" || hs.cat == "国内直连" {
			if cat != "" {
				hs.cat = cat
			}
		}
	}

	rows, err := db.Query(ctx, `
		SELECT host, outbound, rule_group, SUM(upload_bytes + download_bytes) AS bytes, COALESCE(SUM(conn_hits), 0) AS hits
		FROM traffic_minute_stats
		WHERE source_ip = $1 AND bucket_ts >= $2 AND bucket_ts <= $3
		GROUP BY host, outbound, rule_group
		ORDER BY bytes DESC, hits DESC
		LIMIT 50
	`, ip, since, until)
	if err == nil {
		for rows.Next() {
			var host, outbound, rg string
			var b, h int64
			if rows.Scan(&host, &outbound, &rg, &b, &h) == nil {
				_, cat := classifySite(host, outbound, rg)
				mergeHost(host, cat, b, h)
			}
		}
		rows.Close()
	}

	nfRows, err := db.Query(ctx, `
		SELECT host, SUM(upload_bytes + download_bytes) AS bytes, COALESCE(SUM(flow_hits), 0) AS hits
		FROM lan_netflow_host_minute_stats
		WHERE source_ip = $1 AND bucket_ts >= $2 AND bucket_ts <= $3
		GROUP BY host
		ORDER BY bytes DESC, hits DESC
		LIMIT 100
	`, ip, since, until)
	if err == nil {
		for nfRows.Next() {
			var host string
			var b, h int64
			if nfRows.Scan(&host, &b, &h) == nil {
				_, cat := classifySite(host, "国内直连", "ROS-直连")
				mergeHost(host, cat, b, h)
			}
		}
		nfRows.Close()
	}

	dnsRows, err := db.Query(ctx, `
		SELECT host, COALESCE(SUM(hits), 0) AS hits
		FROM lan_dns_host_minute_stats
		WHERE client_ip = $1 AND bucket_ts >= $2 AND bucket_ts <= $3
		GROUP BY host
		ORDER BY hits DESC
		LIMIT 100
	`, ip, since, until)
	if err == nil {
		for dnsRows.Next() {
			var host string
			var h int64
			if dnsRows.Scan(&host, &h) == nil {
				_, cat := classifySite(host, "国内直连", "DNS")
				mergeHost(host, cat, 0, h)
			}
		}
		dnsRows.Close()
	}

	if len(byHost) == 0 {
		return []string{}
	}

	type catStat struct {
		bytes int64
		hits  int64
	}
	stats := make(map[string]*catStat)
	var totalBytes, totalHits, bytesBearingHits int64
	for _, hs := range byHost {
		cs := stats[hs.cat]
		if cs == nil {
			cs = &catStat{}
			stats[hs.cat] = cs
		}
		cs.bytes += hs.bytes
		cs.hits += hs.hits
		totalBytes += hs.bytes
		totalHits += hs.hits
		if hs.bytes > 0 {
			bytesBearingHits += hs.hits
		}
	}

	scores := make(map[string]int64, len(stats))
	useBytes := totalBytes > 0 && (totalHits == 0 || bytesBearingHits*2 >= totalHits)
	for cat, st := range stats {
		if useBytes {
			scores[cat] = st.bytes
		} else {
			scores[cat] = st.hits
		}
	}
	return topNCategories(scores, 3)
}

func queryProxyTopCategories(ctx context.Context, account string, since, until time.Time) []string {
	rows, err := db.Query(ctx, `
		SELECT host, SUM(upload_bytes + download_bytes) AS bytes, SUM(hits) AS h
		FROM proxy_account_host_minute_stats
		WHERE account = $1 AND bucket_ts >= $2 AND bucket_ts <= $3
		GROUP BY host
		ORDER BY bytes DESC, h DESC
		LIMIT 50
	`, account, since, until)
	if err != nil {
		return []string{}
	}
	defer rows.Close()
	catBytes := make(map[string]int64)
	for rows.Next() {
		var host string
		var b, h int64
		if rows.Scan(&host, &b, &h) == nil {
			_, cat := classifySite(host, "", "")
			if b > 0 {
				catBytes[cat] += b
			} else {
				catBytes[cat] += h
			}
		}
	}
	return topNCategories(catBytes, 3)
}

func topNCategories(catMap map[string]int64, n int) []string {
	type kv struct {
		cat   string
		bytes int64
	}
	sorted := make([]kv, 0, len(catMap))
	for c, b := range catMap {
		sorted = append(sorted, kv{c, b})
	}
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].bytes > sorted[j].bytes })
	out := make([]string, 0, n)
	for i := 0; i < len(sorted) && i < n; i++ {
		out = append(out, sorted[i].cat)
	}
	return out
}

// ---------------------------------------------------------------------------
// API: GET /gateway/traffic/actors/:kind/:key
// ---------------------------------------------------------------------------

type ActorDetailParams struct {
	Range string `query:"range"`
}

//encore:api auth method=GET path=/gateway/traffic/actors/:kind/:key
func GetTrafficActorDetail(ctx context.Context, kind string, key string, p *ActorDetailParams) (*ActorDetailResponse, error) {
	if _, err := requireAuthUser(); err != nil {
		return nil, err
	}
	if kind != string(ActorKindLAN) && kind != string(ActorKindProxy) {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("kind must be lan_device or proxy_account").Err()
	}
	if key == "" {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("key is required").Err()
	}

	since, until, _, _ := resolveTimeWindow(p.Range)
	ak := ActorKind(kind)

	resp := &ActorDetailResponse{
		Range: p.Range,
		Actor: ActorSummary{
			Kind:          ak,
			Key:           key,
			ClientIPs:     []string{},
			TopCategories: []string{},
		},
		LiveSessions:  []LiveActivityItem{},
		TopSites:      []SiteVisitSummary{},
		Categories:    []CategoryBreakdown{},
		HourlyHeatmap: make([]HourBucket, 0, 24),
		IPTrail:       []IPTrailEntry{},
	}

	if ak == ActorKindLAN {
		buildLANActorDetailRange(ctx, key, since, until, resp)
	} else {
		buildProxyActorDetailRange(ctx, key, since, until, resp)
	}
	// Live sessions from fetchLiveActivity.
	live := fetchLiveActivity(ctx, "")
	for _, it := range live.Items {
		if it.ActorKind == ak && it.ActorKey == key {
			resp.LiveSessions = append(resp.LiveSessions, it)
			if it.LastSeenAt != "" && it.LastSeenAt > resp.Actor.LastActiveAt {
				resp.Actor.LastActiveAt = it.LastSeenAt
			}
		}
	}

	// Set online from live sessions count and pick primary active site.
	if len(resp.LiveSessions) > 0 {
		resp.Actor.Online = true
		resp.Actor.OnlineCount = len(resp.LiveSessions)
		var best LiveActivityItem
		hasBest := false
		for _, s := range resp.LiveSessions {
			if isBetterLiveSession(s, best, hasBest) {
				best = s
				hasBest = true
			}
		}
		if hasBest {
			resp.Actor.CurrentHost = best.Host
			resp.Actor.CurrentBrand = best.Brand
		}
	}

	if ak == ActorKindLAN && len(resp.IPTrail) > 0 {
		resp.IPTrail[0].Active = len(resp.LiveSessions) > 0
		if resp.Actor.LastActiveAt != "" {
			resp.IPTrail[0].LastSeen = resp.Actor.LastActiveAt
		}
	}

	return resp, nil
}

func buildLANActorDetail(ctx context.Context, ip string, since time.Time, resp *ActorDetailResponse) {
	buildLANActorDetailRange(ctx, ip, since, time.Now().UTC().Add(time.Hour), resp)
}

func buildLANActorDetailRange(ctx context.Context, ip string, since, until time.Time, resp *ActorDetailResponse) {
	deviceMap := loadDeviceAliasMap(ctx)
	if dev, ok := deviceMap[ip]; ok {
		resp.Actor.DisplayName = dev.DisplayName
		resp.Actor.Site = dev.Site
	}
	if resp.Actor.Site == "" {
		resp.Actor.Site = inferSiteFromIP(ip)
	}

	if db == nil {
		return
	}

	// Total bytes and hits (Mihomo overseas + RouterOS NetFlow domestic).
	var lastTS *time.Time
	_ = db.QueryRow(ctx, `
		SELECT COALESCE(SUM(upload_bytes + download_bytes), 0), COALESCE(SUM(conn_hits), 0), MAX(bucket_ts)
		FROM traffic_minute_stats WHERE source_ip = $1 AND bucket_ts >= $2 AND bucket_ts <= $3
	`, ip, since, until).Scan(&resp.Actor.OverseasBytes, &resp.Actor.RangeHits, &lastTS)
	if lastTS != nil && !lastTS.IsZero() {
		resp.Actor.LastActiveAt = lastTS.UTC().Format(time.RFC3339)
	}

	var nfBytes, nfHits int64
	var nfLastTS *time.Time
	_ = db.QueryRow(ctx, `
		SELECT COALESCE(SUM(upload_bytes + download_bytes), 0), COALESCE(SUM(flow_hits), 0), MAX(bucket_ts)
		FROM lan_netflow_host_minute_stats WHERE source_ip = $1 AND bucket_ts >= $2 AND bucket_ts <= $3
	`, ip, since, until).Scan(&nfBytes, &nfHits, &nfLastTS)
	resp.Actor.DomesticBytes = nfBytes
	resp.Actor.RangeBytes = resp.Actor.OverseasBytes + nfBytes
	if resp.Actor.RangeHits == 0 {
		resp.Actor.RangeHits = nfHits
	}
	if nfLastTS != nil && !nfLastTS.IsZero() {
		if lt := nfLastTS.UTC().Format(time.RFC3339); lt > resp.Actor.LastActiveAt {
			resp.Actor.LastActiveAt = lt
		}
	}

	// Top sites combining Mihomo (traffic_minute_stats), RouterOS NetFlow (lan_netflow_host_minute_stats), and SmartDNS (lan_dns_host_minute_stats).
	type hostAgg struct {
		up, down, hits int64
		domBytes       int64
		overseasBytes  int64
		lastTS         string
		outbound       string
		ruleGroup      string
		bestBytes      int64
	}
	hostMap := make(map[string]*hostAgg)
	var hostOrder []string

	rows, err := db.Query(ctx, `
		SELECT host, outbound, rule_group,
			SUM(upload_bytes) AS up, SUM(download_bytes) AS down,
			SUM(conn_hits) AS hits, MAX(bucket_ts) AS last_ts
		FROM traffic_minute_stats
		WHERE source_ip = $1 AND bucket_ts >= $2 AND bucket_ts <= $3
		GROUP BY host, outbound, rule_group
		ORDER BY (SUM(upload_bytes) + SUM(download_bytes)) DESC, SUM(conn_hits) DESC
	`, ip, since, until)
	if err == nil {
		for rows.Next() {
			var host, outbound, rg string
			var up, down, hits int64
			var lastTS time.Time
			if rows.Scan(&host, &outbound, &rg, &up, &down, &hits, &lastTS) != nil {
				continue
			}
			ha, ok := hostMap[host]
			if !ok {
				ha = &hostAgg{}
				hostMap[host] = ha
				hostOrder = append(hostOrder, host)
			}
			ha.up += up
			ha.down += down
			ha.overseasBytes += up + down
			ha.hits += hits
			lt := lastTS.UTC().Format(time.RFC3339)
			if lt > ha.lastTS {
				ha.lastTS = lt
			}
			rowBytes := up + down
			if rowBytes > ha.bestBytes {
				ha.bestBytes = rowBytes
				ha.outbound = outbound
				ha.ruleGroup = rg
			}
		}
		rows.Close()
	}

	nfSiteRows, err := db.Query(ctx, `
		SELECT host,
			SUM(upload_bytes) AS up, SUM(download_bytes) AS down,
			SUM(flow_hits) AS hits, MAX(bucket_ts) AS last_ts
		FROM lan_netflow_host_minute_stats
		WHERE source_ip = $1 AND bucket_ts >= $2 AND bucket_ts <= $3
		GROUP BY host
		ORDER BY (SUM(upload_bytes) + SUM(download_bytes)) DESC, SUM(flow_hits) DESC
		LIMIT 200
	`, ip, since, until)
	if err == nil {
		for nfSiteRows.Next() {
			var host string
			var up, down, hits int64
			var lastTS time.Time
			if nfSiteRows.Scan(&host, &up, &down, &hits, &lastTS) != nil {
				continue
			}
			lt := lastTS.UTC().Format(time.RFC3339)
			if lt > resp.Actor.LastActiveAt {
				resp.Actor.LastActiveAt = lt
			}
			ha, ok := hostMap[host]
			if !ok {
				ha = &hostAgg{
					outbound:  "国内直连",
					ruleGroup: "ROS-直连",
				}
				hostMap[host] = ha
				hostOrder = append(hostOrder, host)
			}
			ha.up += up
			ha.down += down
			ha.domBytes += up + down
			if hits > ha.hits {
				ha.hits = hits
			}
			if lt > ha.lastTS {
				ha.lastTS = lt
			}
		}
		nfSiteRows.Close()
	}

	dnsRows, err := db.Query(ctx, `
		SELECT host, COALESCE(SUM(hits), 0), MAX(bucket_ts)
		FROM lan_dns_host_minute_stats
		WHERE client_ip = $1 AND bucket_ts >= $2 AND bucket_ts <= $3
		GROUP BY host
		ORDER BY SUM(hits) DESC
		LIMIT 300
	`, ip, since, until)
	if err == nil {
		for dnsRows.Next() {
			var host string
			var dnsHits int64
			var dnsTS time.Time
			if dnsRows.Scan(&host, &dnsHits, &dnsTS) != nil {
				continue
			}
			lt := dnsTS.UTC().Format(time.RFC3339)
			if lt > resp.Actor.LastActiveAt {
				resp.Actor.LastActiveAt = lt
			}
			ha, ok := hostMap[host]
			if ok {
				if dnsHits > ha.hits {
					ha.hits = dnsHits
				}
				if lt > ha.lastTS {
					ha.lastTS = lt
				}
			} else {
				hostMap[host] = &hostAgg{
					hits:      dnsHits,
					lastTS:    lt,
					outbound:  "国内直连",
					ruleGroup: "DNS",
				}
				hostOrder = append(hostOrder, host)
			}
		}
		dnsRows.Close()
	}

	var totalHits int64
	for _, ha := range hostMap {
		totalHits += ha.hits
	}
	if totalHits > resp.Actor.RangeHits {
		resp.Actor.RangeHits = totalHits
	}

	if len(hostOrder) > 0 {
		// Retain top bandwidth sites and top hit-count (DNS) sites up to 200 total.
		byBytes := make([]string, len(hostOrder))
		copy(byBytes, hostOrder)
		sort.Slice(byBytes, func(i, j int) bool {
			hi, hj := hostMap[byBytes[i]], hostMap[byBytes[j]]
			ti, tj := hi.up+hi.down, hj.up+hj.down
			if ti != tj {
				return ti > tj
			}
			return hi.hits > hj.hits
		})

		byHits := make([]string, len(hostOrder))
		copy(byHits, hostOrder)
		sort.Slice(byHits, func(i, j int) bool {
			hi, hj := hostMap[byHits[i]], hostMap[byHits[j]]
			if hi.hits != hj.hits {
				return hi.hits > hj.hits
			}
			return hi.up+hi.down > hj.up+hj.down
		})

		seen := make(map[string]bool, 200)
		chosen := make([]string, 0, min(200, len(hostOrder)))
		for i := 0; i < len(byBytes) && i < 100; i++ {
			h := byBytes[i]
			if !seen[h] {
				seen[h] = true
				chosen = append(chosen, h)
			}
		}
		for i := 0; i < len(byHits) && len(chosen) < 200; i++ {
			h := byHits[i]
			if !seen[h] {
				seen[h] = true
				chosen = append(chosen, h)
			}
		}
		for i := 0; i < len(byBytes) && len(chosen) < 200; i++ {
			h := byBytes[i]
			if !seen[h] {
				seen[h] = true
				chosen = append(chosen, h)
			}
		}

		sort.Slice(chosen, func(i, j int) bool {
			hi, hj := hostMap[chosen[i]], hostMap[chosen[j]]
			ti, tj := hi.up+hi.down, hj.up+hj.down
			if ti != tj {
				return ti > tj
			}
			return hi.hits > hj.hits
		})

		for _, h := range chosen {
			ha := hostMap[h]
			brand, category := classifySite(h, ha.outbound, ha.ruleGroup)
			route := "domestic"
			switch {
			case ha.domBytes > 0 && ha.overseasBytes > 0:
				route = "mixed"
			case ha.overseasBytes > 0:
				route = "overseas"
			case ha.domBytes > 0:
				route = "domestic"
			default:
				// DNS-only hit without measured NetFlow or Mihomo bytes defaults to domestic.
				route = "domestic"
			}
			resp.TopSites = append(resp.TopSites, SiteVisitSummary{
				Host:          h,
				Brand:         brand,
				Category:      category,
				Hits:          ha.hits,
				UploadBytes:   ha.up,
				DownloadBytes: ha.down,
				TotalBytes:    ha.up + ha.down,
				DomesticBytes: ha.domBytes,
				OverseasBytes: ha.overseasBytes,
				Route:         route,
				LastSeenAt:    ha.lastTS,
			})
		}
	}

	// Hourly heatmap AT TIME ZONE 'Asia/Shanghai'.
	resp.HourlyHeatmap = queryHourlyHeatmapLAN(ctx, ip, since, until)
	// IP trail: just the device itself.
	resp.IPTrail = []IPTrailEntry{{
		IP:        ip,
		IsPublic:  isPublicClientIP(ip),
		Active:    false,
		LastSeen:  resp.Actor.LastActiveAt,
		Instances: []string{},
	}}
	if dev, ok := deviceMap[ip]; ok && dev.Site != "" {
		resp.IPTrail[0].Region = dev.Site
	}

	// Categories from top sites.
	resp.Categories = computeCategories(resp.TopSites)
	for i := 0; i < len(resp.Categories) && i < 3; i++ {
		resp.Actor.TopCategories = append(resp.Actor.TopCategories, resp.Categories[i].Category)
	}
}

func buildProxyActorDetail(ctx context.Context, account string, since time.Time, resp *ActorDetailResponse) {
	buildProxyActorDetailRange(ctx, account, since, time.Now().UTC().Add(time.Hour), resp)
}

func buildProxyActorDetailRange(ctx context.Context, account string, since, until time.Time, resp *ActorDetailResponse) {
	userMap := loadAccountUserMap(ctx)
	if info, ok := userMap[account]; ok {
		resp.Actor.DisplayName = info.DisplayName
	}

	if db == nil {
		return
	}

	// Total bytes from proxy_account_minute_stats.
	var lastTS *time.Time
	_ = db.QueryRow(ctx, `
		SELECT COALESCE(SUM(upload_bytes + download_bytes), 0), MAX(bucket_ts)
		FROM proxy_account_minute_stats
		WHERE source = 'hysteria2' AND account = $1 AND bucket_ts >= $2 AND bucket_ts <= $3
	`, account, since, until).Scan(&resp.Actor.RangeBytes, &lastTS)
	resp.Actor.OverseasBytes = resp.Actor.RangeBytes
	if lastTS != nil && !lastTS.IsZero() {
		resp.Actor.LastActiveAt = lastTS.UTC().Format(time.RFC3339)
	}

	// Top sites from proxy_account_host_minute_stats.
	rows, err := db.Query(ctx, `
		SELECT host,
			SUM(hits), SUM(upload_bytes), SUM(download_bytes), MAX(bucket_ts)
		FROM proxy_account_host_minute_stats
		WHERE account = $1 AND bucket_ts >= $2 AND bucket_ts <= $3
		GROUP BY host
		ORDER BY (SUM(upload_bytes) + SUM(download_bytes)) DESC, SUM(hits) DESC
		LIMIT 200
	`, account, since, until)
	if err == nil {
		for rows.Next() {
			var host string
			var hits, up, down int64
			var lastTS time.Time
			if rows.Scan(&host, &hits, &up, &down, &lastTS) != nil {
				continue
			}
			lastSeenStr := lastTS.UTC().Format(time.RFC3339)
			if lastSeenStr > resp.Actor.LastActiveAt {
				resp.Actor.LastActiveAt = lastSeenStr
			}
			brand, cat := classifySite(host, "", "")
			resp.TopSites = append(resp.TopSites, SiteVisitSummary{
				Host:          host,
				Brand:         brand,
				Category:      cat,
				Hits:          hits,
				UploadBytes:   up,
				DownloadBytes: down,
				TotalBytes:    up + down,
				OverseasBytes: up + down,
				Route:         "overseas",
				LastSeenAt:    lastSeenStr,
			})
			resp.Actor.RangeHits += hits
		}
		rows.Close()
	}

	// Hourly heatmap.
	resp.HourlyHeatmap = queryHourlyHeatmapProxy(ctx, account, since, until)

	// IP trail from proxy_account_client_ips.
	rows, err = db.Query(ctx, `
		SELECT client_ip, ip_region, instance, active_conns, first_seen_at, last_seen_at
		FROM proxy_account_client_ips
		WHERE account = $1 AND last_seen_at >= $2 AND first_seen_at <= $3
		ORDER BY last_seen_at DESC
	`, account, since, until)
	if err == nil {
		type ipAgg struct {
			region    string
			active    bool
			firstSeen string
			lastSeen  string
			instances map[string]bool
		}
		ipMap := make(map[string]*ipAgg)
		var ipOrder []string
		for rows.Next() {
			var ip, region, instance string
			var activeConns int
			var firstSeen, lastSeen time.Time
			if rows.Scan(&ip, &region, &instance, &activeConns, &firstSeen, &lastSeen) != nil {
				continue
			}
			ia, ok := ipMap[ip]
			if !ok {
				ia = &ipAgg{instances: make(map[string]bool)}
				ipMap[ip] = ia
				ipOrder = append(ipOrder, ip)
			}
			ia.region = region
			if activeConns > 0 {
				ia.active = true
			}
			fs := firstSeen.UTC().Format(time.RFC3339)
			ls := lastSeen.UTC().Format(time.RFC3339)
			if ia.firstSeen == "" || fs < ia.firstSeen {
				ia.firstSeen = fs
			}
			if ls > ia.lastSeen {
				ia.lastSeen = ls
			}
			if instance != "" {
				ia.instances[instance] = true
			}
		}
		rows.Close()

		for _, ip := range ipOrder {
			ia := ipMap[ip]
			instList := make([]string, 0, len(ia.instances))
			for ins := range ia.instances {
				instList = append(instList, ins)
			}
			sort.Strings(instList)
			isPub := isPublicClientIP(ip)
			if isPub && len(resp.Actor.ClientIPs) < 3 {
				resp.Actor.ClientIPs = append(resp.Actor.ClientIPs, ip)
			}
			if ia.lastSeen > resp.Actor.LastActiveAt {
				resp.Actor.LastActiveAt = ia.lastSeen
			}
			resp.IPTrail = append(resp.IPTrail, IPTrailEntry{
				IP:        ip,
				Region:    ia.region,
				IsPublic:  isPub,
				Active:    ia.active,
				FirstSeen: ia.firstSeen,
				LastSeen:  ia.lastSeen,
				Instances: instList,
			})
		}
	}

	// Categories from top sites.
	resp.Categories = computeCategories(resp.TopSites)
	for i := 0; i < len(resp.Categories) && i < 3; i++ {
		resp.Actor.TopCategories = append(resp.Actor.TopCategories, resp.Categories[i].Category)
	}
}

func queryHourlyHeatmapLAN(ctx context.Context, ip string, since, until time.Time) []HourBucket {
	heatmap := make([]HourBucket, 24)
	for i := range heatmap {
		heatmap[i].Hour = i
	}
	if db == nil {
		return heatmap
	}
	rows, err := db.Query(ctx, `
		SELECT EXTRACT(HOUR FROM bucket_ts AT TIME ZONE 'Asia/Shanghai')::int AS hr,
			COALESCE(SUM(conn_hits), 0),
			COALESCE(SUM(upload_bytes + download_bytes), 0)
		FROM traffic_minute_stats
		WHERE source_ip = $1 AND bucket_ts >= $2 AND bucket_ts <= $3
		GROUP BY hr
	`, ip, since, until)
	if err == nil {
		for rows.Next() {
			var hr int
			var hits, bytes int64
			if rows.Scan(&hr, &hits, &bytes) == nil && hr >= 0 && hr < 24 {
				heatmap[hr].Hits += hits
				heatmap[hr].Bytes += bytes
				heatmap[hr].OverseasBytes += bytes
			}
		}
		rows.Close()
	}

	nfRows, err := db.Query(ctx, `
		SELECT EXTRACT(HOUR FROM bucket_ts AT TIME ZONE 'Asia/Shanghai')::int AS hr,
			COALESCE(SUM(flow_hits), 0),
			COALESCE(SUM(upload_bytes + download_bytes), 0)
		FROM lan_netflow_host_minute_stats
		WHERE source_ip = $1 AND bucket_ts >= $2 AND bucket_ts <= $3
		GROUP BY hr
	`, ip, since, until)
	if err == nil {
		for nfRows.Next() {
			var hr int
			var hits, bytes int64
			if nfRows.Scan(&hr, &hits, &bytes) == nil && hr >= 0 && hr < 24 {
				heatmap[hr].Bytes += bytes
				heatmap[hr].DomesticBytes += bytes
				if heatmap[hr].Hits == 0 {
					heatmap[hr].Hits += hits
				}
			}
		}
		nfRows.Close()
	}

	dnsRows, err := db.Query(ctx, `
		SELECT EXTRACT(HOUR FROM bucket_ts AT TIME ZONE 'Asia/Shanghai')::int AS hr,
			COALESCE(SUM(hits), 0)
		FROM lan_dns_host_minute_stats
		WHERE client_ip = $1 AND bucket_ts >= $2 AND bucket_ts <= $3
		GROUP BY hr
	`, ip, since, until)
	if err == nil {
		for dnsRows.Next() {
			var hr int
			var hits int64
			if dnsRows.Scan(&hr, &hits) == nil && hr >= 0 && hr < 24 {
				heatmap[hr].Hits += hits
			}
		}
		dnsRows.Close()
	}
	return heatmap
}

func queryHourlyHeatmapProxy(ctx context.Context, account string, since, until time.Time) []HourBucket {
	heatmap := make([]HourBucket, 24)
	for i := range heatmap {
		heatmap[i].Hour = i
	}
	if db == nil {
		return heatmap
	}
	rows, err := db.Query(ctx, `
		SELECT EXTRACT(HOUR FROM bucket_ts AT TIME ZONE 'Asia/Shanghai')::int AS hr,
			COALESCE(SUM(hits), 0),
			COALESCE(SUM(upload_bytes + download_bytes), 0)
		FROM proxy_account_host_minute_stats
		WHERE account = $1 AND bucket_ts >= $2 AND bucket_ts <= $3
		GROUP BY hr
	`, account, since, until)
	if err == nil {
		for rows.Next() {
			var hr int
			var hits, bytes int64
			if rows.Scan(&hr, &hits, &bytes) == nil && hr >= 0 && hr < 24 {
				heatmap[hr].Hits = hits
				heatmap[hr].Bytes = bytes
				heatmap[hr].OverseasBytes = bytes
			}
		}
		rows.Close()
	}
	return heatmap
}

func computeCategories(sites []SiteVisitSummary) []CategoryBreakdown {
	type catAcc struct {
		hits          int64
		bytes         int64
		domesticBytes int64
		overseasBytes int64
	}
	catMap := make(map[string]*catAcc)
	for _, s := range sites {
		ca := catMap[s.Category]
		if ca == nil {
			ca = &catAcc{}
			catMap[s.Category] = ca
		}
		ca.hits += s.Hits
		ca.bytes += s.TotalBytes
		ca.domesticBytes += s.DomesticBytes
		ca.overseasBytes += s.OverseasBytes
	}

	out := make([]CategoryBreakdown, 0, len(catMap))
	var totalBytes, totalHits, bytesBearingHits int64
	for _, ca := range catMap {
		totalBytes += ca.bytes
		totalHits += ca.hits
	}
	for _, s := range sites {
		if s.TotalBytes > 0 {
			bytesBearingHits += s.Hits
		}
	}
	useBytes := totalBytes > 0 && (totalHits == 0 || bytesBearingHits*2 >= totalHits)

	for cat, ca := range catMap {
		var pct float64
		if useBytes && totalBytes > 0 {
			pct = float64(ca.bytes) / float64(totalBytes) * 100
		} else if totalHits > 0 {
			pct = float64(ca.hits) / float64(totalHits) * 100
		}
		out = append(out, CategoryBreakdown{
			Category:      cat,
			Hits:          ca.hits,
			Bytes:         ca.bytes,
			DomesticBytes: ca.domesticBytes,
			OverseasBytes: ca.overseasBytes,
			Pct:           pct,
		})
	}

	sort.Slice(out, func(i, j int) bool {
		if useBytes && out[i].Bytes != out[j].Bytes {
			return out[i].Bytes > out[j].Bytes
		}
		if out[i].Hits != out[j].Hits {
			return out[i].Hits > out[j].Hits
		}
		return out[i].Bytes > out[j].Bytes
	})
	return out
}
