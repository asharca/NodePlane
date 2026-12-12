package gateway

import (
	"context"
	"strings"
	"testing"
	"time"

	"encore.dev/beta/auth"
	"encore.dev/et"

	authsvc "subs-check-re/services/auth"
)

func TestResolveOfficeSubnet(t *testing.T) {
	cases := []struct {
		ip         string
		wantSite   string
		wantRouter string
		wantOK     bool
	}{
		{"192.168.10.55", "贵阳", "guiyang", true},
		{"192.168.11.93", "贵阳", "guiyang", true},
		{"192.168.20.42", "贵阳", "guiyang", true},
		{"192.168.99.10", "贵阳", "guiyang", true},
		{"10.0.10.55", "遵义", "zhuhailu", true},
		{"10.0.1.8", "遵义", "zhuhailu", true},
		{"10.0.200.222", "遵义", "zhuhailu", true},
		{"192.168.5.10", "遵义", "zhuhailu", true},
		{"10.8.0.10", "遵义", "zhuhailu", true},
		// Gateway & infrastructure IPs must be rejected
		{"192.168.10.1", "", "", false},
		{"10.0.10.1", "", "", false},
		{"10.0.10.2", "", "", false},
		{"10.0.10.4", "", "", false},
		{"192.168.122.1", "", "", false},
		// Non-office & public IPs must be rejected
		{"127.0.0.1", "", "", false},
		{"8.8.8.8", "", "", false},
		{"172.18.0.3", "", "", false},
		{"not-an-ip", "", "", false},
	}

	for _, tc := range cases {
		site, router, ok := resolveOfficeSubnet(tc.ip)
		if site != tc.wantSite || router != tc.wantRouter || ok != tc.wantOK {
			t.Errorf("resolveOfficeSubnet(%q) = (%q, %q, %v), want (%q, %q, %v)",
				tc.ip, site, router, ok, tc.wantSite, tc.wantRouter, tc.wantOK)
		}
	}
}

func TestSanitizeROSComment(t *testing.T) {
	got := sanitizeROSComment(`张三 (zhang.san@rhzy.ai) "hello" [bad]; /remove`)
	if strings.ContainsAny(got, `"[]; `) {
		t.Fatalf("unexpected unsafe chars in ROS comment: %q", got)
	}
	if !strings.HasPrefix(got, "NP-PORTAL:") {
		t.Fatalf("expected NP-PORTAL prefix, got %q", got)
	}
}

