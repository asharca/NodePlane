package gateway

import (
	"fmt"
	"slices"
	"sort"
	"strings"

	"encore.dev/beta/errs"
)

// GatewayConfig stores Mihomo integration, Claude isolation guard, and collector settings.
type GatewayConfig struct {
	MihomoAPIURL          string   `json:"mihomo_api_url"`
	HasSecret             bool     `json:"has_secret"`
	AutoRefreshAfterCheck bool     `json:"auto_refresh_after_check"`
	AutoRefreshProviders  []string `json:"auto_refresh_providers"`
	ClaudeGuardEnabled    bool     `json:"claude_guard_enabled"`
	ClaudeGroupName       string   `json:"claude_group_name"`
	ResidentialGroupName  string   `json:"residential_group_name"`
	ResidentialProxyNames []string `json:"residential_proxy_names"`
	CelerityPanelURL      string   `json:"celerity_panel_url"`
	TrafficRetentionDays  int      `json:"traffic_retention_days"`
	ConfigEditable        bool     `json:"config_editable"`
	ConfigPath            string   `json:"config_path"`
}

func isResidentialProxy(cfg GatewayConfig, name string) bool {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return false
	}
	if trimmed == strings.TrimSpace(cfg.ResidentialGroupName) {
		return true
	}
	for _, r := range cfg.ResidentialProxyNames {
		if strings.TrimSpace(r) == trimmed {
			return true
		}
	}
	return false
}

// ValidateProxySelection enforces bidirectional residential isolation for Claude:
//   - Claude group may ONLY select configured residential proxies.
//   - All other business groups may NOT select residential proxies.
func ValidateProxySelection(cfg GatewayConfig, groupName, targetProxy string) error {
	if !cfg.ClaudeGuardEnabled {
		return nil
	}
	group := strings.TrimSpace(groupName)
	target := strings.TrimSpace(targetProxy)
	claudeGroup := strings.TrimSpace(cfg.ClaudeGroupName)
	resGroup := strings.TrimSpace(cfg.ResidentialGroupName)

	if group == claudeGroup {
		if !isResidentialProxy(cfg, target) {
			return errs.B().Code(errs.InvalidArgument).Msg(
				fmt.Sprintf("Claude 策略组受住宅隔离保护，禁止切换到非住宅节点 %q", target),
			).Err()
		}
		return nil
	}

	if group != resGroup && group != "GLOBAL" && isResidentialProxy(cfg, target) {
		return errs.B().Code(errs.InvalidArgument).Msg(
			fmt.Sprintf("住宅节点 %q 仅限 %s 策略组使用，禁止 %s 选用", target, claudeGroup, group),
		).Err()
	}

	return nil
}

// ClaudeAuditResult reports live compliance of Mihomo's proxy groups against
// the bidirectional Claude residential isolation policy.
type ClaudeAuditResult struct {
	Compliant        bool     `json:"compliant"`
	ClaudeGroupFound bool     `json:"claude_group_found"`
	ClaudeExit       string   `json:"claude_exit"`
	ResidentialAlive bool     `json:"residential_alive"`
	RelayGroupNow    string   `json:"relay_group_now"`
	Issues           []string `json:"issues"`
}

// AuditMihomoCompliance inspects live Mihomo /proxies data and flags any
// violation of Claude-only residential isolation.
func AuditMihomoCompliance(cfg GatewayConfig, proxies map[string]MihomoProxy) ClaudeAuditResult {
	res := ClaudeAuditResult{
		Issues: []string{},
	}

	claudeGroupName := strings.TrimSpace(cfg.ClaudeGroupName)
	resGroupName := strings.TrimSpace(cfg.ResidentialGroupName)

	claudeGroup, ok := proxies[claudeGroupName]
	if !ok {
		res.Issues = append(res.Issues, fmt.Sprintf("未在 Mihomo 中找到 %s 策略组", claudeGroupName))
	} else {
		res.ClaudeGroupFound = true
		res.ClaudeExit = claudeGroup.Now
		if len(claudeGroup.All) == 0 {
			res.Issues = append(res.Issues, fmt.Sprintf("%s 策略组没有可用候选节点", claudeGroupName))
		}
		for _, candidate := range claudeGroup.All {
			if !isResidentialProxy(cfg, candidate) {
				res.Issues = append(res.Issues, fmt.Sprintf("%s 策略组包含非住宅候选项: %s", claudeGroupName, candidate))
			}
		}
		if claudeGroup.Now == "" || !isResidentialProxy(cfg, claudeGroup.Now) {
			res.Issues = append(res.Issues, fmt.Sprintf("%s 当前出站不是住宅节点: %q", claudeGroupName, claudeGroup.Now))
		}
	}

	if resGroup, ok := proxies[resGroupName]; ok {
		res.ResidentialAlive = resGroup.Alive
		if !resGroup.Alive {
			res.Issues = append(res.Issues, fmt.Sprintf("%s 住宅出口当前不可用", resGroupName))
		}
		for _, candidate := range resGroup.All {
			if !isResidentialProxy(cfg, candidate) {
				res.Issues = append(res.Issues, fmt.Sprintf("%s 包含非住宅候选项: %s", resGroupName, candidate))
			}
		}
	} else {
		res.Issues = append(res.Issues, fmt.Sprintf("未找到住宅出口组 %s", resGroupName))
	}

	if relayGroup, ok := proxies["住宅前置节点-故转"]; ok {
		res.RelayGroupNow = relayGroup.Now
		if !relayGroup.Alive || relayGroup.Now == "" {
			res.Issues = append(res.Issues, "住宅前置节点-故转 当前无可用前置节点")
		}
	}

	groupNames := make([]string, 0, len(proxies))
	for name := range proxies {
		groupNames = append(groupNames, name)
	}
	sort.Strings(groupNames)

	for _, name := range groupNames {
		if name == claudeGroupName || name == resGroupName || name == "GLOBAL" {
			continue
		}
		p := proxies[name]
		if len(p.All) == 0 {
			continue
		}
		if isResidentialProxy(cfg, p.Now) {
			res.Issues = append(res.Issues, fmt.Sprintf("非 Claude 策略组 %s 当前正使用住宅节点 %s", name, p.Now))
		}
		for _, candidate := range p.All {
			if isResidentialProxy(cfg, candidate) {
				if !slices.Contains(res.Issues, fmt.Sprintf("非 Claude 策略组 %s 候选列表中包含住宅节点 %s", name, candidate)) {
					res.Issues = append(res.Issues, fmt.Sprintf("非 Claude 策略组 %s 候选列表中包含住宅节点 %s", name, candidate))
				}
			}
		}
	}

	res.Compliant = len(res.Issues) == 0
	return res
}
