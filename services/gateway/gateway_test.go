package gateway

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func testCfg() GatewayConfig {
	return GatewayConfig{
		MihomoAPIURL:          "http://127.0.0.1:9090",
		AutoRefreshAfterCheck: true,
		AutoRefreshProviders:  []string{"Pool-Relay", "Pool-AI"},
		ClaudeGuardEnabled:    true,
		ClaudeGroupName:       "Claude",
		ResidentialGroupName:  "住宅IP",
		ResidentialProxyNames: []string{"🏠静态住宅ip", "住宅IP"},
		TrafficRetentionDays:  14,
	}
}

func TestValidateProxySelectionBidirectionalIsolation(t *testing.T) {
	cfg := testCfg()

	if err := ValidateProxySelection(cfg, "Claude", "住宅IP"); err != nil {
		t.Fatalf("Claude -> 住宅IP should be allowed: %v", err)
	}
	if err := ValidateProxySelection(cfg, "Claude", "🏠静态住宅ip"); err != nil {
		t.Fatalf("Claude -> 🏠静态住宅ip should be allowed: %v", err)
	}
	if err := ValidateProxySelection(cfg, "Claude", "REJECT"); err != nil {
		t.Fatalf("Claude -> REJECT (fail-closed) should be allowed: %v", err)
	}
	if err := ValidateProxySelection(cfg, "Claude", "AI-智选"); err == nil {
		t.Fatal("Claude -> AI-智选 must be rejected")
	}
	if err := ValidateProxySelection(cfg, "Claude", "直连"); err == nil {
		t.Fatal("Claude -> 直连 must be rejected")
	}

	// AI groups are allowed to use the static residential exit.
	if err := ValidateProxySelection(cfg, "Google AI", "住宅IP"); err != nil {
		t.Fatalf("Google AI -> 住宅IP should be allowed: %v", err)
	}
	if err := ValidateProxySelection(cfg, "AI-其他", "住宅IP"); err != nil {
		t.Fatalf("AI-其他 -> 住宅IP should be allowed: %v", err)
	}
	if err := ValidateProxySelection(cfg, "GPT", "住宅IP"); err != nil {
		t.Fatalf("GPT -> 住宅IP should be allowed: %v", err)
	}
	// Non-AI groups must still be blocked from using residential proxies.
	if err := ValidateProxySelection(cfg, "Google", "🏠静态住宅ip"); err == nil {
		t.Fatal("Google -> 🏠静态住宅ip must be rejected")
	}
	if err := ValidateProxySelection(cfg, "媒体与下载", "住宅IP"); err == nil {
		t.Fatal("媒体与下载 -> 住宅IP must be rejected")
	}
	if err := ValidateProxySelection(cfg, "GPT", "AI-洁净-智选"); err != nil {
		t.Fatalf("GPT -> AI-洁净-智选 should be allowed: %v", err)
	}
}

