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
	"strings"
	"sync"
	"time"

	"encore.dev/rlog"
)

// ---------------------------------------------------------------------------
// SmartDNS Activity Client & Polling
// ---------------------------------------------------------------------------

type smartDNSLiveItem struct {
	ClientIP    string `json:"client_ip"`
	Host        string `json:"host"`
	DomainGroup string `json:"domain_group"`
	Hits        int64  `json:"hits"`
	LastSeen    string `json:"last_seen"`
}

type smartDNSLiveResponse struct {
	Available    bool               `json:"available"`
	Items        []smartDNSLiveItem `json:"items"`
	TotalClients int                `json:"total_clients"`
}

type smartDNSBucketItem struct {
	BucketTS    string `json:"bucket_ts"`
	ClientIP    string `json:"client_ip"`
	Host        string `json:"host"`
	DomainGroup string `json:"domain_group"`
	Hits        int    `json:"hits"`
}

type smartDNSBucketsResponse struct {
	Buckets []smartDNSBucketItem `json:"buckets"`
}

var (
	smartDNSPollMu sync.Mutex
	smartDNSPollAt time.Time
)

func loadSmartDNSEndpoint() string {
	return strings.TrimRight(strings.TrimSpace(os.Getenv("SMARTDNS_ACTIVITY_ENDPOINT")), "/")
}