func TestOverseaPortalLifecycleAndReconciler(t *testing.T) {
	if db == nil {
		t.Skip("no DB available")
	}
	ctx := context.Background()
	testIP := "192.168.11.241"
	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_requests WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_grants WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_audit_logs WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM gateway_device_aliases WHERE ip = $1`, testIP)

	// Stub ROS sync/remove/DHCP pin calls cleanly.
	var syncCalls []string
	var removeCalls []string
	var pinCalls []string
	origSync := syncIPToROSListFn
	origRemove := removeIPFromROSListFn
	origPin := pinDHCPStaticLeaseFn
	syncIPToROSListFn = func(_ context.Context, routerDevice, listName, ip, _ string, _ *time.Time) error {
		syncCalls = append(syncCalls, routerDevice+":"+listName+":"+ip)
		return nil
	}
	removeIPFromROSListFn = func(_ context.Context, routerDevice, listName, ip string) error {
		removeCalls = append(removeCalls, routerDevice+":"+listName+":"+ip)
		return nil
	}
	pinDHCPStaticLeaseFn = func(_ context.Context, routerDevice, ip, comment string) error {
		pinCalls = append(pinCalls, routerDevice+":"+ip+":"+comment)
		return nil
	}
	defer func() {
		syncIPToROSListFn = origSync
		removeIPFromROSListFn = origRemove
		pinDHCPStaticLeaseFn = origPin
	}()

	// 1. Employee applies for overseas access (no scope must fail).
	empUID := "emp-portal-test"
	et.OverrideAuthInfo(auth.UID(empUID), &authsvc.UserClaims{
		UserID:      empUID,
		Username:    "lisi",
		DisplayName: "李四",
		Email:       "lisi@rhzy.ai",
		Role:        "user",
	})
	if _, err := ApplyOverseasAccess(ctx, &ApplyOverseasParams{
		DeviceIP: testIP, Duration: "today", Reason: "未勾选范围",
	}); err == nil {
		t.Fatal("expected empty scope apply to fail")
	}

	reqResp, err := ApplyOverseasAccess(ctx, &ApplyOverseasParams{
		DeviceIP:       testIP,
		Duration:       "today",
		Reason:         "查看海外文档",
		RequestOversea: true,
	})
	if err != nil {
		t.Fatalf("ApplyOverseasAccess failed: %v", err)
	}
	if reqResp.Status != "pending" || reqResp.Site != "贵阳" || reqResp.RouterDevice != "guiyang" || !reqResp.RequestOversea || reqResp.RequestZunyiServer {
		t.Fatalf("unexpected request: %+v", reqResp)
	}

	// Duplicate pending request must fail.
	if _, err := ApplyOverseasAccess(ctx, &ApplyOverseasParams{
		DeviceIP: testIP, Duration: "2h", Reason: "重复", RequestOversea: true,
	}); err == nil {
		t.Fatal("expected duplicate pending request to fail")
	}

	// 2. Non-admin cannot call admin review directly (defense in depth).
	if _, err := AdminReviewOverseasRequest(ctx, reqResp.ID, &AdminReviewRequestParams{Approve: true}); err == nil {
		t.Fatal("expected employee call to AdminReviewOverseasRequest to fail")
	}

	// 3. Admin approves request -> syncs to guiyang OVERSEA-PORTAL-USERS and binds device owner.
	adminUID := "admin-portal-test"
	et.OverrideAuthInfo(auth.UID(adminUID), &authsvc.UserClaims{
		UserID:      adminUID,
		Username:    "admin",
		DisplayName: "管理员",
		Role:        "admin",
	})
	revResp, err := AdminReviewOverseasRequest(ctx, reqResp.ID, &AdminReviewRequestParams{
		Approve:  true,
		Duration: "permanent",
		Note:     "批准",
	})
	if err != nil {
		t.Fatalf("AdminReviewOverseasRequest failed: %v", err)
	}
	if revResp.Status != "approved" || len(syncCalls) != 1 || syncCalls[0] != "guiyang:"+overseaPortalROSList+":"+testIP {
		t.Fatalf("unexpected approval result: %+v syncCalls=%v", revResp, syncCalls)
	}
	if len(pinCalls) != 1 || pinCalls[0] != "guiyang:"+testIP+":lisi@rhzy.ai" {
		t.Fatalf("expected DHCP static lease pin on approve, got %v", pinCalls)
	}

	// Verify device owner bound in gateway_device_aliases.
	var ownerName string
	if err := db.QueryRow(ctx, `SELECT owner_display_name FROM gateway_device_aliases WHERE ip = $1`, testIP).Scan(&ownerName); err != nil || ownerName != "李四" {
		t.Fatalf("expected owner_display_name='李四', got %q err=%v", ownerName, err)
	}

	// 4. Employee toggles OFF then ON with 2h duration; unapproved zunyi_server toggle must fail.
	et.OverrideAuthInfo(auth.UID(empUID), &authsvc.UserClaims{
		UserID:      empUID,
		Username:    "lisi",
		DisplayName: "李四",
		Email:       "lisi@rhzy.ai",
		Role:        "user",
	})
	if _, err := ToggleOverseasAccess(ctx, &ToggleOverseasParams{DeviceIP: testIP, Scope: "zunyi_server", Enabled: true}); err == nil {
		t.Fatal("expected toggle for unapproved zunyi_server scope to fail")
	}
	offGrant, err := ToggleOverseasAccess(ctx, &ToggleOverseasParams{DeviceIP: testIP, Scope: "oversea", Enabled: false})
	if err != nil || offGrant.Enabled || len(removeCalls) != 1 || removeCalls[0] != "guiyang:"+overseaPortalROSList+":"+testIP {
		t.Fatalf("toggle OFF failed: grant=%+v err=%v removeCalls=%v", offGrant, err, removeCalls)
	}

	onGrant, err := ToggleOverseasAccess(ctx, &ToggleOverseasParams{DeviceIP: testIP, Scope: "oversea", Enabled: true, Duration: "2h"})
	if err != nil || !onGrant.Enabled || onGrant.SessionExpiresAt == "" || len(syncCalls) != 2 {
		t.Fatalf("toggle ON failed: grant=%+v err=%v syncCalls=%v", onGrant, err, syncCalls)
	}

	// Another employee must NOT be able to toggle someone else's device.
	et.OverrideAuthInfo(auth.UID("other-emp"), &authsvc.UserClaims{UserID: "other-emp", Role: "user"})
	if _, err := ToggleOverseasAccess(ctx, &ToggleOverseasParams{DeviceIP: testIP, Enabled: false}); err == nil {
		t.Fatal("expected other user toggle to fail")
	}

	// 5. Supplementary apply for zunyi_server preserves active oversea grant and adds ZUNYI-SERVER-USERS.
	et.OverrideAuthInfo(auth.UID(empUID), &authsvc.UserClaims{
		UserID:      empUID,
		Username:    "lisi",
		DisplayName: "李四",
		Email:       "lisi@rhzy.ai",
		Role:        "user",
	})
	suppReq, err := ApplyOverseasAccess(ctx, &ApplyOverseasParams{
		DeviceIP:           testIP,
		Duration:           "today",
		Reason:             "需要连接遵义 MySQL",
		RequestZunyiServer: true,
	})
	if err != nil || suppReq.RequestOversea || !suppReq.RequestZunyiServer {
		t.Fatalf("supplementary apply failed: req=%+v err=%v", suppReq, err)
	}
	et.OverrideAuthInfo(auth.UID(adminUID), &authsvc.UserClaims{
		UserID:      adminUID,
		Username:    "admin",
		DisplayName: "管理员",
		Role:        "admin",
	})
	if _, err := AdminReviewOverseasRequest(ctx, suppReq.ID, &AdminReviewRequestParams{
		Approve:          true,
		GrantZunyiServer: true,
	}); err != nil {
		t.Fatalf("supplementary approve failed: %v", err)
	}
	// Should have idempotently refreshed OVERSEA-PORTAL-USERS and synced ZUNYI-SERVER-USERS.
	if len(syncCalls) != 4 || syncCalls[3] != "guiyang:"+zunyiServerROSList+":"+testIP {
		t.Fatalf("expected ZUNYI-SERVER-USERS sync at index 3, got %v", syncCalls)
	}

	// Verify both scopes are enabled and independent toggle works.
	et.OverrideAuthInfo(auth.UID(empUID), &authsvc.UserClaims{
		UserID:      empUID,
		Username:    "lisi",
		DisplayName: "李四",
		Email:       "lisi@rhzy.ai",
		Role:        "user",
	})
	portalMe, err := GetPortalMe(ctx)
	if err != nil || len(portalMe.MyGrants) == 0 || !portalMe.MyGrants[0].AllowOversea || !portalMe.MyGrants[0].AllowZunyiServer {
		t.Fatalf("expected GetPortalMe dual grant in MyGrants, got %+v err=%v", portalMe, err)
	}
	togZunyiOff, err := ToggleOverseasAccess(ctx, &ToggleOverseasParams{DeviceIP: testIP, Scope: "zunyi_server", Enabled: false})
	if err != nil || !togZunyiOff.AllowOversea || !togZunyiOff.Enabled || !togZunyiOff.AllowZunyiServer || togZunyiOff.ZunyiServerEnabled {
		t.Fatalf("expected oversea preserved ON and zunyi OFF, got %+v err=%v", togZunyiOff, err)
	}
	togZunyiOn, err := ToggleOverseasAccess(ctx, &ToggleOverseasParams{DeviceIP: testIP, Scope: "zunyi_server", Enabled: true, Duration: "2h"})
	if err != nil || !togZunyiOn.ZunyiServerEnabled || togZunyiOn.ZunyiSessionExpiresAt == "" {
		t.Fatalf("toggle zunyi ON failed: %+v err=%v", togZunyiOn, err)
	}

	// 6. Simulate expired zunyi_session_expires_at ONLY -> removes ZUNYI-SERVER-USERS while keeping OVERSEA-PORTAL-USERS active.
	_, err = db.Exec(ctx, `UPDATE oversea_access_grants SET zunyi_session_expires_at = NOW() - interval '1 minute' WHERE device_ip = $1`, testIP)
	if err != nil {
		t.Fatalf("expire zunyi update failed: %v", err)
	}
	recRes, err := reconcileOverseaGrantsOnce(ctx)
	if err != nil || recRes.Expired != 1 {
		t.Fatalf("expected 1 partial expired grant, got res=%+v err=%v", recRes, err)
	}
	if last := removeCalls[len(removeCalls)-1]; last != "guiyang:"+zunyiServerROSList+":"+testIP {
		t.Fatalf("expected ONLY ZUNYI-SERVER-USERS removed, got %v", removeCalls)
	}
	afterPartial, err := scanGrant(db.QueryRow(ctx, `SELECT `+selectGrantCols+` FROM oversea_access_grants WHERE device_ip = $1`, testIP))
	if err != nil || !afterPartial.g.Enabled || afterPartial.g.ZunyiServerEnabled {
		t.Fatalf("expected oversea still enabled and zunyi disabled, got %+v err=%v", afterPartial, err)
	}

	// 7. Admin revoke removes BOTH OVERSEA-PORTAL-USERS and ZUNYI-SERVER-USERS.
	et.OverrideAuthInfo(auth.UID(adminUID), &authsvc.UserClaims{
		UserID:      adminUID,
		Username:    "admin",
		DisplayName: "管理员",
		Role:        "admin",
	})
	revokedGrant, err := AdminRevokeOverseasGrant(ctx, afterPartial.g.ID)
	if err != nil || !revokedGrant.Revoked || revokedGrant.Enabled || revokedGrant.ZunyiServerEnabled {
		t.Fatalf("admin revoke failed: %+v err=%v", revokedGrant, err)
	}
	if len(removeCalls) < 5 {
		t.Fatalf("expected both ROS lists removed on revoke, got %v", removeCalls)
	}

	// Cleanup.
	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_requests WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_grants WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_audit_logs WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM gateway_device_aliases WHERE ip = $1`, testIP)
}

