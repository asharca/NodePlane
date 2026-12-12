package checker

import (
	"context"
	"encoding/json"
	"testing"
)

// evalDefault looks up a seeded default rule by key and runs it through the real
// engine against a mock HTTP client keyed by request URL.
func evalDefault(t *testing.T, key string, byURL map[string]mockResp) PlatformOutcome {
	t.Helper()
	var dr defaultRule
	found := false
	for _, d := range defaultRules {
		if d.key == key {
			dr = d
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("no default rule for key %q", key)
	}
	defJSON, _ := json.Marshal(dr.def)
	rule := &PlatformRule{RuleType: dr.ruleType, Key: dr.key, Enabled: true, Definition: defJSON}
	out, err := runRule(context.Background(), mockClient(byURL), rule, nil)
	if err != nil {
		t.Fatalf("%s error: %v", key, err)
	}
	return out
}

func TestDefaultRule_ClaudeBlocklistAndWAF(t *testing.T) {
	// loc=US + login 200 → unlocked
	out := evalDefault(t, "claude", map[string]mockResp{
		"https://claude.ai/cdn-cgi/trace": {status: 200, body: "fl=AAA\nloc=US\n"},
		"https://claude.ai/login":         {status: 200, body: "<html>Sign in to Claude</html>"},
	})
	if !out.Unlocked || out.Region != "US" {
		t.Fatalf("US clean: got %+v", out)
	}
	// loc=US + Cloudflare 403 / challenge → Blocked (no longer false positive)
	out = evalDefault(t, "claude", map[string]mockResp{
		"https://claude.ai/cdn-cgi/trace": {status: 200, body: "fl=AAA\nloc=US\n"},
		"https://claude.ai/login":         {status: 403, body: "Just a moment..."},
	})
	if out.Unlocked || out.Status != "Blocked" || out.Region != "US" {
		t.Fatalf("US WAF blocked: got %+v", out)
	}
	// loc=CN → blocked
	out = evalDefault(t, "claude", map[string]mockResp{
		"https://claude.ai/cdn-cgi/trace": {status: 200, body: "loc=CN\n"},
	})
	if out.Unlocked || out.Status != "No" || out.Region != "CN" {
		t.Fatalf("CN: got %+v", out)
	}
}

func TestDefaultRule_NetflixOriginalsNotShortCircuitedByFastCom(t *testing.T) {
	out := evalDefault(t, "netflix", map[string]mockResp{
		"https://www.netflix.com/title/81280792": {status: 404, body: ""},
		"https://www.netflix.com/title/70143836": {status: 404, body: ""},
		"https://www.netflix.com/title/80018499": {status: 200, body: "ok"},
	})
	if out.Unlocked || out.Status != "Originals Only" {
		t.Fatalf("originals-only node must not be marked unlocked, got %+v", out)
	}
}

func TestDefaultRule_TikTokBlocksRestrictedRegions(t *testing.T) {
	out := evalDefault(t, "tiktok", map[string]mockResp{
		"https://www.tiktok.com/cdn-cgi/trace": {status: 200, body: "loc=HK\n"},
	})
	if out.Unlocked || out.Status != "No" || out.Region != "HK" {
		t.Fatalf("HK must be blocked for TikTok, got %+v", out)
	}
}
func TestDefaultRule_BilibiliCN(t *testing.T) {
	out := evalDefault(t, "bilibili_cn", map[string]mockResp{
		"https://api.bilibili.com/pgc/player/web/playurl?avid=82846771&qn=0&type=&otype=json&ep_id=307247&fourk=1&fnver=0&fnval=16&module=bangumi": {status: 200, body: `{"code":0}`},
	})
	if !out.Unlocked || out.Status != "Yes" {
		t.Fatalf("got %+v", out)
	}
}

func TestDefaultRule_SpotifyBlocked(t *testing.T) {
	out := evalDefault(t, "spotify", map[string]mockResp{
		"https://www.spotify.com/api/content/v1/country-selector?platform=web&format=json": {status: 403, body: ""},
	})
	if out.Unlocked || out.Status != "No" {
		t.Fatalf("got %+v", out)
	}
}

func TestDefaultRule_OpenAIStrictChecks(t *testing.T) {
	// Healthy US node: trace=US, compliance=200, api/v1/models=401 -> unlocked.
	out := evalDefault(t, "openai", map[string]mockResp{
		"https://chat.openai.com/cdn-cgi/trace":                  {status: 200, body: "loc=US\n"},
		"https://api.openai.com/compliance/cookie_requirements":  {status: 200, body: `{}`},
		"https://api.openai.com/v1/models":                       {status: 401, body: `{"error":{"code":"invalid_api_key"}}`},
	})
	if !out.Unlocked || out.Status != "Yes" || out.Region != "US" {
		t.Fatalf("healthy US: got %+v", out)
	}

	// Blocked compliance endpoint (403) must NOT be treated as unlocked.
	out = evalDefault(t, "openai", map[string]mockResp{
		"https://chat.openai.com/cdn-cgi/trace":                 {status: 200, body: "loc=US\n"},
		"https://api.openai.com/compliance/cookie_requirements": {status: 403, body: "Attention Required"},
	})
	if out.Unlocked || out.Status != "Blocked" {
		t.Fatalf("403 compliance: got %+v", out)
	}

	// API endpoint returning 403 must be rejected even if compliance passed.
	out = evalDefault(t, "openai", map[string]mockResp{
		"https://chat.openai.com/cdn-cgi/trace":                 {status: 200, body: "loc=JP\n"},
		"https://api.openai.com/compliance/cookie_requirements": {status: 200, body: `{}`},
		"https://api.openai.com/v1/models":                      {status: 403, body: "forbidden"},
	})
	if out.Unlocked || out.Status != "API Blocked" {
		t.Fatalf("403 api: got %+v", out)
	}

	// Blocked region from trace (HK) must be rejected immediately.
	out = evalDefault(t, "openai", map[string]mockResp{
		"https://chat.openai.com/cdn-cgi/trace": {status: 200, body: "loc=HK\n"},
	})
	if out.Unlocked || out.Region != "HK" {
		t.Fatalf("HK trace: got %+v", out)
	}
}

func TestDefaultRule_GeminiCaptchaDetection(t *testing.T) {
	// Clean US node on gemini.google.com + generativelanguage API -> unlocked.
	out := evalDefault(t, "gemini", map[string]mockResp{
		"https://gemini.google.com":                                           {status: 200, body: `foo,2,1,200,"USA"bar`},
		"https://generativelanguage.googleapis.com/v1beta/models?key=invalid": {status: 400, body: `{"error":{"code":400,"message":"API key not valid.","status":"INVALID_ARGUMENT"}}`},
	})
	if !out.Unlocked || out.Status != "Yes" || out.Region != "USA" {
		t.Fatalf("clean USA: got %+v", out)
	}

	// Web returns USA, but generativelanguage API rejects region -> rejected.
	out = evalDefault(t, "gemini", map[string]mockResp{
		"https://gemini.google.com":                                           {status: 200, body: `foo,2,1,200,"USA"bar`},
		"https://generativelanguage.googleapis.com/v1beta/models?key=invalid": {status: 400, body: `{"error":{"code":400,"message":"User location is not supported for the API use.","status":"FAILED_PRECONDITION"}}`},
	})
	if out.Unlocked || out.Status != "No (API)" {
		t.Fatalf("API region-blocked gemini should be rejected, got %+v", out)
	}

	// Direct Gemini unusual traffic / captcha page -> rejected.
	out = evalDefault(t, "gemini", map[string]mockResp{
		"https://gemini.google.com": {status: 429, body: `Our systems have detected unusual traffic from your computer network.`},
	})
	if out.Unlocked || out.Status != "Captcha" {
		t.Fatalf("direct captcha: got %+v", out)
	}

	// Blocked region (HKG) -> rejected.
	out = evalDefault(t, "gemini", map[string]mockResp{
		"https://gemini.google.com": {status: 200, body: `foo,2,1,200,"HKG"bar`},
	})
	if out.Unlocked || out.Status != "No" || out.Region != "HKG" {
		t.Fatalf("HKG blocked: got %+v", out)
	}
}

func TestDefaultRules_AllFifteenPresent(t *testing.T) {
	want := []string{"netflix", "youtube", "youtube_premium", "openai", "chatgpt_ios",
		"claude", "gemini", "grok", "disney", "tiktok",
		"bilibili_cn", "bilibili_hkmctw", "bahamut", "spotify", "prime_video"}
	have := map[string]bool{}
	for _, d := range defaultRules {
		have[d.key] = true
	}
	for _, k := range want {
		if !have[k] {
			t.Fatalf("missing default rule %q", k)
		}
	}
	if len(defaultRules) != len(want) {
		t.Fatalf("expected %d default rules, got %d", len(want), len(defaultRules))
	}
}
