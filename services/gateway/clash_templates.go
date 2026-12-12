package gateway

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
	"unicode/utf8"

	"encore.dev/beta/errs"
	"github.com/google/uuid"
	"gopkg.in/yaml.v3"

	authsvc "subs-check-re/services/auth"
	checkersvc "subs-check-re/services/checker"
)

const (
	maxClashTemplateBytes = 64 * 1024

	clashPlaceholderAll      = "__PROXIES__"
	clashPlaceholderCelerity = "__CELERITY_PROXIES__"
	clashPlaceholderRelays   = "__RELAY_PROXIES__"
	clashPlaceholderOverseas = "__OVERSEAS_PROXIES__"
)

var forbiddenClashTopLevelKeys = map[string]bool{
	"proxies":                 true,
	"proxy-providers":         true,
	"external-controller":     true,
	"external-controller-tls": true,
	"external-controller-unix": true,
	"external-controller-pipe": true,
	"external-ui":             true,
	"external-ui-name":        true,
	"external-ui-url":         true,
	"external-doh-server":     true,
	"secret":                  true,
	"authentication":          true,
	"script":                  true,
	"listeners":               true,
}

func resolveGatewayWorkspaceUserID(claims *authsvc.UserClaims) string {
	if claims == nil {
		return ""
	}
	if claims.Role == "admin" {
		if ws := strings.TrimSpace(os.Getenv("OIDC_WORKSPACE_USER_ID")); ws != "" {
			return ws
		}
	}
	return claims.UserID
}

// --- Clash Template API Types ---

type ClashTemplateItem struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	YAMLContent string `json:"yaml_content"`
	IsDefault   bool   `json:"is_default"`
	ShareCount  int    `json:"share_count"`
	CreatedAt   string `json:"created_at"`
	UpdatedAt   string `json:"updated_at"`
}

type ClashTemplatesResponse struct {
	Templates []ClashTemplateItem `json:"templates"`
}

type CreateClashTemplateParams struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	YAMLContent string `json:"yaml_content"`
	IsDefault   bool   `json:"is_default"`
}

type UpdateClashTemplateParams struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	YAMLContent string `json:"yaml_content"`
	IsDefault   bool   `json:"is_default"`
}

type PreviewClashTemplateParams struct {
	YAMLContent string `json:"yaml_content"`
	ShareID     string `json:"share_id"`
}

type PreviewClashTemplateResponse struct {
	RenderedYAML string `json:"rendered_yaml"`
	ProxyCount   int    `json:"proxy_count"`
	GroupCount   int    `json:"group_count"`
	RuleCount    int    `json:"rule_count"`
}

// --- YAML Validation & Rendering ---

func canonicalYAMLKey(k string) string {
	return strings.ReplaceAll(strings.ToLower(strings.TrimSpace(k)), "_", "-")
}

func findMappingValueNode(m *yaml.Node, key string) (idx int, val *yaml.Node) {
	if m == nil || m.Kind != yaml.MappingNode {
		return -1, nil
	}
	for i := 0; i+1 < len(m.Content); i += 2 {
		if m.Content[i].Value == key {
			return i, m.Content[i+1]
		}
	}
	return -1, nil
}

func encodeToYAMLNode(v any) (*yaml.Node, error) {
	raw, err := yaml.Marshal(v)
	if err != nil {
		return nil, err
	}
	var doc yaml.Node
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	if doc.Kind != yaml.DocumentNode || len(doc.Content) == 0 {
		return nil, errors.New("unexpected YAML document encoding result")
	}
	return doc.Content[0], nil
}

func isSupportedPlaceholder(val string) bool {
	switch val {
	case clashPlaceholderAll, clashPlaceholderCelerity, clashPlaceholderRelays, clashPlaceholderOverseas:
		return true
	default:
		return false
	}
}

func containsDisallowedControlChar(s string) bool {
	for _, r := range s {
		if r == '\t' || r == '\n' || r == '\r' {
			continue
		}
		if r < 0x20 || r == 0x7f || r == utf8.RuneError {
			// Allow valid UTF-8 replacement character only if actually encoded in source;
			// utf8.DecodeRune checks aren't triggered on valid UTF-8 unless invalid bytes exist.
			if r < 0x20 || r == 0x7f {
				return true
			}
		}
	}
	return false
}

