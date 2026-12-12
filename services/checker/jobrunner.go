// services/checker/jobrunner.go
package checker

import (
	"context"
	"encoding/json"
	"fmt"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"encore.dev/rlog"

	settingssvc "subs-check-re/services/settings"
)

const (
	checkConcurrency      = 20
	speedCheckConcurrency = 4
	nodeTimeout           = 90 * time.Second
	preProbeTimeout       = 45 * time.Second
	defaultSpeedTestURL   = "https://speed.cloudflare.com/__down?bytes=204800"
	jobTimeout            = 4 * time.Hour
)

// phaseEmitter reports the per-node check phase about to start (latency, speed,
// upload, region, streaming). It feeds the live "what is this node doing now"
// feed; emissions are best-effort and never block the worker.
type phaseEmitter func(phase string)

// checkFunc is the per-node check seam; production wires checkNode (mihomo),
// tests inject fakes so the runner is testable without real proxies.
type checkFunc func(ctx context.Context, nodeID string, mapping map[string]any, speedTestURL, uploadTestURL, latencyTestURL string, opts CheckOptions, rules []*PlatformRule, emit phaseEmitter) nodeCheckResult

// preProbeFunc probes a node's idle connectivity, steady-state latency, jitter,
// and packet loss before speed tests run.
type preProbeFunc func(ctx context.Context, mapping map[string]any, latencyTestURL string) (alive bool, latencyMs, jitterMs, packetLossPct int, trafficBytes int64)
// jobRunner executes one check job end to end: load config, fetch the
// subscription (with retry), replace nodes transactionally, fan out node
// checks, persist results, and drive the job state machine
// (running → completed | failed).
type jobRunner struct {
	store    *jobStore
	fetcher  SubscriptionFetcher
	bus      JobBus
	check    checkFunc
	preProbe preProbeFunc
}

// runJob keeps the original entry-point signature used by the trigger
// endpoints. It binds the package-level seams at call time so tests that swap
// defaultFetcher / defaultJobBus keep working.
func runJob(parentCtx context.Context, jobID, subscriptionID, userID string) {
	r := &jobRunner{
		store:    defaultJobStore,
		fetcher:  defaultFetcher,
		bus:      defaultJobBus,
		check:    checkNode,
		preProbe: probeNodeLatency,
	}
	r.run(parentCtx, jobID, subscriptionID, userID)
}

