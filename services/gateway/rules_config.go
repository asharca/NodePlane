package gateway

import (
	"bytes"
	"context"
	"fmt"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"

	"encore.dev/beta/errs"
	"gopkg.in/yaml.v3"
)

var rulesConfigMu sync.Mutex

// EditableRule represents a single Mihomo routing rule from config.yaml.
type EditableRule struct {
	Raw     string `json:"raw"`
	Type    string `json:"type"`
	Payload string `json:"payload"`
	Proxy   string `json:"proxy"`
	Options string `json:"options"`
}

func mihomoConfigPath() string {
	return strings.TrimSpace(os.Getenv("MIHOMO_CONFIG_PATH"))
}

func isConfigEditable() bool {
	p := mihomoConfigPath()
	if p == "" {
		return false
	}
	info, err := os.Stat(p)
	if err != nil || info.IsDir() {
		return false
	}
	f, err := os.OpenFile(p, os.O_RDWR, 0)
	if err != nil {
		return false
	}
	_ = f.Close()
	return true
}

var supportedStandardRuleTypes = []string{
	"DOMAIN",
	"DOMAIN-SUFFIX",
	"DOMAIN-KEYWORD",
	"DOMAIN-REGEX",
	"GEOSITE",
	"GEOIP",
	"IP-CIDR",
	"IP-CIDR6",
	"SRC-IP-CIDR",
	"IP-ASN",
	"SRC-PORT",
	"DST-PORT",
	"PROCESS-NAME",
	"PROCESS-PATH",
	"RULE-SET",
	"MATCH",
}

func normalizeRuleTypeName(t string) string {
	upper := strings.ToUpper(strings.TrimSpace(t))
	switch upper {
	case "DOMAINSUFFIX":
		return "DOMAIN-SUFFIX"
	case "DOMAINKEYWORD":
		return "DOMAIN-KEYWORD"
	case "DOMAINREGEX":
		return "DOMAIN-REGEX"
	case "IPCIDR":
		return "IP-CIDR"
	case "IPCIDR6":
		return "IP-CIDR6"
	case "SRCIPCIDR":
		return "SRC-IP-CIDR"
	case "IPASN":
		return "IP-ASN"
	case "SRCPORT":
		return "SRC-PORT"
	case "DSTPORT":
		return "DST-PORT"
	case "PROCESSNAME", "PROCESS":
		return "PROCESS-NAME"
	case "PROCESSPATH":
		return "PROCESS-PATH"
	case "RULESET":
		return "RULE-SET"
	default:
		return upper
	}
}

func isCompoundRuleType(t string) bool {
	switch strings.ToUpper(strings.TrimSpace(t)) {
	case "AND", "OR", "NOT", "SUB-RULE":
		return true
	default:
		return false
	}
}

// ParseRuleLine parses a YAML rule string such as "DOMAIN-SUFFIX,claude.ai,Claude"
// or "IP-CIDR,34.8.0.0/16,Claude,no-resolve" into an EditableRule.
func ParseRuleLine(raw string) EditableRule {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return EditableRule{Raw: ""}
	}

	parts := strings.Split(trimmed, ",")
	for i := range parts {
		parts[i] = strings.TrimSpace(parts[i])
	}

	ruleType := strings.ToUpper(parts[0])
	if isCompoundRuleType(ruleType) || !slices.Contains(supportedStandardRuleTypes, ruleType) {
		proxy := ""
		if len(parts) >= 2 && isCompoundRuleType(ruleType) {
			proxy = parts[len(parts)-1]
		}
		return EditableRule{
			Raw:   trimmed,
			Type:  "RAW",
			Proxy: proxy,
		}
	}

	if ruleType == "MATCH" {
		proxy := ""
		if len(parts) >= 2 {
			proxy = parts[1]
		}
		return EditableRule{
			Raw:   trimmed,
			Type:  "MATCH",
			Proxy: proxy,
		}
	}

	payload := ""
	proxy := ""
	options := ""
	if len(parts) >= 2 {
		payload = parts[1]
	}
	if len(parts) >= 3 {
		proxy = parts[2]
	}
	if len(parts) >= 4 {
		options = strings.Join(parts[3:], ",")
	}
	return EditableRule{
		Raw:     trimmed,
		Type:    ruleType,
		Payload: payload,
		Proxy:   proxy,
		Options: options,
	}
}

