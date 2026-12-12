package gateway

import (
	"context"
	"fmt"
	"slices"
	"sort"
	"strings"

	"encore.dev/beta/errs"
	"encore.dev/rlog"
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

func isFailClosedReject(name string) bool {
	switch strings.ToUpper(strings.TrimSpace(name)) {
	case "REJECT", "REJECT-DROP", "拒绝":
		return true
	default:
		return false
	}
}

func isResidentialAllowedGroup(cfg GatewayConfig, groupName string) bool {
	group := strings.TrimSpace(groupName)
	if group == "" {
		return false
	}
	if group == strings.TrimSpace(cfg.ClaudeGroupName) || group == strings.TrimSpace(cfg.ResidentialGroupName) {
		return true
	}
	switch group {
	case "Google AI", "Google-AI-固定", "Google-AI-故转", "Google-AI-美区", "Google-AI-其他纯净",
		"AI-其他", "AI-智选", "AI-洁净-智选", "AI-故转", "GPT", "Grok":
		return true
	default:
		return false
	}
}

// ValidateProxySelection enforces residential isolation for Claude while allowing
// designated AI groups to use the static residential exit:
//   - Claude and Residential groups may ONLY select configured residential proxies
//     or a fail-closed REJECT target.
//   - Non-AI business groups may NOT select residential proxies.
func ValidateProxySelection(cfg GatewayConfig, groupName, targetProxy string) error {
	if !cfg.ClaudeGuardEnabled {
		return nil
	}
	group := strings.TrimSpace(groupName)
	target := strings.TrimSpace(targetProxy)
	claudeGroup := strings.TrimSpace(cfg.ClaudeGroupName)
	resGroup := strings.TrimSpace(cfg.ResidentialGroupName)

	if group == claudeGroup || group == resGroup {
		if !isResidentialProxy(cfg, target) && !isFailClosedReject(target) {
			return errs.B().Code(errs.InvalidArgument).Msg(
				fmt.Sprintf("%s 策略组受住宅隔离保护，禁止切换到非住宅节点 %q", group, target),
			).Err()
		}
		return nil
	}

	if group != "GLOBAL" && !isResidentialAllowedGroup(cfg, group) && isResidentialProxy(cfg, target) {
		return errs.B().Code(errs.InvalidArgument).Msg(
			fmt.Sprintf("住宅节点 %q 仅限 %s 及 AI 策略组使用，禁止 %s 选用", target, claudeGroup, group),
		).Err()
	}

	return nil
}

// ClaudeAuditResult reports live compliance of Mihomo's proxy groups against
// the bidirectional Claude residential isolation policy.
type ClaudeAuditResult struct {
	Compliant         bool     `json:"compliant"`
	ClaudeGroupFound  bool     `json:"claude_group_found"`
	ClaudeExit        string   `json:"claude_exit"`
	ResidentialAlive  bool     `json:"residential_alive"`
	FailClosedBlocked bool     `json:"fail_closed_blocked"`
	RelayGroupNow     string   `json:"relay_group_now"`
	Issues            []string `json:"issues"`
}

// AuditMihomoCompliance inspects live Mihomo /proxies data and flags any
// violation of Claude-only residential isolation or fail-closed REJECT state.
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
			if !isResidentialProxy(cfg, candidate) && !isFailClosedReject(candidate) {
				res.Issues = append(res.Issues, fmt.Sprintf("%s 策略组包含非住宅候选项: %s", claudeGroupName, candidate))
			}
		}
		if claudeGroup.Now == "" || (!isResidentialProxy(cfg, claudeGroup.Now) && !isFailClosedReject(claudeGroup.Now)) {
			res.Issues = append(res.Issues, fmt.Sprintf("%s 当前出站不是住宅节点: %q", claudeGroupName, claudeGroup.Now))
		}
	}

	resGroup, resFound := proxies[resGroupName]
	if resFound {
		for _, candidate := range resGroup.All {
			if !isResidentialProxy(cfg, candidate) && !isFailClosedReject(candidate) {
				res.Issues = append(res.Issues, fmt.Sprintf("%s 包含非住宅候选项: %s", resGroupName, candidate))
			}
		}
	} else {
		res.Issues = append(res.Issues, fmt.Sprintf("未找到住宅出口组 %s", resGroupName))
	}

	if (ok && isFailClosedReject(claudeGroup.Now)) || (resFound && isFailClosedReject(resGroup.Now)) {
		res.FailClosedBlocked = true
		res.ResidentialAlive = false
		res.ClaudeExit = "REJECT (住宅异常已熔断)"
		res.Issues = append(res.Issues, "住宅节点不可用，Claude 已自动切换至 REJECT 禁止访问")
	} else if resFound {
		resAlive := resGroup.Alive
		if resAlive && resGroup.Now != "" {
			if resNode, exists := proxies[resGroup.Now]; exists && !resNode.Alive {
				resAlive = false
			}
		}
		res.ResidentialAlive = resAlive
		if !resAlive {
			res.Issues = append(res.Issues, fmt.Sprintf("%s 住宅出口当前不可用", resGroupName))
		}
	}

	for _, relayName := range []string{"住宅前置", "住宅前置节点-故转"} {
		if relayGroup, hasRelay := proxies[relayName]; hasRelay {
			res.RelayGroupNow = relayGroup.Now
			if !relayGroup.Alive || relayGroup.Now == "" {
				res.Issues = append(res.Issues, fmt.Sprintf("%s 当前无可用前置节点", relayName))
			}
			break
		}
	}

	groupNames := make([]string, 0, len(proxies))
	for name := range proxies {
		groupNames = append(groupNames, name)
	}
	sort.Strings(groupNames)

	for _, name := range groupNames {
		if isResidentialAllowedGroup(cfg, name) || name == "GLOBAL" {
			continue
		}
		p := proxies[name]
		if len(p.All) == 0 {
			continue
		}
		if isResidentialProxy(cfg, p.Now) {
			res.Issues = append(res.Issues, fmt.Sprintf("非 AI 策略组 %s 当前正使用住宅节点 %s", name, p.Now))
		}
		for _, candidate := range p.All {
			if isResidentialProxy(cfg, candidate) {
				if !slices.Contains(res.Issues, fmt.Sprintf("非 AI 策略组 %s 候选列表中包含住宅节点 %s", name, candidate)) {
					res.Issues = append(res.Issues, fmt.Sprintf("非 AI 策略组 %s 候选列表中包含住宅节点 %s", name, candidate))
				}
			}
		}
	}

	res.Compliant = len(res.Issues) == 0
	return res
}

