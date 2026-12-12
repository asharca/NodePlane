// services/checker/mihomo.go
package checker

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/metacubex/mihomo/adapter"
	"github.com/metacubex/mihomo/constant"

	"subs-check-re/services/checker/internal/aliveprobe"
)

const (
	proxyTimeout           = 10 * time.Second
	defaultAliveTestURL    = aliveprobe.DefaultTestURL
	cloudflareAliveTestURL = aliveprobe.CloudflareTestURL
	googleAliveTestURL     = aliveprobe.GoogleTestURL
	ipLookupURL            = "http://ip-api.com/json/?fields=status,query,countryCode,isp,hosting,proxy"
	ipLookupFallbackURL    = "https://ipwho.is/"
	ipLookupTraceURL       = "https://www.cloudflare.com/cdn-cgi/trace"
)

// Test seams: production points at the real network probes; tests override
// these to drive retry logic without real I/O.
var probeLatencyFn = probeLatency

// newProxyClientFn is a seam so phase-emission tests can stub proxy creation
// (avoiding a real mihomo dial).
var newProxyClientFn = newProxyClient

const aliveProbeAttempts = 3

// aliveProbeBackoff is the pause between failed alive probes; var so tests shrink it.
var aliveProbeBackoff = 300 * time.Millisecond

// stabilityExtraSamples is the number of additional lightweight HEAD probes sent
// over the warmed keep-alive connection to measure steady-state RTT, jitter, and loss.
var stabilityExtraSamples = 2

// stabilitySampleGap is the brief pause between consecutive stability samples.
var stabilitySampleGap = 50 * time.Millisecond
func aliveProbeTargets(configured string) []string {
	return aliveprobe.Targets(configured)
}

// probeLatencyWithRetry tries up to aliveProbeAttempts independent HTTPS
// targets, returning on the first success. This covers both transient failures
// and deterministic blocking of one connectivity-check host. Context
// cancellation aborts immediately.
func probeLatencyWithRetry(ctx context.Context, client *http.Client, testURL string) (bool, int) {
	targets := aliveProbeTargets(testURL)
	for attempt := 1; attempt <= aliveProbeAttempts; attempt++ {
		target := targets[(attempt-1)%len(targets)]
		if alive, ms := probeLatencyFn(ctx, client, target); alive {
			return true, ms
		}
		if attempt == aliveProbeAttempts || ctx.Err() != nil {
			break
		}
		select {
		case <-ctx.Done():
			return false, 0
		case <-time.After(aliveProbeBackoff):
		}
	}
	return false, 0
}

// probeStabilityWithRetry finds a reachable probe target (up to aliveProbeAttempts),
// then sends stabilityExtraSamples lightweight HEAD requests to the same target
// over the warmed keep-alive connection to measure steady-state median RTT,
// jitter, and packet loss at near-zero bandwidth cost.
func probeStabilityWithRetry(ctx context.Context, client *http.Client, testURL string) aliveprobe.StabilityMetrics {
	targets := aliveProbeTargets(testURL)
	var (
		okSamples     []int
		totalAttempts int
		chosenTarget  string
	)
	for attempt := 1; attempt <= aliveProbeAttempts; attempt++ {
		target := targets[(attempt-1)%len(targets)]
		totalAttempts++
		if alive, ms := probeLatencyFn(ctx, client, target); alive {
			okSamples = append(okSamples, ms)
			chosenTarget = target
			break
		}
		if attempt == aliveProbeAttempts || ctx.Err() != nil {
			break
		}
		select {
		case <-ctx.Done():
			return aliveprobe.StabilityMetrics{Alive: false, PacketLossPct: 100}
		case <-time.After(aliveProbeBackoff):
		}
	}
	if len(okSamples) == 0 {
		return aliveprobe.StabilityMetrics{Alive: false, PacketLossPct: 100}
	}

	for range stabilityExtraSamples {
		if ctx.Err() != nil {
			break
		}
		if stabilitySampleGap > 0 {
			select {
			case <-ctx.Done():
				return aliveprobe.ComputeStability(okSamples, totalAttempts, true)
			case <-time.After(stabilitySampleGap):
			}
		}
		totalAttempts++
		if alive, ms := probeLatencyFn(ctx, client, chosenTarget); alive {
			okSamples = append(okSamples, ms)
		}
	}
	return aliveprobe.ComputeStability(okSamples, totalAttempts, true)
}

