package checker

import (
	"context"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"
)

func TestProbeLatencyWithRetry_RecoversAfterTransientFailures(t *testing.T) {
	rp, rb := probeLatencyFn, aliveProbeBackoff
	defer func() { probeLatencyFn, aliveProbeBackoff = rp, rb }()
	aliveProbeBackoff = time.Millisecond

	calls := 0
	results := []bool{false, false, true}
	var urls []string
	probeLatencyFn = func(_ context.Context, _ *http.Client, url string) (bool, int) {
		urls = append(urls, url)
		i := calls
		calls++
		return results[i], 42
	}

	alive, ms := probeLatencyWithRetry(context.Background(), nil, "")
	if !alive {
		t.Fatal("expected alive after retries")
	}
	if ms != 42 {
		t.Errorf("want ms 42, got %d", ms)
	}
	if calls != 3 {
		t.Errorf("want 3 attempts, got %d", calls)
	}
	wantURLs := []string{defaultAliveTestURL, cloudflareAliveTestURL, googleAliveTestURL}
	if !reflect.DeepEqual(urls, wantURLs) {
		t.Errorf("probe targets = %v, want %v", urls, wantURLs)
	}
}

func TestAliveProbeTargets_ConfiguredURLFirstWithHTTPSFallbacks(t *testing.T) {
	got := aliveProbeTargets("https://custom.example/health")
	want := []string{"https://custom.example/health", defaultAliveTestURL, cloudflareAliveTestURL}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("targets = %v, want %v", got, want)
	}
}

func TestProbeLatencyWithRetry_SuccessFirstTryNoRetry(t *testing.T) {
	rp := probeLatencyFn
	defer func() { probeLatencyFn = rp }()
	calls := 0
	probeLatencyFn = func(context.Context, *http.Client, string) (bool, int) {
		calls++
		return true, 10
	}
	alive, _ := probeLatencyWithRetry(context.Background(), nil, "")
	if !alive || calls != 1 {
		t.Errorf("want alive in 1 call, got alive=%v calls=%d", alive, calls)
	}
}

func TestProbeLatencyWithRetry_AllFailMarksDead(t *testing.T) {
	rp, rb := probeLatencyFn, aliveProbeBackoff
	defer func() { probeLatencyFn, aliveProbeBackoff = rp, rb }()
	aliveProbeBackoff = time.Millisecond
	calls := 0
	probeLatencyFn = func(context.Context, *http.Client, string) (bool, int) {
		calls++
		return false, 0
	}
	alive, _ := probeLatencyWithRetry(context.Background(), nil, "")
	if alive {
		t.Error("want dead")
	}
	if calls != aliveProbeAttempts {
		t.Errorf("want %d attempts, got %d", aliveProbeAttempts, calls)
	}
}

func TestProbeLatencyWithRetry_CanceledContextStopsEarly(t *testing.T) {
	rp := probeLatencyFn
	defer func() { probeLatencyFn = rp }()
	calls := 0
	probeLatencyFn = func(context.Context, *http.Client, string) (bool, int) {
		calls++
		return false, 0
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	alive, _ := probeLatencyWithRetry(ctx, nil, "")
	if alive {
		t.Error("want dead on canceled ctx")
	}
	if calls > 1 {
		t.Errorf("canceled ctx must not retry; got %d calls", calls)
	}
}

func TestMeasureSpeedWithRetry_RetriesOnZero(t *testing.T) {
	rs := measureSpeedFn
	defer func() { measureSpeedFn = rs }()
	calls := 0
	vals := []int{0, 1500}
	measureSpeedFn = func(context.Context, http.RoundTripper, string) int {
		i := calls
		calls++
		return vals[i]
	}
	got := measureSpeedWithRetry(context.Background(), nil, "https://custom.example/speed.bin")
	if got != 1500 || calls != 2 {
		t.Errorf("want 1500 in 2 calls, got %d in %d", got, calls)
	}
}

func TestMeasureSpeedWithRetry_NonZeroFirstNoRetry(t *testing.T) {
	rs := measureSpeedFn
	defer func() { measureSpeedFn = rs }()
	calls := 0
	measureSpeedFn = func(context.Context, http.RoundTripper, string) int {
		calls++
		return 900
	}
	got := measureSpeedWithRetry(context.Background(), nil, "https://custom.example/speed.bin")
	if got != 900 || calls != 1 {
		t.Errorf("want 900 in 1 call, got %d in %d", got, calls)
	}
}

func TestMeasureSpeedWithRetry_AllZeroCapped(t *testing.T) {
	rs := measureSpeedFn
	defer func() { measureSpeedFn = rs }()
	calls := 0
	measureSpeedFn = func(context.Context, http.RoundTripper, string) int {
		calls++
		return 0
	}
	got := measureSpeedWithRetry(context.Background(), nil, "https://custom.example/speed.bin")
	if got != 0 || calls != speedTestAttempts {
		t.Errorf("want 0 in %d calls, got %d in %d", speedTestAttempts, got, calls)
	}
}

func TestMeasureSpeedWithRetry_DefaultUsesLowTrafficMultiCDN(t *testing.T) {
	rs := measureSpeedFn
	defer func() { measureSpeedFn = rs }()

	cases := []struct {
		name      string
		url       string
		samples   []int
		want      int
		wantCalls int
	}{
		{name: "consistent first two CDNs stop early to save traffic", url: "", samples: []int{600, 800, 15000}, want: 700, wantCalls: 2},
		{name: "divergent first two CDNs trigger 3rd CDN tie-breaker", url: "", samples: []int{200, 15000, 800}, want: 800, wantCalls: 3},
		{name: "legacy default tolerates 1 zero and uses 3rd CDN", url: defaultSpeedTestURL, samples: []int{0, 6000, 15000}, want: 6000, wantCalls: 3},
		{name: "only one CDN reachable penalized", url: "", samples: []int{0, 0, 15000}, want: 5000, wantCalls: 3},
		{name: "all failed", url: "", samples: []int{0, 0, 0}, want: 0, wantCalls: 3},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var gotURLs []string
			idx := 0
			measureSpeedFn = func(_ context.Context, _ http.RoundTripper, target string) int {
				gotURLs = append(gotURLs, target)
				v := tc.samples[idx]
				idx++
				return v
			}
			got := measureSpeedWithRetry(context.Background(), nil, tc.url)
			if got != tc.want {
				t.Fatalf("got %d, want %d", got, tc.want)
			}
			if len(gotURLs) != tc.wantCalls {
				t.Fatalf("calls = %d (%v), want %d", len(gotURLs), gotURLs, tc.wantCalls)
			}
			if !reflect.DeepEqual(gotURLs, defaultSpeedTestTargets[:tc.wantCalls]) {
				t.Fatalf("targets = %v, want %v", gotURLs, defaultSpeedTestTargets[:tc.wantCalls])
			}
		})
	}
}

