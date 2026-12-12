package gateway

import (
	"context"
	"fmt"
	"net/netip"
	"strings"
	"time"

	"encore.dev"
	"encore.dev/beta/errs"
	"encore.dev/rlog"
	"github.com/google/uuid"

	authsvc "subs-check-re/services/auth"
)

const (
	overseaPortalROSList = "OVERSEA-PORTAL-USERS"
	zunyiServerROSList   = "ZUNYI-SERVER-USERS"
)

var (
	guiyangOfficePrefixes = []netip.Prefix{
		netip.MustParsePrefix("192.168.10.0/23"),
		netip.MustParsePrefix("192.168.20.0/23"),
		netip.MustParsePrefix("192.168.99.0/24"),
	}
	zunyiOfficePrefixes = []netip.Prefix{
		netip.MustParsePrefix("10.0.0.0/24"),
		netip.MustParsePrefix("10.0.1.0/24"),
		netip.MustParsePrefix("10.0.10.0/24"),
		netip.MustParsePrefix("10.0.200.0/24"),
		netip.MustParsePrefix("192.168.5.0/24"),
		netip.MustParsePrefix("10.8.0.0/24"),
	}
	officeReservedIPs = map[string]bool{
		"10.0.10.2":     true,
		"10.0.10.4":     true,
		"192.168.122.1": true,
		"192.168.10.1":  true,
		"192.168.20.1":  true,
		"192.168.99.1":  true,
		"10.0.0.1":      true,
		"10.0.1.1":      true,
		"10.0.10.1":     true,
		"10.0.200.1":    true,
		"192.168.5.1":   true,
	}

	shanghaiLoc = func() *time.Location {
		loc, err := time.LoadLocation("Asia/Shanghai")
		if err != nil {
			return time.FixedZone("CST", 8*3600)
		}
		return loc
	}()
)

var (
	syncIPToROSListFn     = syncIPToROSList
	removeIPFromROSListFn = removeIPFromROSList
	pinDHCPStaticLeaseFn  = pinDHCPStaticLease
)

func requireAdminUser() (*authsvc.UserClaims, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	if claims.Role != "admin" {
		return nil, errs.B().Code(errs.PermissionDenied).Msg("需要管理员权限").Err()
	}
	return claims, nil
}

// resolveOfficeSubnet checks whether ip belongs to a supported Guiyang or Zunyi
// office LAN client range (excluding gateway .1 and core server infrastructure IPs).
func resolveOfficeSubnet(ip string) (site, routerDevice string, ok bool) {
	addr, err := netip.ParseAddr(strings.TrimSpace(ip))
	if err != nil {
		return "", "", false
	}
	addr = addr.Unmap()
	if !addr.Is4() || !addr.IsPrivate() || addr.IsLoopback() {
		return "", "", false
	}
	norm := addr.String()
	if officeReservedIPs[norm] {
		return "", "", false
	}
	for _, pfx := range guiyangOfficePrefixes {
		if pfx.Contains(addr) {
			return "贵阳", "guiyang", true
		}
	}
	for _, pfx := range zunyiOfficePrefixes {
		if pfx.Contains(addr) {
			return "遵义", "zhuhailu", true
		}
	}
	return "", "", false
}

func parseForwardedAddr(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if ap, err := netip.ParseAddrPort(s); err == nil {
		return ap.Addr().Unmap().String()
	}
	if addr, err := netip.ParseAddr(s); err == nil {
		return addr.Unmap().String()
	}
	return ""
}

func detectClientIP(req *encore.Request) string {
	if req == nil || req.Headers == nil {
		return ""
	}
	var fallback string
	if xff := req.Headers.Get("X-Forwarded-For"); xff != "" {
		for _, part := range strings.Split(xff, ",") {
			if ip := parseForwardedAddr(part); ip != "" {
				if _, _, ok := resolveOfficeSubnet(ip); ok {
					return ip
				}
				if fallback == "" {
					fallback = ip
				}
			}
		}
	}
	if xri := parseForwardedAddr(req.Headers.Get("X-Real-IP")); xri != "" {
		if _, _, ok := resolveOfficeSubnet(xri); ok {
			return xri
		}
		if fallback == "" {
			fallback = xri
		}
	}
	return fallback
}

func computeOverseaExpiry(now time.Time, preset string) (*time.Time, string, error) {
	p := strings.ToLower(strings.TrimSpace(preset))
	if p == "" {
		p = "today"
	}
	switch p {
	case "2h":
		t := now.UTC().Add(2 * time.Hour)
		return &t, "2h", nil
	case "today":
		localNow := now.In(shanghaiLoc)
		eod := time.Date(localNow.Year(), localNow.Month(), localNow.Day(), 23, 59, 59, 0, shanghaiLoc).UTC()
		if eod.Sub(now.UTC()) < 15*time.Minute {
			eod = now.UTC().Add(2 * time.Hour)
		}
		return &eod, "today", nil
	case "7d":
		t := now.UTC().Add(7 * 24 * time.Hour)
		return &t, "7d", nil
	case "permanent":
		return nil, "permanent", nil
	default:
		return nil, "", errs.B().Code(errs.InvalidArgument).Msg("duration must be 2h, today, 7d, or permanent").Err()
	}
}

func clampExpiry(grantExp, sessionExp *time.Time) *time.Time {
	if grantExp == nil {
		return sessionExp
	}
	if sessionExp == nil || sessionExp.After(*grantExp) {
		t := *grantExp
		return &t
	}
	return sessionExp
}

func effectiveExpiry(grantExp, sessionExp *time.Time) *time.Time {
	return clampExpiry(grantExp, sessionExp)
}

func sanitizeROSComment(s string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(s) {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == '.' || r == '_' || r == '-' || r == '@':
			b.WriteRune(r)
		case r == ' ':
			b.WriteByte('_')
		}
		if b.Len() >= 48 {
			break
		}
	}
	if b.Len() == 0 {
		return "NP-PORTAL:user"
	}
	return "NP-PORTAL:" + b.String()
}

func rosCommentOwner(candidates ...string) string {
	var fallback string
	for _, c := range candidates {
		c = strings.TrimSpace(c)
		if c == "" {
			continue
		}
		if fallback == "" {
			fallback = c
		}
		if sanitizeROSComment(c) != "NP-PORTAL:user" {
			return c
		}
	}
	return fallback
}

func isValidPortalROSList(listName string) bool {
	return listName == overseaPortalROSList || listName == zunyiServerROSList
}

func higherGrantMode(a, b string) string {
	rank := map[string]int{"2h": 1, "today": 2, "7d": 3, "permanent": 4}
	if rank[b] > rank[a] {
		return b
	}
	if a != "" {
		return a
	}
	if b != "" {
		return b
	}
	return "today"
}

func maxExpiry(a, b *time.Time) *time.Time {
	if a == nil || b == nil {
		return nil
	}
	if a.After(*b) {
		t := *a
		return &t
	}
	t := *b
	return &t
}

func formatScopeLabels(oversea, zunyi bool) string {
	switch {
	case oversea && zunyi:
		return "海外节点 + 遵义服务器"
	case oversea:
		return "海外节点"
	case zunyi:
		return "遵义服务器"
	default:
		return "无"
	}
}

func syncIPToROSList(ctx context.Context, routerDevice, listName, ip, comment string, exp *time.Time) error {
	if !isValidPortalROSList(listName) {
		return fmt.Errorf("invalid ROS address-list: %s", listName)
	}
	cfg := loadRouterOSMCPConfig()
	if cfg.URL == "" {
		return fmt.Errorf("ROUTEROS_MCP_URL 未配置")
	}
	if routerDevice == "" {
		return fmt.Errorf("未识别的路由器设备")
	}
	// Safety check: strictly validate IPv4 literal before interpolating ROS command.
	addr, err := netip.ParseAddr(ip)
	if err != nil || !addr.Is4() {
		return fmt.Errorf("invalid IPv4 address: %s", ip)
	}
	safeIP := addr.String()
	safeComment := sanitizeROSComment(comment)

	removeCmd := fmt.Sprintf(`/ip/firewall/address-list/remove [find list=%s address=%s]`, listName, safeIP)
	_, _ = callRouterOSMCPExecute(ctx, cfg, routerDevice, removeCmd)

	var addCmd string
	if exp != nil {
		secs := int(time.Until(*exp).Seconds())
		if secs < 60 {
			secs = 60
		}
		addCmd = fmt.Sprintf(`/ip/firewall/address-list/add list=%s address=%s timeout=%ds comment="%s"`,
			listName, safeIP, secs, safeComment)
	} else {
		addCmd = fmt.Sprintf(`/ip/firewall/address-list/add list=%s address=%s comment="%s"`,
			listName, safeIP, safeComment)
	}
	_, err = callRouterOSMCPExecute(ctx, cfg, routerDevice, addCmd)
	return err
}