var (
	measureSpeedFn  = measureSpeed
	measureUploadFn = measureUploadSpeed
	getProxyIPFn    = getProxyIPInfo

	// defaultSpeedTestTargets probes independent global CDNs (Cloudflare, Google,
	// GitHub/Fastly) capped at 512 KB per sample. The third target is only queried
	// when the first two fail or diverge sharply, minimizing proxy traffic.
	defaultSpeedTestTargets = []string{
		"https://speed.cloudflare.com/__down?bytes=524288",
		"https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb",
		"https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geoip.dat",
	}
)
const speedTestAttempts = 2

func speedTestTargets(configured string) []string {
	trimmed := strings.TrimSpace(configured)
	if trimmed == "" || trimmed == defaultSpeedTestURL {
		out := make([]string, len(defaultSpeedTestTargets))
		copy(out, defaultSpeedTestTargets)
		return out
	}
	if strings.Contains(trimmed, ",") {
		var out []string
		for _, part := range strings.Split(trimmed, ",") {
			if p := strings.TrimSpace(part); p != "" {
				out = append(out, p)
			}
		}
		if len(out) > 0 {
			return out
		}
		fb := make([]string, len(defaultSpeedTestTargets))
		copy(fb, defaultSpeedTestTargets)
		return fb
	}
	return []string{trimmed}
}

func aggregateSpeedSamples(samples []int) int {
	if len(samples) == 0 {
		return 0
	}
	okCount := 0
	maxVal := 0
	for _, s := range samples {
		if s > 0 {
			okCount++
			if s > maxVal {
				maxVal = s
			}
		}
	}
	if okCount == 0 {
		return 0
	}
	if len(samples) == 1 {
		return samples[0]
	}
	if len(samples) == 2 {
		return (samples[0] + samples[1]) / 2
	}
	// Penalize nodes that only reach 1 out of >=3 CDNs so broken/skewed routing
	// does not rank above balanced multi-CDN nodes.
	if okCount == 1 {
		return maxVal / len(samples)
	}
	sorted := make([]int, len(samples))
	copy(sorted, samples)
	sort.Ints(sorted)
	return sorted[len(sorted)/2]
}

// measureSpeedWithRetry measures download throughput with minimal traffic.
// For >=3 targets it probes the first two CDNs; if both succeed and agree within
// 4x, it stops early to save traffic. Otherwise it queries the remaining targets
// as tie-breakers and returns the median/penalized aggregate. For a single custom
// URL it retries once on a transient 0 result.
func measureSpeedWithRetry(ctx context.Context, transport http.RoundTripper, speedTestURL string) int {
	targets := speedTestTargets(speedTestURL)
	if len(targets) == 1 {
		var kbps int
		for attempt := 1; attempt <= speedTestAttempts; attempt++ {
			kbps = measureSpeedFn(ctx, transport, targets[0])
			if kbps > 0 || ctx.Err() != nil {
				break
			}
		}
		return kbps
	}
	samples := make([]int, 0, len(targets))
	for i, target := range targets {
		if ctx.Err() != nil {
			break
		}
		samples = append(samples, measureSpeedFn(ctx, transport, target))
		// Early stop after 2 healthy, consistent CDN samples to save ~33% traffic.
		if i == 1 && len(targets) >= 3 && samples[0] > 0 && samples[1] > 0 {
			lo, hi := samples[0], samples[1]
			if lo > hi {
				lo, hi = hi, lo
			}
			if hi <= lo*4 {
				break
			}
		}
	}
	return aggregateSpeedSamples(samples)
}

// measureUploadWithRetry mirrors measureSpeedWithRetry for the upload test.
func measureUploadWithRetry(ctx context.Context, transport http.RoundTripper, speedTestURL, uploadTestURL string) int {
	var kbps int
	for attempt := 1; attempt <= speedTestAttempts; attempt++ {
		kbps = measureUploadFn(ctx, transport, speedTestURL, uploadTestURL)
		if kbps > 0 || ctx.Err() != nil {
			break
		}
	}
	return kbps
}

// countingTransport wraps an http.RoundTripper and counts response body bytes read.
type countingTransport struct {
	base  http.RoundTripper
	bytes int64
}

