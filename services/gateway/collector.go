package gateway

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"encore.dev/rlog"
	"github.com/coder/websocket"
)

type connCounters struct {
	upload   int64
	download int64
}

type bucketKey struct {
	bucketTS  time.Time
	sourceIP  string
	host      string
	outbound  string
	ruleGroup string
	process   string
}

type trafficBucket struct {
	key           bucketKey
	uploadBytes   int64
	downloadBytes int64
	connHits      int
}

type collectorSnapshot struct {
	Connected     bool
	LastError     string
	LastSampleAt  time.Time
	UpSpeedBps    int64
	DownSpeedBps  int64
	UploadTotal   int64
	DownloadTotal int64
	ActiveConns   int
}

// trafficTracker mirrors MetaCubeXD collector's incremental delta tracker:
// first observation of a connection establishes a baseline without double-counting,
// and Mihomo core restarts (cumulative total decrease) reset baselines cleanly.
type trafficTracker struct {
	mu                sync.Mutex
	lastData          map[string]connCounters
	buffer            map[bucketKey]*trafficBucket
	lastUploadTotal   int64
	lastDownloadTotal int64
	lastSampleAt      time.Time
	snapshot          collectorSnapshot
}

func newTrafficTracker() *trafficTracker {
	return &trafficTracker{
		lastData: make(map[string]connCounters),
		buffer:   make(map[bucketKey]*trafficBucket),
	}
}

func (t *trafficTracker) setConnectionState(connected bool, lastErr string) {
	t.mu.Lock()
	t.snapshot.Connected = connected
	if lastErr != "" || connected {
		t.snapshot.LastError = lastErr
	}
	t.mu.Unlock()
}

func (t *trafficTracker) getSnapshot() collectorSnapshot {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.snapshot
}

func (t *trafficTracker) processMessage(now time.Time, msg MihomoConnectionsResponse) {
	t.mu.Lock()
	defer t.mu.Unlock()

	var upBps, downBps int64
	if !t.lastSampleAt.IsZero() && now.After(t.lastSampleAt) &&
		msg.UploadTotal >= t.lastUploadTotal && msg.DownloadTotal >= t.lastDownloadTotal {
		dt := now.Sub(t.lastSampleAt).Seconds()
		if dt > 0.05 {
			upBps = int64(float64(msg.UploadTotal-t.lastUploadTotal) / dt)
			downBps = int64(float64(msg.DownloadTotal-t.lastDownloadTotal) / dt)
		}
	}

	if msg.UploadTotal < t.lastUploadTotal || msg.DownloadTotal < t.lastDownloadTotal {
		t.lastData = make(map[string]connCounters)
	}
	t.lastUploadTotal = msg.UploadTotal
	t.lastDownloadTotal = msg.DownloadTotal
	t.lastSampleAt = now

	t.snapshot.Connected = true
	t.snapshot.LastError = ""
	t.snapshot.LastSampleAt = now
	t.snapshot.UpSpeedBps = upBps
	t.snapshot.DownSpeedBps = downBps
	t.snapshot.UploadTotal = msg.UploadTotal
	t.snapshot.DownloadTotal = msg.DownloadTotal
	t.snapshot.ActiveConns = len(msg.Connections)

	if len(msg.Connections) == 0 {
		t.lastData = make(map[string]connCounters)
		return
	}

	minuteBucket := now.UTC().Truncate(time.Minute)
	seen := make(map[string]struct{}, len(msg.Connections))

	for _, conn := range msg.Connections {
		seen[conn.ID] = struct{}{}
		prev, existed := t.lastData[conn.ID]
		t.lastData[conn.ID] = connCounters{upload: conn.Upload, download: conn.Download}
		if !existed {
			continue
		}

		upDelta := max(0, conn.Upload-prev.upload)
		downDelta := max(0, conn.Download-prev.download)
		if upDelta == 0 && downDelta == 0 {
			continue
		}

		sourceIP := strings.TrimSpace(conn.Metadata.SourceIP)
		if sourceIP == "" {
			sourceIP = "Inner"
		}
		host := strings.TrimSpace(conn.Metadata.Host)
		if host == "" {
			host = strings.TrimSpace(conn.Metadata.DestinationIP)
		}
		process := strings.TrimSpace(conn.Metadata.Process)
		if process == "" {
			process = "Unknown"
		}
		outbound := "DIRECT"
		ruleGroup := "DIRECT"
		if len(conn.Chains) > 0 {
			outbound = conn.Chains[0]
			ruleGroup = conn.Chains[len(conn.Chains)-1]
		}

		k := bucketKey{
			bucketTS:  minuteBucket,
			sourceIP:  sourceIP,
			host:      host,
			outbound:  outbound,
			ruleGroup: ruleGroup,
			process:   process,
		}
		if b, ok := t.buffer[k]; ok {
			b.uploadBytes += upDelta
			b.downloadBytes += downDelta
			b.connHits++
		} else {
			t.buffer[k] = &trafficBucket{
				key:           k,
				uploadBytes:   upDelta,
				downloadBytes: downDelta,
				connHits:      1,
			}
		}
	}

	for id := range t.lastData {
		if _, ok := seen[id]; !ok {
			delete(t.lastData, id)
		}
	}
}