func TestOverseaPortalDualScopeApplyApprove(t *testing.T) {
	if db == nil {
		t.Skip("no DB available")
	}
	ctx := context.Background()
	testIP := "192.168.11.242"
	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_requests WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_grants WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_audit_logs WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM gateway_device_aliases WHERE ip = $1`, testIP)

	var syncCalls []string
	var pinCalls []string
	origSync := syncIPToROSListFn
	origRemove := removeIPFromROSListFn
	origPin := pinDHCPStaticLeaseFn
	syncIPToROSListFn = func(_ context.Context, routerDevice, listName, ip, _ string, _ *time.Time) error {
		syncCalls = append(syncCalls, routerDevice+":"+listName+":"+ip)
		return nil
	}
	removeIPFromROSListFn = func(_ context.Context, _, _, _ string) error { return nil }
	pinDHCPStaticLeaseFn = func(_ context.Context, routerDevice, ip, comment string) error {
		pinCalls = append(pinCalls, routerDevice+":"+ip+":"+comment)
		return nil
	}
	defer func() {
		syncIPToROSListFn = origSync
		removeIPFromROSListFn = origRemove
		pinDHCPStaticLeaseFn = origPin
	}()

	empUID := "emp-dual-test"
	et.OverrideAuthInfo(auth.UID(empUID), &authsvc.UserClaims{
		UserID: empUID, Username: "wang", DisplayName: "王五", Role: "user",
	})
	reqResp, err := ApplyOverseasAccess(ctx, &ApplyOverseasParams{
		DeviceIP:           testIP,
		Duration:           "today",
		Reason:             "海外查文档并连遵义服务器",
		RequestOversea:     true,
		RequestZunyiServer: true,
	})
	if err != nil {
		t.Fatalf("dual apply failed: %v", err)
	}

	adminUID := "admin-dual-test"
	et.OverrideAuthInfo(auth.UID(adminUID), &authsvc.UserClaims{
		UserID: adminUID, Username: "admin", DisplayName: "管理员", Role: "admin",
	})
	if _, err := AdminReviewOverseasRequest(ctx, reqResp.ID, &AdminReviewRequestParams{
		Approve: true,
	}); err != nil {
		t.Fatalf("dual approve failed: %v", err)
	}
	if len(syncCalls) != 2 ||
		syncCalls[0] != "guiyang:"+overseaPortalROSList+":"+testIP ||
		syncCalls[1] != "guiyang:"+zunyiServerROSList+":"+testIP {
		t.Fatalf("expected both ROS lists synced, got %v", syncCalls)
	}
	if len(pinCalls) != 1 || pinCalls[0] != "guiyang:"+testIP+":wang" {
		t.Fatalf("expected DHCP static lease pin on dual approve, got %v", pinCalls)
	}

	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_requests WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_grants WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_audit_logs WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM gateway_device_aliases WHERE ip = $1`, testIP)
}

