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

// --- isPublicClientIP tests ---

func TestIsPublicClientIP(t *testing.T) {
	cases := []struct {
		ip   string
		want bool
		desc string
	}{
		{"117.188.117.230", true, "public IPv4"},
		{"8.8.8.8", true, "Google DNS (public)"},
		{"2001:4860:4860::8888", true, "Google DNS IPv6 (public)"},
		{"::ffff:1.2.3.4", true, "IPv4-mapped IPv6 public"},
		{"127.0.0.1", false, "loopback"},
		{"::1", false, "IPv6 loopback"},
		{"10.0.0.1", false, "RFC 1918 class A"},
		{"172.16.0.1", false, "RFC 1918 class B"},
		{"192.168.1.1", false, "RFC 1918 class C"},
		{"::ffff:192.168.1.1", false, "IPv4-mapped private"},
		{"100.64.0.1", false, "CGNAT"},
		{"100.127.255.255", false, "CGNAT upper bound"},
		{"100.128.0.0", true, "just above CGNAT"},
		{"198.18.0.1", false, "RFC 2544 / Fake-IP"},
		{"198.19.255.255", false, "RFC 2544 / Fake-IP upper bound"},
		{"198.20.0.0", true, "just above Fake-IP range"},
		{"169.254.1.1", false, "link-local unicast"},
		{"224.0.0.1", false, "multicast"},
		{"ff02::1", false, "IPv6 multicast"},
		{"0.0.0.0", false, "unspecified"},
		{"::", false, "IPv6 unspecified"},
		{"not-an-ip", false, "invalid"},
		{"", false, "empty"},
	}
	for _, c := range cases {
		if got := isPublicClientIP(c.ip); got != c.want {
			t.Errorf("isPublicClientIP(%q) = %v, want %v (%s)", c.ip, got, c.want, c.desc)
		}
	}
}

// --- formatIPRegion tests ---

func TestFormatIPRegion(t *testing.T) {
	cases := []struct {
		country, regionName, city, isp string
		want                           string
	}{
		// China: skip country, deduplicate city==regionName
		{"中国", "贵州", "遵义", "中国移动", "贵州 遵义 · 中国移动"},
		{"中国", "贵州", "贵州", "中国联通", "贵州 · 中国联通"},
		{"中国", "北京", "", "中国电信", "北京 · 中国电信"},
		{"中国", "", "", "中国移动", "中国 · 中国移动"},
		{"中国", "", "上海", "中国联通", "上海 · 中国联通"},
		// Non-China: include country
		{"美国", "加利福尼亚州", "洛杉矶", "AT&T", "美国 加利福尼亚州 洛杉矶 · AT&T"},
		{"美国", "", "", "", "美国"},
		// No ISP
		{"中国", "广东", "广州", "", "广东 广州"},
		// All empty
		{"", "", "", "", ""},
		// Only ISP
		{"", "", "", "某运营商", "某运营商"},
	}
	for _, c := range cases {
		got := formatIPRegion(c.country, c.regionName, c.city, c.isp)
		if got != c.want {
			t.Errorf("formatIPRegion(%q, %q, %q, %q) = %q, want %q",
				c.country, c.regionName, c.city, c.isp, got, c.want)
		}
	}
}

// --- parseClientIPEndpoints tests ---

func TestParseClientIPEndpoints(t *testing.T) {
	raw := `hy2-renhedata=http://127.0.0.1:9994/clients, http://192.168.122.1:9994/clients, ,`
	eps := parseClientIPEndpoints(raw)
	if len(eps) != 2 {
		t.Fatalf("expected 2 endpoints, got %d: %+v", len(eps), eps)
	}
	if eps[0].Label != "hy2-renhedata" || eps[0].URL != "http://127.0.0.1:9994/clients" {
		t.Errorf("unexpected eps[0]: %+v", eps[0])
	}
	if eps[1].Label != "" || eps[1].URL != "http://192.168.122.1:9994/clients" {
		t.Errorf("unexpected eps[1]: %+v", eps[1])
	}
}

