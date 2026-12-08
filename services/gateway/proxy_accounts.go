package gateway

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"encore.dev/rlog"
	_ "modernc.org/sqlite"
)

type hysteriaEndpoint struct {
	Instance string
	URL      string
}

type hy2UserKey struct {
	Instance string
	Account  string
}

type hy2Counters struct {
	Tx int64 `json:"tx"`
	Rx int64 `json:"rx"`
}

type hy2BucketKey struct {
	BucketTS time.Time
	Instance string
	Account  string
}

type hy2Bucket struct {
	Key           hy2BucketKey
	UploadBytes   int64
	DownloadBytes int64
	OnlineCount   int
}

type hy2SourceState struct {
	LastPollAt time.Time
	LastError  string
}

// hysteriaStatsTracker collects per-account traffic increments from Hysteria2
// trafficStats endpoints without ever issuing ?clear=1 so upstream consumers
// (e.g. oversea.rhzy.ai) keep their own billing cycles intact.
type hysteriaStatsTracker struct {
	mu       sync.Mutex
	prev     map[hy2UserKey]hy2Counters
	online   map[hy2UserKey]int
	lastSeen map[hy2UserKey]time.Time
	buffer   map[hy2BucketKey]*hy2Bucket
	states   map[string]hy2SourceState
}

func newHysteriaStatsTracker() *hysteriaStatsTracker {
	return &hysteriaStatsTracker{
		prev:     make(map[hy2UserKey]hy2Counters),
		online:   make(map[hy2UserKey]int),
		lastSeen: make(map[hy2UserKey]time.Time),
		buffer:   make(map[hy2BucketKey]*hy2Bucket),
		states:   make(map[string]hy2SourceState),
	}
}

func parseHysteriaStatsEndpoints(raw string) []hysteriaEndpoint {
	var out []hysteriaEndpoint
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		eq := strings.IndexByte(part, '=')
		if eq <= 0 {
			continue
		}
		inst := strings.TrimSpace(part[:eq])
		u := strings.TrimRight(strings.TrimSpace(part[eq+1:]), "/")
		if inst == "" || u == "" {
			continue
		}
		out = append(out, hysteriaEndpoint{Instance: inst, URL: u})
	}
	return out
}

func loadHysteriaStatsConfig() (endpoints []hysteriaEndpoint, secret string) {
	endpoints = parseHysteriaStatsEndpoints(os.Getenv("HYSTERIA_STATS_ENDPOINTS"))
	secret = strings.TrimSpace(os.Getenv("HYSTERIA_STATS_SECRET"))
	return endpoints, secret
}

func (t *hysteriaStatsTracker) processSample(now time.Time, instance string, traffic map[string]hy2Counters, online map[string]int) {
	t.mu.Lock()
	defer t.mu.Unlock()

	bucketTS := now.UTC().Truncate(time.Minute)

	// Refresh live online counts for this instance.
	for k := range t.online {
		if k.Instance == instance {
			delete(t.online, k)
		}
	}
	for user, cnt := range online {
		if cnt <= 0 {
			continue
		}
		k := hy2UserKey{Instance: instance, Account: user}
		t.online[k] = cnt
		t.lastSeen[k] = now.UTC()
	}

	seenUsers := make(map[string]struct{}, len(traffic))
	for user, curr := range traffic {
		seenUsers[user] = struct{}{}
		uk := hy2UserKey{Instance: instance, Account: user}
		prev, existed := t.prev[uk]
		t.prev[uk] = curr
		if !existed {
			// Establish baseline on first observation; subsequent ticks capture deltas.
			continue
		}

		// Handle counter resets cleanly when an external panel calls ?clear=1 or service restarts.
		var txDelta, rxDelta int64
		if curr.Tx >= prev.Tx {
			txDelta = curr.Tx - prev.Tx
		} else {
			txDelta = curr.Tx
		}
		if curr.Rx >= prev.Rx {
			rxDelta = curr.Rx - prev.Rx
		} else {
			rxDelta = curr.Rx
		}
		if txDelta == 0 && rxDelta == 0 {
			continue
		}
		t.lastSeen[uk] = now.UTC()

		bk := hy2BucketKey{BucketTS: bucketTS, Instance: instance, Account: user}
		onlineCnt := t.online[uk]
		if b, ok := t.buffer[bk]; ok {
			b.DownloadBytes += txDelta // Hysteria2 tx = server->client (user download)
			b.UploadBytes += rxDelta   // Hysteria2 rx = client->server (user upload)
			if onlineCnt > b.OnlineCount {
				b.OnlineCount = onlineCnt
			}
		} else {
			t.buffer[bk] = &hy2Bucket{
				Key:           bk,
				UploadBytes:   rxDelta,
				DownloadBytes: txDelta,
				OnlineCount:   onlineCnt,
			}
		}
	}

	for uk := range t.prev {
		if uk.Instance == instance {
			if _, ok := seenUsers[uk.Account]; !ok {
				delete(t.prev, uk)
			}
		}
	}

	t.states[instance] = hy2SourceState{LastPollAt: now.UTC()}
}

