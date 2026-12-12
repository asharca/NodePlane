// services/auth/oidc_test.go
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
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func TestPublicRegistrationDisabledByDefault(t *testing.T) {
	_, err := Register(context.Background(), &RegisterParams{
		Username:   "unwanted",
		Password:   "pass1234",
		InviteCode: "ashark",
	})
	if err == nil {
		t.Fatal("expected registration to fail when ALLOW_REGISTRATION is unset")
	}
}

func TestPasswordLoginDisabledWhenOIDCEnforced(t *testing.T) {
	t.Setenv("OIDC_ISSUER", "https://sso.example.com/realms/main")
	t.Setenv("OIDC_CLIENT_ID", "nodeplane")
	t.Setenv("OIDC_ALLOW_PASSWORD_LOGIN", "false")

	_, err := Login(context.Background(), &LoginParams{
		Username: "admin",
		Password: "secret",
	})
	if err == nil || !strings.Contains(err.Error(), "SSO") {
		t.Fatalf("expected SSO enforcement error, got %v", err)
	}
}

func TestIsAdminAuthorizedFailClosed(t *testing.T) {
	cfg := oidcSettings{
		ClientID:    "nodeplane",
		AdminRole:   "admin",
		AdminGroup:  "network-admins",
		AdminEmails: []string{"ops@rhdata.cn"},
		AdminSubs:   []string{"sub-owner"},
	}

	// Unverified email + no admin role/group/sub -> denied.
	if isAdminAuthorized(cfg, &oidcClaims{
		Sub:           "sub-random",
		Email:         "ops@rhdata.cn",
		EmailVerified: false,
	}, nil) {
		t.Fatal("expected unverified email to be rejected")
	}

	// Verified email match -> allowed.
	if !isAdminAuthorized(cfg, &oidcClaims{
		Sub:           "sub-random",
		Email:         "OPS@RHDATA.CN",
		EmailVerified: true,
	}, nil) {
		t.Fatal("expected verified admin email to be allowed")
	}

	// Role in access token resource_access.<client_id>.roles -> allowed.
	accessClaims := &oidcClaims{Sub: "sub-role"}
	accessClaims.ResourceAccess = map[string]struct {
		Roles []string `json:"roles"`
	}{
		"nodeplane": {Roles: []string{"admin"}},
	}
	if !isAdminAuthorized(cfg, &oidcClaims{Sub: "sub-role"}, accessClaims) {
		t.Fatal("expected client role in access token to be allowed")
	}

	// Global realm role alone (not scoped to this client_id) -> denied.
	realmOnlyClaims := &oidcClaims{Sub: "sub-realm-only"}
	realmOnlyClaims.RealmAccess.Roles = []string{"admin"}
	if isAdminAuthorized(cfg, realmOnlyClaims, realmOnlyClaims) {
		t.Fatal("expected global realm role alone to be rejected")
	}

	// Group with leading slash -> allowed.
	if !isAdminAuthorized(cfg, &oidcClaims{Sub: "sub-grp", Groups: []string{"/network-admins"}}, nil) {
		t.Fatal("expected admin group to be allowed")
	}

	// Sub allowlist -> allowed.
	if !isAdminAuthorized(cfg, &oidcClaims{Sub: "sub-owner"}, nil) {
		t.Fatal("expected admin sub to be allowed")
	}
}

