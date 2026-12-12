package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"regexp"
	"sort"
	"strings"
	"time"

	"encore.dev/beta/errs"
)

type DeviceAlias struct {
	IP               string `json:"ip"`
	DisplayName      string `json:"display_name"`
	CustomName       string `json:"custom_name"`
	OwnerUserID      string `json:"owner_user_id"`
	OwnerDisplayName string `json:"owner_display_name"`
	DHCPHostname     string `json:"dhcp_hostname"`
	RouterComment    string `json:"router_comment"`
	MACAddress       string `json:"mac_address"`
	Site             string `json:"site"`
	LastSeen         string `json:"last_seen"`
	UpdatedAt        string `json:"updated_at"`
}

type DevicesResponse struct {
	DHCPConfigured bool          `json:"dhcp_configured"`
	Devices        []DeviceAlias `json:"devices"`
}

type UpsertDeviceAliasParams struct {
	CustomName string `json:"custom_name"`
	Site       string `json:"site"`
}

type SyncDHCPResult struct {
	Device string `json:"device"`
	Site   string `json:"site"`
	Count  int    `json:"count"`
	Error  string `json:"error,omitempty"`
}

type SyncDHCPResponse struct {
	TotalSynced int              `json:"total_synced"`
	Results     []SyncDHCPResult `json:"results"`
}

func resolveDisplayName(a DeviceAlias) string {
	for _, s := range []string{a.CustomName, a.OwnerDisplayName, a.RouterComment, a.DHCPHostname} {
		if v := strings.TrimSpace(s); v != "" {
			return v
		}
	}
	return ""
}

func inferSiteFromIP(ip string) string {
	switch {
	case strings.HasPrefix(ip, "192.168.10."),
		strings.HasPrefix(ip, "192.168.11."),
		strings.HasPrefix(ip, "192.168.20."),
		strings.HasPrefix(ip, "192.168.21."),
		strings.HasPrefix(ip, "192.168.99."):
		return "贵阳"
	case strings.HasPrefix(ip, "10.0."),
		strings.HasPrefix(ip, "10.8."),
		strings.HasPrefix(ip, "10.10."),
		strings.HasPrefix(ip, "192.168.5."):
		return "遵义"
	case ip == "192.168.122.1" || ip == "127.0.0.1":
		return "远程代理"
	case ip == "Inner":
		return "网关"
	default:
		return ""
	}
}

func routerDeviceSite(dev string) string {
	switch strings.ToLower(strings.TrimSpace(dev)) {
	case "guiyang":
		return "贵阳"
	case "zhuhailu":
		return "遵义"
	default:
		return dev
	}
}

type dhcpLease struct {
	IP            string
	Hostname      string
	RouterComment string
	MACAddress    string
	Status        string
}

var leaseFieldRe = regexp.MustCompile(`(?:\s|^)(comment|address|mac-address|client-id|address-lists|server|dhcp-option|agent-circuit-id|agent-remote-id|status|expires-after|last-seen|active-address|active-mac-address|active-client-id|active-server|active-agent-circuit-id|active-agent-remote-id|host-name|class-id|rate-limit|blocked|radius)=`)

func parseRouterOSDHCPLeases(raw string) []dhcpLease {
	var leases []dhcpLease
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		matches := leaseFieldRe.FindAllStringSubmatchIndex(line, -1)
		if len(matches) == 0 {
			continue
		}
		fields := make(map[string]string, len(matches))
		for i, m := range matches {
			key := line[m[2]:m[3]]
			valStart := m[1]
			valEnd := len(line)
			if i+1 < len(matches) {
				valEnd = matches[i+1][0]
			}
			fields[key] = strings.TrimSpace(line[valStart:valEnd])
		}

		ip := fields["active-address"]
		if ip == "" {
			ip = fields["address"]
		}
		if net.ParseIP(ip) == nil {
			continue
		}
		mac := fields["active-mac-address"]
		if mac == "" {
			mac = fields["mac-address"]
		}
		leases = append(leases, dhcpLease{
			IP:            ip,
			Hostname:      strings.TrimSpace(fields["host-name"]),
			RouterComment: strings.TrimSpace(fields["comment"]),
			MACAddress:    strings.TrimSpace(mac),
			Status:        strings.TrimSpace(fields["status"]),
		})
	}
	return leases
}

type routerOSMCPConfig struct {
	URL     string
	Token   string
	Devices []string
}