func fetchSmartDNSJSON(ctx context.Context, client *http.Client, endpoint, secret string, dst any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	if secret != "" {
		req.Header.Set("Authorization", "Bearer "+secret)
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	// Allow up to 32 MiB because initial 2h bucket backfill can return ~50k rows.
	body, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if err != nil {
		return err
	}
	return json.Unmarshal(body, dst)
}

func normalizeSmartDNSClientIP(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if addr, err := netip.ParseAddr(s); err == nil {
		return addr.Unmap().String()
	}
	return s
}

func pollSmartDNSBucketsOnce(ctx context.Context) {
	ep := loadSmartDNSEndpoint()
	if ep == "" || db == nil {
		return
	}
	secret := strings.TrimSpace(os.Getenv("HYSTERIA_STATS_SECRET"))

	smartDNSPollMu.Lock()
	prevPoll := smartDNSPollAt
	smartDNSPollMu.Unlock()

	now := time.Now().UTC()
	var since time.Time
	if prevPoll.IsZero() {
		since = now.Add(-2 * time.Hour)
	} else {
		since = prevPoll.Add(-2 * time.Minute)
	}

	u := ep + "/dns/buckets?since=" + url.QueryEscape(since.Format(time.RFC3339))
	client := &http.Client{Timeout: 15 * time.Second}
	var resp smartDNSBucketsResponse
	if err := fetchSmartDNSJSON(ctx, client, u, secret, &resp); err != nil {
		rlog.Warn("failed to fetch smartdns activity buckets", "url", u, "err", err)
		return
	}

	infraIPs := loadInfrastructureIPSet(ctx)

	type aggKey struct {
		BucketTS time.Time
		ClientIP string
		Host     string
	}
	type aggVal struct {
		DomainGroup string
		Hits        int32
	}
	agg := make(map[aggKey]*aggVal, len(resp.Buckets))

	for _, b := range resp.Buckets {
		cip := normalizeSmartDNSClientIP(b.ClientIP)
		if cip == "" || infraIPs[cip] {
			continue
		}
		host := normalizeTrafficHost(b.Host)
		if isNoiseTrafficHost(host) {
			continue
		}
		ts, err := time.Parse(time.RFC3339, strings.TrimSpace(b.BucketTS))
		if err != nil {
			continue
		}
		ts = ts.UTC().Truncate(time.Minute)
		k := aggKey{BucketTS: ts, ClientIP: cip, Host: host}
		v := agg[k]
		if v == nil {
			v = &aggVal{}
			agg[k] = v
		}
		v.Hits += int32(b.Hits)
		if v.DomainGroup == "" && strings.TrimSpace(b.DomainGroup) != "" {
			v.DomainGroup = strings.TrimSpace(b.DomainGroup)
		}
	}

	if len(agg) == 0 {
		smartDNSPollMu.Lock()
		smartDNSPollAt = now
		smartDNSPollMu.Unlock()
		return
	}

	// Flatten & batch-upsert in chunks of 1,000 rows via UNNEST.
	const chunkSize = 1000
	tsList := make([]time.Time, 0, len(agg))
	ipList := make([]string, 0, len(agg))
	hostList := make([]string, 0, len(agg))
	groupList := make([]string, 0, len(agg))
	hitsList := make([]int32, 0, len(agg))
	for k, v := range agg {
		tsList = append(tsList, k.BucketTS)
		ipList = append(ipList, k.ClientIP)
		hostList = append(hostList, k.Host)
		groupList = append(groupList, v.DomainGroup)
		hitsList = append(hitsList, v.Hits)
	}

	for start := 0; start < len(tsList); start += chunkSize {
		end := start + chunkSize
		if end > len(tsList) {
			end = len(tsList)
		}
		if _, err := db.Exec(ctx, `
			INSERT INTO lan_dns_host_minute_stats (bucket_ts, client_ip, host, domain_group, hits)
			SELECT * FROM UNNEST($1::timestamptz[], $2::text[], $3::text[], $4::text[], $5::int[])
			ON CONFLICT (bucket_ts, client_ip, host) DO UPDATE SET
				hits = GREATEST(lan_dns_host_minute_stats.hits, EXCLUDED.hits),
				domain_group = CASE
					WHEN EXCLUDED.domain_group <> '' THEN EXCLUDED.domain_group
					ELSE lan_dns_host_minute_stats.domain_group
				END
		`, tsList[start:end], ipList[start:end], hostList[start:end], groupList[start:end], hitsList[start:end]); err != nil {
			rlog.Warn("failed to upsert smartdns activity batch", "err", err)
			return
		}
	}

	smartDNSPollMu.Lock()
	smartDNSPollAt = now
	smartDNSPollMu.Unlock()
}

func fetchSmartDNSLive(ctx context.Context, infraIPs map[string]bool, deviceMap map[string]DeviceAlias) ([]LiveActivityItem, ProxySourceStatus) {
	st := ProxySourceStatus{Source: "smartdns", Label: "内网 DNS 审计"}
	ep := loadSmartDNSEndpoint()
	if ep == "" {
		st.Detail = "未配置"
		return nil, st
	}
	secret := strings.TrimSpace(os.Getenv("HYSTERIA_STATS_SECRET"))

	tctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	client := &http.Client{Timeout: 2 * time.Second}
	var resp smartDNSLiveResponse
	if err := fetchSmartDNSJSON(tctx, client, ep+"/dns/live?window=120", secret, &resp); err != nil {
		st.Detail = err.Error()
		return nil, st
	}

	items := make([]LiveActivityItem, 0, len(resp.Items))
	for _, it := range resp.Items {
		cip := normalizeSmartDNSClientIP(it.ClientIP)
		if cip == "" || infraIPs[cip] {
			continue
		}
		host := normalizeTrafficHost(it.Host)
		if isNoiseTrafficHost(host) {
			continue
		}
		brand, category := classifySite(host, "国内直连", "DNS")

		name := ""
		site := ""
		if dev, ok := deviceMap[cip]; ok {
			name = dev.DisplayName
			site = dev.Site
		}
		if site == "" {
			site = inferSiteFromIP(cip)
		}

		items = append(items, LiveActivityItem{
			ActorKind:  ActorKindLAN,
			ActorKey:   cip,
			ActorName:  name,
			ActorSite:  site,
			Host:       host,
			Brand:      brand,
			Category:   category,
			Outbound:   "",
			RuleGroup:  "DNS",
			Hits:       it.Hits,
			StartedAt:  it.LastSeen,
			LastSeenAt: it.LastSeen,
			SourceIP:   cip,
			Instances:  []string{"SmartDNS"},
		})
	}

	st.Available = true
	st.Detail = fmt.Sprintf("%d 活跃设备 · %d 条目", resp.TotalClients, len(items))
	return items, st
}