func TestAdminUpsertGrantPinsDHCPStaticLeaseAndCommentFallback(t *testing.T) {
	if got := rosCommentOwner("张三", "1471338747@qq.com", "192.168.10.55"); got != "1471338747@qq.com" {
		t.Fatalf("expected rosCommentOwner to skip non-ASCII-only name, got %q", got)
	}
	if got := rosCommentOwner("杜松", "192.168.10.55"); got != "192.168.10.55" {
		t.Fatalf("expected rosCommentOwner to fall back to IP, got %q", got)
	}

	if db == nil {
		t.Skip("no DB available")
	}
	ctx := context.Background()
	testIP := "192.168.11.243"
	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_grants WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_audit_logs WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM gateway_device_aliases WHERE ip = $1`, testIP)

	var pinCalls []string
	origSync := syncIPToROSListFn
	origRemove := removeIPFromROSListFn
	origPin := pinDHCPStaticLeaseFn
	syncIPToROSListFn = func(_ context.Context, _, _, _, _ string, _ *time.Time) error { return nil }
	removeIPFromROSListFn = func(_ context.Context, _, _, _ string) error { return nil }
	pinDHCPStaticLeaseFn = func(_ context.Context, routerDevice, ip, comment string) error {
		pinCalls = append(pinCalls, routerDevice+":"+ip+":"+comment)
		return nil
	}
	defer func() {
		syncIPToROSListFn = origSync
		removeIPFromROSListFn = origRemove
		pinDHCPStaticLeaseFn = origPin
	}()

	adminUID := "admin-upsert-pin-test"
	et.OverrideAuthInfo(auth.UID(adminUID), &authsvc.UserClaims{
		UserID:      adminUID,
		Username:    "admin",
		DisplayName: "管理员",
		Role:        "admin",
	})
	grant, err := AdminUpsertOverseasGrant(ctx, &AdminUpsertGrantParams{
		DeviceIP:     testIP,
		UserName:     "杜松",
		Duration:     "permanent",
		AllowOversea: true,
		Enabled:      true,
		Note:         "直接授权固定IP",
	})
	if err != nil {
		t.Fatalf("AdminUpsertOverseasGrant failed: %v", err)
	}
	if !grant.ROSSynced {
		t.Fatalf("expected ROSSynced=true, got %+v", grant)
	}
	if grant.UserID != adminUID || grant.UserDisplayName != "管理员" {
		t.Fatalf("expected grant owned by operating admin %q ('管理员'), got %q (%q)", adminUID, grant.UserID, grant.UserDisplayName)
	}
	if len(pinCalls) != 1 || pinCalls[0] != "guiyang:"+testIP+":admin" {
		t.Fatalf("expected DHCP static lease pin with admin ASCII fallback comment, got %v", pinCalls)
	}
	var aliasOwnerID, aliasCustomName string
	if err := db.QueryRow(ctx, `SELECT owner_user_id, custom_name FROM gateway_device_aliases WHERE ip = $1`, testIP).Scan(&aliasOwnerID, &aliasCustomName); err != nil {
		t.Fatalf("query alias: %v", err)
	}
	if aliasOwnerID != adminUID || aliasCustomName != "管理员 · 杜松" {
		t.Fatalf("unexpected device alias binding: owner=%q custom=%q", aliasOwnerID, aliasCustomName)
	}

	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_grants WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_audit_logs WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM gateway_device_aliases WHERE ip = $1`, testIP)
}