func (t *hysteriaStatsTracker) recordError(instance string, err error) {
	t.mu.Lock()
	t.states[instance] = hy2SourceState{
		LastPollAt: time.Now().UTC(),
		LastError:  err.Error(),
	}
	t.mu.Unlock()
}

func (t *hysteriaStatsTracker) drainBuckets() []hy2Bucket {
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.buffer) == 0 {
		return nil
	}
	out := make([]hy2Bucket, 0, len(t.buffer))
	for _, b := range t.buffer {
		out = append(out, *b)
	}
	t.buffer = make(map[hy2BucketKey]*hy2Bucket)
	return out
}

func (t *hysteriaStatsTracker) snapshotOnlineAndStates() (map[hy2UserKey]int, map[hy2UserKey]time.Time, map[string]hy2SourceState) {
	t.mu.Lock()
	defer t.mu.Unlock()
	online := make(map[hy2UserKey]int, len(t.online))
	for k, v := range t.online {
		online[k] = v
	}
	lastSeen := make(map[hy2UserKey]time.Time, len(t.lastSeen))
	for k, v := range t.lastSeen {
		lastSeen[k] = v
	}
	states := make(map[string]hy2SourceState, len(t.states))
	for k, v := range t.states {
		states[k] = v
	}
	return online, lastSeen, states
}

func fetchHysteriaJSON(ctx context.Context, client *http.Client, endpointURL, secret string, dst any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpointURL, nil)
	if err != nil {
		return err
	}
	if secret != "" {
		req.Header.Set("Authorization", secret)
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return err
	}
	return json.Unmarshal(body, dst)
}

func pollHysteriaStatsOnce(ctx context.Context, tracker *hysteriaStatsTracker) {
	endpoints, secret := loadHysteriaStatsConfig()
	if len(endpoints) == 0 {
		return
	}
	client := &http.Client{Timeout: 5 * time.Second}
	now := time.Now().UTC()

	for _, ep := range endpoints {
		var traffic map[string]hy2Counters
		if err := fetchHysteriaJSON(ctx, client, ep.URL+"/traffic", secret, &traffic); err != nil {
			tracker.recordError(ep.Instance, err)
			continue
		}
		var online map[string]int
		if err := fetchHysteriaJSON(ctx, client, ep.URL+"/online", secret, &online); err != nil {
			online = map[string]int{}
		}
		tracker.processSample(now, ep.Instance, traffic, online)
	}

	buckets := tracker.drainBuckets()
	if err := flushHysteriaBuckets(ctx, buckets); err != nil {
		rlog.Warn("failed to flush hysteria stats buckets", "err", err)
	}
}