func containsNewlineOrControl(s string) bool {
	return strings.ContainsAny(s, "\r\n\x00")
}

// FormatRuleLine validates an EditableRule and formats it into a canonical Mihomo rule line.
func FormatRuleLine(r EditableRule) (string, error) {
	ruleType := normalizeRuleTypeName(r.Type)
	if ruleType == "" && strings.TrimSpace(r.Raw) != "" {
		parsed := ParseRuleLine(r.Raw)
		if parsed.Type != "" && parsed.Type != "RAW" {
			return FormatRuleLine(parsed)
		}
		ruleType = "RAW"
	}

	if ruleType == "RAW" || isCompoundRuleType(ruleType) {
		raw := strings.TrimSpace(r.Raw)
		if raw == "" {
			return "", fmt.Errorf("RAW 规则内容不能为空")
		}
		if containsNewlineOrControl(raw) {
			return "", fmt.Errorf("规则不能包含换行符")
		}
		return raw, nil
	}

	if !slices.Contains(supportedStandardRuleTypes, ruleType) {
		return "", fmt.Errorf("不支持的规则类型: %s", r.Type)
	}

	proxy := strings.TrimSpace(r.Proxy)
	payload := strings.TrimSpace(r.Payload)
	options := strings.TrimSpace(r.Options)

	for _, field := range []string{proxy, payload, options} {
		if containsNewlineOrControl(field) {
			return "", fmt.Errorf("规则字段不能包含换行符")
		}
	}

	if proxy == "" {
		return "", fmt.Errorf("目标策略组不能为空")
	}

	if ruleType == "MATCH" {
		return "MATCH," + proxy, nil
	}

	if payload == "" {
		return "", fmt.Errorf("规则 %s 的匹配条件不能为空", ruleType)
	}
	if strings.Contains(payload, ",") || strings.Contains(proxy, ",") {
		return "", fmt.Errorf("规则条件或目标策略组不能包含逗号")
	}

	switch ruleType {
	case "IP-CIDR", "IP-CIDR6", "SRC-IP-CIDR":
		if _, err := netip.ParsePrefix(payload); err != nil {
			return "", fmt.Errorf("无效的 CIDR 地址 %q: %v", payload, err)
		}
	}

	parts := []string{ruleType, payload, proxy}
	if options != "" {
		optParts := strings.Split(options, ",")
		cleanOpts := make([]string, 0, len(optParts))
		for _, opt := range optParts {
			o := strings.TrimSpace(opt)
			if o != "" {
				cleanOpts = append(cleanOpts, o)
			}
		}
		if len(cleanOpts) > 0 {
			parts = append(parts, strings.Join(cleanOpts, ","))
		}
	}
	return strings.Join(parts, ","), nil
}

func isClaudeDomainOrKeyword(payload string) bool {
	low := strings.ToLower(strings.TrimSpace(payload))
	return strings.Contains(low, "claude") || strings.Contains(low, "anthropic")
}

// ValidateRuleForClaudeGuard enforces bidirectional residential isolation on Mihomo routing rules:
//  1. No routing rule may target a protected residential proxy/group directly.
//  2. Claude/Anthropic payloads must stay routed to Claude (or DIRECT/REJECT), never ordinary proxy groups.
func ValidateRuleForClaudeGuard(cfg GatewayConfig, r EditableRule) error {
	if !cfg.ClaudeGuardEnabled {
		return nil
	}
	normalized := r
	if parsed := ParseRuleLine(r.Raw); normalized.Type == "" || normalized.Type == "RAW" {
		if parsed.Proxy != "" {
			normalized.Proxy = parsed.Proxy
		}
		if parsed.Payload != "" {
			normalized.Payload = parsed.Payload
		}
	}
	proxy := strings.TrimSpace(normalized.Proxy)
	claudeGroup := strings.TrimSpace(cfg.ClaudeGroupName)

	if isResidentialProxy(cfg, proxy) {
		return errs.B().Code(errs.InvalidArgument).Msg(
			fmt.Sprintf("禁止在分流规则中直接指向住宅节点/组 %q（住宅出口仅限 %s 策略组使用）", proxy, claudeGroup),
		).Err()
	}

	if isClaudeDomainOrKeyword(normalized.Payload) {
		if proxy != claudeGroup && !strings.EqualFold(proxy, "DIRECT") && !strings.EqualFold(proxy, "REJECT") {
			return errs.B().Code(errs.InvalidArgument).Msg(
				fmt.Sprintf("涉及 Claude/Anthropic 的规则 %q 只能指向 %s（不可改道至 %q）", normalized.Payload, claudeGroup, proxy),
			).Err()
		}
	}

	return nil
}