func loadRouterOSMCPConfig() routerOSMCPConfig {
	url := strings.TrimSpace(os.Getenv("ROUTEROS_MCP_URL"))
	token := strings.TrimSpace(os.Getenv("ROUTEROS_MCP_TOKEN"))
	rawDevs := strings.TrimSpace(os.Getenv("ROUTEROS_MCP_DEVICES"))
	if rawDevs == "" {
		rawDevs = "guiyang,zhuhailu"
	}
	var devs []string
	for _, d := range strings.Split(rawDevs, ",") {
		if t := strings.TrimSpace(d); t != "" {
			devs = append(devs, t)
		}
	}
	return routerOSMCPConfig{URL: url, Token: token, Devices: devs}
}

func callRouterOSMCPRead(ctx context.Context, cfg routerOSMCPConfig, device, command string) (string, error) {
	return callRouterOSMCPTool(ctx, cfg, "command_read", device, command)
}

func callRouterOSMCPExecute(ctx context.Context, cfg routerOSMCPConfig, device, command string) (string, error) {
	return callRouterOSMCPTool(ctx, cfg, "command_execute", device, command)
}

func callRouterOSMCPTool(ctx context.Context, cfg routerOSMCPConfig, toolName, device, command string) (string, error) {
	if cfg.URL == "" {
		return "", fmt.Errorf("ROUTEROS_MCP_URL not configured")
	}
	args := map[string]any{
		"device":  device,
		"command": command,
	}
	if toolName == "command_execute" {
		args["dry_run"] = false
	}
	body, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      toolName,
			"arguments": args,
		},
	})
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cfg.URL, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if cfg.Token != "" {
		req.Header.Set("Authorization", "Bearer "+cfg.Token)
	}

	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return "", err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("routeros-mcp HTTP %d", resp.StatusCode)
	}

	jsonBytes := raw
	for _, ln := range strings.Split(string(raw), "\n") {
		if strings.HasPrefix(ln, "data:") {
			jsonBytes = []byte(strings.TrimSpace(strings.TrimPrefix(ln, "data:")))
			break
		}
	}

	var rpcResp struct {
		Result struct {
			StructuredContent struct {
				Status string `json:"status"`
				Output string `json:"output"`
				Error  *struct {
					Message string `json:"message"`
				} `json:"error"`
			} `json:"structuredContent"`
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(jsonBytes, &rpcResp); err != nil {
		return "", err
	}
	if rpcResp.Error != nil {
		return "", fmt.Errorf("routeros-mcp RPC error: %s", rpcResp.Error.Message)
	}
	if rpcResp.Result.StructuredContent.Error != nil {
		return "", fmt.Errorf("routeros error: %s", rpcResp.Result.StructuredContent.Error.Message)
	}
	if rpcResp.Result.StructuredContent.Output != "" {
		return rpcResp.Result.StructuredContent.Output, nil
	}
	if len(rpcResp.Result.Content) > 0 {
		var nested struct {
			Output string `json:"output"`
		}
		if json.Unmarshal([]byte(rpcResp.Result.Content[0].Text), &nested) == nil && nested.Output != "" {
			return nested.Output, nil
		}
		return rpcResp.Result.Content[0].Text, nil
	}
	return "", nil
}

func syncDHCPFromRouterOS(ctx context.Context) (*SyncDHCPResponse, error) {
	cfg := loadRouterOSMCPConfig()
	if cfg.URL == "" {
		return &SyncDHCPResponse{Results: []SyncDHCPResult{}}, nil
	}

	res := &SyncDHCPResponse{Results: make([]SyncDHCPResult, 0, len(cfg.Devices))}
	now := time.Now().UTC()

	for _, dev := range cfg.Devices {
		site := routerDeviceSite(dev)
		item := SyncDHCPResult{Device: dev, Site: site}
		raw, err := callRouterOSMCPRead(ctx, cfg, dev, "/ip dhcp-server lease print terse")
		if err != nil {
			item.Error = err.Error()
			res.Results = append(res.Results, item)
			continue
		}
		leases := parseRouterOSDHCPLeases(raw)
		for _, l := range leases {
			var lastSeen *time.Time
			if l.Status == "bound" {
				t := now
				lastSeen = &t
			}
			_, err := db.Exec(ctx, `
				INSERT INTO gateway_device_aliases (ip, dhcp_hostname, router_comment, mac_address, site, last_seen, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, NOW())
				ON CONFLICT (ip) DO UPDATE SET
					dhcp_hostname  = CASE WHEN EXCLUDED.dhcp_hostname <> '' THEN EXCLUDED.dhcp_hostname ELSE gateway_device_aliases.dhcp_hostname END,
					router_comment = CASE WHEN EXCLUDED.router_comment <> '' THEN EXCLUDED.router_comment ELSE gateway_device_aliases.router_comment END,
					mac_address    = CASE WHEN EXCLUDED.mac_address <> '' THEN EXCLUDED.mac_address ELSE gateway_device_aliases.mac_address END,
					site           = CASE WHEN gateway_device_aliases.site <> '' THEN gateway_device_aliases.site ELSE EXCLUDED.site END,
					last_seen      = COALESCE(EXCLUDED.last_seen, gateway_device_aliases.last_seen),
					updated_at     = NOW()
			`, l.IP, l.Hostname, l.RouterComment, l.MACAddress, site, lastSeen)
			if err != nil {
				item.Error = err.Error()
				break
			}
			item.Count++
		}
		if item.Error == "" {
			res.TotalSynced += item.Count
		}
		res.Results = append(res.Results, item)
	}
	return res, nil
}

func loadDeviceAliasMap(ctx context.Context) map[string]DeviceAlias {
	out := make(map[string]DeviceAlias)
	if db == nil {
		return out
	}
	rows, err := db.Query(ctx, `
		SELECT ip, custom_name, owner_user_id, owner_display_name, dhcp_hostname, router_comment, mac_address, site, last_seen, updated_at
		FROM gateway_device_aliases
	`)
	if err != nil {
		return out
	}
	defer rows.Close()

	for rows.Next() {
		var (
			a        DeviceAlias
			lastSeen *time.Time
			updAt    time.Time
		)
		if err := rows.Scan(&a.IP, &a.CustomName, &a.OwnerUserID, &a.OwnerDisplayName, &a.DHCPHostname, &a.RouterComment, &a.MACAddress, &a.Site, &lastSeen, &updAt); err != nil {
			continue
		}
		if a.Site == "" {
			a.Site = inferSiteFromIP(a.IP)
		}
		a.DisplayName = resolveDisplayName(a)
		if lastSeen != nil {
			a.LastSeen = lastSeen.UTC().Format(time.RFC3339)
		}
		a.UpdatedAt = updAt.UTC().Format(time.RFC3339)
		out[a.IP] = a
	}
	return out
}

// bindDeviceOwner associates an office LAN device IP with an authenticated user
// without overwriting any manual custom_name or RouterOS DHCP discovery fields.
func bindDeviceOwner(ctx context.Context, ip, userID, displayName, site string) {
	if db == nil {
		return
	}
	ip = strings.TrimSpace(ip)
	userID = strings.TrimSpace(userID)
	displayName = strings.TrimSpace(displayName)
	site = strings.TrimSpace(site)
	if ip == "" || userID == "" {
		return
	}
	if site == "" {
		site = inferSiteFromIP(ip)
	}
	_, _ = db.Exec(ctx, `
		INSERT INTO gateway_device_aliases (ip, owner_user_id, owner_display_name, site, last_seen, updated_at)
		VALUES ($1, $2, $3, $4, NOW(), NOW())
		ON CONFLICT (ip) DO UPDATE SET
			owner_user_id      = EXCLUDED.owner_user_id,
			owner_display_name = CASE WHEN EXCLUDED.owner_display_name <> '' THEN EXCLUDED.owner_display_name ELSE gateway_device_aliases.owner_display_name END,
			site               = CASE WHEN gateway_device_aliases.site <> '' THEN gateway_device_aliases.site ELSE EXCLUDED.site END,
			last_seen          = NOW(),
			updated_at         = NOW()
	`, ip, userID, displayName, site)
}

func formatOwnedDeviceAlias(ownerDisplayName, deviceName string) string {
	dev := strings.TrimSpace(deviceName)
	if dev == "" {
		return ""
	}
	owner := strings.TrimSpace(ownerDisplayName)
	if owner != "" && !strings.Contains(dev, owner) {
		return owner + " · " + dev
	}
	return dev
}

// bindDeviceOwnerWithAlias binds a device IP to an owner and optionally records a
// human-friendly machine remark in custom_name (prefixed with ownerDisplayName) so
// multiple machines owned by the same user remain distinct in actor analytics.
func bindDeviceOwnerWithAlias(ctx context.Context, ip, userID, ownerDisplayName, deviceName, site string) {
	if strings.TrimSpace(deviceName) == "" {
		bindDeviceOwner(ctx, ip, userID, ownerDisplayName, site)
		return
	}
	if db == nil {
		return
	}
	ip = strings.TrimSpace(ip)
	userID = strings.TrimSpace(userID)
	ownerDisplayName = strings.TrimSpace(ownerDisplayName)
	site = strings.TrimSpace(site)
	if ip == "" || userID == "" {
		return
	}
	if site == "" {
		site = inferSiteFromIP(ip)
	}
	customName := formatOwnedDeviceAlias(ownerDisplayName, deviceName)
	_, _ = db.Exec(ctx, `
		INSERT INTO gateway_device_aliases (ip, custom_name, owner_user_id, owner_display_name, site, last_seen, updated_at)
		VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
		ON CONFLICT (ip) DO UPDATE SET
			custom_name        = EXCLUDED.custom_name,
			owner_user_id      = EXCLUDED.owner_user_id,
			owner_display_name = CASE WHEN EXCLUDED.owner_display_name <> '' THEN EXCLUDED.owner_display_name ELSE gateway_device_aliases.owner_display_name END,
			site               = CASE WHEN gateway_device_aliases.site <> '' THEN gateway_device_aliases.site ELSE EXCLUDED.site END,
			last_seen          = NOW(),
			updated_at         = NOW()
	`, ip, customName, userID, ownerDisplayName, site)
}

//encore:api auth method=GET path=/gateway/devices
func ListDevices(ctx context.Context) (*DevicesResponse, error) {
	if _, err := requireAuthUser(); err != nil {
		return nil, err
	}
	aliasMap := loadDeviceAliasMap(ctx)
	devices := make([]DeviceAlias, 0, len(aliasMap))
	for _, a := range aliasMap {
		devices = append(devices, a)
	}
	sort.Slice(devices, func(i, j int) bool {
		if devices[i].Site != devices[j].Site {
			return devices[i].Site < devices[j].Site
		}
		return devices[i].IP < devices[j].IP
	})
	cfg := loadRouterOSMCPConfig()
	return &DevicesResponse{
		DHCPConfigured: cfg.URL != "",
		Devices:        devices,
	}, nil
}

//encore:api auth method=PUT path=/gateway/devices/:ip
func UpsertDeviceAlias(ctx context.Context, ip string, p *UpsertDeviceAliasParams) (*DeviceAlias, error) {
	if _, err := requireAuthUser(); err != nil {
		return nil, err
	}
	ip = strings.TrimSpace(ip)
	if ip == "" {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("ip is required").Err()
	}
	var customName, site string
	if p != nil {
		customName = strings.TrimSpace(p.CustomName)
		site = strings.TrimSpace(p.Site)
	}
	if site == "" {
		site = inferSiteFromIP(ip)
	}
	if _, err := db.Exec(ctx, `
		INSERT INTO gateway_device_aliases (ip, custom_name, site, updated_at)
		VALUES ($1, $2, $3, NOW())
		ON CONFLICT (ip) DO UPDATE SET
			custom_name = EXCLUDED.custom_name,
			site        = CASE WHEN EXCLUDED.site <> '' THEN EXCLUDED.site ELSE gateway_device_aliases.site END,
			updated_at  = NOW()
	`, ip, customName, site); err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to save device alias").Err()
	}
	aliasMap := loadDeviceAliasMap(ctx)
	if res, ok := aliasMap[ip]; ok {
		return &res, nil
	}
	return &DeviceAlias{IP: ip, CustomName: customName, DisplayName: customName, Site: site}, nil
}

//encore:api auth method=POST path=/gateway/devices/sync-dhcp
func SyncDHCPDevices(ctx context.Context) (*SyncDHCPResponse, error) {
	if _, err := requireAuthUser(); err != nil {
		return nil, err
	}
	cfg := loadRouterOSMCPConfig()
	if cfg.URL == "" {
		return nil, errs.B().Code(errs.FailedPrecondition).Msg("ROUTEROS_MCP_URL 未配置").Err()
	}
	res, err := syncDHCPFromRouterOS(ctx)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg(err.Error()).Err()
	}
	return res, nil
}