func TestOIDCEndToEndMockFlow(t *testing.T) {
	privKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate rsa key: %v", err)
	}

	var issuerURL string
	var nextClaims func(nonce string) (idTok, accessTok string)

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

	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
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
	mux.HandleFunc("/certs", func(w http.ResponseWriter, r *http.Request) {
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
		if err := r.ParseForm(); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		verifier := r.FormValue("code_verifier")
		sum := sha256.Sum256([]byte(verifier))
		if base64.RawURLEncoding.EncodeToString(sum[:]) != lastCodeChallenge {
			http.Error(w, "pkce mismatch", http.StatusBadRequest)
			return
		}
		idTok, accessTok := nextClaims(lastNonce)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token": accessTok,
			"id_token":     idTok,
			"token_type":   "Bearer",
			"expires_in":   300,
		})
	})

	t.Setenv("OIDC_ISSUER", issuerURL)
	t.Setenv("OIDC_CLIENT_ID", "nodeplane-test")
	t.Setenv("OIDC_CLIENT_SECRET", "secret-123")
	t.Setenv("OIDC_ALLOWED_ORIGINS", "https://np.rhdata.cn,https://np.rhzy.ai")
	t.Setenv("OIDC_ADMIN_ROLE", "admin")
	t.Setenv("OIDC_ADMIN_EMAILS", "admin@rhdata.cn")

	// 1. Authorized admin login via access token role on np.rhdata.cn
	nextClaims = func(nonce string) (string, string) {
		now := time.Now()
		idTok := signJWT(jwt.MapClaims{
			"iss":                issuerURL,
			"sub":                "kc-admin-1",
			"aud":                "nodeplane-test",
			"exp":                now.Add(5 * time.Minute).Unix(),
			"iat":                now.Unix(),
			"nonce":              nonce,
			"email":              "other@rhdata.cn",
			"email_verified":     true,
			"preferred_username": "ashark",
			"name":               "Ashark Admin",
		})
		accessTok := signJWT(jwt.MapClaims{
			"iss": issuerURL,
			"sub": "kc-admin-1",
			"azp": "nodeplane-test",
			"exp": now.Add(5 * time.Minute).Unix(),
			"iat": now.Unix(),
			"resource_access": map[string]any{
				"nodeplane-test": map[string]any{"roles": []string{"admin"}},
			},
		})
		return idTok, accessTok
	}

	startReq := httptest.NewRequest(http.MethodGet, "http://internal/auth/oidc/start", nil)
	startReq.Header.Set("X-Forwarded-Proto", "https")
	startReq.Header.Set("X-Forwarded-Host", "np.rhdata.cn")
	startRec := httptest.NewRecorder()
	handleOIDCStart(startRec, startReq)
	if startRec.Code != http.StatusFound {
		t.Fatalf("expected 302 from OIDCStart, got %d: %s", startRec.Code, startRec.Body.String())
	}
	loc, err := url.Parse(startRec.Header().Get("Location"))
	if err != nil {
		t.Fatalf("parse redirect: %v", err)
	}
	state := loc.Query().Get("state")
	lastNonce = loc.Query().Get("nonce")
	lastCodeChallenge = loc.Query().Get("code_challenge")
	if state == "" || lastNonce == "" || lastCodeChallenge == "" {
		t.Fatalf("missing OIDC start params: %s", loc.String())
	}

	cbReq := httptest.NewRequest(http.MethodGet, "http://internal/auth/oidc/callback?state="+url.QueryEscape(state)+"&code=auth-code-1", nil)
	cbRec := httptest.NewRecorder()
	handleOIDCCallback(cbRec, cbReq)
	if cbRec.Code != http.StatusFound {
		t.Fatalf("expected 302 from OIDCCallback, got %d", cbRec.Code)
	}
	cbLoc, _ := url.Parse(cbRec.Header().Get("Location"))
	ticket := cbLoc.Query().Get("oidc_ticket")
	if ticket == "" {
		t.Fatalf("expected oidc_ticket, got %s", cbLoc.String())
	}

	// Exchange ticket once -> succeeds; second replay -> fails.
	exResp, err := ExchangeOIDC(context.Background(), &ExchangeOIDCParams{Ticket: ticket, Remember: true})
	if err != nil || exResp.Token == "" || exResp.UserID == "" {
		t.Fatalf("expected valid exchange response, got resp=%+v err=%v", exResp, err)
	}
	if _, err := ExchangeOIDC(context.Background(), &ExchangeOIDCParams{Ticket: ticket}); err == nil {
		t.Fatal("expected ticket replay to fail")
	}

	// 2. Non-admin user -> rejected and redirected with oidc_error=forbidden
	nextClaims = func(nonce string) (string, string) {
		now := time.Now()
		idTok := signJWT(jwt.MapClaims{
			"iss":            issuerURL,
			"sub":            "kc-normal-user",
			"aud":            "nodeplane-test",
			"exp":            now.Add(5 * time.Minute).Unix(),
			"iat":            now.Unix(),
			"nonce":          nonce,
			"email":          "guest@rhdata.cn",
			"email_verified": true,
		})
		accessTok := signJWT(jwt.MapClaims{
			"iss": issuerURL,
			"sub": "kc-normal-user",
			"azp": "nodeplane-test",
			"exp": now.Add(5 * time.Minute).Unix(),
			"iat": now.Unix(),
		})
		return idTok, accessTok
	}

	startReq2 := httptest.NewRequest(http.MethodGet, "http://internal/auth/oidc/start", nil)
	startReq2.Header.Set("X-Forwarded-Proto", "https")
	startReq2.Header.Set("X-Forwarded-Host", "np.rhzy.ai")
	startRec2 := httptest.NewRecorder()
	handleOIDCStart(startRec2, startReq2)
	loc2, _ := url.Parse(startRec2.Header().Get("Location"))
	state2 := loc2.Query().Get("state")
	lastNonce = loc2.Query().Get("nonce")
	lastCodeChallenge = loc2.Query().Get("code_challenge")

	cbReq2 := httptest.NewRequest(http.MethodGet, "http://internal/auth/oidc/callback?state="+url.QueryEscape(state2)+"&code=auth-code-2", nil)
	cbRec2 := httptest.NewRecorder()
	handleOIDCCallback(cbRec2, cbReq2)
	cbLoc2, _ := url.Parse(cbRec2.Header().Get("Location"))
	if cbLoc2.Query().Get("oidc_error") != "forbidden" {
		t.Fatalf("expected oidc_error=forbidden, got %s", cbLoc2.String())
	}

	// 3. Employee portal enabled -> same non-admin user is created with role='user'
	t.Setenv("OIDC_ALLOW_EMPLOYEE_PORTAL", "true")
	startReq3 := httptest.NewRequest(http.MethodGet, "http://internal/auth/oidc/start", nil)
	startReq3.Header.Set("X-Forwarded-Proto", "https")
	startReq3.Header.Set("X-Forwarded-Host", "np.rhzy.ai")
	startRec3 := httptest.NewRecorder()
	handleOIDCStart(startRec3, startReq3)
	loc3, _ := url.Parse(startRec3.Header().Get("Location"))
	state3 := loc3.Query().Get("state")
	lastNonce = loc3.Query().Get("nonce")
	lastCodeChallenge = loc3.Query().Get("code_challenge")

	cbReq3 := httptest.NewRequest(http.MethodGet, "http://internal/auth/oidc/callback?state="+url.QueryEscape(state3)+"&code=auth-code-3", nil)
	cbRec3 := httptest.NewRecorder()
	handleOIDCCallback(cbRec3, cbReq3)
	cbLoc3, _ := url.Parse(cbRec3.Header().Get("Location"))
	empTicket := cbLoc3.Query().Get("oidc_ticket")
	if empTicket == "" {
		t.Fatalf("expected employee oidc_ticket, got %s", cbLoc3.String())
	}
	empEx, err := ExchangeOIDC(context.Background(), &ExchangeOIDCParams{Ticket: empTicket, Remember: false})
	if err != nil {
		t.Fatalf("employee ExchangeOIDC failed: %v", err)
	}
	if empEx.Token == "" || empEx.Role != "user" {
		t.Fatalf("expected non-empty token and role='user', got %+v", empEx)
	}
}