// ValidateRuleDisableForClaudeGuard prevents disabling core Claude routing rules.
func ValidateRuleDisableForClaudeGuard(cfg GatewayConfig, r MihomoRule, disabled bool) error {
	if !cfg.ClaudeGuardEnabled || !disabled {
		return nil
	}
	claudeGroup := strings.TrimSpace(cfg.ClaudeGroupName)
	if strings.TrimSpace(r.Proxy) == claudeGroup && isClaudeDomainOrKeyword(r.Payload) {
		return errs.B().Code(errs.InvalidArgument).Msg(
			fmt.Sprintf("受 Claude 住宅隔离保护，禁止实时禁用规则 %q（防止 Claude 流量泄露至默认国外组）", r.Payload),
		).Err()
	}
	return nil
}

func findRulesValueNode(doc *yaml.Node) (*yaml.Node, error) {
	if doc == nil || len(doc.Content) == 0 {
		return nil, fmt.Errorf("YAML 文档为空")
	}
	root := doc.Content[0]
	if root.Kind != yaml.MappingNode {
		return nil, fmt.Errorf("YAML 根节点不是 mapping")
	}
	for i := 0; i+1 < len(root.Content); i += 2 {
		if root.Content[i].Value == "rules" {
			val := root.Content[i+1]
			if val.Kind != yaml.SequenceNode {
				return nil, fmt.Errorf("rules 节点不是序列")
			}
			return val, nil
		}
	}
	return nil, fmt.Errorf("未找到顶层 rules 配置段")
}

// ReadConfigRules parses all rules from the Mihomo YAML config file.
func ReadConfigRules(path string) ([]EditableRule, error) {
	rawBytes, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var doc yaml.Node
	if err := yaml.Unmarshal(rawBytes, &doc); err != nil {
		return nil, err
	}
	rulesNode, err := findRulesValueNode(&doc)
	if err != nil {
		return nil, err
	}
	out := make([]EditableRule, 0, len(rulesNode.Content))
	for _, item := range rulesNode.Content {
		if item.Kind != yaml.ScalarNode {
			continue
		}
		out = append(out, ParseRuleLine(item.Value))
	}
	return out, nil
}

func writeFileAtomicPreserveOwner(path string, data []byte, uid, gid int, hasOwner bool) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".config.yaml.tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(0o644); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if hasOwner {
		_ = os.Chown(tmpPath, uid, gid)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}

