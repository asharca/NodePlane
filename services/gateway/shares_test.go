package gateway

import (
	"errors"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"

	checkersvc "subs-check-re/services/checker"
)

func sampleExportedNodes() []checkersvc.ExportedNodeItem {
	return []checkersvc.ExportedNodeItem{
		{
			Name:              "HK-Fast",
			Country:           "HK",
			UnlockedPlatforms: []string{"netflix"},
			ConfigJSON:        `{"name":"HK-Fast","type":"ss","server":"1.1.1.1","port":443,"cipher":"aes-256-gcm","password":"p1"}`,
		},
		{
			Name:              "US-Claude",
			Country:           "US",
			UnlockedPlatforms: []string{"claude", "openai"},
			ConfigJSON:        `{"name":"US-Claude","type":"trojan","server":"2.2.2.2","port":443,"password":"p2"}`,
		},
	}
}

func TestBuildHostedMihomoProfile_SingleRelay(t *testing.T) {
	share := userShareRecord{
		Name:              "Alice",
		RelayMode:         "relay",
		RelayAuthOverride: "alice-secret",
		RouteLANViaRelay:  true,
	}
	relays := []relayEntryRecord{
		{
			ID:             "r1",
			Name:           "遵义移动-Hy2",
			Protocol:       "hysteria2",
			Server:         "218.201.210.211",
			Port:           11443,
			SNI:            "hy2.rhzy.ai",
			SkipCertVerify: false,
			DefaultAuth:    "default-pass",
			UpMbps:         100,
			DownMbps:       500,
			Enabled:        true,
		},
	}

	raw, count, err := buildHostedMihomoProfile(share, relays, sampleExportedNodes(), hostedBuildOpts{})
	if err != nil {
		t.Fatalf("buildHostedMihomoProfile: %v", err)
	}
	if count != 2 {
		t.Fatalf("expected 2 overseas nodes, got %d", count)
	}

	var parsed map[string]any
	if err := yaml.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("unmarshal YAML: %v", err)
	}

	proxies := parsed["proxies"].([]any)
	if len(proxies) != 3 {
		t.Fatalf("expected 3 proxies (1 relay + 2 overseas), got %d", len(proxies))
	}
	relayMap := proxies[0].(map[string]any)
	if relayMap["password"] != "alice-secret" {
		t.Fatalf("expected relay auth override alice-secret, got %v", relayMap["password"])
	}
	for _, pRaw := range proxies[1:] {
		p := pRaw.(map[string]any)
		if p["dialer-proxy"] != "遵义移动-Hy2" {
			t.Fatalf("expected dialer-proxy=遵义移动-Hy2, got %v", p["dialer-proxy"])
		}
	}

	rulesRaw := parsed["rules"].([]any)
	if !strings.Contains(rulesRaw[0].(string), "遵义移动-Hy2") {
		t.Fatalf("expected LAN-via-relay rule first, got %v", rulesRaw[0])
	}
}

func TestBuildHostedMihomoProfile_MultiRelayAndFailClosed(t *testing.T) {
	share := userShareRecord{
		Name:      "Bob",
		RelayMode: "relay",
	}
	// Fail-closed when 0 enabled relays.
	if _, _, err := buildHostedMihomoProfile(share, []relayEntryRecord{{ID: "r1", Enabled: false}}, sampleExportedNodes(), hostedBuildOpts{}); !errors.Is(err, errNoEnabledRelay) {
		t.Fatalf("expected errNoEnabledRelay, got %v", err)
	}

	// Multiple relays should create 🔁 遵义中转 select + 🔁 中转自动故转 fallback.
	relays := []relayEntryRecord{
		{ID: "r1", Name: "遵义移动", Protocol: "hysteria2", Server: "m.example.com", Port: 11443, DefaultAuth: "p1", Enabled: true},
		{ID: "r2", Name: "遵义电信", Protocol: "hysteria2", Server: "t.example.com", Port: 11443, DefaultAuth: "p2", Enabled: true},
	}
	raw, _, err := buildHostedMihomoProfile(share, relays, sampleExportedNodes(), hostedBuildOpts{})
	if err != nil {
		t.Fatalf("multi relay: %v", err)
	}
	var parsed map[string]any
	if err := yaml.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("unmarshal YAML: %v", err)
	}
	proxies := parsed["proxies"].([]any)
	if proxies[2].(map[string]any)["dialer-proxy"] != "🔁 遵义中转" {
		t.Fatalf("expected dialer-proxy=🔁 遵义中转, got %v", proxies[2].(map[string]any)["dialer-proxy"])
	}
	groups := parsed["proxy-groups"].([]any)
	foundSelect, foundFallback := false, false
	for _, gRaw := range groups {
		g := gRaw.(map[string]any)
		if g["name"] == "🔁 遵义中转" && g["type"] == "select" {
			foundSelect = true
		}
		if g["name"] == "🔁 中转自动故转" && g["type"] == "fallback" {
			foundFallback = true
		}
	}
	if !foundSelect || !foundFallback {
		t.Fatalf("expected relay select+fallback groups, got foundSelect=%v foundFallback=%v", foundSelect, foundFallback)
	}
}

func TestBuildHostedMihomoProfile_DirectModeAndDedup(t *testing.T) {
	share := userShareRecord{
		Name:      "DirectUser",
		RelayMode: "direct",
	}
	dupNodes := []checkersvc.ExportedNodeItem{
		{Name: "SameNode", Country: "JP", ConfigJSON: `{"name":"SameNode","type":"trojan","server":"3.3.3.3","port":443,"password":"p"}`},
		{Name: "SameNode", Country: "JP", ConfigJSON: `{"name":"SameNode","type":"trojan","server":"4.4.4.4","port":443,"password":"p"}`},
	}
	raw, count, err := buildHostedMihomoProfile(share, nil, dupNodes, hostedBuildOpts{})
	if err != nil {
		t.Fatalf("direct mode: %v", err)
	}
	if count != 2 {
		t.Fatalf("expected 2 nodes, got %d", count)
	}
	var parsed map[string]any
	if err := yaml.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	proxies := parsed["proxies"].([]any)
	if len(proxies) != 2 {
		t.Fatalf("expected 2 proxies, got %d", len(proxies))
	}
	p0 := proxies[0].(map[string]any)
	p1 := proxies[1].(map[string]any)
	if p0["name"] == p1["name"] {
		t.Fatalf("expected deduplicated names, got both %v", p0["name"])
	}
	if _, hasDialer := p0["dialer-proxy"]; hasDialer {
		t.Fatalf("direct mode must not set dialer-proxy")
	}
}
