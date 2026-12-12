package checker

import (
	"net/http/httptest"
	"testing"
	"time"
)
func TestParseExportFilter(t *testing.T) {
	req := httptest.NewRequest("GET", "/export/all?token=k&top=8&fallback_top=5&min_speed=2048&max_latency=800&platforms=openai,gemini&countries=us,jp&exclude_subs=cf&exclude_name=x5&sort=score", nil)
	f, err := parseExportFilter(req)
	if err != nil {
		t.Fatalf("parseExportFilter: %v", err)
	}
	if f.Top != 8 || f.FallbackTop != 5 || f.MinSpeedKbps != 2048 || f.MaxLatencyMs != 800 || f.Sort != "score" {
		t.Fatalf("unexpected filter values: %+v", f)
	}
	if len(f.Platforms) != 2 || f.Platforms[0] != "openai" || f.Platforms[1] != "gemini" {
		t.Fatalf("unexpected platforms: %+v", f.Platforms)
	}
	if len(f.Countries) != 2 || f.Countries[0] != "US" || f.Countries[1] != "JP" {
		t.Fatalf("unexpected countries: %+v", f.Countries)
	}

	badReq := httptest.NewRequest("GET", "/export/all?token=k&exclude_name=[invalid", nil)
	if _, err := parseExportFilter(badReq); err == nil {
		t.Fatal("expected invalid regex error")
	}
}

func TestApplyExportFilterQualityGateAndFallback(t *testing.T) {
	nodes := []exportedNode{
		{
			Config:     map[string]any{"name": "CF|A"},
			SubName:    "CF",
			RawName:    "A",
			TaggedName: "CF|A",
			Country:    "US",
			SpeedKbps:  9000,
			LatencyMs:  50,
			HasLatency: true,
			Alive:      true,
			Platforms:  map[string]PlatformOutcome{"openai": {Unlocked: true}, "gemini": {Unlocked: true}},
			Score:      computeNodeScore(9000, 50, true, true, 2),
		},
		{
			Config:     map[string]any{"name": "youyun|HK-fast"},
			SubName:    "youyun",
			RawName:    "HK-fast",
			TaggedName: "youyun|HK-fast",
			Country:    "HK",
			SpeedKbps:  5120,
			LatencyMs:  60,
			HasLatency: true,
			Alive:      true,
			Platforms:  map[string]PlatformOutcome{"openai": {Unlocked: true}, "gemini": {Unlocked: true}},
			Score:      computeNodeScore(5120, 60, true, true, 2),
		},
		{
			Config:     map[string]any{"name": "jms|US-slow"},
			SubName:    "jms",
			RawName:    "US-slow",
			TaggedName: "jms|US-slow",
			Country:    "US",
			SpeedKbps:  500,
			LatencyMs:  220,
			HasLatency: true,
			Alive:      true,
			Platforms:  map[string]PlatformOutcome{"openai": {Unlocked: true}},
			Score:      computeNodeScore(500, 220, true, true, 1),
		},
		{
			Config:     map[string]any{"name": "youyun|JP-good"},
			SubName:    "youyun",
			RawName:    "JP-good",
			TaggedName: "youyun|JP-good",
			Country:    "JP",
			SpeedKbps:  3072,
			LatencyMs:  90,
			HasLatency: true,
			Alive:      true,
			Platforms:  map[string]PlatformOutcome{"openai": {Unlocked: true}, "gemini": {Unlocked: true}, "netflix": {Unlocked: true}},
			Score:      computeNodeScore(3072, 90, true, true, 3),
		},
		{
			Config:     map[string]any{"name": "youyun|dead"},
			SubName:    "youyun",
			RawName:    "dead",
			TaggedName: "youyun|dead",
			Country:    "JP",
			SpeedKbps:  0,
			Alive:      false,
			Score:      -1,
		},
	}

	// Strict AI pool: exclude CF, min_speed=2048, platforms=openai,gemini, sort=score, top=1
	got := applyExportFilter(nodes, ExportFilter{
		ExcludeSubs:  []string{"cf"},
		MinSpeedKbps: 2048,
		Platforms:    []string{"openai", "gemini"},
		Sort:         "score",
		Top:          1,
		FallbackTop:  2,
	})
	if len(got) != 1 {
		t.Fatalf("want 1 top node, got %d", len(got))
	}
	if got[0]["name"] != "youyun|HK-fast" && got[0]["name"] != "youyun|JP-good" {
		t.Fatalf("unexpected top node: %v", got[0]["name"])
	}

	// Fallback: require nonexistent platform with fallback_top=2 -> keeps structural exclude (no CF, no dead) and returns top 2
	fb := applyExportFilter(nodes, ExportFilter{
		ExcludeSubs: []string{"cf"},
		Platforms:   []string{"nonexistent"},
		Sort:        "speed_desc",
		Top:         3,
		FallbackTop: 2,
	})
	if len(fb) != 2 {
		t.Fatalf("want 2 fallback nodes, got %d", len(fb))
	}
	if fb[0]["name"] != "youyun|HK-fast" || fb[1]["name"] != "youyun|JP-good" {
		t.Fatalf("unexpected fallback order/contents: %v, %v", fb[0]["name"], fb[1]["name"])
	}
}