func (t *countingTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	resp, err := t.base.RoundTrip(req)
	if err != nil || resp == nil {
		return resp, err
	}
	resp.Body = &countingReader{ReadCloser: resp.Body, n: &t.bytes}
	return resp, nil
}

type countingReader struct {
	io.ReadCloser
	n *int64
}

func (r *countingReader) Read(p []byte) (int, error) {
	n, err := r.ReadCloser.Read(p)
	atomic.AddInt64(r.n, int64(n))
	return n, err
}

// proxyClient wraps an HTTP client and its underlying mihomo proxy.
type proxyClient struct {
	*http.Client
	proxy   constant.Proxy
	counter *countingTransport
}

// close releases proxy resources.
func (pc *proxyClient) close() {
	if pc.Client != nil {
		pc.Client.CloseIdleConnections()
	}
	if pc.proxy != nil {
		pc.proxy.Close()
	}
}

// proxyTransport builds an http.Transport that dials through the given mihomo
// proxy. Returns the proxy so the caller can Close() it.
func proxyTransport(mapping map[string]any) (*http.Transport, constant.Proxy, error) {
	proxy, err := adapter.ParseProxy(mapping)
	if err != nil {
		return nil, nil, err
	}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, portStr, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			port, err := strconv.ParseUint(portStr, 10, 16)
			if err != nil {
				return nil, err
			}
			return proxy.DialContext(ctx, &constant.Metadata{
				Host:    host,
				DstPort: uint16(port),
			})
		},
		MaxIdleConns:        10,
		MaxIdleConnsPerHost: 4,
		IdleConnTimeout:     30 * time.Second,
	}
	return transport, proxy, nil
}

// newProxyClient creates an HTTP client that routes through the given proxy map.
// Returns nil if the proxy config is invalid.
func newProxyClient(mapping map[string]any) *proxyClient {
	transport, proxy, err := proxyTransport(mapping)
	if err != nil {
		return nil
	}
	ct := &countingTransport{base: transport}
	return &proxyClient{
		Client: &http.Client{
			Timeout:   proxyTimeout,
			Transport: ct,
		},
		proxy:   proxy,
		counter: ct,
	}
}

// proxyHTTPClient builds an http.Client that tunnels through the given proxy
// config, used to fetch a subscription URL the server can't reach directly. The
// returned closer releases the proxy. TLS verification is relaxed to match the
// direct-fetch client.
func proxyHTTPClient(mapping map[string]any, timeout time.Duration) (*http.Client, func(), error) {
	transport, proxy, err := proxyTransport(mapping)
	if err != nil {
		return nil, nil, err
	}
	transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: true}
	client := &http.Client{Timeout: timeout, Transport: transport}
	closer := func() {
		client.CloseIdleConnections()
		proxy.Close()
	}
	return client, closer, nil
}

// get performs a GET request using the given context, honoring cancellation.
func get(ctx context.Context, client *http.Client, url string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return nil, err
	}
	return client.Do(req)
}

// probeLatency performs one Mihomo-compatible URL test. Any completed HTTP
// response proves transport reachability; status validation belongs to content
// checks, not the alive gate. ms is 0 only when the request could not complete.
func probeLatency(ctx context.Context, client *http.Client, testURL string) (alive bool, ms int) {
	return aliveprobe.Probe(ctx, client, testURL)
}

// proxyIPInfo captures exit IP, geolocation, and IP purity flags.
// Known is true when at least exit IP/country was resolved; PurityKnown is true
// only when hosting/proxy classification was also obtained.
type proxyIPInfo struct {
	IP          string
	Country     string
	ISP         string
	Hosting     bool
	Proxy       bool
	Known       bool
	PurityKnown bool
}

// getProxyIPInfo retrieves external IP, country code, ISP, and hosting/proxy
// flags via the proxy, falling back across independent sources when rate-limited.
func getProxyIPInfo(ctx context.Context, client *http.Client) proxyIPInfo {
	if info := fetchIPAPI(ctx, client); info.Known {
		return info
	}
	if ctx.Err() != nil {
		return proxyIPInfo{}
	}
	if info := fetchIPWhois(ctx, client); info.Known {
		return info
	}
	if ctx.Err() != nil {
		return proxyIPInfo{}
	}
	return fetchCFTraceIP(ctx, client)
}

