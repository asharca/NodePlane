// services/auth/users_test.go
package auth

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	encauth "encore.dev/beta/auth"
	"encore.dev/et"
	"github.com/golang-jwt/jwt/v5"
)

func TestAdminListAndUpdateUserRole(t *testing.T) {
	ctx := context.Background()
	suffix := time.Now().Format("150405.000000")
	primaryAdminID := "test-primary-admin-" + suffix
	workerUserID := "test-worker-user-" + suffix
	otherAdminID := "test-other-admin-" + suffix

	t.Setenv("OIDC_WORKSPACE_USER_ID", primaryAdminID)

	for _, u := range []struct {
		id, username, email, name, role, sub string
	}{
		{primaryAdminID, "primary-" + suffix, "primary@rhdata.cn", "Primary Admin", "admin", "sub-primary-" + suffix},
		{otherAdminID, "other-adm-" + suffix, "other@rhdata.cn", "Other Admin", "admin", "sub-other-" + suffix},
		{workerUserID, "worker-" + suffix, "worker@rhdata.cn", "Worker User", "user", "sub-worker-" + suffix},
	} {
		_, err := db.Exec(ctx, `
			INSERT INTO users (id, username, password_hash, email, display_name, role, role_source, oidc_issuer, oidc_sub, created_at)
			VALUES ($1, $2, 'hash', $3, $4, $5, 'auto', 'https://sso.example.com/realms/main', $6, NOW())
		`, u.id, u.username, u.email, u.name, u.role, u.sub)
		if err != nil {
			t.Fatalf("seed user %s: %v", u.id, err)
		}
	}
	t.Cleanup(func() {
		_, _ = db.Exec(ctx, `DELETE FROM users WHERE id IN ($1, $2, $3)`, primaryAdminID, otherAdminID, workerUserID)
	})

	// Non-admin caller must be denied.
	et.OverrideAuthInfo(encauth.UID(workerUserID), &UserClaims{
		UserID: workerUserID, Username: "worker", Role: "user",
	})
	if _, err := AdminListUsers(ctx); err == nil {
		t.Fatal("expected non-admin AdminListUsers to fail")
	}
	if _, err := AdminUpdateUserRole(ctx, workerUserID, &AdminUpdateUserRoleParams{Role: "admin"}); err == nil {
		t.Fatal("expected non-admin AdminUpdateUserRole to fail")
	}

	// Admin lists users.
	et.OverrideAuthInfo(encauth.UID(otherAdminID), &UserClaims{
		UserID: otherAdminID, Username: "other-adm", Role: "admin",
	})
	listResp, err := AdminListUsers(ctx)
	if err != nil {
		t.Fatalf("AdminListUsers failed: %v", err)
	}
	if listResp.Total < 3 || listResp.AdminCount < 2 {
		t.Fatalf("unexpected user counts: total=%d admins=%d", listResp.Total, listResp.AdminCount)
	}
	var sawPrimaryEnv bool
	for _, u := range listResp.Users {
		if u.ID == primaryAdminID && u.IsEnvAdmin {
			sawPrimaryEnv = true
		}
	}
	if !sawPrimaryEnv {
		t.Fatalf("expected primaryAdminID to have IsEnvAdmin=true")
	}

	// Promote worker -> admin with role_source='manual'.
	promoted, err := AdminUpdateUserRole(ctx, workerUserID, &AdminUpdateUserRoleParams{Role: "admin"})
	if err != nil {
		t.Fatalf("promote failed: %v", err)
	}
	if promoted.Role != "admin" || promoted.RoleSource != "manual" {
		t.Fatalf("unexpected promoted user: %+v", promoted)
	}

	// Cannot demote self.
	if _, err := AdminUpdateUserRole(ctx, otherAdminID, &AdminUpdateUserRoleParams{Role: "user"}); err == nil {
		t.Fatal("expected self-demotion to fail")
	}

	// Cannot demote env-locked admin.
	if _, err := AdminUpdateUserRole(ctx, primaryAdminID, &AdminUpdateUserRoleParams{Role: "user"}); err == nil {
		t.Fatal("expected env-locked admin demotion to fail")
	}

	// Demote worker back -> user succeeds.
	demoted, err := AdminUpdateUserRole(ctx, workerUserID, &AdminUpdateUserRoleParams{Role: "user"})
	if err != nil || demoted.Role != "user" {
		t.Fatalf("demote worker failed: item=%+v err=%v", demoted, err)
	}

	// Last-admin guard: remove all other admins except one un-locked admin and verify demoting fails.
	_, _ = db.Exec(ctx, `DELETE FROM users WHERE id = $1`, primaryAdminID)
	t.Setenv("OIDC_WORKSPACE_USER_ID", "")
	t.Setenv("OIDC_ADMIN_EMAILS", "")
	t.Setenv("OIDC_ADMIN_SUBS", "")
	var totalAdmins int
	if err := db.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE role = 'admin'`).Scan(&totalAdmins); err == nil && totalAdmins == 1 {
		et.OverrideAuthInfo(encauth.UID(workerUserID), &UserClaims{
			UserID: workerUserID, Role: "admin",
		})
		if _, err := AdminUpdateUserRole(ctx, otherAdminID, &AdminUpdateUserRoleParams{Role: "user"}); err == nil {
			t.Fatal("expected demoting last remaining admin to fail")
		}
	}
}

func TestManualAdminPreservedOnOIDCRelogin(t *testing.T) {
	privKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate rsa key: %v", err)
	}

	var issuerURL string
	signJWT := func(claims jwt.MapClaims) string {
		tok := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
		tok.Header["kid"] = "test-kid"
		s, err := tok.SignedString(privKey)
		if err != nil {
			t.Fatalf("sign jwt: %v", err)
		}
		return s
	}

	var lastCodeChallenge string
	var lastNonce string
	mux := http.NewServeMux()
	srv := httptest.NewServer(mux)
	defer srv.Close()
	issuerURL = srv.URL

	empSub := "kc-emp-promoted-" + time.Now().Format("150405.000000")
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"issuer":                                issuerURL,
			"authorization_endpoint":                issuerURL + "/auth",
			"token_endpoint":                        issuerURL + "/token",
			"jwks_uri":                              issuerURL + "/certs",
			"end_session_endpoint":                  issuerURL + "/logout",
			"id_token_signing_alg_values_supported": []string{"RS256"},
		})
	})
	mux.HandleFunc("/certs", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"keys": []map[string]any{{
				"kty": "RSA",
				"kid": "test-kid",
				"use": "sig",
				"alg": "RS256",
				"n":   base64.RawURLEncoding.EncodeToString(privKey.N.Bytes()),
				"e":   base64.RawURLEncoding.EncodeToString(big.NewInt(int64(privKey.E)).Bytes()),
			}},
		})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		verifier := r.FormValue("code_verifier")
		sum := sha256.Sum256([]byte(verifier))
		if base64.RawURLEncoding.EncodeToString(sum[:]) != lastCodeChallenge {
			http.Error(w, "pkce mismatch", http.StatusBadRequest)
			return
		}
		now := time.Now()
		idTok := signJWT(jwt.MapClaims{
			"iss":                issuerURL,
			"sub":                empSub,
			"aud":                "nodeplane-test",
			"exp":                now.Add(5 * time.Minute).Unix(),
			"iat":                now.Unix(),
			"nonce":              lastNonce,
			"email":              "employee@rhdata.cn",
			"email_verified":     true,
			"preferred_username": "employee@rhdata.cn",
			"name":               "Promoted Employee",
		})
		accessTok := signJWT(jwt.MapClaims{
			"iss": issuerURL,
			"sub": empSub,
			"azp": "nodeplane-test",
			"exp": now.Add(5 * time.Minute).Unix(),
			"iat": now.Unix(),
		})
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token": accessTok,
			"id_token":     idTok,
			"token_type":   "Bearer",
			"expires_in":   300,
		})
	})

	ctx := context.Background()
	suffix := time.Now().Format("150405.000000")
	wsAdminID := "ws-owner-" + suffix
	wsSubOrig := "sub-ws-original-" + suffix
	empUserID := "emp-promoted-" + suffix

	_, err = db.Exec(ctx, `
		INSERT INTO users (id, username, password_hash, email, display_name, role, role_source, oidc_issuer, oidc_sub, created_at)
		VALUES ($1, $2, 'hash', 'boss@rhdata.cn', 'Boss', 'admin', 'auto', $3, $4, NOW())
	`, wsAdminID, wsAdminID, issuerURL, wsSubOrig)
	if err != nil {
		t.Fatalf("seed workspace admin: %v", err)
	}
	_, err = db.Exec(ctx, `
		INSERT INTO users (id, username, password_hash, email, display_name, role, role_source, oidc_issuer, oidc_sub, created_at)
		VALUES ($1, $2, 'hash', 'employee@rhdata.cn', 'Employee', 'user', 'auto', $3, $4, NOW())
	`, empUserID, empUserID, issuerURL, empSub)
	if err != nil {
		t.Fatalf("seed employee: %v", err)
	}
	t.Cleanup(func() {
		_, _ = db.Exec(ctx, `DELETE FROM users WHERE id IN ($1, $2) OR (oidc_issuer = $3 AND oidc_sub = $4)`, wsAdminID, empUserID, issuerURL, empSub)
	})

	t.Setenv("OIDC_ISSUER", issuerURL)
	t.Setenv("OIDC_CLIENT_ID", "nodeplane-test")
	t.Setenv("OIDC_CLIENT_SECRET", "secret-123")
	t.Setenv("OIDC_ALLOWED_ORIGINS", "https://np.rhdata.cn")
	t.Setenv("OIDC_WORKSPACE_USER_ID", wsAdminID)
	t.Setenv("OIDC_ADMIN_EMAILS", "boss@rhdata.cn")
	t.Setenv("OIDC_ALLOW_EMPLOYEE_PORTAL", "true")

	// Promote employee to admin via User Management API.
	et.OverrideAuthInfo(encauth.UID(wsAdminID), &UserClaims{
		UserID: wsAdminID, Username: "boss", Role: "admin",
	})
	if _, err := AdminUpdateUserRole(ctx, empUserID, &AdminUpdateUserRoleParams{Role: "admin"}); err != nil {
		t.Fatalf("AdminUpdateUserRole promote failed: %v", err)
	}

	// Employee logs in again via OIDC without any IdP admin claims.
	startReq := httptest.NewRequest(http.MethodGet, "http://internal/auth/oidc/start", nil)
	startReq.Header.Set("X-Forwarded-Proto", "https")
	startReq.Header.Set("X-Forwarded-Host", "np.rhdata.cn")
	startRec := httptest.NewRecorder()
	handleOIDCStart(startRec, startReq)
	if startRec.Code != http.StatusFound {
		t.Fatalf("OIDCStart failed: %d %s", startRec.Code, startRec.Body.String())
	}
	loc, _ := url.Parse(startRec.Header().Get("Location"))
	state := loc.Query().Get("state")
	lastNonce = loc.Query().Get("nonce")
	lastCodeChallenge = loc.Query().Get("code_challenge")

	cbReq := httptest.NewRequest(http.MethodGet, "http://internal/auth/oidc/callback?state="+url.QueryEscape(state)+"&code=code-manual-admin", nil)
	cbRec := httptest.NewRecorder()
	handleOIDCCallback(cbRec, cbReq)
	cbLoc, _ := url.Parse(cbRec.Header().Get("Location"))
	ticket := cbLoc.Query().Get("oidc_ticket")
	if ticket == "" {
		t.Fatalf("expected oidc_ticket, got %s", cbLoc.String())
	}

	exResp, err := ExchangeOIDC(ctx, &ExchangeOIDCParams{Ticket: ticket})
	if err != nil {
		t.Fatalf("ExchangeOIDC failed: %v", err)
	}
	if exResp.UserID != empUserID {
		t.Fatalf("expected manual admin to keep own user_id %q, got %q", empUserID, exResp.UserID)
	}
	if exResp.Role != "admin" {
		t.Fatalf("expected manual admin role='admin' preserved on relogin, got %q", exResp.Role)
	}

	var gotWsSub string
	if err := db.QueryRow(ctx, `SELECT oidc_sub FROM users WHERE id = $1`, wsAdminID).Scan(&gotWsSub); err != nil || gotWsSub != wsSubOrig {
		t.Fatalf("workspace owner oidc_sub mutated: got %q err=%v", gotWsSub, err)
	}
}
