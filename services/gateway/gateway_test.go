package gateway

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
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

	if err := ValidateProxySelection(cfg, "GPT", "住宅IP"); err == nil {
		t.Fatal("GPT -> 住宅IP must be rejected")
	}
	if err := ValidateProxySelection(cfg, "Google", "🏠静态住宅ip"); err == nil {
		t.Fatal("Google -> 🏠静态住宅ip must be rejected")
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
		"GPT": {
			Name:  "GPT",
			Type:  "Selector",
			Alive: true,
			Now:   "AI-洁净-智选",
			All:   []string{"AI-洁净-智选", "US-智选"},
		},
	}

	res := AuditMihomoCompliance(cfg, compliant)
	if !res.Compliant || len(res.Issues) != 0 {
		t.Fatalf("expected compliant layout, got issues=%v", res.Issues)
	}

	leaked := map[string]MihomoProxy{
		"Claude": compliant["Claude"],
		"住宅IP":   compliant["住宅IP"],
		"GPT": {
			Name:  "GPT",
			Type:  "Selector",
			Alive: true,
			Now:   "住宅IP",
			All:   []string{"住宅IP", "AI-洁净-智选"},
		},
	}
	resLeak := AuditMihomoCompliance(cfg, leaked)
	if resLeak.Compliant || len(resLeak.Issues) == 0 {
		t.Fatal("expected residential leak into GPT group to fail audit")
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
