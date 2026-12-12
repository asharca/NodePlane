package gateway

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"encore.dev/beta/errs"
	"encore.dev/rlog"
)

// --- Endpoint config ---

type hysteriaClientIPEndpoint struct {
	Label string // empty for bare URLs
	URL   string
}

// parseClientIPEndpoints supports both bare URL and "label=url" formats,
// comma-separated. Bare URLs must start with http:// or https://.
func parseClientIPEndpoints(raw string) []hysteriaClientIPEndpoint {
	var out []hysteriaClientIPEndpoint
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if strings.HasPrefix(part, "http://") || strings.HasPrefix(part, "https://") {
			// bare URL
			out = append(out, hysteriaClientIPEndpoint{Label: "", URL: strings.TrimRight(part, "/")})
			continue
		}
		// label=url format
		eq := strings.IndexByte(part, '=')
		if eq <= 0 {
			continue
		}
		label := strings.TrimSpace(part[:eq])
		u := strings.TrimRight(strings.TrimSpace(part[eq+1:]), "/")
		if label != "" && u != "" {
			out = append(out, hysteriaClientIPEndpoint{Label: label, URL: u})
		}
	}
	return out
}

// --- Public IP detection ---

var (
	cgnatPrefix  = netip.MustParsePrefix("100.64.0.0/10")  // RFC 6598 Shared Address Space
	fakeIPPrefix = netip.MustParsePrefix("198.18.0.0/15")  // RFC 2544 / Mihomo Fake-IP
)

// isPublicClientIP returns true iff the IP address is a globally routable public IP.
// It normalizes IPv4-mapped IPv6 addresses before checking.
func isPublicClientIP(raw string) bool {
	addr, err := netip.ParseAddr(raw)
	if err != nil {
		return false
	}
	addr = addr.Unmap() // normalize ::ffff:a.b.c.d -> a.b.c.d
	return !addr.IsUnspecified() &&
		!addr.IsLoopback() &&
		!addr.IsMulticast() &&
		!addr.IsLinkLocalUnicast() &&
		!addr.IsLinkLocalMulticast() &&
		!addr.IsPrivate() &&
		!cgnatPrefix.Contains(addr) &&
		!fakeIPPrefix.Contains(addr)
}

// --- IP geolocation ---

// geoCache holds ip -> region string to avoid repeated API calls.
var geoCache sync.Map

// geoClient is used for ip-api.com lookups.
var geoClient = &http.Client{Timeout: 3 * time.Second}

// lookupClientIPRegionFn is the testable seam for IP geolocation.
var lookupClientIPRegionFn = fetchClientIPRegion

// fetchClientIPRegion resolves a concise Chinese IP region string, preferring a
// domestic HTTPS endpoint (Baidu Opendata) so direct backend requests inside
// China succeed, and falling back to ip-api.com if empty.
func fetchClientIPRegion(ctx context.Context, ip string) string {
	if region := fetchBaiduIPRegion(ctx, ip); region != "" {
		return region
	}
	return fetchIPAPIRegion(ctx, ip)
}

func formatBaiduLocation(loc string) string {
	fields := strings.Fields(strings.TrimSpace(loc))
	if len(fields) == 0 {
		return ""
	}
	if len(fields) == 1 {
		return fields[0]
	}
	return strings.Join(fields[:len(fields)-1], " ") + " · " + fields[len(fields)-1]
}

