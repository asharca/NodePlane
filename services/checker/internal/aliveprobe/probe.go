// Package aliveprobe implements the HTTP reachability and stability check used
// by the node checker. It verifies that a proxy completes an HTTP exchange with
// a valid 2xx response (rejecting gateway errors, auth failures, and captive
// redirects) and measures steady-state latency, jitter, and packet loss.
package aliveprobe

import (
	"context"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/metacubex/mihomo/constant"
)

const (
	DefaultTestURL    = constant.DefaultTestURL
	CloudflareTestURL = "https://cp.cloudflare.com/generate_204"
	GoogleTestURL     = "https://www.google.com/generate_204"
	URLTestTimeout    = 10 * time.Second
)

const targetCount = 3

// Targets returns the ordered endpoints used across the three bounded probe
// attempts. A user-configured endpoint remains first; independent HTTPS
// endpoints fill the remaining attempts so one blocked probe host does not
// make a working proxy look dead.
func Targets(configured string) []string {
	candidates := make([]string, 0, targetCount+1)
	if configured = strings.TrimSpace(configured); configured != "" {
		candidates = append(candidates, configured)
	}
	candidates = append(candidates, DefaultTestURL, CloudflareTestURL, GoogleTestURL)

	targets := make([]string, 0, targetCount)
	seen := make(map[string]struct{}, len(candidates))
	for _, candidate := range candidates {
		if _, ok := seen[candidate]; ok {
			continue
		}
		seen[candidate] = struct{}{}
		targets = append(targets, candidate)
		if len(targets) == targetCount {
			break
		}
	}
	return targets
}

// Probe sends one HEAD request without following redirects. Only a 2xx HTTP
// response proves real end-to-end reachability; 3xx captive/hijack redirects,
// 4xx auth/block responses, 5xx gateway errors, and transport errors count as
// probe failures.
func Probe(ctx context.Context, client *http.Client, testURL string) (alive bool, latencyMs int) {
	if client == nil {
		return false, 0
	}
	if strings.TrimSpace(testURL) == "" {
		testURL = DefaultTestURL
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, testURL, nil)
	if err != nil {
		return false, 0
	}

	probeClient := *client
	// Bound each probe attempt so a stalled proxy does not consume the whole
	// retry budget, while honoring any shorter deadline on ctx.
	probeClient.Timeout = URLTestTimeout
	probeClient.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}

	start := time.Now()
	resp, err := probeClient.Do(req)
	if err != nil {
		return false, 0
	}
	defer resp.Body.Close()

	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return false, 0
	}

	latencyMs = int(time.Since(start).Milliseconds())
	if latencyMs < 1 {
		latencyMs = 1
	}
	return true, latencyMs
}

// StabilityMetrics summarizes steady-state latency, jitter, and packet loss
// computed from a sequence of probe attempts.
type StabilityMetrics struct {
	Alive         bool
	LatencyMs     int
	JitterMs      int
	PacketLossPct int
}

// ComputeStability computes median latency, RFC-3550-style mean absolute
// difference jitter, and packet loss percentage from probe samples.
// warmupSucceeded indicates whether the first sample in okSamples was a cold
// connection warmup; when additional warm samples exist, the cold sample is
// excluded from steady-state latency/jitter so protocols with extra handshake
// RTTs are not penalized.
func ComputeStability(okSamples []int, totalAttempts int, warmupFirst bool) StabilityMetrics {
	if len(okSamples) == 0 || totalAttempts <= 0 {
		return StabilityMetrics{Alive: false, PacketLossPct: 100}
	}
	failed := totalAttempts - len(okSamples)
	if failed < 0 {
		failed = 0
	}
	lossPct := (failed*100 + totalAttempts/2) / totalAttempts

	steady := okSamples
	if warmupFirst && len(okSamples) >= 2 {
		steady = okSamples[1:]
	}

	sorted := make([]int, len(steady))
	copy(sorted, steady)
	sort.Ints(sorted)
	median := sorted[len(sorted)/2]

	jitter := 0
	if len(steady) >= 2 {
		diffSum := 0
		for i := 1; i < len(steady); i++ {
			d := steady[i] - steady[i-1]
			if d < 0 {
				d = -d
			}
			diffSum += d
		}
		jitter = diffSum / (len(steady) - 1)
	}

	return StabilityMetrics{
		Alive:         true,
		LatencyMs:     median,
		JitterMs:      jitter,
		PacketLossPct: lossPct,
	}
}