func TestAuditMihomoCompliance(t *testing.T) {
	cfg := testCfg()

	compliant := map[string]MihomoProxy{
		"Claude": {
			Name:  "Claude",
			Type:  "Fallback",
			Alive: true,
			Now:   "住宅IP",
			All:   []string{"住宅IP"},
		},
		"住宅IP": {
			Name:  "住宅IP",
			Type:  "Fallback",
			Alive: true,
			Now:   "🏠静态住宅ip",
			All:   []string{"🏠静态住宅ip"},
		},
		"住宅前置节点-故转": {
			Name:  "住宅前置节点-故转",
			Type:  "Fallback",
			Alive: true,
			Now:   "youyun|HK|10MB",
			All:   []string{"youyun|HK|10MB"},
		},
		"Google-AI-故转": {
			Name:  "Google-AI-故转",
			Type:  "Fallback",
			Alive: true,
			Now:   "Google-AI-美区",
			All:   []string{"Google-AI-美区", "住宅IP", "Google-AI-其他纯净", "AI-智选"},
		},
		"Google AI": {
			Name:  "Google AI",
			Type:  "Selector",
			Alive: true,
			Now:   "Google-AI-故转",
			All:   []string{"Google-AI-故转", "住宅IP", "AI-智选"},
		},
		"GPT": {
			Name:  "GPT",
			Type:  "Selector",
			Alive: true,
			Now:   "AI-洁净-智选",
			All:   []string{"AI-洁净-智选", "住宅IP"},
		},
	}

	res := AuditMihomoCompliance(cfg, compliant)
	if !res.Compliant || len(res.Issues) != 0 {
		t.Fatalf("expected compliant layout (AI groups allowed to reference 住宅IP), got issues=%v", res.Issues)
	}

	leaked := map[string]MihomoProxy{
		"Claude": compliant["Claude"],
		"住宅IP":   compliant["住宅IP"],
		"媒体与下载": {
			Name:  "媒体与下载",
			Type:  "Selector",
			Alive: true,
			Now:   "住宅IP",
			All:   []string{"住宅IP", "高速-智选"},
		},
	}
	resLeak := AuditMihomoCompliance(cfg, leaked)
	if resLeak.Compliant || len(resLeak.Issues) == 0 {
		t.Fatal("expected residential leak into non-AI 媒体与下载 group to fail audit")
	}

	claudeFallback := map[string]MihomoProxy{
		"Claude": {
			Name:  "Claude",
			Type:  "Fallback",
			Alive: true,
			Now:   "住宅IP",
			All:   []string{"住宅IP", "AI-故转"},
		},
		"住宅IP": compliant["住宅IP"],
	}
	resFallback := AuditMihomoCompliance(cfg, claudeFallback)
	if resFallback.Compliant || len(resFallback.Issues) == 0 {
		t.Fatal("expected non-residential fallback in Claude group to fail audit")
	}

	failClosed := map[string]MihomoProxy{
		"Claude": {
			Name:  "Claude",
			Type:  "Fallback",
			Alive: true,
			Now:   "住宅IP",
			All:   []string{"住宅IP", "REJECT"},
		},
		"住宅IP": {
			Name:  "住宅IP",
			Type:  "Fallback",
			Alive: true,
			Now:   "REJECT",
			All:   []string{"🏠静态住宅ip", "REJECT"},
		},
		"🏠静态住宅ip": {
			Name:  "🏠静态住宅ip",
			Type:  "Socks5",
			Alive: false,
		},
		"住宅前置": {
			Name:  "住宅前置",
			Type:  "Fallback",
			Alive: true,
			Now:   "VPS专线",
			All:   []string{"VPS专线"},
		},
	}
	resFC := AuditMihomoCompliance(cfg, failClosed)
	if !resFC.FailClosedBlocked || resFC.ResidentialAlive || resFC.Compliant {
		t.Fatalf("expected fail-closed REJECT state, got %+v", resFC)
	}
}