func TestParseExportFilterExtendedParams(t *testing.T) {
	req := httptest.NewRequest(
		"GET",
		"/export/all?token=k&clean_ip=1&exclude_info=true&dedup_ip=1&exclude_countries=hk,cn&prefer_countries=us,tw,jp&per_sub_max=4&per_country_max=3&sort=ai_clean",
		nil,
	)
	f, err := parseExportFilter(req)
	if err != nil {
		t.Fatalf("parseExportFilter: %v", err)
	}
	if !f.CleanIP || !f.ExcludeInfo || !f.DedupIP || f.PerSubMax != 4 || f.PerCountryMax != 3 || f.Sort != "ai_clean" {
		t.Fatalf("unexpected parsed filter: %+v", f)
	}
	if len(f.ExcludeCountries) != 2 || f.ExcludeCountries[0] != "HK" || f.ExcludeCountries[1] != "CN" {
		t.Fatalf("unexpected exclude_countries: %+v", f.ExcludeCountries)
	}
	if len(f.PreferCountries) != 3 || f.PreferCountries[0] != "US" || f.PreferCountries[1] != "TW" || f.PreferCountries[2] != "JP" {
		t.Fatalf("unexpected prefer_countries: %+v", f.PreferCountries)
	}
}

func TestApplyExportFilterGoogleAICleanUSFirstAndDedup(t *testing.T) {
	geminiOK := map[string]PlatformOutcome{"gemini": {Unlocked: true, Status: "Yes"}, "openai": {Unlocked: true, Status: "Yes"}}
	geminiNo := map[string]PlatformOutcome{"gemini": {Unlocked: false, Status: "No"}}

	nodes := []exportedNode{
		// Info placeholder duplicating AWS SG IP
		{
			Config: map[string]any{"name": "666|用户ID：123"}, SubName: "666", RawName: "用户ID：123", TaggedName: "666|用户ID：123",
			Country: "SG", IP: "46.137.197.187", HasIPPurity: true, IPHosting: true, IPProxy: false,
			SpeedKbps: 17000, LatencyMs: 250, HasLatency: true, Alive: true, Platforms: geminiOK,
		},
		// High-speed AWS SG hosting node
		{
			Config: map[string]any{"name": "666|新加坡1"}, SubName: "666", RawName: "新加坡1", TaggedName: "666|新加坡1",
			Country: "SG", IP: "46.137.197.187", HasIPPurity: true, IPHosting: true, IPProxy: false,
			SpeedKbps: 16000, LatencyMs: 260, HasLatency: true, Alive: true, Platforms: geminiOK,
		},
		// Clean TW node (faster than US, but US must come first due to prefer_countries=US,TW,JP)
		{
			Config: map[string]any{"name": "youyun|TW-1"}, SubName: "youyun", RawName: "TW-1", TaggedName: "youyun|TW-1",
			Country: "TW", IP: "36.226.49.124", HasIPPurity: true, IPHosting: false, IPProxy: false,
			SpeedKbps: 700, LatencyMs: 700, HasLatency: true, Alive: true, Platforms: geminiOK,
		},
		// Clean US node #1
		{
			Config: map[string]any{"name": "youyun|US-1"}, SubName: "youyun", RawName: "US-1", TaggedName: "youyun|US-1",
			Country: "US", IP: "157.254.38.187", HasIPPurity: true, IPHosting: false, IPProxy: false,
			SpeedKbps: 500, LatencyMs: 760, HasLatency: true, Alive: true, Platforms: geminiOK,
		},
		// Duplicate exit IP of US-1 with worse latency (must be deduped)
		{
			Config: map[string]any{"name": "youyun|US-1-dup"}, SubName: "youyun", RawName: "US-1-dup", TaggedName: "youyun|US-1-dup",
			Country: "US", IP: "157.254.38.187", HasIPPurity: true, IPHosting: false, IPProxy: false,
			SpeedKbps: 450, LatencyMs: 900, HasLatency: true, Alive: true, Platforms: geminiOK,
		},
		// Clean US node #2 (bai)
		{
			Config: map[string]any{"name": "bai|US-2"}, SubName: "bai", RawName: "US-2", TaggedName: "bai|US-2",
			Country: "US", IP: "38.102.233.166", HasIPPurity: true, IPHosting: false, IPProxy: false,
			SpeedKbps: 450, LatencyMs: 600, HasLatency: true, Alive: true, Platforms: geminiOK,
		},
		// Clean JP node
		{
			Config: map[string]any{"name": "youyun|JP-1"}, SubName: "youyun", RawName: "JP-1", TaggedName: "youyun|JP-1",
			Country: "JP", IP: "156.9.160.146", HasIPPurity: true, IPHosting: false, IPProxy: false,
			SpeedKbps: 640, LatencyMs: 800, HasLatency: true, Alive: true, Platforms: geminiOK,
		},
		// HK node without gemini
		{
			Config: map[string]any{"name": "youyun|HK-1"}, SubName: "youyun", RawName: "HK-1", TaggedName: "youyun|HK-1",
			Country: "HK", IP: "42.2.90.55", HasIPPurity: true, IPHosting: false, IPProxy: false,
			SpeedKbps: 660, LatencyMs: 690, HasLatency: true, Alive: true, Platforms: geminiNo,
		},
	}

	got := applyExportFilter(nodes, ExportFilter{
		CleanIP:          true,
		ExcludeInfo:      true,
		DedupIP:          true,
		Platforms:        []string{"gemini"},
		ExcludeCountries: []string{"HK", "CN"},
		PreferCountries:  []string{"US", "TW", "JP"},
		Sort:             "ai_clean",
		Top:              6,
		FallbackTop:      4,
	})
	if len(got) != 4 {
		t.Fatalf("want 4 unique clean nodes, got %d: %v", len(got), got)
	}
	// First two must be the two unique US nodes ordered by speed desc (youyun|US-1 500KB/s > bai|US-2 450KB/s), then TW-1, then JP-1.
	wantOrder := []string{"youyun|US-1", "bai|US-2", "youyun|TW-1", "youyun|JP-1"}
	for i, w := range wantOrder {
		if got[i]["name"] != w {
			t.Fatalf("slot %d: want %q, got %q (all=%v)", i, w, got[i]["name"], got)
		}
	}

	// Without clean_ip=1, ai_clean prioritizes faster nodes over slower clean IPs.
	speedFirst := applyExportFilter(nodes, ExportFilter{
		ExcludeInfo:      true,
		DedupIP:          true,
		Platforms:        []string{"gemini"},
		ExcludeCountries: []string{"HK", "CN"},
		Sort:             "ai_clean",
		Top:              3,
	})
	if len(speedFirst) != 3 || speedFirst[0]["name"] != "666|新加坡1" {
		t.Fatalf("ai_clean must prioritize fastest node (666|新加坡1 16000KB/s) over slower clean IPs, got %v", speedFirst)
	}
	// Tier-1 fallback when clean_ip matches none: must keep platforms=gemini & exclude HK, never leaking HK or info nodes.
	onlyHosting := []exportedNode{nodes[0], nodes[1], nodes[7]}
	fb := applyExportFilter(onlyHosting, ExportFilter{
		CleanIP:          true,
		ExcludeInfo:      true,
		DedupIP:          true,
		Platforms:        []string{"gemini"},
		ExcludeCountries: []string{"HK", "CN"},
		Sort:             "ai_clean",
		Top:              6,
		FallbackTop:      4,
	})
	if len(fb) != 1 || fb[0]["name"] != "666|新加坡1" {
		t.Fatalf("tier-1 fallback must keep gemini-unlocked non-info non-HK node, got %v", fb)
	}
}