func (t *trafficTracker) drainBuckets() []trafficBucket {
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.buffer) == 0 {
		return nil
	}
	out := make([]trafficBucket, 0, len(t.buffer))
	for _, b := range t.buffer {
		out = append(out, *b)
	}
	t.buffer = make(map[bucketKey]*trafficBucket)
	return out
}

func flushTrafficBuckets(ctx context.Context, buckets []trafficBucket) error {
	if len(buckets) == 0 {
		return nil
	}
	tx, err := db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	for _, b := range buckets {
		if _, err := tx.Exec(ctx, `
			INSERT INTO traffic_minute_stats (
				bucket_ts, source_ip, host, outbound, rule_group, process,
				upload_bytes, download_bytes, conn_hits
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
			ON CONFLICT (bucket_ts, source_ip, host, outbound, rule_group, process) DO UPDATE SET
				upload_bytes   = traffic_minute_stats.upload_bytes + EXCLUDED.upload_bytes,
				download_bytes = traffic_minute_stats.download_bytes + EXCLUDED.download_bytes,
				conn_hits      = traffic_minute_stats.conn_hits + EXCLUDED.conn_hits
		`, b.key.bucketTS, b.key.sourceIP, b.key.host, b.key.outbound, b.key.ruleGroup, b.key.process,
			b.uploadBytes, b.downloadBytes, b.connHits); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func purgeExpiredTraffic(ctx context.Context, retentionDays int) error {
	if retentionDays <= 0 {
		return nil
	}
	_, err := db.Exec(ctx, `
		DELETE FROM traffic_minute_stats
		WHERE bucket_ts < NOW() - make_interval(days => $1)
	`, retentionDays)
	return err
}

func toMihomoConnectionsWSURL(baseURL string) (string, error) {
	u, err := url.Parse(strings.TrimRight(strings.TrimSpace(baseURL), "/"))
	if err != nil {
		return "", err
	}
	switch u.Scheme {
	case "http":
		u.Scheme = "ws"
	case "https":
		u.Scheme = "wss"
	case "ws", "wss":
	default:
		u.Scheme = "ws"
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/connections"
	return u.String(), nil
}

func (s *collectorRuntime) runCollector(ctx context.Context) {
	flushTicker := time.NewTicker(15 * time.Second)
	cleanupTicker := time.NewTicker(1 * time.Hour)
	defer flushTicker.Stop()
	defer cleanupTicker.Stop()

	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-flushTicker.C:
				buckets := s.tracker.drainBuckets()
				if err := flushTrafficBuckets(ctx, buckets); err != nil {
					rlog.Warn("failed to flush traffic buckets", "err", err)
				}
			case <-cleanupTicker.C:
				_, _, days := loadActiveCollectorTarget(ctx)
				if err := purgeExpiredTraffic(ctx, days); err != nil {
					rlog.Warn("failed to purge expired traffic", "err", err)
				}
			}
		}
	}()

	backoff := time.Second
	for {
		if ctx.Err() != nil {
			return
		}
		apiURL, secret, _ := loadActiveCollectorTarget(ctx)
		wsURL, err := toMihomoConnectionsWSURL(apiURL)
		if err != nil || apiURL == "" {
			s.tracker.setConnectionState(false, "invalid mihomo_api_url")
			select {
			case <-ctx.Done():
				return
			case <-s.configNotify:
			case <-time.After(15 * time.Second):
			}
			continue
		}

		dialCtx, dialCancel := context.WithCancel(ctx)
		go func() {
			select {
			case <-dialCtx.Done():
			case <-s.configNotify:
				dialCancel()
			}
		}()

		err = s.streamOnce(dialCtx, wsURL, secret)
		dialCancel()
		if ctx.Err() != nil {
			// Best-effort final flush on shutdown.
			_ = flushTrafficBuckets(context.Background(), s.tracker.drainBuckets())
			return
		}
		if err != nil {
			s.tracker.setConnectionState(false, err.Error())
		}
		select {
		case <-ctx.Done():
			return
		case <-s.configNotify:
			backoff = time.Second
		case <-time.After(backoff):
			backoff = min(backoff*2, 30*time.Second)
		}
	}
}

func (s *collectorRuntime) streamOnce(ctx context.Context, wsURL, secret string) error {
	opts := &websocket.DialOptions{
		HTTPClient: &http.Client{Timeout: 10 * time.Second},
	}
	if secret != "" {
		opts.HTTPHeader = http.Header{"Authorization": []string{"Bearer " + secret}}
	}
	conn, _, err := websocket.Dial(ctx, wsURL, opts)
	if err != nil {
		return err
	}
	defer conn.Close(websocket.StatusNormalClosure, "")
	conn.SetReadLimit(16 << 20)
	s.tracker.setConnectionState(true, "")

	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return err
		}
		var payload MihomoConnectionsResponse
		if err := json.Unmarshal(data, &payload); err != nil {
			continue
		}
		s.tracker.processMessage(time.Now(), payload)
	}
}
