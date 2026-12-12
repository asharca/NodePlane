package gateway

import (
	"context"
	"sync"
	"time"
)

//encore:service
type Service struct{}

type collectorRuntime struct {
	tracker      *trafficTracker
	hy2Tracker   *hysteriaStatsTracker
	stickyGuard  *stickyPinGuard
	dnsResolver  *dnsIPResolver
	nfCollector  *netflowCollector
	configNotify chan struct{}
	cancel       context.CancelFunc
	wg           sync.WaitGroup
}

var (
	svcMu   sync.RWMutex
	runtime *collectorRuntime
)

func initService() (*Service, error) {
	ctx, cancel := context.WithCancel(context.Background())
	dnsResolver := newDNSIPResolver()
	rt := &collectorRuntime{
		tracker:      newTrafficTracker(),
		hy2Tracker:   newHysteriaStatsTracker(),
		stickyGuard:  newStickyPinGuard(),
		dnsResolver:  dnsResolver,
		nfCollector:  newNetflowCollector(dnsResolver),
		configNotify: make(chan struct{}, 1),
		cancel:       cancel,
	}
	svcMu.Lock()
	runtime = rt
	svcMu.Unlock()

	rt.wg.Add(6)
	go func() {
		defer rt.wg.Done()
		rt.runCollector(ctx)
	}()
	go func() {
		defer rt.wg.Done()
		rt.runDHCPSyncLoop(ctx)
	}()
	go func() {
		defer rt.wg.Done()
		rt.runHysteriaStatsLoop(ctx)
	}()
	go func() {
		defer rt.wg.Done()
		rt.runClaudeBreakerLoop(ctx)
	}()
	go func() {
		defer rt.wg.Done()
		runOverseaPortalReconcileLoop(ctx)
	}()
	go func() {
		defer rt.wg.Done()
		rt.nfCollector.run(ctx)
	}()
	return &Service{}, nil
}

func (s *collectorRuntime) runDHCPSyncLoop(ctx context.Context) {
	select {
	case <-ctx.Done():
		return
	case <-time.After(3 * time.Second):
	}
	_, _ = syncDHCPFromRouterOS(ctx)
	s.nfCollector.refreshInfraAndIfaces(ctx)

	ticker := time.NewTicker(10 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			_, _ = syncDHCPFromRouterOS(ctx)
			s.nfCollector.refreshInfraAndIfaces(ctx)
		}
	}
}

func (s *collectorRuntime) runHysteriaStatsLoop(ctx context.Context) {
	pollTicker := time.NewTicker(30 * time.Second)
	cleanupTicker := time.NewTicker(1 * time.Hour)
	defer pollTicker.Stop()
	defer cleanupTicker.Stop()

	// Initial baseline sample immediately so first 30s tick captures exact delta.
	pollHysteriaStatsOnce(ctx, s.hy2Tracker)
	pollHysteriaClientIPsOnce(ctx)
	pollHysteriaActivityBucketsOnce(ctx)
	pollSmartDNSBucketsOnce(ctx)
	s.dnsResolver.PollOnce(ctx)

	for {
		select {
		case <-ctx.Done():
			_ = flushHysteriaBuckets(context.Background(), s.hy2Tracker.drainBuckets())
			return
		case <-pollTicker.C:
			pollHysteriaStatsOnce(ctx, s.hy2Tracker)
			pollHysteriaClientIPsOnce(ctx)
			pollHysteriaActivityBucketsOnce(ctx)
			pollSmartDNSBucketsOnce(ctx)
			s.dnsResolver.PollOnce(ctx)
		case <-cleanupTicker.C:
			_, _, days := loadActiveCollectorTarget(ctx)
			_ = purgeExpiredProxyAccounts(ctx, days)
		}
	}
}

func (s *collectorRuntime) runClaudeBreakerLoop(ctx context.Context) {
	select {
	case <-ctx.Done():
		return
	case <-time.After(5 * time.Second):
	}

	checkOnce := func() {
		tickCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		cfg, secret := loadActiveGatewayConfig(tickCtx)
		client := newMihomoClient(cfg.MihomoAPIURL, secret)
		if cfg.ClaudeGuardEnabled {
			_, _ = reconcileClaudeFailClosed(tickCtx, client, cfg)
		}
		s.stickyGuard.checkOnce(tickCtx, client, defaultStickyWatchGroups)
	}

	checkOnce()
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			checkOnce()
		}
	}
}

func (s *Service) Shutdown(force context.Context) {
	svcMu.RLock()
	rt := runtime
	svcMu.RUnlock()
	if rt == nil {
		return
	}
	if rt.cancel != nil {
		rt.cancel()
	}
	done := make(chan struct{})
	go func() {
		rt.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-force.Done():
	}
}

func notifyConfigChanged() {
	svcMu.RLock()
	rt := runtime
	svcMu.RUnlock()
	if rt == nil {
		return
	}
	select {
	case rt.configNotify <- struct{}{}:
	default:
	}
}

func currentSnapshot() collectorSnapshot {
	svcMu.RLock()
	rt := runtime
	svcMu.RUnlock()
	if rt == nil {
		return collectorSnapshot{}
	}
	return rt.tracker.getSnapshot()
}