func TestMeasureSpeedWithRetry_CommaSeparatedTargets(t *testing.T) {
	rs := measureSpeedFn
	defer func() { measureSpeedFn = rs }()
	var gotURLs []string
	vals := []int{1200, 1800}
	measureSpeedFn = func(_ context.Context, _ http.RoundTripper, target string) int {
		v := vals[len(gotURLs)]
		gotURLs = append(gotURLs, target)
		return v
	}
	got := measureSpeedWithRetry(context.Background(), nil, " https://a.example/1 , https://b.example/2 ")
	if got != 1500 {
		t.Fatalf("want 1500, got %d", got)
	}
	wantURLs := []string{"https://a.example/1", "https://b.example/2"}
	if !reflect.DeepEqual(gotURLs, wantURLs) {
		t.Fatalf("targets = %v, want %v", gotURLs, wantURLs)
	}
}

func TestMeasureSpeedWithTimeout_RejectsErrorStatusAndTinyBody(t *testing.T) {
	errSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write(make([]byte, 4096))
	}))
	defer errSrv.Close()
	if got := measureSpeedWithTimeout(context.Background(), http.DefaultTransport, errSrv.URL, time.Second); got != 0 {
		t.Fatalf("expected 0 for HTTP 403, got %d", got)
	}

	tinySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("ok"))
	}))
	defer tinySrv.Close()
	if got := measureSpeedWithTimeout(context.Background(), http.DefaultTransport, tinySrv.URL, time.Second); got != 0 {
		t.Fatalf("expected 0 for tiny body, got %d", got)
	}
}

func TestUploadURLFromAndStatusValidation(t *testing.T) {
	if got := uploadURLFrom("https://speed.cloudflare.com/__down?bytes=524288"); got != "https://speed.cloudflare.com/__up" {
		t.Fatalf("cloudflare down URL: got %q", got)
	}
	if got := uploadURLFrom("https://custom.example/file.bin"); got != "https://speed.cloudflare.com/__up" {
		t.Fatalf("non-cloudflare URL must fall back to cloudflare default, got %q", got)
	}

	badSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusMethodNotAllowed)
	}))
	defer badSrv.Close()
	if got := measureUploadSpeed(context.Background(), http.DefaultTransport, "", badSrv.URL); got != 0 {
		t.Fatalf("non-2xx upload response must return 0, got %d", got)
	}
}