func (r *jobRunner) run(parentCtx context.Context, jobID, subscriptionID, userID string) {
	ctx, cancel := context.WithTimeout(parentCtx, jobTimeout)
	defer cancel()
	r.bus.StoreCancel(jobID, cancel)
	defer r.bus.RemoveCancel(jobID)

	// State transitions use context.Background(): they must land even when the
	// job context is canceled (that's exactly when we record 'failed').
	fail := func(reason string, err error) {
		rlog.Error("check job failed", "job_id", jobID, "subscription_id", subscriptionID, "reason", reason, "err", err)
		if ferr := r.store.markFailed(context.Background(), jobID); ferr != nil {
			rlog.Error("failed to mark job failed", "job_id", jobID, "err", ferr)
		}
		r.bus.Close(jobID)
	}

	if err := r.store.markRunning(context.Background(), jobID); err != nil {
		fail("mark running", err)
		return
	}

	cfg, err := r.store.loadConfig(context.Background(), jobID)
	if err != nil {
		fail("load config", err)
		return
	}

	existing, err := r.store.loadNodes(context.Background(), subscriptionID)
	if err != nil {
		fail("load nodes", err)
		return
	}

	// An explicit node selection scopes the run to those nodes and never
	// re-fetches; only a whole-subscription run with no nodes yet bootstraps.
	partial := len(cfg.NodeIDs) > 0 && !cfg.ManualNodes
	if partial {
		existing = filterNodesByIDs(existing, cfg.NodeIDs)
	}

	var proxies []map[string]any
	var nodeIDs []string
	if !partial && len(existing) == 0 && cfg.SubURL != "" {
		proxies, err = fetchWithRetry(ctx, r.fetcher, cfg.SubURL)
		if err != nil {
			fail("fetch subscription", err)
			return
		}
		nodeIDs, err = r.store.replaceNodes(context.Background(), subscriptionID, proxies)
		if err != nil {
			fail("replace nodes", err)
			return
		}
	} else {
		if len(existing) == 0 && cfg.ManualNodes {
			fail("load nodes", fmt.Errorf("node group %s has no nodes", subscriptionID))
			return
		}
		proxies = make([]map[string]any, len(existing))
		nodeIDs = make([]string, len(existing))
		for i, n := range existing {
			proxies[i] = n.config
			nodeIDs[i] = n.id
		}
	}

	total := len(proxies)
	if err := r.store.setTotal(context.Background(), jobID, total); err != nil {
		rlog.Error("failed to persist job total", "job_id", jobID, "err", err)
	}

	// Best-effort lookups: a failure degrades to built-in rules / default URLs.
	userRules, err := loadUserRules(ctx, userID)
	if err != nil {
		rlog.Warn("failed to load user platform rules; using built-ins", "job_id", jobID, "err", err)
	}
	// Only evaluate rules the caller selected for this run; unselected
	// platforms inherit their last-known result at read time.
	userRules = filterRulesBySelection(userRules, cfg.Options.MediaApps)
	uploadTestURL := ""
	if userCfg, err := settingssvc.GetSpeedTestURLForUser(ctx, userID); err == nil {
		uploadTestURL = userCfg.UploadTestURL
	} else {
		rlog.Warn("failed to load user settings; deriving upload URL from speed test URL", "job_id", jobID, "err", err)
	}

	// Snapshot prior results once so each node's live event can inherit the
	// dimensions this run skips (matching GetResults). Best-effort: an empty
	// baseline just means live events show measured-only values.
	baseline, err := r.store.loadInheritanceBaseline(ctx, subscriptionID)
	if err != nil {
		rlog.Warn("failed to load inheritance baseline; live stream shows measured-only values", "job_id", jobID, "err", err)
		baseline = inheritanceBaseline{}
	}

	type task struct {
		nodeID             string
		proxy              map[string]any
		preProbedStability preProbedStability
	}

	var processedCount atomic.Int64
	var totalTrafficBytes atomic.Int64

	pendingTasks := make([]task, 0, len(proxies))
	if r.preProbe != nil && (cfg.Options.SpeedTest || cfg.Options.UploadSpeedTest) && len(proxies) > 1 {
		// Phase 1: measure true idle latency/jitter across all nodes before any
		// speed-test downloads start, preventing bufferbloat from inflating latency.
		type probeOut struct {
			alive         bool
			latencyMs     int
			jitterMs      int
			packetLossPct int
			trafficBytes  int64
		}
		probeResults := make([]probeOut, len(proxies))
		idxCh := make(chan int, checkConcurrency)
		var probeWG sync.WaitGroup
		for range checkConcurrency {
			probeWG.Add(1)
			go func() {
				defer probeWG.Done()
				for idx := range idxCh {
					name, _ := proxies[idx]["name"].(string)
					r.bus.Publish(jobID, progressUpdate{NodeID: nodeIDs[idx], NodeName: name, Phase: phaseLatency})
					probeResults[idx] = func() (po probeOut) {
						defer func() {
							if rec := recover(); rec != nil {
								rlog.Error("node latency pre-probe panicked", "job_id", jobID, "node", name, "panic", rec)
								po = probeOut{packetLossPct: 100}
							}
						}()
						pCtx, pCancel := context.WithTimeout(ctx, preProbeTimeout)
						defer pCancel()
						po.alive, po.latencyMs, po.jitterMs, po.packetLossPct, po.trafficBytes = r.preProbe(pCtx, proxies[idx], cfg.LatencyTestURL)
						return po
					}()
				}
			}()
		}
		for i := range proxies {
			if ctx.Err() != nil {
				break
			}
			select {
			case <-ctx.Done():
			case idxCh <- i:
			}
		}
		close(idxCh)
		probeWG.Wait()

		if ctx.Err() != nil {
			fail("canceled or timed out", ctx.Err())
			return
		}

		for i, p := range proxies {
			pr := probeResults[i]
			if !pr.alive {
				name, _ := p["name"].(string)
				r.recordResult(jobID, nodeIDs[i], p, nodeCheckResult{
					NodeID:        nodeIDs[i],
					NodeName:      name,
					Alive:         false,
					PacketLossPct: pr.packetLossPct,
					TrafficBytes:  pr.trafficBytes,
				}, total, &processedCount, &totalTrafficBytes, cfg.Options, baseline)
				continue
			}
			totalTrafficBytes.Add(pr.trafficBytes)
			pendingTasks = append(pendingTasks, task{
				nodeID: nodeIDs[i],
				proxy:  p,
				preProbedStability: preProbedStability{
					LatencyMs:     pr.latencyMs,
					JitterMs:      pr.jitterMs,
					PacketLossPct: pr.packetLossPct,
				},
			})
		}
	} else {
		for i, p := range proxies {
			pendingTasks = append(pendingTasks, task{nodeID: nodeIDs[i], proxy: p})
		}
	}
	workerCount := checkConcurrency
	if (cfg.Options.SpeedTest || cfg.Options.UploadSpeedTest) && r.preProbe != nil {
		workerCount = speedCheckConcurrency
	}
	if len(pendingTasks) > 0 && len(pendingTasks) < workerCount {
		workerCount = len(pendingTasks)
	}

	taskCh := make(chan task, max(workerCount, 1))
	var wg sync.WaitGroup
	for range workerCount {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for t := range taskCh {
				runCtx := ctx
				if t.preProbedStability.LatencyMs > 0 {
					runCtx = withPreProbedStability(runCtx, t.preProbedStability)
				}
				res := r.checkOne(runCtx, jobID, t.nodeID, t.proxy, cfg, uploadTestURL, userRules)
				r.recordResult(jobID, t.nodeID, t.proxy, res, total, &processedCount, &totalTrafficBytes, cfg.Options, baseline)
			}
		}()
	}

	for _, t := range pendingTasks {
		if ctx.Err() != nil {
			break
		}
		select {
		case <-ctx.Done():
		case taskCh <- t:
		}
	}
	close(taskCh)
	wg.Wait()

	if ctx.Err() != nil {
		fail("canceled or timed out", ctx.Err())
		return
	}

	available, err := r.store.countAvailable(context.Background(), jobID)
	if err != nil {
		rlog.Error("failed to count available nodes", "job_id", jobID, "err", err)
	}
	if err := r.store.markCompleted(context.Background(), jobID, available, totalTrafficBytes.Load()); err != nil {
		rlog.Error("failed to mark job completed", "job_id", jobID, "err", err)
	}

	// Publish completion event — notify service fetches details on demand via GetJobDetailedSummary
	JobCompletedTopic.Publish(context.Background(), &JobCompletedEvent{
		JobID:          jobID,
		SubscriptionID: subscriptionID,
		UserID:         userID,
		Available:      available,
		Total:          total,
	})

	r.bus.Close(jobID)
}