// --- pollHysteriaClientIPsOnce DB tests ---

func TestPollHysteriaClientIPsOnceUpsertAndReset(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}
	// Clean up.
	if _, err := db.Exec(ctx, `DELETE FROM proxy_account_client_ips WHERE source = 'hysteria2' AND instance = 'hy2-test-poll'`); err != nil {
		t.Fatalf("cleanup: %v", err)
	}

	// Stub the region lookup so we don't call ip-api.com.
	orig := lookupClientIPRegionFn
	lookupClientIPRegionFn = func(_ context.Context, ip string) string {
		if ip == "117.188.117.230" {
			return "贵州 遵义 · 中国移动"
		}
		return ""
	}
	defer func() { lookupClientIPRegionFn = orig }()
	// Also clear any cached entry for our test IP.
	geoCache.Delete("117.188.117.230")

	payload := hy2ClientIPResponse{Clients: []hy2ClientEntry{
		{
			Instance:       "hy2-test-poll",
			Account:        "testaccount",
			IP:             "117.188.117.230",
			Active:         true,
			ActiveSessions: 2,
			ConnectCount:   10,
			FirstSeen:      "2026-12-08T01:00:00Z",
			LastSeen:       "2026-12-09T04:00:00Z",
		},
	}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(payload)
	}))
	defer srv.Close()

	t.Setenv("HYSTERIA_CLIENT_IP_ENDPOINTS", fmt.Sprintf("hy2-test-poll=%s", srv.URL))
	t.Setenv("HYSTERIA_STATS_SECRET", "testsecret")

	pollHysteriaClientIPsOnce(ctx)

	// Verify the row was upserted.
	var activeConns int
	var connectCount int64
	var ipRegion string
	err := db.QueryRow(ctx, `
		SELECT active_conns, connect_count, ip_region
		FROM proxy_account_client_ips
		WHERE source = 'hysteria2' AND instance = 'hy2-test-poll' AND account = 'testaccount' AND client_ip = '117.188.117.230'
	`).Scan(&activeConns, &connectCount, &ipRegion)
	if err != nil {
		t.Fatalf("row not found after poll: %v", err)
	}
	if activeConns != 2 {
		t.Errorf("expected active_conns=2, got %d", activeConns)
	}
	if connectCount != 10 {
		t.Errorf("expected connect_count=10, got %d", connectCount)
	}
	if ipRegion != "贵州 遵义 · 中国移动" {
		t.Errorf("expected ip_region backfilled, got %q", ipRegion)
	}

	// Now simulate disconnect: active=false.
	payload.Clients[0].Active = false
	payload.Clients[0].ActiveSessions = 0
	pollHysteriaClientIPsOnce(ctx)

	err = db.QueryRow(ctx, `
		SELECT active_conns FROM proxy_account_client_ips
		WHERE source = 'hysteria2' AND instance = 'hy2-test-poll' AND account = 'testaccount' AND client_ip = '117.188.117.230'
	`).Scan(&activeConns)
	if err != nil {
		t.Fatalf("row not found after disconnect poll: %v", err)
	}
	if activeConns != 0 {
		t.Errorf("expected active_conns=0 after disconnect, got %d", activeConns)
	}
}

