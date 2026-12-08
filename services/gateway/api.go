package gateway

import (
	"context"
	"encoding/json"
	"slices"
	"sort"
	"strings"
	"time"

	encauth "encore.dev/beta/auth"
	"encore.dev/beta/errs"

	authsvc "subs-check-re/services/auth"
	checkersvc "subs-check-re/services/checker"
)

func requireAuthUser() (*authsvc.UserClaims, error) {
	claims, ok := encauth.Data().(*authsvc.UserClaims)
	if !ok || claims == nil || claims.UserID == "" {
		return nil, errs.B().Code(errs.Unauthenticated).Msg("missing auth data").Err()
	}
	return claims, nil
}

// --- Config ---

type GetConfigResponse struct {
	Config GatewayConfig `json:"config"`
}

//encore:api auth method=GET path=/gateway/config
func GetConfig(ctx context.Context) (*GetConfigResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	cfg, _, err := loadUserGatewayConfig(ctx, claims.UserID)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to load gateway config").Err()
	}
	return &GetConfigResponse{Config: cfg}, nil
}

type UpdateConfigParams struct {
	MihomoAPIURL          string   `json:"mihomo_api_url"`
	MihomoSecret          string   `json:"mihomo_secret"`
	ClearSecret           bool     `json:"clear_secret"`
	AutoRefreshAfterCheck bool     `json:"auto_refresh_after_check"`
	AutoRefreshProviders  []string `json:"auto_refresh_providers"`
	ClaudeGuardEnabled    bool     `json:"claude_guard_enabled"`
	ClaudeGroupName       string   `json:"claude_group_name"`
	ResidentialGroupName  string   `json:"residential_group_name"`
	ResidentialProxyNames []string `json:"residential_proxy_names"`
	CelerityPanelURL      string   `json:"celerity_panel_url"`
	TrafficRetentionDays  int      `json:"traffic_retention_days"`
}

//encore:api auth method=PUT path=/gateway/config
func UpdateConfig(ctx context.Context, p *UpdateConfigParams) (*GetConfigResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("payload required").Err()
	}

	curCfg, curSecret, err := loadUserGatewayConfig(ctx, claims.UserID)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to load current config").Err()
	}

	apiURL := strings.TrimRight(strings.TrimSpace(p.MihomoAPIURL), "/")
	if apiURL == "" {
		apiURL = curCfg.MihomoAPIURL
	}
	secret := curSecret
	if p.ClearSecret {
		secret = ""
	} else if strings.TrimSpace(p.MihomoSecret) != "" {
		secret = strings.TrimSpace(p.MihomoSecret)
	}

	providers := p.AutoRefreshProviders
	if len(providers) == 0 {
		providers = curCfg.AutoRefreshProviders
	}
	resNames := p.ResidentialProxyNames
	if len(resNames) == 0 {
		resNames = curCfg.ResidentialProxyNames
	}
	claudeGroup := strings.TrimSpace(p.ClaudeGroupName)
	if claudeGroup == "" {
		claudeGroup = curCfg.ClaudeGroupName
	}
	resGroup := strings.TrimSpace(p.ResidentialGroupName)
	if resGroup == "" {
		resGroup = curCfg.ResidentialGroupName
	}
	retentionDays := p.TrafficRetentionDays
	if retentionDays <= 0 {
		retentionDays = curCfg.TrafficRetentionDays
	}

	providersJSON, _ := json.Marshal(providers)
	resNamesJSON, _ := json.Marshal(resNames)

	if _, err := db.Exec(ctx, `
		INSERT INTO gateway_config (
			user_id, mihomo_api_url, mihomo_secret, auto_refresh_after_check,
			auto_refresh_providers, claude_guard_enabled, claude_group_name,
			residential_group_name, residential_proxy_names, celerity_panel_url,
			traffic_retention_days, updated_at
		) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9::jsonb,$10,$11,NOW())
		ON CONFLICT (user_id) DO UPDATE SET
			mihomo_api_url           = EXCLUDED.mihomo_api_url,
			mihomo_secret            = EXCLUDED.mihomo_secret,
			auto_refresh_after_check = EXCLUDED.auto_refresh_after_check,
			auto_refresh_providers   = EXCLUDED.auto_refresh_providers,
			claude_guard_enabled     = EXCLUDED.claude_guard_enabled,
			claude_group_name        = EXCLUDED.claude_group_name,
			residential_group_name   = EXCLUDED.residential_group_name,
			residential_proxy_names  = EXCLUDED.residential_proxy_names,
			celerity_panel_url       = EXCLUDED.celerity_panel_url,
			traffic_retention_days   = EXCLUDED.traffic_retention_days,
			updated_at               = NOW()
	`, claims.UserID, apiURL, secret, p.AutoRefreshAfterCheck,
		string(providersJSON), p.ClaudeGuardEnabled, claudeGroup,
		resGroup, string(resNamesJSON), strings.TrimSpace(p.CelerityPanelURL),
		retentionDays); err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to save config").Err()
	}

	notifyConfigChanged()
	updated, _, err := loadUserGatewayConfig(ctx, claims.UserID)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to reload config").Err()
	}
	return &GetConfigResponse{Config: updated}, nil
}