func flushHysteriaBuckets(ctx context.Context, buckets []hy2Bucket) error {
	if len(buckets) == 0 || db == nil {
		return nil
	}
	tx, err := db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	for _, b := range buckets {
		if _, err := tx.Exec(ctx, `
			INSERT INTO proxy_account_minute_stats (
				bucket_ts, source, instance, account, upload_bytes, download_bytes, online_count
			) VALUES ($1, 'hysteria2', $2, $3, $4, $5, $6)
			ON CONFLICT (bucket_ts, source, instance, account) DO UPDATE SET
				upload_bytes   = proxy_account_minute_stats.upload_bytes + EXCLUDED.upload_bytes,
				download_bytes = proxy_account_minute_stats.download_bytes + EXCLUDED.download_bytes,
				online_count   = GREATEST(proxy_account_minute_stats.online_count, EXCLUDED.online_count)
		`, b.Key.BucketTS, b.Key.Instance, b.Key.Account, b.UploadBytes, b.DownloadBytes, b.OnlineCount); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func purgeExpiredProxyAccounts(ctx context.Context, retentionDays int) error {
	if retentionDays <= 0 || db == nil {
		return nil
	}
	_, err := db.Exec(ctx, `
		DELETE FROM proxy_account_minute_stats
		WHERE bucket_ts < NOW() - make_interval(days => $1)
	`, retentionDays)
	return err
}

// --- API & s-ui SQLite Read-Only Query ---

type ProxyAccountsParams struct {
	Range  string `query:"range"`  // 1h, 6h, 24h, 7d, 14d
	Source string `query:"source"` // all, s-ui, hysteria2
}

type ProxySourceStatus struct {
	Source    string `json:"source"`
	Label     string `json:"label"`
	Available bool   `json:"available"`
	Detail    string `json:"detail"`
}

type ProxyAccountItem struct {
	Source                string `json:"source"` // s-ui, hysteria2
	Instance              string `json:"instance"`
	Account               string `json:"account"`
	Remark                string `json:"remark"`
	Enabled               bool   `json:"enabled"`
	Online                bool   `json:"online"`
	OnlineCount           int    `json:"online_count"`
	RangeUploadBytes      int64  `json:"range_upload_bytes"`
	RangeDownloadBytes    int64  `json:"range_download_bytes"`
	RangeTotalBytes       int64  `json:"range_total_bytes"`
	CumulativeUploadBytes int64  `json:"cumulative_upload_bytes"`
	CumulativeDownBytes   int64  `json:"cumulative_download_bytes"`
	CumulativeTotalBytes  int64  `json:"cumulative_total_bytes"`
	LastActiveAt          string `json:"last_active_at"`
}

type ProxyAccountsResponse struct {
	Range         string              `json:"range"`
	Source        string              `json:"source"`
	SourcesStatus []ProxySourceStatus `json:"sources_status"`
	Accounts      []ProxyAccountItem  `json:"accounts"`
}

func suiDBPath() string {
	p := strings.TrimSpace(os.Getenv("SUI_DB_PATH"))
	if p == "" {
		return "/data/s-ui-db/s-ui.db"
	}
	return p
}

func querySUIAccountsFromPath(ctx context.Context, dbPath string, since time.Time, now time.Time) ([]ProxyAccountItem, ProxySourceStatus) {
	status := ProxySourceStatus{Source: "s-ui", Label: "s-ui (10.0.10.4)"}
	if dbPath == "" {
		status.Detail = "SUI_DB_PATH 未配置"
		return nil, status
	}
	if _, err := os.Stat(dbPath); err != nil {
		status.Detail = "数据库文件不可访问"
		return nil, status
	}

	dsn := fmt.Sprintf("file:%s?mode=ro&_busy_timeout=3000", dbPath)
	sdb, err := sql.Open("sqlite", dsn)
	if err != nil {
		status.Detail = err.Error()
		return nil, status
	}
	defer sdb.Close()

	type rangeTotals struct {
		up   int64
		down int64
	}
	rangeByUser := make(map[string]rangeTotals)
	statRows, err := sdb.QueryContext(ctx, `
		SELECT tag,
		       COALESCE(SUM(CASE WHEN direction = 1 THEN traffic ELSE 0 END), 0) AS range_up,
		       COALESCE(SUM(CASE WHEN direction = 0 THEN traffic ELSE 0 END), 0) AS range_down
		FROM stats
		WHERE resource = 'user' AND date_time >= ?
		GROUP BY tag
	`, since.Unix())
	if err != nil {
		status.Detail = fmt.Sprintf("读取 stats 失败: %v", err)
		return nil, status
	}
	for statRows.Next() {
		var tag string
		var rUp, rDown int64
		if err := statRows.Scan(&tag, &rUp, &rDown); err == nil {
			rangeByUser[tag] = rangeTotals{up: rUp, down: rDown}
		}
	}
	_ = statRows.Close()

	clientRows, err := sdb.QueryContext(ctx, `
		SELECT name, enable, COALESCE(up, 0), COALESCE(down, 0),
		       COALESCE(total_up, 0), COALESCE(total_down, 0),
		       COALESCE(online_at, 0), COALESCE("desc", ''), COALESCE("group", '')
		FROM clients
		ORDER BY id ASC
	`)
	if err != nil {
		status.Detail = fmt.Sprintf("读取 clients 失败: %v", err)
		return nil, status
	}
	defer clientRows.Close()

	nowUnix := now.Unix()
	out := make([]ProxyAccountItem, 0)
	onlineCntTotal := 0
	for clientRows.Next() {
		var (
			name, desc, grp             string
			enableInt                   int64
			up, down, totalUp, totalDn  int64
			onlineAt                    int64
		)
		if err := clientRows.Scan(&name, &enableInt, &up, &down, &totalUp, &totalDn, &onlineAt, &desc, &grp); err != nil {
			continue
		}
		rt := rangeByUser[name]
		cumUp := totalUp + up
		cumDown := totalDn + down
		isOnline := onlineAt > 0 && (nowUnix-onlineAt) <= 300
		onlineCnt := 0
		if isOnline {
			onlineCnt = 1
			onlineCntTotal++
		}
		lastActive := ""
		if onlineAt > 0 {
			lastActive = time.Unix(onlineAt, 0).UTC().Format(time.RFC3339)
		}
		remark := strings.TrimSpace(desc)
		if remark == "" {
			remark = strings.TrimSpace(grp)
		}
		out = append(out, ProxyAccountItem{
			Source:                "s-ui",
			Instance:              "s-ui",
			Account:               name,
			Remark:                remark,
			Enabled:               enableInt != 0,
			Online:                isOnline,
			OnlineCount:           onlineCnt,
			RangeUploadBytes:      rt.up,
			RangeDownloadBytes:    rt.down,
			RangeTotalBytes:       rt.up + rt.down,
			CumulativeUploadBytes: cumUp,
			CumulativeDownBytes:   cumDown,
			CumulativeTotalBytes:  cumUp + cumDown,
			LastActiveAt:          lastActive,
		})
	}
	status.Available = true
	status.Detail = fmt.Sprintf("%d 个账号 · %d 在线", len(out), onlineCntTotal)
	return out, status
}

func queryHysteriaAccounts(ctx context.Context, since time.Time, tracker *hysteriaStatsTracker) ([]ProxyAccountItem, ProxySourceStatus) {
	status := ProxySourceStatus{Source: "hysteria2", Label: "Hysteria2 (10.0.10.2)"}
	endpoints, _ := loadHysteriaStatsConfig()

	type hy2Agg struct {
		rangeUp   int64
		rangeDown int64
		cumUp     int64
		cumDown   int64
		maxOnline int
		lastTS    time.Time
	}
	aggMap := make(map[hy2UserKey]*hy2Agg)
	ensure := func(k hy2UserKey) *hy2Agg {
		if a, ok := aggMap[k]; ok {
			return a
		}
		a := &hy2Agg{}
		aggMap[k] = a
		return a
	}

	if db != nil {
		rows, err := db.Query(ctx, `
			SELECT instance, account,
			       COALESCE(SUM(CASE WHEN bucket_ts >= $1 THEN upload_bytes ELSE 0 END), 0) AS range_up,
			       COALESCE(SUM(CASE WHEN bucket_ts >= $1 THEN download_bytes ELSE 0 END), 0) AS range_down,
			       COALESCE(SUM(upload_bytes), 0) AS cum_up,
			       COALESCE(SUM(download_bytes), 0) AS cum_down,
			       MAX(bucket_ts) AS last_ts
			FROM proxy_account_minute_stats
			WHERE source = 'hysteria2'
			GROUP BY instance, account
		`, since)
		if err == nil {
			for rows.Next() {
				var (
					inst, acc               string
					rUp, rDown, cUp, cDown  int64
					lastTS                  time.Time
				)
				if err := rows.Scan(&inst, &acc, &rUp, &rDown, &cUp, &cDown, &lastTS); err == nil {
					a := ensure(hy2UserKey{Instance: inst, Account: acc})
					a.rangeUp = rUp
					a.rangeDown = rDown
					a.cumUp = cUp
					a.cumDown = cDown
					a.lastTS = lastTS
				}
			}
			rows.Close()
		}
	}

	var onlineMap map[hy2UserKey]int
	var lastSeenMap map[hy2UserKey]time.Time
	var states map[string]hy2SourceState
	if tracker != nil {
		onlineMap, lastSeenMap, states = tracker.snapshotOnlineAndStates()
	}
	for k, cnt := range onlineMap {
		if cnt > 0 {
			a := ensure(k)
			a.maxOnline = cnt
		}
	}
	for k, ts := range lastSeenMap {
		a := ensure(k)
		if ts.After(a.lastTS) {
			a.lastTS = ts
		}
	}

	out := make([]ProxyAccountItem, 0, len(aggMap))
	onlineAccounts := 0
	for k, a := range aggMap {
		isOnline := a.maxOnline > 0
		if isOnline {
			onlineAccounts++
		}
		lastStr := ""
		if !a.lastTS.IsZero() {
			lastStr = a.lastTS.UTC().Format(time.RFC3339)
		}
		out = append(out, ProxyAccountItem{
			Source:                "hysteria2",
			Instance:              k.Instance,
			Account:               k.Account,
			Enabled:               true,
			Online:                isOnline,
			OnlineCount:           a.maxOnline,
			RangeUploadBytes:      a.rangeUp,
			RangeDownloadBytes:    a.rangeDown,
			RangeTotalBytes:       a.rangeUp + a.rangeDown,
			CumulativeUploadBytes: a.cumUp,
			CumulativeDownBytes:   a.cumDown,
			CumulativeTotalBytes:  a.cumUp + a.cumDown,
			LastActiveAt:          lastStr,
		})
	}

	if len(endpoints) == 0 && len(out) == 0 {
		status.Detail = "HYSTERIA_STATS_ENDPOINTS 未配置"
		return out, status
	}

	healthyEps := 0
	var errNames []string
	for _, ep := range endpoints {
		st, ok := states[ep.Instance]
		if ok && st.LastError == "" && !st.LastPollAt.IsZero() {
			healthyEps++
		} else if ok && st.LastError != "" {
			errNames = append(errNames, ep.Instance)
		}
	}
	status.Available = healthyEps > 0 || len(out) > 0
	if len(errNames) > 0 {
		status.Detail = fmt.Sprintf("%d/%d 实例正常（异常: %s）", healthyEps, len(endpoints), strings.Join(errNames, ","))
	} else {
		status.Detail = fmt.Sprintf("%d 个实例 · %d 在线", len(endpoints), onlineAccounts)
	}
	return out, status
}

//encore:api auth method=GET path=/gateway/proxy-accounts
func ListProxyAccounts(ctx context.Context, p *ProxyAccountsParams) (*ProxyAccountsResponse, error) {
	if _, err := requireAuthUser(); err != nil {
		return nil, err
	}
	rng := "24h"
	source := "all"
	if p != nil {
		if strings.TrimSpace(p.Range) != "" {
			rng = strings.TrimSpace(p.Range)
		}
		if strings.TrimSpace(p.Source) != "" {
			source = strings.ToLower(strings.TrimSpace(p.Source))
		}
	}
	since, _ := resolveRange(rng)

	var tracker *hysteriaStatsTracker
	svcMu.RLock()
	if runtime != nil {
		tracker = runtime.hy2Tracker
	}
	svcMu.RUnlock()

	accounts := make([]ProxyAccountItem, 0)
	statuses := make([]ProxySourceStatus, 0, 2)

	suiList, suiStatus := querySUIAccountsFromPath(ctx, suiDBPath(), since, time.Now().UTC())
	statuses = append(statuses, suiStatus)
	if source == "all" || source == "s-ui" {
		accounts = append(accounts, suiList...)
	}

	hy2List, hy2Status := queryHysteriaAccounts(ctx, since, tracker)
	statuses = append(statuses, hy2Status)
	if source == "all" || source == "hysteria2" {
		accounts = append(accounts, hy2List...)
	}

	sort.Slice(accounts, func(i, j int) bool {
		if accounts[i].RangeTotalBytes != accounts[j].RangeTotalBytes {
			return accounts[i].RangeTotalBytes > accounts[j].RangeTotalBytes
		}
		if accounts[i].Online != accounts[j].Online {
			return accounts[i].Online
		}
		if accounts[i].CumulativeTotalBytes != accounts[j].CumulativeTotalBytes {
			return accounts[i].CumulativeTotalBytes > accounts[j].CumulativeTotalBytes
		}
		return accounts[i].Account < accounts[j].Account
	})

	return &ProxyAccountsResponse{
		Range:         rng,
		Source:        source,
		SourcesStatus: statuses,
		Accounts:      accounts,
	}, nil
}