func TestPollHysteriaClientIPsOnceEmptyResponseResetsLabel(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}

	// Pre-insert a row with active_conns > 0 for the labeled instance.
	if _, err := db.Exec(ctx, `
		INSERT INTO proxy_account_client_ips
			(source, instance, account, client_ip, ip_region, active_conns, connect_count, first_seen_at, last_seen_at)
		VALUES ('hysteria2', 'hy2-test-empty', 'acct', '8.8.8.8', '', 3, 5, NOW(), NOW())
		ON CONFLICT (source, instance, account, client_ip) DO UPDATE SET active_conns = 3
	`); err != nil {
		t.Fatalf("seed: %v", err)
	}

	// Server returns empty clients list.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(hy2ClientIPResponse{})
	}))
	defer srv.Close()

	t.Setenv("HYSTERIA_CLIENT_IP_ENDPOINTS", fmt.Sprintf("hy2-test-empty=%s", srv.URL))

	pollHysteriaClientIPsOnce(ctx)

	var activeConns int
	if err := db.QueryRow(ctx, `
		SELECT active_conns FROM proxy_account_client_ips
		WHERE source = 'hysteria2' AND instance = 'hy2-test-empty' AND account = 'acct' AND client_ip = '8.8.8.8'
	`).Scan(&activeConns); err != nil {
		t.Fatalf("row not found: %v", err)
	}
	if activeConns != 0 {
		t.Errorf("expected active_conns=0 after empty response with label, got %d", activeConns)
	}
}

func TestPollHysteriaClientIPsOnceActiveSessionsZeroClamp(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}
	if _, err := db.Exec(ctx, `DELETE FROM proxy_account_client_ips WHERE instance = 'hy2-test-clamp'`); err != nil {
		t.Fatalf("cleanup: %v", err)
	}

	payload := hy2ClientIPResponse{Clients: []hy2ClientEntry{
		{Instance: "hy2-test-clamp", Account: "u1", IP: "1.2.3.4", Active: true, ActiveSessions: 0, ConnectCount: 1,
			FirstSeen: "2026-12-08T00:00:00Z", LastSeen: "2026-12-09T00:00:00Z"},
	}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(payload)
	}))
	defer srv.Close()

	t.Setenv("HYSTERIA_CLIENT_IP_ENDPOINTS", fmt.Sprintf("hy2-test-clamp=%s", srv.URL))

	pollHysteriaClientIPsOnce(ctx)

	var activeConns int
	if err := db.QueryRow(ctx, `
		SELECT active_conns FROM proxy_account_client_ips
		WHERE instance = 'hy2-test-clamp' AND account = 'u1' AND client_ip = '1.2.3.4'
	`).Scan(&activeConns); err != nil {
		t.Fatalf("row not found: %v", err)
	}
	// active=true, active_sessions=0 → clamped to 1
	if activeConns != 1 {
		t.Errorf("expected active_conns=1 (clamped), got %d", activeConns)
	}
}

// --- listProxyClientIPsImpl tests ---