// --- Status & Audit ---

type CollectorStatus struct {
	Connected     bool   `json:"connected"`
	LastError     string `json:"last_error"`
	LastSampleAt  string `json:"last_sample_at"`
	UpSpeedBps    int64  `json:"up_speed_bps"`
	DownSpeedBps  int64  `json:"down_speed_bps"`
	UploadTotal   int64  `json:"upload_total"`
	DownloadTotal int64  `json:"download_total"`
	ActiveConns   int    `json:"active_conns"`
}

type StatusResponse struct {
	MihomoReachable bool              `json:"mihomo_reachable"`
	MihomoVersion   string            `json:"mihomo_version"`
	MihomoError     string            `json:"mihomo_error"`
	Collector       CollectorStatus   `json:"collector"`
	ClaudeAudit     ClaudeAuditResult `json:"claude_audit"`
	LastSync        *SyncLogEntry     `json:"last_sync,omitempty"`
}

//encore:api auth method=GET path=/gateway/status
func GetStatus(ctx context.Context) (*StatusResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	cfg, secret, err := loadUserGatewayConfig(ctx, claims.UserID)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to load config").Err()
	}

	snap := currentSnapshot()
	lastSample := ""
	if !snap.LastSampleAt.IsZero() {
		lastSample = snap.LastSampleAt.UTC().Format(time.RFC3339)
	}
	resp := &StatusResponse{
		Collector: CollectorStatus{
			Connected:     snap.Connected,
			LastError:     snap.LastError,
			LastSampleAt:  lastSample,
			UpSpeedBps:    snap.UpSpeedBps,
			DownSpeedBps:  snap.DownSpeedBps,
			UploadTotal:   snap.UploadTotal,
			DownloadTotal: snap.DownloadTotal,
			ActiveConns:   snap.ActiveConns,
		},
		ClaudeAudit: ClaudeAuditResult{Issues: []string{}},
	}

	client := newMihomoClient(cfg.MihomoAPIURL, secret)
	if ver, err := client.GetVersion(ctx); err != nil {
		resp.MihomoError = err.Error()
	} else {
		resp.MihomoReachable = true
		resp.MihomoVersion = ver.Version
		if proxies, err := client.GetProxies(ctx); err == nil {
			resp.ClaudeAudit = AuditMihomoCompliance(cfg, proxies)
		} else {
			resp.MihomoError = err.Error()
		}
	}

	if logs, err := querySyncLogs(ctx, claims.UserID, 1); err == nil && len(logs) > 0 {
		resp.LastSync = &logs[0]
	}
	return resp, nil
}

// --- Proxies & Groups ---

