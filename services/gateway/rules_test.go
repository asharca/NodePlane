package gateway

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseAndFormatRuleLine(t *testing.T) {
	r := ParseRuleLine("DOMAIN,www.workbuddy.ai, 国外")
	if r.Type != "DOMAIN" || r.Payload != "www.workbuddy.ai" || r.Proxy != "国外" {
		t.Fatalf("unexpected parse result: %+v", r)
	}
	line, err := FormatRuleLine(r)
	if err != nil {
		t.Fatalf("FormatRuleLine failed: %v", err)
	}
	if line != "DOMAIN,www.workbuddy.ai,国外" {
		t.Fatalf("unexpected formatted line: %q", line)
	}

	cidr := ParseRuleLine("IP-CIDR,34.8.0.0/16,Claude,no-resolve")
	if cidr.Type != "IP-CIDR" || cidr.Payload != "34.8.0.0/16" || cidr.Proxy != "Claude" || cidr.Options != "no-resolve" {
		t.Fatalf("unexpected CIDR parse: %+v", cidr)
	}
	if formatted, err := FormatRuleLine(cidr); err != nil || formatted != "IP-CIDR,34.8.0.0/16,Claude,no-resolve" {
		t.Fatalf("unexpected CIDR format (%q, %v)", formatted, err)
	}

	badCIDR := EditableRule{Type: "IP-CIDR", Payload: "not-a-cidr", Proxy: "国外"}
	if _, err := FormatRuleLine(badCIDR); err == nil {
		t.Fatal("expected invalid CIDR to fail")
	}

	match := ParseRuleLine("MATCH,国外")
	if match.Type != "MATCH" || match.Proxy != "国外" {
		t.Fatalf("unexpected MATCH parse: %+v", match)
	}
	if formatted, err := FormatRuleLine(match); err != nil || formatted != "MATCH,国外" {
		t.Fatalf("unexpected MATCH format (%q, %v)", formatted, err)
	}

	if _, err := FormatRuleLine(EditableRule{Type: "DOMAIN", Payload: "a.com\nEvil", Proxy: "国外"}); err == nil {
		t.Fatal("expected newline injection to fail")
	}
}

func TestValidateRuleForClaudeGuard(t *testing.T) {
	cfg := testCfg()

	if err := ValidateRuleForClaudeGuard(cfg, EditableRule{
		Type:    "DOMAIN-SUFFIX",
		Payload: "example.com",
		Proxy:   "住宅IP",
	}); err == nil {
		t.Fatal("rule targeting 住宅IP directly must be rejected")
	}

	if err := ValidateRuleForClaudeGuard(cfg, EditableRule{
		Type:    "DOMAIN-SUFFIX",
		Payload: "example.com",
		Proxy:   "🏠静态住宅ip",
	}); err == nil {
		t.Fatal("rule targeting static residential proxy directly must be rejected")
	}

	if err := ValidateRuleForClaudeGuard(cfg, EditableRule{
		Type:    "DOMAIN-SUFFIX",
		Payload: "claude.ai",
		Proxy:   "国外",
	}); err == nil {
		t.Fatal("rerouting claude.ai away from Claude must be rejected")
	}

	if err := ValidateRuleForClaudeGuard(cfg, EditableRule{
		Type:    "DOMAIN-SUFFIX",
		Payload: "anthropic.com",
		Proxy:   "Claude",
	}); err != nil {
		t.Fatalf("claude rule pointing to Claude should be allowed: %v", err)
	}

	if err := ValidateRuleDisableForClaudeGuard(cfg, MihomoRule{
		Type:    "DomainSuffix",
		Payload: "claude.ai",
		Proxy:   "Claude",
	}, true); err == nil {
		t.Fatal("disabling core claude.ai rule must be rejected")
	}

	if err := ValidateRuleDisableForClaudeGuard(cfg, MihomoRule{
		Type:    "DomainSuffix",
		Payload: "claude.ai",
		Proxy:   "Claude",
	}, false); err != nil {
		t.Fatalf("enabling core claude rule should be allowed: %v", err)
	}
}

func TestApplyConfigRulesPreservesYAMLAndRollsBackOnReloadFailure(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.yaml")

	original := `# Top comment
mixed-port: 7893
proxy-providers:
  Rhzy:
    type: http
rules:
  - DOMAIN-SUFFIX,claude.ai,Claude
  - RULE-SET,GPT / Domain,GPT
  - MATCH,国外
rule-anchor:
  domain: &domain_anchor
    type: http
    interval: 86400
rule-providers:
  GPT / Domain:
    <<: *domain_anchor
    url: https://example.com/gpt.mrs
`
	if err := os.WriteFile(cfgPath, []byte(original), 0o644); err != nil {
		t.Fatal(err)
	}

	updated := []EditableRule{
		{Type: "DOMAIN", Payload: "api.example.com", Proxy: "DIRECT"},
		{Type: "DOMAIN-SUFFIX", Payload: "claude.ai", Proxy: "Claude"},
		{Type: "RULE-SET", Payload: "GPT / Domain", Proxy: "GPT"},
		{Type: "MATCH", Proxy: "国外"},
	}

	// Simulate reload failure -> must roll back to original bytes.
	err := ApplyConfigRules(context.Background(), cfgPath, updated, func(context.Context) error {
		return errors.New("simulated reload failure")
	})
	if err == nil {
		t.Fatal("expected error when reload fails")
	}
	afterRollback, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(afterRollback) != original {
		t.Fatalf("expected file to roll back to original, got:\n%s", string(afterRollback))
	}

	// Simulate successful reload.
	if err := ApplyConfigRules(context.Background(), cfgPath, updated, func(context.Context) error {
		return nil
	}); err != nil {
		t.Fatalf("ApplyConfigRules failed: %v", err)
	}

	gotBytes, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	got := string(gotBytes)
	for _, mustKeep := range []string{"mixed-port: 7893", "rule-anchor:", "domain_anchor", "api.example.com,DIRECT"} {
		if !strings.Contains(got, mustKeep) {
			t.Fatalf("expected %q to be preserved/present in updated YAML:\n%s", mustKeep, got)
		}
	}

	rules, err := ReadConfigRules(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(rules) != 4 || rules[0].Payload != "api.example.com" || rules[3].Type != "MATCH" {
		t.Fatalf("unexpected parsed rules after save: %+v", rules)
	}

	if _, err := os.Stat(cfgPath + ".bak-nodeplane"); err != nil {
		t.Fatalf("expected backup file to exist: %v", err)
	}
}

func TestMatchConnectionForRule(t *testing.T) {
	conn := MihomoConnection{
		ID: "c1",
		Metadata: MihomoConnectionMetadata{
			Host:          "api.openai.com",
			DestinationIP: "104.18.7.192",
			SourceIP:      "10.0.10.50",
		},
	}
	if !MatchConnectionForRule(conn, EditableRule{Type: "DOMAIN-SUFFIX", Payload: "openai.com"}) {
		t.Fatal("expected DOMAIN-SUFFIX openai.com to match api.openai.com")
	}
	if !MatchConnectionForRule(conn, EditableRule{Type: "IP-CIDR", Payload: "104.18.0.0/16"}) {
		t.Fatal("expected IP-CIDR 104.18.0.0/16 to match 104.18.7.192")
	}
	if MatchConnectionForRule(conn, EditableRule{Type: "DOMAIN", Payload: "openai.com"}) {
		t.Fatal("exact DOMAIN openai.com must not match api.openai.com")
	}
}