func validateClashTemplateYAML(raw string) error {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return errs.B().Code(errs.InvalidArgument).Msg("模板 YAML 内容不能为空").Err()
	}
	if len(raw) > maxClashTemplateBytes {
		return errs.B().Code(errs.InvalidArgument).Msg(fmt.Sprintf("模板 YAML 大小不能超过 %d KB", maxClashTemplateBytes/1024)).Err()
	}
	if containsDisallowedControlChar(raw) {
		return errs.B().Code(errs.InvalidArgument).Msg("模板 YAML 包含非法控制字符").Err()
	}

	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(raw), &doc); err != nil {
		return errs.B().Code(errs.InvalidArgument).Msg(fmt.Sprintf("模板 YAML 解析失败: %v", err)).Err()
	}
	if doc.Kind != yaml.DocumentNode || len(doc.Content) != 1 || doc.Content[0].Kind != yaml.MappingNode {
		return errs.B().Code(errs.InvalidArgument).Msg("模板 YAML 顶层必须是键值对映射").Err()
	}
	root := doc.Content[0]

	var proxyGroupsNode *yaml.Node
	var rulesNode *yaml.Node
	for i := 0; i+1 < len(root.Content); i += 2 {
		keyNode := root.Content[i]
		valNode := root.Content[i+1]
		if keyNode.Kind != yaml.ScalarNode {
			return errs.B().Code(errs.InvalidArgument).Msg("模板 YAML 顶层键名必须是字符串").Err()
		}
		canon := canonicalYAMLKey(keyNode.Value)
		if forbiddenClashTopLevelKeys[canon] {
			return errs.B().Code(errs.InvalidArgument).Msg(fmt.Sprintf("模板不允许包含顶层字段 %q（由系统在订阅下发时动态注入或禁止覆盖）", keyNode.Value)).Err()
		}
		switch keyNode.Value {
		case "proxy-groups":
			proxyGroupsNode = valNode
		case "rules":
			rulesNode = valNode
		}
	}

	if proxyGroupsNode == nil || proxyGroupsNode.Kind != yaml.SequenceNode || len(proxyGroupsNode.Content) == 0 {
		return errs.B().Code(errs.InvalidArgument).Msg("模板必须包含非空的 proxy-groups 策略组列表").Err()
	}

	foundPlaceholder := false
	for idx, gNode := range proxyGroupsNode.Content {
		if gNode.Kind != yaml.MappingNode {
			return errs.B().Code(errs.InvalidArgument).Msg(fmt.Sprintf("proxy-groups[%d] 必须是对象", idx)).Err()
		}
		_, nameNode := findMappingValueNode(gNode, "name")
		_, typeNode := findMappingValueNode(gNode, "type")
		_, proxiesNode := findMappingValueNode(gNode, "proxies")
		if nameNode == nil || nameNode.Kind != yaml.ScalarNode || strings.TrimSpace(nameNode.Value) == "" {
			return errs.B().Code(errs.InvalidArgument).Msg(fmt.Sprintf("proxy-groups[%d] 缺少有效的 name", idx)).Err()
		}
		if typeNode == nil || typeNode.Kind != yaml.ScalarNode || strings.TrimSpace(typeNode.Value) == "" {
			return errs.B().Code(errs.InvalidArgument).Msg(fmt.Sprintf("proxy-groups[%d] 缺少有效的 type", idx)).Err()
		}
		if proxiesNode == nil || proxiesNode.Kind != yaml.SequenceNode || len(proxiesNode.Content) == 0 {
			return errs.B().Code(errs.InvalidArgument).Msg(fmt.Sprintf("proxy-groups[%d] 缺少非空 proxies 列表", idx)).Err()
		}
		for _, item := range proxiesNode.Content {
			if item.Kind == yaml.ScalarNode && isSupportedPlaceholder(strings.TrimSpace(item.Value)) {
				foundPlaceholder = true
			}
		}
	}
	if !foundPlaceholder {
		return errs.B().Code(errs.InvalidArgument).Msg("proxy-groups 中至少需要一个组包含 __PROXIES__（或 __CELERITY_PROXIES__ / __RELAY_PROXIES__ / __OVERSEAS_PROXIES__）占位符").Err()
	}

	if rulesNode != nil {
		if rulesNode.Kind != yaml.SequenceNode {
			return errs.B().Code(errs.InvalidArgument).Msg("rules 必须是规则字符串列表").Err()
		}
		for idx, rNode := range rulesNode.Content {
			if rNode.Kind != yaml.ScalarNode || strings.TrimSpace(rNode.Value) == "" {
				return errs.B().Code(errs.InvalidArgument).Msg(fmt.Sprintf("rules[%d] 必须是非空字符串", idx)).Err()
			}
		}
	}

	return nil
}