func fetchIPAPI(ctx context.Context, client *http.Client) proxyIPInfo {
	resp, err := get(ctx, client, ipLookupURL)
	if err != nil {
		return proxyIPInfo{}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return proxyIPInfo{}
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if err != nil {
		return proxyIPInfo{}
	}
	var result struct {
		Status      string `json:"status"`
		Query       string `json:"query"`
		CountryCode string `json:"countryCode"`
		ISP         string `json:"isp"`
		Hosting     bool   `json:"hosting"`
		Proxy       bool   `json:"proxy"`
	}
	if err := json.Unmarshal(body, &result); err != nil || strings.TrimSpace(result.Query) == "" {
		return proxyIPInfo{}
	}
	if result.Status != "" && !strings.EqualFold(result.Status, "success") {
		return proxyIPInfo{}
	}
	return proxyIPInfo{
		IP:          strings.TrimSpace(result.Query),
		Country:     strings.ToUpper(strings.TrimSpace(result.CountryCode)),
		ISP:         strings.TrimSpace(result.ISP),
		Hosting:     result.Hosting,
		Proxy:       result.Proxy,
		Known:       true,
		PurityKnown: true,
	}
}

func fetchIPWhois(ctx context.Context, client *http.Client) proxyIPInfo {
	resp, err := get(ctx, client, ipLookupFallbackURL)
	if err != nil {
		return proxyIPInfo{}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return proxyIPInfo{}
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 8192))
	if err != nil {
		return proxyIPInfo{}
	}
	var result struct {
		Success     bool   `json:"success"`
		IP          string `json:"ip"`
		CountryCode string `json:"country_code"`
		Connection  struct {
			ISP string `json:"isp"`
			Org string `json:"org"`
		} `json:"connection"`
	}
	if err := json.Unmarshal(body, &result); err != nil || !result.Success || strings.TrimSpace(result.IP) == "" {
		return proxyIPInfo{}
	}
	isp := strings.TrimSpace(result.Connection.ISP)
	if isp == "" {
		isp = strings.TrimSpace(result.Connection.Org)
	}
	return proxyIPInfo{
		IP:          strings.TrimSpace(result.IP),
		Country:     strings.ToUpper(strings.TrimSpace(result.CountryCode)),
		ISP:         isp,
		Known:       true,
		PurityKnown: false,
	}
}