func removeIPFromROSList(ctx context.Context, routerDevice, listName, ip string) error {
	if !isValidPortalROSList(listName) {
		return fmt.Errorf("invalid ROS address-list: %s", listName)
	}
	cfg := loadRouterOSMCPConfig()
	if cfg.URL == "" {
		return fmt.Errorf("ROUTEROS_MCP_URL 未配置")
	}
	if routerDevice == "" {
		return fmt.Errorf("未识别的路由器设备")
	}
	addr, err := netip.ParseAddr(ip)
	if err != nil || !addr.Is4() {
		return fmt.Errorf("invalid IPv4 address: %s", ip)
	}
	removeCmd := fmt.Sprintf(`/ip/firewall/address-list/remove [find list=%s address=%s]`, listName, addr.String())
	_, err = callRouterOSMCPExecute(ctx, cfg, routerDevice, removeCmd)
	return err
}

func pinDHCPStaticLease(ctx context.Context, routerDevice, ip, comment string) error {
	cfg := loadRouterOSMCPConfig()
	if cfg.URL == "" {
		return fmt.Errorf("ROUTEROS_MCP_URL 未配置")
	}
	if routerDevice == "" {
		return fmt.Errorf("未识别的路由器设备")
	}
	addr, err := netip.ParseAddr(strings.TrimSpace(ip))
	if err != nil || !addr.Is4() {
		return fmt.Errorf("invalid IPv4 address: %s", ip)
	}
	safeIP := addr.String()

	makeStaticCmd := fmt.Sprintf(`/ip/dhcp-server/lease/make-static [find address=%s dynamic=yes]`, safeIP)
	if _, err := callRouterOSMCPExecute(ctx, cfg, routerDevice, makeStaticCmd); err != nil {
		return err
	}

	safeComment := sanitizeROSComment(comment)
	setCommentCmd := fmt.Sprintf(`/ip/dhcp-server/lease/set [find address=%s dynamic=no !comment] comment="%s"`, safeIP, safeComment)
	if _, err := callRouterOSMCPExecute(ctx, cfg, routerDevice, setCommentCmd); err != nil {
		rlog.Warn("failed to set static DHCP lease comment on ROS", "ip", safeIP, "router", routerDevice, "err", err)
	}
	return nil
}

func writeOverseaAuditLog(ctx context.Context, actorID, actorName, action, deviceIP, routerDevice, detail string) {
	if db == nil {
		return
	}
	_, _ = db.Exec(ctx, `
		INSERT INTO oversea_audit_logs (actor_user_id, actor_name, action, device_ip, router_device, detail)
		VALUES ($1, $2, $3, $4, $5, $6)
	`, actorID, actorName, action, deviceIP, routerDevice, detail)
}

func claimsDisplayName(c *authsvc.UserClaims) string {
	if c == nil {
		return ""
	}
	for _, s := range []string{c.DisplayName, c.Username, c.Email} {
		if v := strings.TrimSpace(s); v != "" {
			return v
		}
	}
	return c.UserID
}

// ---------------------------------------------------------------------------
// Response & Param Types (non-nil slices, no omitempty on arrays)
// ---------------------------------------------------------------------------

