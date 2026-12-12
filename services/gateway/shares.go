package gateway

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"encore.dev/beta/errs"
	"encore.dev/rlog"
	"github.com/google/uuid"
	"gopkg.in/yaml.v3"

	checkersvc "subs-check-re/services/checker"
)

var allowedRelayProtocols = map[string]bool{
	"hysteria2": true,
	"vless":     true,
	"anytls":    true,
	"socks5":    true,
	"trojan":    true,
	"ss":        true,
}

var errNoEnabledRelay = errors.New("未配置或未启用可用的中转入口节点")

// --- Relay Entry API Types ---

type RelayEntryItem struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Protocol       string `json:"protocol"`
	Server         string `json:"server"`
	Port           int    `json:"port"`
	SNI            string `json:"sni"`
	SkipCertVerify bool   `json:"skip_cert_verify"`
	HasDefaultAuth bool   `json:"has_default_auth"`
	UpMbps         int    `json:"up_mbps"`
	DownMbps       int    `json:"down_mbps"`
	ExtraJSON      string `json:"extra_json"`
	Enabled        bool   `json:"enabled"`
	SortOrder      int    `json:"sort_order"`
	CreatedAt      string `json:"created_at"`
	UpdatedAt      string `json:"updated_at"`
}

type RelayEntriesResponse struct {
	Entries []RelayEntryItem `json:"entries"`
}

type CreateRelayEntryParams struct {
	Name           string `json:"name"`
	Protocol       string `json:"protocol"`
	Server         string `json:"server"`
	Port           int    `json:"port"`
	SNI            string `json:"sni"`
	SkipCertVerify bool   `json:"skip_cert_verify"`
	DefaultAuth    string `json:"default_auth"`
	UpMbps         int    `json:"up_mbps"`
	DownMbps       int    `json:"down_mbps"`
	ExtraJSON      string `json:"extra_json"`
	Enabled        bool   `json:"enabled"`
	SortOrder      int    `json:"sort_order"`
}

type UpdateRelayEntryParams struct {
	Name             string `json:"name"`
	Protocol         string `json:"protocol"`
	Server           string `json:"server"`
	Port             int    `json:"port"`
	SNI              string `json:"sni"`
	SkipCertVerify   bool   `json:"skip_cert_verify"`
	DefaultAuth      string `json:"default_auth"`
	ClearDefaultAuth bool   `json:"clear_default_auth"`
	UpMbps           int    `json:"up_mbps"`
	DownMbps         int    `json:"down_mbps"`
	ExtraJSON        string `json:"extra_json"`
	Enabled          bool   `json:"enabled"`
	SortOrder        int    `json:"sort_order"`
}

// --- User Share API Types ---

type UserShareItem struct {
	ID                   string   `json:"id"`
	Name                 string   `json:"name"`
	Token                string   `json:"token"`
	Enabled              bool     `json:"enabled"`
	ExpiresAt            string   `json:"expires_at"`
	RelayMode            string   `json:"relay_mode"`
	RelayEntryIDs        []string `json:"relay_entry_ids"`
	HasRelayAuthOverride bool     `json:"has_relay_auth_override"`
	BoundProxySource     string   `json:"bound_proxy_source"`
	BoundProxyAccount    string   `json:"bound_proxy_account"`
	BoundUploadBytes     int64    `json:"bound_upload_bytes"`
	BoundDownloadBytes   int64    `json:"bound_download_bytes"`
	BoundOnline          bool     `json:"bound_online"`
	IncludeSubs          []string `json:"include_subs"`
	ExcludeSubs          []string `json:"exclude_subs"`
	Countries            []string `json:"countries"`
	Platforms            []string `json:"platforms"`
	SelectedNodes        []string `json:"selected_nodes"`
	AllowAllNodes        bool     `json:"allow_all_nodes"`
	MinSpeedKbps         int      `json:"min_speed_kbps"`
	MaxLatencyMs         int      `json:"max_latency_ms"`
	TopN                 int      `json:"top_n"`
	ExcludeName          string   `json:"exclude_name"`
	RouteLANViaRelay     bool     `json:"route_lan_via_relay"`
	ClashTemplateID      string   `json:"clash_template_id"`
	Remark               string   `json:"remark"`
	ExternalSource       string   `json:"external_source"`
	ExternalID           string   `json:"external_id"`
	PullCount            int64    `json:"pull_count"`
	LastPulledAt         string   `json:"last_pulled_at"`
	LastClientIP         string   `json:"last_client_ip"`
	LastUserAgent        string   `json:"last_user_agent"`
	CreatedAt            string   `json:"created_at"`
	UpdatedAt            string   `json:"updated_at"`
}

type UserSharesResponse struct {
	CelerityConfigured bool            `json:"celerity_configured"`
	CeleritySubBaseURL string          `json:"celerity_sub_base_url"`
	Shares             []UserShareItem `json:"shares"`
}

type CreateUserShareParams struct {
	Name              string   `json:"name"`
	Enabled           bool     `json:"enabled"`
	ExpiresAt         string   `json:"expires_at"`
	RelayMode         string   `json:"relay_mode"`
	RelayEntryIDs     []string `json:"relay_entry_ids"`
	RelayAuthOverride string   `json:"relay_auth_override"`
	BoundProxySource  string   `json:"bound_proxy_source"`
	BoundProxyAccount string   `json:"bound_proxy_account"`
	IncludeSubs       []string `json:"include_subs"`
	ExcludeSubs       []string `json:"exclude_subs"`
	Countries         []string `json:"countries"`
	Platforms         []string `json:"platforms"`
	SelectedNodes     []string `json:"selected_nodes"`
	AllowAllNodes     bool     `json:"allow_all_nodes"`
	MinSpeedKbps      int      `json:"min_speed_kbps"`
	MaxLatencyMs      int      `json:"max_latency_ms"`
	TopN              int      `json:"top_n"`
	ExcludeName       string   `json:"exclude_name"`
	RouteLANViaRelay  bool     `json:"route_lan_via_relay"`
	ClashTemplateID   string   `json:"clash_template_id"`
	Remark            string   `json:"remark"`
}

type UpdateUserShareParams struct {
	Name                   string   `json:"name"`
	Enabled                bool     `json:"enabled"`
	ExpiresAt              string   `json:"expires_at"`
	RelayMode              string   `json:"relay_mode"`
	RelayEntryIDs          []string `json:"relay_entry_ids"`
	RelayAuthOverride      string   `json:"relay_auth_override"`
	ClearRelayAuthOverride bool     `json:"clear_relay_auth_override"`
	BoundProxySource       string   `json:"bound_proxy_source"`
	BoundProxyAccount      string   `json:"bound_proxy_account"`
	IncludeSubs            []string `json:"include_subs"`
	ExcludeSubs            []string `json:"exclude_subs"`
	Countries              []string `json:"countries"`
	Platforms              []string `json:"platforms"`
	SelectedNodes          []string `json:"selected_nodes"`
	AllowAllNodes          bool     `json:"allow_all_nodes"`
	MinSpeedKbps           int      `json:"min_speed_kbps"`
	MaxLatencyMs           int      `json:"max_latency_ms"`
	TopN                   int      `json:"top_n"`
	ExcludeName            string   `json:"exclude_name"`
	RouteLANViaRelay       bool     `json:"route_lan_via_relay"`
	ClashTemplateID        string   `json:"clash_template_id"`
	Remark                 string   `json:"remark"`
}

type RotateShareTokenResponse struct {
	Token string `json:"token"`
}

type SharePullLogItem struct {
	ID        int64  `json:"id"`
	ClientIP  string `json:"client_ip"`
	UserAgent string `json:"user_agent"`
	Target    string `json:"target"`
	NodeCount int    `json:"node_count"`
	PulledAt  string `json:"pulled_at"`
}

type SharePullLogsResponse struct {
	Logs []SharePullLogItem `json:"logs"`
}

// --- Internal DB Records ---

type relayEntryRecord struct {
	ID             string
	UserID         string
	Name           string
	Protocol       string
	Server         string
	Port           int
	SNI            string
	SkipCertVerify bool
	DefaultAuth    string
	UpMbps         int
	DownMbps       int
	ExtraJSON      string
	Enabled        bool
	SortOrder      int
	CreatedAt      time.Time
	UpdatedAt      time.Time
}

type userShareRecord struct {
	ID                string
	UserID            string
	Name              string
	Token             string
	Enabled           bool
	ExpiresAt         *time.Time
	RelayMode         string
	RelayEntryIDs     []string
	RelayAuthOverride string
	BoundProxySource  string
	BoundProxyAccount string
	IncludeSubs       []string
	ExcludeSubs       []string
	Countries         []string
	Platforms         []string
	SelectedNodes     []string
	AllowAllNodes     bool
	MinSpeedKbps      int
	MaxLatencyMs      int
	TopN              int
	ExcludeName       string
	RouteLANViaRelay  bool
	ClashTemplateID   string
	Remark            string
	ExternalSource    string
	ExternalID        string
	PullCount         int64
	LastPulledAt      *time.Time
	LastClientIP      string
	LastUserAgent     string
	CreatedAt         time.Time
	UpdatedAt         time.Time
}

type normalizedRelayInput struct {
	Name           string
	Protocol       string
	Server         string
	Port           int
	SNI            string
	SkipCertVerify bool
	DefaultAuth    string
	UpMbps         int
	DownMbps       int
	ExtraJSON      string
	Enabled        bool
	SortOrder      int
}

