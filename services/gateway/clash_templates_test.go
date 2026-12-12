package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"encore.dev/beta/auth"
	"encore.dev/et"
	"gopkg.in/yaml.v3"

	authsvc "subs-check-re/services/auth"
)

const sampleTemplateCNDirect = `port: 7890
socks-port: 7891
mixed-port: 7892
allow-lan: false
bind-address: 127.0.0.1
mode: rule
log-level: info
ipv6: true
proxy-groups:
  - name: PROXY
    type: select
    proxies:
      - __CELERITY_PROXIES__
rules:
  - IP-CIDR,127.0.0.0/8,DIRECT,no-resolve
  - GEOIP,CN,DIRECT
  - MATCH,PROXY
`

const sampleTemplateModern = `mixed-port: 7890
mode: rule
proxy-groups:
  - name: PROXY
    type: select
    proxies:
      - __PROXIES__
      - DIRECT
rules:
  - GEOIP,CN,DIRECT
  - MATCH,PROXY
`

func TestValidateClashTemplateYAML(t *testing.T) {
	if err := validateClashTemplateYAML(sampleTemplateCNDirect); err != nil {
		t.Fatalf("expected __CELERITY_PROXIES__ template valid, got: %v", err)
	}
	if err := validateClashTemplateYAML(sampleTemplateModern); err != nil {
		t.Fatalf("expected __PROXIES__ template valid, got: %v", err)
	}

	invalidCases := []struct {
		name string
		yaml string
	}{
		{"empty", "   \n"},
		{"invalid syntax", "proxy-groups: [unclosed"},
		{"contains proxies", "proxies:\n  - name: a\nproxy-groups:\n  - name: PROXY\n    type: select\n    proxies:\n      - __PROXIES__\n"},
		{"contains external-controller", "external-controller: 0.0.0.0:9090\nproxy-groups:\n  - name: PROXY\n    type: select\n    proxies:\n      - __PROXIES__\n"},
		{"contains secret", "secret: leaked\nproxy-groups:\n  - name: PROXY\n    type: select\n    proxies:\n      - __PROXIES__\n"},
		{"missing placeholder", "mode: rule\nproxy-groups:\n  - name: PROXY\n    type: select\n    proxies:\n      - DIRECT\n"},
		{"missing proxy-groups", "mode: rule\nrules:\n  - MATCH,DIRECT\n"},
	}

	for _, tc := range invalidCases {
		if err := validateClashTemplateYAML(tc.yaml); err == nil {
			t.Errorf("case %q: expected validation error, got nil", tc.name)
		}
	}
}

