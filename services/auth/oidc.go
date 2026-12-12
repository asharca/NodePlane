// services/auth/oidc.go
package auth

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	encauth "encore.dev/beta/auth"
	"encore.dev/beta/errs"
	"encore.dev/rlog"
	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"golang.org/x/oauth2"
)

type oidcSettings struct {
	Issuer             string
	ClientID           string
	ClientSecret       string
	ProviderName       string
	Scopes             []string
	AllowedOrigins     []string
	AdminRole          string
	AdminGroup         string
	AdminEmails        []string
	AdminSubs          []string
	WorkspaceUserID     string
	AllowPasswordLogin  bool
	AllowRegistration   bool
	AllowEmployeePortal bool
}

func loadOIDCSettings() oidcSettings {
	issuer := strings.TrimRight(strings.TrimSpace(os.Getenv("OIDC_ISSUER")), "/")
	clientID := strings.TrimSpace(os.Getenv("OIDC_CLIENT_ID"))
	clientSecret := strings.TrimSpace(os.Getenv("OIDC_CLIENT_SECRET"))

	providerName := strings.TrimSpace(os.Getenv("OIDC_PROVIDER_NAME"))
	if providerName == "" {
		providerName = "人和 SSO"
	}

	scopes := splitList(os.Getenv("OIDC_SCOPES"), " ")
	if len(scopes) == 0 {
		scopes = []string{oidc.ScopeOpenID, "profile", "email"}
	} else if !slices.Contains(scopes, oidc.ScopeOpenID) {
		scopes = append([]string{oidc.ScopeOpenID}, scopes...)
	}

	allowedOrigins := normalizeOriginList(splitList(os.Getenv("OIDC_ALLOWED_ORIGINS"), ","))
	if len(allowedOrigins) == 0 {
		if base := normalizeOrigin(os.Getenv("BASE_URL")); base != "" {
			allowedOrigins = []string{base}
		}
	}

	adminRole := strings.TrimSpace(os.Getenv("OIDC_ADMIN_ROLE"))
	if _, ok := os.LookupEnv("OIDC_ADMIN_ROLE"); !ok {
		adminRole = "admin"
	}

	allowReg := parseBoolEnv("ALLOW_REGISTRATION", false)
	oidcEnabled := issuer != "" && clientID != ""
	allowPassword := parseBoolEnv("OIDC_ALLOW_PASSWORD_LOGIN", true)
	if oidcEnabled {
		allowPassword = parseBoolEnv("OIDC_ALLOW_PASSWORD_LOGIN", true)
	}

	return oidcSettings{
		Issuer:             issuer,
		ClientID:           clientID,
		ClientSecret:       clientSecret,
		ProviderName:       providerName,
		Scopes:             scopes,
		AllowedOrigins:     allowedOrigins,
		AdminRole:          adminRole,
		AdminGroup:         strings.TrimSpace(os.Getenv("OIDC_ADMIN_GROUP")),
		AdminEmails:        lowercaseList(splitList(os.Getenv("OIDC_ADMIN_EMAILS"), ",")),
		AdminSubs:           splitList(os.Getenv("OIDC_ADMIN_SUBS"), ","),
		WorkspaceUserID:     strings.TrimSpace(os.Getenv("OIDC_WORKSPACE_USER_ID")),
		AllowPasswordLogin:  allowPassword,
		AllowRegistration:   allowReg,
		AllowEmployeePortal: parseBoolEnv("OIDC_ALLOW_EMPLOYEE_PORTAL", false),
	}
}

func (s oidcSettings) enabled() bool {
	return s.Issuer != "" && s.ClientID != ""
}

func parseBoolEnv(key string, fallback bool) bool {
	v, ok := os.LookupEnv(key)
	if !ok {
		return fallback
	}
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return fallback
	}
}