func appendUniqueProxyNames(dst []string, seen map[string]struct{}, items []string) []string {
	for _, item := range items {
		t := strings.TrimSpace(item)
		if t == "" {
			continue
		}
		if _, ok := seen[t]; ok {
			continue
		}
		seen[t] = struct{}{}
		dst = append(dst, t)
	}
	return dst
}

// renderClashTemplateYAML expands proxy placeholders inside a Clash template and
// injects the generated top-level `proxies` list (plus optional multi-relay groups).
func renderClashTemplateYAML(
	templateYAML string,
	allProxies []map[string]any,
	relayNames, overseasNames []string,
	extraGroups []map[string]any,
) ([]byte, int, int, error) {
	if err := validateClashTemplateYAML(templateYAML); err != nil {
		return nil, 0, 0, err
	}
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(templateYAML), &doc); err != nil {
		return nil, 0, 0, err
	}
	root := doc.Content[0]

	var primaryNames []string
	if len(overseasNames) > 0 {
		primaryNames = make([]string, 0, len(overseasNames)+len(relayNames))
		primaryNames = append(primaryNames, overseasNames...)
		primaryNames = append(primaryNames, relayNames...)
	} else {
		primaryNames = append([]string{}, relayNames...)
	}
	effectiveOverseas := overseasNames
	if len(effectiveOverseas) == 0 {
		effectiveOverseas = relayNames
	}

	pgKeyIdx, pgNode := findMappingValueNode(root, "proxy-groups")
	if pgNode == nil || pgNode.Kind != yaml.SequenceNode {
		return nil, 0, 0, errors.New("proxy-groups missing in template")
	}

	existingGroupNames := make(map[string]bool, len(pgNode.Content))
	for _, gNode := range pgNode.Content {
		if _, nameNode := findMappingValueNode(gNode, "name"); nameNode != nil {
			existingGroupNames[nameNode.Value] = true
		}
		_, proxiesVal := findMappingValueNode(gNode, "proxies")
		if proxiesVal == nil || proxiesVal.Kind != yaml.SequenceNode {
			continue
		}

		expanded := make([]string, 0, len(proxiesVal.Content)+len(primaryNames))
		seen := make(map[string]struct{}, len(primaryNames)+4)
		for _, item := range proxiesVal.Content {
			val := strings.TrimSpace(item.Value)
			switch val {
			case clashPlaceholderAll, clashPlaceholderCelerity:
				expanded = appendUniqueProxyNames(expanded, seen, primaryNames)
			case clashPlaceholderRelays:
				expanded = appendUniqueProxyNames(expanded, seen, relayNames)
			case clashPlaceholderOverseas:
				expanded = appendUniqueProxyNames(expanded, seen, effectiveOverseas)
			default:
				expanded = appendUniqueProxyNames(expanded, seen, []string{val})
			}
		}
		if len(expanded) == 0 {
			expanded = append(expanded, "DIRECT")
		}

		newSeq, err := encodeToYAMLNode(expanded)
		if err != nil {
			return nil, 0, 0, err
		}
		*proxiesVal = *newSeq
	}

	for _, eg := range extraGroups {
		name, _ := eg["name"].(string)
		if name == "" || existingGroupNames[name] {
			continue
		}
		egNode, err := encodeToYAMLNode(eg)
		if err != nil {
			return nil, 0, 0, err
		}
		pgNode.Content = append(pgNode.Content, egNode)
		existingGroupNames[name] = true
	}

	proxiesKeyNode := &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: "proxies"}
	proxiesValNode, err := encodeToYAMLNode(allProxies)
	if err != nil {
		return nil, 0, 0, err
	}
	if pgKeyIdx >= 0 {
		updated := make([]*yaml.Node, 0, len(root.Content)+2)
		updated = append(updated, root.Content[:pgKeyIdx]...)
		updated = append(updated, proxiesKeyNode, proxiesValNode)
		updated = append(updated, root.Content[pgKeyIdx:]...)
		root.Content = updated
	} else {
		root.Content = append(root.Content, proxiesKeyNode, proxiesValNode)
	}

	ruleCount := 0
	if _, rNode := findMappingValueNode(root, "rules"); rNode != nil && rNode.Kind == yaml.SequenceNode {
		ruleCount = len(rNode.Content)
	}

	var buf bytes.Buffer
	enc := yaml.NewEncoder(&buf)
	enc.SetIndent(2)
	if err := enc.Encode(&doc); err != nil {
		_ = enc.Close()
		return nil, 0, 0, err
	}
	if err := enc.Close(); err != nil {
		return nil, 0, 0, err
	}
	return buf.Bytes(), len(pgNode.Content), ruleCount, nil
}

