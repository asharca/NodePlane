package gateway

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func mockStickyMihomo(t *testing.T) (*mihomoClient, *[]string, func()) {
	t.Helper()
	var (
		mu       sync.Mutex
		selected []string
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/proxies/"):
			var body struct {
				Name string `json:"name"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			selected = append(selected, body.Name)
			mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodGet && r.URL.Path == "/connections":
			_ = json.NewEncoder(w).Encode(MihomoConnectionsResponse{})
		default:
			w.WriteHeader(http.StatusOK)
		}
	}))
	return newMihomoClient(srv.URL, ""), &selected, srv.Close
}

func TestStickyPinGuard_MigratesAwayFromSlowResidentialAndPinsWithoutDrift(t *testing.T) {
	client, selected, cleanup := mockStickyMihomo(t)
	defer cleanup()

	now := time.Date(2026, 12, 12, 1, 0, 0, 0, time.UTC)
	g := newStickyPinGuard()
	g.nowFn = func() time.Time { return now }

	all := map[string]MihomoProxy{
		"AI-故转": {
			Name:  "AI-故转",
			Type:  "Selector",
			Alive: true,
			Now:   "住宅IP",
			All:   []string{"住宅IP", "node-fast-us", "node-mid-tw"},
		},
		"住宅IP": {
			Name:  "住宅IP",
			Type:  "Fallback",
			Alive: true,
			Now:   "🏠静态住宅ip",
			All:   []string{"🏠静态住宅ip"},
		},
		"🏠静态住宅ip": {
			Name:    "🏠静态住宅ip",
			Type:    "Socks5",
			Alive:   true,
			History: []MihomoDelayEntry{{Delay: 4200}, {Delay: 4150}, {Delay: 4300}},
		},
		"node-fast-us": {
			Name:    "node-fast-us",
			Type:    "Shadowsocks",
			Alive:   true,
			History: []MihomoDelayEntry{{Delay: 910}, {Delay: 920}, {Delay: 930}},
		},
		"node-mid-tw": {
			Name:    "node-mid-tw",
			Type:    "Shadowsocks",
			Alive:   true,
			History: []MihomoDelayEntry{{Delay: 1500}, {Delay: 1520}},
		},
	}

	// First two ticks must NOT switch (hysteresis against single-tick spikes).
	if s := g.reconcile(context.Background(), client, all, []string{"AI-故转"}); s != 0 {
		t.Fatalf("tick 1: expected 0 switches, got %d", s)
	}
	if s := g.reconcile(context.Background(), client, all, []string{"AI-故转"}); s != 0 {
		t.Fatalf("tick 2: expected 0 switches, got %d", s)
	}
	// Third consecutive degraded tick migrates to lowest-latency candidate.
	if s := g.reconcile(context.Background(), client, all, []string{"AI-故转"}); s != 1 {
		t.Fatalf("tick 3: expected 1 switch, got %d", s)
	}
	if len(*selected) != 1 || (*selected)[0] != "node-fast-us" {
		t.Fatalf("expected switch to node-fast-us, got %v", *selected)
	}

	// Update group state to pinned node-fast-us; small delay fluctuation (920ms vs 750ms) must NOT cause IP drift.
	grp := all["AI-故转"]
	grp.Now = "node-fast-us"
	all["AI-故转"] = grp
	all["node-mid-tw"] = MihomoProxy{
		Name:    "node-mid-tw",
		Type:    "Shadowsocks",
		Alive:   true,
		History: []MihomoDelayEntry{{Delay: 750}, {Delay: 760}},
	}
	now = now.Add(20 * time.Minute)
	for range 5 {
		if s := g.reconcile(context.Background(), client, all, []string{"AI-故转"}); s != 0 {
			t.Fatalf("minor delay difference must not cause IP drift, got switch=%d", s)
		}
	}
}

func TestStickyPinGuard_PrefersResidentialWhenActuallyFaster(t *testing.T) {
	client, selected, cleanup := mockStickyMihomo(t)
	defer cleanup()

	g := newStickyPinGuard()
	all := map[string]MihomoProxy{
		"AI-故转": {
			Name:  "AI-故转",
			Type:  "Selector",
			Alive: true,
			Now:   "node-slow",
			All:   []string{"住宅IP", "node-slow", "node-mid"},
		},
		"住宅IP": {
			Name:  "住宅IP",
			Type:  "Fallback",
			Alive: true,
			Now:   "🏠静态住宅ip",
			All:   []string{"🏠静态住宅ip"},
		},
		"🏠静态住宅ip": {
			Name:    "🏠静态住宅ip",
			Type:    "Socks5",
			Alive:   true,
			History: []MihomoDelayEntry{{Delay: 220}, {Delay: 240}},
		},
		"node-slow": {
			Name:    "node-slow",
			Type:    "Shadowsocks",
			Alive:   true,
			History: []MihomoDelayEntry{{Delay: 2500}, {Delay: 2600}},
		},
		"node-mid": {
			Name:    "node-mid",
			Type:    "Shadowsocks",
			Alive:   true,
			History: []MihomoDelayEntry{{Delay: 600}, {Delay: 620}},
		},
	}

	for range stickyDegradeThreshold {
		g.reconcile(context.Background(), client, all, []string{"AI-故转"})
	}
	if len(*selected) != 1 || (*selected)[0] != "住宅IP" {
		t.Fatalf("when 住宅IP has best latency, expected switch to 住宅IP, got %v", *selected)
	}
}

func TestStickyPinGuard_OutageBypassesQualityCooldown(t *testing.T) {
	client, selected, cleanup := mockStickyMihomo(t)
	defer cleanup()

	now := time.Date(2026, 12, 12, 1, 0, 0, 0, time.UTC)
	g := newStickyPinGuard()
	g.nowFn = func() time.Time { return now }
	g.lastQualitySwitchAt["AI-故转"] = now // just switched, inside 10m cooldown

	all := map[string]MihomoProxy{
		"AI-故转": {
			Name:  "AI-故转",
			Type:  "Selector",
			Alive: true,
			Now:   "node-a",
			All:   []string{"住宅IP", "node-a", "node-b"},
		},
		"住宅IP": {
			Name:    "住宅IP",
			Type:    "Fallback",
			Alive:   true,
			Now:     "🏠静态住宅ip",
			All:     []string{"🏠静态住宅ip"},
			History: []MihomoDelayEntry{{Delay: 3500}},
		},
		"🏠静态住宅ip": {
			Name:    "🏠静态住宅ip",
			Type:    "Socks5",
			Alive:   true,
			History: []MihomoDelayEntry{{Delay: 3500}},
		},
		"node-a": {
			Name:  "node-a",
			Type:  "Shadowsocks",
			Alive: false,
		},
		"node-b": {
			Name:    "node-b",
			Type:    "Shadowsocks",
			Alive:   true,
			History: []MihomoDelayEntry{{Delay: 500}},
		},
	}

	for range stickyFailThreshold {
		g.reconcile(context.Background(), client, all, []string{"AI-故转"})
	}
	if len(*selected) != 1 || (*selected)[0] != "node-b" {
		t.Fatalf("outage failover must bypass cooldown and pick fastest alive candidate node-b, got %v", *selected)
	}
}