type ProxyItem struct {
	Name              string   `json:"name"`
	Type              string   `json:"type"`
	Alive             bool     `json:"alive"`
	DelayMs           int      `json:"delay_ms"`
	IsGroup           bool     `json:"is_group"`
	IsResidential     bool     `json:"is_residential"`
	Selectable        bool     `json:"selectable"`
	BlockedReason     string   `json:"blocked_reason"`
	SpeedKbps         int      `json:"speed_kbps"`
	Country           string   `json:"country"`
	UnlockedPlatforms []string `json:"unlocked_platforms"`
	Score             float64  `json:"score"`
}

type ProxyGroup struct {
	Name              string      `json:"name"`
	Type              string      `json:"type"`
	Now               string      `json:"now"`
	Alive             bool        `json:"alive"`
	IsClaudeGroup     bool        `json:"is_claude_group"`
	IsResidentialOnly bool        `json:"is_residential_only"`
	Candidates        []ProxyItem `json:"candidates"`
}

type ProxiesResponse struct {
	Groups      []ProxyGroup      `json:"groups"`
	ClaudeAudit ClaudeAuditResult `json:"claude_audit"`
}

func latestDelay(p MihomoProxy) int {
	if len(p.History) == 0 {
		return 0
	}
	return p.History[len(p.History)-1].Delay
}

func groupPriority(name string, cfg GatewayConfig) int {
	switch name {
	case cfg.ClaudeGroupName:
		return 0
	case cfg.ResidentialGroupName:
		return 1
	case "住宅前置节点-故转":
		return 2
	case "GPT", "Grok", "AI-智选", "AI-洁净-智选", "AI-故转":
		return 3
	case "Google", "Development", "YouTube", "Netflix", "高速媒体-智选", "日常通用-智选":
		return 4
	case "GLOBAL":
		return 99
	default:
		return 20
	}
}

//encore:api auth method=GET path=/gateway/proxies
func ListProxies(ctx context.Context) (*ProxiesResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	cfg, secret, err := loadUserGatewayConfig(ctx, claims.UserID)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to load config").Err()
	}

	client := newMihomoClient(cfg.MihomoAPIURL, secret)
	rawProxies, err := client.GetProxies(ctx)
	if err != nil {
		return nil, errs.B().Code(errs.Unavailable).Msg(err.Error()).Err()
	}

	// Best-effort NodePlane check metadata enrichment.
	nodeMeta := make(map[string]checkersvc.NodeRuntimeSummary)
	if sumResp, err := checkersvc.GetLatestNodeSummaries(ctx, &checkersvc.NodeSummariesParams{UserID: claims.UserID}); err == nil && sumResp != nil {
		for _, n := range sumResp.Nodes {
			nodeMeta[n.TaggedName] = n
			if _, exists := nodeMeta[n.RawName]; !exists {
				nodeMeta[n.RawName] = n
			}
		}
	}

	groups := make([]ProxyGroup, 0)
	for name, p := range rawProxies {
		if len(p.All) == 0 {
			continue
		}
		isClaude := name == cfg.ClaudeGroupName
		isResGroup := name == cfg.ResidentialGroupName
		candidates := make([]ProxyItem, 0, len(p.All))
		for _, candName := range p.All {
			cp, exists := rawProxies[candName]
			delay := 0
			alive := true
			ptype := "Unknown"
			isGroup := false
			if exists {
				delay = latestDelay(cp)
				alive = cp.Alive
				ptype = cp.Type
				isGroup = len(cp.All) > 0
			}
			blockedReason := ""
			if err := ValidateProxySelection(cfg, name, candName); err != nil {
				blockedReason = err.Error()
			}
			item := ProxyItem{
				Name:              candName,
				Type:              ptype,
				Alive:             alive,
				DelayMs:           delay,
				IsGroup:           isGroup,
				IsResidential:     isResidentialProxy(cfg, candName),
				Selectable:        strings.EqualFold(p.Type, "Selector") && blockedReason == "",
				BlockedReason:     blockedReason,
				UnlockedPlatforms: []string{},
			}
			if meta, ok := nodeMeta[candName]; ok {
				item.SpeedKbps = meta.SpeedKbps
				item.Country = meta.Country
				item.UnlockedPlatforms = meta.UnlockedPlatforms
				item.Score = meta.Score
				if item.DelayMs == 0 && meta.LatencyMs > 0 {
					item.DelayMs = meta.LatencyMs
				}
			}
			candidates = append(candidates, item)
		}

		groups = append(groups, ProxyGroup{
			Name:              name,
			Type:              p.Type,
			Now:               p.Now,
			Alive:             p.Alive,
			IsClaudeGroup:     isClaude,
			IsResidentialOnly: isClaude || isResGroup,
			Candidates:        candidates,
		})
	}

	sort.Slice(groups, func(i, j int) bool {
		pi, pj := groupPriority(groups[i].Name, cfg), groupPriority(groups[j].Name, cfg)
		if pi != pj {
			return pi < pj
		}
		return groups[i].Name < groups[j].Name
	})

	return &ProxiesResponse{
		Groups:      groups,
		ClaudeAudit: AuditMihomoCompliance(cfg, rawProxies),
	}, nil
}