func TestListProxyClientIPsFiltering(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}
	if _, err := db.Exec(ctx, `DELETE FROM proxy_account_client_ips WHERE instance = 'hy2-list-test'`); err != nil {
		t.Fatalf("cleanup client IPs: %v", err)
	}

	now := time.Now().UTC()
	rows := []struct {
		account string
		ip      string
		active  int
	}{
		{"alice", "5.6.7.8", 2},      // public, active
		{"bob", "192.168.1.100", 1},   // private, active
		{"carol", "9.10.11.12", 0},    // public, inactive
	}
	for _, r := range rows {
		if _, err := db.Exec(ctx, `
			INSERT INTO proxy_account_client_ips
				(source, instance, account, client_ip, ip_region, active_conns, connect_count, first_seen_at, last_seen_at)
			VALUES ('hysteria2', 'hy2-list-test', $1, $2, '', $3, 1, $4, $4)
			ON CONFLICT (source, instance, account, client_ip) DO UPDATE SET
				active_conns = EXCLUDED.active_conns, last_seen_at = EXCLUDED.last_seen_at
		`, r.account, r.ip, r.active, now); err != nil {
			t.Fatalf("seed: %v", err)
		}
	}

	// All records.
	resp, err := listProxyClientIPsImpl(ctx, "24h", false)
	if err != nil {
		t.Fatalf("listProxyClientIPsImpl: %v", err)
	}

	// Find our test records (may be mixed with other test data).
	findRecord := func(records []ProxyClientIPRecord, ip string) *ProxyClientIPRecord {
		for i := range records {
			if records[i].ClientIP == ip && records[i].Account != "" {
				return &records[i]
			}
		}
		return nil
	}

	aliceRec := findRecord(resp.Records, "5.6.7.8")
	bobRec := findRecord(resp.Records, "192.168.1.100")
	carolRec := findRecord(resp.Records, "9.10.11.12")

	if aliceRec == nil {
		t.Fatal("alice record (5.6.7.8) not found")
	}
	if !aliceRec.IsPublic {
		t.Error("alice IP 5.6.7.8 should be public")
	}
	if !aliceRec.Active {
		t.Error("alice should be active")
	}
	if bobRec == nil {
		t.Fatal("bob record (192.168.1.100) not found")
	}
	if bobRec.IsPublic {
		t.Error("bob IP 192.168.1.100 should not be public")
	}
	if carolRec == nil {
		t.Fatal("carol record (9.10.11.12) not found")
	}
	if carolRec.Active {
		t.Error("carol should be inactive")
	}

	// PublicOnly filter.
	pubResp, err := listProxyClientIPsImpl(ctx, "24h", true)
	if err != nil {
		t.Fatalf("listProxyClientIPsImpl(public_only): %v", err)
	}
	for _, r := range pubResp.Records {
		if !r.IsPublic {
			t.Errorf("public_only=true returned non-public IP %q", r.ClientIP)
		}
	}

	// OnlinePublicIPs and ActiveUsers counts.
	if aliceRec != nil && aliceRec.Active && aliceRec.IsPublic {
		if resp.OnlinePublicIPs == 0 {
			t.Error("OnlinePublicIPs should be > 0 when alice is active+public")
		}
	}
}

func TestListProxyClientIPsUserDisplayName(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}
	if _, err := db.Exec(ctx, `DELETE FROM proxy_account_client_ips WHERE instance = 'hy2-dispname-test'`); err != nil {
		t.Fatalf("cleanup: %v", err)
	}

	// Insert a share that binds 'dn-account' to a display name.
	shareID := "share-dispname-test-01"
	_, _ = db.Exec(ctx, `DELETE FROM gateway_user_shares WHERE id = $1`, shareID)
	if _, err := db.Exec(ctx, `
		INSERT INTO gateway_user_shares
			(id, user_id, name, token, enabled, bound_proxy_source, bound_proxy_account, remark)
		VALUES ($1, 'user-test', '显示名用户', 'tok-dispname-test', true, 'hysteria2', 'dn-account', '备注内容')
	`, shareID); err != nil {
		t.Fatalf("seed share: %v", err)
	}
	defer db.Exec(ctx, `DELETE FROM gateway_user_shares WHERE id = $1`, shareID)

	now := time.Now().UTC()
	if _, err := db.Exec(ctx, `
		INSERT INTO proxy_account_client_ips
			(source, instance, account, client_ip, ip_region, active_conns, connect_count, first_seen_at, last_seen_at)
		VALUES ('hysteria2', 'hy2-dispname-test', 'dn-account', '7.8.9.10', '', 1, 3, $1, $1)
		ON CONFLICT (source, instance, account, client_ip) DO UPDATE SET
			active_conns = EXCLUDED.active_conns, last_seen_at = EXCLUDED.last_seen_at
	`, now); err != nil {
		t.Fatalf("seed client IP: %v", err)
	}

	resp, err := listProxyClientIPsImpl(ctx, "24h", false)
	if err != nil {
		t.Fatalf("listProxyClientIPsImpl: %v", err)
	}

	for _, r := range resp.Records {
		if r.ClientIP == "7.8.9.10" && r.Account == "dn-account" {
			if r.UserDisplayName != "显示名用户" {
				t.Errorf("expected UserDisplayName='显示名用户', got %q", r.UserDisplayName)
			}
			if r.UserRemark != "备注内容" {
				t.Errorf("expected UserRemark='备注内容', got %q", r.UserRemark)
			}
			return
		}
	}
	t.Error("dn-account record (7.8.9.10) not found in response")
}

