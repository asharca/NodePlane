package gateway

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"encore.dev/beta/errs"
	"github.com/google/uuid"

	checkersvc "subs-check-re/services/checker"
)

const (
	celerityExternalSource     = "celerity"
	celerityLANTemplateID      = "6a6f5119510f0ef27167b584"
	defaultCeleritySubBaseURL  = "https://oversea.rhzy.ai/api/files"
)

type celerityConfig struct {
	APIURL     string
	APIKey     string
	SubBaseURL string
}

func loadCelerityConfig() celerityConfig {
	apiURL := strings.TrimRight(strings.TrimSpace(os.Getenv("CELERITY_API_URL")), "/")
	apiKey := strings.TrimSpace(os.Getenv("CELERITY_API_KEY"))
	subBase := strings.TrimRight(strings.TrimSpace(os.Getenv("CELERITY_SUB_BASE_URL")), "/")
	if subBase == "" && apiURL != "" {
		subBase = apiURL + "/api/files"
	}
	return celerityConfig{
		APIURL:     apiURL,
		APIKey:     apiKey,
		SubBaseURL: subBase,
	}
}

type SyncCelerityResponse struct {
	RelaySynced  int    `json:"relay_synced"`
	UsersCreated int    `json:"users_created"`
	UsersUpdated int    `json:"users_updated"`
	TotalUsers   int    `json:"total_users"`
	SubBaseURL   string `json:"sub_base_url"`
}

type AvailableNodeItem struct {
	Name              string   `json:"name"`
	RawName           string   `json:"raw_name"`
	SubName           string   `json:"sub_name"`
	Country           string   `json:"country"`
	SpeedKbps         int      `json:"speed_kbps"`
	LatencyMs         int      `json:"latency_ms"`
	UnlockedPlatforms []string `json:"unlocked_platforms"`
}

type AvailableNodesResponse struct {
	Nodes []AvailableNodeItem `json:"nodes"`
}

type celerityRef struct {
	ID string `json:"_id"`
}

type celerityNodeDoc struct {
	ID     string        `json:"_id"`
	Type   string        `json:"type"`
	Name   string        `json:"name"`
	IP     string        `json:"ip"`
	Domain string        `json:"domain"`
	SNI    string        `json:"sni"`
	Port   int           `json:"port"`
	Active bool          `json:"active"`
	Groups []celerityRef `json:"groups"`
}

type celerityUserDoc struct {
	ID                string          `json:"_id"`
	UserID            string          `json:"userId"`
	Username          string          `json:"username"`
	Password          string          `json:"password"`
	Enabled           bool            `json:"enabled"`
	Groups            []celerityRef   `json:"groups"`
	Nodes             []celerityRef   `json:"nodes"`
	ExpireAt          *string         `json:"expireAt"`
	SubscriptionToken string          `json:"subscriptionToken"`
	ClashTemplate     json.RawMessage `json:"clashTemplate"`
}

type celerityUsersPayload struct {
	Users []celerityUserDoc `json:"users"`
}

func parseCelerityTemplateID(raw json.RawMessage) string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return ""
	}
	var asStr string
	if json.Unmarshal(raw, &asStr) == nil {
		return strings.TrimSpace(asStr)
	}
	var asObj celerityRef
	if json.Unmarshal(raw, &asObj) == nil {
		return strings.TrimSpace(asObj.ID)
	}
	return ""
}

func formatCelerityDisplayName(username, userID string) string {
	un := strings.TrimSpace(username)
	uid := strings.TrimSpace(userID)
	if un == "" {
		return uid
	}
	if uid == "" || strings.EqualFold(un, uid) {
		return un
	}
	return fmt.Sprintf("%s (%s)", un, uid)
}

func resolveCelerityServerHost(domain, ip string) string {
	if d := strings.TrimSpace(domain); d != "" {
		return d
	}
	return strings.TrimSpace(ip)
}

func resolveCeleritySNI(sni, domain string) string {
	if s := strings.TrimSpace(sni); s != "" {
		return s
	}
	return strings.TrimSpace(domain)
}

