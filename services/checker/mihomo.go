// services/checker/mihomo.go
package checker

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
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
	ipLookupURL            = "http://ip-api.com/json/?fields=query,countryCode"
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

var (
	measureSpeedFn  = measureSpeed
	measureUploadFn = measureUploadSpeed
	getProxyInfoFn  = getProxyInfo

	// defaultSpeedTestTargets probes three independent global CDNs (Cloudflare,
	// Google, GitHub/Fastly) so single-CDN throttling does not skew node speed.
	defaultSpeedTestTargets = []string{
		"https://speed.cloudflare.com/__down?bytes=2097152",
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

// measureSpeedWithRetry measures download throughput across multi-CDN targets
// (taking the median/penalized aggregate) or retries once when a single custom
// URL returns 0 due to a transient failure.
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
	for _, target := range targets {
		if ctx.Err() != nil {
			break
		}
		samples = append(samples, measureSpeedFn(ctx, transport, target))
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
		DisableKeepAlives: true,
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

// getProxyInfo retrieves the external IP and country code via the proxy.
func getProxyInfo(ctx context.Context, client *http.Client) (ip, country string) {
	resp, err := get(ctx, client, ipLookupURL)
	if err != nil {
		return "", ""
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 1024))
	if err != nil {
		return "", ""
	}

	var result struct {
		Query       string `json:"query"`
		CountryCode string `json:"countryCode"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return "", ""
	}
	return result.Query, result.CountryCode
}

const (
	speedTestTimeout        = 30 * time.Second
	multiSpeedTargetTimeout = 10 * time.Second
	speedTestMaxBytes       = 2 << 20 // 2 MB cap per CDN sample
	speedTestMinBytes       = 256     // reject empty/stub error payloads while preserving partial timeout reads
)

// measureSpeed downloads up to 2 MB from speedTestURL and returns throughput in KB/s.
func measureSpeed(ctx context.Context, transport http.RoundTripper, speedTestURL string) int {
	return measureSpeedWithTimeout(ctx, transport, speedTestURL, multiSpeedTargetTimeout)
}

func measureSpeedWithTimeout(ctx context.Context, transport http.RoundTripper, speedTestURL string, timeout time.Duration) int {
	client := &http.Client{Timeout: timeout, Transport: transport}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, speedTestURL, nil)
	if err != nil {
		return 0
	}
	req.Header.Set("Range", "bytes=0-2097151")
	req.Header.Set("User-Agent", "Mozilla/5.0")

	resp, err := client.Do(req)
	if err != nil {
		return 0
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusPartialContent {
		return 0
	}
	startDownload := time.Now()
	n, _ := io.Copy(io.Discard, io.LimitReader(resp.Body, speedTestMaxBytes))
	if n < speedTestMinBytes {
		return 0
	}
	elapsed := time.Since(startDownload).Seconds()
	if elapsed == 0 {
		return 0
	}
	return int(float64(n) / 1024 / elapsed)
}

const uploadTestSize = 1 * 1024 * 1024 // 1 MB

// uploadURLFrom derives an upload endpoint from the configured speed-test URL.
// For Cloudflare /__down URLs it returns the /__up sibling on the same host.
// For anything else it falls back to the Cloudflare default.
func uploadURLFrom(speedTestURL string) string {
	u, err := url.Parse(speedTestURL)
	if err == nil && u.Host != "" {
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
	uploadURL := uploadTestURL
	if uploadURL == "" {
		uploadURL = uploadURLFrom(speedTestURL)
	}
	payload := make([]byte, uploadTestSize)

	// pr/pw pipe lets us start the timer exactly when body bytes start flowing,
	// not when the TCP connection is being established.
	pr, pw := io.Pipe()
	var start time.Time
	var sent int64

	go func() {
		start = time.Now()
		n, _ := io.Copy(pw, bytes.NewReader(payload))
		sent = n
		pw.Close()
	}()

	client := &http.Client{Timeout: speedTestTimeout, Transport: transport}
	req, err := http.NewRequestWithContext(ctx, "POST", uploadURL, pr)
	if err != nil {
		pr.CloseWithError(err)
		return 0
	}
	req.ContentLength = int64(len(payload))
	req.Header.Set("Content-Type", "application/octet-stream")

	resp, err := client.Do(req)
	elapsed := time.Since(start).Seconds()
	if err != nil || elapsed == 0 || sent == 0 {
		return 0
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, resp.Body)

	return int(float64(sent) / 1024 / elapsed)
}

// nodeCheckResult holds the outcome of checking a single node.
type nodeCheckResult struct {
	NodeID          string
	NodeName        string
	Alive           bool
	LatencyMs       int
	SpeedKbps       int
	UploadSpeedKbps int
	IP              string
	Country         string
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
	alive, latency := probeLatencyWithRetry(ctx, pc.Client, latencyTestURL)
	if !alive {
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
	result.LatencyMs = latency
	if opts.Debug && result.Debug != nil {
		result.Debug.Traces = append(result.Debug.Traces, DebugTrace{
			Platform: "connectivity",
			Result:   true,
			Steps: []DebugStep{
				{Type: "variable", Description: "alive = true", Details: toRawMessage(map[string]any{"name": "alive", "value": true})},
				{Type: "variable", Description: "latency_ms", Details: toRawMessage(map[string]any{"name": "latency_ms", "value": result.LatencyMs})},
			},
		})
	}
	if opts.SpeedTest {
		emit(phaseSpeed)
		result.SpeedKbps = measureSpeedWithRetry(ctx, pc.Client.Transport, speedTestURL)
	}
	if opts.UploadSpeedTest {
		emit(phaseUpload)
		result.UploadSpeedKbps = measureUploadWithRetry(ctx, pc.Client.Transport, speedTestURL, uploadTestURL)
	}

	if len(opts.MediaApps) > 0 {
		jar, _ := cookiejar.New(nil)
		mediaClient := &http.Client{
			Transport: pc.Transport,
			Timeout:   8 * time.Second,
			Jar:       jar,
		}
		emit(phaseRegion)
		result.IP, result.Country = getProxyInfoFn(ctx, mediaClient)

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
