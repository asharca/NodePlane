package gateway

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"encore.dev/beta/auth"
	"encore.dev/et"

	authsvc "subs-check-re/services/auth"
)

func withGatewayAdminAuth(userID string) context.Context {
	et.OverrideAuthInfo(auth.UID(userID), &authsvc.UserClaims{
		UserID:   userID,
		Username: "admin",
		Role:     "admin",
	})
	return context.Background()
}

func TestPollSmartDNSBucketsOnceBatchAndIdempotent(t *testing.T) {
	if db == nil {
		t.Skip("no DB available")
	}
	ctx := context.Background()
	testIP := "192.168.10.244"
	_, _ = db.Exec(ctx, `DELETE FROM lan_dns_host_minute_stats WHERE client_ip = $1 OR client_ip = '10.0.10.1'`, testIP)

	// Reset poll timestamp so pollSmartDNSBucketsOnce uses 2h backfill.
	smartDNSPollMu.Lock()
	smartDNSPollAt = time.Time{}
	smartDNSPollMu.Unlock()

	bucketTS := time.Now().UTC().Truncate(time.Minute).Format(time.RFC3339)
	hits := 12

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/dns/buckets" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(smartDNSBucketsResponse{
			Buckets: []smartDNSBucketItem{
				{BucketTS: bucketTS, ClientIP: testIP, Host: "work.weixin.qq.com.", DomainGroup: "gui-office", Hits: hits},
				{BucketTS: bucketTS, ClientIP: testIP, Host: "1.10.168.192.in-addr.arpa", DomainGroup: "gui-office", Hits: 5},
				{BucketTS: bucketTS, ClientIP: "10.0.10.1", Host: "baidu.com", DomainGroup: "", Hits: 9}, // infra IP, skipped
			},
		})
	}))
	defer srv.Close()

	// Seed 10.0.10.1 as infra IP only if not present (cleanup afterwards if inserted? Leave infra alone, use hardcoded 127.0.0.1 instead for safety).
	t.Setenv("SMARTDNS_ACTIVITY_ENDPOINT", srv.URL)
	t.Setenv("HYSTERIA_STATS_SECRET", "test-secret")

	pollSmartDNSBucketsOnce(ctx)

	var storedHits int
	var storedGroup string
	err := db.QueryRow(ctx, `
		SELECT hits, domain_group FROM lan_dns_host_minute_stats
		WHERE client_ip = $1 AND host = 'work.weixin.qq.com'
	`, testIP).Scan(&storedHits, &storedGroup)
	if err != nil {
		t.Fatalf("expected smartdns row in DB: %v", err)
	}
	if storedHits != 12 || storedGroup != "gui-office" {
		t.Fatalf("got hits=%d group=%q, want 12 / gui-office", storedHits, storedGroup)
	}

	// Verify reverse DNS noise was filtered.
	var noiseCnt int
	_ = db.QueryRow(ctx, `
		SELECT COUNT(*) FROM lan_dns_host_minute_stats WHERE client_ip = $1 AND host LIKE '%in-addr%'
	`, testIP).Scan(&noiseCnt)
	if noiseCnt != 0 {
		t.Fatalf("expected reverse DNS noise filtered, got %d", noiseCnt)
	}

	// Second poll with smaller hits keeps GREATEST(12, 3) = 12; larger hits updates to 25.
	hits = 3
	pollSmartDNSBucketsOnce(ctx)
	_ = db.QueryRow(ctx, `
		SELECT hits FROM lan_dns_host_minute_stats WHERE client_ip = $1 AND host = 'work.weixin.qq.com'
	`, testIP).Scan(&storedHits)
	if storedHits != 12 {
		t.Fatalf("idempotent GREATEST check: got %d, want 12", storedHits)
	}

	hits = 25
	pollSmartDNSBucketsOnce(ctx)
	_ = db.QueryRow(ctx, `
		SELECT hits FROM lan_dns_host_minute_stats WHERE client_ip = $1 AND host = 'work.weixin.qq.com'
	`, testIP).Scan(&storedHits)
	if storedHits != 25 {
		t.Fatalf("expected updated hits 25, got %d", storedHits)
	}

	_, _ = db.Exec(ctx, `DELETE FROM lan_dns_host_minute_stats WHERE client_ip = $1`, testIP)
}