func TestRenderClashTemplateYAML(t *testing.T) {
	t.Run("relay only zhaoyinqi style", func(t *testing.T) {
		share := userShareRecord{
			Name:              "赵胤淇",
			RelayMode:         "relay",
			RelayAuthOverride: "zhaoyinqi:pw",
			ClashTemplateID:   "tpl-cn-direct",
		}
		relays := []relayEntryRecord{
			{
				ID:       "r1",
				Name:     "代理-域名线路",
				Protocol: "hysteria2",
				Server:   "oversea.rhdata.cn",
				Port:     11443,
				SNI:      "oversea.rhdata.cn",
				Enabled:  true,
			},
		}

		raw, cnt, err := buildHostedMihomoProfile(share, relays, sampleExportedNodes(), hostedBuildOpts{
			Target:            "mihomo",
			ClashTemplateYAML: sampleTemplateCNDirect,
		})
		if err != nil {
			t.Fatalf("buildHostedMihomoProfile: %v", err)
		}
		if cnt != 0 {
			t.Fatalf("expected 0 overseas nodes, got %d", cnt)
		}

		var doc map[string]any
		if err := yaml.Unmarshal(raw, &doc); err != nil {
			t.Fatalf("unmarshal YAML: %v", err)
		}
		proxies := doc["proxies"].([]any)
		if len(proxies) != 1 || proxies[0].(map[string]any)["name"] != "代理-域名线路" {
			t.Fatalf("expected strictly 1 relay proxy, got %+v", proxies)
		}
		groups := doc["proxy-groups"].([]any)
		if len(groups) != 1 {
			t.Fatalf("expected 1 proxy-group, got %d", len(groups))
		}
		gProxies := groups[0].(map[string]any)["proxies"].([]any)
		if len(gProxies) != 1 || gProxies[0] != "代理-域名线路" {
			t.Fatalf("expected PROXY group to expand __CELERITY_PROXIES__ strictly to [代理-域名线路], got %+v", gProxies)
		}
		rules := doc["rules"].([]any)
		if len(rules) != 3 || rules[2] != "MATCH,PROXY" {
			t.Fatalf("expected preserved rules ending in MATCH,PROXY, got %+v", rules)
		}
	})

	t.Run("multi relay with overseas nodes appends helper groups", func(t *testing.T) {
		share := userShareRecord{
			Name:          "Wenwu",
			RelayMode:     "relay",
			AllowAllNodes: true,
		}
		relays := []relayEntryRecord{
			{ID: "r1", Name: "遵义移动", Protocol: "hysteria2", Server: "m.example.com", Port: 11443, DefaultAuth: "u:p", Enabled: true},
			{ID: "r2", Name: "遵义电信", Protocol: "hysteria2", Server: "t.example.com", Port: 11443, DefaultAuth: "u:p", Enabled: true},
		}

		raw, cnt, err := buildHostedMihomoProfile(share, relays, sampleExportedNodes(), hostedBuildOpts{
			Target:            "mihomo",
			ClashTemplateYAML: sampleTemplateModern,
		})
		if err != nil {
			t.Fatalf("buildHostedMihomoProfile: %v", err)
		}
		if cnt != 2 {
			t.Fatalf("expected 2 overseas nodes, got %d", cnt)
		}

		var doc map[string]any
		if err := yaml.Unmarshal(raw, &doc); err != nil {
			t.Fatalf("unmarshal YAML: %v", err)
		}
		proxies := doc["proxies"].([]any)
		if len(proxies) != 4 {
			t.Fatalf("expected 4 proxies (2 relays + 2 overseas), got %d", len(proxies))
		}
		if proxies[2].(map[string]any)["dialer-proxy"] != "🔁 遵义中转" {
			t.Fatalf("expected overseas node chained via 🔁 遵义中转, got %v", proxies[2].(map[string]any)["dialer-proxy"])
		}

		groups := doc["proxy-groups"].([]any)
		if len(groups) != 3 {
			t.Fatalf("expected PROXY + 🔁 遵义中转 + 🔁 中转自动故转 (3 groups), got %d", len(groups))
		}
		p0 := groups[0].(map[string]any)["proxies"].([]any)
		wantOrder := []any{"HK-Fast", "US-Claude", "遵义移动", "遵义电信", "DIRECT"}
		if !slices.Equal(p0, wantOrder) {
			t.Fatalf("expected PROXY proxies %v, got %v", wantOrder, p0)
		}
	})

	t.Run("empty placeholder fallback inserts DIRECT", func(t *testing.T) {
		tpl := "proxy-groups:\n  - name: OVERSEAS\n    type: select\n    proxies:\n      - __OVERSEAS_PROXIES__\n"
		raw, _, _, err := renderClashTemplateYAML(tpl, []map[string]any{}, nil, nil, nil)
		if err != nil {
			t.Fatalf("renderClashTemplateYAML: %v", err)
		}
		var doc map[string]any
		if err := yaml.Unmarshal(raw, &doc); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		g0 := doc["proxy-groups"].([]any)[0].(map[string]any)["proxies"].([]any)
		if len(g0) != 1 || g0[0] != "DIRECT" {
			t.Fatalf("expected fallback [DIRECT], got %v", g0)
		}
	})
}

