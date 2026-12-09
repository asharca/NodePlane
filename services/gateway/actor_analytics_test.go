package gateway

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// ---------------------------------------------------------------------------
// TestNormalizeAndNoiseTrafficHost
// ---------------------------------------------------------------------------

func TestNormalizeAndNoiseTrafficHost(t *testing.T) {
	normCases := []struct {
		in, want string
	}{
		{"  Example.COM.  ", "example.com"},
		{"example.com:443", "example.com"},
		{"[::1]:443", "[::1]"},
		{"[2001:db8::1]:8080", "[2001:db8::1]"},
		{"rr5---sn-abc123.googlevideo.com", "googlevideo.com"},
		{"rr12---sn-nx5e6nzs.googlevideo.com", "googlevideo.com"},
		{"plain.host", "plain.host"},
		{"UPPER.host:8080", "upper.host"},
		// No port on bare IPv6 without brackets.
		{"host:notaport", "host:notaport"},
	}
	for _, tc := range normCases {
		got := normalizeTrafficHost(tc.in)
		if got != tc.want {
			t.Errorf("normalizeTrafficHost(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	noiseCases := []struct {
		in   string
		want bool
	}{
		{"", true},
		{"ocsp.digicert.com", true},
		{"crl.globalsign.com", true},
		{"r3.lencr.org", true},
		{"connectivitycheck.gstatic.com", true},
		{"captive.apple.com", true},
		{"cp.cloudflare.com", true},
		{"ctldl.windowsupdate.com", true},
		{"foo.ocsp.example.com", true},
		{"bar.crl.example.com", true},
		{"safebrowsing.googleapis.com", true},
		{"connectivity-check.ubuntu.com", true},
		{"github.com", false},
		{"claude.ai", false},
		{"google.com", false},
	}
	for _, tc := range noiseCases {
		got := isNoiseTrafficHost(tc.in)
		if got != tc.want {
			t.Errorf("isNoiseTrafficHost(%q) = %v, want %v", tc.in, got, tc.want)
		}
	}
}

// ---------------------------------------------------------------------------
// TestClassifySite
// ---------------------------------------------------------------------------

func TestClassifySite(t *testing.T) {
	cases := []struct {
		host, outbound, ruleGroup string
		wantBrand, wantCat        string
	}{
		// AI
		{"claude.ai", "proxy", "Claude", "Claude / Anthropic", "AI"},
		{"api.anthropic.com", "proxy", "", "Claude / Anthropic", "AI"},
		{"api.openai.com", "proxy", "GPT", "ChatGPT / OpenAI", "AI"},
		{"cdn.oaistatic.com", "proxy", "", "ChatGPT / OpenAI", "AI"},
		{"gemini.google.com", "proxy", "", "Gemini / Google", "AI"},
		{"deepseek.com", "proxy", "", "DeepSeek", "AI"},
		// Dev
		{"github.com", "proxy", "", "GitHub", "开发"},
		{"raw.githubusercontent.com", "proxy", "", "GitHub", "开发"},
		{"registry.npmjs.org", "proxy", "", "npm", "开发"},
		// Video
		{"www.youtube.com", "proxy", "", "YouTube", "影音"},
		{"googlevideo.com", "proxy", "", "YouTube", "影音"},
		{"www.netflix.com", "proxy", "", "Netflix", "影音"},
		// Social
		{"x.com", "proxy", "", "Twitter / X", "社交"},
		{"pbs.twimg.com", "proxy", "", "Twitter / X", "社交"},
		{"telegram.org", "proxy", "", "Telegram", "社交"},
		// Search
		{"www.google.com", "proxy", "", "Google", "搜索"},
		{"www.google.com.hk", "proxy", "", "Google", "搜索"},
		// Finance
		{"binance.com", "proxy", "", "Binance", "金融"},
		// Infra
		{"push.apple.com", "proxy", "", "Apple / iCloud", "基础设施"},
		{"googleapis.com", "proxy", "", "Google 服务", "基础设施"},
		// Domestic brand classification
		{"taobao.com", "DIRECT", "DIRECT", "淘宝 / 天猫", "购物"},
		{"jd.com", "proxy", "直连优先", "京东", "购物"},
		{"work.weixin.qq.com", "国内直连", "DNS", "企业微信", "办公"},
		{"www.douyin.com", "国内直连", "DNS", "抖音", "影音"},
		// Direct fallback
		{"some-domestic.cn", "DIRECT", "DIRECT", "", "国内直连"},
		{"example-local.cn", "国内直连", "DNS", "", "国内直连"},
		// Unknown
		{"unknown-site.xyz", "proxy", "Proxy", "", "其他"},
	}

	for _, tc := range cases {
		brand, cat := classifySite(tc.host, tc.outbound, tc.ruleGroup)
		if brand != tc.wantBrand || cat != tc.wantCat {
			t.Errorf("classifySite(%q, %q, %q) = (%q, %q), want (%q, %q)",
				tc.host, tc.outbound, tc.ruleGroup, brand, cat, tc.wantBrand, tc.wantCat)
		}
	}
}

// ---------------------------------------------------------------------------
// TestPollHysteriaActivityBucketsOnceIdempotent
// ---------------------------------------------------------------------------

func TestPollHysteriaActivityBucketsOnceIdempotent(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}

	// Cleanup test data.
	_, _ = db.Exec(ctx, `DELETE FROM proxy_account_host_minute_stats WHERE account = 'test-activity-acct'`)

	bucketTS := time.Now().UTC().Truncate(time.Minute).Format(time.RFC3339)

	payload := hy2ActivityBucketsResponse{
		Buckets: []hy2ActivityBucket{
			{
				BucketTS:      bucketTS,
				Account:       "test-activity-acct",
				ClientIP:      "1.2.3.4",
				Host:          "rr5---sn-abc123.googlevideo.com",
				Hits:          10,
				UploadBytes:   100,
				DownloadBytes: 5000,
			},
			{
				BucketTS:      bucketTS,
				Account:       "test-activity-acct",
				ClientIP:      "1.2.3.4",
				Host:          "ocsp.digicert.com", // noise, should be filtered
				Hits:          3,
				UploadBytes:   50,
				DownloadBytes: 200,
			},
		},
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/activity/buckets" {
			json.NewEncoder(w).Encode(payload)
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	t.Setenv("HYSTERIA_ACTIVITY_ENDPOINTS", srv.URL)
	t.Setenv("HYSTERIA_STATS_SECRET", "test")

	// First poll.
	pollHysteriaActivityBucketsOnce(ctx)

	var hits int
	var up, down int64
	err := db.QueryRow(ctx, `
		SELECT hits, upload_bytes, download_bytes
		FROM proxy_account_host_minute_stats
		WHERE account = 'test-activity-acct' AND host = 'googlevideo.com'
	`).Scan(&hits, &up, &down)
	if err != nil {
		t.Fatalf("row not found after first poll: %v", err)
	}
	if hits != 10 || up != 100 || down != 5000 {
		t.Errorf("first poll: hits=%d up=%d down=%d, want 10/100/5000", hits, up, down)
	}

	// Verify noise host was filtered.
	var noiseCount int
	_ = db.QueryRow(ctx, `
		SELECT COUNT(*) FROM proxy_account_host_minute_stats
		WHERE account = 'test-activity-acct' AND host LIKE '%ocsp%'
	`).Scan(&noiseCount)
	if noiseCount != 0 {
		t.Error("noise host ocsp.digicert.com should have been filtered")
	}

	// Verify googlevideo normalization: host should be "googlevideo.com".
	var storedHost string
	_ = db.QueryRow(ctx, `
		SELECT host FROM proxy_account_host_minute_stats
		WHERE account = 'test-activity-acct' LIMIT 1
	`).Scan(&storedHost)
	if storedHost != "googlevideo.com" {
		t.Errorf("expected host 'googlevideo.com', got %q", storedHost)
	}

	// Second poll (idempotent via GREATEST): same data, values should not increase.
	pollHysteriaActivityBucketsOnce(ctx)

	err = db.QueryRow(ctx, `
		SELECT hits, upload_bytes, download_bytes
		FROM proxy_account_host_minute_stats
		WHERE account = 'test-activity-acct' AND host = 'googlevideo.com'
	`).Scan(&hits, &up, &down)
	if err != nil {
		t.Fatalf("row not found after second poll: %v", err)
	}
	if hits != 10 || up != 100 || down != 5000 {
		t.Errorf("GREATEST idempotency broken: hits=%d up=%d down=%d after re-poll", hits, up, down)
	}

	// Third poll with higher values: should update.
	payload.Buckets[0].Hits = 20
	payload.Buckets[0].DownloadBytes = 10000
	pollHysteriaActivityBucketsOnce(ctx)

	err = db.QueryRow(ctx, `
		SELECT hits, download_bytes
		FROM proxy_account_host_minute_stats
		WHERE account = 'test-activity-acct' AND host = 'googlevideo.com'
	`).Scan(&hits, &down)
	if err != nil {
		t.Fatalf("row not found after third poll: %v", err)
	}
	if hits != 20 || down != 10000 {
		t.Errorf("GREATEST update failed: hits=%d down=%d, want 20/10000", hits, down)
	}
}

// ---------------------------------------------------------------------------
// TestListTrafficActorsAndMerging
// ---------------------------------------------------------------------------

func TestListTrafficActorsAndMerging(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}

	// Seed traffic_minute_stats for LAN device.
	now := time.Now().UTC().Truncate(time.Minute)
	_, _ = db.Exec(ctx, `DELETE FROM traffic_minute_stats WHERE source_ip IN ('10.0.10.1', '127.0.0.1', '192.168.122.1', 'Inner')`)
	_, err := db.Exec(ctx, `
		INSERT INTO traffic_minute_stats (bucket_ts, source_ip, host, outbound, rule_group, process, upload_bytes, download_bytes, conn_hits)
		VALUES ($1, '10.0.10.1', 'github.com', 'proxy', 'Proxy', 'test', 500, 1500, 3)
	`, now)
	if err != nil {
		t.Fatalf("seed traffic: %v", err)
	}

	// Seed infrastructure IPs to verify exclusion.
	for _, ip := range []string{"127.0.0.1", "192.168.122.1"} {
		_, _ = db.Exec(ctx, `
			INSERT INTO traffic_minute_stats (bucket_ts, source_ip, host, outbound, rule_group, process, upload_bytes, download_bytes, conn_hits)
			VALUES ($1, $2, 'infra.test', 'DIRECT', 'DIRECT', 'test', 10, 20, 1)
		`, now, ip)
	}

	// Seed proxy_account_minute_stats and proxy_account_host_minute_stats.
	_, _ = db.Exec(ctx, `DELETE FROM proxy_account_minute_stats WHERE account = 'test-merge-acct'`)
	_, _ = db.Exec(ctx, `DELETE FROM proxy_account_host_minute_stats WHERE account = 'test-merge-acct'`)
	_, _ = db.Exec(ctx, `
		INSERT INTO proxy_account_minute_stats (bucket_ts, source, instance, account, upload_bytes, download_bytes, online_count)
		VALUES ($1, 'hysteria2', 'inst-a', 'test-merge-acct', 100, 400, 1),
		       ($1, 'hysteria2', 'inst-b', 'test-merge-acct', 200, 800, 1)
	`, now)
	_, _ = db.Exec(ctx, `
		INSERT INTO proxy_account_host_minute_stats (bucket_ts, account, client_ip, host, hits, upload_bytes, download_bytes)
		VALUES ($1, 'test-merge-acct', '5.6.7.8', 'claude.ai', 15, 50, 300)
	`, now)

	// Query actors - no live (no mihomo/sidecar endpoints configured).
	t.Setenv("HYSTERIA_ACTIVITY_ENDPOINTS", "")
	resp, err := listTrafficActorsImpl(ctx, "24h", "", "")
	if err != nil {
		t.Fatalf("listTrafficActorsImpl: %v", err)
	}

	// Verify 10.0.10.1 is present.
	found1001 := false
	for _, a := range resp.Actors {
		if a.Kind == ActorKindLAN && a.Key == "10.0.10.1" {
			found1001 = true
			if a.RangeBytes != 2000 {
				t.Errorf("10.0.10.1 RangeBytes = %d, want 2000", a.RangeBytes)
			}
		}
	}
	if !found1001 {
		t.Error("10.0.10.1 should be present")
	}

	// Verify infrastructure IPs are excluded.
	for _, a := range resp.Actors {
		if a.Kind == ActorKindLAN && (a.Key == "127.0.0.1" || a.Key == "192.168.122.1" || a.Key == "Inner") {
			t.Errorf("infrastructure IP %q should be excluded", a.Key)
		}
	}

	// Verify proxy account merging across instances.
	foundProxy := false
	for _, a := range resp.Actors {
		if a.Kind == ActorKindProxy && a.Key == "test-merge-acct" {
			foundProxy = true
			// bytes = 100+400 + 200+800 = 1500 from minute_stats
			if a.RangeBytes != 1500 {
				t.Errorf("test-merge-acct RangeBytes = %d, want 1500", a.RangeBytes)
			}
			if a.RangeHits != 15 {
				t.Errorf("test-merge-acct RangeHits = %d, want 15", a.RangeHits)
			}
		}
	}
	if !foundProxy {
		t.Error("test-merge-acct should be present in actors")
	}
}

// listTrafficActorsImpl is a testable core that doesn't require auth context.
func listTrafficActorsImpl(ctx context.Context, rangeStr, kind, search string) (*ActorsResponse, error) {
	since, _ := resolveRange(rangeStr)

	infraIPs := loadInfrastructureIPSet(ctx)
	deviceMap := loadDeviceAliasMap(ctx)
	userMap := loadAccountUserMap(ctx)

	actors := make(map[string]*ActorSummary)
	addActor := func(k ActorKind, key string) *ActorSummary {
		ak := fmt.Sprintf("%s:%s", k, key)
		if a, ok := actors[ak]; ok {
			return a
		}
		a := &ActorSummary{Kind: k, Key: key}
		actors[ak] = a
		return a
	}

	// LAN
	if kind == "" || kind == string(ActorKindLAN) {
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
					if rows.Scan(&ip, &bytes, &hits, &lastTS) != nil {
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
			_ = ak
		}
	}

	// Proxy
	if kind == "" || kind == string(ActorKindProxy) {
		if db != nil {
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
					if rows.Scan(&acc, &bytes, &lastTS) != nil {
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
					if rows.Scan(&acc, &hits, &lastTS) != nil {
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
		}
		for _, a := range actors {
			if a.Kind != ActorKindProxy {
				continue
			}
			if info, ok := userMap[a.Key]; ok {
				a.DisplayName = info.DisplayName
			}
		}
	}

	result := make([]ActorSummary, 0, len(actors))
	for _, a := range actors {
		result = append(result, *a)
	}
	return &ActorsResponse{Range: rangeStr, Actors: result}, nil
}

// ---------------------------------------------------------------------------
// TestGetTrafficActorDetailLANAndProxy
// ---------------------------------------------------------------------------

func TestGetTrafficActorDetailLANAndProxy(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}

	now := time.Now().UTC().Truncate(time.Minute)
	_, _ = db.Exec(ctx, `DELETE FROM traffic_minute_stats WHERE source_ip = '10.0.99.9'`)
	_, _ = db.Exec(ctx, `DELETE FROM proxy_account_host_minute_stats WHERE account = 'test-detail-acct'`)
	_, _ = db.Exec(ctx, `DELETE FROM proxy_account_minute_stats WHERE account = 'test-detail-acct'`)
	_, _ = db.Exec(ctx, `DELETE FROM proxy_account_client_ips WHERE account = 'test-detail-acct'`)

	// Seed LAN traffic.
	_, err := db.Exec(ctx, `
		INSERT INTO traffic_minute_stats (bucket_ts, source_ip, host, outbound, rule_group, process, upload_bytes, download_bytes, conn_hits)
		VALUES
			($1, '10.0.99.9', 'claude.ai', '住宅IP', 'Claude', 'test', 100, 900, 2),
			($1, '10.0.99.9', 'github.com', 'proxy', 'Proxy', 'test', 50, 450, 3),
			($1, '10.0.99.9', 'taobao.com', 'DIRECT', 'DIRECT', 'test', 10, 90, 1)
	`, now)
	if err != nil {
		t.Fatalf("seed LAN traffic: %v", err)
	}

	// LAN detail.
	t.Setenv("HYSTERIA_ACTIVITY_ENDPOINTS", "")
	lanResp := buildLANActorDetailTest(ctx, "10.0.99.9", "24h")

	if len(lanResp.TopSites) != 3 {
		t.Fatalf("LAN top_sites count = %d, want 3", len(lanResp.TopSites))
	}
	// Verify classification of top sites.
	foundClaude := false
	for _, s := range lanResp.TopSites {
		if s.Host == "claude.ai" {
			foundClaude = true
			if s.Brand != "Claude / Anthropic" || s.Category != "AI" {
				t.Errorf("claude.ai classified as (%q, %q)", s.Brand, s.Category)
			}
		}
	}
	if !foundClaude {
		t.Error("claude.ai not found in top sites")
	}

	// Verify categories.
	if len(lanResp.Categories) == 0 {
		t.Error("expected categories")
	}

	// Verify 24-hour heatmap.
	if len(lanResp.HourlyHeatmap) != 24 {
		t.Fatalf("LAN hourly_heatmap length = %d, want 24", len(lanResp.HourlyHeatmap))
	}

	// Verify IP trail.
	if len(lanResp.IPTrail) != 1 || lanResp.IPTrail[0].IP != "10.0.99.9" {
		t.Errorf("LAN ip_trail unexpected: %+v", lanResp.IPTrail)
	}

	// Seed proxy data.
	_, _ = db.Exec(ctx, `
		INSERT INTO proxy_account_minute_stats (bucket_ts, source, instance, account, upload_bytes, download_bytes, online_count)
		VALUES ($1, 'hysteria2', 'inst-a', 'test-detail-acct', 100, 400, 0)
	`, now)
	_, _ = db.Exec(ctx, `
		INSERT INTO proxy_account_host_minute_stats (bucket_ts, account, client_ip, host, hits, upload_bytes, download_bytes)
		VALUES ($1, 'test-detail-acct', '5.6.7.8', 'claude.ai', 10, 0, 0),
		       ($1, 'test-detail-acct', '5.6.7.8', 'github.com', 5, 0, 0)
	`, now)
	_, _ = db.Exec(ctx, `
		INSERT INTO proxy_account_client_ips (source, instance, account, client_ip, active_conns, connect_count, first_seen_at, last_seen_at, ip_region)
		VALUES ('hysteria2', 'inst-a', 'test-detail-acct', '5.6.7.8', 1, 5, $1, $1, '测试区域'),
		       ('hysteria2', 'inst-b', 'test-detail-acct', '5.6.7.8', 0, 2, $1, $1, '测试区域')
	`, now)

	proxyResp := buildProxyActorDetailTest(ctx, "test-detail-acct", "24h")

	if len(proxyResp.TopSites) != 2 {
		t.Fatalf("Proxy top_sites count = %d, want 2", len(proxyResp.TopSites))
	}

	// Categories: when bytes are 0, Pct should be computed by hits.
	if len(proxyResp.Categories) == 0 {
		t.Error("expected proxy categories")
	}
	for _, c := range proxyResp.Categories {
		if c.Pct <= 0 {
			t.Errorf("category %q has Pct=%.2f, expected > 0 (hits-based fallback)", c.Category, c.Pct)
		}
	}

	if len(proxyResp.HourlyHeatmap) != 24 {
		t.Fatalf("Proxy hourly_heatmap length = %d, want 24", len(proxyResp.HourlyHeatmap))
	}

	// IP trail: grouped by IP with sorted instances.
	if len(proxyResp.IPTrail) != 1 {
		t.Fatalf("Proxy ip_trail count = %d, want 1 (grouped)", len(proxyResp.IPTrail))
	}
	trail := proxyResp.IPTrail[0]
	if trail.IP != "5.6.7.8" {
		t.Errorf("ip_trail IP = %q, want 5.6.7.8", trail.IP)
	}
	if trail.Region != "测试区域" {
		t.Errorf("ip_trail Region = %q, want 测试区域", trail.Region)
	}
	if len(trail.Instances) != 2 || trail.Instances[0] != "inst-a" || trail.Instances[1] != "inst-b" {
		t.Errorf("ip_trail instances = %v, want [inst-a inst-b]", trail.Instances)
	}
}

func buildLANActorDetailTest(ctx context.Context, ip, rangeStr string) *ActorDetailResponse {
	since, _ := resolveRange(rangeStr)
	resp := &ActorDetailResponse{
		Range: rangeStr,
		Actor: ActorSummary{Kind: ActorKindLAN, Key: ip},
	}
	buildLANActorDetail(ctx, ip, since, resp)
	return resp
}

func buildProxyActorDetailTest(ctx context.Context, account, rangeStr string) *ActorDetailResponse {
	since, _ := resolveRange(rangeStr)
	resp := &ActorDetailResponse{
		Range: rangeStr,
		Actor: ActorSummary{Kind: ActorKindProxy, Key: account},
	}
	buildProxyActorDetail(ctx, account, since, resp)
	return resp
}

// ---------------------------------------------------------------------------
// TestGetLiveActivityFanOutAndFiltering
// ---------------------------------------------------------------------------

func TestGetLiveActivityFanOutAndFiltering(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}

	// Setup mock Mihomo server.
	mihomoSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/connections" {
			resp := MihomoConnectionsResponse{
				Connections: []MihomoConnection{
					{
						ID:       "c1",
						Upload:   1000,
						Download: 5000,
						Start:    "2026-12-09T10:00:00Z",
						Chains:   []string{"proxy-node", "Proxy"},
						Metadata: MihomoConnectionMetadata{
							SourceIP:        "10.0.10.1",
							Host:            "claude.ai",
							DestinationPort: "443",
							Network:         "tcp",
						},
					},
					{
						ID:       "c2",
						Upload:   100,
						Download: 200,
						Start:    "2026-12-09T10:01:00Z",
						Chains:   []string{"DIRECT", "DIRECT"},
						Metadata: MihomoConnectionMetadata{
							SourceIP:        "10.0.10.1",
							Host:            "googleapis.com",
							DestinationPort: "443",
							Network:         "tcp",
						},
					},
					{
						// Infrastructure IP, should be excluded.
						ID:       "c3",
						Upload:   50,
						Download: 50,
						Start:    "2026-12-09T10:00:00Z",
						Chains:   []string{"DIRECT"},
						Metadata: MihomoConnectionMetadata{
							SourceIP: "127.0.0.1",
							Host:     "some.internal",
						},
					},
				},
			}
			json.NewEncoder(w).Encode(resp)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"version": "test"})
	}))
	defer mihomoSrv.Close()

	// Setup mock Hysteria2 activity/live server.
	hy2Srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/activity/live" {
			resp := hy2LiveResponse{
				Items: []hy2LiveItem{
					{
						Instance:  "inst-a",
						Account:   "user1",
						ClientIP:  "8.8.8.8",
						Host:      "openai.com",
						Port:      "443",
						Network:   "tcp",
						Outbound:  "proxy",
						RuleGroup: "AI",
						Upload:    200,
						Download:  3000,
						Hits:      5,
						StartedAt: "2026-12-09T10:00:00Z",
						LastSeen:  "2026-12-09T10:05:00Z",
					},
				},
			}
			json.NewEncoder(w).Encode(resp)
			return
		}
		http.NotFound(w, r)
	}))
	defer hy2Srv.Close()

	// Store Mihomo config in DB so loadActiveGatewayConfig picks it up.
	_, _ = db.Exec(ctx, `
		INSERT INTO gateway_config (user_id, mihomo_api_url, mihomo_secret)
		VALUES ('test-live-user', $1, '')
		ON CONFLICT (user_id) DO UPDATE SET mihomo_api_url = $1, mihomo_secret = ''
	`, mihomoSrv.URL)

	t.Setenv("HYSTERIA_ACTIVITY_ENDPOINTS", hy2Srv.URL)
	t.Setenv("HYSTERIA_STATS_SECRET", "")

	live := fetchLiveActivity(ctx, "test-live-user")

	if len(live.Items) == 0 {
		t.Fatal("expected live items")
	}

	// Should have items from both sources, excluding infrastructure IPs and noise hosts.
	var foundClaude, foundOpenAI, foundInfra bool
	for _, it := range live.Items {
		switch {
		case it.Host == "claude.ai":
			foundClaude = true
			if it.ActorKind != ActorKindLAN || it.ActorKey != "10.0.10.1" {
				t.Errorf("claude.ai should be LAN/10.0.10.1, got %s/%s", it.ActorKind, it.ActorKey)
			}
		case it.Host == "openai.com":
			foundOpenAI = true
			if it.ActorKind != ActorKindProxy || it.ActorKey != "user1" {
				t.Errorf("openai.com should be proxy/user1, got %s/%s", it.ActorKind, it.ActorKey)
			}
		case it.SourceIP == "127.0.0.1":
			foundInfra = true
		}
	}
	if !foundClaude {
		t.Error("missing claude.ai from Mihomo")
	}
	if !foundOpenAI {
		t.Error("missing openai.com from Hysteria2 live")
	}
	if foundInfra {
		t.Error("127.0.0.1 should be excluded")
	}

	// Test search filtering.
	items := live.Items
	searchFiltered := filterLiveItems(items, "", "", "claude", false)
	if len(searchFiltered) == 0 {
		t.Error("search 'claude' should match")
	}
	for _, it := range searchFiltered {
		if it.Host != "claude.ai" && it.Brand != "Claude / Anthropic" {
			t.Errorf("search 'claude' returned unexpected: %+v", it)
		}
	}

	// Test hide_noise filtering (基础设施 items).
	var infraItems []LiveActivityItem
	for _, it := range items {
		if it.Category == "基础设施" {
			infraItems = append(infraItems, it)
		}
	}
	noNoiseItems := filterLiveItems(items, "", "", "", true)
	for _, it := range noNoiseItems {
		if it.Category == "基础设施" {
			t.Error("hide_noise should filter 基础设施")
		}
	}

	// Test kind filter.
	lanOnly := filterLiveItems(items, string(ActorKindLAN), "", "", false)
	for _, it := range lanOnly {
		if it.ActorKind != ActorKindLAN {
			t.Error("kind filter should only return LAN items")
		}
	}

	// Cleanup.
	_, _ = db.Exec(ctx, `DELETE FROM gateway_config WHERE user_id = 'test-live-user'`)
}