func splitList(raw, sep string) []string {
	var out []string
	for _, part := range strings.Split(raw, sep) {
		part = strings.TrimSpace(part)
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}

func lowercaseList(items []string) []string {
	out := make([]string, 0, len(items))
	for _, item := range items {
		out = append(out, strings.ToLower(item))
	}
	return out
}

func normalizeOrigin(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return ""
	}
	return strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host)
}

func normalizeOriginList(items []string) []string {
	out := make([]string, 0, len(items))
	for _, item := range items {
		if norm := normalizeOrigin(item); norm != "" && !slices.Contains(out, norm) {
			out = append(out, norm)
		}
	}
	return out
}

func requestOrigin(req *http.Request) string {
	proto := strings.TrimSpace(strings.Split(req.Header.Get("X-Forwarded-Proto"), ",")[0])
	host := strings.TrimSpace(strings.Split(req.Header.Get("X-Forwarded-Host"), ",")[0])
	if host == "" {
		host = strings.TrimSpace(req.Host)
	}
	if proto == "" {
		if req.TLS != nil {
			proto = "https"
		} else {
			proto = "http"
		}
	}
	return normalizeOrigin(proto + "://" + host)
}

func isAllowedOrigin(origin string, cfg oidcSettings) bool {
	norm := normalizeOrigin(origin)
	if norm == "" {
		return false
	}
	if len(cfg.AllowedOrigins) > 0 {
		return slices.Contains(cfg.AllowedOrigins, norm)
	}
	u, err := url.Parse(norm)
	if err != nil {
		return false
	}
	hostname := u.Hostname()
	return hostname == "localhost" || hostname == "127.0.0.1"
}

// providerCache caches OIDC discovery documents per issuer URL.
type providerCache struct {
	mu        sync.Mutex
	providers map[string]*oidc.Provider
}

var (
	oidcProviders  = &providerCache{providers: make(map[string]*oidc.Provider)}
	oidcHTTPClient = &http.Client{Timeout: 15 * time.Second}
)

func getOIDCProvider(ctx context.Context, issuer string) (*oidc.Provider, error) {
	oidcProviders.mu.Lock()
	if p, ok := oidcProviders.providers[issuer]; ok {
		oidcProviders.mu.Unlock()
		return p, nil
	}
	oidcProviders.mu.Unlock()

	p, err := oidc.NewProvider(oidc.ClientContext(ctx, oidcHTTPClient), issuer)
	if err != nil {
		return nil, err
	}

	oidcProviders.mu.Lock()
	oidcProviders.providers[issuer] = p
	oidcProviders.mu.Unlock()
	return p, nil
}