func normalizeRelayInputData(
	name, protocol, server string,
	port int,
	sni string,
	skipCert bool,
	defaultAuth string,
	upMbps, downMbps int,
	extraJSON string,
	enabled bool,
	sortOrder int,
) (normalizedRelayInput, error) {
	out := normalizedRelayInput{
		Name:           strings.TrimSpace(name),
		Protocol:       strings.ToLower(strings.TrimSpace(protocol)),
		Server:         strings.TrimSpace(server),
		Port:           port,
		SNI:            strings.TrimSpace(sni),
		SkipCertVerify: skipCert,
		DefaultAuth:    strings.TrimSpace(defaultAuth),
		UpMbps:         max(0, upMbps),
		DownMbps:       max(0, downMbps),
		ExtraJSON:      strings.TrimSpace(extraJSON),
		Enabled:        enabled,
		SortOrder:      sortOrder,
	}
	if out.Name == "" {
		return out, errs.B().Code(errs.InvalidArgument).Msg("入口名称不能为空").Err()
	}
	if !allowedRelayProtocols[out.Protocol] {
		return out, errs.B().Code(errs.InvalidArgument).Msg(fmt.Sprintf("不支持的协议 %q", out.Protocol)).Err()
	}
	if out.Server == "" {
		return out, errs.B().Code(errs.InvalidArgument).Msg("入口地址不能为空").Err()
	}
	if out.Port < 1 || out.Port > 65535 {
		return out, errs.B().Code(errs.InvalidArgument).Msg("端口必须在 1-65535 之间").Err()
	}
	if out.ExtraJSON == "" {
		out.ExtraJSON = "{}"
	} else {
		var obj map[string]any
		if err := json.Unmarshal([]byte(out.ExtraJSON), &obj); err != nil || obj == nil {
			return out, errs.B().Code(errs.InvalidArgument).Msg("附加参数 extra_json 必须是合法 JSON 对象").Err()
		}
	}
	return out, nil
}

func toRelayEntryItem(r relayEntryRecord) RelayEntryItem {
	return RelayEntryItem{
		ID:             r.ID,
		Name:           r.Name,
		Protocol:       r.Protocol,
		Server:         r.Server,
		Port:           r.Port,
		SNI:            r.SNI,
		SkipCertVerify: r.SkipCertVerify,
		HasDefaultAuth: strings.TrimSpace(r.DefaultAuth) != "",
		UpMbps:         r.UpMbps,
		DownMbps:       r.DownMbps,
		ExtraJSON:      r.ExtraJSON,
		Enabled:        r.Enabled,
		SortOrder:      r.SortOrder,
		CreatedAt:      r.CreatedAt.UTC().Format(time.RFC3339),
		UpdatedAt:      r.UpdatedAt.UTC().Format(time.RFC3339),
	}
}