func fetchCFTraceIP(ctx context.Context, client *http.Client) proxyIPInfo {
	resp, err := get(ctx, client, ipLookupTraceURL)
	if err != nil {
		return proxyIPInfo{}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return proxyIPInfo{}
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if err != nil {
		return proxyIPInfo{}
	}
	var ip, country string
	for _, line := range strings.Split(string(body), "\n") {
		if v, ok := strings.CutPrefix(line, "ip="); ok {
			ip = strings.TrimSpace(v)
		} else if v, ok := strings.CutPrefix(line, "loc="); ok {
			country = strings.ToUpper(strings.TrimSpace(v))
		}
	}
	if ip == "" {
		return proxyIPInfo{}
	}
	return proxyIPInfo{
		IP:          ip,
		Country:     country,
		Known:       true,
		PurityKnown: false,
	}
}
// getProxyInfo retrieves the external IP and country code via the proxy.
func getProxyInfo(ctx context.Context, client *http.Client) (ip, country string) {
	info := getProxyIPInfo(ctx, client)
	return info.IP, info.Country
}

const (
	speedTestTimeout        = 10 * time.Second
	multiSpeedTargetTimeout = 6 * time.Second
	speedTestWindow         = 2500 * time.Millisecond // cap active download time so slow nodes stop early
	speedTestMaxBytes       = 512 << 10               // 512 KB cap per CDN sample to minimize traffic
	speedTestWarmupBytes    = 128 << 10               // skip initial slow-start window when enough bytes arrive
	speedTestMinSteadyBytes = 64 << 10                // minimum post-warmup bytes to use steady-state rate
	speedTestMinBytes       = 256                     // reject empty/stub error payloads
)

// measureSpeed downloads up to 512 KB (or up to 2.5s) from speedTestURL and
// returns throughput in KB/s.
func measureSpeed(ctx context.Context, transport http.RoundTripper, speedTestURL string) int {
	return measureSpeedWithTimeout(ctx, transport, speedTestURL, multiSpeedTargetTimeout)
}

func measureSpeedWithTimeout(ctx context.Context, transport http.RoundTripper, speedTestURL string, timeout time.Duration) int {
	client := &http.Client{Timeout: timeout, Transport: transport}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, speedTestURL, nil)
	if err != nil {
		return 0
	}
	req.Header.Set("Range", "bytes=0-524287")
	req.Header.Set("User-Agent", defaultBrowserUA)

	resp, err := client.Do(req)
	if err != nil {
		return 0
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusPartialContent {
		return 0
	}

	// Bound active body download by speedTestWindow so slow nodes finish early
	// without wasting extra time or traffic.
	window := speedTestWindow
	if timeout > 0 && timeout < window {
		window = timeout
	}
	var windowExpired atomic.Bool
	timer := time.AfterFunc(window, func() {
		windowExpired.Store(true)
		resp.Body.Close()
	})
	defer timer.Stop()

	startDownload := time.Now()
	var (
		totalBytes  int64
		steadyStart time.Time
		steadyBytes int64
	)
	buf := make([]byte, 32*1024)
	for totalBytes < speedTestMaxBytes {
		toRead := len(buf)
		if rem := speedTestMaxBytes - totalBytes; rem < int64(toRead) {
			toRead = int(rem)
		}
		n, rerr := resp.Body.Read(buf[:toRead])
		if n > 0 {
			totalBytes += int64(n)
			if !steadyStart.IsZero() {
				steadyBytes += int64(n)
			} else if totalBytes >= speedTestWarmupBytes {
				steadyStart = time.Now()
			}
		}
		if rerr != nil {
			var netErr net.Error
			isTimeout := errors.Is(rerr, context.DeadlineExceeded) || (errors.As(rerr, &netErr) && netErr.Timeout())
			if errors.Is(rerr, io.EOF) || windowExpired.Load() || isTimeout {
				break
			}
			// Treat unexpected mid-stream network errors (e.g. connection reset)
			// as a failed measurement unless the parent context timed out cleanly.
			if ctx.Err() == nil {
				return 0
			}
			break
		}
	}
	if totalBytes < speedTestMinBytes {
		return 0
	}

	if !steadyStart.IsZero() && steadyBytes >= speedTestMinSteadyBytes {
		if steadyElapsed := time.Since(steadyStart).Seconds(); steadyElapsed > 0 {
			return int(float64(steadyBytes) / 1024 / steadyElapsed)
		}
	}
	elapsed := time.Since(startDownload).Seconds()
	if elapsed <= 0 {
		return 0
	}
	return int(float64(totalBytes) / 1024 / elapsed)
}

const (
	uploadTestSize    = 256 * 1024 // 256 KB to minimize traffic
	uploadTestTimeout = 10 * time.Second
)

// uploadURLFrom derives an upload endpoint from the configured speed-test URL.
// Only Cloudflare /__down URLs map to their /__up sibling on the same host;
// all other URLs fall back to the Cloudflare default upload endpoint.
func uploadURLFrom(speedTestURL string) string {
	u, err := url.Parse(strings.TrimSpace(speedTestURL))
	if err == nil && u.Host != "" && strings.Contains(u.Path, "/__down") {
		u.RawQuery = ""
		u.Path = "/__up"
		return u.String()
	}
	return "https://speed.cloudflare.com/__up"
}

// measureUploadSpeed sends a fixed-size payload through the proxy and returns
// throughput in KB/s. It measures only the body-send window to avoid counting
// TCP/TLS setup time. uploadTestURL overrides the derived URL when non-empty.
func measureUploadSpeed(ctx context.Context, transport http.RoundTripper, speedTestURL, uploadTestURL string) int {
	uploadURL := strings.TrimSpace(uploadTestURL)
	if uploadURL == "" {
		uploadURL = uploadURLFrom(speedTestURL)
	}
	payload := make([]byte, uploadTestSize)

	type writeStats struct {
		start time.Time
		sent  int64
	}
	pr, pw := io.Pipe()
	statsCh := make(chan writeStats, 1)

	go func() {
		start := time.Now()
		n, _ := io.Copy(pw, bytes.NewReader(payload))
		pw.Close()
		statsCh <- writeStats{start: start, sent: n}
	}()

	client := &http.Client{Timeout: uploadTestTimeout, Transport: transport}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, uploadURL, pr)
	if err != nil {
		pr.CloseWithError(err)
		<-statsCh
		return 0
	}
	req.ContentLength = int64(len(payload))
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("User-Agent", defaultBrowserUA)

	resp, err := client.Do(req)
	pr.Close()
	ws := <-statsCh
	elapsed := time.Since(ws.start).Seconds()
	if err != nil || ws.start.IsZero() || elapsed <= 0 || ws.sent == 0 {
		return 0
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return 0
	}

	return int(float64(ws.sent) / 1024 / elapsed)
}

