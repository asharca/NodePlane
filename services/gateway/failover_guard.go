package gateway

import (
	"context"
	"slices"
	"strings"
	"sync"
	"time"

	"encore.dev/rlog"
)

const (
	defaultStickyGoogleGroup = "Google-AI-固定"
	defaultStickyAIGroup     = "AI-故转"
	stickyFailThreshold      = 3                // consecutive dead ticks (~45s at 15s interval) before failing over
	stickyDegradeThreshold   = 3                // consecutive degraded ticks (~45s) before migrating
	stickyDegradeMinDelayMs  = 1000             // current node must exceed 1s latency to consider quality migration
	stickyDegradeMinGainMs   = 350              // candidate must be at least 350ms faster
	stickyDegradeMinRatio    = 1.5              // current delay must be >= 1.5x candidate delay
	stickyDelayTieBandMs     = 150              // within 150ms, keep provider's speed-ordered priority
	stickySwitchCooldown     = 10 * time.Minute // prevent IP drift after a quality migration
)

var defaultStickyWatchGroups = []string{defaultStickyGoogleGroup}

// stickyPinGuard keeps watched Mihomo Selector groups pinned to a single exit IP
// without latency-based flapping. It compares all alive candidates (including
// 住宅IP and Pool-AI nodes) by real-time latency and speed order, and ONLY
// switches when:
//  1. the pinned node disappeared from the group, or
//  2. the pinned node failed continuously for stickyFailThreshold ticks, or
//  3. the pinned node is severely degraded (high latency vs a much faster alive
//     candidate) for stickyDegradeThreshold consecutive ticks outside cooldown.
type stickyPinGuard struct {
	mu                  sync.Mutex
	consecutiveFails    map[string]int
	consecutiveDegrades map[string]int
	lastCheckedNode     map[string]string
	lastQualitySwitchAt map[string]time.Time
	nowFn               func() time.Time
}

func newStickyPinGuard() *stickyPinGuard {
	return &stickyPinGuard{
		consecutiveFails:    make(map[string]int),
		consecutiveDegrades: make(map[string]int),
		lastCheckedNode:     make(map[string]string),
		lastQualitySwitchAt: make(map[string]time.Time),
		nowFn:               time.Now,
	}
}
func mergeProxiesAndProviders(proxies map[string]MihomoProxy, providers map[string]MihomoProvider) map[string]MihomoProxy {
	merged := make(map[string]MihomoProxy, len(proxies)+32)
	for k, v := range proxies {
		merged[k] = v
	}
	for _, prov := range providers {
		for _, p := range prov.Proxies {
			name := strings.TrimSpace(p.Name)
			if name == "" {
				continue
			}
			if _, exists := merged[name]; !exists {
				merged[name] = p
			}
		}
	}
	return merged
}

// isProxyTargetAlive checks whether a concrete proxy or nested group target is
// currently alive by walking through nested group selections.
func isProxyTargetAlive(allProxies map[string]MihomoProxy, name string) bool {
	cur := strings.TrimSpace(name)
	if cur == "" {
		return false
	}
	visited := map[string]struct{}{}
	for range 8 {
		p, ok := allProxies[cur]
		if !ok {
			return false
		}
		if !p.Alive {
			return false
		}
		if len(p.All) == 0 {
			return true
		}
		next := strings.TrimSpace(p.Now)
		if next == "" {
			return p.Alive
		}
		if _, exists := allProxies[next]; !exists {
			// Synthetic targets like Smart's "Smart - Select" rely on parent group's Alive flag.
			return p.Alive
		}
		if _, seen := visited[next]; seen {
			return p.Alive
		}
		visited[next] = struct{}{}
		cur = next
	}
	return false
}

func isDisallowedStickyFallback(name string) bool {
	switch strings.ToUpper(strings.TrimSpace(name)) {
	case "", "REJECT", "REJECT-DROP", "DIRECT", "COMPATIBLE", "拒绝", "直连":
		return true
	default:
		return false
	}
}