func loadUserRelayEntries(ctx context.Context, userID string) ([]relayEntryRecord, error) {
	rows, err := db.Query(ctx, `
		SELECT id, user_id, name, protocol, server, port, sni, skip_cert_verify,
		       default_auth, up_mbps, down_mbps, extra_json::text, enabled, sort_order,
		       created_at, updated_at
		FROM gateway_relay_entries
		WHERE user_id = $1
		ORDER BY sort_order ASC, created_at ASC
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]relayEntryRecord, 0)
	for rows.Next() {
		var r relayEntryRecord
		if scanErr := rows.Scan(
			&r.ID, &r.UserID, &r.Name, &r.Protocol, &r.Server, &r.Port, &r.SNI, &r.SkipCertVerify,
			&r.DefaultAuth, &r.UpMbps, &r.DownMbps, &r.ExtraJSON, &r.Enabled, &r.SortOrder,
			&r.CreatedAt, &r.UpdatedAt,
		); scanErr != nil {
			return nil, scanErr
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

//encore:api auth method=GET path=/gateway/relay-entries
func ListRelayEntries(ctx context.Context) (*RelayEntriesResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	ownerID := resolveGatewayWorkspaceUserID(claims)
	rows, err := loadUserRelayEntries(ctx, ownerID)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("查询中转入口失败").Err()
	}
	entries := make([]RelayEntryItem, 0, len(rows))
	for _, r := range rows {
		entries = append(entries, toRelayEntryItem(r))
	}
	return &RelayEntriesResponse{Entries: entries}, nil
}

//encore:api auth method=POST path=/gateway/relay-entries
func CreateRelayEntry(ctx context.Context, p *CreateRelayEntryParams) (*RelayEntryItem, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("请求体不能为空").Err()
	}
	in, err := normalizeRelayInputData(
		p.Name, p.Protocol, p.Server, p.Port, p.SNI, p.SkipCertVerify,
		p.DefaultAuth, p.UpMbps, p.DownMbps, p.ExtraJSON, p.Enabled, p.SortOrder,
	)
	if err != nil {
		return nil, err
	}
	ownerID := resolveGatewayWorkspaceUserID(claims)
	id := uuid.New().String()
	now := time.Now().UTC()
	if _, err := db.Exec(ctx, `
		INSERT INTO gateway_relay_entries (
			id, user_id, name, protocol, server, port, sni, skip_cert_verify,
			default_auth, up_mbps, down_mbps, extra_json, enabled, sort_order, created_at, updated_at
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$15)
	`, id, ownerID, in.Name, in.Protocol, in.Server, in.Port, in.SNI, in.SkipCertVerify,
		in.DefaultAuth, in.UpMbps, in.DownMbps, in.ExtraJSON, in.Enabled, in.SortOrder, now,
	); err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("保存中转入口失败").Err()
	}
	item := toRelayEntryItem(relayEntryRecord{
		ID: id, UserID: ownerID, Name: in.Name, Protocol: in.Protocol,
		Server: in.Server, Port: in.Port, SNI: in.SNI, SkipCertVerify: in.SkipCertVerify,
		DefaultAuth: in.DefaultAuth, UpMbps: in.UpMbps, DownMbps: in.DownMbps,
		ExtraJSON: in.ExtraJSON, Enabled: in.Enabled, SortOrder: in.SortOrder,
		CreatedAt: now, UpdatedAt: now,
	})
	return &item, nil
}

//encore:api auth method=PUT path=/gateway/relay-entries/:id
func UpdateRelayEntry(ctx context.Context, id string, p *UpdateRelayEntryParams) (*RelayEntryItem, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("请求体不能为空").Err()
	}
	ownerID := resolveGatewayWorkspaceUserID(claims)
	var existingAuth string
	var createdAt time.Time
	err = db.QueryRow(ctx, `
		SELECT default_auth, created_at
		FROM gateway_relay_entries
		WHERE id = $1 AND user_id = $2
	`, strings.TrimSpace(id), ownerID).Scan(&existingAuth, &createdAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errs.B().Code(errs.NotFound).Msg("中转入口不存在").Err()
	}
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("查询中转入口失败").Err()
	}

	nextAuth := existingAuth
	if p.ClearDefaultAuth {
		nextAuth = ""
	} else if strings.TrimSpace(p.DefaultAuth) != "" {
		nextAuth = strings.TrimSpace(p.DefaultAuth)
	}

	in, err := normalizeRelayInputData(
		p.Name, p.Protocol, p.Server, p.Port, p.SNI, p.SkipCertVerify,
		nextAuth, p.UpMbps, p.DownMbps, p.ExtraJSON, p.Enabled, p.SortOrder,
	)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	if _, err := db.Exec(ctx, `
		UPDATE gateway_relay_entries
		SET name=$3, protocol=$4, server=$5, port=$6, sni=$7, skip_cert_verify=$8,
		    default_auth=$9, up_mbps=$10, down_mbps=$11, extra_json=$12::jsonb,
		    enabled=$13, sort_order=$14, updated_at=$15
		WHERE id=$1 AND user_id=$2
	`, strings.TrimSpace(id), ownerID, in.Name, in.Protocol, in.Server, in.Port, in.SNI, in.SkipCertVerify,
		in.DefaultAuth, in.UpMbps, in.DownMbps, in.ExtraJSON, in.Enabled, in.SortOrder, now,
	); err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("更新中转入口失败").Err()
	}

	item := toRelayEntryItem(relayEntryRecord{
		ID: strings.TrimSpace(id), UserID: ownerID, Name: in.Name, Protocol: in.Protocol,
		Server: in.Server, Port: in.Port, SNI: in.SNI, SkipCertVerify: in.SkipCertVerify,
		DefaultAuth: in.DefaultAuth, UpMbps: in.UpMbps, DownMbps: in.DownMbps,
		ExtraJSON: in.ExtraJSON, Enabled: in.Enabled, SortOrder: in.SortOrder,
		CreatedAt: createdAt, UpdatedAt: now,
	})
	return &item, nil
}

//encore:api auth method=DELETE path=/gateway/relay-entries/:id
func DeleteRelayEntry(ctx context.Context, id string) error {
	claims, err := requireAuthUser()
	if err != nil {
		return err
	}
	ownerID := resolveGatewayWorkspaceUserID(claims)
	res, err := db.Exec(ctx, `DELETE FROM gateway_relay_entries WHERE id = $1 AND user_id = $2`, strings.TrimSpace(id), ownerID)
	if err != nil {
		return errs.B().Code(errs.Internal).Msg("删除中转入口失败").Err()
	}
	if res.RowsAffected() == 0 {
		return errs.B().Code(errs.NotFound).Msg("中转入口不存在").Err()
	}
	return nil
}

// --- User Shares CRUD & Stats ---

func generateShareToken() (string, error) {
	var buf [24]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf[:]), nil
}

func cleanStringSlice(in []string) []string {
	out := make([]string, 0, len(in))
	seen := make(map[string]struct{}, len(in))
	for _, s := range in {
		t := strings.TrimSpace(s)
		if t == "" {
			continue
		}
		if _, ok := seen[t]; ok {
			continue
		}
		seen[t] = struct{}{}
		out = append(out, t)
	}
	return out
}

func marshalStringSlice(in []string) string {
	b, err := json.Marshal(cleanStringSlice(in))
	if err != nil {
		return "[]"
	}
	return string(b)
}

func unmarshalStringSlice(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return []string{}
	}
	var out []string
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return []string{}
	}
	return out
}

type normalizedShareInput struct {
	Name              string
	Enabled           bool
	ExpiresAt         *time.Time
	RelayMode         string
	RelayEntryIDs     []string
	RelayAuthOverride string
	BoundProxySource  string
	BoundProxyAccount string
	IncludeSubs       []string
	ExcludeSubs       []string
	Countries         []string
	Platforms         []string
	SelectedNodes     []string
	AllowAllNodes     bool
	MinSpeedKbps      int
	MaxLatencyMs      int
	TopN              int
	ExcludeName       string
	RouteLANViaRelay  bool
	ClashTemplateID   string
	Remark            string
}

func normalizeShareInputData(
	name string,
	enabled bool,
	expiresAtRaw string,
	relayMode string,
	relayEntryIDs []string,
	relayAuthOverride string,
	boundSource string,
	boundAccount string,
	includeSubs, excludeSubs, countries, platforms, selectedNodes []string,
	allowAllNodes bool,
	minSpeed, maxLat, topN int,
	excludeName string,
	routeLAN bool,
	clashTemplateID string,
	remark string,
) (normalizedShareInput, error) {
	out := normalizedShareInput{
		Name:              strings.TrimSpace(name),
		Enabled:           enabled,
		RelayMode:         strings.ToLower(strings.TrimSpace(relayMode)),
		RelayEntryIDs:     cleanStringSlice(relayEntryIDs),
		RelayAuthOverride: strings.TrimSpace(relayAuthOverride),
		BoundProxySource:  strings.ToLower(strings.TrimSpace(boundSource)),
		BoundProxyAccount: strings.TrimSpace(boundAccount),
		IncludeSubs:       cleanStringSlice(includeSubs),
		ExcludeSubs:       cleanStringSlice(excludeSubs),
		Countries:         cleanStringSlice(countries),
		Platforms:         cleanStringSlice(platforms),
		SelectedNodes:     cleanStringSlice(selectedNodes),
		AllowAllNodes:     allowAllNodes,
		MinSpeedKbps:      max(0, minSpeed),
		MaxLatencyMs:      max(0, maxLat),
		TopN:              max(0, topN),
		ExcludeName:       strings.TrimSpace(excludeName),
		RouteLANViaRelay:  routeLAN,
		ClashTemplateID:   strings.TrimSpace(clashTemplateID),
		Remark:            strings.TrimSpace(remark),
	}
	if out.Name == "" {
		return out, errs.B().Code(errs.InvalidArgument).Msg("分享名称不能为空").Err()
	}
	if out.RelayMode == "" {
		out.RelayMode = "relay"
	}
	if out.RelayMode != "relay" && out.RelayMode != "direct" {
		return out, errs.B().Code(errs.InvalidArgument).Msg("relay_mode 仅支持 relay 或 direct").Err()
	}
	if exp := strings.TrimSpace(expiresAtRaw); exp != "" {
		t, err := time.Parse(time.RFC3339, exp)
		if err != nil {
			// Also accept YYYY-MM-DD date input from date pickers.
			tDate, dErr := time.Parse("2006-01-02", exp)
			if dErr != nil {
				return out, errs.B().Code(errs.InvalidArgument).Msg("expires_at 必须是 RFC3339 或 YYYY-MM-DD 格式").Err()
			}
			endOfDay := tDate.Add(23*time.Hour + 59*time.Minute + 59*time.Second).UTC()
			out.ExpiresAt = &endOfDay
		} else {
			utc := t.UTC()
			out.ExpiresAt = &utc
		}
	}
	if out.ExcludeName != "" {
		if _, err := regexp.Compile(out.ExcludeName); err != nil {
			return out, errs.B().Code(errs.InvalidArgument).Msg(fmt.Sprintf("exclude_name 正则无效: %v", err)).Err()
		}
	}
	return out, nil
}

func scanUserShareRow(scanner interface{ Scan(dest ...any) error }) (userShareRecord, error) {
	var (
		rec             userShareRecord
		relayIDsJSON    string
		incJSON         string
		excJSON         string
		countriesJSON   string
		platformsJSON   string
		selectedJSON    string
		expiresNull     sql.NullTime
		lastPulledNull  sql.NullTime
	)
	err := scanner.Scan(
		&rec.ID, &rec.UserID, &rec.Name, &rec.Token, &rec.Enabled, &expiresNull,
		&rec.RelayMode, &relayIDsJSON, &rec.RelayAuthOverride,
		&rec.BoundProxySource, &rec.BoundProxyAccount,
		&incJSON, &excJSON, &countriesJSON, &platformsJSON, &selectedJSON, &rec.AllowAllNodes,
		&rec.MinSpeedKbps, &rec.MaxLatencyMs, &rec.TopN, &rec.ExcludeName,
		&rec.RouteLANViaRelay, &rec.ClashTemplateID, &rec.Remark, &rec.ExternalSource, &rec.ExternalID,
		&rec.PullCount,
		&lastPulledNull, &rec.LastClientIP, &rec.LastUserAgent,
		&rec.CreatedAt, &rec.UpdatedAt,
	)
	if err != nil {
		return rec, err
	}
	if expiresNull.Valid {
		t := expiresNull.Time.UTC()
		rec.ExpiresAt = &t
	}
	if lastPulledNull.Valid {
		t := lastPulledNull.Time.UTC()
		rec.LastPulledAt = &t
	}
	rec.RelayEntryIDs = unmarshalStringSlice(relayIDsJSON)
	rec.IncludeSubs = unmarshalStringSlice(incJSON)
	rec.ExcludeSubs = unmarshalStringSlice(excJSON)
	rec.Countries = unmarshalStringSlice(countriesJSON)
	rec.Platforms = unmarshalStringSlice(platformsJSON)
	rec.SelectedNodes = unmarshalStringSlice(selectedJSON)
	return rec, nil
}

const userShareSelectCols = `
	id, user_id, name, token, enabled, expires_at,
	relay_mode, relay_entry_ids::text, relay_auth_override,
	bound_proxy_source, bound_proxy_account,
	include_subs::text, exclude_subs::text, countries::text, platforms::text, selected_nodes::text, allow_all_nodes,
	min_speed_kbps, max_latency_ms, top_n, exclude_name,
	route_lan_via_relay, clash_template_id, remark, external_source, external_id,
	pull_count,
	last_pulled_at, last_client_ip, last_user_agent,
	created_at, updated_at
`

type boundAccountSnapshot struct {
	UploadBytes   int64
	DownloadBytes int64
	Online        bool
}

func loadBoundStatsMap(ctx context.Context, shares []userShareRecord) map[string]boundAccountSnapshot {
	out := make(map[string]boundAccountSnapshot)
	needHy2 := false
	for _, s := range shares {
		if strings.TrimSpace(s.BoundProxyAccount) == "" {
			continue
		}
		if s.BoundProxySource == "hysteria2" || s.BoundProxySource == "" {
			needHy2 = true
		}
	}
	if !needHy2 {
		return out
	}

	since := time.Now().UTC().Add(-24 * time.Hour)
	addAccount := func(src, acc string, up, down int64, online bool) {
		key := src + ":" + acc
		cur := out[key]
		cur.UploadBytes += up
		cur.DownloadBytes += down
		if online {
			cur.Online = true
		}
		out[key] = cur
		// Also store un-sourced fallback if exact match without source is needed.
		fbKey := ":" + acc
		fb := out[fbKey]
		fb.UploadBytes += up
		fb.DownloadBytes += down
		if online {
			fb.Online = true
		}
		out[fbKey] = fb
	}

	var tracker *hysteriaStatsTracker
	svcMu.RLock()
	if runtime != nil {
		tracker = runtime.hy2Tracker
	}
	svcMu.RUnlock()
	hyList, _ := queryHysteriaAccounts(ctx, since, tracker)
	for _, a := range hyList {
		addAccount("hysteria2", a.Account, a.CumulativeUploadBytes, a.CumulativeDownBytes, a.Online)
	}
	return out
}

func toUserShareItem(rec userShareRecord, stats map[string]boundAccountSnapshot) UserShareItem {
	item := UserShareItem{
		ID:                   rec.ID,
		Name:                 rec.Name,
		Token:                rec.Token,
		Enabled:              rec.Enabled,
		RelayMode:            rec.RelayMode,
		RelayEntryIDs:        rec.RelayEntryIDs,
		HasRelayAuthOverride: strings.TrimSpace(rec.RelayAuthOverride) != "",
		BoundProxySource:     rec.BoundProxySource,
		BoundProxyAccount:    rec.BoundProxyAccount,
		IncludeSubs:          rec.IncludeSubs,
		ExcludeSubs:          rec.ExcludeSubs,
		Countries:            rec.Countries,
		Platforms:            rec.Platforms,
		SelectedNodes:        rec.SelectedNodes,
		AllowAllNodes:        rec.AllowAllNodes,
		MinSpeedKbps:         rec.MinSpeedKbps,
		MaxLatencyMs:         rec.MaxLatencyMs,
		TopN:                 rec.TopN,
		ExcludeName:          rec.ExcludeName,
		RouteLANViaRelay:     rec.RouteLANViaRelay,
		ClashTemplateID:      rec.ClashTemplateID,
		Remark:               rec.Remark,
		ExternalSource:       rec.ExternalSource,
		ExternalID:           rec.ExternalID,
		PullCount:            rec.PullCount,
		LastClientIP:         rec.LastClientIP,
		LastUserAgent:        rec.LastUserAgent,
		CreatedAt:            rec.CreatedAt.UTC().Format(time.RFC3339),
		UpdatedAt:            rec.UpdatedAt.UTC().Format(time.RFC3339),
	}
	if rec.ExpiresAt != nil {
		item.ExpiresAt = rec.ExpiresAt.UTC().Format(time.RFC3339)
	}
	if rec.LastPulledAt != nil {
		item.LastPulledAt = rec.LastPulledAt.UTC().Format(time.RFC3339)
	}
	if rec.BoundProxyAccount != "" && stats != nil {
		if snap, ok := stats[rec.BoundProxySource+":"+rec.BoundProxyAccount]; ok {
			item.BoundUploadBytes = snap.UploadBytes
			item.BoundDownloadBytes = snap.DownloadBytes
			item.BoundOnline = snap.Online
		}
	}
	return item
}

//encore:api auth method=GET path=/gateway/shares
func ListUserShares(ctx context.Context) (*UserSharesResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	ownerID := resolveGatewayWorkspaceUserID(claims)
	rows, err := db.Query(ctx, `SELECT `+userShareSelectCols+` FROM gateway_user_shares WHERE user_id = $1 ORDER BY created_at DESC`, ownerID)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("查询用户分享失败").Err()
	}
	defer rows.Close()
	recs := make([]userShareRecord, 0)
	for rows.Next() {
		rec, scanErr := scanUserShareRow(rows)
		if scanErr != nil {
			return nil, errs.B().Code(errs.Internal).Msg("读取用户分享失败").Err()
		}
		recs = append(recs, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("读取用户分享失败").Err()
	}

	stats := loadBoundStatsMap(ctx, recs)
	out := make([]UserShareItem, 0, len(recs))
	for _, r := range recs {
		out = append(out, toUserShareItem(r, stats))
	}
	celCfg := loadCelerityConfig()
	return &UserSharesResponse{
		CelerityConfigured: celCfg.APIURL != "" && celCfg.APIKey != "",
		CeleritySubBaseURL: celCfg.SubBaseURL,
		Shares:             out,
	}, nil
}

func validateShareTemplateID(ctx context.Context, ownerID, tplID string) error {
	if tplID == "" {
		return nil
	}
	var exists int
	err := db.QueryRow(ctx, `
		SELECT 1 FROM gateway_clash_templates WHERE id = $1 AND user_id = $2
	`, tplID, ownerID).Scan(&exists)
	if errors.Is(err, sql.ErrNoRows) {
		return errs.B().Code(errs.InvalidArgument).Msg("选择的 Clash 模板不存在").Err()
	}
	if err != nil {
		return errs.B().Code(errs.Internal).Msg("校验 Clash 模板失败").Err()
	}
	return nil
}

func sanitizeRelayAccountSlug(raw string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(raw)) {
		isASCII := (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '_'
		if isASCII {
			b.WriteRune(r)
			prevDash = false
		} else if (r == '-' || r == ' ' || r == '.') && !prevDash && b.Len() > 0 {
			b.WriteByte('-')
			prevDash = true
		}
		if b.Len() >= 24 {
			break
		}
	}
	return strings.Trim(b.String(), "-_")
}

func generateRandomHex(nBytes int) (string, error) {
	buf := make([]byte, nBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func generateRelayPassword(length int) (string, error) {
	const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	maxIdx := big.NewInt(int64(len(alphabet)))
	out := make([]byte, length)
	for i := range out {
		n, err := rand.Int(rand.Reader, maxIdx)
		if err != nil {
			return "", err
		}
		out[i] = alphabet[n.Int64()]
	}
	return string(out), nil
}

func allocateUniqueProxyAccount(ctx context.Context, base string) (string, error) {
	rows, err := db.Query(ctx, `SELECT bound_proxy_account FROM gateway_user_shares WHERE bound_proxy_account <> ''`)
	if err != nil {
		return "", err
	}
	defer rows.Close()

	taken := make(map[string]struct{})
	for rows.Next() {
		var acct string
		if scanErr := rows.Scan(&acct); scanErr == nil {
			taken[strings.ToLower(strings.TrimSpace(acct))] = struct{}{}
		}
	}
	if err := rows.Err(); err != nil {
		return "", err
	}

	cand := base
	if cand == "" {
		suffix, err := generateRandomHex(4)
		if err != nil {
			return "", err
		}
		cand = "u-" + suffix
	}
	if _, exists := taken[strings.ToLower(cand)]; !exists {
		return cand, nil
	}
	for i := 2; i <= 99; i++ {
		next := fmt.Sprintf("%s-%d", cand, i)
		if _, exists := taken[strings.ToLower(next)]; !exists {
			return next, nil
		}
	}
	suffix, err := generateRandomHex(3)
	if err != nil {
		return "", err
	}
	return cand + "-" + suffix, nil
}

//encore:api auth method=POST path=/gateway/shares
func CreateUserShare(ctx context.Context, p *CreateUserShareParams) (*UserShareItem, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("请求体不能为空").Err()
	}
	in, err := normalizeShareInputData(
		p.Name, p.Enabled, p.ExpiresAt, p.RelayMode, p.RelayEntryIDs,
		p.RelayAuthOverride, p.BoundProxySource, p.BoundProxyAccount,
		p.IncludeSubs, p.ExcludeSubs, p.Countries, p.Platforms, p.SelectedNodes, p.AllowAllNodes,
		p.MinSpeedKbps, p.MaxLatencyMs, p.TopN, p.ExcludeName,
		p.RouteLANViaRelay, p.ClashTemplateID, p.Remark,
	)
	if err != nil {
		return nil, err
	}
	ownerID := resolveGatewayWorkspaceUserID(claims)
	if err := validateShareTemplateID(ctx, ownerID, in.ClashTemplateID); err != nil {
		return nil, err
	}
	if in.RelayMode == "relay" && in.RelayAuthOverride == "" {
		baseSlug := sanitizeRelayAccountSlug(in.BoundProxyAccount)
		if baseSlug == "" {
			baseSlug = sanitizeRelayAccountSlug(in.Name)
		}
		account, accErr := allocateUniqueProxyAccount(ctx, baseSlug)
		if accErr != nil {
			return nil, errs.B().Code(errs.Internal).Msg("生成中转账号失败").Err()
		}
		password, passErr := generateRelayPassword(16)
		if passErr != nil {
			return nil, errs.B().Code(errs.Internal).Msg("生成中转密码失败").Err()
		}
		in.RelayAuthOverride = account + ":" + password
		in.BoundProxyAccount = account
		if in.BoundProxySource == "" {
			in.BoundProxySource = "hysteria2"
		}
	}
	token, err := generateShareToken()
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("生成订阅令牌失败").Err()
	}
	id := uuid.New().String()
	now := time.Now().UTC()
	var expNull sql.NullTime
	if in.ExpiresAt != nil {
		expNull = sql.NullTime{Time: *in.ExpiresAt, Valid: true}
	}

	if _, err := db.Exec(ctx, `
		INSERT INTO gateway_user_shares (
			id, user_id, name, token, enabled, expires_at,
			relay_mode, relay_entry_ids, relay_auth_override,
			bound_proxy_source, bound_proxy_account,
			include_subs, exclude_subs, countries, platforms, selected_nodes, allow_all_nodes,
			min_speed_kbps, max_latency_ms, top_n, exclude_name,
			route_lan_via_relay, clash_template_id, remark, created_at, updated_at
		) VALUES (
			$1,$2,$3,$4,$5,$6,
			$7,$8::jsonb,$9,
			$10,$11,
			$12::jsonb,$13::jsonb,$14::jsonb,$15::jsonb,$16::jsonb,$17,
			$18,$19,$20,$21,
			$22,$23,$24,$25,$25
		)
	`, id, ownerID, in.Name, token, in.Enabled, expNull,
		in.RelayMode, marshalStringSlice(in.RelayEntryIDs), in.RelayAuthOverride,
		in.BoundProxySource, in.BoundProxyAccount,
		marshalStringSlice(in.IncludeSubs), marshalStringSlice(in.ExcludeSubs),
		marshalStringSlice(in.Countries), marshalStringSlice(in.Platforms),
		marshalStringSlice(in.SelectedNodes), in.AllowAllNodes,
		in.MinSpeedKbps, in.MaxLatencyMs, in.TopN, in.ExcludeName,
		in.RouteLANViaRelay, in.ClashTemplateID, in.Remark, now,
	); err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("创建用户分享失败").Err()
	}

	rec := userShareRecord{
		ID: id, UserID: ownerID, Name: in.Name, Token: token,
		Enabled: in.Enabled, ExpiresAt: in.ExpiresAt,
		RelayMode: in.RelayMode, RelayEntryIDs: in.RelayEntryIDs, RelayAuthOverride: in.RelayAuthOverride,
		BoundProxySource: in.BoundProxySource, BoundProxyAccount: in.BoundProxyAccount,
		IncludeSubs: in.IncludeSubs, ExcludeSubs: in.ExcludeSubs, Countries: in.Countries, Platforms: in.Platforms,
		SelectedNodes: in.SelectedNodes, AllowAllNodes: in.AllowAllNodes,
		MinSpeedKbps: in.MinSpeedKbps, MaxLatencyMs: in.MaxLatencyMs, TopN: in.TopN, ExcludeName: in.ExcludeName,
		RouteLANViaRelay: in.RouteLANViaRelay, ClashTemplateID: in.ClashTemplateID, Remark: in.Remark,
		CreatedAt: now, UpdatedAt: now,
	}
	stats := loadBoundStatsMap(ctx, []userShareRecord{rec})
	item := toUserShareItem(rec, stats)
	return &item, nil
}

//encore:api auth method=PUT path=/gateway/shares/:id
func UpdateUserShare(ctx context.Context, id string, p *UpdateUserShareParams) (*UserShareItem, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("请求体不能为空").Err()
	}
	ownerID := resolveGatewayWorkspaceUserID(claims)
	existing, err := scanUserShareRow(db.QueryRow(ctx, `SELECT `+userShareSelectCols+` FROM gateway_user_shares WHERE id = $1 AND user_id = $2`, strings.TrimSpace(id), ownerID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errs.B().Code(errs.NotFound).Msg("用户分享不存在").Err()
	}
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("查询用户分享失败").Err()
	}

	nextAuthOverride := existing.RelayAuthOverride
	if p.ClearRelayAuthOverride {
		nextAuthOverride = ""
	} else if strings.TrimSpace(p.RelayAuthOverride) != "" {
		nextAuthOverride = strings.TrimSpace(p.RelayAuthOverride)
	}

	in, err := normalizeShareInputData(
		p.Name, p.Enabled, p.ExpiresAt, p.RelayMode, p.RelayEntryIDs,
		nextAuthOverride, p.BoundProxySource, p.BoundProxyAccount,
		p.IncludeSubs, p.ExcludeSubs, p.Countries, p.Platforms, p.SelectedNodes, p.AllowAllNodes,
		p.MinSpeedKbps, p.MaxLatencyMs, p.TopN, p.ExcludeName,
		p.RouteLANViaRelay, p.ClashTemplateID, p.Remark,
	)
	if err != nil {
		return nil, err
	}
	if err := validateShareTemplateID(ctx, ownerID, in.ClashTemplateID); err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	var expNull sql.NullTime
	if in.ExpiresAt != nil {
		expNull = sql.NullTime{Time: *in.ExpiresAt, Valid: true}
	}
	if _, err := db.Exec(ctx, `
		UPDATE gateway_user_shares
		SET name=$3, enabled=$4, expires_at=$5,
		    relay_mode=$6, relay_entry_ids=$7::jsonb, relay_auth_override=$8,
		    bound_proxy_source=$9, bound_proxy_account=$10,
		    include_subs=$11::jsonb, exclude_subs=$12::jsonb, countries=$13::jsonb, platforms=$14::jsonb,
		    selected_nodes=$15::jsonb, allow_all_nodes=$16,
		    min_speed_kbps=$17, max_latency_ms=$18, top_n=$19, exclude_name=$20,
		    route_lan_via_relay=$21, clash_template_id=$22, remark=$23, updated_at=$24
		WHERE id=$1 AND user_id=$2
	`, existing.ID, ownerID, in.Name, in.Enabled, expNull,
		in.RelayMode, marshalStringSlice(in.RelayEntryIDs), in.RelayAuthOverride,
		in.BoundProxySource, in.BoundProxyAccount,
		marshalStringSlice(in.IncludeSubs), marshalStringSlice(in.ExcludeSubs),
		marshalStringSlice(in.Countries), marshalStringSlice(in.Platforms),
		marshalStringSlice(in.SelectedNodes), in.AllowAllNodes,
		in.MinSpeedKbps, in.MaxLatencyMs, in.TopN, in.ExcludeName,
		in.RouteLANViaRelay, in.ClashTemplateID, in.Remark, now,
	); err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("更新用户分享失败").Err()
	}

	existing.Name = in.Name
	existing.Enabled = in.Enabled
	existing.ExpiresAt = in.ExpiresAt
	existing.RelayMode = in.RelayMode
	existing.RelayEntryIDs = in.RelayEntryIDs
	existing.RelayAuthOverride = in.RelayAuthOverride
	existing.BoundProxySource = in.BoundProxySource
	existing.BoundProxyAccount = in.BoundProxyAccount
	existing.IncludeSubs = in.IncludeSubs
	existing.ExcludeSubs = in.ExcludeSubs
	existing.Countries = in.Countries
	existing.Platforms = in.Platforms
	existing.SelectedNodes = in.SelectedNodes
	existing.AllowAllNodes = in.AllowAllNodes
	existing.MinSpeedKbps = in.MinSpeedKbps
	existing.MaxLatencyMs = in.MaxLatencyMs
	existing.TopN = in.TopN
	existing.ExcludeName = in.ExcludeName
	existing.RouteLANViaRelay = in.RouteLANViaRelay
	existing.ClashTemplateID = in.ClashTemplateID
	existing.Remark = in.Remark
	existing.UpdatedAt = now

	stats := loadBoundStatsMap(ctx, []userShareRecord{existing})
	item := toUserShareItem(existing, stats)
	return &item, nil
}

//encore:api auth method=POST path=/gateway/shares/:id/rotate-token
func RotateUserShareToken(ctx context.Context, id string) (*RotateShareTokenResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	ownerID := resolveGatewayWorkspaceUserID(claims)
	tok, err := generateShareToken()
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("生成新令牌失败").Err()
	}
	res, err := db.Exec(ctx, `
		UPDATE gateway_user_shares SET token = $3, updated_at = NOW()
		WHERE id = $1 AND user_id = $2
	`, strings.TrimSpace(id), ownerID, tok)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("重置令牌失败").Err()
	}
	if res.RowsAffected() == 0 {
		return nil, errs.B().Code(errs.NotFound).Msg("用户分享不存在").Err()
	}
	return &RotateShareTokenResponse{Token: tok}, nil
}

//encore:api auth method=DELETE path=/gateway/shares/:id
func DeleteUserShare(ctx context.Context, id string) error {
	claims, err := requireAuthUser()
	if err != nil {
		return err
	}
	ownerID := resolveGatewayWorkspaceUserID(claims)
	res, err := db.Exec(ctx, `DELETE FROM gateway_user_shares WHERE id = $1 AND user_id = $2`, strings.TrimSpace(id), ownerID)
	if err != nil {
		return errs.B().Code(errs.Internal).Msg("删除用户分享失败").Err()
	}
	if res.RowsAffected() == 0 {
		return errs.B().Code(errs.NotFound).Msg("用户分享不存在").Err()
	}
	return nil
}

//encore:api auth method=GET path=/gateway/shares/:id/logs
func ListUserShareLogs(ctx context.Context, id string) (*SharePullLogsResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	ownerID := resolveGatewayWorkspaceUserID(claims)
	var exists int
	if err := db.QueryRow(ctx, `SELECT 1 FROM gateway_user_shares WHERE id = $1 AND user_id = $2`, strings.TrimSpace(id), ownerID).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, errs.B().Code(errs.NotFound).Msg("用户分享不存在").Err()
		}
		return nil, errs.B().Code(errs.Internal).Msg("查询用户分享失败").Err()
	}

	rows, err := db.Query(ctx, `
		SELECT id, client_ip, user_agent, target, node_count, pulled_at
		FROM gateway_share_pull_logs
		WHERE share_id = $1
		ORDER BY pulled_at DESC
		LIMIT 50
	`, strings.TrimSpace(id))
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("查询拉取记录失败").Err()
	}
	defer rows.Close()

	logs := make([]SharePullLogItem, 0)
	for rows.Next() {
		var item SharePullLogItem
		var pulledAt time.Time
		if scanErr := rows.Scan(&item.ID, &item.ClientIP, &item.UserAgent, &item.Target, &item.NodeCount, &pulledAt); scanErr != nil {
			return nil, errs.B().Code(errs.Internal).Msg("读取拉取记录失败").Err()
		}
		item.PulledAt = pulledAt.UTC().Format(time.RFC3339)
		logs = append(logs, item)
	}
	return &SharePullLogsResponse{Logs: logs}, rows.Err()
}

// --- Hosted Subscription Builder ---

type hostedBuildOpts struct {
	Target            string
	RelayParam        string
	ClashTemplateYAML string
}

type preparedShareProxies struct {
	IsRelay              bool
	AllProxies           []map[string]any
	RelayProxies         []map[string]any
	RelayNames           []string
	OverseasProxies      []map[string]any
	OverseasNames        []string
	AINames              []string
	StreamNames          []string
	ByCountry            map[string][]string
	OtherCountries       []string
	DialerTarget         string
	NeedMultiRelayGroups bool
}

func buildMultiRelayHelperGroups(relayNames []string) []map[string]any {
	selectRelayList := append([]string{"🔁 中转自动故转"}, relayNames...)
	return []map[string]any{
		{
			"name":    "🔁 遵义中转",
			"type":    "select",
			"proxies": selectRelayList,
		},
		{
			"name":     "🔁 中转自动故转",
			"type":     "fallback",
			"proxies":  relayNames,
			"url":      "https://www.gstatic.com/generate_204",
			"interval": 120,
		},
	}
}

func prepareShareHostedProxies(
	share userShareRecord,
	allRelays []relayEntryRecord,
	nodes []checkersvc.ExportedNodeItem,
	opts hostedBuildOpts,
) (*preparedShareProxies, error) {
	isRelay := share.RelayMode != "direct"
	var relays []relayEntryRecord
	if isRelay {
		relays = selectActiveRelays(share, allRelays)
		if len(relays) == 0 {
			return nil, errNoEnabledRelay
		}
	}

	if !shareHasOverseasAssignment(share) {
		nodes = nil
	} else {
		nodes = filterSelectedExportedNodes(nodes, share.SelectedNodes)
	}

	usedNames := make(map[string]int)
	allProxies := make([]map[string]any, 0, len(relays)+len(nodes))
	relayProxies := make([]map[string]any, 0, len(relays))
	relayNames := make([]string, 0, len(relays))
	for _, r := range relays {
		rName := dedupProxyName(usedNames, r.Name)
		relayNames = append(relayNames, rName)
		p := relayEntryToMihomoProxy(r, rName, share.RelayAuthOverride)
		relayProxies = append(relayProxies, p)
		allProxies = append(allProxies, p)
	}

	var dialerTarget string
	needMultiRelayGroups := false
	if isRelay {
		if len(relayNames) == 1 || strings.EqualFold(strings.TrimSpace(opts.RelayParam), "first") {
			dialerTarget = relayNames[0]
		} else {
			dialerTarget = "🔁 遵义中转"
			needMultiRelayGroups = true
		}
	}

	overseasProxies := make([]map[string]any, 0, len(nodes))
	overseasNames := make([]string, 0, len(nodes))
	aiNames := make([]string, 0)
	streamNames := make([]string, 0)
	byCountry := make(map[string][]string)
	otherCountries := make([]string, 0)

	knownCountryCodes := map[string]bool{"HK": true, "JP": true, "US": true, "SG": true, "TW": true}

	for _, n := range nodes {
		var cfg map[string]any
		if err := json.Unmarshal([]byte(n.ConfigJSON), &cfg); err != nil || cfg == nil {
			continue
		}
		desiredName, _ := cfg["name"].(string)
		if desiredName == "" {
			desiredName = n.Name
		}
		name := dedupProxyName(usedNames, desiredName)
		cfg["name"] = name
		if isRelay && dialerTarget != "" {
			cfg["dialer-proxy"] = dialerTarget
		} else {
			delete(cfg, "dialer-proxy")
		}
		allProxies = append(allProxies, cfg)
		overseasProxies = append(overseasProxies, cfg)
		overseasNames = append(overseasNames, name)

		cc := strings.ToUpper(strings.TrimSpace(n.Country))
		if knownCountryCodes[cc] {
			byCountry[cc] = append(byCountry[cc], name)
		} else {
			otherCountries = append(otherCountries, name)
		}

		if slices.Contains(n.UnlockedPlatforms, "claude") ||
			slices.Contains(n.UnlockedPlatforms, "openai") ||
			slices.Contains(n.UnlockedPlatforms, "gemini") {
			aiNames = append(aiNames, name)
		}
		if slices.Contains(n.UnlockedPlatforms, "netflix") ||
			slices.Contains(n.UnlockedPlatforms, "youtube") ||
			slices.Contains(n.UnlockedPlatforms, "youtube_premium") ||
			slices.Contains(n.UnlockedPlatforms, "disney") {
			streamNames = append(streamNames, name)
		}
	}

	return &preparedShareProxies{
		IsRelay:              isRelay,
		AllProxies:           allProxies,
		RelayProxies:         relayProxies,
		RelayNames:           relayNames,
		OverseasProxies:      overseasProxies,
		OverseasNames:        overseasNames,
		AINames:              aiNames,
		StreamNames:          streamNames,
		ByCountry:            byCountry,
		OtherCountries:       otherCountries,
		DialerTarget:         dialerTarget,
		NeedMultiRelayGroups: needMultiRelayGroups,
	}, nil
}

func dedupProxyName(used map[string]int, desired string) string {
	base := strings.TrimSpace(desired)
	if base == "" {
		base = "Node"
	}
	if _, exists := used[base]; !exists {
		used[base] = 1
		return base
	}
	n := used[base] + 1
	for {
		cand := fmt.Sprintf("%s #%d", base, n)
		if _, exists := used[cand]; !exists {
			used[base] = n
			used[cand] = 1
			return cand
		}
		n++
	}
}

func relayEntryToMihomoProxy(r relayEntryRecord, name, authOverride string) map[string]any {
	auth := strings.TrimSpace(authOverride)
	if auth == "" {
		auth = strings.TrimSpace(r.DefaultAuth)
	}

	proxy := map[string]any{
		"name":   name,
		"type":   r.Protocol,
		"server": r.Server,
		"port":   r.Port,
	}

	if strings.TrimSpace(r.ExtraJSON) != "" && strings.TrimSpace(r.ExtraJSON) != "{}" {
		var extra map[string]any
		if json.Unmarshal([]byte(r.ExtraJSON), &extra) == nil && extra != nil {
			for k, v := range extra {
				if k == "name" || k == "type" || k == "server" || k == "port" {
					continue
				}
				proxy[k] = v
			}
		}
	}

	switch r.Protocol {
	case "hysteria2":
		if auth != "" {
			proxy["password"] = auth
		}
		if r.UpMbps > 0 {
			proxy["up"] = fmt.Sprintf("%d Mbps", r.UpMbps)
		}
		if r.DownMbps > 0 {
			proxy["down"] = fmt.Sprintf("%d Mbps", r.DownMbps)
		}
	case "vless":
		if auth != "" {
			proxy["uuid"] = auth
		}
		if _, ok := proxy["tls"]; !ok {
			proxy["tls"] = true
		}
		if r.SNI != "" {
			if _, ok := proxy["servername"]; !ok {
				proxy["servername"] = r.SNI
			}
		}
	case "anytls":
		if auth != "" {
			proxy["password"] = auth
		}
		if _, ok := proxy["alpn"]; !ok {
			proxy["alpn"] = []string{"h2", "http/1.1"}
		}
	case "trojan":
		if auth != "" {
			proxy["password"] = auth
		}
	case "ss":
		if _, ok := proxy["cipher"]; !ok {
			proxy["cipher"] = "aes-256-gcm"
		}
		if auth != "" {
			proxy["password"] = auth
		}
	case "socks5":
		if auth != "" {
			if user, pass, found := strings.Cut(auth, ":"); found {
				proxy["username"] = user
				proxy["password"] = pass
			} else {
				proxy["username"] = auth
			}
		}
	}

	if r.SNI != "" {
		if _, ok := proxy["sni"]; !ok {
			proxy["sni"] = r.SNI
		}
	}
	if r.SkipCertVerify {
		proxy["skip-cert-verify"] = true
	}
	if _, ok := proxy["udp"]; !ok {
		proxy["udp"] = true
	}
	return proxy
}

type countryBucketSpec struct {
	Code  string
	Group string
}

var hostedCountryGroups = []countryBucketSpec{
	{Code: "HK", Group: "🇭🇰 香港"},
	{Code: "JP", Group: "🇯🇵 日本"},
	{Code: "US", Group: "🇺🇸 美国"},
	{Code: "SG", Group: "🇸🇬 新加坡"},
	{Code: "TW", Group: "🇹🇼 台湾"},
}

func selectActiveRelays(share userShareRecord, allRelays []relayEntryRecord) []relayEntryRecord {
	enabledRelays := make([]relayEntryRecord, 0, len(allRelays))
	byID := make(map[string]relayEntryRecord, len(allRelays))
	for _, r := range allRelays {
		if r.Enabled {
			enabledRelays = append(enabledRelays, r)
			byID[r.ID] = r
		}
	}
	if len(share.RelayEntryIDs) == 0 {
		return enabledRelays
	}
	selected := make([]relayEntryRecord, 0, len(share.RelayEntryIDs))
	for _, id := range share.RelayEntryIDs {
		if r, ok := byID[id]; ok {
			selected = append(selected, r)
		}
	}
	return selected
}

func filterSelectedExportedNodes(nodes []checkersvc.ExportedNodeItem, selected []string) []checkersvc.ExportedNodeItem {
	if len(selected) == 0 {
		return nodes
	}
	want := make(map[string]struct{}, len(selected))
	for _, s := range selected {
		if t := strings.TrimSpace(s); t != "" {
			want[t] = struct{}{}
		}
	}
	if len(want) == 0 {
		return nodes
	}
	out := make([]checkersvc.ExportedNodeItem, 0, len(selected))
	for _, n := range nodes {
		if _, ok := want[n.Name]; ok {
			out = append(out, n)
			continue
		}
		if _, ok := want[n.RawName]; ok {
			out = append(out, n)
		}
	}
	return out
}

func detectShareTarget(rawTarget, userAgent string) string {
	t := strings.ToLower(strings.TrimSpace(rawTarget))
	if t != "" {
		return t
	}
	ua := strings.ToLower(userAgent)
	if strings.Contains(ua, "clash") ||
		strings.Contains(ua, "mihomo") ||
		strings.Contains(ua, "stash") ||
		strings.Contains(ua, "flclash") ||
		strings.Contains(ua, "surge") {
		return "mihomo"
	}
	if strings.Contains(ua, "shadowrocket") ||
		strings.Contains(ua, "v2ray") ||
		strings.Contains(ua, "streisand") ||
		strings.Contains(ua, "happ") ||
		strings.Contains(ua, "quantumult") {
		return "base64"
	}
	return "mihomo"
}

func shareHasOverseasAssignment(s userShareRecord) bool {
	return s.AllowAllNodes ||
		len(s.SelectedNodes) > 0 ||
		len(s.IncludeSubs) > 0 ||
		len(s.Countries) > 0 ||
		len(s.Platforms) > 0
}

func buildHostedMihomoProfile(
	share userShareRecord,
	allRelays []relayEntryRecord,
	nodes []checkersvc.ExportedNodeItem,
	opts hostedBuildOpts,
) ([]byte, int, error) {
	prep, err := prepareShareHostedProxies(share, allRelays, nodes, opts)
	if err != nil {
		return nil, 0, err
	}

	isRelay := prep.IsRelay
	allProxies := prep.AllProxies
	relayProxies := prep.RelayProxies
	relayNames := prep.RelayNames
	overseasProxies := prep.OverseasProxies
	overseasNames := prep.OverseasNames
	aiNames := prep.AINames
	streamNames := prep.StreamNames
	byCountry := prep.ByCountry
	otherCountries := prep.OtherCountries
	dialerTarget := prep.DialerTarget
	needMultiRelayGroups := prep.NeedMultiRelayGroups

	target := strings.ToLower(strings.TrimSpace(opts.Target))
	if target == "" {
		target = "mihomo"
	}

	switch target {
	case "base64":
		lines := make([]string, 0, len(relayProxies)+len(overseasProxies))
		relayPrefix := ""
		if len(overseasProxies) > 0 {
			relayPrefix = "[中转] "
		}
		for _, p := range relayProxies {
			if uri := shareProxyToURI(p, relayPrefix); uri != "" {
				lines = append(lines, uri)
			}
		}
		for _, p := range overseasProxies {
			if uri := shareProxyToURI(p, ""); uri != "" {
				lines = append(lines, uri)
			}
		}
		encoded := base64.StdEncoding.EncodeToString([]byte(strings.Join(lines, "\n")))
		return []byte(encoded), len(overseasProxies), nil
	case "clash-raw":
		b, err := yaml.Marshal(map[string]any{"proxies": allProxies})
		return b, len(overseasProxies), err
	}

	if tplYAML := strings.TrimSpace(opts.ClashTemplateYAML); tplYAML != "" {
		var extraGroups []map[string]any
		if len(overseasNames) > 0 && needMultiRelayGroups {
			extraGroups = buildMultiRelayHelperGroups(relayNames)
		}
		rendered, _, _, renderErr := renderClashTemplateYAML(
			opts.ClashTemplateYAML, allProxies, relayNames, overseasNames, extraGroups,
		)
		if renderErr == nil {
			return rendered, len(overseasProxies), nil
		}
		rlog.Warn("clash template rendering failed, falling back to built-in generator",
			"share_id", share.ID, "template_id", share.ClashTemplateID, "err", renderErr)
	}

	// Build complete Mihomo client configuration.
	activeCountryGroupNames := make([]string, 0, len(hostedCountryGroups)+1)
	countryGroupDefs := make([]map[string]any, 0, len(hostedCountryGroups)+1)
	for _, spec := range hostedCountryGroups {
		list := byCountry[spec.Code]
		if len(list) == 0 {
			continue
		}
		activeCountryGroupNames = append(activeCountryGroupNames, spec.Group)
		countryGroupDefs = append(countryGroupDefs, map[string]any{
			"name":      spec.Group,
			"type":      "url-test",
			"proxies":   list,
			"url":       "https://www.gstatic.com/generate_204",
			"interval":  300,
			"tolerance": 50,
		})
	}
	if len(otherCountries) > 0 {
		activeCountryGroupNames = append(activeCountryGroupNames, "🌐 其他地区")
		countryGroupDefs = append(countryGroupDefs, map[string]any{
			"name":      "🌐 其他地区",
			"type":      "url-test",
			"proxies":   otherCountries,
			"url":       "https://www.gstatic.com/generate_204",
			"interval":  300,
			"tolerance": 50,
		})
	}

	var proxyGroups []map[string]any
	if len(overseasNames) == 0 {
		nodeSelectProxies := make([]string, 0, len(relayNames)+2)
		if needMultiRelayGroups {
			nodeSelectProxies = append(nodeSelectProxies, "🔁 遵义中转")
			nodeSelectProxies = append(nodeSelectProxies, relayNames...)
		} else if isRelay && dialerTarget != "" {
			nodeSelectProxies = append(nodeSelectProxies, dialerTarget)
		}
		nodeSelectProxies = append(nodeSelectProxies, "DIRECT")
		proxyGroups = []map[string]any{
			{
				"name":    "🚀 节点选择",
				"type":    "select",
				"proxies": nodeSelectProxies,
			},
		}
	} else {
		autoProxies := append([]string{}, overseasNames...)

		nodeSelectProxies := []string{"⚡ 自动智选"}
		nodeSelectProxies = append(nodeSelectProxies, activeCountryGroupNames...)
		nodeSelectProxies = append(nodeSelectProxies, overseasNames...)
		if isRelay && dialerTarget != "" {
			nodeSelectProxies = append(nodeSelectProxies, dialerTarget)
		}
		nodeSelectProxies = append(nodeSelectProxies, "DIRECT")

		if len(aiNames) == 0 {
			aiNames = overseasNames
		}
		aiGroupProxies := []string{"🚀 节点选择", "⚡ 自动智选"}
		aiGroupProxies = append(aiGroupProxies, aiNames...)
		aiGroupProxies = append(aiGroupProxies, "DIRECT")

		if len(streamNames) == 0 {
			streamNames = overseasNames
		}
		streamGroupProxies := []string{"🚀 节点选择", "⚡ 自动智选"}
		streamGroupProxies = append(streamGroupProxies, streamNames...)
		streamGroupProxies = append(streamGroupProxies, "DIRECT")

		proxyGroups = []map[string]any{
			{
				"name":    "🚀 节点选择",
				"type":    "select",
				"proxies": nodeSelectProxies,
			},
			{
				"name":      "⚡ 自动智选",
				"type":      "url-test",
				"proxies":   autoProxies,
				"url":       "https://www.gstatic.com/generate_204",
				"interval":  300,
				"tolerance": 50,
			},
			{
				"name":    "🤖 AI 服务",
				"type":    "select",
				"proxies": aiGroupProxies,
			},
			{
				"name":    "📺 流媒体",
				"type":    "select",
				"proxies": streamGroupProxies,
			},
		}
		proxyGroups = append(proxyGroups, countryGroupDefs...)
	}

	if needMultiRelayGroups {
		proxyGroups = append(proxyGroups, buildMultiRelayHelperGroups(relayNames)...)
	}

	rules := make([]string, 0, 64)
	if isRelay && share.RouteLANViaRelay && dialerTarget != "" {
		rules = append(rules,
			"DOMAIN,oversea.rhzy.ai,DIRECT",
			"DOMAIN,oversea.rhdata.cn,DIRECT",
			"DOMAIN,np.rhzy.ai,DIRECT",
			"DOMAIN,np.rhdata.cn,DIRECT",
			fmt.Sprintf("DOMAIN-SUFFIX,rhdata.cn,%s", dialerTarget),
			fmt.Sprintf("DOMAIN-SUFFIX,rhzy.ai,%s", dialerTarget),
			fmt.Sprintf("IP-CIDR,10.0.0.0/8,%s,no-resolve", dialerTarget),
			fmt.Sprintf("IP-CIDR,192.168.10.0/23,%s,no-resolve", dialerTarget),
			fmt.Sprintf("IP-CIDR,192.168.20.0/23,%s,no-resolve", dialerTarget),
			fmt.Sprintf("IP-CIDR,192.168.99.0/24,%s,no-resolve", dialerTarget),
		)
	}
	rules = append(rules,
		"IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",
		"IP-CIDR,10.0.0.0/8,DIRECT,no-resolve",
		"IP-CIDR,172.16.0.0/12,DIRECT,no-resolve",
		"IP-CIDR,192.168.0.0/16,DIRECT,no-resolve",
		"GEOIP,PRIVATE,DIRECT,no-resolve",
	)
	if len(overseasNames) > 0 {
		for _, dom := range []string{
			"anthropic.com", "claude.ai", "claude.com", "claudeusercontent.com",
			"openai.com", "chatgpt.com", "oaistatic.com", "oaiusercontent.com",
			"gemini.google.com", "gemini.google", "gemini.gstatic.com",
			"generativelanguage.googleapis.com", "aistudio.google.com",
			"geminiweb-pa.clients6.google.com", "alkalimakersuite-pa.clients6.google.com",
			"aisandbox-pa.googleapis.com", "deepmind.google",
			"antigravity.google", "antigravity.google.com",
			"daily-cloudcode-pa.googleapis.com", "cloudcode-pa.googleapis.com",
			"aicode.googleapis.com", "jetski-webchannel.googleapis.com",
			"x.ai", "grok.com", "perplexity.ai", "cursor.sh", "cursor.com", "copilot.microsoft.com",
		} {
			rules = append(rules, "DOMAIN-SUFFIX,"+dom+",🤖 AI 服务")
		}
		for _, dom := range []string{
			"youtube.com", "googlevideo.com", "ytimg.com",
			"netflix.com", "nflxvideo.net", "disneyplus.com", "dssott.com",
			"spotify.com", "hbo.com", "twitch.tv", "tiktokv.com", "tiktokcdn.com",
		} {
			rules = append(rules, "DOMAIN-SUFFIX,"+dom+",📺 流媒体")
		}
	}
	rules = append(rules,
		"DOMAIN-SUFFIX,cn,DIRECT",
		"GEOIP,CN,DIRECT",
		"MATCH,🚀 节点选择",
	)

	doc := map[string]any{
		"mixed-port":    7890,
		"allow-lan":     false,
		"mode":          "rule",
		"log-level":     "info",
		"ipv6":          false,
		"unified-delay": true,
		"tcp-concurrent": true,
		"sniffer": map[string]any{
			"enable": true,
			"sniff": map[string]any{
				"HTTP": map[string]any{"ports": []int{80, 8080}, "override-destination": true},
				"TLS":  map[string]any{"ports": []int{443, 8443}},
				"QUIC": map[string]any{"ports": []int{443, 8443}},
			},
		},
		"dns": map[string]any{
			"enable":                  true,
			"ipv6":                    false,
			"enhanced-mode":           "fake-ip",
			"fake-ip-range":           "198.18.0.1/16",
			"respect-rules":           true,
			"default-nameserver":      []string{"223.5.5.5", "119.29.29.29"},
			"nameserver":              []string{"https://doh.pub/dns-query", "https://dns.alidns.com/dns-query"},
			"proxy-server-nameserver": []string{"223.5.5.5", "119.29.29.29"},
			"direct-nameserver":       []string{"223.5.5.5", "119.29.29.29"},
			"fallback":                []string{"https://dns.google/dns-query", "https://cloudflare-dns.com/dns-query"},
			"fallback-filter": map[string]any{
				"geoip":      true,
				"geoip-code": "CN",
				"ipcidr":     []string{"240.0.0.0/4"},
			},
		},
		"proxies":      allProxies,
		"proxy-groups": proxyGroups,
		"rules":        rules,
	}

	rawYAML, err := yaml.Marshal(doc)
	return rawYAML, len(overseasProxies), err
}

func shareProxyToURI(p map[string]any, namePrefix string) string {
	ptype, _ := p["type"].(string)
	name, _ := p["name"].(string)
	displayName := namePrefix + name
	server, _ := p["server"].(string)
	port := fmt.Sprint(p["port"])

	switch ptype {
	case "hysteria2":
		password, _ := p["password"].(string)
		q := url.Values{}
		if sni, _ := p["sni"].(string); sni != "" {
			q.Set("sni", sni)
		}
		if skip, _ := p["skip-cert-verify"].(bool); skip {
			q.Set("insecure", "1")
		}
		if obfs, _ := p["obfs"].(string); obfs != "" {
			q.Set("obfs", obfs)
			if op, _ := p["obfs-password"].(string); op != "" {
				q.Set("obfs-password", op)
			}
		}
		q.Set("alpn", "h3")
		userInfo := url.User(password)
		if uName, uPass, hasColon := strings.Cut(password, ":"); hasColon {
			userInfo = url.UserPassword(uName, uPass)
		}
		u := &url.URL{
			Scheme:   "hysteria2",
			User:     userInfo,
			Host:     net.JoinHostPort(server, port),
			RawQuery: q.Encode(),
			Fragment: displayName,
		}
		return u.String()
	case "ss":
		cipher, _ := p["cipher"].(string)
		password, _ := p["password"].(string)
		userinfo := base64.StdEncoding.EncodeToString([]byte(cipher + ":" + password))
		return fmt.Sprintf("ss://%s@%s#%s", userinfo, net.JoinHostPort(server, port), url.PathEscape(displayName))
	case "trojan":
		password, _ := p["password"].(string)
		q := url.Values{}
		if sni, _ := p["sni"].(string); sni != "" {
			q.Set("sni", sni)
		}
		if skip, _ := p["skip-cert-verify"].(bool); skip {
			q.Set("allowInsecure", "1")
		}
		u := &url.URL{
			Scheme:   "trojan",
			User:     url.User(password),
			Host:     net.JoinHostPort(server, port),
			RawQuery: q.Encode(),
			Fragment: displayName,
		}
		return u.String()
	case "vless":
		uuidVal, _ := p["uuid"].(string)
		q := url.Values{}
		if network, _ := p["network"].(string); network != "" {
			q.Set("type", network)
		}
		if tlsVal, _ := p["tls"].(bool); tlsVal {
			q.Set("security", "tls")
		}
		if ro, ok := p["reality-opts"].(map[string]any); ok && len(ro) > 0 {
			q.Set("security", "reality")
			if pbk, _ := ro["public-key"].(string); pbk != "" {
				q.Set("pbk", pbk)
			}
			if sid, _ := ro["short-id"].(string); sid != "" {
				q.Set("sid", sid)
			}
		}
		if sni, _ := p["servername"].(string); sni != "" {
			q.Set("sni", sni)
		} else if sni, _ := p["sni"].(string); sni != "" {
			q.Set("sni", sni)
		}
		if flow, _ := p["flow"].(string); flow != "" {
			q.Set("flow", flow)
		}
		if ws, ok := p["ws-opts"].(map[string]any); ok {
			if path, _ := ws["path"].(string); path != "" {
				q.Set("path", path)
			}
			if hdrs, ok := ws["headers"].(map[string]any); ok {
				if host, _ := hdrs["Host"].(string); host != "" {
					q.Set("host", host)
				}
			}
		}
		u := &url.URL{
			Scheme:   "vless",
			User:     url.User(uuidVal),
			Host:     net.JoinHostPort(server, port),
			RawQuery: q.Encode(),
			Fragment: displayName,
		}
		return u.String()
	case "anytls":
		password, _ := p["password"].(string)
		q := url.Values{}
		if sni, _ := p["sni"].(string); sni != "" {
			q.Set("sni", sni)
		}
		u := &url.URL{
			Scheme:   "anytls",
			User:     url.User(password),
			Host:     net.JoinHostPort(server, port),
			RawQuery: q.Encode(),
			Fragment: displayName,
		}
		return u.String()
	case "vmess":
		uuidVal, _ := p["uuid"].(string)
		network, _ := p["network"].(string)
		aid := 0
		if v, ok := p["alterId"].(int); ok {
			aid = v
		}
		obj := map[string]any{
			"v": "2", "ps": displayName, "add": server, "port": port,
			"id": uuidVal, "aid": aid, "net": network, "type": "none",
			"host": "", "path": "", "tls": "",
		}
		if tlsVal, ok := p["tls"].(bool); ok && tlsVal {
			obj["tls"] = "tls"
		}
		raw, _ := json.Marshal(obj)
		return "vmess://" + base64.StdEncoding.EncodeToString(raw)
	}
	return ""
}

func shareClientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		first := strings.TrimSpace(strings.SplitN(xff, ",", 2)[0])
		if host, _, err := net.SplitHostPort(first); err == nil {
			return host
		}
		return first
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}

// ServeUserShare generates and serves the hosted Mihomo/Clash profile for a user share token.
//
//encore:api public raw method=GET path=/gateway/sub/:token
func ServeUserShare(w http.ResponseWriter, req *http.Request) {
	ctx := req.Context()
	token := strings.TrimSpace(req.PathValue("token"))
	if token == "" {
		parts := strings.Split(strings.Trim(req.URL.Path, "/"), "/")
		if len(parts) >= 3 && parts[0] == "gateway" && parts[1] == "sub" {
			token = strings.TrimSpace(parts[2])
		}
	}
	if token == "" {
		http.Error(w, "token required", http.StatusBadRequest)
		return
	}

	share, err := scanUserShareRow(db.QueryRow(ctx, `SELECT `+userShareSelectCols+` FROM gateway_user_shares WHERE token = $1`, token))
	if errors.Is(err, sql.ErrNoRows) {
		http.Error(w, "share not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "failed to load share", http.StatusInternalServerError)
		return
	}
	if !share.Enabled {
		http.Error(w, "share disabled", http.StatusForbidden)
		return
	}
	if share.ExpiresAt != nil && time.Now().UTC().After(*share.ExpiresAt) {
		http.Error(w, "share expired", http.StatusForbidden)
		return
	}

	relays, err := loadUserRelayEntries(ctx, share.UserID)
	if err != nil {
		http.Error(w, "failed to load relay entries", http.StatusInternalServerError)
		return
	}

	var exportedNodes []checkersvc.ExportedNodeItem
	if shareHasOverseasAssignment(share) {
		exportedResp, err := checkersvc.ExportFilteredNodes(ctx, &checkersvc.ExportNodesParams{
			UserID:       share.UserID,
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
			http.Error(w, "failed to export nodes", http.StatusInternalServerError)
			return
		}
		exportedNodes = exportedResp.Nodes
	}

	q := req.URL.Query()
	target := detectShareTarget(q.Get("target"), req.UserAgent())
	relayParam := strings.TrimSpace(q.Get("relay"))

	var clashTemplateYAML string
	if target == "mihomo" && strings.TrimSpace(share.ClashTemplateID) != "" {
		err := db.QueryRow(ctx, `
			SELECT yaml_content FROM gateway_clash_templates
			WHERE id = $1 AND user_id = $2
		`, share.ClashTemplateID, share.UserID).Scan(&clashTemplateYAML)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			rlog.Warn("failed to load clash template for share", "share_id", share.ID, "template_id", share.ClashTemplateID, "err", err)
		}
	}

	payload, nodeCount, err := buildHostedMihomoProfile(share, relays, exportedNodes, hostedBuildOpts{
		Target:            target,
		RelayParam:        relayParam,
		ClashTemplateYAML: clashTemplateYAML,
	})
	if err != nil {
		if errors.Is(err, errNoEnabledRelay) {
			http.Error(w, err.Error(), http.StatusServiceUnavailable)
			return
		}
		http.Error(w, "failed to build hosted profile", http.StatusInternalServerError)
		return
	}

	// Best-effort traffic quota header from bound account.
	stats := loadBoundStatsMap(ctx, []userShareRecord{share})
	var upBytes, downBytes int64
	if share.BoundProxyAccount != "" {
		if snap, ok := stats[share.BoundProxySource+":"+share.BoundProxyAccount]; ok {
			upBytes = snap.UploadBytes
			downBytes = snap.DownloadBytes
		}
	}
	userInfo := fmt.Sprintf("upload=%d; download=%d; total=0", upBytes, downBytes)
	if share.ExpiresAt != nil {
		userInfo += fmt.Sprintf("; expire=%d", share.ExpiresAt.Unix())
	}

	switch target {
	case "base64":
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	default:
		w.Header().Set("Content-Type", "text/yaml; charset=utf-8")
		safeFile := strings.NewReplacer(`"`, "", "\r", "", "\n", "").Replace(share.Name)
		if safeFile == "" {
			safeFile = "nodeplane"
		}
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s.yaml"`, safeFile))
	}
	w.Header().Set("Profile-Title", "base64:"+base64.StdEncoding.EncodeToString([]byte(share.Name)))
	w.Header().Set("Profile-Update-Interval", "6")
	w.Header().Set("Subscription-Userinfo", userInfo)
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(payload)

	// Record pull audit best-effort.
	clientIP := shareClientIP(req)
	ua := strings.TrimSpace(req.UserAgent())
	if len(ua) > 300 {
		ua = ua[:300]
	}
	_, _ = db.Exec(ctx, `
		INSERT INTO gateway_share_pull_logs (share_id, client_ip, user_agent, target, node_count, pulled_at)
		VALUES ($1, $2, $3, $4, $5, NOW())
	`, share.ID, clientIP, ua, target, nodeCount)
	_, _ = db.Exec(ctx, `
		UPDATE gateway_user_shares
		SET pull_count = pull_count + 1,
		    last_pulled_at = NOW(),
		    last_client_ip = $2,
		    last_user_agent = $3
		WHERE id = $1
	`, share.ID, clientIP, ua)
}