func TestReconcileClaudeFailClosed(t *testing.T) {
	var (
		mu             sync.Mutex
		proxiesState   map[string]MihomoProxy
		connsState     []MihomoConnection
		selectedCalls  []map[string]string
		closedConnIDs  []string
		requestsTotal  int
	)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		requestsTotal++
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/proxies":
			_ = json.NewEncoder(w).Encode(map[string]any{"proxies": proxiesState})
		case r.Method == http.MethodPut && r.URL.Path == "/proxies/Claude":
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			selectedCalls = append(selectedCalls, body)
			p := proxiesState["Claude"]
			p.Now = body["name"]
			proxiesState["Claude"] = p
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodGet && r.URL.Path == "/connections":
			_ = json.NewEncoder(w).Encode(MihomoConnectionsResponse{Connections: connsState})
		case r.Method == http.MethodDelete && r.URL.Path == "/connections/c-claude-1":
			closedConnIDs = append(closedConnIDs, "c-claude-1")
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cfg := testCfg()
	cfg.MihomoAPIURL = srv.URL
	client := newMihomoClient(srv.URL, "")

	// Case 1: Trip when leaf residential node is dead (even if fallback group still reports Alive=true).
	mu.Lock()
	proxiesState = map[string]MihomoProxy{
		"Claude": {Name: "Claude", Type: "Selector", Alive: true, Now: "住宅IP", All: []string{"住宅IP", "拒绝"}},
		"住宅IP":   {Name: "住宅IP", Type: "Fallback", Alive: true, Now: "🏠静态住宅ip", All: []string{"🏠静态住宅ip"}},
		"🏠静态住宅ip": {Name: "🏠静态住宅ip", Type: "Socks5", Alive: false},
	}
	connsState = []MihomoConnection{
		{ID: "c-claude-1", Chains: []string{"🏠静态住宅ip", "住宅IP", "Claude"}},
		{ID: "c-other-1", Chains: []string{"AI-智选", "Google"}},
	}
	mu.Unlock()

	action, err := reconcileClaudeFailClosed(context.Background(), client, cfg)
	if err != nil {
		t.Fatalf("trip failed: %v", err)
	}
	if action != "tripped" {
		t.Fatalf("expected action=tripped, got %q", action)
	}
	mu.Lock()
	if len(selectedCalls) != 1 || selectedCalls[0]["name"] != "拒绝" {
		t.Fatalf("expected SelectProxy -> 拒绝, got %v", selectedCalls)
	}
	if len(closedConnIDs) != 1 || closedConnIDs[0] != "c-claude-1" {
		t.Fatalf("expected only c-claude-1 closed, got %v", closedConnIDs)
	}
	mu.Unlock()

	// Case 2: Recover when residential node becomes alive again.
	mu.Lock()
	proxiesState["🏠静态住宅ip"] = MihomoProxy{Name: "🏠静态住宅ip", Type: "Socks5", Alive: true}
	selectedCalls = nil
	closedConnIDs = nil
	mu.Unlock()

	action, err = reconcileClaudeFailClosed(context.Background(), client, cfg)
	if err != nil {
		t.Fatalf("recover failed: %v", err)
	}
	if action != "recovered" {
		t.Fatalf("expected action=recovered, got %q", action)
	}
	mu.Lock()
	if len(selectedCalls) != 1 || selectedCalls[0]["name"] != "住宅IP" {
		t.Fatalf("expected SelectProxy -> 住宅IP, got %v", selectedCalls)
	}
	mu.Unlock()

	// Case 3: Disabled guard makes no API requests.
	mu.Lock()
	before := requestsTotal
	mu.Unlock()
	disabledCfg := cfg
	disabledCfg.ClaudeGuardEnabled = false
	action, err = reconcileClaudeFailClosed(context.Background(), client, disabledCfg)
	if err != nil || action != "" {
		t.Fatalf("expected no-op when disabled, got action=%q err=%v", action, err)
	}
	mu.Lock()
	after := requestsTotal
	mu.Unlock()
	if after != before {
		t.Fatalf("expected 0 requests when disabled, got %d", after-before)
	}
}