// resolveTargetDelayMs walks nested groups (e.g. 住宅IP -> 🏠静态住宅ip) to obtain
// the effective real-time delay in ms of a candidate. Returns 0 when unknown.
func resolveTargetDelayMs(allProxies map[string]MihomoProxy, name string) int {
	cur := strings.TrimSpace(name)
	if cur == "" {
		return 0
	}
	visited := map[string]struct{}{}
	fallbackDelay := 0
	for range 8 {
		p, ok := allProxies[cur]
		if !ok {
			return fallbackDelay
		}
		if d := effectiveHistoryDelay(p.History); d > 0 {
			fallbackDelay = d
		}
		if len(p.All) == 0 {
			if d := effectiveHistoryDelay(p.History); d > 0 {
				return d
			}
			return fallbackDelay
		}
		next := strings.TrimSpace(p.Now)
		if next == "" {
			return fallbackDelay
		}
		if _, exists := allProxies[next]; !exists {
			return fallbackDelay
		}
		if _, seen := visited[next]; seen {
			return fallbackDelay
		}
		visited[next] = struct{}{}
		cur = next
	}
	return fallbackDelay
}

// effectiveHistoryDelay returns the latest non-zero delay from recent history
// (averaging the last up to 3 non-zero samples for stability, while penalizing
// if the very latest sample timed out with 0).
func effectiveHistoryDelay(hist []MihomoDelayEntry) int {
	if len(hist) == 0 {
		return 0
	}
	start := max(0, len(hist)-3)
	recent := hist[start:]
	sum := 0
	count := 0
	for _, h := range recent {
		if h.Delay > 0 {
			sum += h.Delay
			count++
		}
	}
	if count == 0 {
		return 0
	}
	avg := sum / count
	// If the most recent probe timed out (0) while earlier ones succeeded, add a
	// mild penalty so unstable nodes lose close ties.
	if recent[len(recent)-1].Delay == 0 {
		avg += 500
	}
	return avg
}

// pickBestStickyCandidate chooses the highest-quality alive candidate from all
// (comparing 住宅IP and provider nodes on equal footing). Lower real-time
// latency wins; within stickyDelayTieBandMs (150ms), the earlier candidate in
// the list (faster download speed from NodePlane export) keeps priority.
func pickBestStickyCandidate(allProxies map[string]MihomoProxy, candidates []string, exclude string) (best string, bestDelay int) {
	bestDelay = 0
	for _, raw := range candidates {
		c := strings.TrimSpace(raw)
		if c == "" || c == exclude || isDisallowedStickyFallback(c) {
			continue
		}
		if !isProxyTargetAlive(allProxies, c) {
			continue
		}
		d := resolveTargetDelayMs(allProxies, c)
		if best == "" {
			best = c
			bestDelay = d
			continue
		}
		// Prefer candidates with a known latency over unknown (0).
		if bestDelay == 0 && d > 0 {
			best = c
			bestDelay = d
			continue
		}
		if d > 0 && bestDelay > 0 && d+stickyDelayTieBandMs < bestDelay {
			best = c
			bestDelay = d
		}
	}
	return best, bestDelay
}

func isSeverelyDegraded(curDelay, bestDelay int) bool {
	if bestDelay <= 0 {
		return false
	}
	if curDelay <= 0 {
		return false
	}
	if curDelay < stickyDegradeMinDelayMs {
		return false
	}
	if curDelay-bestDelay < stickyDegradeMinGainMs {
		return false
	}
	return float64(curDelay) >= float64(bestDelay)*stickyDegradeMinRatio
}