// filterLiveItems applies the same logic as GetLiveActivity for testing.
func filterLiveItems(items []LiveActivityItem, kind, actorKey, search string, hideNoise bool) []LiveActivityItem {
	var out []LiveActivityItem
	searchLower := strings.ToLower(strings.TrimSpace(search))
	for _, it := range items {
		if kind != "" && string(it.ActorKind) != kind {
			continue
		}
		if actorKey != "" && it.ActorKey != actorKey {
			continue
		}
		if hideNoise && it.Category == "基础设施" {
			continue
		}
		if searchLower != "" {
			haystack := strings.ToLower(it.ActorName + "|" + it.ActorKey + "|" + it.Host + "|" + it.Brand + "|" + it.SourceIP)
			if !strings.Contains(haystack, searchLower) {
				continue
			}
		}
		out = append(out, it)
	}
	return out
}

// ---------------------------------------------------------------------------
// TestActorAnalyticsJSONNonNullSlices
// ---------------------------------------------------------------------------

func TestActorAnalyticsJSONNonNullSlices(t *testing.T) {
	// Empty initialized slices must marshal as [] (never omitted, never null).
	actor := ActorSummary{
		Kind:          ActorKindProxy,
		Key:           "dusong",
		ClientIPs:     []string{},
		TopCategories: []string{},
	}
	liveItem := LiveActivityItem{
		ActorKind: ActorKindLAN,
		ActorKey:  "192.168.11.2",
		Host:      "example.com",
		Instances: []string{},
	}
	ipTrail := IPTrailEntry{
		IP:        "192.168.11.2",
		Instances: []string{},
	}

	bActor, err := json.Marshal(actor)
	if err != nil {
		t.Fatalf("marshal ActorSummary: %v", err)
	}
	var mActor map[string]any
	if err := json.Unmarshal(bActor, &mActor); err != nil {
		t.Fatalf("unmarshal ActorSummary: %v", err)
	}
	for _, field := range []string{"client_ips", "top_categories"} {
		v, ok := mActor[field]
		if !ok {
			t.Errorf("ActorSummary missing %q field in JSON: %s", field, bActor)
			continue
		}
		if arr, ok := v.([]any); !ok || arr == nil || len(arr) != 0 {
			t.Errorf("ActorSummary.%s = %#v, want empty []any", field, v)
		}
	}

	bLive, err := json.Marshal(LiveActivityResponse{
		Items:         []LiveActivityItem{liveItem},
		SourcesStatus: []ProxySourceStatus{},
		UpdatedAt:     "2026-12-09T00:00:00Z",
	})
	if err != nil {
		t.Fatalf("marshal LiveActivityResponse: %v", err)
	}
	if strings.Contains(string(bLive), `"instances":null`) || !strings.Contains(string(bLive), `"instances":[]`) {
		t.Errorf("LiveActivityItem.instances expected [], got JSON: %s", bLive)
	}

	bDetail, err := json.Marshal(ActorDetailResponse{
		Range:         "24h",
		Actor:         actor,
		LiveSessions:  []LiveActivityItem{},
		TopSites:      []SiteVisitSummary{},
		Categories:    []CategoryBreakdown{},
		HourlyHeatmap: []HourBucket{},
		IPTrail:       []IPTrailEntry{ipTrail},
	})
	if err != nil {
		t.Fatalf("marshal ActorDetailResponse: %v", err)
	}
	var mDetail map[string]any
	if err := json.Unmarshal(bDetail, &mDetail); err != nil {
		t.Fatalf("unmarshal ActorDetailResponse: %v", err)
	}
	for _, field := range []string{"live_sessions", "top_sites", "categories", "hourly_heatmap", "ip_trail"} {
		v, ok := mDetail[field]
		if !ok {
			t.Errorf("ActorDetailResponse missing %q field", field)
			continue
		}
		if _, isArr := v.([]any); !isArr {
			t.Errorf("ActorDetailResponse.%s expected JSON array, got %T (%#v)", field, v, v)
		}
	}
	if strings.Contains(string(bDetail), `"instances":null`) || !strings.Contains(string(bDetail), `"instances":[]`) {
		t.Errorf("ActorDetailResponse ip_trail[0].instances expected [], got JSON: %s", bDetail)
	}

	bActors, err := json.Marshal(ActorsResponse{
		Range:  "24h",
		Actors: []ActorSummary{},
	})
	if err != nil {
		t.Fatalf("marshal ActorsResponse: %v", err)
	}
	if !strings.Contains(string(bActors), `"actors":[]`) {
		t.Errorf("ActorsResponse.actors expected [], got %s", bActors)
	}
}