type PortalUserInfo struct {
	UserID      string `json:"user_id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	Email       string `json:"email"`
	Role        string `json:"role"`
}

type DetectedDeviceInfo struct {
	IP           string `json:"ip"`
	IsOfficeLAN  bool   `json:"is_office_lan"`
	Site         string `json:"site"`
	RouterDevice string `json:"router_device"`
	DeviceName   string `json:"device_name"`
	MACAddress   string `json:"mac_address"`
}

type OverseaAccessGrant struct {
	ID                    string `json:"id"`
	UserID                string `json:"user_id"`
	Username              string `json:"username"`
	UserDisplayName       string `json:"user_display_name"`
	UserEmail             string `json:"user_email"`
	DeviceIP              string `json:"device_ip"`
	DeviceName            string `json:"device_name"`
	MACAddress            string `json:"mac_address"`
	Site                  string `json:"site"`
	RouterDevice          string `json:"router_device"`
	GrantMode             string `json:"grant_mode"`
	AllowOversea          bool   `json:"allow_oversea"`
	Enabled               bool   `json:"enabled"`
	AllowZunyiServer      bool   `json:"allow_zunyi_server"`
	ZunyiServerEnabled    bool   `json:"zunyi_server_enabled"`
	Revoked               bool   `json:"revoked"`
	ExpiresAt             string `json:"expires_at"`
	SessionExpiresAt      string `json:"session_expires_at"`
	ZunyiSessionExpiresAt string `json:"zunyi_session_expires_at"`
	ApprovedBy            string `json:"approved_by"`
	ApprovedByName        string `json:"approved_by_name"`
	ApprovalNote          string `json:"approval_note"`
	ROSSynced             bool   `json:"ros_synced"`
	ROSSyncError          string `json:"ros_sync_error"`
	ROSSyncedAt           string `json:"ros_synced_at"`
	CreatedAt             string `json:"created_at"`
	UpdatedAt             string `json:"updated_at"`
}

type OverseaAccessRequest struct {
	ID                 string `json:"id"`
	UserID             string `json:"user_id"`
	Username           string `json:"username"`
	UserDisplayName    string `json:"user_display_name"`
	UserEmail          string `json:"user_email"`
	DeviceIP           string `json:"device_ip"`
	DeviceName         string `json:"device_name"`
	MACAddress         string `json:"mac_address"`
	Site               string `json:"site"`
	RouterDevice       string `json:"router_device"`
	RequestedDuration  string `json:"requested_duration"`
	RequestOversea     bool   `json:"request_oversea"`
	RequestZunyiServer bool   `json:"request_zunyi_server"`
	Reason             string `json:"reason"`
	Status             string `json:"status"`
	ReviewedBy         string `json:"reviewed_by"`
	ReviewedByName     string `json:"reviewed_by_name"`
	ReviewNote         string `json:"review_note"`
	ReviewedAt         string `json:"reviewed_at"`
	CreatedAt          string `json:"created_at"`
	UpdatedAt          string `json:"updated_at"`
}

type OverseaAuditLog struct {
	ID           int64  `json:"id"`
	ActorUserID  string `json:"actor_user_id"`
	ActorName    string `json:"actor_name"`
	Action       string `json:"action"`
	DeviceIP     string `json:"device_ip"`
	RouterDevice string `json:"router_device"`
	Detail       string `json:"detail"`
	CreatedAt    string `json:"created_at"`
}

type PortalMeResponse struct {
	User           PortalUserInfo         `json:"user"`
	DetectedDevice DetectedDeviceInfo     `json:"detected_device"`
	CurrentGrant   *OverseaAccessGrant    `json:"current_grant"`
	PendingRequest *OverseaAccessRequest  `json:"pending_request"`
	MyGrants       []OverseaAccessGrant   `json:"my_grants"`
	MyRequests     []OverseaAccessRequest `json:"my_requests"`
}

type ApplyOverseasParams struct {
	DeviceIP           string `json:"device_ip"`
	DeviceName         string `json:"device_name"`
	Duration           string `json:"duration"`
	Reason             string `json:"reason"`
	RequestOversea     bool   `json:"request_oversea"`
	RequestZunyiServer bool   `json:"request_zunyi_server"`
}

func enrichDeviceName(deviceMap map[string]DeviceAlias, ip string) string {
	dev, ok := deviceMap[ip]
	if !ok {
		return ""
	}
	if v := strings.TrimSpace(dev.CustomName); v != "" {
		return v
	}
	return strings.TrimSpace(dev.DHCPHostname)
}

type ToggleOverseasParams struct {
	DeviceIP string `json:"device_ip"`
	Scope    string `json:"scope"`
	Enabled  bool   `json:"enabled"`
	Duration string `json:"duration"`
}

type AdminOverviewStats struct {
	PendingCount int  `json:"pending_count"`
	ActiveCount  int  `json:"active_count"`
	TotalGrants  int  `json:"total_grants"`
	FailedSyncs  int  `json:"failed_syncs"`
	ROSReady     bool `json:"ros_ready"`
}

type AdminOverseasOverviewResponse struct {
	Stats           AdminOverviewStats     `json:"stats"`
	PendingRequests []OverseaAccessRequest `json:"pending_requests"`
	RecentRequests  []OverseaAccessRequest `json:"recent_requests"`
	Grants          []OverseaAccessGrant   `json:"grants"`
	AuditLogs       []OverseaAuditLog      `json:"audit_logs"`
}

type AdminReviewRequestParams struct {
	Approve          bool   `json:"approve"`
	Duration         string `json:"duration"`
	Note             string `json:"note"`
	GrantOversea     bool   `json:"grant_oversea"`
	GrantZunyiServer bool   `json:"grant_zunyi_server"`
}

type AdminUpsertGrantParams struct {
	DeviceIP           string `json:"device_ip"`
	Duration           string `json:"duration"`
	AllowOversea       bool   `json:"allow_oversea"`
	Enabled            bool   `json:"enabled"`
	AllowZunyiServer   bool   `json:"allow_zunyi_server"`
	ZunyiServerEnabled bool   `json:"zunyi_server_enabled"`
	UserName           string `json:"user_name"`
	Note               string `json:"note"`
}

type AdminSyncROSResponse struct {
	Reconciled int `json:"reconciled"`
	Expired    int `json:"expired"`
	Errors     int `json:"errors"`
}

// ---------------------------------------------------------------------------
// DB Scan Helpers
// ---------------------------------------------------------------------------

func fmtOptTS(t *time.Time) string {
	if t == nil || t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

type grantRowRaw struct {
	g              OverseaAccessGrant
	expiresAt      *time.Time
	sessionAt      *time.Time
	zunyiSessionAt *time.Time
}

func scanGrant(scanner interface {
	Scan(dest ...any) error
}) (*grantRowRaw, error) {
	var (
		g                  OverseaAccessGrant
		exp, sess, zSess   *time.Time
		syncedAt           *time.Time
		created            time.Time
		updated            time.Time
	)
	if err := scanner.Scan(
		&g.ID, &g.UserID, &g.Username, &g.UserDisplayName, &g.UserEmail,
		&g.DeviceIP, &g.MACAddress, &g.Site, &g.RouterDevice, &g.GrantMode,
		&g.AllowOversea, &g.Enabled, &g.AllowZunyiServer, &g.ZunyiServerEnabled,
		&g.Revoked, &exp, &sess, &zSess,
		&g.ApprovedBy, &g.ApprovedByName, &g.ApprovalNote,
		&g.ROSSynced, &g.ROSSyncError, &syncedAt, &created, &updated,
	); err != nil {
		return nil, err
	}
	g.ExpiresAt = fmtOptTS(exp)
	g.SessionExpiresAt = fmtOptTS(sess)
	g.ZunyiSessionExpiresAt = fmtOptTS(zSess)
	g.ROSSyncedAt = fmtOptTS(syncedAt)
	g.CreatedAt = created.UTC().Format(time.RFC3339)
	g.UpdatedAt = updated.UTC().Format(time.RFC3339)
	return &grantRowRaw{g: g, expiresAt: exp, sessionAt: sess, zunyiSessionAt: zSess}, nil
}

const selectGrantCols = `
	id, user_id, username, user_display_name, user_email,
	device_ip, mac_address, site, router_device, grant_mode,
	allow_oversea, enabled, allow_zunyi_server, zunyi_server_enabled,
	revoked, expires_at, session_expires_at, zunyi_session_expires_at,
	approved_by, approved_by_name, approval_note,
	ros_synced, ros_sync_error, ros_synced_at, created_at, updated_at
`

func scanRequest(scanner interface {
	Scan(dest ...any) error
}) (*OverseaAccessRequest, error) {
	var (
		r       OverseaAccessRequest
		revAt   *time.Time
		created time.Time
		updated time.Time
	)
	if err := scanner.Scan(
		&r.ID, &r.UserID, &r.Username, &r.UserDisplayName, &r.UserEmail,
		&r.DeviceIP, &r.MACAddress, &r.Site, &r.RouterDevice,
		&r.RequestedDuration, &r.RequestOversea, &r.RequestZunyiServer, &r.Reason, &r.Status,
		&r.ReviewedBy, &r.ReviewedByName, &r.ReviewNote, &revAt,
		&created, &updated,
	); err != nil {
		return nil, err
	}
	r.ReviewedAt = fmtOptTS(revAt)
	r.CreatedAt = created.UTC().Format(time.RFC3339)
	r.UpdatedAt = updated.UTC().Format(time.RFC3339)
	return &r, nil
}

const selectRequestCols = `
	id, user_id, username, user_display_name, user_email,
	device_ip, mac_address, site, router_device,
	requested_duration, request_oversea, request_zunyi_server, reason, status,
	reviewed_by, reviewed_by_name, review_note, reviewed_at,
	created_at, updated_at
`

// ---------------------------------------------------------------------------
// Reconciler (Expiry + Retry Failed Syncs)
// ---------------------------------------------------------------------------

func runOverseaPortalReconcileLoop(ctx context.Context) {
	select {
	case <-ctx.Done():
		return
	case <-time.After(8 * time.Second):
	}
	_, _ = reconcileOverseaGrantsOnce(ctx)

	ticker := time.NewTicker(60 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			_, _ = reconcileOverseaGrantsOnce(ctx)
		}
	}
}

func joinErrMsgs(msgs []string) string {
	if len(msgs) == 0 {
		return ""
	}
	return strings.Join(msgs, "; ")
}

func reconcileOverseaGrantsOnce(ctx context.Context) (*AdminSyncROSResponse, error) {
	res := &AdminSyncROSResponse{}
	if db == nil {
		return res, nil
	}

	now := time.Now().UTC()

	// 1. Disable expired scopes independently and remove only expired ROS list(s).
	expRows, err := db.Query(ctx, `
		SELECT `+selectGrantCols+`
		FROM oversea_access_grants
		WHERE (enabled = true AND (
			revoked = true
			OR allow_oversea = false
			OR (expires_at IS NOT NULL AND expires_at <= NOW())
			OR (session_expires_at IS NOT NULL AND session_expires_at <= NOW())
		)) OR (zunyi_server_enabled = true AND (
			revoked = true
			OR allow_zunyi_server = false
			OR (expires_at IS NOT NULL AND expires_at <= NOW())
			OR (zunyi_session_expires_at IS NOT NULL AND zunyi_session_expires_at <= NOW())
		))
	`)
	if err == nil {
		var toExpire []grantRowRaw
		for expRows.Next() {
			if raw, err := scanGrant(expRows); err == nil {
				toExpire = append(toExpire, *raw)
			}
		}
		expRows.Close()

		for _, item := range toExpire {
			g := item.g
			grantExpired := item.expiresAt != nil && !item.expiresAt.After(now)
			expireOversea := g.Enabled && (g.Revoked || !g.AllowOversea || grantExpired || (item.sessionAt != nil && !item.sessionAt.After(now)))
			expireZunyi := g.ZunyiServerEnabled && (g.Revoked || !g.AllowZunyiServer || grantExpired || (item.zunyiSessionAt != nil && !item.zunyiSessionAt.After(now)))

			var errMsgs []string
			if expireOversea {
				if err := removeIPFromROSListFn(ctx, g.RouterDevice, overseaPortalROSList, g.DeviceIP); err != nil {
					errMsgs = append(errMsgs, "海外节点: "+err.Error())
				}
			}
			if expireZunyi {
				if err := removeIPFromROSListFn(ctx, g.RouterDevice, zunyiServerROSList, g.DeviceIP); err != nil {
					errMsgs = append(errMsgs, "遵义服务器: "+err.Error())
				}
			}

			syncOK := len(errMsgs) == 0
			errMsg := joinErrMsgs(errMsgs)
			if !syncOK {
				res.Errors++
			}
			newEnabled := g.Enabled && !expireOversea
			newZunyiEnabled := g.ZunyiServerEnabled && !expireZunyi
			_, _ = db.Exec(ctx, `
				UPDATE oversea_access_grants
				SET enabled = $2,
				    zunyi_server_enabled = $3,
				    ros_synced = $4,
				    ros_sync_error = $5,
				    ros_synced_at = NOW(),
				    updated_at = NOW()
				WHERE id = $1
			`, g.ID, newEnabled, newZunyiEnabled, syncOK, errMsg)
			writeOverseaAuditLog(ctx, "system", "系统自动回收", "auto_expire", g.DeviceIP, g.RouterDevice,
				fmt.Sprintf("%s %s授权或单次加速时段已到期", g.UserDisplayName, formatScopeLabels(expireOversea, expireZunyi)))
			res.Expired++
		}
	}

	// 2. Retry active enabled grants whose ROS sync had previously failed.
	retryRows, err := db.Query(ctx, `
		SELECT `+selectGrantCols+`
		FROM oversea_access_grants
		WHERE revoked = false AND ros_synced = false
		  AND ((allow_oversea = true AND enabled = true) OR (allow_zunyi_server = true AND zunyi_server_enabled = true))
	`)
	if err == nil {
		var toRetry []grantRowRaw
		for retryRows.Next() {
			if raw, err := scanGrant(retryRows); err == nil {
				toRetry = append(toRetry, *raw)
			}
		}
		retryRows.Close()

		for _, item := range toRetry {
			g := item.g
			var errMsgs []string
			if g.AllowOversea && g.Enabled {
				eff := effectiveExpiry(item.expiresAt, item.sessionAt)
				if err := syncIPToROSListFn(ctx, g.RouterDevice, overseaPortalROSList, g.DeviceIP, g.UserDisplayName, eff); err != nil {
					errMsgs = append(errMsgs, "海外节点: "+err.Error())
				}
			}
			if g.AllowZunyiServer && g.ZunyiServerEnabled {
				eff := effectiveExpiry(item.expiresAt, item.zunyiSessionAt)
				if err := syncIPToROSListFn(ctx, g.RouterDevice, zunyiServerROSList, g.DeviceIP, g.UserDisplayName, eff); err != nil {
					errMsgs = append(errMsgs, "遵义服务器: "+err.Error())
				}
			}
			syncOK := len(errMsgs) == 0
			errMsg := joinErrMsgs(errMsgs)
			if !syncOK {
				res.Errors++
			} else {
				res.Reconciled++
			}
			_, _ = db.Exec(ctx, `
				UPDATE oversea_access_grants
				SET ros_synced = $2, ros_sync_error = $3, ros_synced_at = NOW(), updated_at = NOW()
				WHERE id = $1
			`, g.ID, syncOK, errMsg)
		}
	}

	return res, nil
}

// ---------------------------------------------------------------------------
// Employee Portal Endpoints
// ---------------------------------------------------------------------------

//encore:api auth method=GET path=/gateway/portal/me
func GetPortalMe(ctx context.Context) (*PortalMeResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}

	req := encore.CurrentRequest()
	detectedIP := detectClientIP(req)
	site, routerDev, isOffice := resolveOfficeSubnet(detectedIP)

	deviceMap := loadDeviceAliasMap(ctx)
	devInfo := DetectedDeviceInfo{
		IP:           detectedIP,
		IsOfficeLAN:  isOffice,
		Site:         site,
		RouterDevice: routerDev,
	}
	if dev, ok := deviceMap[detectedIP]; ok {
		devInfo.DeviceName = dev.DisplayName
		devInfo.MACAddress = dev.MACAddress
		if devInfo.Site == "" {
			devInfo.Site = dev.Site
		}
	}

	dispName := claimsDisplayName(claims)
	if isOffice && detectedIP != "" {
		bindDeviceOwner(ctx, detectedIP, claims.UserID, dispName, site)
	}

	resp := &PortalMeResponse{
		User: PortalUserInfo{
			UserID:      claims.UserID,
			Username:    claims.Username,
			DisplayName: dispName,
			Email:       claims.Email,
			Role:        claims.Role,
		},
		DetectedDevice: devInfo,
		MyGrants:       []OverseaAccessGrant{},
		MyRequests:     []OverseaAccessRequest{},
	}

	if db == nil {
		return resp, nil
	}

	// My grants
	gRows, err := db.Query(ctx, `
		SELECT `+selectGrantCols+`
		FROM oversea_access_grants
		WHERE user_id = $1
		ORDER BY updated_at DESC
	`, claims.UserID)
	if err == nil {
		for gRows.Next() {
			if raw, err := scanGrant(gRows); err == nil {
				raw.g.DeviceName = enrichDeviceName(deviceMap, raw.g.DeviceIP)
				resp.MyGrants = append(resp.MyGrants, raw.g)
				if isOffice && raw.g.DeviceIP == detectedIP && !raw.g.Revoked {
					copyG := raw.g
					resp.CurrentGrant = &copyG
				}
			}
		}
		gRows.Close()
	}

	// Check grant on detected IP even if owned by admin/another record when currentGrant is nil.
	if resp.CurrentGrant == nil && isOffice {
		row := db.QueryRow(ctx, `
			SELECT `+selectGrantCols+`
			FROM oversea_access_grants
			WHERE device_ip = $1 AND user_id = $2 AND revoked = false
			LIMIT 1
		`, detectedIP, claims.UserID)
		if raw, err := scanGrant(row); err == nil {
			raw.g.DeviceName = enrichDeviceName(deviceMap, raw.g.DeviceIP)
			copyG := raw.g
			resp.CurrentGrant = &copyG
		}
	}

	// My recent requests
	rRows, err := db.Query(ctx, `
		SELECT `+selectRequestCols+`
		FROM oversea_access_requests
		WHERE user_id = $1
		ORDER BY created_at DESC
		LIMIT 20
	`, claims.UserID)
	if err == nil {
		for rRows.Next() {
			if r, err := scanRequest(rRows); err == nil {
				r.DeviceName = enrichDeviceName(deviceMap, r.DeviceIP)
				resp.MyRequests = append(resp.MyRequests, *r)
				if resp.PendingRequest == nil && r.Status == "pending" && (!isOffice || r.DeviceIP == detectedIP) {
					copyR := *r
					resp.PendingRequest = &copyR
				}
			}
		}
		rRows.Close()
	}

	return resp, nil
}

//encore:api auth method=POST path=/gateway/portal/apply
func ApplyOverseasAccess(ctx context.Context, p *ApplyOverseasParams) (*OverseaAccessRequest, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("request body required").Err()
	}
	if db == nil {
		return nil, errs.B().Code(errs.Unavailable).Msg("database unavailable").Err()
	}

	ip := strings.TrimSpace(p.DeviceIP)
	if ip == "" {
		ip = detectClientIP(encore.CurrentRequest())
	}
	site, routerDev, ok := resolveOfficeSubnet(ip)
	if !ok {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("请填写有效的贵阳或遵义办公网设备 IP（不能是网关或服务器 IP）").Err()
	}

	_, normDuration, err := computeOverseaExpiry(time.Now().UTC(), p.Duration)
	if err != nil {
		return nil, err
	}
	reason := strings.TrimSpace(p.Reason)
	if reason == "" {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("请填写申请用途说明").Err()
	}
	if !p.RequestOversea && !p.RequestZunyiServer {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("请至少勾选一项需要申请的权限（海外节点或遵义服务器）").Err()
	}

	// Prevent duplicate pending request for same user + device_ip.
	var existingPending string
	_ = db.QueryRow(ctx, `
		SELECT id FROM oversea_access_requests
		WHERE user_id = $1 AND device_ip = $2 AND status = 'pending'
		LIMIT 1
	`, claims.UserID, ip).Scan(&existingPending)
	if existingPending != "" {
		return nil, errs.B().Code(errs.AlreadyExists).Msg("该设备已有待审批的申请，请勿重复提交").Err()
	}

	mac := ""
	deviceMap := loadDeviceAliasMap(ctx)
	if dev, ok := deviceMap[ip]; ok {
		mac = dev.MACAddress
	}
	dispName := claimsDisplayName(claims)
	deviceName := strings.TrimSpace(p.DeviceName)
	bindDeviceOwnerWithAlias(ctx, ip, claims.UserID, dispName, deviceName, site)

	reqID := uuid.New().String()
	_, err = db.Exec(ctx, `
		INSERT INTO oversea_access_requests (
			id, user_id, username, user_display_name, user_email,
			device_ip, mac_address, site, router_device,
			requested_duration, request_oversea, request_zunyi_server, reason, status
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'pending')
	`, reqID, claims.UserID, claims.Username, dispName, claims.Email, ip, mac, site, routerDev, normDuration, p.RequestOversea, p.RequestZunyiServer, reason)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("提交申请失败").Err()
	}

	auditDetail := fmt.Sprintf("申请范围 [%s]，时长 %s：%s", formatScopeLabels(p.RequestOversea, p.RequestZunyiServer), normDuration, reason)
	if deviceName != "" {
		auditDetail += fmt.Sprintf("（机器备注: %s）", deviceName)
	}
	writeOverseaAuditLog(ctx, claims.UserID, dispName, "apply", ip, routerDev, auditDetail)

	row := db.QueryRow(ctx, `SELECT `+selectRequestCols+` FROM oversea_access_requests WHERE id = $1`, reqID)
	out, err := scanRequest(row)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("读取申请失败").Err()
	}
	out.DeviceName = enrichDeviceName(loadDeviceAliasMap(ctx), ip)
	return out, nil
}

//encore:api auth method=POST path=/gateway/portal/toggle
func ToggleOverseasAccess(ctx context.Context, p *ToggleOverseasParams) (*OverseaAccessGrant, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("request body required").Err()
	}
	if db == nil {
		return nil, errs.B().Code(errs.Unavailable).Msg("database unavailable").Err()
	}

	ip := strings.TrimSpace(p.DeviceIP)
	if ip == "" {
		ip = detectClientIP(encore.CurrentRequest())
	}
	if ip == "" {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("缺少设备 IP").Err()
	}

	raw, err := scanGrant(db.QueryRow(ctx, `
		SELECT `+selectGrantCols+` FROM oversea_access_grants WHERE device_ip = $1
	`, ip))
	if err != nil {
		return nil, errs.B().Code(errs.NotFound).Msg("该设备尚未获得海外节点授权，请先提交申请").Err()
	}
	if claims.Role != "admin" && raw.g.UserID != claims.UserID {
		return nil, errs.B().Code(errs.PermissionDenied).Msg("无权操作其他员工的设备授权").Err()
	}
	if raw.g.Revoked {
		return nil, errs.B().Code(errs.FailedPrecondition).Msg("该设备授权已被管理员收回，请重新申请").Err()
	}
	now := time.Now().UTC()
	if raw.expiresAt != nil && !raw.expiresAt.After(now) {
		return nil, errs.B().Code(errs.FailedPrecondition).Msg("该设备授权已过期，请重新申请").Err()
	}

	scope := strings.ToLower(strings.TrimSpace(p.Scope))
	if scope == "" {
		scope = "oversea"
	}
	if scope != "oversea" && scope != "zunyi_server" {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("scope must be oversea or zunyi_server").Err()
	}
	if scope == "oversea" && !raw.g.AllowOversea {
		return nil, errs.B().Code(errs.FailedPrecondition).Msg("该设备未获批公司海外节点权限，请先提交申请").Err()
	}
	if scope == "zunyi_server" && !raw.g.AllowZunyiServer {
		return nil, errs.B().Code(errs.FailedPrecondition).Msg("该设备未获批遵义服务器访问权限，请先提交申请").Err()
	}

	var (
		sessionExp *time.Time
		syncErr    error
		rosList    = overseaPortalROSList
		scopeLabel = "公司海外节点"
	)
	if scope == "zunyi_server" {
		rosList = zunyiServerROSList
		scopeLabel = "遵义服务器"
	}
	if p.Enabled {
		preset := strings.TrimSpace(p.Duration)
		if preset == "" {
			preset = raw.g.GrantMode
		}
		candExp, _, err := computeOverseaExpiry(now, preset)
		if err != nil {
			return nil, err
		}
		effExp := clampExpiry(raw.expiresAt, candExp)
		sessionExp = effExp
		syncErr = syncIPToROSListFn(ctx, raw.g.RouterDevice, rosList, raw.g.DeviceIP, raw.g.UserDisplayName, effExp)
	} else {
		syncErr = removeIPFromROSListFn(ctx, raw.g.RouterDevice, rosList, raw.g.DeviceIP)
	}

	syncOK := syncErr == nil
	syncErrMsg := ""
	if syncErr != nil {
		syncErrMsg = syncErr.Error()
		rlog.Warn("failed to sync portal toggle to ROS", "ip", raw.g.DeviceIP, "router", raw.g.RouterDevice, "list", rosList, "err", syncErr)
	}

	if scope == "zunyi_server" {
		_, err = db.Exec(ctx, `
			UPDATE oversea_access_grants
			SET zunyi_server_enabled = $2,
			    zunyi_session_expires_at = $3,
			    ros_synced = $4,
			    ros_sync_error = $5,
			    ros_synced_at = NOW(),
			    updated_at = NOW()
			WHERE id = $1
		`, raw.g.ID, p.Enabled, sessionExp, syncOK, syncErrMsg)
	} else {
		_, err = db.Exec(ctx, `
			UPDATE oversea_access_grants
			SET enabled = $2,
			    session_expires_at = $3,
			    ros_synced = $4,
			    ros_sync_error = $5,
			    ros_synced_at = NOW(),
			    updated_at = NOW()
			WHERE id = $1
		`, raw.g.ID, p.Enabled, sessionExp, syncOK, syncErrMsg)
	}
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("更新开关状态失败").Err()
	}

	action := "toggle_off"
	detail := "关闭" + scopeLabel
	if scope == "oversea" && !p.Enabled {
		detail = "切换为仅国内直连（关闭公司海外节点）"
	}
	if p.Enabled {
		action = "toggle_on"
		detail = fmt.Sprintf("开启%s (duration=%s, ros_synced=%v)", scopeLabel, strings.TrimSpace(p.Duration), syncOK)
	}
	writeOverseaAuditLog(ctx, claims.UserID, claimsDisplayName(claims), action, raw.g.DeviceIP, raw.g.RouterDevice, detail)

	updated, err := scanGrant(db.QueryRow(ctx, `
		SELECT `+selectGrantCols+` FROM oversea_access_grants WHERE id = $1
	`, raw.g.ID))
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("读取授权失败").Err()
	}
	return &updated.g, nil
}

//encore:api auth method=POST path=/gateway/portal/requests/:id/cancel
func CancelOverseasRequest(ctx context.Context, id string) (*OverseaAccessRequest, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	if db == nil {
		return nil, errs.B().Code(errs.Unavailable).Msg("database unavailable").Err()
	}
	id = strings.TrimSpace(id)
	reqObj, err := scanRequest(db.QueryRow(ctx, `SELECT `+selectRequestCols+` FROM oversea_access_requests WHERE id = $1`, id))
	if err != nil {
		return nil, errs.B().Code(errs.NotFound).Msg("申请记录不存在").Err()
	}
	if claims.Role != "admin" && reqObj.UserID != claims.UserID {
		return nil, errs.B().Code(errs.PermissionDenied).Msg("无权撤回他人申请").Err()
	}
	if reqObj.Status != "pending" {
		return nil, errs.B().Code(errs.FailedPrecondition).Msg("仅待审批状态的申请可撤回").Err()
	}

	_, err = db.Exec(ctx, `
		UPDATE oversea_access_requests
		SET status = 'cancelled', updated_at = NOW()
		WHERE id = $1
	`, id)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("撤回失败").Err()
	}
	writeOverseaAuditLog(ctx, claims.UserID, claimsDisplayName(claims), "cancel", reqObj.DeviceIP, reqObj.RouterDevice, "申请人主动撤回")

	out, err := scanRequest(db.QueryRow(ctx, `SELECT `+selectRequestCols+` FROM oversea_access_requests WHERE id = $1`, id))
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("读取申请失败").Err()
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// Admin Approval & Management Endpoints
// ---------------------------------------------------------------------------

//encore:api auth method=GET path=/gateway/portal/admin/overview
func AdminListOverseasOverview(ctx context.Context) (*AdminOverseasOverviewResponse, error) {
	if _, err := requireAdminUser(); err != nil {
		return nil, err
	}
	cfg := loadRouterOSMCPConfig()
	resp := &AdminOverseasOverviewResponse{
		Stats:           AdminOverviewStats{ROSReady: cfg.URL != ""},
		PendingRequests: []OverseaAccessRequest{},
		RecentRequests:  []OverseaAccessRequest{},
		Grants:          []OverseaAccessGrant{},
		AuditLogs:       []OverseaAuditLog{},
	}
	if db == nil {
		return resp, nil
	}

	deviceMap := loadDeviceAliasMap(ctx)

	pRows, err := db.Query(ctx, `
		SELECT `+selectRequestCols+`
		FROM oversea_access_requests
		WHERE status = 'pending'
		ORDER BY created_at ASC
	`)
	if err == nil {
		for pRows.Next() {
			if r, err := scanRequest(pRows); err == nil {
				r.DeviceName = enrichDeviceName(deviceMap, r.DeviceIP)
				resp.PendingRequests = append(resp.PendingRequests, *r)
			}
		}
		pRows.Close()
	}
	resp.Stats.PendingCount = len(resp.PendingRequests)

	rRows, err := db.Query(ctx, `
		SELECT `+selectRequestCols+`
		FROM oversea_access_requests
		WHERE status <> 'pending'
		ORDER BY updated_at DESC
		LIMIT 50
	`)
	if err == nil {
		for rRows.Next() {
			if r, err := scanRequest(rRows); err == nil {
				r.DeviceName = enrichDeviceName(deviceMap, r.DeviceIP)
				resp.RecentRequests = append(resp.RecentRequests, *r)
			}
		}
		rRows.Close()
	}

	gRows, err := db.Query(ctx, `
		SELECT `+selectGrantCols+`
		FROM oversea_access_grants
		ORDER BY enabled DESC, revoked ASC, updated_at DESC
	`)
	if err == nil {
		for gRows.Next() {
			if raw, err := scanGrant(gRows); err == nil {
				raw.g.DeviceName = enrichDeviceName(deviceMap, raw.g.DeviceIP)
				resp.Grants = append(resp.Grants, raw.g)
				if !raw.g.Revoked && ((raw.g.AllowOversea && raw.g.Enabled) || (raw.g.AllowZunyiServer && raw.g.ZunyiServerEnabled)) {
					resp.Stats.ActiveCount++
				}
				if !raw.g.ROSSynced && raw.g.ROSSyncError != "" {
					resp.Stats.FailedSyncs++
				}
			}
		}
		gRows.Close()
	}
	resp.Stats.TotalGrants = len(resp.Grants)

	aRows, err := db.Query(ctx, `
		SELECT id, actor_user_id, actor_name, action, device_ip, router_device, detail, created_at
		FROM oversea_audit_logs
		ORDER BY id DESC
		LIMIT 80
	`)
	if err == nil {
		for aRows.Next() {
			var (
				l   OverseaAuditLog
				cat time.Time
			)
			if aRows.Scan(&l.ID, &l.ActorUserID, &l.ActorName, &l.Action, &l.DeviceIP, &l.RouterDevice, &l.Detail, &cat) == nil {
				l.CreatedAt = cat.UTC().Format(time.RFC3339)
				resp.AuditLogs = append(resp.AuditLogs, l)
			}
		}
		aRows.Close()
	}

	return resp, nil
}

//encore:api auth method=POST path=/gateway/portal/admin/requests/:id/review
func AdminReviewOverseasRequest(ctx context.Context, id string, p *AdminReviewRequestParams) (*OverseaAccessRequest, error) {
	claims, err := requireAdminUser()
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("request body required").Err()
	}
	if db == nil {
		return nil, errs.B().Code(errs.Unavailable).Msg("database unavailable").Err()
	}

	id = strings.TrimSpace(id)
	reqObj, err := scanRequest(db.QueryRow(ctx, `SELECT `+selectRequestCols+` FROM oversea_access_requests WHERE id = $1`, id))
	if err != nil {
		return nil, errs.B().Code(errs.NotFound).Msg("申请不存在").Err()
	}
	if reqObj.Status != "pending" {
		return nil, errs.B().Code(errs.FailedPrecondition).Msg("该申请已处理").Err()
	}

	adminName := claimsDisplayName(claims)
	note := strings.TrimSpace(p.Note)

	if !p.Approve {
		_, err = db.Exec(ctx, `
			UPDATE oversea_access_requests
			SET status = 'rejected', reviewed_by = $2, reviewed_by_name = $3, review_note = $4, reviewed_at = NOW(), updated_at = NOW()
			WHERE id = $1
		`, id, claims.UserID, adminName, note)
		if err != nil {
			return nil, errs.B().Code(errs.Internal).Msg("驳回失败").Err()
		}
		writeOverseaAuditLog(ctx, claims.UserID, adminName, "reject", reqObj.DeviceIP, reqObj.RouterDevice, note)
		out, err := scanRequest(db.QueryRow(ctx, `SELECT `+selectRequestCols+` FROM oversea_access_requests WHERE id = $1`, id))
		if err != nil {
			return nil, errs.B().Code(errs.Internal).Msg("读取申请失败").Err()
		}
		return out, nil
	}

	preset := strings.TrimSpace(p.Duration)
	if preset == "" {
		preset = reqObj.RequestedDuration
	}
	now := time.Now().UTC()
	exp, normMode, err := computeOverseaExpiry(now, preset)
	if err != nil {
		return nil, err
	}

	grantOversea := p.GrantOversea
	grantZunyi := p.GrantZunyiServer
	if !grantOversea && !grantZunyi {
		grantOversea = reqObj.RequestOversea
		grantZunyi = reqObj.RequestZunyiServer
	}
	if !grantOversea && !grantZunyi {
		grantOversea = true
	}

	existing, _ := scanGrant(db.QueryRow(ctx, `SELECT `+selectGrantCols+` FROM oversea_access_grants WHERE device_ip = $1`, reqObj.DeviceIP))
	preserve := existing != nil && !existing.g.Revoked && (existing.expiresAt == nil || existing.expiresAt.After(now)) && existing.g.UserID == reqObj.UserID

	finalAllowOversea := grantOversea
	finalAllowZunyi := grantZunyi
	finalOverseaEnabled := grantOversea
	finalZunyiEnabled := grantZunyi
	finalExpiresAt := exp
	finalGrantMode := normMode
	var finalOverseaSess *time.Time
	if finalOverseaEnabled {
		finalOverseaSess = exp
	}
	var finalZunyiSess *time.Time
	if finalZunyiEnabled {
		finalZunyiSess = exp
	}

	if preserve {
		finalExpiresAt = maxExpiry(existing.expiresAt, exp)
		finalGrantMode = higherGrantMode(existing.g.GrantMode, normMode)
		if existing.g.AllowOversea && !grantOversea {
			finalAllowOversea = true
			finalOverseaEnabled = existing.g.Enabled
			finalOverseaSess = existing.sessionAt
		} else if finalAllowOversea {
			finalOverseaSess = effectiveExpiry(finalExpiresAt, exp)
		}
		if existing.g.AllowZunyiServer && !grantZunyi {
			finalAllowZunyi = true
			finalZunyiEnabled = existing.g.ZunyiServerEnabled
			finalZunyiSess = existing.zunyiSessionAt
		} else if finalAllowZunyi {
			finalZunyiSess = effectiveExpiry(finalExpiresAt, exp)
		}
	}

	var syncErrMsgs []string
	if finalAllowOversea && finalOverseaEnabled {
		eff := effectiveExpiry(finalExpiresAt, finalOverseaSess)
		if err := syncIPToROSListFn(ctx, reqObj.RouterDevice, overseaPortalROSList, reqObj.DeviceIP, reqObj.UserDisplayName, eff); err != nil {
			syncErrMsgs = append(syncErrMsgs, "海外节点: "+err.Error())
		}
	} else if !preserve && existing != nil {
		_ = removeIPFromROSListFn(ctx, reqObj.RouterDevice, overseaPortalROSList, reqObj.DeviceIP)
	}

	if finalAllowZunyi && finalZunyiEnabled {
		eff := effectiveExpiry(finalExpiresAt, finalZunyiSess)
		if err := syncIPToROSListFn(ctx, reqObj.RouterDevice, zunyiServerROSList, reqObj.DeviceIP, reqObj.UserDisplayName, eff); err != nil {
			syncErrMsgs = append(syncErrMsgs, "遵义服务器: "+err.Error())
		}
	} else if !preserve && existing != nil {
		_ = removeIPFromROSListFn(ctx, reqObj.RouterDevice, zunyiServerROSList, reqObj.DeviceIP)
	}

	if err := pinDHCPStaticLeaseFn(ctx, reqObj.RouterDevice, reqObj.DeviceIP, rosCommentOwner(reqObj.UserEmail, reqObj.Username, reqObj.UserDisplayName, reqObj.DeviceIP)); err != nil {
		syncErrMsgs = append(syncErrMsgs, "固定静态IP: "+err.Error())
	}

	syncOK := len(syncErrMsgs) == 0
	syncErrMsg := joinErrMsgs(syncErrMsgs)
	if !syncOK {
		rlog.Warn("failed to sync approved grant to ROS", "ip", reqObj.DeviceIP, "router", reqObj.RouterDevice, "err", syncErrMsg)
	}

	grantID := uuid.New().String()
	_, err = db.Exec(ctx, `
		INSERT INTO oversea_access_grants (
			id, user_id, username, user_display_name, user_email,
			device_ip, mac_address, site, router_device, grant_mode,
			allow_oversea, enabled, allow_zunyi_server, zunyi_server_enabled,
			revoked, expires_at, session_expires_at, zunyi_session_expires_at,
			approved_by, approved_by_name, approval_note,
			ros_synced, ros_sync_error, ros_synced_at
		) VALUES (
			$1, $2, $3, $4, $5,
			$6, $7, $8, $9, $10,
			$11, $12, $13, $14,
			false, $15, $16, $17,
			$18, $19, $20,
			$21, $22, NOW()
		)
		ON CONFLICT (device_ip) DO UPDATE SET
			user_id                  = EXCLUDED.user_id,
			username                 = EXCLUDED.username,
			user_display_name        = EXCLUDED.user_display_name,
			user_email               = EXCLUDED.user_email,
			mac_address              = CASE WHEN EXCLUDED.mac_address <> '' THEN EXCLUDED.mac_address ELSE oversea_access_grants.mac_address END,
			site                     = EXCLUDED.site,
			router_device            = EXCLUDED.router_device,
			grant_mode               = EXCLUDED.grant_mode,
			allow_oversea            = EXCLUDED.allow_oversea,
			enabled                  = EXCLUDED.enabled,
			allow_zunyi_server       = EXCLUDED.allow_zunyi_server,
			zunyi_server_enabled     = EXCLUDED.zunyi_server_enabled,
			revoked                  = false,
			expires_at               = EXCLUDED.expires_at,
			session_expires_at       = EXCLUDED.session_expires_at,
			zunyi_session_expires_at = EXCLUDED.zunyi_session_expires_at,
			approved_by              = EXCLUDED.approved_by,
			approved_by_name         = EXCLUDED.approved_by_name,
			approval_note            = EXCLUDED.approval_note,
			ros_synced               = EXCLUDED.ros_synced,
			ros_sync_error           = EXCLUDED.ros_sync_error,
			ros_synced_at            = NOW(),
			updated_at               = NOW()
	`, grantID, reqObj.UserID, reqObj.Username, reqObj.UserDisplayName, reqObj.UserEmail,
		reqObj.DeviceIP, reqObj.MACAddress, reqObj.Site, reqObj.RouterDevice, finalGrantMode,
		finalAllowOversea, finalOverseaEnabled, finalAllowZunyi, finalZunyiEnabled,
		finalExpiresAt, finalOverseaSess, finalZunyiSess,
		claims.UserID, adminName, note, syncOK, syncErrMsg)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("写入授权失败").Err()
	}

	_, err = db.Exec(ctx, `
		UPDATE oversea_access_requests
		SET status = 'approved', reviewed_by = $2, reviewed_by_name = $3, review_note = $4, reviewed_at = NOW(), updated_at = NOW()
		WHERE id = $1
	`, id, claims.UserID, adminName, note)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("更新申请状态失败").Err()
	}

	bindDeviceOwner(ctx, reqObj.DeviceIP, reqObj.UserID, reqObj.UserDisplayName, reqObj.Site)
	writeOverseaAuditLog(ctx, claims.UserID, adminName, "approve", reqObj.DeviceIP, reqObj.RouterDevice,
		fmt.Sprintf("审批通过 [%s] (mode=%s, ros_synced=%v) %s", formatScopeLabels(grantOversea, grantZunyi), finalGrantMode, syncOK, note))

	out, err := scanRequest(db.QueryRow(ctx, `SELECT `+selectRequestCols+` FROM oversea_access_requests WHERE id = $1`, id))
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("读取申请失败").Err()
	}
	return out, nil
}

//encore:api auth method=POST path=/gateway/portal/admin/grants
func AdminUpsertOverseasGrant(ctx context.Context, p *AdminUpsertGrantParams) (*OverseaAccessGrant, error) {
	claims, err := requireAdminUser()
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("request body required").Err()
	}
	if db == nil {
		return nil, errs.B().Code(errs.Unavailable).Msg("database unavailable").Err()
	}

	ip := strings.TrimSpace(p.DeviceIP)
	site, routerDev, ok := resolveOfficeSubnet(ip)
	if !ok {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("请填写有效的贵阳或遵义办公网设备 IP").Err()
	}

	now := time.Now().UTC()
	exp, normMode, err := computeOverseaExpiry(now, p.Duration)
	if err != nil {
		return nil, err
	}

	deviceMap := loadDeviceAliasMap(ctx)
	dev := deviceMap[ip]
	adminName := claimsDisplayName(claims)
	ownerUID := claims.UserID
	ownerUsername := strings.TrimSpace(claims.Username)
	if ownerUsername == "" {
		ownerUsername = adminName
	}
	ownerDisplayName := adminName
	ownerEmail := strings.TrimSpace(claims.Email)
	deviceLabel := strings.TrimSpace(p.UserName)
	aliasNote := deviceLabel
	if aliasNote == ownerDisplayName {
		aliasNote = ""
	}
	bindDeviceOwnerWithAlias(ctx, ip, ownerUID, ownerDisplayName, aliasNote, site)
	rosOwner := rosCommentOwner(ownerEmail, ownerUsername, deviceLabel, dev.DHCPHostname, ip)

	allowOversea := p.AllowOversea
	allowZunyi := p.AllowZunyiServer
	if !allowOversea && !allowZunyi {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("请至少勾选一项授权范围（海外节点或遵义服务器）").Err()
	}
	overseaEnabled := allowOversea && p.Enabled
	zunyiEnabled := allowZunyi && p.ZunyiServerEnabled

	var syncErrMsgs []string
	var overseaSessExp, zunyiSessExp *time.Time
	if overseaEnabled {
		overseaSessExp = exp
		if err := syncIPToROSListFn(ctx, routerDev, overseaPortalROSList, ip, rosOwner, exp); err != nil {
			syncErrMsgs = append(syncErrMsgs, "海外节点: "+err.Error())
		}
	} else {
		if err := removeIPFromROSListFn(ctx, routerDev, overseaPortalROSList, ip); err != nil {
			syncErrMsgs = append(syncErrMsgs, "海外节点摘除: "+err.Error())
		}
	}
	if zunyiEnabled {
		zunyiSessExp = exp
		if err := syncIPToROSListFn(ctx, routerDev, zunyiServerROSList, ip, rosOwner, exp); err != nil {
			syncErrMsgs = append(syncErrMsgs, "遵义服务器: "+err.Error())
		}
	} else {
		if err := removeIPFromROSListFn(ctx, routerDev, zunyiServerROSList, ip); err != nil {
			syncErrMsgs = append(syncErrMsgs, "遵义服务器摘除: "+err.Error())
		}
	}
	if err := pinDHCPStaticLeaseFn(ctx, routerDev, ip, rosOwner); err != nil {
		syncErrMsgs = append(syncErrMsgs, "固定静态IP: "+err.Error())
	}
	syncOK := len(syncErrMsgs) == 0
	syncErrMsg := joinErrMsgs(syncErrMsgs)

	note := strings.TrimSpace(p.Note)
	grantID := uuid.New().String()

	_, err = db.Exec(ctx, `
		INSERT INTO oversea_access_grants (
			id, user_id, username, user_display_name, user_email,
			device_ip, mac_address, site, router_device, grant_mode,
			allow_oversea, enabled, allow_zunyi_server, zunyi_server_enabled,
			revoked, expires_at, session_expires_at, zunyi_session_expires_at,
			approved_by, approved_by_name, approval_note,
			ros_synced, ros_sync_error, ros_synced_at
		) VALUES (
			$1, $2, $3, $4, $5,
			$6, $7, $8, $9, $10,
			$11, $12, $13, $14,
			false, $15, $16, $17,
			$18, $19, $20,
			$21, $22, NOW()
		)
		ON CONFLICT (device_ip) DO UPDATE SET
			user_id                  = EXCLUDED.user_id,
			username                 = EXCLUDED.username,
			user_display_name        = EXCLUDED.user_display_name,
			user_email               = EXCLUDED.user_email,
			site                     = EXCLUDED.site,
			router_device            = EXCLUDED.router_device,
			grant_mode               = EXCLUDED.grant_mode,
			allow_oversea            = EXCLUDED.allow_oversea,
			enabled                  = EXCLUDED.enabled,
			allow_zunyi_server       = EXCLUDED.allow_zunyi_server,
			zunyi_server_enabled     = EXCLUDED.zunyi_server_enabled,
			revoked                  = false,
			expires_at               = EXCLUDED.expires_at,
			session_expires_at       = EXCLUDED.session_expires_at,
			zunyi_session_expires_at = EXCLUDED.zunyi_session_expires_at,
			approved_by              = EXCLUDED.approved_by,
			approved_by_name         = EXCLUDED.approved_by_name,
			approval_note            = EXCLUDED.approval_note,
			ros_synced               = EXCLUDED.ros_synced,
			ros_sync_error           = EXCLUDED.ros_sync_error,
			ros_synced_at            = NOW(),
			updated_at               = NOW()
	`, grantID, ownerUID, ownerUsername, ownerDisplayName, ownerEmail, ip, dev.MACAddress, site, routerDev, normMode,
		allowOversea, overseaEnabled, allowZunyi, zunyiEnabled,
		exp, overseaSessExp, zunyiSessExp,
		claims.UserID, adminName, note, syncOK, syncErrMsg)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("保存直接授权失败").Err()
	}

	writeOverseaAuditLog(ctx, claims.UserID, adminName, "admin_grant", ip, routerDev,
		fmt.Sprintf("直接授权 归属:%s [%s] (mode=%s, oversea=%v, zunyi=%v, ros_synced=%v) %s",
			ownerDisplayName, formatScopeLabels(allowOversea, allowZunyi), normMode, overseaEnabled, zunyiEnabled, syncOK, note))

	out, err := scanGrant(db.QueryRow(ctx, `SELECT `+selectGrantCols+` FROM oversea_access_grants WHERE device_ip = $1`, ip))
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("读取授权失败").Err()
	}
	out.g.DeviceName = enrichDeviceName(loadDeviceAliasMap(ctx), ip)
	return &out.g, nil
}

//encore:api auth method=POST path=/gateway/portal/admin/grants/:id/revoke
func AdminRevokeOverseasGrant(ctx context.Context, id string) (*OverseaAccessGrant, error) {
	claims, err := requireAdminUser()
	if err != nil {
		return nil, err
	}
	if db == nil {
		return nil, errs.B().Code(errs.Unavailable).Msg("database unavailable").Err()
	}
	id = strings.TrimSpace(id)
	raw, err := scanGrant(db.QueryRow(ctx, `SELECT `+selectGrantCols+` FROM oversea_access_grants WHERE id = $1`, id))
	if err != nil {
		return nil, errs.B().Code(errs.NotFound).Msg("授权记录不存在").Err()
	}

	var syncErrMsgs []string
	if err := removeIPFromROSListFn(ctx, raw.g.RouterDevice, overseaPortalROSList, raw.g.DeviceIP); err != nil {
		syncErrMsgs = append(syncErrMsgs, "海外节点: "+err.Error())
	}
	if err := removeIPFromROSListFn(ctx, raw.g.RouterDevice, zunyiServerROSList, raw.g.DeviceIP); err != nil {
		syncErrMsgs = append(syncErrMsgs, "遵义服务器: "+err.Error())
	}
	syncOK := len(syncErrMsgs) == 0
	syncErrMsg := joinErrMsgs(syncErrMsgs)

	_, err = db.Exec(ctx, `
		UPDATE oversea_access_grants
		SET enabled = false, zunyi_server_enabled = false, revoked = true, ros_synced = $2, ros_sync_error = $3, ros_synced_at = NOW(), updated_at = NOW()
		WHERE id = $1
	`, id, syncOK, syncErrMsg)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("收回授权失败").Err()
	}

	writeOverseaAuditLog(ctx, claims.UserID, claimsDisplayName(claims), "revoke", raw.g.DeviceIP, raw.g.RouterDevice,
		fmt.Sprintf("管理员收回 %s 的全部准入授权 (ros_synced=%v)", raw.g.UserDisplayName, syncOK))

	out, err := scanGrant(db.QueryRow(ctx, `SELECT `+selectGrantCols+` FROM oversea_access_grants WHERE id = $1`, id))
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("读取授权失败").Err()
	}
	return &out.g, nil
}

//encore:api auth method=POST path=/gateway/portal/admin/sync
func AdminSyncOverseasROS(ctx context.Context) (*AdminSyncROSResponse, error) {
	claims, err := requireAdminUser()
	if err != nil {
		return nil, err
	}
	if db == nil {
		return &AdminSyncROSResponse{}, nil
	}

	// First expire any stale grants.
	res, err := reconcileOverseaGrantsOnce(ctx)
	if err != nil {
		return nil, err
	}

	// Also push all currently enabled non-revoked scopes idempotently to ROS.
	rows, err := db.Query(ctx, `
		SELECT `+selectGrantCols+`
		FROM oversea_access_grants
		WHERE revoked = false
		  AND ((allow_oversea = true AND enabled = true) OR (allow_zunyi_server = true AND zunyi_server_enabled = true))
	`)
	if err == nil {
		var active []grantRowRaw
		for rows.Next() {
			if raw, err := scanGrant(rows); err == nil {
				active = append(active, *raw)
			}
		}
		rows.Close()

		for _, item := range active {
			var syncErrMsgs []string
			if item.g.AllowOversea && item.g.Enabled {
				eff := effectiveExpiry(item.expiresAt, item.sessionAt)
				if err := syncIPToROSListFn(ctx, item.g.RouterDevice, overseaPortalROSList, item.g.DeviceIP, item.g.UserDisplayName, eff); err != nil {
					syncErrMsgs = append(syncErrMsgs, "海外节点: "+err.Error())
				}
			}
			if item.g.AllowZunyiServer && item.g.ZunyiServerEnabled {
				eff := effectiveExpiry(item.expiresAt, item.zunyiSessionAt)
				if err := syncIPToROSListFn(ctx, item.g.RouterDevice, zunyiServerROSList, item.g.DeviceIP, item.g.UserDisplayName, eff); err != nil {
					syncErrMsgs = append(syncErrMsgs, "遵义服务器: "+err.Error())
				}
			}
			syncOK := len(syncErrMsgs) == 0
			errMsg := joinErrMsgs(syncErrMsgs)
			if !syncOK {
				res.Errors++
			} else {
				res.Reconciled++
			}
			_, _ = db.Exec(ctx, `
				UPDATE oversea_access_grants
				SET ros_synced = $2, ros_sync_error = $3, ros_synced_at = NOW(), updated_at = NOW()
				WHERE id = $1
			`, item.g.ID, syncOK, errMsg)
		}
	}

	writeOverseaAuditLog(ctx, claims.UserID, claimsDisplayName(claims), "manual_sync", "", "",
		fmt.Sprintf("全量同步：成功 %d，自动回收 %d，失败 %d", res.Reconciled, res.Expired, res.Errors))

	return res, nil
}