func TestTrafficTrackerDeltaAndFlush(t *testing.T) {
	ctx := context.Background()
	if _, err := db.Exec(ctx, `DELETE FROM traffic_minute_stats`); err != nil {
		t.Fatalf("clean traffic_minute_stats: %v", err)
	}

	tracker := newTrafficTracker()
	t0 := time.Date(2026, 12, 8, 5, 0, 10, 0, time.UTC)

	// Message 1: baseline only (0 bytes emitted).
	tracker.processMessage(t0, MihomoConnectionsResponse{
		UploadTotal:   1000,
		DownloadTotal: 5000,
		Connections: []MihomoConnection{{
			ID:       "c1",
			Upload:   1000,
			Download: 5000,
			Chains:   []string{"🏠静态住宅ip", "住宅IP", "Claude"},
			Metadata: MihomoConnectionMetadata{SourceIP: "10.0.10.2", Host: "claude.ai", Process: "curl"},
		}},
	})
	if got := tracker.drainBuckets(); len(got) != 0 {
		t.Fatalf("expected 0 buckets on initial baseline, got %d", len(got))
	}

	// Message 2: +200 up, +1500 down.
	tracker.processMessage(t0.Add(10*time.Second), MihomoConnectionsResponse{
		UploadTotal:   1200,
		DownloadTotal: 6500,
		Connections: []MihomoConnection{{
			ID:       "c1",
			Upload:   1200,
			Download: 6500,
			Chains:   []string{"🏠静态住宅ip", "住宅IP", "Claude"},
			Metadata: MihomoConnectionMetadata{SourceIP: "10.0.10.2", Host: "claude.ai", Process: "curl"},
		}},
	})
	buckets := tracker.drainBuckets()
	if len(buckets) != 1 || buckets[0].uploadBytes != 200 || buckets[0].downloadBytes != 1500 {
		t.Fatalf("unexpected delta buckets: %+v", buckets)
	}
	if buckets[0].key.outbound != "🏠静态住宅ip" || buckets[0].key.ruleGroup != "Claude" {
		t.Fatalf("unexpected outbound/ruleGroup: %+v", buckets[0].key)
	}

	if err := flushTrafficBuckets(ctx, buckets); err != nil {
		t.Fatalf("flushTrafficBuckets: %v", err)
	}
	// Second flush of same minute key must accumulate.
	if err := flushTrafficBuckets(ctx, buckets); err != nil {
		t.Fatalf("flushTrafficBuckets second: %v", err)
	}

	var up, down int64
	if err := db.QueryRow(ctx, `SELECT upload_bytes, download_bytes FROM traffic_minute_stats WHERE host='claude.ai'`).Scan(&up, &down); err != nil {
		t.Fatalf("query traffic_minute_stats: %v", err)
	}
	if up != 400 || down != 3000 {
		t.Fatalf("expected accumulated 400/3000, got %d/%d", up, down)
	}

	// Seed an old row beyond retention and verify purgeExpiredTraffic cleans it.
	_, err := db.Exec(ctx, `
		INSERT INTO traffic_minute_stats (bucket_ts, source_ip, host, outbound, rule_group, process, upload_bytes, download_bytes, conn_hits)
		VALUES (NOW() - interval '20 days', '10.0.10.2', 'old.example', 'DIRECT', 'DIRECT', 'app', 10, 20, 1)
	`)
	if err != nil {
		t.Fatalf("seed old traffic: %v", err)
	}
	if err := purgeExpiredTraffic(ctx, 14); err != nil {
		t.Fatalf("purgeExpiredTraffic: %v", err)
	}
	var oldCount int
	_ = db.QueryRow(ctx, `SELECT COUNT(*) FROM traffic_minute_stats WHERE host='old.example'`).Scan(&oldCount)
	if oldCount != 0 {
		t.Fatalf("expected expired row purged, still found %d", oldCount)
	}
}

func TestRefreshProvidersMockMihomo(t *testing.T) {
	var mu sync.Mutex
	refreshed := []string{}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-secret" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if r.Method == http.MethodGet && r.URL.Path == "/providers/proxies" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"providers": map[string]map[string]string{
					"Pool-Relay": {"name": "Pool-Relay", "vehicleType": "HTTP"},
					"Pool-AI":    {"name": "Pool-AI", "vehicleType": "HTTP"},
					"Claude":     {"name": "Claude", "vehicleType": "Compatible"},
				},
			})
			return
		}
		if r.Method == http.MethodPut && len(r.URL.Path) > len("/providers/proxies/") {
			name := r.URL.Path[len("/providers/proxies/"):]
			mu.Lock()
			refreshed = append(refreshed, name)
			mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	cfg := testCfg()
	cfg.MihomoAPIURL = srv.URL

	entry, err := refreshProvidersForUser(context.Background(), "admin-1", "manual", nil, cfg, "test-secret")
	if err != nil {
		t.Fatalf("refreshProvidersForUser: %v", err)
	}
	if entry.Status != "succeeded" || len(refreshed) != 2 {
		t.Fatalf("unexpected sync result entry=%+v refreshed=%v", entry, refreshed)
	}
}