func fetchCelerityJSON(ctx context.Context, cfg celerityConfig, path string, dst any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, cfg.APIURL+path, nil)
	if err != nil {
		return err
	}
	req.Header.Set("X-API-Key", cfg.APIKey)
	req.Header.Set("Accept", "application/json")

	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("celerity HTTP %d on %s", resp.StatusCode, path)
	}
	return json.Unmarshal(raw, dst)
}

func mapCelerityUserRelays(u celerityUserDoc, groupToRelays map[string][]string, nodeToRelay map[string]string) []string {
	out := make([]string, 0)
	seen := make(map[string]struct{})
	add := func(id string) {
		if id == "" {
			return
		}
		if _, ok := seen[id]; ok {
			return
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	for _, g := range u.Groups {
		for _, rid := range groupToRelays[g.ID] {
			add(rid)
		}
	}
	for _, n := range u.Nodes {
		add(nodeToRelay[n.ID])
	}
	return out
}

//encore:api auth method=POST path=/gateway/celerity/sync
func SyncCelerityUsers(ctx context.Context) (*SyncCelerityResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	cfg := loadCelerityConfig()
	if cfg.APIURL == "" || cfg.APIKey == "" {
		return nil, errs.B().Code(errs.FailedPrecondition).Msg("未配置 CELERITY_API_URL 或 CELERITY_API_KEY").Err()
	}

	var nodes []celerityNodeDoc
	if err := fetchCelerityJSON(ctx, cfg, "/api/nodes", &nodes); err != nil {
		return nil, errs.B().Code(errs.Unavailable).Msg(fmt.Sprintf("拉取 Celerity 节点失败: %v", err)).Err()
	}
	var usersPayload celerityUsersPayload
	if err := fetchCelerityJSON(ctx, cfg, "/api/users?limit=500", &usersPayload); err != nil {
		return nil, errs.B().Code(errs.Unavailable).Msg(fmt.Sprintf("拉取 Celerity 用户失败: %v", err)).Err()
	}

	now := time.Now().UTC()
	groupToRelays := make(map[string][]string)
	nodeToRelay := make(map[string]string)
	relayCount := 0

	for idx, n := range nodes {
		proto := strings.ToLower(strings.TrimSpace(n.Type))
		if proto == "hysteria" {
			proto = "hysteria2"
		}
		if proto != "hysteria2" {
			continue
		}
		server := resolveCelerityServerHost(n.Domain, n.IP)
		if server == "" || n.Port < 1 || n.Port > 65535 {
			continue
		}
		sni := resolveCeleritySNI(n.SNI, n.Domain)
		relayID := uuid.New().String()
		var storedID string
		if err := db.QueryRow(ctx, `
			INSERT INTO gateway_relay_entries (
				id, user_id, name, protocol, server, port, sni, skip_cert_verify,
				default_auth, up_mbps, down_mbps, extra_json, enabled, sort_order,
				external_source, external_id, created_at, updated_at
			) VALUES (
				$1,$2,$3,$4,$5,$6,$7,false,
				'',0,0,'{"alpn":["h3"]}'::jsonb,$8,$9,
				$10,$11,$12,$12
			)
			ON CONFLICT (user_id, external_source, external_id) WHERE external_source <> ''
			DO UPDATE SET
				name = EXCLUDED.name,
				protocol = EXCLUDED.protocol,
				server = EXCLUDED.server,
				port = EXCLUDED.port,
				sni = EXCLUDED.sni,
				extra_json = EXCLUDED.extra_json,
				enabled = EXCLUDED.enabled,
				sort_order = EXCLUDED.sort_order,
				updated_at = EXCLUDED.updated_at
			RETURNING id
		`, relayID, claims.UserID, strings.TrimSpace(n.Name), proto, server, n.Port, sni,
			n.Active, idx, celerityExternalSource, n.ID, now,
		).Scan(&storedID); err != nil {
			return nil, errs.B().Code(errs.Internal).Msg(fmt.Sprintf("同步中转节点 %q 失败", n.Name)).Err()
		}
		relayCount++
		nodeToRelay[n.ID] = storedID
		for _, g := range n.Groups {
			if g.ID != "" {
				groupToRelays[g.ID] = append(groupToRelays[g.ID], storedID)
			}
		}
	}

	createdCount := 0
	updatedCount := 0
	for _, u := range usersPayload.Users {
		if strings.TrimSpace(u.UserID) == "" {
			continue
		}
		token := strings.TrimSpace(u.SubscriptionToken)
		if token == "" {
			var genErr error
			token, genErr = generateShareToken()
			if genErr != nil {
				return nil, errs.B().Code(errs.Internal).Msg("生成订阅令牌失败").Err()
			}
		}
		var expNull sql.NullTime
		if u.ExpireAt != nil && strings.TrimSpace(*u.ExpireAt) != "" {
			if parsed, pErr := time.Parse(time.RFC3339, strings.TrimSpace(*u.ExpireAt)); pErr == nil {
				expNull = sql.NullTime{Time: parsed.UTC(), Valid: true}
			}
		}

		relayIDs := mapCelerityUserRelays(u, groupToRelays, nodeToRelay)
		relayAuth := strings.TrimSpace(u.UserID) + ":" + u.Password
		routeLAN := parseCelerityTemplateID(u.ClashTemplate) == celerityLANTemplateID
		shareName := formatCelerityDisplayName(u.Username, u.UserID)

		var inserted bool
		err := db.QueryRow(ctx, `
			INSERT INTO gateway_user_shares (
				id, user_id, name, token, enabled, expires_at,
				relay_mode, relay_entry_ids, relay_auth_override,
				bound_proxy_source, bound_proxy_account,
				include_subs, exclude_subs, countries, platforms, selected_nodes, allow_all_nodes,
				min_speed_kbps, max_latency_ms, top_n, exclude_name,
				route_lan_via_relay, remark, external_source, external_id,
				created_at, updated_at
			) VALUES (
				$1,$2,$3,$4,$5,$6,
				'relay',$7::jsonb,$8,
				'hysteria2',$9,
				'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,false,
				0,0,0,'',
				$10,'从 Celerity 自动同步',$11,$12,
				$13,$13
			)
			ON CONFLICT (user_id, external_source, external_id) WHERE external_source <> ''
			DO UPDATE SET
				name = EXCLUDED.name,
				token = EXCLUDED.token,
				enabled = EXCLUDED.enabled,
				expires_at = EXCLUDED.expires_at,
				relay_entry_ids = EXCLUDED.relay_entry_ids,
				relay_auth_override = EXCLUDED.relay_auth_override,
				bound_proxy_source = EXCLUDED.bound_proxy_source,
				bound_proxy_account = EXCLUDED.bound_proxy_account,
				updated_at = EXCLUDED.updated_at
			RETURNING (xmax = 0)
		`, uuid.New().String(), claims.UserID, shareName, token, u.Enabled, expNull,
			marshalStringSlice(relayIDs), relayAuth, u.UserID,
			routeLAN, celerityExternalSource, u.UserID, now,
		).Scan(&inserted)
		if err != nil {
			return nil, errs.B().Code(errs.Internal).Msg(fmt.Sprintf("同步用户 %q 失败", u.UserID)).Err()
		}
		if inserted {
			createdCount++
		} else {
			updatedCount++
		}
	}

	return &SyncCelerityResponse{
		RelaySynced:  relayCount,
		UsersCreated: createdCount,
		UsersUpdated: updatedCount,
		TotalUsers:   createdCount + updatedCount,
		SubBaseURL:   cfg.SubBaseURL,
	}, nil
}

//encore:api auth method=GET path=/gateway/available-nodes
func ListAvailableNodes(ctx context.Context) (*AvailableNodesResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	resp, err := checkersvc.ExportFilteredNodes(ctx, &checkersvc.ExportNodesParams{
		UserID: claims.UserID,
		Sort:   "score",
	})
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("查询可用节点列表失败").Err()
	}
	out := make([]AvailableNodeItem, 0, len(resp.Nodes))
	for _, n := range resp.Nodes {
		out = append(out, AvailableNodeItem{
			Name:              n.Name,
			RawName:           n.RawName,
			SubName:           n.SubName,
			Country:           n.Country,
			SpeedKbps:         n.SpeedKbps,
			LatencyMs:         n.LatencyMs,
			UnlockedPlatforms: n.UnlockedPlatforms,
		})
	}
	return &AvailableNodesResponse{Nodes: out}, nil
}
