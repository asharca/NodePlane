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

	// Stub ROS sync/remove calls cleanly.
	var syncCalls []string
	var removeCalls []string
	origSync := syncOverseaIPToROSFn
	origRemove := removeOverseaIPFromROSFn
	syncOverseaIPToROSFn = func(_ context.Context, routerDevice, ip, _ string, _ *time.Time) error {
		syncCalls = append(syncCalls, routerDevice+":"+ip)
		return nil
	}
	removeOverseaIPFromROSFn = func(_ context.Context, routerDevice, ip string) error {
		removeCalls = append(removeCalls, routerDevice+":"+ip)
		return nil
	}
	defer func() {
		syncOverseaIPToROSFn = origSync
		removeOverseaIPFromROSFn = origRemove
	}()

	// 1. Employee applies for overseas access.
	empUID := "emp-portal-test"
	et.OverrideAuthInfo(auth.UID(empUID), &authsvc.UserClaims{
		UserID:      empUID,
		Username:    "lisi",
		DisplayName: "李四",
		Email:       "lisi@rhzy.ai",
		Role:        "user",
	})
	reqResp, err := ApplyOverseasAccess(ctx, &ApplyOverseasParams{
		DeviceIP: testIP,
		Duration: "today",
		Reason:   "查看海外文档",
	})
	if err != nil {
		t.Fatalf("ApplyOverseasAccess failed: %v", err)
	}
	if reqResp.Status != "pending" || reqResp.Site != "贵阳" || reqResp.RouterDevice != "guiyang" {
		t.Fatalf("unexpected request: %+v", reqResp)
	}

	// Duplicate pending request must fail.
	if _, err := ApplyOverseasAccess(ctx, &ApplyOverseasParams{
		DeviceIP: testIP, Duration: "2h", Reason: "重复",
	}); err == nil {
		t.Fatal("expected duplicate pending request to fail")
	}

	// 2. Non-admin cannot call admin review directly (defense in depth).
	if _, err := AdminReviewOverseasRequest(ctx, reqResp.ID, &AdminReviewRequestParams{Approve: true}); err == nil {
		t.Fatal("expected employee call to AdminReviewOverseasRequest to fail")
	}

	// 3. Admin approves request -> syncs to guiyang and binds device owner.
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
	if revResp.Status != "approved" || len(syncCalls) != 1 || syncCalls[0] != "guiyang:"+testIP {
		t.Fatalf("unexpected approval result: %+v syncCalls=%v", revResp, syncCalls)
	}

	// Verify device owner bound in gateway_device_aliases.
	var ownerName string
	if err := db.QueryRow(ctx, `SELECT owner_display_name FROM gateway_device_aliases WHERE ip = $1`, testIP).Scan(&ownerName); err != nil || ownerName != "李四" {
		t.Fatalf("expected owner_display_name='李四', got %q err=%v", ownerName, err)
	}

	// 4. Employee toggles OFF then ON with 2h duration.
	et.OverrideAuthInfo(auth.UID(empUID), &authsvc.UserClaims{
		UserID:      empUID,
		Username:    "lisi",
		DisplayName: "李四",
		Email:       "lisi@rhzy.ai",
		Role:        "user",
	})
	offGrant, err := ToggleOverseasAccess(ctx, &ToggleOverseasParams{DeviceIP: testIP, Enabled: false})
	if err != nil || offGrant.Enabled || len(removeCalls) != 1 {
		t.Fatalf("toggle OFF failed: grant=%+v err=%v removeCalls=%v", offGrant, err, removeCalls)
	}

	onGrant, err := ToggleOverseasAccess(ctx, &ToggleOverseasParams{DeviceIP: testIP, Enabled: true, Duration: "2h"})
	if err != nil || !onGrant.Enabled || onGrant.SessionExpiresAt == "" || len(syncCalls) != 2 {
		t.Fatalf("toggle ON failed: grant=%+v err=%v syncCalls=%v", onGrant, err, syncCalls)
	}

	// Another employee must NOT be able to toggle someone else's device.
	et.OverrideAuthInfo(auth.UID("other-emp"), &authsvc.UserClaims{UserID: "other-emp", Role: "user"})
	if _, err := ToggleOverseasAccess(ctx, &ToggleOverseasParams{DeviceIP: testIP, Enabled: false}); err == nil {
		t.Fatal("expected other user toggle to fail")
	}

	// 5. Simulate expired session_expires_at and verify reconciler expires and removes from ROS.
	_, err = db.Exec(ctx, `UPDATE oversea_access_grants SET session_expires_at = NOW() - interval '1 minute' WHERE device_ip = $1`, testIP)
	if err != nil {
		t.Fatalf("expire test update failed: %v", err)
	}
	recRes, err := reconcileOverseaGrantsOnce(ctx)
	if err != nil || recRes.Expired != 1 || len(removeCalls) != 2 {
		t.Fatalf("expected 1 expired grant removed, got res=%+v err=%v removeCalls=%v", recRes, err, removeCalls)
	}

	// Cleanup.
	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_requests WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_access_grants WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM oversea_audit_logs WHERE device_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM gateway_device_aliases WHERE ip = $1`, testIP)
}