func TestApplyExportFilterPerServerMaxAndCountryFallback(t *testing.T) {
	req := httptest.NewRequest("GET", "/export/all?token=k&per_server_max=2&countries=us", nil)
	f, err := parseExportFilter(req)
	if err != nil {
		t.Fatalf("parseExportFilter: %v", err)
	}
	if f.PerServerMax != 2 {
		t.Fatalf("want PerServerMax=2, got %d", f.PerServerMax)
	}

	geminiOK := map[string]PlatformOutcome{"gemini": {Unlocked: true, Status: "Yes"}}
	nodes := []exportedNode{
		{
			Config: map[string]any{"name": "subA|US-1", "server": "shared.transit.example"}, SubName: "subA",
			RawName: "US-1", TaggedName: "subA|US-1", Country: "US", IP: "1.1.1.1",
			HasIPPurity: true, IPHosting: false, IPProxy: false, SpeedKbps: 600, LatencyMs: 700, HasLatency: true, Alive: true, Platforms: geminiOK,
		},
		{
			Config: map[string]any{"name": "subA|US-2", "server": "shared.transit.example"}, SubName: "subA",
			RawName: "US-2", TaggedName: "subA|US-2", Country: "US", IP: "1.1.1.2",
			HasIPPurity: true, IPHosting: false, IPProxy: false, SpeedKbps: 580, LatencyMs: 710, HasLatency: true, Alive: true, Platforms: geminiOK,
		},
		{
			Config: map[string]any{"name": "subA|US-3", "server": "SHARED.TRANSIT.EXAMPLE"}, SubName: "subA",
			RawName: "US-3", TaggedName: "subA|US-3", Country: "US", IP: "1.1.1.3",
			HasIPPurity: true, IPHosting: false, IPProxy: false, SpeedKbps: 570, LatencyMs: 720, HasLatency: true, Alive: true, Platforms: geminiOK,
		},
		{
			Config: map[string]any{"name": "subB|US-alt", "server": "other.transit.example"}, SubName: "subB",
			RawName: "US-alt", TaggedName: "subB|US-alt", Country: "US", IP: "2.2.2.2",
			HasIPPurity: true, IPHosting: false, IPProxy: false, SpeedKbps: 450, LatencyMs: 800, HasLatency: true, Alive: true, Platforms: geminiOK,
		},
	}

	got := applyExportFilter(nodes, ExportFilter{
		CleanIP:      true,
		DedupIP:      true,
		Countries:    []string{"US"},
		Platforms:    []string{"gemini"},
		PerServerMax: 2,
		Sort:         "ai_clean",
		Top:          5,
	})
	if len(got) != 3 {
		t.Fatalf("want 3 nodes (2 from shared transit + 1 from other transit), got %d: %v", len(got), got)
	}
	want := []string{"subA|US-1", "subA|US-2", "subB|US-alt"}
	for i, w := range want {
		if got[i]["name"] != w {
			t.Fatalf("slot %d: want %q, got %q", i, w, got[i]["name"])
		}
	}

	// Tier-1a fallback keeps countries=US when clean_ip matches none but a hosting US Gemini node exists.
	mixed := []exportedNode{
		{
			Config: map[string]any{"name": "subC|TW-clean", "server": "tw.example"}, SubName: "subC",
			RawName: "TW-clean", TaggedName: "subC|TW-clean", Country: "TW", IP: "3.3.3.3",
			HasIPPurity: true, IPHosting: false, IPProxy: false, SpeedKbps: 700, LatencyMs: 500, HasLatency: true, Alive: true, Platforms: geminiOK,
		},
		{
			Config: map[string]any{"name": "subD|US-dc", "server": "us-dc.example"}, SubName: "subD",
			RawName: "US-dc", TaggedName: "subD|US-dc", Country: "US", IP: "4.4.4.4",
			HasIPPurity: true, IPHosting: true, IPProxy: false, SpeedKbps: 900, LatencyMs: 600, HasLatency: true, Alive: true, Platforms: geminiOK,
		},
	}
	fbUS := applyExportFilter(mixed, ExportFilter{
		CleanIP:          true,
		Countries:        []string{"US"},
		ExcludeCountries: []string{"HK"},
		Platforms:        []string{"gemini"},
		Sort:             "ai_clean",
		Top:              4,
		FallbackTop:      2,
	})
	if len(fbUS) != 1 || fbUS[0]["name"] != "subD|US-dc" {
		t.Fatalf("tier-1a fallback must preserve countries=US before relaxing country, got %v", fbUS)
	}

	// stable_name=1 strips fluctuating speed/platform tags so Mihomo pinned selection survives refreshes.
	reqStable := httptest.NewRequest("GET", "/export/all?token=k&stable_name=1", nil)
	fs, err := parseExportFilter(reqStable)
	if err != nil || !fs.StableName {
		t.Fatalf("expected StableName=true, got %+v err=%v", fs, err)
	}
	taggedNodes := []exportedNode{
		{
			Config: map[string]any{"name": "youyun|V2-555|美国|NF|GPT|1.3MB", "server": "a.example"}, SubName: "youyun",
			RawName: "V2-555|美国", TaggedName: "youyun|V2-555|美国|NF|GPT|1.3MB", Alive: true,
		},
	}
	stableOut := applyExportFilter(taggedNodes, ExportFilter{StableName: true})
	if len(stableOut) != 1 || stableOut[0]["name"] != "youyun|V2-555|美国" {
		t.Fatalf("expected stable name without speed/platform tags, got %v", stableOut)
	}
	if taggedNodes[0].Config["name"] != "youyun|V2-555|美国|NF|GPT|1.3MB" {
		t.Fatal("stable_name must not mutate original node config map")
	}
}