func TestListProxyClientIPsAccountRangeBytes(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}
	if _, err := db.Exec(ctx, `DELETE FROM proxy_account_client_ips WHERE instance = 'hy2-bytes-test'`); err != nil {
		t.Fatalf("cleanup: %v", err)
	}

	now := time.Now().UTC().Truncate(time.Minute)
	if _, err := db.Exec(ctx, `
		INSERT INTO proxy_account_minute_stats (bucket_ts, source, instance, account, upload_bytes, download_bytes, online_count)
		VALUES ($1, 'hysteria2', 'hy2-bytes-test', 'bytes-acct', 1000, 5000, 1)
		ON CONFLICT (bucket_ts, source, instance, account) DO UPDATE SET
			upload_bytes = EXCLUDED.upload_bytes, download_bytes = EXCLUDED.download_bytes
	`, now); err != nil {
		t.Fatalf("seed stats: %v", err)
	}
	if _, err := db.Exec(ctx, `
		INSERT INTO proxy_account_client_ips
			(source, instance, account, client_ip, ip_region, active_conns, connect_count, first_seen_at, last_seen_at)
		VALUES ('hysteria2', 'hy2-bytes-test', 'bytes-acct', '11.22.33.44', '', 1, 2, $1, $1)
		ON CONFLICT (source, instance, account, client_ip) DO UPDATE SET
			active_conns = 1, last_seen_at = $1
	`, now); err != nil {
		t.Fatalf("seed client IP: %v", err)
	}

	resp, err := listProxyClientIPsImpl(ctx, "24h", false)
	if err != nil {
		t.Fatalf("listProxyClientIPsImpl: %v", err)
	}
	for _, r := range resp.Records {
		if r.ClientIP == "11.22.33.44" && r.Account == "bytes-acct" {
			if r.AccountRangeBytes != 6000 {
				t.Errorf("expected AccountRangeBytes=6000, got %d", r.AccountRangeBytes)
			}
			return
		}
	}
	t.Error("bytes-acct record not found")
}

// --- queryHysteriaAccounts enrichment tests ---

func TestQueryHysteriaAccountsClientIPsAndDisplayName(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}
	if _, err := db.Exec(ctx, `DELETE FROM proxy_account_client_ips WHERE instance = 'hy2-accts-test'`); err != nil {
		t.Fatalf("cleanup: %v", err)
	}

	// Insert traffic stats so the account appears.
	now := time.Now().UTC().Truncate(time.Minute)
	if _, err := db.Exec(ctx, `
		INSERT INTO proxy_account_minute_stats (bucket_ts, source, instance, account, upload_bytes, download_bytes, online_count)
		VALUES ($1, 'hysteria2', 'hy2-accts-test', 'accts-user', 100, 200, 1)
		ON CONFLICT (bucket_ts, source, instance, account) DO UPDATE SET online_count = 1
	`, now); err != nil {
		t.Fatalf("seed stats: %v", err)
	}

	// Insert share for display name.
	shareID2 := "share-accts-test-01"
	_, _ = db.Exec(ctx, `DELETE FROM gateway_user_shares WHERE id = $1`, shareID2)
	if _, err := db.Exec(ctx, `
		INSERT INTO gateway_user_shares
			(id, user_id, name, token, enabled, bound_proxy_source, bound_proxy_account, remark)
		VALUES ($1, 'user-test', '张三', 'tok-accts-test', true, 'hysteria2', 'accts-user', '测试用户')
	`, shareID2); err != nil {
		t.Fatalf("seed share: %v", err)
	}
	defer db.Exec(ctx, `DELETE FROM gateway_user_shares WHERE id = $1`, shareID2)

	// Insert client IPs.
	ips := []string{"203.0.113.1", "198.51.100.2", "192.0.2.3"}
	for _, ip := range ips {
		if _, err := db.Exec(ctx, `
			INSERT INTO proxy_account_client_ips
				(source, instance, account, client_ip, ip_region, active_conns, connect_count, first_seen_at, last_seen_at)
			VALUES ('hysteria2', 'hy2-accts-test', 'accts-user', $1, '', 1, 1, $2, $2)
			ON CONFLICT (source, instance, account, client_ip) DO UPDATE SET active_conns = 1
		`, ip, now); err != nil {
			t.Fatalf("seed client IP %s: %v", ip, err)
		}
	}

	since := time.Now().Add(-24 * time.Hour)
	items, _ := queryHysteriaAccounts(ctx, since, nil)

	for _, item := range items {
		if item.Instance == "hy2-accts-test" && item.Account == "accts-user" {
			if item.UserDisplayName != "张三" {
				t.Errorf("expected UserDisplayName='张三', got %q", item.UserDisplayName)
			}
			if item.Remark != "测试用户" {
				t.Errorf("expected Remark='测试用户', got %q", item.Remark)
			}
			if len(item.ClientIPs) == 0 {
				t.Error("expected ClientIPs to be populated")
			}
			return
		}
	}
	t.Error("accts-user item not found in queryHysteriaAccounts result")
}