type SelectProxyParams struct {
	Target string `json:"target"`
}

type SelectProxyResponse struct {
	Group  string `json:"group"`
	Target string `json:"target"`
}

//encore:api auth method=PUT path=/gateway/proxies/:group
func SelectProxy(ctx context.Context, group string, p *SelectProxyParams) (*SelectProxyResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	if p == nil || strings.TrimSpace(p.Target) == "" {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("target proxy is required").Err()
	}
	cfg, secret, err := loadUserGatewayConfig(ctx, claims.UserID)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to load config").Err()
	}
	if err := ValidateProxySelection(cfg, group, p.Target); err != nil {
		return nil, err
	}
	client := newMihomoClient(cfg.MihomoAPIURL, secret)
	if err := client.SelectProxy(ctx, group, p.Target); err != nil {
		return nil, errs.B().Code(errs.Unavailable).Msg(err.Error()).Err()
	}
	return &SelectProxyResponse{Group: group, Target: p.Target}, nil
}

type TestDelayParams struct {
	TestURL   string `json:"test_url"`
	TimeoutMs int    `json:"timeout_ms"`
}

type TestDelayResponse struct {
	Name    string `json:"name"`
	DelayMs int    `json:"delay_ms"`
}

//encore:api auth method=POST path=/gateway/proxies/:name/delay
func TestProxyDelay(ctx context.Context, name string, p *TestDelayParams) (*TestDelayResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	cfg, secret, err := loadUserGatewayConfig(ctx, claims.UserID)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to load config").Err()
	}
	testURL := ""
	timeoutMs := 5000
	if p != nil {
		testURL = p.TestURL
		if p.TimeoutMs > 0 {
			timeoutMs = p.TimeoutMs
		}
	}
	client := newMihomoClient(cfg.MihomoAPIURL, secret)
	delay, err := client.TestDelay(ctx, name, testURL, timeoutMs)
	if err != nil {
		return nil, errs.B().Code(errs.Unavailable).Msg(err.Error()).Err()
	}
	return &TestDelayResponse{Name: name, DelayMs: delay}, nil
}

// --- Providers & Sync ---

type ProviderSummary struct {
	Name        string `json:"name"`
	Type        string `json:"type"`
	VehicleType string `json:"vehicle_type"`
	UpdatedAt   string `json:"updated_at"`
	ProxyCount  int    `json:"proxy_count"`
	AliveCount  int    `json:"alive_count"`
}

type ProvidersResponse struct {
	Providers []ProviderSummary `json:"providers"`
}