func TestTrafficAggregationQueries(t *testing.T) {
	ctx := context.Background()
	if _, err := db.Exec(ctx, `DELETE FROM traffic_minute_stats`); err != nil {
		t.Fatalf("clean traffic_minute_stats: %v", err)
	}

	now := time.Now().UTC().Truncate(time.Minute)
	_, err := db.Exec(ctx, `
		INSERT INTO traffic_minute_stats (bucket_ts, source_ip, host, outbound, rule_group, process, upload_bytes, download_bytes, conn_hits)
		VALUES
			($1, '10.0.99.2', 'claude.ai', '🏠静态住宅ip', 'Claude', 'agg-test', 100, 900, 2),
			($1, '10.0.99.3', 'api.openai.com', 'youyun|US', 'GPT', 'agg-test', 300, 1700, 4)
	`, now)
	if err != nil {
		t.Fatalf("seed traffic_minute_stats: %v", err)
	}

	sum, err := queryTrafficSummary(ctx, "admin-1", &TrafficRangeParams{Range: "24h", Process: "agg-test"})
	if err != nil {
		t.Fatalf("queryTrafficSummary: %v", err)
	}
	if sum.UploadBytes != 400 || sum.DownloadBytes != 2600 || sum.ConnHits != 6 {
		t.Fatalf("unexpected summary: %+v", sum)
	}

	ts, err := queryTrafficTimeseries(ctx, &TrafficRangeParams{Range: "24h", Process: "agg-test"})
	if err != nil {
		t.Fatalf("queryTrafficTimeseries: %v", err)
	}
	if len(ts.Points) == 0 {
		t.Fatal("expected at least 1 timeseries point")
	}

	bd, err := queryTrafficBreakdown(ctx, &TrafficBreakdownParams{
		Range:     "24h",
		GroupBy:   "outbound",
		RuleGroup: "Claude",
		Process:   "agg-test",
	})
	if err != nil {
		t.Fatalf("queryTrafficBreakdown: %v", err)
	}
	if len(bd.Rows) != 1 || bd.Rows[0].Label != "🏠静态住宅ip" || bd.Rows[0].TotalBytes != 1000 {
		t.Fatalf("unexpected breakdown: %+v", bd.Rows)
	}
}

func TestCloseGroupConnectionsAndAntigravityClassification(t *testing.T) {
	var (
		mu     sync.Mutex
		closed []string
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/connections":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"connections": []map[string]any{
					{"id": "c-google-ai", "chains": []string{"youyun|US-1", "Google-AI-故转", "Google AI"}},
					{"id": "c-other", "chains": []string{"666|JP-1", "通用-智选", "国外兜底"}},
					{"id": "c-manual", "chains": []string{"youyun|US-1", "手动选节点", "Google AI"}},
				},
			})
		case r.Method == http.MethodDelete && len(r.URL.Path) > len("/connections/"):
			id := r.URL.Path[len("/connections/"):]
			mu.Lock()
			closed = append(closed, id)
			mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := newMihomoClient(srv.URL, "")
	n := closeGroupConnections(context.Background(), client, "Google AI")
	if n != 2 || len(closed) != 2 {
		t.Fatalf("want 2 closed connections for Google AI, got n=%d closed=%v", n, closed)
	}

	for _, host := range []string{"daily-cloudcode-pa.googleapis.com", "aicode.googleapis.com", "antigravity.google"} {
		brand, cat := classifySite(host, "youyun|US-1", "Google AI")
		if cat != "AI" || brand != "Antigravity / Google AI" {
			t.Fatalf("host %q: got (%q, %q), want (Antigravity / Google AI, AI)", host, brand, cat)
		}
	}
}