// nodeCheckResult holds the outcome of checking a single node.
type nodeCheckResult struct {
	NodeID          string
	NodeName        string
	Alive           bool
	LatencyMs       int
	JitterMs        int
	PacketLossPct   int
	SpeedKbps       int
	UploadSpeedKbps int
	SpeedTested     bool
	UploadTested    bool
	IP              string
	Country         string
	IPHosting       *bool
	IPProxy         *bool
	IPISP           string
	Platforms       map[string]PlatformOutcome
	TrafficBytes    int64
	Debug           *NodeDebug
}

const (
	phaseLatency   = "latency"
	phaseSpeed     = "speed"
	phaseUpload    = "upload"
	phaseRegion    = "region"
	phaseStreaming = "streaming"
)

type preProbedStabilityKey struct{}

type preProbedStability struct {
	LatencyMs     int
	JitterMs      int
	PacketLossPct int
}

// withPreProbedLatency attaches an idle latency measurement obtained during a
// latency-only pre-probe phase so checkNode does not re-measure latency under
// concurrent speed-test load.
func withPreProbedLatency(ctx context.Context, latencyMs int) context.Context {
	return withPreProbedStability(ctx, preProbedStability{LatencyMs: latencyMs})
}

func withPreProbedStability(ctx context.Context, st preProbedStability) context.Context {
	return context.WithValue(ctx, preProbedStabilityKey{}, st)
}

func preProbedStabilityFromContext(ctx context.Context) (preProbedStability, bool) {
	v, ok := ctx.Value(preProbedStabilityKey{}).(preProbedStability)
	return v, ok && v.LatencyMs > 0
}