// ApplyConfigRules atomically replaces the top-level rules list in Mihomo config.yaml,
// creates a .bak-nodeplane backup, triggers hot-reload via reloadFn, and automatically
// rolls back the file if Mihomo rejects the reloaded configuration.
func ApplyConfigRules(ctx context.Context, path string, rules []EditableRule, reloadFn func(context.Context) error) error {
	if path == "" {
		return fmt.Errorf("未配置 MIHOMO_CONFIG_PATH")
	}
	formattedLines := make([]string, 0, len(rules))
	matchCount := 0
	for i, r := range rules {
		line, err := FormatRuleLine(r)
		if err != nil {
			return fmt.Errorf("第 %d 条规则无效: %w", i+1, err)
		}
		parsed := ParseRuleLine(line)
		if parsed.Type == "MATCH" {
			matchCount++
			if i != len(rules)-1 {
				return fmt.Errorf("MATCH 规则只能位于规则列表最后一行（当前在第 %d 行）", i+1)
			}
		}
		formattedLines = append(formattedLines, line)
	}
	if matchCount > 1 {
		return fmt.Errorf("只能存在一条 MATCH 兜底规则")
	}

	rulesConfigMu.Lock()
	defer rulesConfigMu.Unlock()

	origBytes, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("读取配置文件失败: %w", err)
	}
	origInfo, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("读取文件信息失败: %w", err)
	}

	var origUID, origGID int
	var hasOwner bool
	if st, ok := origInfo.Sys().(*syscall.Stat_t); ok {
		origUID = int(st.Uid)
		origGID = int(st.Gid)
		hasOwner = true
	}

	var doc yaml.Node
	if err := yaml.Unmarshal(origBytes, &doc); err != nil {
		return fmt.Errorf("解析原配置文件失败: %w", err)
	}
	rulesNode, err := findRulesValueNode(&doc)
	if err != nil {
		return err
	}

	newNodes := make([]*yaml.Node, 0, len(formattedLines))
	for _, line := range formattedLines {
		newNodes = append(newNodes, &yaml.Node{
			Kind:  yaml.ScalarNode,
			Tag:   "!!str",
			Value: line,
		})
	}
	rulesNode.Style = 0
	rulesNode.Content = newNodes

	var buf bytes.Buffer
	enc := yaml.NewEncoder(&buf)
	enc.SetIndent(2)
	if err := enc.Encode(&doc); err != nil {
		_ = enc.Close()
		return fmt.Errorf("序列化 YAML 失败: %w", err)
	}
	_ = enc.Close()
	newBytes := buf.Bytes()

	// Sanity check re-parse before touching disk.
	var checkDoc yaml.Node
	if err := yaml.Unmarshal(newBytes, &checkDoc); err != nil {
		return fmt.Errorf("生成的 YAML 校验失败: %w", err)
	}

	if err := os.WriteFile(path+".bak-nodeplane", origBytes, 0o644); err != nil {
		return fmt.Errorf("写入备份文件失败: %w", err)
	}
	if err := writeFileAtomicPreserveOwner(path, newBytes, origUID, origGID, hasOwner); err != nil {
		return fmt.Errorf("原子写入配置文件失败: %w", err)
	}

	if reloadFn != nil {
		if err := reloadFn(ctx); err != nil {
			_ = writeFileAtomicPreserveOwner(path, origBytes, origUID, origGID, hasOwner)
			return fmt.Errorf("Mihomo 热重载失败，已自动回滚配置: %w", err)
		}
	}
	return nil
}

// MatchConnectionForRule returns true if an active connection matches the rule's
// domain/keyword/CIDR condition so old connections can be closed cleanly after rule edits.
func MatchConnectionForRule(conn MihomoConnection, rule EditableRule) bool {
	ruleType := normalizeRuleTypeName(rule.Type)
	payload := strings.TrimSpace(rule.Payload)
	if payload == "" {
		return false
	}

	host := strings.ToLower(strings.TrimSpace(conn.Metadata.Host))
	lowPayload := strings.ToLower(payload)

	switch ruleType {
	case "DOMAIN":
		return host != "" && host == lowPayload
	case "DOMAIN-SUFFIX":
		if host == "" {
			return false
		}
		suffix := strings.TrimPrefix(lowPayload, ".")
		return host == suffix || strings.HasSuffix(host, "."+suffix)
	case "DOMAIN-KEYWORD":
		return host != "" && strings.Contains(host, lowPayload)
	case "IP-CIDR", "IP-CIDR6":
		prefix, err := netip.ParsePrefix(payload)
		if err != nil {
			return false
		}
		addr, err := netip.ParseAddr(strings.TrimSpace(conn.Metadata.DestinationIP))
		return err == nil && prefix.Contains(addr)
	case "SRC-IP-CIDR":
		prefix, err := netip.ParsePrefix(payload)
		if err != nil {
			return false
		}
		addr, err := netip.ParseAddr(strings.TrimSpace(conn.Metadata.SourceIP))
		return err == nil && prefix.Contains(addr)
	default:
		return false
	}
}