func TestStickyPinGuard(t *testing.T) {
	var (
		mu          sync.Mutex
		proxies     map[string]MihomoProxy
		providers   map[string]MihomoProvider
		conns       []MihomoConnection
		selected    []string
		closedIDs   []string
		connCalls   int
	)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/proxies":
			_ = json.NewEncoder(w).Encode(map[string]any{"proxies": proxies})
		case r.Method == http.MethodGet && r.URL.Path == "/providers/proxies":
			_ = json.NewEncoder(w).Encode(map[string]any{"providers": providers})
		case r.Method == http.MethodPut && r.URL.Path == "/proxies/Google-AI-固定":
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			selected = append(selected, body["name"])
			g := proxies["Google-AI-固定"]
			g.Now = body["name"]
			proxies["Google-AI-固定"] = g
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodGet && r.URL.Path == "/connections":
			connCalls++
			_ = json.NewEncoder(w).Encode(MihomoConnectionsResponse{Connections: conns})
		case r.Method == http.MethodDelete && len(r.URL.Path) > len("/connections/"):
			closedIDs = append(closedIDs, r.URL.Path[len("/connections/"):])
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := newMihomoClient(srv.URL, "")
	guard := newStickyPinGuard()
	watch := []string{"Google-AI-固定"}

	mu.Lock()
	proxies = map[string]MihomoProxy{
		"Google-AI-固定": {Name: "Google-AI-固定", Type: "Selector", Alive: true, Now: "住宅IP", All: []string{"住宅IP", "youyun|US-1", "youyun|TW-1"}},
		"住宅IP":         {Name: "住宅IP", Type: "Fallback", Alive: true, Now: "🏠静态住宅ip", All: []string{"🏠静态住宅ip"}},
		"🏠静态住宅ip":      {Name: "🏠静态住宅ip", Type: "Socks5", Alive: true},
	}
	// Provider proxies live only in /providers/proxies in Mihomo.
	providers = map[string]MihomoProvider{
		"Pool-Google-AI-US": {
			Name: "Pool-Google-AI-US",
			Proxies: []MihomoProxy{
				{Name: "youyun|US-1", Type: "VMess", Alive: true},
			},
		},
		"Pool-Google-AI-Alt": {
			Name: "Pool-Google-AI-Alt",
			Proxies: []MihomoProxy{
				{Name: "youyun|TW-1", Type: "VMess", Alive: true},
			},
		},
	}
	conns = []MihomoConnection{
		{ID: "c-gai-old", Chains: []string{"🏠静态住宅ip", "住宅IP", "Google-AI-固定", "Google AI"}},
		{ID: "c-claude", Chains: []string{"🏠静态住宅ip", "住宅IP", "Claude"}},
	}
	mu.Unlock()

	// 1. Healthy pinned node: zero switching, zero /connections calls.
	if n := guard.checkOnce(context.Background(), client, watch); n != 0 || connCalls != 0 || len(selected) != 0 {
		t.Fatalf("healthy pinned node must be no-op, got n=%d connCalls=%d selected=%v", n, connCalls, selected)
	}

	// 2. Transient blip (2 failed ticks then recovery): MUST NOT switch or close connections.
	mu.Lock()
	res := proxies["🏠静态住宅ip"]
	res.Alive = false
	proxies["🏠静态住宅ip"] = res
	mu.Unlock()

	for i := range 2 {
		if n := guard.checkOnce(context.Background(), client, watch); n != 0 {
			t.Fatalf("transient fail tick %d must not switch yet", i+1)
		}
	}
	// Recover on tick 3 -> counter resets.
	mu.Lock()
	res.Alive = true
	proxies["🏠静态住宅ip"] = res
	mu.Unlock()
	if n := guard.checkOnce(context.Background(), client, watch); n != 0 || len(selected) != 0 {
		t.Fatalf("recovery after 2 ticks must keep pinned node, got selected=%v", selected)
	}

	// 3. Sustained outage (3 consecutive failed ticks): switches ONCE to alive provider node youyun|US-1,
	// closes ONLY c-gai-old, preserves c-claude.
	mu.Lock()
	res.Alive = false
	proxies["🏠静态住宅ip"] = res
	mu.Unlock()

	for range 2 {
		if n := guard.checkOnce(context.Background(), client, watch); n != 0 {
			t.Fatal("must wait for 3 consecutive failures")
		}
	}
	if n := guard.checkOnce(context.Background(), client, watch); n != 1 {
		t.Fatalf("expected 1 switch on 3rd consecutive failure, got %d", n)
	}
	if len(selected) != 1 || selected[0] != "youyun|US-1" {
		t.Fatalf("expected failover to youyun|US-1, got %v", selected)
	}
	if len(closedIDs) != 1 || closedIDs[0] != "c-gai-old" {
		t.Fatalf("expected only c-gai-old closed (not c-claude), got %v", closedIDs)
	}

	// 4. Sticky: when 🏠静态住宅ip recovers later, MUST NOT snap back to 住宅IP!
	mu.Lock()
	res.Alive = true
	proxies["🏠静态住宅ip"] = res
	selected = nil
	closedIDs = nil
	mu.Unlock()

	if n := guard.checkOnce(context.Background(), client, watch); n != 0 || len(selected) != 0 {
		t.Fatalf("sticky guard must NOT snap back when old node recovers, got n=%d selected=%v", n, selected)
	}
}