// reconcileClaudeFailClosed enforces automatic fail-closed circuit-breaking for
// Claude: when the residential exit is unhealthy, switch Claude selector to 拒绝/REJECT
// and close existing Claude sessions; once healthy again, restore it to ResidentialGroupName.
func reconcileClaudeFailClosed(ctx context.Context, client *mihomoClient, cfg GatewayConfig) (string, error) {
	if !cfg.ClaudeGuardEnabled || client == nil {
		return "", nil
	}
	proxies, err := client.GetProxies(ctx)
	if err != nil {
		return "", err
	}

	claudeName := strings.TrimSpace(cfg.ClaudeGroupName)
	resName := strings.TrimSpace(cfg.ResidentialGroupName)
	claudeGroup, ok1 := proxies[claudeName]
	if !ok1 || !strings.EqualFold(strings.TrimSpace(claudeGroup.Type), "Selector") {
		return "", nil
	}

	var rejectTarget string
	for _, c := range claudeGroup.All {
		if isFailClosedReject(c) {
			rejectTarget = c
			if strings.TrimSpace(c) == "拒绝" || strings.EqualFold(strings.TrimSpace(c), "REJECT") {
				break
			}
		}
	}
	if rejectTarget == "" {
		return "", nil
	}

	resGroup, ok2 := proxies[resName]
	resAlive := ok2 && resGroup.Alive && strings.TrimSpace(resGroup.Now) != ""
	if resAlive {
		if leaf, exists := proxies[resGroup.Now]; exists && !leaf.Alive {
			resAlive = false
		}
	}

	if !resAlive && !isFailClosedReject(claudeGroup.Now) {
		if err := client.SelectProxy(ctx, claudeGroup.Name, rejectTarget); err != nil {
			return "", err
		}
		if conns, connErr := client.GetConnections(ctx); connErr == nil && conns != nil {
			for _, conn := range conns.Connections {
				if slices.Contains(conn.Chains, claudeGroup.Name) {
					_ = client.CloseConnection(ctx, conn.ID)
				}
			}
		}
		rlog.Warn("claude fail-closed tripped: residential proxy unhealthy",
			"group", claudeGroup.Name,
			"target", rejectTarget,
		)
		return "tripped", nil
	}

	if resAlive && isFailClosedReject(claudeGroup.Now) && slices.Contains(claudeGroup.All, resName) {
		if err := client.SelectProxy(ctx, claudeGroup.Name, resName); err != nil {
			return "", err
		}
		rlog.Info("claude fail-closed recovered: residential proxy healthy",
			"group", claudeGroup.Name,
			"target", resName,
		)
		return "recovered", nil
	}

	return "", nil
}