func randomToken(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// --- Public Auth Config ---

type AuthConfigResponse struct {
	OIDCEnabled         bool   `json:"oidc_enabled"`
	ProviderName        string `json:"provider_name"`
	AllowPasswordLogin  bool   `json:"allow_password_login"`
	AllowRegistration   bool   `json:"allow_registration"`
	AllowEmployeePortal bool   `json:"allow_employee_portal"`
}

//encore:api public method=GET path=/auth/config
func AuthConfig(ctx context.Context) (*AuthConfigResponse, error) {
	cfg := loadOIDCSettings()
	return &AuthConfigResponse{
		OIDCEnabled:         cfg.enabled(),
		ProviderName:        cfg.ProviderName,
		AllowPasswordLogin:  !cfg.enabled() || cfg.AllowPasswordLogin,
		AllowRegistration:   cfg.AllowRegistration,
		AllowEmployeePortal: cfg.AllowEmployeePortal,
	}, nil
}

// --- OIDC Login Start & Callback ---

//encore:api public raw method=GET path=/auth/oidc/start
func OIDCStart(w http.ResponseWriter, req *http.Request) {
	handleOIDCStart(w, req)
}

func handleOIDCStart(w http.ResponseWriter, req *http.Request) {
	cfg := loadOIDCSettings()
	if !cfg.enabled() {
		http.Error(w, "OIDC is not configured", http.StatusNotFound)
		return
	}
	origin := requestOrigin(req)
	if !isAllowedOrigin(origin, cfg) {
		http.Error(w, "origin not allowed", http.StatusForbidden)
		return
	}

	ctx := oidc.ClientContext(req.Context(), oidcHTTPClient)
	provider, err := getOIDCProvider(ctx, cfg.Issuer)
	if err != nil {
		rlog.Error("oidc discovery failed", "issuer", cfg.Issuer, "err", err)
		redirectLoginError(w, req, origin, "provider_unavailable")
		return
	}

	state, err := randomToken(32)
	if err != nil {
		redirectLoginError(w, req, origin, "server_error")
		return
	}
	nonce, err := randomToken(32)
	if err != nil {
		redirectLoginError(w, req, origin, "server_error")
		return
	}
	codeVerifier := oauth2.GenerateVerifier()
	redirectURI := origin + "/api/auth/oidc/callback"

	_, _ = db.Exec(req.Context(), `DELETE FROM oidc_states WHERE expires_at < NOW()`)
	if _, err := db.Exec(req.Context(), `
		INSERT INTO oidc_states (state, nonce, code_verifier, redirect_uri, origin, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6)
	`, state, nonce, codeVerifier, redirectURI, origin, time.Now().Add(5*time.Minute)); err != nil {
		rlog.Error("failed to store oidc state", "err", err)
		redirectLoginError(w, req, origin, "server_error")
		return
	}

	oauthCfg := oauth2.Config{
		ClientID:     cfg.ClientID,
		ClientSecret: cfg.ClientSecret,
		Endpoint:     provider.Endpoint(),
		RedirectURL:  redirectURI,
		Scopes:       cfg.Scopes,
	}
	authURL := oauthCfg.AuthCodeURL(
		state,
		oidc.Nonce(nonce),
		oauth2.S256ChallengeOption(codeVerifier),
	)
	http.Redirect(w, req, authURL, http.StatusFound)
}

//encore:api public raw method=GET path=/auth/oidc/callback
func OIDCCallback(w http.ResponseWriter, req *http.Request) {
	handleOIDCCallback(w, req)
}

func handleOIDCCallback(w http.ResponseWriter, req *http.Request) {
	cfg := loadOIDCSettings()
	fallbackOrigin := requestOrigin(req)
	if !isAllowedOrigin(fallbackOrigin, cfg) && len(cfg.AllowedOrigins) > 0 {
		fallbackOrigin = cfg.AllowedOrigins[0]
	}

	if !cfg.enabled() {
		http.Error(w, "OIDC is not configured", http.StatusNotFound)
		return
	}

	q := req.URL.Query()
	if errParam := q.Get("error"); errParam != "" {
		rlog.Warn("oidc callback provider error", "error", errParam, "desc", q.Get("error_description"))
		redirectLoginError(w, req, fallbackOrigin, "sso_denied")
		return
	}

	state := q.Get("state")
	code := q.Get("code")
	if state == "" || code == "" {
		redirectLoginError(w, req, fallbackOrigin, "invalid_callback")
		return
	}

	var nonce, codeVerifier, redirectURI, origin string
	err := db.QueryRow(req.Context(), `
		DELETE FROM oidc_states
		WHERE state = $1 AND expires_at > NOW()
		RETURNING nonce, code_verifier, redirect_uri, origin
	`, state).Scan(&nonce, &codeVerifier, &redirectURI, &origin)
	if err != nil {
		redirectLoginError(w, req, fallbackOrigin, "state_expired")
		return
	}

	ctx := oidc.ClientContext(req.Context(), oidcHTTPClient)
	provider, err := getOIDCProvider(ctx, cfg.Issuer)
	if err != nil {
		rlog.Error("oidc callback discovery failed", "err", err)
		redirectLoginError(w, req, origin, "provider_unavailable")
		return
	}

	oauthCfg := oauth2.Config{
		ClientID:     cfg.ClientID,
		ClientSecret: cfg.ClientSecret,
		Endpoint:     provider.Endpoint(),
		RedirectURL:  redirectURI,
		Scopes:       cfg.Scopes,
	}
	tok, err := oauthCfg.Exchange(ctx, code, oauth2.VerifierOption(codeVerifier))
	if err != nil {
		rlog.Warn("oidc code exchange failed", "err", err)
		redirectLoginError(w, req, origin, "exchange_failed")
		return
	}

	rawIDToken, ok := tok.Extra("id_token").(string)
	if !ok || rawIDToken == "" {
		redirectLoginError(w, req, origin, "missing_id_token")
		return
	}

	idVerifier := provider.Verifier(&oidc.Config{ClientID: cfg.ClientID})
	idToken, err := idVerifier.Verify(ctx, rawIDToken)
	if err != nil {
		rlog.Warn("oidc id_token verify failed", "err", err)
		redirectLoginError(w, req, origin, "invalid_id_token")
		return
	}
	if idToken.Nonce != nonce {
		rlog.Warn("oidc nonce mismatch")
		redirectLoginError(w, req, origin, "invalid_nonce")
		return
	}

	var idClaims oidcClaims
	if err := idToken.Claims(&idClaims); err != nil {
		redirectLoginError(w, req, origin, "invalid_claims")
		return
	}

	var accessClaims *oidcClaims
	if tok.AccessToken != "" {
		accessVerifier := provider.Verifier(&oidc.Config{
			ClientID:          cfg.ClientID,
			SkipClientIDCheck: true,
		})
		if verifiedAT, err := accessVerifier.Verify(ctx, tok.AccessToken); err == nil {
			var ac oidcClaims
			if err := verifiedAT.Claims(&ac); err == nil {
				if ac.Azp == "" || ac.Azp == cfg.ClientID || slices.Contains(verifiedAT.Audience, cfg.ClientID) {
					accessClaims = &ac
				}
			}
		}
	}

	var userID string
	if isAdminAuthorized(cfg, &idClaims, accessClaims) {
		userID, err = resolveOrBindAdminUser(req.Context(), cfg, idToken.Issuer, &idClaims)
		if err != nil {
			rlog.Error("failed to bind admin user", "err", err)
			redirectLoginError(w, req, origin, "bind_failed")
			return
		}
		rlog.Info("oidc login granted", "role", "admin", "user_id", userID, "sub", idClaims.Sub, "email", idClaims.Email)
	} else if manualID, ok, err := resolveManualAdminUser(req.Context(), idToken.Issuer, &idClaims); err != nil {
		rlog.Error("failed to resolve manual admin user", "err", err)
		redirectLoginError(w, req, origin, "bind_failed")
		return
	} else if ok {
		userID = manualID
		rlog.Info("oidc login granted", "role", "admin", "source", "manual", "user_id", userID, "sub", idClaims.Sub, "email", idClaims.Email)
	} else if cfg.AllowEmployeePortal {
		userID, err = resolveOrCreateEmployeeUser(req.Context(), idToken.Issuer, &idClaims)
		if err != nil {
			rlog.Error("failed to resolve employee user", "err", err)
			redirectLoginError(w, req, origin, "bind_failed")
			return
		}
		rlog.Info("oidc login granted", "role", "user", "user_id", userID, "sub", idClaims.Sub, "email", idClaims.Email)
	} else {
		rlog.Warn("oidc user rejected by admin policy", "sub", idClaims.Sub, "email", idClaims.Email)
		redirectLoginError(w, req, origin, "forbidden")
		return
	}

	ticket, err := randomToken(32)
	if err != nil {
		redirectLoginError(w, req, origin, "server_error")
		return
	}
	_, _ = db.Exec(req.Context(), `DELETE FROM oidc_tickets WHERE expires_at < NOW()`)
	if _, err := db.Exec(req.Context(), `
		INSERT INTO oidc_tickets (ticket, user_id, id_token, origin, expires_at)
		VALUES ($1, $2, $3, $4, $5)
	`, ticket, userID, rawIDToken, origin, time.Now().Add(60*time.Second)); err != nil {
		rlog.Error("failed to store oidc ticket", "err", err)
		redirectLoginError(w, req, origin, "server_error")
		return
	}

	http.Redirect(w, req, origin+"/login?oidc_ticket="+url.QueryEscape(ticket), http.StatusFound)
}

func redirectLoginError(w http.ResponseWriter, req *http.Request, origin, code string) {
	if origin == "" {
		http.Error(w, "SSO login failed: "+code, http.StatusForbidden)
		return
	}
	http.Redirect(w, req, origin+"/login?oidc_error="+url.QueryEscape(code), http.StatusFound)
}

type oidcClaims struct {
	Sub               string   `json:"sub"`
	Email             string   `json:"email"`
	EmailVerified     bool     `json:"email_verified"`
	Name              string   `json:"name"`
	PreferredUsername string   `json:"preferred_username"`
	Azp               string   `json:"azp"`
	Groups            []string `json:"groups"`
	RealmAccess       struct {
		Roles []string `json:"roles"`
	} `json:"realm_access"`
	ResourceAccess map[string]struct {
		Roles []string `json:"roles"`
	} `json:"resource_access"`
}

func isAdminAuthorized(cfg oidcSettings, idClaims, accessClaims *oidcClaims) bool {
	if idClaims == nil || idClaims.Sub == "" {
		return false
	}

	if cfg.AdminRole != "" {
		if hasRole(idClaims, cfg.ClientID, cfg.AdminRole) || hasRole(accessClaims, cfg.ClientID, cfg.AdminRole) {
			return true
		}
	}
	if cfg.AdminGroup != "" {
		if hasGroup(idClaims, cfg.AdminGroup) || hasGroup(accessClaims, cfg.AdminGroup) {
			return true
		}
	}
	if len(cfg.AdminEmails) > 0 && idClaims.EmailVerified && idClaims.Email != "" {
		if slices.Contains(cfg.AdminEmails, strings.ToLower(strings.TrimSpace(idClaims.Email))) {
			return true
		}
	}
	if len(cfg.AdminSubs) > 0 && slices.Contains(cfg.AdminSubs, idClaims.Sub) {
		return true
	}
	return false
}

func hasRole(claims *oidcClaims, clientID, targetRole string) bool {
	if claims == nil || targetRole == "" || clientID == "" {
		return false
	}
	if res, ok := claims.ResourceAccess[clientID]; ok && slices.Contains(res.Roles, targetRole) {
		return true
	}
	return false
}

func hasGroup(claims *oidcClaims, targetGroup string) bool {
	if claims == nil || targetGroup == "" {
		return false
	}
	want := strings.TrimPrefix(targetGroup, "/")
	for _, g := range claims.Groups {
		if g == targetGroup || strings.TrimPrefix(g, "/") == want {
			return true
		}
	}
	return false
}

func isEnvLockedAdmin(cfg oidcSettings, userID, email, oidcSub string) bool {
	if cfg.WorkspaceUserID != "" && userID == cfg.WorkspaceUserID {
		return true
	}
	if oidcSub != "" && slices.Contains(cfg.AdminSubs, oidcSub) {
		return true
	}
	if normEmail := strings.ToLower(strings.TrimSpace(email)); normEmail != "" && slices.Contains(cfg.AdminEmails, normEmail) {
		return true
	}
	return false
}

// resolveManualAdminUser honors admins promoted via User Management (role='admin' AND
// role_source='manual') across subsequent OIDC logins without touching OIDC_WORKSPACE_USER_ID.
func resolveManualAdminUser(ctx context.Context, issuer string, claims *oidcClaims) (string, bool, error) {
	if claims == nil || claims.Sub == "" {
		return "", false, nil
	}
	var existingID, existingRole, roleSource string
	err := db.QueryRow(ctx, `
		SELECT id, COALESCE(NULLIF(role, ''), 'user'), COALESCE(NULLIF(role_source, ''), 'auto')
		FROM users
		WHERE oidc_issuer = $1 AND oidc_sub = $2
		LIMIT 1
	`, issuer, claims.Sub).Scan(&existingID, &existingRole, &roleSource)
	if err != nil || existingID == "" {
		return "", false, nil
	}
	if existingRole != "admin" || roleSource != "manual" {
		return "", false, nil
	}
	email := strings.TrimSpace(claims.Email)
	displayName := strings.TrimSpace(claims.Name)
	if displayName == "" {
		displayName = strings.TrimSpace(claims.PreferredUsername)
	}
	if _, err := db.Exec(ctx, `
		UPDATE users
		SET email = COALESCE(NULLIF($2, ''), email),
		    display_name = COALESCE(NULLIF($3, ''), display_name)
		WHERE id = $1
	`, existingID, email, displayName); err != nil {
		return "", false, err
	}
	return existingID, true, nil
}

func resolveOrBindAdminUser(ctx context.Context, cfg oidcSettings, issuer string, claims *oidcClaims) (string, error) {
	email := strings.TrimSpace(claims.Email)
	displayName := strings.TrimSpace(claims.Name)
	if displayName == "" {
		displayName = strings.TrimSpace(claims.PreferredUsername)
	}

	// 1. Explicit workspace override binds OIDC identity to that workspace owner.
	if cfg.WorkspaceUserID != "" {
		res, err := db.Exec(ctx, `
			UPDATE users
			SET role = 'admin',
			    oidc_issuer = $2,
			    oidc_sub = $3,
			    email = COALESCE(NULLIF($4, ''), email),
			    display_name = COALESCE(NULLIF($5, ''), display_name)
			WHERE id = $1
		`, cfg.WorkspaceUserID, issuer, claims.Sub, email, displayName)
		if err != nil {
			return "", err
		}
		if res.RowsAffected() == 0 {
			return "", fmt.Errorf("configured OIDC_WORKSPACE_USER_ID %q not found", cfg.WorkspaceUserID)
		}
		return cfg.WorkspaceUserID, nil
	}

	// 2. Existing OIDC-linked user.
	var existingID string
	err := db.QueryRow(ctx, `
		SELECT id FROM users WHERE oidc_issuer = $1 AND oidc_sub = $2 LIMIT 1
	`, issuer, claims.Sub).Scan(&existingID)
	if err == nil && existingID != "" {
		_, _ = db.Exec(ctx, `
			UPDATE users
			SET role = 'admin',
			    email = COALESCE(NULLIF($2, ''), email),
			    display_name = COALESCE(NULLIF($3, ''), display_name)
			WHERE id = $1
		`, existingID, email, displayName)
		return existingID, nil
	}

	// 3. Bind to existing primary admin account to preserve existing workspace assets.
	var adminID string
	err = db.QueryRow(ctx, `
		SELECT id FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1
	`).Scan(&adminID)
	if err == nil && adminID != "" {
		_, err = db.Exec(ctx, `
			UPDATE users
			SET oidc_issuer = $2,
			    oidc_sub = $3,
			    email = COALESCE(NULLIF($4, ''), email),
			    display_name = COALESCE(NULLIF($5, ''), display_name)
			WHERE id = $1
		`, adminID, issuer, claims.Sub, email, displayName)
		if err != nil {
			return "", err
		}
		return adminID, nil
	}

	// 4. Fresh installation: create initial admin user.
	newID := uuid.New().String()
	username := strings.TrimSpace(claims.PreferredUsername)
	if username == "" {
		username = email
	}
	if username == "" {
		username = "admin-" + claims.Sub[:min(8, len(claims.Sub))]
	}
	randPass, _ := randomToken(24)
	hash, err := bcrypt.GenerateFromPassword([]byte(randPass), bcrypt.DefaultCost)
	if err != nil {
		return "", err
	}
	_, err = db.Exec(ctx, `
		INSERT INTO users (id, username, password_hash, email, display_name, role, oidc_issuer, oidc_sub, created_at)
		VALUES ($1, $2, $3, NULLIF($4, ''), NULLIF($5, ''), 'admin', $6, $7, NOW())
	`, newID, username, string(hash), email, displayName, issuer, claims.Sub)
	if err != nil && (strings.Contains(err.Error(), "unique") || strings.Contains(err.Error(), "duplicate")) {
		username = username + "-" + newID[:6]
		_, err = db.Exec(ctx, `
			INSERT INTO users (id, username, password_hash, email, display_name, role, oidc_issuer, oidc_sub, created_at)
			VALUES ($1, $2, $3, NULLIF($4, ''), NULLIF($5, ''), 'admin', $6, $7, NOW())
		`, newID, username, string(hash), email, displayName, issuer, claims.Sub)
	}
	if err != nil {
		return "", err
	}
	return newID, nil
}

func resolveOrCreateEmployeeUser(ctx context.Context, issuer string, claims *oidcClaims) (string, error) {
	email := strings.TrimSpace(claims.Email)
	displayName := strings.TrimSpace(claims.Name)
	if displayName == "" {
		displayName = strings.TrimSpace(claims.PreferredUsername)
	}

	var existingID, existingRole string
	err := db.QueryRow(ctx, `
		SELECT id, COALESCE(NULLIF(role, ''), 'user') FROM users WHERE oidc_issuer = $1 AND oidc_sub = $2 LIMIT 1
	`, issuer, claims.Sub).Scan(&existingID, &existingRole)
	if err == nil && existingID != "" {
		if existingRole == "admin" {
			// Former admin was downgraded: detach their OIDC identity from the admin row
			// so they fall through to a normal 'user' account instead of retaining admin access.
			_, _ = db.Exec(ctx, `
				UPDATE users
				SET oidc_issuer = NULL, oidc_sub = NULL
				WHERE id = $1 AND oidc_issuer = $2 AND oidc_sub = $3
			`, existingID, issuer, claims.Sub)
		} else {
			_, _ = db.Exec(ctx, `
				UPDATE users
				SET email = COALESCE(NULLIF($2, ''), email),
				    display_name = COALESCE(NULLIF($3, ''), display_name)
				WHERE id = $1
			`, existingID, email, displayName)
			return existingID, nil
		}
	}

	newID := uuid.New().String()
	username := strings.TrimSpace(claims.PreferredUsername)
	if username == "" {
		username = email
	}
	if username == "" {
		username = "user-" + claims.Sub[:min(8, len(claims.Sub))]
	}
	randPass, _ := randomToken(24)
	hash, err := bcrypt.GenerateFromPassword([]byte(randPass), bcrypt.DefaultCost)
	if err != nil {
		return "", err
	}
	_, err = db.Exec(ctx, `
		INSERT INTO users (id, username, password_hash, email, display_name, role, oidc_issuer, oidc_sub, created_at)
		VALUES ($1, $2, $3, NULLIF($4, ''), NULLIF($5, ''), 'user', $6, $7, NOW())
	`, newID, username, string(hash), email, displayName, issuer, claims.Sub)
	if err != nil && (strings.Contains(err.Error(), "unique") || strings.Contains(err.Error(), "duplicate")) {
		username = username + "-" + newID[:6]
		_, err = db.Exec(ctx, `
			INSERT INTO users (id, username, password_hash, email, display_name, role, oidc_issuer, oidc_sub, created_at)
			VALUES ($1, $2, $3, NULLIF($4, ''), NULLIF($5, ''), 'user', $6, $7, NOW())
		`, newID, username, string(hash), email, displayName, issuer, claims.Sub)
	}
	if err != nil {
		return "", err
	}
	return newID, nil
}

// --- Ticket Exchange & RP Logout ---

type ExchangeOIDCParams struct {
	Ticket   string `json:"ticket"`
	Remember bool   `json:"remember"`
}

type ExchangeOIDCResponse struct {
	Token     string `json:"token"`
	UserID    string `json:"user_id"`
	Role      string `json:"role"`
	LogoutURL string `json:"logout_url"`
}

//encore:api public method=POST path=/auth/oidc/exchange
func ExchangeOIDC(ctx context.Context, p *ExchangeOIDCParams) (*ExchangeOIDCResponse, error) {
	if strings.TrimSpace(p.Ticket) == "" {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("ticket is required").Err()
	}
	var userID, idToken, origin string
	err := db.QueryRow(ctx, `
		DELETE FROM oidc_tickets
		WHERE ticket = $1 AND expires_at > NOW()
		RETURNING user_id, id_token, origin
	`, p.Ticket).Scan(&userID, &idToken, &origin)
	if err != nil {
		return nil, errs.B().Code(errs.Unauthenticated).Msg("invalid or expired SSO ticket").Err()
	}

	var role string
	if err := db.QueryRow(ctx, `SELECT COALESCE(NULLIF(role, ''), 'user') FROM users WHERE id = $1`, userID).Scan(&role); err != nil {
		role = "user"
	}

	expiry := 24 * time.Hour
	if p.Remember {
		expiry = 30 * 24 * time.Hour
	}
	jwtToken, err := generateJWT(userID, expiry)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to generate token").Err()
	}

	cfg := loadOIDCSettings()
	logoutURL, _ := buildLogoutURL(ctx, cfg, origin, idToken)
	return &ExchangeOIDCResponse{
		Token:     jwtToken,
		UserID:    userID,
		Role:      role,
		LogoutURL: logoutURL,
	}, nil
}

