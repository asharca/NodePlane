package gateway

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"slices"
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
		AllowAllNodes:     true,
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
	ruleStrs := make([]string, 0, len(rulesRaw))
	for _, r := range rulesRaw {
		ruleStrs = append(ruleStrs, r.(string))
	}
	if !slices.Contains(ruleStrs, "DOMAIN,oversea.rhzy.ai,DIRECT") || !slices.Contains(ruleStrs, "IP-CIDR,10.0.0.0/8,遵义移动-Hy2,no-resolve") {
		t.Fatalf("expected anti-loop direct and LAN-via-relay rules, got %v", ruleStrs[:10])
	}
}

func TestBuildHostedMihomoProfile_MultiRelayAndFailClosed(t *testing.T) {
	share := userShareRecord{
		Name:          "Bob",
		RelayMode:     "relay",
		AllowAllNodes: true,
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
		Name:          "DirectUser",
		RelayMode:     "direct",
		AllowAllNodes: true,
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

func TestBuildHostedMihomoProfile_SelectedNodesAndLanAntiLoop(t *testing.T) {
	share := userShareRecord{
		Name:             "PickedUser",
		RelayMode:        "relay",
		SelectedNodes:    []string{"US-Claude"},
		RouteLANViaRelay: true,
	}
	relays := []relayEntryRecord{
		{ID: "r1", Name: "遵义移动", Protocol: "hysteria2", Server: "m.example.com", Port: 11443, DefaultAuth: "u:p", Enabled: true},
	}

	raw, count, err := buildHostedMihomoProfile(share, relays, sampleExportedNodes(), hostedBuildOpts{})
	if err != nil {
		t.Fatalf("selected nodes: %v", err)
	}
	if count != 1 {
		t.Fatalf("expected 1 filtered node, got %d", count)
	}
	var parsed map[string]any
	if err := yaml.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	proxies := parsed["proxies"].([]any)
	if len(proxies) != 2 || proxies[1].(map[string]any)["name"] != "US-Claude" {
		t.Fatalf("expected [遵义移动, US-Claude], got %+v", proxies)
	}
	rulesRaw := parsed["rules"].([]any)
	if rulesRaw[0].(string) != "DOMAIN,oversea.rhzy.ai,DIRECT" {
		t.Fatalf("expected anti-loop DIRECT rule for oversea.rhzy.ai first, got %v", rulesRaw[0])
	}
}

func TestDetectShareTargetByUserAgent(t *testing.T) {
	cases := []struct {
		target string
		ua     string
		want   string
	}{
		{"", "clash-verge/v2.5.10", "mihomo"},
		{"", "FlClash/v0.8.0 mihomo/1.19", "mihomo"},
		{"", "Shadowrocket/2000 CFNetwork/1408", "base64"},
		{"", "v2rayNG/1.8.5", "base64"},
		{"clash-raw", "Shadowrocket/2000", "clash-raw"},
	}
	for _, tc := range cases {
		if got := detectShareTarget(tc.target, tc.ua); got != tc.want {
			t.Fatalf("detectShareTarget(%q, %q) = %q, want %q", tc.target, tc.ua, got, tc.want)
		}
	}
}

func TestShareProxyToURI_Hysteria2AndVLESSAndBase64Relay(t *testing.T) {
	hyURI := shareProxyToURI(map[string]any{
		"name":             "遵义移动",
		"type":             "hysteria2",
		"server":           "218.201.210.211",
		"port":             11443,
		"password":         "user:pass",
		"sni":              "oversea.rhdata.cn",
		"skip-cert-verify": true,
	}, "[中转] ")
	if !strings.HasPrefix(hyURI, "hysteria2://user:pass@218.201.210.211:11443?") || !strings.Contains(hyURI, "sni=oversea.rhdata.cn") || !strings.Contains(hyURI, "insecure=1") {
		t.Fatalf("unexpected hysteria2 URI: %s", hyURI)
	}

	vlessURI := shareProxyToURI(map[string]any{
		"name":       "Node1",
		"type":       "vless",
		"server":     "1.2.3.4",
		"port":       443,
		"uuid":       "abc-123",
		"network":    "tcp",
		"flow":       "xtls-rprx-vision",
		"servername": "example.com",
		"reality-opts": map[string]any{
			"public-key": "pubk",
			"short-id":   "sid1",
		},
	}, "")
	if !strings.Contains(vlessURI, "security=reality") || !strings.Contains(vlessURI, "pbk=pubk") || !strings.Contains(vlessURI, "flow=xtls-rprx-vision") {
		t.Fatalf("unexpected vless URI: %s", vlessURI)
	}

	share := userShareRecord{Name: "Mobile", RelayMode: "relay", AllowAllNodes: true}
	relays := []relayEntryRecord{{ID: "r1", Name: "遵义移动", Protocol: "hysteria2", Server: "218.201.210.211", Port: 11443, DefaultAuth: "u:p", Enabled: true}}
	raw, cnt, err := buildHostedMihomoProfile(share, relays, sampleExportedNodes(), hostedBuildOpts{Target: "base64"})
	if err != nil || cnt != 2 {
		t.Fatalf("base64 relay build failed: cnt=%d err=%v", cnt, err)
	}
	decoded, err := base64.StdEncoding.DecodeString(string(raw))
	if err != nil {
		t.Fatalf("decode base64: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(string(decoded)), "\n")
	if len(lines) != 3 || !strings.HasPrefix(lines[0], "hysteria2://") {
		t.Fatalf("expected 1 relay + 2 overseas URIs, got %v", lines)
	}
}

func TestCelerityMappingHelpers(t *testing.T) {
	if got := formatCelerityDisplayName("ashark", "admin"); got != "ashark (admin)" {
		t.Fatalf("formatCelerityDisplayName = %q", got)
	}
	if got := formatCelerityDisplayName("dusong", "dusong"); got != "dusong" {
		t.Fatalf("formatCelerityDisplayName same = %q", got)
	}
	if got := parseCelerityTemplateID(json.RawMessage(`"` + celerityLANTemplateID + `"`)); got != celerityLANTemplateID {
		t.Fatalf("parseCelerityTemplateID string = %q", got)
	}
	if got := parseCelerityTemplateID(json.RawMessage(`{"_id":"abc"}`)); got != "abc" {
		t.Fatalf("parseCelerityTemplateID obj = %q", got)
	}
	relays := mapCelerityUserRelays(celerityUserDoc{
		Groups: []celerityRef{{ID: "g1"}, {ID: "g2"}},
		Nodes:  []celerityRef{{ID: "n3"}},
	}, map[string][]string{"g1": {"r1", "r2"}, "g2": {"r2"}}, map[string]string{"n3": "r3"})
	if !slices.Equal(relays, []string{"r1", "r2", "r3"}) {
		t.Fatalf("mapCelerityUserRelays = %v", relays)
	}
}

func TestShareUnassignedExportsZeroOverseasNodes(t *testing.T) {
	// Newly synced Celerity user with no assigned nodes / filters / allow_all_nodes=false
	share := userShareRecord{
		Name:      "Unassigned",
		RelayMode: "relay",
	}
	if shareHasOverseasAssignment(share) {
		t.Fatalf("expected unassigned share to have no overseas assignment")
	}

	relays := []relayEntryRecord{
		{ID: "r1", Name: "遵义移动", Protocol: "hysteria2", Server: "218.201.210.211", Port: 11443, DefaultAuth: "u:p", Enabled: true},
	}

	// Mihomo YAML should contain ONLY the user's Zunyi relay and route via it (not DIRECT)
	raw, cnt, err := buildHostedMihomoProfile(share, relays, sampleExportedNodes(), hostedBuildOpts{Target: "mihomo"})
	if err != nil {
		t.Fatalf("buildHostedMihomoProfile: %v", err)
	}
	if cnt != 0 {
		t.Fatalf("expected 0 overseas nodes, got %d", cnt)
	}
	var parsed map[string]any
	if err := yaml.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("unmarshal YAML: %v", err)
	}
	proxies := parsed["proxies"].([]any)
	if len(proxies) != 1 || proxies[0].(map[string]any)["name"] != "遵义移动" {
		t.Fatalf("expected only [遵义移动], got %+v", proxies)
	}
	groups := parsed["proxy-groups"].([]any)
	if len(groups) != 1 || groups[0].(map[string]any)["name"] != "🚀 节点选择" {
		t.Fatalf("expected single 🚀 节点选择 group, got %+v", groups)
	}
	gProxies := groups[0].(map[string]any)["proxies"].([]any)
	if len(gProxies) < 1 || gProxies[0] != "遵义移动" {
		t.Fatalf("expected 🚀 节点选择 to default to 遵义移动, got %+v", gProxies)
	}

	// Base64 mode should contain ONLY the user's Zunyi relay URI without "[中转] " prefix
	rawB64, cntB64, err := buildHostedMihomoProfile(share, relays, sampleExportedNodes(), hostedBuildOpts{Target: "base64"})
	if err != nil || cntB64 != 0 {
		t.Fatalf("base64 unassigned failed: cnt=%d err=%v", cntB64, err)
	}
	decoded, err := base64.StdEncoding.DecodeString(string(rawB64))
	if err != nil {
		t.Fatalf("decode base64: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(string(decoded)), "\n")
	if len(lines) != 1 || !strings.HasPrefix(lines[0], "hysteria2://") || strings.Contains(lines[0], "%5B%E4%B8%AD%E8%BD%AC%5D") {
		t.Fatalf("expected single clean relay URI, got %v", lines)
	}
}