func (g *stickyPinGuard) reconcile(
	ctx context.Context,
	client *mihomoClient,
	allProxies map[string]MihomoProxy,
	watchGroups []string,
) int {
	if g == nil || client == nil || len(allProxies) == 0 || len(watchGroups) == 0 {
		return 0
	}
	now := time.Now()
	if g.nowFn != nil {
		now = g.nowFn()
	}

	switched := 0
	for _, rawGroup := range watchGroups {
		group := strings.TrimSpace(rawGroup)
		if group == "" {
			continue
		}
		grp, ok := allProxies[group]
		if !ok || !strings.EqualFold(strings.TrimSpace(grp.Type), "Selector") || len(grp.All) == 0 {
			continue
		}

		cur := strings.TrimSpace(grp.Now)
		inAll := cur != "" && slices.Contains(grp.All, cur)
		alive := inAll && isProxyTargetAlive(allProxies, cur)

		var (
			needSwitch    bool
			switchReason  string
			isQualityMove bool
			nextTarget    string
			curDelay      int
			bestDelay     int
		)

		g.mu.Lock()
		if g.lastCheckedNode[group] != cur {
			// User manually changed selection or group reset; start fresh counters.
			g.lastCheckedNode[group] = cur
			g.consecutiveFails[group] = 0
			g.consecutiveDegrades[group] = 0
		}
		if !inAll {
			needSwitch = true
			switchReason = "missing"
		} else if !alive {
			g.consecutiveDegrades[group] = 0
			g.consecutiveFails[group]++
			if g.consecutiveFails[group] >= stickyFailThreshold {
				needSwitch = true
				switchReason = "outage"
			}
		} else {
			g.consecutiveFails[group] = 0
			curDelay = resolveTargetDelayMs(allProxies, cur)
			cand, candDelay := pickBestStickyCandidate(allProxies, grp.All, cur)
			bestDelay = candDelay
			inCooldown := !g.lastQualitySwitchAt[group].IsZero() && now.Sub(g.lastQualitySwitchAt[group]) < stickySwitchCooldown
			if cand != "" && !inCooldown && isSeverelyDegraded(curDelay, candDelay) {
				g.consecutiveDegrades[group]++
				if g.consecutiveDegrades[group] >= stickyDegradeThreshold {
					needSwitch = true
					isQualityMove = true
					switchReason = "degraded"
					nextTarget = cand
				}
			} else {
				g.consecutiveDegrades[group] = 0
			}
		}
		g.mu.Unlock()

		if !needSwitch {
			continue
		}

		if nextTarget == "" {
			nextTarget, bestDelay = pickBestStickyCandidate(allProxies, grp.All, cur)
		}
		if nextTarget == "" {
			continue
		}

		if err := client.SelectProxy(ctx, group, nextTarget); err != nil {
			rlog.Warn("sticky failover select failed", "group", group, "from", cur, "to", nextTarget, "reason", switchReason, "err", err)
			continue
		}

		g.mu.Lock()
		g.lastCheckedNode[group] = nextTarget
		g.consecutiveFails[group] = 0
		g.consecutiveDegrades[group] = 0
		if isQualityMove {
			g.lastQualitySwitchAt[group] = now
		}
		g.mu.Unlock()

		closed := closeStaleGroupConnections(ctx, client, group, nextTarget)
		switched++
		rlog.Warn("sticky failover switched pinned node",
			"group", group,
			"reason", switchReason,
			"from", cur,
			"from_delay_ms", curDelay,
			"to", nextTarget,
			"to_delay_ms", bestDelay,
			"closed_connections", closed,
		)
	}
	return switched
}

func closeStaleGroupConnections(ctx context.Context, client *mihomoClient, group, newTarget string) int {
	conns, err := client.GetConnections(ctx)
	if err != nil || conns == nil {
		return 0
	}
	closed := 0
	for _, c := range conns.Connections {
		if !slices.Contains(c.Chains, group) {
			continue
		}
		if slices.Contains(c.Chains, newTarget) {
			continue
		}
		if client.CloseConnection(ctx, c.ID) == nil {
			closed++
		}
	}
	return closed
}

func (g *stickyPinGuard) checkOnce(ctx context.Context, client *mihomoClient, watchGroups []string) int {
	if g == nil || client == nil {
		return 0
	}
	proxies, err := client.GetProxies(ctx)
	if err != nil {
		return 0
	}
	providers, _ := client.GetProviders(ctx)
	merged := mergeProxiesAndProviders(proxies, providers)
	return g.reconcile(ctx, client, merged, watchGroups)
}
