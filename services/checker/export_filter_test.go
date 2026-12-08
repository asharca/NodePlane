package checker

import (
	"net/http/httptest"
	"testing"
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