// checkOne runs a single node check, converting panics from the proxy stack
// (mihomo) into a dead-node result instead of silently killing the worker and
// losing the node's result row.
func (r *jobRunner) checkOne(ctx context.Context, jobID, nodeID string, proxy map[string]any, cfg *jobConfig, uploadTestURL string, rules []*PlatformRule) (res nodeCheckResult) {
	defer func() {
		if rec := recover(); rec != nil {
			name, _ := proxy["name"].(string)
			rlog.Error("node check panicked", "job_id", jobID, "node", name, "panic", rec, "stack", string(debug.Stack()))
			res = nodeCheckResult{NodeID: nodeID, NodeName: name}
		}
	}()
	nodeCtx, cancel := context.WithTimeout(ctx, nodeTimeout)
	defer cancel()
	name, _ := proxy["name"].(string)
	emit := func(phase string) {
		r.bus.Publish(jobID, progressUpdate{NodeID: nodeID, NodeName: name, Phase: phase})
	}
	return r.check(nodeCtx, nodeID, proxy, cfg.SpeedTestURL, uploadTestURL, cfg.LatencyTestURL, cfg.Options, rules, emit)
}

// recordResult persists one node's outcome and emits progress. Persistence
// failures are logged, not fatal: one lost row should not abort the job.
func (r *jobRunner) recordResult(jobID, nodeID string, proxy map[string]any, res nodeCheckResult, total int, processed, traffic *atomic.Int64, opts CheckOptions, baseline inheritanceBaseline) {
	if err := r.store.insertResult(context.Background(), jobID, nodeID, proxy, res); err != nil {
		rlog.Error("failed to persist node result", "job_id", jobID, "node", res.NodeName, "err", err)
	}
	traffic.Add(res.TrafficBytes)
	n := processed.Add(1)
	if err := r.store.setProgress(context.Background(), jobID, int(n)); err != nil {
		rlog.Error("failed to persist progress", "job_id", jobID, "err", err)
	}
	r.bus.Publish(jobID, buildProgressUpdate(int(n), total, nodeID, proxy, res, opts, baseline))
}