func callHy2Auth(t *testing.T, query, body string) hysteria2AuthResponse {
	t.Helper()
	target := "/gateway/hy2/auth"
	if query != "" {
		target += "?" + query
	}
	req := httptest.NewRequest(http.MethodPost, target, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handleHysteria2HTTPAuth(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d", rec.Code)
	}
	var out hysteria2AuthResponse
	if err := json.NewDecoder(bytes.NewReader(rec.Body.Bytes())).Decode(&out); err != nil {
		t.Fatalf("decode response: %v (%s)", err, rec.Body.String())
	}
	return out
}

func TestHysteria2HTTPAuth(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}

	const (
		ownerID    = "hy2-auth-owner"
		relay1ID   = "hy2-auth-relay-1"
		relay2ID   = "hy2-auth-relay-2"
		relayOffID = "hy2-auth-relay-off"
	)

	// Seed relay entries.
	for _, id := range []string{relay1ID, relay2ID, relayOffID} {
		_, _ = db.Exec(ctx, `DELETE FROM gateway_relay_entries WHERE id = $1`, id)
	}
	if _, err := db.Exec(ctx, `
		INSERT INTO gateway_relay_entries (id, user_id, name, protocol, server, port, enabled)
		VALUES
			($1, $4, 'R1', 'hysteria2', 'a.example.com', 11443, true),
			($2, $4, 'R2', 'hysteria2', 'b.example.com', 11444, true),
			($3, $4, 'ROff', 'hysteria2', 'c.example.com', 11445, false)
	`, relay1ID, relay2ID, relayOffID, ownerID); err != nil {
		t.Fatalf("seed relays: %v", err)
	}
	defer func() {
		for _, id := range []string{relay1ID, relay2ID, relayOffID} {
			_, _ = db.Exec(ctx, `DELETE FROM gateway_relay_entries WHERE id = $1`, id)
		}
	}()

	shareRestricted := "hy2-auth-share-restricted"
	shareAllRelays := "hy2-auth-share-all"
	shareDisabled := "hy2-auth-share-disabled"
	shareExpired := "hy2-auth-share-expired"
	shareDirect := "hy2-auth-share-direct"
	allShareIDs := []string{shareRestricted, shareAllRelays, shareDisabled, shareExpired, shareDirect}
	for _, id := range allShareIDs {
		_, _ = db.Exec(ctx, `DELETE FROM gateway_user_shares WHERE id = $1`, id)
	}
	defer func() {
		for _, id := range allShareIDs {
			_, _ = db.Exec(ctx, `DELETE FROM gateway_user_shares WHERE id = $1`, id)
		}
	}()

	past := time.Now().UTC().Add(-1 * time.Hour)
	if _, err := db.Exec(ctx, `
		INSERT INTO gateway_user_shares (id, user_id, name, token, enabled, expires_at, relay_mode, relay_entry_ids, relay_auth_override, bound_proxy_source, bound_proxy_account)
		VALUES
			($1, $6, '赵胤淇', 'tok-hy2-1', true, NULL, 'relay', '["`+relay1ID+`"]'::jsonb, 'zhaoyinqi:secret1', 'hysteria2', 'zhaoyinqi'),
			($2, $6, '全节点用户', 'tok-hy2-2', true, NULL, 'relay', '[]'::jsonb, 'alluser:secret2', 'hysteria2', 'alluser'),
			($3, $6, '停用用户', 'tok-hy2-3', false, NULL, 'relay', '[]'::jsonb, 'disableduser:secret3', 'hysteria2', 'disableduser'),
			($4, $6, '过期用户', 'tok-hy2-4', true, $7, 'relay', '[]'::jsonb, 'expireduser:secret4', 'hysteria2', 'expireduser'),
			($5, $6, '直连用户', 'tok-hy2-5', true, NULL, 'direct', '[]'::jsonb, 'directuser:secret5', 'hysteria2', 'directuser')
	`, shareRestricted, shareAllRelays, shareDisabled, shareExpired, shareDirect, ownerID, past); err != nil {
		t.Fatalf("seed shares: %v", err)
	}

	// Valid user + allowed relay -> ok=true.
	if resp := callHy2Auth(t, "relay="+relay1ID, `{"addr":"1.2.3.4:5000","auth":"zhaoyinqi:secret1","tx":0}`); !resp.OK || resp.ID != "zhaoyinqi" {
		t.Fatalf("expected ok=true id=zhaoyinqi, got %+v", resp)
	}
	// Valid user + unauthorized relay -> ok=false.
	if resp := callHy2Auth(t, "relay="+relay2ID, `{"addr":"1.2.3.4:5000","auth":"zhaoyinqi:secret1","tx":0}`); resp.OK {
		t.Fatalf("expected ok=false on unauthorized relay, got %+v", resp)
	}
	// Shared physical port serving multiple logical relays (e.g. domain + mobile IP) -> ok=true if any matches.
	if resp := callHy2Auth(t, "relay="+relay1ID+","+relay2ID, `{"addr":"1.2.3.4:5000","auth":"zhaoyinqi:secret1","tx":0}`); !resp.OK || resp.ID != "zhaoyinqi" {
		t.Fatalf("expected ok=true id=zhaoyinqi on multi-relay list containing relay1, got %+v", resp)
	}
	if resp := callHy2Auth(t, "relay="+relay2ID+","+relayOffID, `{"addr":"1.2.3.4:5000","auth":"zhaoyinqi:secret1","tx":0}`); resp.OK {
		t.Fatalf("expected ok=false when none of multi-relay list is authorized/enabled, got %+v", resp)
	}
	// User with empty relay_entry_ids -> allowed on enabled relays, rejected on disabled relay.
	if resp := callHy2Auth(t, "relay="+relay2ID, `{"addr":"1.2.3.4:5000","auth":"alluser:secret2","tx":0}`); !resp.OK || resp.ID != "alluser" {
		t.Fatalf("expected ok=true id=alluser on enabled relay, got %+v", resp)
	}
	if resp := callHy2Auth(t, "relay="+relayOffID, `{"addr":"1.2.3.4:5000","auth":"alluser:secret2","tx":0}`); resp.OK {
		t.Fatalf("expected ok=false on disabled relay, got %+v", resp)
	}
	// Wrong password, disabled, expired, direct mode, malformed JSON -> ok=false.
	for _, tc := range []struct {
		name  string
		query string
		body  string
	}{
		{"wrong password", "relay=" + relay1ID, `{"addr":"1.2.3.4:1","auth":"zhaoyinqi:wrong","tx":0}`},
		{"disabled share", "relay=" + relay1ID, `{"addr":"1.2.3.4:1","auth":"disableduser:secret3","tx":0}`},
		{"expired share", "relay=" + relay1ID, `{"addr":"1.2.3.4:1","auth":"expireduser:secret4","tx":0}`},
		{"direct mode share", "relay=" + relay1ID, `{"addr":"1.2.3.4:1","auth":"directuser:secret5","tx":0}`},
		{"malformed JSON", "", `{bad json`},
	} {
		if resp := callHy2Auth(t, tc.query, tc.body); resp.OK {
			t.Errorf("%s: expected ok=false, got %+v", tc.name, resp)
		}
	}
}

