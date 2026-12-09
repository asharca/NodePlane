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
	RangeHits     int64     `json:"range_hits"`
	LastActiveAt  string    `json:"last_active_at"`
	ClientIPs     []string  `json:"client_ips,omitempty"`
	TopCategories []string  `json:"top_categories,omitempty"`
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
	Instances  []string  `json:"instances,omitempty"`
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
	LastSeenAt    string `json:"last_seen_at"`
}

type CategoryBreakdown struct {
	Category string  `json:"category"`
	Hits     int64   `json:"hits"`
	Bytes    int64   `json:"bytes"`
	Pct      float64 `json:"pct"`
}

type HourBucket struct {
	Hour int   `json:"hour"`
	Hits int64 `json:"hits"`
	Bytes int64 `json:"bytes"`
}

type IPTrailEntry struct {
	IP        string   `json:"ip"`
	Region    string   `json:"region"`
	IsPublic  bool     `json:"is_public"`
	Active    bool     `json:"active"`
	FirstSeen string   `json:"first_seen"`
	LastSeen  string   `json:"last_seen"`
	Instances []string `json:"instances,omitempty"`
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
	var allItems []LiveActivityItem
	var statuses []ProxySourceStatus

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
			srcIP := c.Metadata.SourceIP
			if infraIPs[srcIP] {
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
					host := normalizeTrafficHost(it.Host)
					if isNoiseTrafficHost(host) {
						continue
					}
					brand, category := classifySite(host, it.Outbound, it.RuleGroup)

					name := ""
					if info, ok := userMap[it.Account]; ok {
						name = info.DisplayName
					}

					items = append(items, LiveActivityItem{
						ActorKind: ActorKindProxy,
						ActorKey:  it.Account,
						ActorName: name,
						ActorSite: "",
						Host:      host,
						Brand:     brand,
						Category:  category,
						Outbound:  it.Outbound,
						RuleGroup: it.RuleGroup,
						Network:   it.Network,
						Port:      it.Port,
						Upload:    it.Upload,
						Download:  it.Download,
						Hits:      it.Hits,
						StartedAt: it.StartedAt,
						LastSeenAt: it.LastSeen,
						SourceIP:  it.ClientIP,
						Instances: []string{it.Instance},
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
				instSet[ins] = true
			}
			m[k] = &mergeVal{item: it, inst: instSet}
			keys = append(keys, k)
			continue
		}
		v.item.Upload += it.Upload
		v.item.Download += it.Download
		v.item.Hits += it.Hits
		for _, ins := range it.Instances {
			v.inst[ins] = true
		}
		if it.StartedAt != "" && (v.item.StartedAt == "" || it.StartedAt < v.item.StartedAt) {
			v.item.StartedAt = it.StartedAt
		}
		if it.LastSeenAt != "" && it.LastSeenAt > v.item.LastSeenAt {
			v.item.LastSeenAt = it.LastSeenAt
		}
		// Keep primary outbound/rule_group/source_ip from the first entry.
	}

	out := make([]LiveActivityItem, 0, len(keys))
	for _, k := range keys {
		v := m[k]
		if len(v.inst) > 0 {
			sorted := make([]string, 0, len(v.inst))
			for ins := range v.inst {
				sorted = append(sorted, ins)
			}
			sort.Strings(sorted)
			v.item.Instances = sorted
		}
		out = append(out, v.item)
	}
	return out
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

	var filtered []LiveActivityItem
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

	since, _ := resolveRange(p.Range)
	live := fetchLiveActivity(ctx, claims.UserID)

	// Build online map from live data.
	type actorOnline struct {
		count      int
		host       string
		brand      string
		totalBytes int64
	}
	actorOnlines := make(map[string]*actorOnline) // "kind:key"
	for _, it := range live.Items {
		ak := fmt.Sprintf("%s:%s", it.ActorKind, it.ActorKey)
		ao := actorOnlines[ak]
		if ao == nil {
			ao = &actorOnline{}
			actorOnlines[ak] = ao
		}
		ao.count++
		bytes := it.Upload + it.Download
		if bytes > ao.totalBytes {
			ao.totalBytes = bytes
			ao.host = it.Host
			ao.brand = it.Brand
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
		a := &ActorSummary{Kind: kind, Key: key}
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
				WHERE bucket_ts >= $1
				GROUP BY source_ip
			`, since)
			if err == nil {
				for rows.Next() {
					var ip string
					var bytes, hits int64
					var lastTS time.Time
					if err := rows.Scan(&ip, &bytes, &hits, &lastTS); err != nil {
						continue
					}
					if infraIPs[ip] {
						continue
					}
					a := addActor(ActorKindLAN, ip)
					a.RangeBytes = bytes
					a.RangeHits = hits
					a.LastActiveAt = lastTS.UTC().Format(time.RFC3339)
				}
				rows.Close()
			}
		}

		// Ensure online LAN devices appear even with 0 range bytes.
		for _, it := range live.Items {
			if it.ActorKind != ActorKindLAN {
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
				a.CurrentHost = ao.host
				a.CurrentBrand = ao.brand
			}
		}

		// Compute TopCategories for LAN actors from traffic_minute_stats.
		if db != nil {
			for ak, a := range actors {
				if a.Kind != ActorKindLAN {
					continue
				}
				a.TopCategories = queryLANTopCategories(ctx, a.Key, since)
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
				WHERE source = 'hysteria2' AND bucket_ts >= $1
				GROUP BY account
			`, since)
			if err == nil {
				for rows.Next() {
					var acc string
					var bytes int64
					var lastTS time.Time
					if err := rows.Scan(&acc, &bytes, &lastTS); err != nil {
						continue
					}
					a := addActor(ActorKindProxy, acc)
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
				WHERE bucket_ts >= $1
				GROUP BY account
			`, since)
			if err == nil {
				for rows.Next() {
					var acc string
					var hits int64
					var lastTS time.Time
					if err := rows.Scan(&acc, &hits, &lastTS); err != nil {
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
				WHERE last_seen_at >= $1
				ORDER BY account, last_seen_at DESC
			`, since)
			if err == nil {
				ipsByAccount := make(map[string][]string)
				for rows.Next() {
					var acc, ip string
					if rows.Scan(&acc, &ip) == nil && isPublicClientIP(ip) {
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
			if it.ActorKind != ActorKindProxy {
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
				a.CurrentHost = ao.host
				a.CurrentBrand = ao.brand
			}

			// TopCategories from proxy_account_host_minute_stats.
			if db != nil {
				a.TopCategories = queryProxyTopCategories(ctx, a.Key, since)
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

func queryLANTopCategories(ctx context.Context, ip string, since time.Time) []string {
	rows, err := db.Query(ctx, `
		SELECT host, outbound, rule_group, SUM(upload_bytes + download_bytes) AS bytes
		FROM traffic_minute_stats
		WHERE source_ip = $1 AND bucket_ts >= $2
		GROUP BY host, outbound, rule_group
		ORDER BY bytes DESC
		LIMIT 50
	`, ip, since)
	if err != nil {
		return nil
	}
	defer rows.Close()
	catBytes := make(map[string]int64)
	for rows.Next() {
		var host, outbound, rg string
		var b int64
		if rows.Scan(&host, &outbound, &rg, &b) == nil {
			_, cat := classifySite(host, outbound, rg)
			catBytes[cat] += b
		}
	}
	return topNCategories(catBytes, 3)
}

func queryProxyTopCategories(ctx context.Context, account string, since time.Time) []string {
	rows, err := db.Query(ctx, `
		SELECT host, SUM(upload_bytes + download_bytes) AS bytes, SUM(hits) AS h
		FROM proxy_account_host_minute_stats
		WHERE account = $1 AND bucket_ts >= $2
		GROUP BY host
		ORDER BY bytes DESC, h DESC
		LIMIT 50
	`, account, since)
	if err != nil {
		return nil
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

	since, _ := resolveRange(p.Range)
	ak := ActorKind(kind)

	resp := &ActorDetailResponse{
		Range: p.Range,
		Actor: ActorSummary{Kind: ak, Key: key},
	}

	if ak == ActorKindLAN {
		buildLANActorDetail(ctx, key, since, resp)
	} else {
		buildProxyActorDetail(ctx, key, since, resp)
	}

	// Live sessions from fetchLiveActivity.
	live := fetchLiveActivity(ctx, "")
	for _, it := range live.Items {
		if it.ActorKind == ak && it.ActorKey == key {
			resp.LiveSessions = append(resp.LiveSessions, it)
		}
	}

	// Set online from live sessions count.
	if len(resp.LiveSessions) > 0 {
		resp.Actor.Online = true
		resp.Actor.OnlineCount = len(resp.LiveSessions)
		// Pick current host from largest live session.
		var maxBytes int64
		for _, s := range resp.LiveSessions {
			if b := s.Upload + s.Download; b > maxBytes {
				maxBytes = b
				resp.Actor.CurrentHost = s.Host
				resp.Actor.CurrentBrand = s.Brand
			}
		}
	}

	return resp, nil
}

func buildLANActorDetail(ctx context.Context, ip string, since time.Time, resp *ActorDetailResponse) {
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

	// Total bytes and hits.
	_ = db.QueryRow(ctx, `
		SELECT COALESCE(SUM(upload_bytes + download_bytes), 0), COALESCE(SUM(conn_hits), 0), MAX(bucket_ts)
		FROM traffic_minute_stats WHERE source_ip = $1 AND bucket_ts >= $2
	`, ip, since).Scan(&resp.Actor.RangeBytes, &resp.Actor.RangeHits, new(*time.Time))

	// Top sites with dominant outbound/rule_group per host.
	rows, err := db.Query(ctx, `
		SELECT host, outbound, rule_group,
			SUM(upload_bytes) AS up, SUM(download_bytes) AS down,
			SUM(conn_hits) AS hits, MAX(bucket_ts) AS last_ts
		FROM traffic_minute_stats
		WHERE source_ip = $1 AND bucket_ts >= $2
		GROUP BY host, outbound, rule_group
		ORDER BY (SUM(upload_bytes) + SUM(download_bytes)) DESC, SUM(conn_hits) DESC
	`, ip, since)
	if err == nil {
		// Aggregate per host, picking dominant outbound/rule_group by bytes.
		type hostAgg struct {
			up, down, hits int64
			lastTS         string
			outbound       string
			ruleGroup      string
			bestBytes      int64
		}
		hostMap := make(map[string]*hostAgg)
		var hostOrder []string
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

		// Now build TopSites sorted by total bytes desc.
		type sortItem struct {
			host  string
			total int64
		}
		sortList := make([]sortItem, 0, len(hostOrder))
		for _, h := range hostOrder {
			ha := hostMap[h]
			sortList = append(sortList, sortItem{h, ha.up + ha.down})
		}
		sort.Slice(sortList, func(i, j int) bool { return sortList[i].total > sortList[j].total })

		limit := 200
		if len(sortList) < limit {
			limit = len(sortList)
		}
		for i := range limit {
			h := sortList[i].host
			ha := hostMap[h]
			brand, category := classifySite(h, ha.outbound, ha.ruleGroup)
			resp.TopSites = append(resp.TopSites, SiteVisitSummary{
				Host:          h,
				Brand:         brand,
				Category:      category,
				Hits:          ha.hits,
				UploadBytes:   ha.up,
				DownloadBytes: ha.down,
				TotalBytes:    ha.up + ha.down,
				LastSeenAt:    ha.lastTS,
			})
		}
	}

	// Hourly heatmap AT TIME ZONE 'Asia/Shanghai'.
	resp.HourlyHeatmap = queryHourlyHeatmapLAN(ctx, ip, since)

	// IP trail: just the device itself.
	resp.IPTrail = []IPTrailEntry{{
		IP:       ip,
		IsPublic: isPublicClientIP(ip),
		Active:   true,
		LastSeen: time.Now().UTC().Format(time.RFC3339),
	}}
	if dev, ok := deviceMap[ip]; ok && dev.Site != "" {
		resp.IPTrail[0].Region = dev.Site
	}

	// Categories from top sites.
	resp.Categories = computeCategories(resp.TopSites)
}

func buildProxyActorDetail(ctx context.Context, account string, since time.Time, resp *ActorDetailResponse) {
	userMap := loadAccountUserMap(ctx)
	if info, ok := userMap[account]; ok {
		resp.Actor.DisplayName = info.DisplayName
	}

	if db == nil {
		return
	}

	// Total bytes from proxy_account_minute_stats.
	_ = db.QueryRow(ctx, `
		SELECT COALESCE(SUM(upload_bytes + download_bytes), 0), MAX(bucket_ts)
		FROM proxy_account_minute_stats
		WHERE source = 'hysteria2' AND account = $1 AND bucket_ts >= $2
	`, account, since).Scan(&resp.Actor.RangeBytes, new(*time.Time))

	// Top sites from proxy_account_host_minute_stats.
	rows, err := db.Query(ctx, `
		SELECT host,
			SUM(hits), SUM(upload_bytes), SUM(download_bytes), MAX(bucket_ts)
		FROM proxy_account_host_minute_stats
		WHERE account = $1 AND bucket_ts >= $2
		GROUP BY host
		ORDER BY (SUM(upload_bytes) + SUM(download_bytes)) DESC, SUM(hits) DESC
		LIMIT 200
	`, account, since)
	if err == nil {
		for rows.Next() {
			var host string
			var hits, up, down int64
			var lastTS time.Time
			if rows.Scan(&host, &hits, &up, &down, &lastTS) != nil {
				continue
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
				LastSeenAt:    lastTS.UTC().Format(time.RFC3339),
			})
			resp.Actor.RangeHits += hits
		}
		rows.Close()
	}

	// Hourly heatmap.
	resp.HourlyHeatmap = queryHourlyHeatmapProxy(ctx, account, since)

	// IP trail from proxy_account_client_ips.
	rows, err = db.Query(ctx, `
		SELECT client_ip, ip_region, instance, active_conns, first_seen_at, last_seen_at
		FROM proxy_account_client_ips
		WHERE account = $1 AND last_seen_at >= $2
		ORDER BY last_seen_at DESC
	`, account, since)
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
			var instList []string
			for ins := range ia.instances {
				instList = append(instList, ins)
			}
			sort.Strings(instList)
			resp.IPTrail = append(resp.IPTrail, IPTrailEntry{
				IP:        ip,
				Region:    ia.region,
				IsPublic:  isPublicClientIP(ip),
				Active:    ia.active,
				FirstSeen: ia.firstSeen,
				LastSeen:  ia.lastSeen,
				Instances: instList,
			})
		}
	}

	// Categories from top sites.
	resp.Categories = computeCategories(resp.TopSites)
}

func queryHourlyHeatmapLAN(ctx context.Context, ip string, since time.Time) []HourBucket {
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
		WHERE source_ip = $1 AND bucket_ts >= $2
		GROUP BY hr
	`, ip, since)
	if err != nil {
		return heatmap
	}
	defer rows.Close()
	for rows.Next() {
		var hr int
		var hits, bytes int64
		if rows.Scan(&hr, &hits, &bytes) == nil && hr >= 0 && hr < 24 {
			heatmap[hr].Hits = hits
			heatmap[hr].Bytes = bytes
		}
	}
	return heatmap
}

func queryHourlyHeatmapProxy(ctx context.Context, account string, since time.Time) []HourBucket {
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
		WHERE account = $1 AND bucket_ts >= $2
		GROUP BY hr
	`, account, since)
	if err != nil {
		return heatmap
	}
	defer rows.Close()
	for rows.Next() {
		var hr int
		var hits, bytes int64
		if rows.Scan(&hr, &hits, &bytes) == nil && hr >= 0 && hr < 24 {
			heatmap[hr].Hits = hits
			heatmap[hr].Bytes = bytes
		}
	}
	return heatmap
}

func computeCategories(sites []SiteVisitSummary) []CategoryBreakdown {
	type catAcc struct {
		hits  int64
		bytes int64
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
	}

	out := make([]CategoryBreakdown, 0, len(catMap))
	var totalBytes, totalHits int64
	for _, ca := range catMap {
		totalBytes += ca.bytes
		totalHits += ca.hits
	}
	useBytes := totalBytes > 0

	for cat, ca := range catMap {
		var pct float64
		if useBytes && totalBytes > 0 {
			pct = float64(ca.bytes) / float64(totalBytes) * 100
		} else if !useBytes && totalHits > 0 {
			pct = float64(ca.hits) / float64(totalHits) * 100
		}
		out = append(out, CategoryBreakdown{
			Category: cat,
			Hits:     ca.hits,
			Bytes:    ca.bytes,
			Pct:      pct,
		})
	}

	sort.Slice(out, func(i, j int) bool {
		if out[i].Bytes != out[j].Bytes {
			return out[i].Bytes > out[j].Bytes
		}
		return out[i].Hits > out[j].Hits
	})
	return out
}