func TestIPPurityRankUnknownDoesNotOutrankHosting(t *testing.T) {
	clean := ipPurityRank(true, false, false)
	hosting := ipPurityRank(true, true, false)
	unknown := ipPurityRank(false, false, false)
	proxy := ipPurityRank(true, false, true)
	if !(clean > hosting && hosting > unknown && unknown > proxy) {
		t.Fatalf("want clean(%d) > hosting(%d) > unknown(%d) > proxy(%d)", clean, hosting, unknown, proxy)
	}
}

func TestComputeNodeScorePenalizesJitterLossAndZeroSpeed(t *testing.T) {
	good := computeNodeScoreDetailed(2048, 1024, 80, 5, 0, 1.0, true, true, 5)
	jittery := computeNodeScoreDetailed(2048, 1024, 80, 120, 33, 0.6, true, true, 5)
	if !(good > jittery+25) {
		t.Fatalf("stable node (%v) should significantly outrank jittery/lossy node (%v)", good, jittery)
	}
	zeroSpeed := computeNodeScoreDetailed(0, 0, 80, 0, 0, 1.0, true, true, 0)
	fast := computeNodeScoreDetailed(2048, 0, 80, 0, 0, 1.0, true, true, 0)
	if !(fast > zeroSpeed+60) {
		t.Fatalf("fast node (%v) should outrank zero-speed node (%v)", fast, zeroSpeed)
	}
}