type LogoutURLParams struct {
	Origin string `query:"origin"`
}

type LogoutURLResponse struct {
	LogoutURL string `json:"logout_url"`
}

//encore:api auth method=GET path=/auth/oidc/logout-url
func GetLogoutURL(ctx context.Context, p *LogoutURLParams) (*LogoutURLResponse, error) {
	if _, ok := encauth.Data().(*UserClaims); !ok {
		return nil, errs.B().Code(errs.Unauthenticated).Msg("missing auth data").Err()
	}
	cfg := loadOIDCSettings()
	if !cfg.enabled() {
		return &LogoutURLResponse{LogoutURL: ""}, nil
	}
	origin := normalizeOrigin(p.Origin)
	if !isAllowedOrigin(origin, cfg) {
		if len(cfg.AllowedOrigins) > 0 {
			origin = cfg.AllowedOrigins[0]
		} else {
			return &LogoutURLResponse{LogoutURL: ""}, nil
		}
	}
	logoutURL, err := buildLogoutURL(ctx, cfg, origin, "")
	if err != nil {
		return &LogoutURLResponse{LogoutURL: ""}, nil
	}
	return &LogoutURLResponse{LogoutURL: logoutURL}, nil
}

func buildLogoutURL(ctx context.Context, cfg oidcSettings, origin, idTokenHint string) (string, error) {
	if !cfg.enabled() || origin == "" {
		return "", errors.New("oidc disabled")
	}
	provider, err := getOIDCProvider(oidc.ClientContext(ctx, oidcHTTPClient), cfg.Issuer)
	if err != nil {
		return "", err
	}
	var discovery struct {
		EndSessionEndpoint string `json:"end_session_endpoint"`
	}
	if err := provider.Claims(&discovery); err != nil || discovery.EndSessionEndpoint == "" {
		return "", errors.New("missing end_session_endpoint")
	}
	u, err := url.Parse(discovery.EndSessionEndpoint)
	if err != nil {
		return "", err
	}
	q := u.Query()
	q.Set("post_logout_redirect_uri", origin+"/login")
	if idTokenHint != "" {
		q.Set("id_token_hint", idTokenHint)
	} else {
		q.Set("client_id", cfg.ClientID)
	}
	u.RawQuery = q.Encode()
	return u.String(), nil
}