//encore:api auth method=GET path=/gateway/providers
func ListProviders(ctx context.Context) (*ProvidersResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	cfg, secret, err := loadUserGatewayConfig(ctx, claims.UserID)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to load config").Err()
	}
	client := newMihomoClient(cfg.MihomoAPIURL, secret)
	raw, err := client.GetProviders(ctx)
	if err != nil {
		return nil, errs.B().Code(errs.Unavailable).Msg(err.Error()).Err()
	}
	out := make([]ProviderSummary, 0, len(raw))
	for name, prov := range raw {
		if strings.EqualFold(prov.VehicleType, "Compatible") {
			continue
		}
		alive := 0
		for _, p := range prov.Proxies {
			if p.Alive {
				alive++
			}
		}
		out = append(out, ProviderSummary{
			Name:        name,
			Type:        prov.Type,
			VehicleType: prov.VehicleType,
			UpdatedAt:   prov.UpdatedAt,
			ProxyCount:  len(prov.Proxies),
			AliveCount:  alive,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return &ProvidersResponse{Providers: out}, nil
}

type RefreshProvidersParams struct {
	Providers []string `json:"providers"`
}

type RefreshProvidersResponse struct {
	SyncLog SyncLogEntry `json:"sync_log"`
}

//encore:api auth method=POST path=/gateway/providers/refresh
func RefreshProviders(ctx context.Context, p *RefreshProvidersParams) (*RefreshProvidersResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	cfg, secret, err := loadUserGatewayConfig(ctx, claims.UserID)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to load config").Err()
	}
	var requested []string
	if p != nil {
		requested = p.Providers
	}
	entry, rerr := refreshProvidersForUser(ctx, claims.UserID, "manual", requested, cfg, secret)
	if rerr != nil {
		return nil, errs.B().Code(errs.Unavailable).Msg(rerr.Error()).Err()
	}
	return &RefreshProvidersResponse{SyncLog: *entry}, nil
}

type SyncLogsParams struct {
	Limit int `query:"limit"`
}

type SyncLogsResponse struct {
	Logs []SyncLogEntry `json:"logs"`
}

//encore:api auth method=GET path=/gateway/sync-logs
func ListSyncLogs(ctx context.Context, p *SyncLogsParams) (*SyncLogsResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	limit := 20
	if p != nil && p.Limit > 0 && p.Limit <= 100 {
		limit = p.Limit
	}
	logs, err := querySyncLogs(ctx, claims.UserID, limit)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to query sync logs").Err()
	}
	return &SyncLogsResponse{Logs: logs}, nil
}