// --- Clash Template CRUD & Preview APIs ---

func scanClashTemplateItem(scanner interface{ Scan(dest ...any) error }) (ClashTemplateItem, error) {
	var (
		item      ClashTemplateItem
		createdAt time.Time
		updatedAt time.Time
	)
	err := scanner.Scan(
		&item.ID, &item.Name, &item.Description, &item.YAMLContent, &item.IsDefault,
		&item.ShareCount, &createdAt, &updatedAt,
	)
	if err != nil {
		return item, err
	}
	item.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	item.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return item, nil
}

//encore:api auth method=GET path=/gateway/clash-templates
func ListClashTemplates(ctx context.Context) (*ClashTemplatesResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	ownerID := resolveGatewayWorkspaceUserID(claims)
	rows, err := db.Query(ctx, `
		SELECT t.id, t.name, t.description, t.yaml_content, t.is_default,
		       (SELECT COUNT(*) FROM gateway_user_shares s WHERE s.user_id = t.user_id AND s.clash_template_id = t.id)::int AS share_count,
		       t.created_at, t.updated_at
		FROM gateway_clash_templates t
		WHERE t.user_id = $1
		ORDER BY t.is_default DESC, t.created_at ASC
	`, ownerID)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("查询 Clash 模板失败").Err()
	}
	defer rows.Close()

	templates := make([]ClashTemplateItem, 0)
	for rows.Next() {
		item, scanErr := scanClashTemplateItem(rows)
		if scanErr != nil {
			return nil, errs.B().Code(errs.Internal).Msg("读取 Clash 模板失败").Err()
		}
		templates = append(templates, item)
	}
	if err := rows.Err(); err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("读取 Clash 模板失败").Err()
	}
	return &ClashTemplatesResponse{Templates: templates}, nil
}