func fetchBaiduIPRegion(ctx context.Context, ip string) string {
	tctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()

	endpoint := "https://opendata.baidu.com/api.php?query=" + url.QueryEscape(ip) + "&co=&resource_id=6006&oe=utf8"
	req, err := http.NewRequestWithContext(tctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return ""
	}
	resp, err := geoClient.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return ""
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if err != nil {
		return ""
	}
	var r struct {
		Status string `json:"status"`
		Data   []struct {
			Location string `json:"location"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &r); err != nil || r.Status != "0" || len(r.Data) == 0 {
		return ""
	}
	return formatBaiduLocation(r.Data[0].Location)
}

func fetchIPAPIRegion(ctx context.Context, ip string) string {
	tctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(tctx, http.MethodGet,
		"http://ip-api.com/json/"+ip+"?lang=zh-CN&fields=status,country,regionName,city,isp", nil)
	if err != nil {
		return ""
	}
	resp, err := geoClient.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return ""
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if err != nil {
		return ""
	}
	var r struct {
		Status     string `json:"status"`
		Country    string `json:"country"`
		RegionName string `json:"regionName"`
		City       string `json:"city"`
		ISP        string `json:"isp"`
	}
	if err := json.Unmarshal(body, &r); err != nil || r.Status != "success" {
		return ""
	}
	return formatIPRegion(r.Country, r.RegionName, r.City, r.ISP)
}

// formatIPRegion builds a concise Chinese region label from ip-api.com fields:
//   - Skips country when it is China and more-specific info is available.
//   - Deduplicates city when it equals regionName.
//   - Appends " · <isp>" when non-empty.
//
// Example output: "贵州 遵义 · 中国移动"
func formatIPRegion(country, regionName, city, isp string) string {
	var parts []string

	// Omit country for China when we have province/city.
	isChina := country == "中国" || country == "China"
	if !isChina || (regionName == "" && city == "") {
		if country != "" {
			parts = append(parts, country)
		}
	}

	if regionName != "" {
		parts = append(parts, regionName)
	}
	// Skip city when it duplicates regionName.
	if city != "" && city != regionName {
		parts = append(parts, city)
	}

	result := strings.Join(parts, " ")
	if isp != "" {
		if result != "" {
			result += " · " + isp
		} else {
			result = isp
		}
	}
	return result
}

// --- Account → user mapping ---

type accountUserInfo struct {
	DisplayName string
	Remark      string
}

// loadAccountUserMap queries gateway_user_shares for hysteria2 account bindings,
// returning a map from proxy account name to user display info.
// When multiple shares bind the same account, the first (enabled/latest) wins.
func loadAccountUserMap(ctx context.Context) map[string]accountUserInfo {
	result := make(map[string]accountUserInfo)
	if db == nil {
		return result
	}
	rows, err := db.Query(ctx, `
		SELECT name, remark, bound_proxy_account
		FROM gateway_user_shares
		WHERE bound_proxy_source = 'hysteria2' AND bound_proxy_account <> ''
		ORDER BY enabled DESC, updated_at DESC
	`)
	if err != nil {
		return result
	}
	defer rows.Close()
	for rows.Next() {
		var name, remark, account string
		if err := rows.Scan(&name, &remark, &account); err != nil {
			continue
		}
		if _, exists := result[account]; exists {
			continue // first (enabled/latest) wins
		}
		remark = strings.TrimSpace(strings.ReplaceAll(remark, "从 Celerity 自动同步", ""))
		result[account] = accountUserInfo{DisplayName: name, Remark: remark}
	}
	return result
}

// --- Sidecar response types ---

type hy2ClientEntry struct {
	Instance       string `json:"instance"`
	Account        string `json:"account"`
	IP             string `json:"ip"`
	Active         bool   `json:"active"`
	ActiveSessions int    `json:"active_sessions"`
	ConnectCount   int64  `json:"connect_count"`
	FirstSeen      string `json:"first_seen"`
	LastSeen       string `json:"last_seen"`
}

type hy2ClientIPResponse struct {
	Clients []hy2ClientEntry `json:"clients"`
}

// --- Polling ---

// pollHysteriaClientIPsOnce fetches client IP data from all configured sidecar
// endpoints and upserts into proxy_account_client_ips, then backfills ip_region.
func pollHysteriaClientIPsOnce(ctx context.Context) {
	raw := os.Getenv("HYSTERIA_CLIENT_IP_ENDPOINTS")
	endpoints := parseClientIPEndpoints(raw)
	if len(endpoints) == 0 || db == nil {
		return
	}
	secret := strings.TrimSpace(os.Getenv("HYSTERIA_STATS_SECRET"))
	client := &http.Client{Timeout: 5 * time.Second}

	fetched := false
	for _, ep := range endpoints {
		var payload hy2ClientIPResponse
		if err := fetchHysteriaJSON(ctx, client, ep.URL, secret, &payload); err != nil {
			rlog.Warn("failed to fetch hysteria client IPs", "url", ep.URL, "err", err)
			continue
		}
		fetched = true
		if err := upsertClientIPsForEndpoint(ctx, ep, payload.Clients); err != nil {
			rlog.Warn("failed to upsert hysteria client IPs", "err", err)
		}
	}

	if fetched {
		if err := backfillClientIPRegions(ctx); err != nil {
			rlog.Warn("failed to backfill client IP regions", "err", err)
		}
	}
}

// upsertClientIPsForEndpoint applies one sidecar response within a DB transaction:
//   - Resets active_conns=0 for all instances seen in the response (or for the
//     endpoint label when the response is empty and the endpoint has a label).
//   - Upserts each client record with GREATEST/LEAST conflict resolution.
func upsertClientIPsForEndpoint(ctx context.Context, ep hysteriaClientIPEndpoint, clients []hy2ClientEntry) error {
	if db == nil {
		return nil
	}
	tx, err := db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	// Empty response: reset only the labeled instance (if any), then commit.
	if len(clients) == 0 {
		if ep.Label != "" {
			if _, err := tx.Exec(ctx,
				`UPDATE proxy_account_client_ips SET active_conns = 0 WHERE source = 'hysteria2' AND instance = $1`,
				ep.Label,
			); err != nil {
				return err
			}
		}
		return tx.Commit()
	}

	// Collect distinct instance names from the response.
	seen := map[string]struct{}{}
	for _, c := range clients {
		if c.Instance != "" {
			seen[c.Instance] = struct{}{}
		}
	}
	// Reset active_conns for each seen instance so stale connections clear out.
	for inst := range seen {
		if _, err := tx.Exec(ctx,
			`UPDATE proxy_account_client_ips SET active_conns = 0 WHERE source = 'hysteria2' AND instance = $1`,
			inst,
		); err != nil {
			return err
		}
	}

	now := time.Now().UTC()
	for _, c := range clients {
		activeSessions := c.ActiveSessions
		activeConns := 0
		if c.Active {
			activeConns = activeSessions
			if activeConns <= 0 {
				activeConns = 1
			}
		}

		firstSeen := now
		if t, err2 := time.Parse(time.RFC3339, c.FirstSeen); err2 == nil {
			firstSeen = t.UTC()
		}
		lastSeen := now
		if t, err2 := time.Parse(time.RFC3339, c.LastSeen); err2 == nil {
			lastSeen = t.UTC()
		}

		// Use any cached region to populate the initial row.
		region := ""
		if v, ok := geoCache.Load(c.IP); ok {
			region = v.(string)
		}

		if _, err := tx.Exec(ctx, `
			INSERT INTO proxy_account_client_ips
				(source, instance, account, client_ip, ip_region, active_conns, connect_count, first_seen_at, last_seen_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
			ON CONFLICT (source, instance, account, client_ip) DO UPDATE SET
				active_conns  = EXCLUDED.active_conns,
				connect_count = GREATEST(proxy_account_client_ips.connect_count, EXCLUDED.connect_count),
				first_seen_at = LEAST(proxy_account_client_ips.first_seen_at, EXCLUDED.first_seen_at),
				last_seen_at  = GREATEST(proxy_account_client_ips.last_seen_at, EXCLUDED.last_seen_at),
				ip_region     = CASE
					WHEN proxy_account_client_ips.ip_region <> '' THEN proxy_account_client_ips.ip_region
					ELSE EXCLUDED.ip_region
				END
		`, "hysteria2", c.Instance, c.Account, c.IP, region, activeConns, c.ConnectCount, firstSeen, lastSeen); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// backfillClientIPRegions looks up geo regions for up to 8 public IPs that
// currently have ip_region = '' and writes the result back to all matching rows.
func backfillClientIPRegions(ctx context.Context) error {
	if db == nil {
		return nil
	}
	rows, err := db.Query(ctx, `
		SELECT client_ip
		FROM (
			SELECT client_ip, MAX(active_conns) AS mc, MAX(last_seen_at) AS ls
			FROM proxy_account_client_ips
			WHERE ip_region = ''
			GROUP BY client_ip
			ORDER BY mc DESC, ls DESC
			LIMIT 8
		) sub
	`)
	if err != nil {
		return err
	}
	var ips []string
	for rows.Next() {
		var ip string
		if err := rows.Scan(&ip); err == nil {
			ips = append(ips, ip)
		}
	}
	rows.Close()

	for _, ip := range ips {
		if !isPublicClientIP(ip) {
			continue
		}
		region := ""
		if v, ok := geoCache.Load(ip); ok {
			region = v.(string)
		} else {
			region = lookupClientIPRegionFn(ctx, ip)
			if region != "" {
				geoCache.Store(ip, region)
			}
		}
		if region == "" {
			continue
		}
		if _, err := db.Exec(ctx,
			`UPDATE proxy_account_client_ips SET ip_region = $1 WHERE client_ip = $2 AND ip_region = ''`,
			region, ip,
		); err != nil {
			rlog.Warn("failed to update ip_region", "ip", ip, "err", err)
		}
	}
	return nil
}

// --- Traffic breakdown detail ---

// buildClientIPDetailMap builds Detail strings for Hysteria2 source IPs.
// 127.0.0.1 maps to the hy2-renhedata instance; 192.168.122.1 maps to others.
func buildClientIPDetailMap(ctx context.Context, since time.Time) map[string]string {
	return buildClientIPDetailMapRange(ctx, since, time.Now().UTC().Add(time.Hour))
}

func buildClientIPDetailMapRange(ctx context.Context, since, until time.Time) map[string]string {
	result := make(map[string]string)
	if db == nil {
		return result
	}
	userMap := loadAccountUserMap(ctx)
	type target struct {
		ip      string
		inst    string
		negInst bool
	}
	targets := []target{
		{"127.0.0.1", "hy2-renhedata", false},
		{"192.168.122.1", "hy2-renhedata", true},
	}
	for _, t := range targets {
		detail := buildSingleClientIPDetailRange(ctx, since, until, t.inst, t.negInst, userMap)
		if detail != "" {
			result[t.ip] = detail
		}
	}
	return result
}

// buildSingleClientIPDetail queries proxy_account_client_ips to build a concise
// detail string listing correlated accounts and distinct public IP count.
func buildSingleClientIPDetail(ctx context.Context, since time.Time, instance string, negateInst bool, userMap map[string]accountUserInfo) string {
	return buildSingleClientIPDetailRange(ctx, since, time.Now().UTC().Add(time.Hour), instance, negateInst, userMap)
}

func buildSingleClientIPDetailRange(ctx context.Context, since, until time.Time, instance string, negateInst bool, userMap map[string]accountUserInfo) string {
	cond := "instance = $3"
	if negateInst {
		cond = "instance <> $3"
	}
	rows, err := db.Query(ctx, `
		SELECT DISTINCT account, client_ip
		FROM proxy_account_client_ips
		WHERE last_seen_at >= $1 AND first_seen_at <= $2 AND `+cond,
		since, until, instance)
	if err != nil {
		return ""
	}
	defer rows.Close()

	accountSet := make(map[string]struct{})
	publicIPs := make(map[string]struct{})
	for rows.Next() {
		var account, ip string
		if err := rows.Scan(&account, &ip); err != nil {
			continue
		}
		accountSet[account] = struct{}{}
		if isPublicClientIP(ip) {
			publicIPs[ip] = struct{}{}
		}
	}
	rows.Close()

	if len(accountSet) == 0 {
		return ""
	}

	// Sort accounts for deterministic output.
	accounts := make([]string, 0, len(accountSet))
	for a := range accountSet {
		accounts = append(accounts, a)
	}
	sort.Strings(accounts)

	// Format account label.
	var sb strings.Builder
	sb.WriteString("关联 ")
	maxShow := 2
	if len(accounts) == 1 {
		maxShow = 1
	}
	shown := make([]string, 0, maxShow)
	for i, a := range accounts {
		if i >= maxShow {
			break
		}
		if info, ok := userMap[a]; ok && info.DisplayName != "" {
			if info.DisplayName == a || strings.Contains(info.DisplayName, a) {
				shown = append(shown, info.DisplayName)
			} else {
				shown = append(shown, fmt.Sprintf("%s(%s)", info.DisplayName, a))
			}
		} else {
			shown = append(shown, a)
		}
	}
	sb.WriteString(strings.Join(shown, "、"))
	if len(accounts) > maxShow {
		sb.WriteString(fmt.Sprintf(" 等 %d 位用户", len(accounts)))
	}

	if len(publicIPs) > 0 {
		sb.WriteString(fmt.Sprintf(" · %d 个公网 IP", len(publicIPs)))
	}
	return sb.String()
}

// --- ListProxyClientIPs API ---

type ProxyClientIPsParams struct {
	Range      string `query:"range"`
	PublicOnly bool   `query:"public_only"`
}

type ProxyClientIPRecord struct {
	ClientIP          string   `json:"client_ip"`
	IsPublic          bool     `json:"is_public"`
	Region            string   `json:"region"`
	Source            string   `json:"source"`
	Account           string   `json:"account"`
	UserDisplayName   string   `json:"user_display_name"`
	UserRemark        string   `json:"user_remark,omitempty"`
	Instances         []string `json:"instances"`
	Active            bool     `json:"active"`
	ActiveConns       int      `json:"active_conns"`
	ConnectCount      int64    `json:"connect_count"`
	AccountRangeBytes int64    `json:"account_range_bytes"`
	FirstSeenAt       string   `json:"first_seen_at"`
	LastSeenAt        string   `json:"last_seen_at"`
}

type ProxyClientIPsResponse struct {
	Range           string                `json:"range"`
	PublicOnly      bool                  `json:"public_only"`
	OnlinePublicIPs int                   `json:"online_public_ips"`
	ActiveUsers     int                   `json:"active_users"`
	Records         []ProxyClientIPRecord `json:"records"`
}

//encore:api auth method=GET path=/gateway/proxy-client-ips
func ListProxyClientIPs(ctx context.Context, p *ProxyClientIPsParams) (*ProxyClientIPsResponse, error) {
	if _, err := requireAuthUser(); err != nil {
		return nil, err
	}
	rng := "24h"
	publicOnly := false
	if p != nil {
		if strings.TrimSpace(p.Range) != "" {
			rng = strings.TrimSpace(p.Range)
		}
		publicOnly = p.PublicOnly
	}
	return listProxyClientIPsImpl(ctx, rng, publicOnly)
}

// listProxyClientIPsImpl is the testable core of ListProxyClientIPs.
func listProxyClientIPsImpl(ctx context.Context, rng string, publicOnly bool) (*ProxyClientIPsResponse, error) {
	since, until, _, _ := resolveTimeWindow(rng)

	records, err := queryClientIPRecordsRange(ctx, since, until)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to query client IPs").Err()
	}
	if publicOnly {
		filtered := records[:0]
		for _, r := range records {
			if r.IsPublic {
				filtered = append(filtered, r)
			}
		}
		records = filtered
	}

	// Sort: Active DESC, LastSeenAt DESC, AccountRangeBytes DESC, ClientIP ASC.
	sort.Slice(records, func(i, j int) bool {
		if records[i].Active != records[j].Active {
			return records[i].Active && !records[j].Active
		}
		if records[i].LastSeenAt != records[j].LastSeenAt {
			return records[i].LastSeenAt > records[j].LastSeenAt
		}
		if records[i].AccountRangeBytes != records[j].AccountRangeBytes {
			return records[i].AccountRangeBytes > records[j].AccountRangeBytes
		}
		return records[i].ClientIP < records[j].ClientIP
	})

	// Count summaries across the returned set.
	onlinePublicIPs := make(map[string]struct{})
	activeUsers := make(map[string]struct{})
	for _, r := range records {
		if r.Active && r.IsPublic {
			onlinePublicIPs[r.ClientIP] = struct{}{}
		}
		if r.Active {
			activeUsers[r.Account] = struct{}{}
		}
	}

	return &ProxyClientIPsResponse{
		Range:           rng,
		PublicOnly:      publicOnly,
		OnlinePublicIPs: len(onlinePublicIPs),
		ActiveUsers:     len(activeUsers),
		Records:         records,
	}, nil
}

// queryClientIPRecords fetches and enriches all proxy_account_client_ips rows
// visible within the given time window.
func queryClientIPRecords(ctx context.Context, since time.Time) ([]ProxyClientIPRecord, error) {
	return queryClientIPRecordsRange(ctx, since, time.Now().UTC().Add(time.Hour))
}

func queryClientIPRecordsRange(ctx context.Context, since, until time.Time) ([]ProxyClientIPRecord, error) {
	if db == nil {
		return nil, nil
	}

	// --- Aggregate IP rows ---
	rows, err := db.Query(ctx, `
		SELECT source, account, client_ip,
		       string_agg(instance, ',' ORDER BY instance) AS instances,
		       COALESCE(SUM(active_conns), 0)   AS active_conns,
		       COALESCE(SUM(connect_count), 0)  AS connect_count,
		       MIN(first_seen_at)               AS first_seen_at,
		       MAX(last_seen_at)                AS last_seen_at,
		       MAX(ip_region)                   AS ip_region
		FROM proxy_account_client_ips
		WHERE last_seen_at >= $1 AND first_seen_at <= $2
		GROUP BY source, account, client_ip
	`, since, until)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var records []ProxyClientIPRecord
	for rows.Next() {
		var r ProxyClientIPRecord
		var instancesStr string
		var activeConns int
		var firstSeen, lastSeen time.Time
		if err := rows.Scan(
			&r.Source, &r.Account, &r.ClientIP,
			&instancesStr, &activeConns, &r.ConnectCount,
			&firstSeen, &lastSeen, &r.Region,
		); err != nil {
			return nil, err
		}
		r.ActiveConns = activeConns
		r.Active = activeConns > 0
		r.IsPublic = isPublicClientIP(r.ClientIP)
		r.FirstSeenAt = firstSeen.UTC().Format(time.RFC3339)
		r.LastSeenAt = lastSeen.UTC().Format(time.RFC3339)
		if instancesStr != "" {
			r.Instances = strings.Split(instancesStr, ",")
		} else {
			r.Instances = []string{}
		}
		records = append(records, r)
	}
	rows.Close()

	// --- Traffic totals per account ---
	trows, err := db.Query(ctx, `
		SELECT account, COALESCE(SUM(upload_bytes + download_bytes), 0) AS total_bytes
		FROM proxy_account_minute_stats
		WHERE source = 'hysteria2' AND bucket_ts >= $1 AND bucket_ts <= $2
		GROUP BY account
	`, since, until)
	if err == nil {
		trafficMap := make(map[string]int64)
		for trows.Next() {
			var acc string
			var total int64
			if err := trows.Scan(&acc, &total); err == nil {
				trafficMap[acc] = total
			}
		}
		trows.Close()
		for i := range records {
			records[i].AccountRangeBytes = trafficMap[records[i].Account]
		}
	}

	// --- Enrich with user display names ---
	userMap := loadAccountUserMap(ctx)
	for i := range records {
		if info, ok := userMap[records[i].Account]; ok {
			records[i].UserDisplayName = info.DisplayName
			records[i].UserRemark = info.Remark
		}
	}

	if records == nil {
		records = []ProxyClientIPRecord{}
	}
	return records, nil
}