func TestEmployeeRBACPolicy(t *testing.T) {
	allowed := [][2]string{
		{"auth", "Me"},
		{"auth", "GetLogoutURL"},
		{"auth", "ExchangeOIDC"},
		{"auth", "Login"},
		{"auth", "Register"},
		{"auth", "AuthConfig"},
		{"gateway", "GetPortalMe"},
		{"gateway", "ApplyOverseasAccess"},
		{"gateway", "ToggleOverseasAccess"},
		{"gateway", "CancelOverseasRequest"},
	}
	for _, tc := range allowed {
		if !isEmployeeAllowedEndpoint(tc[0], tc[1]) {
			t.Errorf("expected %s.%s to be allowed for employee", tc[0], tc[1])
		}
	}

	denied := [][2]string{
		{"auth", "AdminListUsers"},
		{"auth", "AdminUpdateUserRole"},
		{"gateway", "GetConfig"},
		{"gateway", "ListTrafficActors"},
		{"gateway", "AdminReviewOverseasRequest"},
		{"gateway", "AdminListOverseasOverview"},
		{"checker", "ListRules"},
		{"subscription", "List"},
		{"settings", "GetAPIKey"},
	}
	for _, tc := range denied {
		if isEmployeeAllowedEndpoint(tc[0], tc[1]) {
			t.Errorf("expected %s.%s to be denied for employee", tc[0], tc[1])
		}
	}
}

func TestDowngradedAdminCannotReuseAdminRowAsEmployee(t *testing.T) {
	ctx := context.Background()
	issuer := "https://sso.example.com/realms/downgrade-test"
	sub := "sub-downgraded-user"
	adminID := "admin-downgrade-test-" + time.Now().Format("150405.000000")

	_, err := db.Exec(ctx, `
		INSERT INTO users (id, username, password_hash, email, display_name, role, oidc_issuer, oidc_sub, created_at)
		VALUES ($1, $2, 'hash', 'old@rhdata.cn', 'Admin', 'admin', $3, $4, NOW())
	`, adminID, adminID, issuer, sub)
	if err != nil {
		t.Fatalf("insert admin seed row: %v", err)
	}
	t.Cleanup(func() {
		_, _ = db.Exec(ctx, `DELETE FROM users WHERE id = $1 OR (oidc_issuer = $2 AND oidc_sub = $3)`, adminID, issuer, sub)
	})

	claims := &oidcClaims{
		Sub:               sub,
		Email:             "downgraded@rhdata.cn",
		EmailVerified:     true,
		Name:              "Downgraded User",
		PreferredUsername: "downgraded@rhdata.cn",
	}
	userID, err := resolveOrCreateEmployeeUser(ctx, issuer, claims)
	if err != nil {
		t.Fatalf("resolveOrCreateEmployeeUser failed: %v", err)
	}
	if userID == adminID {
		t.Fatalf("expected employee resolution to avoid reusing admin row %s", adminID)
	}

	var gotRole string
	if err := db.QueryRow(ctx, `SELECT role FROM users WHERE id = $1`, userID).Scan(&gotRole); err != nil {
		t.Fatalf("query resolved user role: %v", err)
	}
	if gotRole != "user" {
		t.Fatalf("expected resolved role='user', got %q", gotRole)
	}

	var clearedSub *string
	if err := db.QueryRow(ctx, `SELECT oidc_sub FROM users WHERE id = $1`, adminID).Scan(&clearedSub); err != nil {
		t.Fatalf("query admin oidc_sub: %v", err)
	}
	if clearedSub != nil {
		t.Fatalf("expected admin row oidc_sub to be detached (NULL), got %q", *clearedSub)
	}
}