// --- queryTrafficBreakdown source_ip Detail tests ---

func TestQueryTrafficBreakdownSourceIPDetail(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}

	// Insert traffic data with source_ip=127.0.0.1 using a unique process tag.
	now := time.Now().UTC().Truncate(time.Minute)
	if _, err := db.Exec(ctx, `
		INSERT INTO traffic_minute_stats
			(bucket_ts, source_ip, host, outbound, rule_group, process, upload_bytes, download_bytes, conn_hits)
		VALUES ($1, '127.0.0.1', 'example.com', 'direct', 'default', 'detail-test-proc', 100, 200, 1)
		ON CONFLICT (bucket_ts, source_ip, host, outbound, rule_group, process) DO UPDATE
			SET upload_bytes = EXCLUDED.upload_bytes
	`, now); err != nil {
		t.Fatalf("seed traffic: %v", err)
	}

	// Insert a client IP record for the hy2-renhedata instance (→ 127.0.0.1).
	if _, err := db.Exec(ctx, `
		INSERT INTO proxy_account_client_ips
			(source, instance, account, client_ip, ip_region, active_conns, connect_count, first_seen_at, last_seen_at)
		VALUES ('hysteria2', 'hy2-renhedata', 'detail-acct', '12.34.56.78', '', 1, 1, $1, $1)
		ON CONFLICT (source, instance, account, client_ip) DO UPDATE SET
			active_conns = 1, last_seen_at = $1
	`, now); err != nil {
		t.Fatalf("seed client IP: %v", err)
	}

	// Insert a share with a display name.
	shareID3 := "share-detail-test-01"
	_, _ = db.Exec(ctx, `DELETE FROM gateway_user_shares WHERE id = $1`, shareID3)
	if _, err := db.Exec(ctx, `
		INSERT INTO gateway_user_shares
			(id, user_id, name, token, enabled, bound_proxy_source, bound_proxy_account, remark)
		VALUES ($1, 'user-test', '何老师', 'tok-detail-test', true, 'hysteria2', 'detail-acct', '')
	`, shareID3); err != nil {
		t.Fatalf("seed share: %v", err)
	}
	defer db.Exec(ctx, `DELETE FROM gateway_user_shares WHERE id = $1`, shareID3)

	bd, err := queryTrafficBreakdown(ctx, &TrafficBreakdownParams{
		Range:   "24h",
		GroupBy: "source_ip",
		Process: "detail-test-proc",
	})
	if err != nil {
		t.Fatalf("queryTrafficBreakdown: %v", err)
	}

	for _, row := range bd.Rows {
		if row.Label == "127.0.0.1" {
			if row.Detail == "" {
				t.Error("expected non-empty Detail for 127.0.0.1 with hy2-renhedata client IPs")
			}
			if !strings.Contains(row.Detail, "何老师") && !strings.Contains(row.Detail, "detail-acct") {
				t.Errorf("Detail does not mention account; got: %q", row.Detail)
			}
			if !strings.Contains(row.Detail, "公网 IP") {
				t.Errorf("Detail does not mention public IP count; got: %q", row.Detail)
			}
			return
		}
	}
	t.Error("127.0.0.1 row not found in source_ip breakdown")
}