func TestMergeSmartDNSAndMihomoLiveActivityAndLANActor(t *testing.T) {
	if db == nil {
		t.Skip("no DB available")
	}
	ctx := withGatewayAdminAuth("admin-dns-test")
	domesticIP := "192.168.10.245"
	_, _ = db.Exec(ctx, `DELETE FROM lan_dns_host_minute_stats WHERE client_ip = $1`, domesticIP)
	_, _ = db.Exec(ctx, `DELETE FROM traffic_minute_stats WHERE source_ip = $1`, domesticIP)
	_, _ = db.Exec(ctx, `DELETE FROM gateway_device_aliases WHERE ip = $1`, domesticIP)

	// 1. Test mergeActivityItems promotes Mihomo outbound over SmartDNS empty outbound.
	merged := mergeActivityItems([]LiveActivityItem{
		{
			ActorKind: ActorKindLAN,
			ActorKey:  domesticIP,
			Host:      "claude.ai",
			Brand:     "Claude / Anthropic",
			Category:  "AI",
			RuleGroup: "DNS",
			Hits:      3,
			Instances: []string{"SmartDNS"},
		},
		{
			ActorKind: ActorKindLAN,
			ActorKey:  domesticIP,
			Host:      "claude.ai",
			Brand:     "Claude / Anthropic",
			Category:  "AI",
			Outbound:  "🏠静态住宅ip",
			RuleGroup: "Claude",
			Network:   "tcp",
			Port:      "443",
			Download:  4096,
			Hits:      1,
		},
	})
	if len(merged) != 1 {
		t.Fatalf("expected 1 merged item, got %d", len(merged))
	}
	if merged[0].Outbound != "🏠静态住宅ip" || merged[0].RuleGroup != "Claude" || merged[0].Download != 4096 || merged[0].Hits != 4 {
		t.Fatalf("expected promoted Mihomo metadata + summed hits, got %+v", merged[0])
	}

	// 2. Test domestic-only LAN device appears in ListTrafficActors and GetTrafficActorDetail.
	nowBucket := time.Now().UTC().Truncate(time.Minute)
	_, err := db.Exec(ctx, `
		INSERT INTO lan_dns_host_minute_stats (bucket_ts, client_ip, host, domain_group, hits)
		VALUES
			($1, $2, 'www.douyin.com', 'gui-office', 30),
			($1, $2, 'dingtalk.com', 'gui-office', 10)
	`, nowBucket, domesticIP)
	if err != nil {
		t.Fatalf("seed lan_dns_host_minute_stats: %v", err)
	}
	_, _ = db.Exec(ctx, `
		INSERT INTO gateway_device_aliases (ip, custom_name, site)
		VALUES ($1, '张三测试电脑', '贵阳')
	`, domesticIP)

	// Avoid external calls during ListTrafficActors / GetTrafficActorDetail by clearing live endpoints.
	t.Setenv("HYSTERIA_ACTIVITY_ENDPOINTS", "")
	t.Setenv("SMARTDNS_ACTIVITY_ENDPOINT", "")

	actorsResp, err := ListTrafficActors(ctx, &ListTrafficActorsParams{Range: "24h", Kind: "lan_device", Search: "192.168.10.245"})
	if err != nil {
		t.Fatalf("ListTrafficActors failed: %v", err)
	}
	if len(actorsResp.Actors) != 1 {
		t.Fatalf("expected domestic-only actor in ListTrafficActors, got %+v", actorsResp.Actors)
	}
	if actorsResp.Actors[0].DisplayName != "张三测试电脑" || actorsResp.Actors[0].RangeHits != 40 {
		t.Fatalf("unexpected domestic actor summary: %+v", actorsResp.Actors[0])
	}

	detail, err := GetTrafficActorDetail(ctx, "lan_device", domesticIP, &ActorDetailParams{Range: "24h"})
	if err != nil {
		t.Fatalf("GetTrafficActorDetail failed: %v", err)
	}
	if len(detail.TopSites) != 2 || detail.TopSites[0].Host != "www.douyin.com" || detail.TopSites[0].Brand != "抖音" {
		t.Fatalf("unexpected TopSites: %+v", detail.TopSites)
	}
	if len(detail.Categories) == 0 || detail.Categories[0].Category != "影音" {
		t.Fatalf("unexpected Categories: %+v", detail.Categories)
	}
	var heatmapHits int64
	for _, b := range detail.HourlyHeatmap {
		heatmapHits += b.Hits
	}
	if heatmapHits != 40 {
		t.Fatalf("expected combined HourlyHeatmap hits = 40, got %d", heatmapHits)
	}

	_, _ = db.Exec(ctx, `DELETE FROM lan_dns_host_minute_stats WHERE client_ip = $1`, domesticIP)
	_, _ = db.Exec(ctx, `DELETE FROM gateway_device_aliases WHERE ip = $1`, domesticIP)
}