func TestApplyExportFilterStickyHeadPreventsIPDrift(t *testing.T) {
	stickyHeadMu.Lock()
	stickyHeadByFilter = map[string]stickyHeadRecord{}
	stickyHeadMu.Unlock()
	origNow := stickyHeadNowFn
	now := time.Date(2026, 12, 12, 2, 0, 0, 0, time.UTC)
	stickyHeadNowFn = func() time.Time { return now }
	defer func() { stickyHeadNowFn = origNow }()

	f := ExportFilter{Sort: "ai_clean", StickyHead: true, Top: 3}
	// Round 1: nodeA is fastest -> pinned at #1.
	r1 := applyExportFilter([]exportedNode{
		{Config: map[string]any{"name": "nodeA"}, RawName: "nodeA", IP: "1.1.1.1", SpeedKbps: 1200, LatencyMs: 500, HasLatency: true, Alive: true},
		{Config: map[string]any{"name": "nodeB"}, RawName: "nodeB", IP: "2.2.2.2", SpeedKbps: 1100, LatencyMs: 480, HasLatency: true, Alive: true},
	}, f)
	if r1[0]["name"] != "nodeA" {
		t.Fatalf("round 1: want nodeA, got %v", r1[0]["name"])
	}

	// Round 2: nodeB edges ahead slightly (1300 vs 1200) -> nodeA stays pinned (no IP drift).
	now = now.Add(20 * time.Minute)
	r2 := applyExportFilter([]exportedNode{
		{Config: map[string]any{"name": "nodeA"}, RawName: "nodeA", IP: "1.1.1.1", SpeedKbps: 1200, LatencyMs: 500, HasLatency: true, Alive: true},
		{Config: map[string]any{"name": "nodeB"}, RawName: "nodeB", IP: "2.2.2.2", SpeedKbps: 1300, LatencyMs: 480, HasLatency: true, Alive: true},
	}, f)
	if r2[0]["name"] != "nodeA" {
		t.Fatalf("round 2: minor speed fluctuation must not drift head away from nodeA, got %v", r2[0]["name"])
	}

	// Round 3: nodeA degrades severely (latency 1600ms vs 500ms) -> switches to nodeB.
	r3 := applyExportFilter([]exportedNode{
		{Config: map[string]any{"name": "nodeA"}, RawName: "nodeA", IP: "1.1.1.1", SpeedKbps: 1200, LatencyMs: 1600, HasLatency: true, Alive: true},
		{Config: map[string]any{"name": "nodeB"}, RawName: "nodeB", IP: "2.2.2.2", SpeedKbps: 1300, LatencyMs: 500, HasLatency: true, Alive: true},
	}, f)
	if r3[0]["name"] != "nodeB" {
		t.Fatalf("round 3: severe latency degradation should migrate head to nodeB, got %v", r3[0]["name"])
	}
}