func TestCheckNode_AliveNodeResolvesIPWithoutMediaApps(t *testing.T) {
	rp, rg, gap := probeLatencyFn, getProxyIPFn, stabilitySampleGap
	defer func() { probeLatencyFn, getProxyIPFn, stabilitySampleGap = rp, rg, gap }()
	stabilitySampleGap = 0
	probeLatencyFn = func(context.Context, *http.Client, string) (bool, int) { return true, 20 }
	ipCalled := false
	getProxyIPFn = func(context.Context, *http.Client) proxyIPInfo {
		ipCalled = true
		return proxyIPInfo{IP: "8.8.8.8", Country: "US", ISP: "ISP", Known: true, PurityKnown: true}
	}
	mapping := map[string]any{
		"name": "t", "type": "ss", "server": "127.0.0.1", "port": 1,
		"cipher": "aes-128-gcm", "password": "x",
	}
	res := checkNode(context.Background(), "n1", mapping, "", "", "", CheckOptions{SpeedTest: false, MediaApps: []string{}}, nil, func(string) {})
	if !res.Alive || !ipCalled || res.IP != "8.8.8.8" || res.Country != "US" || res.IPHosting == nil {
		t.Fatalf("alive node without MediaApps must still resolve IP/purity, got ipCalled=%v res=%+v", ipCalled, res)
	}
}
func TestMeasureUploadWithRetry_RetriesOnZero(t *testing.T) {
	ru := measureUploadFn
	defer func() { measureUploadFn = ru }()
	calls := 0
	vals := []int{0, 800}
	measureUploadFn = func(context.Context, http.RoundTripper, string, string) int {
		i := calls
		calls++
		return vals[i]
	}
	got := measureUploadWithRetry(context.Background(), nil, "", "")
	if got != 800 || calls != 2 {
		t.Errorf("want 800 in 2 calls, got %d in %d", got, calls)
	}
}

func TestCheckNode_AliveNodeRunsAllSelectedTests(t *testing.T) {
	rp, rs, ru, rg, rr := probeLatencyFn, measureSpeedFn, measureUploadFn, getProxyIPFn, runRuleFn
	defer func() {
		probeLatencyFn, measureSpeedFn, measureUploadFn, getProxyIPFn, runRuleFn = rp, rs, ru, rg, rr
	}()
	probeLatencyFn = func(context.Context, *http.Client, string) (bool, int) { return true, 25 }
	measureSpeedFn = func(context.Context, http.RoundTripper, string) int { return 1200 }
	measureUploadFn = func(context.Context, http.RoundTripper, string, string) int { return 600 }
	getProxyIPFn = func(context.Context, *http.Client) proxyIPInfo {
		return proxyIPInfo{IP: "1.2.3.4", Country: "US", Known: true}
	}
	runRuleFn = func(context.Context, *http.Client, *PlatformRule, *DebugRecorder) (PlatformOutcome, error) {
		return PlatformOutcome{Unlocked: true, Status: "Yes"}, nil
	}

	mapping := map[string]any{
		"name": "t", "type": "ss", "server": "127.0.0.1", "port": 1,
		"cipher": "aes-128-gcm", "password": "x",
	}
	opts := CheckOptions{SpeedTest: true, UploadSpeedTest: true, MediaApps: []string{"netflix", "disney"}}
	rules := []*PlatformRule{{Key: "netflix", Enabled: true}, {Key: "disney", Enabled: true}}

	res := checkNode(context.Background(), "node-1", mapping, "", "", "", opts, rules, func(string) {})

	if !res.Alive {
		t.Fatal("alive node must be marked alive")
	}
	if res.SpeedKbps != 1200 {
		t.Errorf("want speed 1200, got %d", res.SpeedKbps)
	}
	if res.UploadSpeedKbps != 600 {
		t.Errorf("want upload 600, got %d", res.UploadSpeedKbps)
	}
	if len(res.Platforms) != 2 || !res.Platforms["netflix"].Unlocked || !res.Platforms["disney"].Unlocked {
		t.Errorf("alive node must have every selected platform tested, got %+v", res.Platforms)
	}
}

func TestCheckNode_DeadNodeSkipsSubTests(t *testing.T) {
	rp, rs, rr, rb := probeLatencyFn, measureSpeedFn, runRuleFn, aliveProbeBackoff
	defer func() { probeLatencyFn, measureSpeedFn, runRuleFn, aliveProbeBackoff = rp, rs, rr, rb }()
	aliveProbeBackoff = time.Millisecond
	probeLatencyFn = func(context.Context, *http.Client, string) (bool, int) { return false, 0 }
	speedCalls := 0
	measureSpeedFn = func(context.Context, http.RoundTripper, string) int { speedCalls++; return 0 }
	ruleCalls := 0
	runRuleFn = func(context.Context, *http.Client, *PlatformRule, *DebugRecorder) (PlatformOutcome, error) {
		ruleCalls++
		return PlatformOutcome{}, nil
	}

	mapping := map[string]any{
		"name": "t", "type": "ss", "server": "127.0.0.1", "port": 1,
		"cipher": "aes-128-gcm", "password": "x",
	}
	opts := CheckOptions{SpeedTest: true, MediaApps: []string{"netflix"}}
	rules := []*PlatformRule{{Key: "netflix", Enabled: true}}

	res := checkNode(context.Background(), "node-1", mapping, "", "", "", opts, rules, func(string) {})
	if res.Alive {
		t.Fatal("want dead")
	}
	if speedCalls != 0 || ruleCalls != 0 {
		t.Errorf("dead node must skip sub-tests; speedCalls=%d ruleCalls=%d", speedCalls, ruleCalls)
	}
}