func TestResolveTimeWindowAndUnlimitedRetention(t *testing.T) {
	// Custom range with explicit start..end produces both bounds and adaptive bucket size.
	since, until, hasUntil, bucket := resolveTimeWindow("custom:2026-12-01T00:00:00Z..2026-12-03T12:00:00Z")
	if !hasUntil {
		t.Fatal("custom start..end must set hasUntil=true")
	}
	if since.Format(time.RFC3339) != "2026-12-01T00:00:00Z" || until.Format(time.RFC3339) != "2026-12-03T12:00:00Z" {
		t.Fatalf("unexpected custom bounds: since=%s until=%s", since, until)
	}
	if bucket != 3600 {
		t.Fatalf("60h span should pick 3600s bucket, got %d", bucket)
	}

	// Reversed custom bounds are automatically normalized.
	s2, u2, has2, _ := resolveTimeWindow("custom:2026-12-10..2026-12-05")
	if !has2 || !s2.Before(u2) {
		t.Fatalf("reversed custom bounds must be swapped: since=%s until=%s", s2, u2)
	}

	// "all" spans back to Unix epoch without upper cutoff.
	sAll, _, hasAll, _ := resolveTimeWindow("all")
	if hasAll || !sAll.Equal(time.Unix(0, 0).UTC()) {
		t.Fatalf("all range mismatch: since=%s hasUntil=%v", sAll, hasAll)
	}

	// Unlimited retention (0) must NOT purge historical rows.
	ctx := context.Background()
	oldTS := time.Now().UTC().Add(-400 * 24 * time.Hour).Truncate(time.Minute)
	if _, err := db.Exec(ctx, `
		INSERT INTO traffic_minute_stats (bucket_ts, source_ip, host, outbound, rule_group, process, upload_bytes, download_bytes, conn_hits)
		VALUES ($1, '10.99.99.99', 'keep-forever.example', 'DIRECT', 'TEST', '', 100, 200, 1)
		ON CONFLICT DO NOTHING
	`, oldTS); err != nil {
		t.Fatalf("seed old row: %v", err)
	}
	defer db.Exec(ctx, `DELETE FROM traffic_minute_stats WHERE host = 'keep-forever.example'`)

	if err := purgeExpiredTraffic(ctx, 0); err != nil {
		t.Fatalf("purgeExpiredTraffic(0): %v", err)
	}
	var cnt int
	if err := db.QueryRow(ctx, `SELECT COUNT(*) FROM traffic_minute_stats WHERE host = 'keep-forever.example'`).Scan(&cnt); err != nil || cnt != 1 {
		t.Fatalf("unlimited retention (0) must keep old row, got cnt=%d err=%v", cnt, err)
	}

	// buildTrafficWhere emits both >= and <= for custom ranges.
	clause, args, _, _ := buildTrafficWhere(&TrafficRangeParams{Range: "custom:2026-12-01T00:00:00Z..2026-12-02T00:00:00Z"})
	if !strings.Contains(clause, "bucket_ts >= $1") || !strings.Contains(clause, "bucket_ts <= $2") || len(args) != 2 {
		t.Fatalf("unexpected custom where clause=%q args=%v", clause, args)
	}
}