// buildProgressUpdate assembles one SSE event as a full, inheritance-applied
// NodeResult: measured dimensions win; unmeasured speed/upload/country fall back
// to the node's baseline; platforms merge per key (a freshly tested platform
// overrides, an untested one keeps its prior value). This keeps the live stream
// identical to GetResults.
func buildProgressUpdate(progress, total int, nodeID string, proxy map[string]any, res nodeCheckResult, opts CheckOptions, baseline inheritanceBaseline) progressUpdate {
	base := baseline[nodeKeyForProxy(proxy)]

	speed := res.SpeedKbps
	if !res.SpeedTested && speed == 0 {
		speed = base.speedKbps
	}
	upload := res.UploadSpeedKbps
	if !res.UploadTested && upload == 0 {
		upload = base.uploadSpeedKbps
	}
	country := res.Country
	if country == "" {
		country = base.country
	}

	nodeType, _ := proxy["type"].(string)
	server, _ := proxy["server"].(string)
	configJSON, _ := json.Marshal(proxy)

	pu := progressUpdate{
		Progress:        progress,
		Total:           total,
		NodeID:          nodeID,
		NodeName:        res.NodeName,
		NodeType:        nodeType,
		Enabled:         true,
		Alive:           res.Alive,
		LatencyMs:       res.LatencyMs,
		JitterMs:        res.JitterMs,
		PacketLossPct:   res.PacketLossPct,
		SpeedKbps:       speed,
		UploadSpeedKbps: upload,
		Country:         country,
		IP:              res.IP,
		Server:          server,
		Port:            proxyPort(proxy),
		Config:          string(configJSON),
		Platforms:       mergePlatforms(base.platforms, res.Platforms),
		TrafficBytes:    res.TrafficBytes,
	}
	if opts.Debug && res.Debug != nil {
		pu.Debug = res.Debug
	}
	return pu
}

// filterNodesByIDs returns only the nodes whose id is in ids, preserving the
// input order. An empty ids slice means "all nodes" and returns the input as-is.
func filterNodesByIDs(nodes []storedNode, ids []string) []storedNode {
	if len(ids) == 0 {
		return nodes
	}
	want := make(map[string]bool, len(ids))
	for _, id := range ids {
		want[id] = true
	}
	out := make([]storedNode, 0, len(ids))
	for _, n := range nodes {
		if want[n.id] {
			out = append(out, n)
		}
	}
	return out
}

// nodeKeyForProxy mirrors nodeIdentityKey (SQL): a node's stable identity is
// server:port plus protocol-level discriminators (uuid/password, sni/servername,
// ws/grpc path, ws host) so relayed nodes sharing an ingress server:port do not
// collide, while simple nodes remain keyed by server:port across renames.
func nodeKeyForProxy(proxy map[string]any) string {
	server, _ := proxy["server"].(string)
	if server == "" {
		name, _ := proxy["name"].(string)
		return name
	}
	port := ""
	if _, ok := proxy["port"]; ok {
		port = strconv.Itoa(proxyPort(proxy))
	}
	base := server + ":" + port

	auth := firstNonEmptyString(proxy, "uuid", "password")
	sni := firstNonEmptyString(proxy, "sni", "servername")
	path := nestedString(proxy, "ws-opts", "path")
	if path == "" {
		path = nestedString(proxy, "grpc-opts", "grpc-service-name")
	}
	wsHost := nestedMapString(proxy, "ws-opts", "headers", "Host")

	var parts []string
	for _, v := range []string{auth, sni, path, wsHost} {
		if v != "" {
			parts = append(parts, v)
		}
	}
	if len(parts) == 0 {
		return base
	}
	return base + "|" + strings.Join(parts, "|")
}

func firstNonEmptyString(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if s, ok := m[k].(string); ok && s != "" {
			return s
		}
	}
	return ""
}

func nestedString(m map[string]any, k1, k2 string) string {
	sub, ok := m[k1].(map[string]any)
	if !ok {
		return ""
	}
	s, _ := sub[k2].(string)
	return s
}

func nestedMapString(m map[string]any, k1, k2, k3 string) string {
	sub, ok := m[k1].(map[string]any)
	if !ok {
		return ""
	}
	sub2, ok := sub[k2].(map[string]any)
	if !ok {
		return ""
	}
	s, _ := sub2[k3].(string)
	return s
}

// proxyPort extracts the port from a proxy map, tolerating the numeric types a
// JSON/YAML decode may yield.
func proxyPort(proxy map[string]any) int {
	switch v := proxy["port"].(type) {
	case int:
		return v
	case int64:
		return int(v)
	case float64:
		return int(v)
	case json.Number:
		n, _ := v.Int64()
		return int(n)
	case string:
		n, _ := strconv.Atoi(v)
		return n
	default:
		return 0
	}
}

// mergePlatforms overlays freshly measured platform outcomes onto the inherited
// baseline. Returns a new map; never mutates its inputs.
func mergePlatforms(base, fresh map[string]PlatformOutcome) map[string]PlatformOutcome {
	merged := make(map[string]PlatformOutcome, len(base)+len(fresh))
	for k, v := range base {
		merged[k] = v
	}
	for k, v := range fresh {
		merged[k] = v
	}
	return merged
}
