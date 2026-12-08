package gateway

import (
	"context"
	"sync"
)

//encore:service
type Service struct{}

type collectorRuntime struct {
	tracker      *trafficTracker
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
	rt := &collectorRuntime{
		tracker:      newTrafficTracker(),
		configNotify: make(chan struct{}, 1),
		cancel:       cancel,
	}
	svcMu.Lock()
	runtime = rt
	svcMu.Unlock()

	rt.wg.Add(1)
	go func() {
		defer rt.wg.Done()
		rt.runCollector(ctx)
	}()
	return &Service{}, nil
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