// --- loadAccountUserMap tests ---

func TestLoadAccountUserMapStripsCelerityRemark(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}

	shareID4 := "share-remark-strip-01"
	_, _ = db.Exec(ctx, `DELETE FROM gateway_user_shares WHERE id = $1`, shareID4)
	if _, err := db.Exec(ctx, `
		INSERT INTO gateway_user_shares
			(id, user_id, name, token, enabled, bound_proxy_source, bound_proxy_account, remark)
		VALUES ($1, 'user-test', '用户A', 'tok-remark-strip', true, 'hysteria2', 'remark-strip-acct', '从 Celerity 自动同步')
	`, shareID4); err != nil {
		t.Fatalf("seed share: %v", err)
	}
	defer db.Exec(ctx, `DELETE FROM gateway_user_shares WHERE id = $1`, shareID4)

	m := loadAccountUserMap(ctx)
	info, ok := m["remark-strip-acct"]
	if !ok {
		t.Fatal("remark-strip-acct not found in map")
	}
	if info.Remark != "" {
		t.Errorf("expected empty remark after stripping 'Celerity' suffix, got %q", info.Remark)
	}
	if info.DisplayName != "用户A" {
		t.Errorf("expected DisplayName='用户A', got %q", info.DisplayName)
	}
}

func TestFormatBaiduLocation(t *testing.T) {
	cases := []struct {
		in, want string
	}{
		{"贵州省遵义市 移动", "贵州省遵义市 · 移动"},
		{"中国 移动", "中国 · 移动"},
		{"美国", "美国"},
		{"  ", ""},
	}
	for _, tc := range cases {
		if got := formatBaiduLocation(tc.in); got != tc.want {
			t.Errorf("formatBaiduLocation(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestBuildSingleClientIPDetailAvoidsDuplicateAccount(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}
	now := time.Now().UTC()
	for _, acc := range []string{"admin", "dusong"} {
		if _, err := db.Exec(ctx, `
			INSERT INTO proxy_account_client_ips
				(source, instance, account, client_ip, ip_region, active_conns, connect_count, first_seen_at, last_seen_at)
			VALUES ('hysteria2', 'hy2-dedup-test', $1, '20.20.20.1', '', 1, 1, $2, $2)
			ON CONFLICT (source, instance, account, client_ip) DO UPDATE SET last_seen_at = $2
		`, acc, now); err != nil {
			t.Fatalf("seed client IP %s: %v", acc, err)
		}
	}
	defer db.Exec(ctx, `DELETE FROM proxy_account_client_ips WHERE instance = 'hy2-dedup-test'`)

	detail := buildSingleClientIPDetail(ctx, now.Add(-time.Hour), "hy2-renhedata", true, map[string]accountUserInfo{
		"admin":  {DisplayName: "ashark (admin)"},
		"dusong": {DisplayName: "dusong"},
	})
	if strings.Contains(detail, "ashark (admin)(admin)") {
		t.Errorf("detail duplicated admin suffix: %q", detail)
	}
	if strings.Contains(detail, "dusong(dusong)") {
		t.Errorf("detail duplicated dusong suffix: %q", detail)
	}
}