func TestCreateUserShareAutoGeneratesHysteria2Credentials(t *testing.T) {
	ctx := context.Background()
	if db == nil {
		t.Skip("no DB available")
	}

	const adminUID = "share-autogen-admin"
	t.Setenv("OIDC_WORKSPACE_USER_ID", "")
	et.OverrideAuthInfo(auth.UID(adminUID), &authsvc.UserClaims{
		UserID: adminUID,
		Role:   "admin",
	})

	tpl, err := CreateClashTemplate(ctx, &CreateClashTemplateParams{
		Name:        "测试模板",
		Description: "用于单测",
		YAMLContent: sampleTemplateCNDirect,
		IsDefault:   true,
	})
	if err != nil {
		t.Fatalf("CreateClashTemplate: %v", err)
	}
	defer func() {
		_, _ = db.Exec(ctx, `DELETE FROM gateway_clash_templates WHERE id = $1`, tpl.ID)
	}()

	share, err := CreateUserShare(ctx, &CreateUserShareParams{
		Name:            "NewUserOne",
		Enabled:         true,
		RelayMode:       "relay",
		ClashTemplateID: tpl.ID,
	})
	if err != nil {
		t.Fatalf("CreateUserShare: %v", err)
	}
	defer func() {
		_, _ = db.Exec(ctx, `DELETE FROM gateway_user_shares WHERE id = $1`, share.ID)
	}()

	if !share.HasRelayAuthOverride {
		t.Fatalf("expected HasRelayAuthOverride=true for newly created relay share")
	}
	if share.BoundProxySource != "hysteria2" || share.BoundProxyAccount != "newuserone" {
		t.Fatalf("expected source=hysteria2 account=newuserone, got source=%q account=%q", share.BoundProxySource, share.BoundProxyAccount)
	}
	if share.ClashTemplateID != tpl.ID {
		t.Fatalf("expected clash_template_id=%q, got %q", tpl.ID, share.ClashTemplateID)
	}

	// Verify Deleting in-use template fails cleanly.
	if err := DeleteClashTemplate(ctx, tpl.ID); err == nil {
		t.Fatalf("expected DeleteClashTemplate to fail while share uses it")
	}

	// Verify auto-generated credentials authenticate immediately via Hysteria2HTTPAuth.
	var storedAuth string
	if err := db.QueryRow(ctx, `SELECT relay_auth_override FROM gateway_user_shares WHERE id = $1`, share.ID).Scan(&storedAuth); err != nil {
		t.Fatalf("query stored auth: %v", err)
	}
	resp := callHy2Auth(t, "", `{"addr":"1.2.3.4:5000","auth":`+jsonString(t, storedAuth)+`,"tx":0}`)
	if !resp.OK || resp.ID != "newuserone" {
		t.Fatalf("expected newly created share to pass Hysteria2 auth, got %+v", resp)
	}
}

func jsonString(t *testing.T, s string) string {
	t.Helper()
	b, err := json.Marshal(s)
	if err != nil {
		t.Fatalf("marshal string: %v", err)
	}
	return string(b)
}