func TestAdminApplyMachineBelongsToAdminAndSelfApproves(t *testing.T) {
	if db == nil {
		t.Skip("no DB available")
	}
	ctx := context.Background()
	testIP := "10.0.10.244"
	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_requests WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_grants WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_audit_logs WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM gateway_device_aliases WHERE ip = $1`, testIP)

	var syncCalls []string
	origSync := syncIPToROSListFn
	origRemove := removeIPFromROSListFn
	origPin := pinDHCPStaticLeaseFn
	syncIPToROSListFn = func(_ context.Context, routerDevice, listName, ip, _ string, _ *time.Time) error {
		syncCalls = append(syncCalls, routerDevice+":"+listName+":"+ip)
		return nil
	}
	removeIPFromROSListFn = func(_ context.Context, _, _, _ string) error { return nil }
	pinDHCPStaticLeaseFn = func(_ context.Context, _, _, _ string) error { return nil }
	defer func() {
		syncIPToROSListFn = origSync
		removeIPFromROSListFn = origRemove
		pinDHCPStaticLeaseFn = origPin
	}()

	adminUID := "admin-self-apply-test"
	et.OverrideAuthInfo(auth.UID(adminUID), &authsvc.UserClaims{
		UserID:      adminUID,
		Username:    "admin",
		DisplayName: "管理员",
		Email:       "admin@rhdata.cn",
		Role:        "admin",
	})

	reqResp, err := ApplyOverseasAccess(ctx, &ApplyOverseasParams{
		DeviceIP:           testIP,
		DeviceName:         "遵义测试机",
		Duration:           "7d",
		Reason:             "管理员新增测试机申请访问",
		RequestOversea:     true,
		RequestZunyiServer: true,
	})
	if err != nil {
		t.Fatalf("ApplyOverseasAccess failed: %v", err)
	}
	if reqResp.UserID != adminUID || reqResp.Status != "pending" {
		t.Fatalf("unexpected admin apply response: %+v", reqResp)
	}
	if reqResp.DeviceName != "管理员 · 遵义测试机" {
		t.Fatalf("expected DeviceName '管理员 · 遵义测试机', got %q", reqResp.DeviceName)
	}

	var ownerUID, ownerDisp, customName string
	if err := db.QueryRow(ctx, `
		SELECT owner_user_id, owner_display_name, custom_name
		FROM gateway_device_aliases WHERE ip = $1
	`, testIP).Scan(&ownerUID, &ownerDisp, &customName); err != nil {
		t.Fatalf("query gateway_device_aliases: %v", err)
	}
	if ownerUID != adminUID || ownerDisp != "管理员" || customName != "管理员 · 遵义测试机" {
		t.Fatalf("unexpected alias row: uid=%q disp=%q custom=%q", ownerUID, ownerDisp, customName)
	}

	// Admin self-approves their pending application.
	revResp, err := AdminReviewOverseasRequest(ctx, reqResp.ID, &AdminReviewRequestParams{
		Approve:          true,
		GrantOversea:     true,
		GrantZunyiServer: true,
		Note:             "自审通过",
	})
	if err != nil {
		t.Fatalf("self-approve failed: %v", err)
	}
	if revResp.Status != "approved" || len(syncCalls) != 2 {
		t.Fatalf("unexpected self-approve result: %+v syncCalls=%v", revResp, syncCalls)
	}

	overview, err := AdminListOverseasOverview(ctx)
	if err != nil {
		t.Fatalf("AdminListOverseasOverview failed: %v", err)
	}
	var foundGrant bool
	for _, g := range overview.Grants {
		if g.DeviceIP == testIP {
			foundGrant = true
			if g.UserID != adminUID || g.DeviceName != "管理员 · 遵义测试机" {
				t.Fatalf("unexpected overview grant: %+v", g)
			}
		}
	}
	if !foundGrant {
		t.Fatalf("expected grant for %s in AdminListOverseasOverview", testIP)
	}

	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_requests WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_grants WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_audit_logs WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM gateway_device_aliases WHERE ip = $1`, testIP)
}