//encore:api auth method=POST path=/gateway/clash-templates
func CreateClashTemplate(ctx context.Context, p *CreateClashTemplateParams) (*ClashTemplateItem, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("请求体不能为空").Err()
	}
	name := strings.TrimSpace(p.Name)
	if name == "" {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("模板名称不能为空").Err()
	}
	if err := validateClashTemplateYAML(p.YAMLContent); err != nil {
		return nil, err
	}

	ownerID := resolveGatewayWorkspaceUserID(claims)
	id := uuid.New().String()
	desc := strings.TrimSpace(p.Description)
	now := time.Now().UTC()

	tx, err := db.Begin(ctx)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("创建 Clash 模板失败").Err()
	}
	defer func() { _ = tx.Rollback() }()

	if p.IsDefault {
		if _, err := tx.Exec(ctx, `UPDATE gateway_clash_templates SET is_default = FALSE WHERE user_id = $1`, ownerID); err != nil {
			return nil, errs.B().Code(errs.Internal).Msg("更新默认模板标记失败").Err()
		}
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO gateway_clash_templates (id, user_id, name, description, yaml_content, is_default, created_at, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
	`, id, ownerID, name, desc, p.YAMLContent, p.IsDefault, now); err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("保存 Clash 模板失败").Err()
	}
	if err := tx.Commit(); err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("提交 Clash 模板失败").Err()
	}

	return &ClashTemplateItem{
		ID:          id,
		Name:        name,
		Description: desc,
		YAMLContent: p.YAMLContent,
		IsDefault:   p.IsDefault,
		ShareCount:  0,
		CreatedAt:   now.Format(time.RFC3339),
		UpdatedAt:   now.Format(time.RFC3339),
	}, nil
}

//encore:api auth method=PUT path=/gateway/clash-templates/:id
func UpdateClashTemplate(ctx context.Context, id string, p *UpdateClashTemplateParams) (*ClashTemplateItem, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("请求体不能为空").Err()
	}
	name := strings.TrimSpace(p.Name)
	if name == "" {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("模板名称不能为空").Err()
	}
	if err := validateClashTemplateYAML(p.YAMLContent); err != nil {
		return nil, err
	}

	tplID := strings.TrimSpace(id)
	ownerID := resolveGatewayWorkspaceUserID(claims)
	var createdAt time.Time
	err = db.QueryRow(ctx, `
		SELECT created_at FROM gateway_clash_templates WHERE id = $1 AND user_id = $2
	`, tplID, ownerID).Scan(&createdAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errs.B().Code(errs.NotFound).Msg("Clash 模板不存在").Err()
	}
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("查询 Clash 模板失败").Err()
	}

	desc := strings.TrimSpace(p.Description)
	now := time.Now().UTC()

	tx, err := db.Begin(ctx)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("更新 Clash 模板失败").Err()
	}
	defer func() { _ = tx.Rollback() }()

	if p.IsDefault {
		if _, err := tx.Exec(ctx, `
			UPDATE gateway_clash_templates SET is_default = FALSE WHERE user_id = $1 AND id <> $2
		`, ownerID, tplID); err != nil {
			return nil, errs.B().Code(errs.Internal).Msg("更新默认模板标记失败").Err()
		}
	}
	if _, err := tx.Exec(ctx, `
		UPDATE gateway_clash_templates
		SET name = $3, description = $4, yaml_content = $5, is_default = $6, updated_at = $7
		WHERE id = $1 AND user_id = $2
	`, tplID, ownerID, name, desc, p.YAMLContent, p.IsDefault, now); err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("保存 Clash 模板失败").Err()
	}
	var shareCount int
	if err := tx.QueryRow(ctx, `
		SELECT COUNT(*)::int FROM gateway_user_shares WHERE user_id = $1 AND clash_template_id = $2
	`, ownerID, tplID).Scan(&shareCount); err != nil {
		shareCount = 0
	}
	if err := tx.Commit(); err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("提交 Clash 模板失败").Err()
	}

	return &ClashTemplateItem{
		ID:          tplID,
		Name:        name,
		Description: desc,
		YAMLContent: p.YAMLContent,
		IsDefault:   p.IsDefault,
		ShareCount:  shareCount,
		CreatedAt:   createdAt.UTC().Format(time.RFC3339),
		UpdatedAt:   now.Format(time.RFC3339),
	}, nil
}

//encore:api auth method=DELETE path=/gateway/clash-templates/:id
func DeleteClashTemplate(ctx context.Context, id string) error {
	claims, err := requireAuthUser()
	if err != nil {
		return err
	}
	tplID := strings.TrimSpace(id)
	ownerID := resolveGatewayWorkspaceUserID(claims)

	var inUse int
	if err := db.QueryRow(ctx, `
		SELECT COUNT(*)::int FROM gateway_user_shares WHERE user_id = $1 AND clash_template_id = $2
	`, ownerID, tplID).Scan(&inUse); err != nil {
		return errs.B().Code(errs.Internal).Msg("检查模板引用状态失败").Err()
	}
	if inUse > 0 {
		return errs.B().Code(errs.FailedPrecondition).Msg(fmt.Sprintf("仍有 %d 个用户正在使用此模板，请先切换他们的模板", inUse)).Err()
	}

	res, err := db.Exec(ctx, `DELETE FROM gateway_clash_templates WHERE id = $1 AND user_id = $2`, tplID, ownerID)
	if err != nil {
		return errs.B().Code(errs.Internal).Msg("删除 Clash 模板失败").Err()
	}
	if res.RowsAffected() == 0 {
		return errs.B().Code(errs.NotFound).Msg("Clash 模板不存在").Err()
	}
	return nil
}

func redactProxyListForPreview(proxies []map[string]any) []map[string]any {
	out := make([]map[string]any, 0, len(proxies))
	for _, src := range proxies {
		cloned := make(map[string]any, len(src))
		for k, v := range src {
			switch k {
			case "password", "uuid", "obfs-password":
				cloned[k] = "***"
			default:
				cloned[k] = v
			}
		}
		out = append(out, cloned)
	}
	return out
}

//encore:api auth method=POST path=/gateway/clash-templates/preview
func PreviewClashTemplate(ctx context.Context, p *PreviewClashTemplateParams) (*PreviewClashTemplateResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("请求体不能为空").Err()
	}
	if err := validateClashTemplateYAML(p.YAMLContent); err != nil {
		return nil, err
	}

	ownerID := resolveGatewayWorkspaceUserID(claims)
	var (
		allProxies    []map[string]any
		relayNames    []string
		overseasNames []string
		extraGroups   []map[string]any
	)

	if shareID := strings.TrimSpace(p.ShareID); shareID != "" {
		share, err := scanUserShareRow(db.QueryRow(ctx, `
			SELECT `+userShareSelectCols+` FROM gateway_user_shares WHERE id = $1 AND user_id = $2
		`, shareID, ownerID))
		if errors.Is(err, sql.ErrNoRows) {
			return nil, errs.B().Code(errs.NotFound).Msg("预览指定的用户订阅不存在").Err()
		}
		if err != nil {
			return nil, errs.B().Code(errs.Internal).Msg("加载预览用户订阅失败").Err()
		}
		relays, err := loadUserRelayEntries(ctx, ownerID)
		if err != nil {
			return nil, errs.B().Code(errs.Internal).Msg("加载中转入口失败").Err()
		}
		var exportedNodes []checkersvc.ExportedNodeItem
		if shareHasOverseasAssignment(share) {
			exportedResp, err := checkersvc.ExportFilteredNodes(ctx, &checkersvc.ExportNodesParams{
				UserID:       ownerID,
				IncludeSubs:  share.IncludeSubs,
				ExcludeSubs:  share.ExcludeSubs,
				Countries:    share.Countries,
				Platforms:    share.Platforms,
				MinSpeedKbps: share.MinSpeedKbps,
				MaxLatencyMs: share.MaxLatencyMs,
				Top:          share.TopN,
				ExcludeName:  share.ExcludeName,
				Sort:         "score",
			})
			if err != nil {
				return nil, errs.B().Code(errs.Internal).Msg("加载用户海外节点失败").Err()
			}
			exportedNodes = exportedResp.Nodes
		}
		prepared, err := prepareShareHostedProxies(share, relays, exportedNodes, hostedBuildOpts{})
		if err != nil {
			return nil, errs.B().Code(errs.FailedPrecondition).Msg(err.Error()).Err()
		}
		allProxies = redactProxyListForPreview(prepared.AllProxies)
		relayNames = prepared.RelayNames
		overseasNames = prepared.OverseasNames
		if len(overseasNames) > 0 && prepared.NeedMultiRelayGroups {
			extraGroups = buildMultiRelayHelperGroups(relayNames)
		}
	} else {
		allProxies = []map[string]any{
			{
				"name":   "代理-域名线路",
				"type":   "hysteria2",
				"server": "oversea.rhdata.cn",
				"port":   11443,
				"sni":    "oversea.rhdata.cn",
				"password": "***",
				"udp":    true,
			},
			{
				"name":   "备用节点-移动线路",
				"type":   "hysteria2",
				"server": "218.201.210.211",
				"port":   11443,
				"sni":    "oversea.rhdata.cn",
				"password": "***",
				"udp":    true,
			},
		}
		relayNames = []string{"代理-域名线路", "备用节点-移动线路"}
	}

	rendered, groupCount, ruleCount, err := renderClashTemplateYAML(
		p.YAMLContent, allProxies, relayNames, overseasNames, extraGroups,
	)
	if err != nil {
		return nil, errs.B().Code(errs.InvalidArgument).Msg(fmt.Sprintf("模板渲染失败: %v", err)).Err()
	}

	return &PreviewClashTemplateResponse{
		RenderedYAML: string(rendered),
		ProxyCount:   len(allProxies),
		GroupCount:   groupCount,
		RuleCount:    ruleCount,
	}, nil
}