func querySyncLogs(ctx context.Context, userID string, limit int) ([]SyncLogEntry, error) {
	rows, err := db.Query(ctx, `
		SELECT id, trigger_type, providers, status, error_message, duration_ms, created_at
		FROM gateway_sync_logs
		WHERE user_id = $1
		ORDER BY created_at DESC
		LIMIT $2
	`, userID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	logs := make([]SyncLogEntry, 0)
	for rows.Next() {
		var (
			entry    SyncLogEntry
			provJSON []byte
		)
		if err := rows.Scan(&entry.ID, &entry.TriggerType, &provJSON, &entry.Status, &entry.ErrorMessage, &entry.DurationMs, &entry.CreatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(provJSON, &entry.Providers)
		if entry.Providers == nil {
			entry.Providers = []string{}
		}
		logs = append(logs, entry)
	}
	return logs, rows.Err()
}

// --- Live Connections & Rules ---

type ConnectionItem struct {
	ID          string   `json:"id"`
	Host        string   `json:"host"`
	DestIP      string   `json:"dest_ip"`
	DestPort    string   `json:"dest_port"`
	SourceIP    string   `json:"source_ip"`
	Process     string   `json:"process"`
	Network     string   `json:"network"`
	Rule        string   `json:"rule"`
	RulePayload string   `json:"rule_payload"`
	Outbound    string   `json:"outbound"`
	RuleGroup   string   `json:"rule_group"`
	Chains      []string `json:"chains"`
	Upload      int64    `json:"upload"`
	Download    int64    `json:"download"`
	Start       string   `json:"start"`
}

type ConnectionsResponse struct {
	UploadTotal   int64            `json:"upload_total"`
	DownloadTotal int64            `json:"download_total"`
	Connections   []ConnectionItem `json:"connections"`
}

//encore:api auth method=GET path=/gateway/connections
func ListConnections(ctx context.Context) (*ConnectionsResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	cfg, secret, err := loadUserGatewayConfig(ctx, claims.UserID)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to load config").Err()
	}
	client := newMihomoClient(cfg.MihomoAPIURL, secret)
	raw, err := client.GetConnections(ctx)
	if err != nil {
		return nil, errs.B().Code(errs.Unavailable).Msg(err.Error()).Err()
	}
	items := make([]ConnectionItem, 0, len(raw.Connections))
	for _, c := range raw.Connections {
		outbound := "DIRECT"
		ruleGroup := "DIRECT"
		if len(c.Chains) > 0 {
			outbound = c.Chains[0]
			ruleGroup = c.Chains[len(c.Chains)-1]
		}
		chains := slices.Clone(c.Chains)
		if chains == nil {
			chains = []string{}
		}
		items = append(items, ConnectionItem{
			ID:          c.ID,
			Host:        c.Metadata.Host,
			DestIP:      c.Metadata.DestinationIP,
			DestPort:    c.Metadata.DestinationPort,
			SourceIP:    c.Metadata.SourceIP,
			Process:     c.Metadata.Process,
			Network:     c.Metadata.Network,
			Rule:        c.Rule,
			RulePayload: c.RulePayload,
			Outbound:    outbound,
			RuleGroup:   ruleGroup,
			Chains:      chains,
			Upload:      c.Upload,
			Download:    c.Download,
			Start:       c.Start,
		})
	}
	sort.Slice(items, func(i, j int) bool {
		return (items[i].Upload + items[i].Download) > (items[j].Upload + items[j].Download)
	})
	return &ConnectionsResponse{
		UploadTotal:   raw.UploadTotal,
		DownloadTotal: raw.DownloadTotal,
		Connections:   items,
	}, nil
}

//encore:api auth method=DELETE path=/gateway/connections/:id
func CloseConnection(ctx context.Context, id string) error {
	claims, err := requireAuthUser()
	if err != nil {
		return err
	}
	cfg, secret, err := loadUserGatewayConfig(ctx, claims.UserID)
	if err != nil {
		return errs.B().Code(errs.Internal).Msg("failed to load config").Err()
	}
	client := newMihomoClient(cfg.MihomoAPIURL, secret)
	if err := client.CloseConnection(ctx, id); err != nil {
		return errs.B().Code(errs.Unavailable).Msg(err.Error()).Err()
	}
	return nil
}

//encore:api auth method=DELETE path=/gateway/connections
func CloseAllConnections(ctx context.Context) error {
	claims, err := requireAuthUser()
	if err != nil {
		return err
	}
	cfg, secret, err := loadUserGatewayConfig(ctx, claims.UserID)
	if err != nil {
		return errs.B().Code(errs.Internal).Msg("failed to load config").Err()
	}
	client := newMihomoClient(cfg.MihomoAPIURL, secret)
	if err := client.CloseAllConnections(ctx); err != nil {
		return errs.B().Code(errs.Unavailable).Msg(err.Error()).Err()
	}
	return nil
}

type RulesResponse struct {
	Rules []MihomoRule `json:"rules"`
}

//encore:api auth method=GET path=/gateway/rules
func ListRules(ctx context.Context) (*RulesResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	cfg, secret, err := loadUserGatewayConfig(ctx, claims.UserID)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to load config").Err()
	}
	client := newMihomoClient(cfg.MihomoAPIURL, secret)
	rules, err := client.GetRules(ctx)
	if err != nil {
		return nil, errs.B().Code(errs.Unavailable).Msg(err.Error()).Err()
	}
	if rules == nil {
		rules = []MihomoRule{}
	}
	return &RulesResponse{Rules: rules}, nil
}