func preProbedLatencyFromContext(ctx context.Context) (int, bool) {
	st, ok := preProbedStabilityFromContext(ctx)
	return st.LatencyMs, ok
}
// probeNodeLatency opens the proxy, runs only the connectivity/stability probe,
// and closes the proxy. Used in Phase 1 before any bandwidth-heavy speed tests
// begin so shared-transit subscriptions report true idle latency and jitter.
func probeNodeLatency(ctx context.Context, mapping map[string]any, latencyTestURL string) (alive bool, latencyMs, jitterMs, packetLossPct int, trafficBytes int64) {
	pc := newProxyClientFn(mapping)
	if pc == nil {
		return false, 0, 0, 100, 0
	}
	defer pc.close()

	st := probeStabilityWithRetry(ctx, pc.Client, latencyTestURL)
	if pc.counter != nil {
		trafficBytes = atomic.LoadInt64(&pc.counter.bytes)
	}
	return st.Alive, st.LatencyMs, st.JitterMs, st.PacketLossPct, trafficBytes
}
// checkNode runs all checks for a single proxy mapping and returns the result.
// Every enabled rule is evaluated and its outcome stored in result.Platforms,
// keyed by rule key.
func checkNode(ctx context.Context, nodeID string, mapping map[string]any, speedTestURL, uploadTestURL, latencyTestURL string, opts CheckOptions, rules []*PlatformRule, emit phaseEmitter) nodeCheckResult {
	name, _ := mapping["name"].(string)
	result := nodeCheckResult{NodeID: nodeID, NodeName: name}

	if opts.Debug {
		result.Debug = &NodeDebug{NodeID: nodeID, NodeName: name}
	}

	pc := newProxyClientFn(mapping)
	if pc == nil {
		if opts.Debug && result.Debug != nil {
			result.Debug.Traces = append(result.Debug.Traces, DebugTrace{
				Platform: "connectivity",
				Result:   false,
				Steps:    []DebugStep{{Type: "error", Description: "failed to create proxy client", Details: toRawMessage(map[string]any{"error": "invalid proxy config"})}},
			})
		}
		return result
	}
	defer pc.close()

	emit(phaseLatency)
	var st aliveprobe.StabilityMetrics
	if pre, ok := preProbedStabilityFromContext(ctx); ok {
		st = aliveprobe.StabilityMetrics{
			Alive:         true,
			LatencyMs:     pre.LatencyMs,
			JitterMs:      pre.JitterMs,
			PacketLossPct: pre.PacketLossPct,
		}
	} else {
		st = probeStabilityWithRetry(ctx, pc.Client, latencyTestURL)
	}
	if !st.Alive {
		result.PacketLossPct = st.PacketLossPct
		if opts.Debug && result.Debug != nil {
			result.Debug.Traces = append(result.Debug.Traces, DebugTrace{
				Platform: "connectivity",
				Result:   false,
				Steps:    []DebugStep{{Type: "variable", Description: "alive = false", Details: toRawMessage(map[string]any{"name": "alive", "value": false})}},
			})
		}
		return result
	}
	result.Alive = true
	result.LatencyMs = st.LatencyMs
	result.JitterMs = st.JitterMs
	result.PacketLossPct = st.PacketLossPct
	if opts.Debug && result.Debug != nil {
		result.Debug.Traces = append(result.Debug.Traces, DebugTrace{
			Platform: "connectivity",
			Result:   true,
			Steps: []DebugStep{
				{Type: "variable", Description: "alive = true", Details: toRawMessage(map[string]any{"name": "alive", "value": true})},
				{Type: "variable", Description: "latency_ms", Details: toRawMessage(map[string]any{"name": "latency_ms", "value": result.LatencyMs})},
				{Type: "variable", Description: "jitter_ms", Details: toRawMessage(map[string]any{"name": "jitter_ms", "value": result.JitterMs})},
				{Type: "variable", Description: "packet_loss_pct", Details: toRawMessage(map[string]any{"name": "packet_loss_pct", "value": result.PacketLossPct})},
			},
		})
	}
	if opts.SpeedTest {
		emit(phaseSpeed)
		result.SpeedTested = true
		result.SpeedKbps = measureSpeedWithRetry(ctx, pc.Client.Transport, speedTestURL)
	}
	if opts.UploadSpeedTest {
		emit(phaseUpload)
		result.UploadTested = true
		result.UploadSpeedKbps = measureUploadWithRetry(ctx, pc.Client.Transport, speedTestURL, uploadTestURL)
	}

	// Always resolve exit IP, geolocation, and purity for alive nodes regardless
	// of whether streaming/AI rules are selected.
	jar, _ := cookiejar.New(nil)
	mediaClient := &http.Client{
		Transport: pc.Transport,
		Timeout:   8 * time.Second,
		Jar:       jar,
	}
	emit(phaseRegion)
	info := getProxyIPFn(ctx, mediaClient)
	result.IP, result.Country = info.IP, info.Country
	if info.Known {
		result.IPISP = info.ISP
		if info.PurityKnown {
			h := info.Hosting
			p := info.Proxy
			result.IPHosting = &h
			result.IPProxy = &p
		}
	}

	if len(opts.MediaApps) > 0 {
		var ruleRecorders map[string]*DebugRecorder
		if opts.Debug {
			ruleRecorders = make(map[string]*DebugRecorder)
		}
		emit(phaseStreaming)
		outcomes := runUserRulesWithDebug(ctx, mediaClient, rules, ruleRecorders)
		result.Platforms = make(map[string]PlatformOutcome, len(outcomes))
		for k, v := range outcomes {
			if opts.Debug && result.Debug != nil {
				if rd, ok := ruleRecorders[k]; ok {
					result.Debug.Traces = append(result.Debug.Traces, DebugTrace{Platform: k, Result: v.Unlocked, Steps: rd.Steps})
				}
			}
			result.Platforms[k] = v
		}
	}

	if pc.counter != nil {
		result.TrafficBytes = atomic.LoadInt64(&pc.counter.bytes)
	}

	return result
}