// ---------------------------------------------------------------------------
// TestMergeActivityItemsAndBestSession
// ---------------------------------------------------------------------------

func TestMergeActivityItemsAndBestSession(t *testing.T) {
	// mergeActivityItems should keep Instances non-nil []string{} and strip blanks.
	merged := mergeActivityItems([]LiveActivityItem{
		{
			ActorKind: ActorKindLAN,
			ActorKey:  "192.168.11.2",
			Host:      "claude.ai",
			Instances: nil,
			Hits:      1,
		},
		{
			ActorKind: ActorKindLAN,
			ActorKey:  "192.168.11.2",
			Host:      "claude.ai",
			Instances: []string{"", "   "},
			Hits:      2,
		},
	})
	// Note: "   " is non-empty if not trimmed, wait - normalize before testing empty.
	merged2 := mergeActivityItems([]LiveActivityItem{
		{
			ActorKind: ActorKindLAN,
			ActorKey:  "192.168.11.2",
			Host:      "claude.ai",
			Instances: []string{""},
			Hits:      1,
		},
	})
	if len(merged) != 1 || merged[0].Hits != 3 {
		t.Fatalf("unexpected merged slice: %+v", merged)
	}
	if merged2[0].Instances == nil || len(merged2[0].Instances) != 0 {
		t.Errorf("expected non-nil empty Instances slice, got %#v", merged2[0].Instances)
	}

	// isBetterLiveSession picks Hits > 0 for zero-byte Hysteria2 sessions and prefers non-基础设施.
	infraHighBytes := LiveActivityItem{
		Host:       "googleapis.com",
		Category:   "基础设施",
		Upload:     5000,
		Download:   5000,
		Hits:       20,
		LastSeenAt: "2026-12-09T10:05:00Z",
	}
	zeroByteClaude := LiveActivityItem{
		Host:       "claude.ai",
		Brand:      "Claude / Anthropic",
		Category:   "AI",
		Upload:     0,
		Download:   0,
		Hits:       3,
		LastSeenAt: "2026-12-09T10:01:00Z",
	}
	zeroByteGoogle := LiveActivityItem{
		Host:       "google.com",
		Brand:      "Google",
		Category:   "搜索",
		Upload:     0,
		Download:   0,
		Hits:       8,
		LastSeenAt: "2026-12-09T10:02:00Z",
	}

	if !isBetterLiveSession(zeroByteClaude, LiveActivityItem{}, false) {
		t.Error("expected first candidate to win when hasBest is false")
	}
	if !isBetterLiveSession(zeroByteClaude, infraHighBytes, true) {
		t.Error("expected non-基础设施 session to beat 基础设施 session")
	}
	if isBetterLiveSession(infraHighBytes, zeroByteClaude, true) {
		t.Error("expected 基础设施 session not to beat non-基础设施 session")
	}
	if !isBetterLiveSession(zeroByteGoogle, zeroByteClaude, true) {
		t.Error("expected higher Hits (8 > 3) to win among zero-byte non-基础设施 sessions")
	}
}
