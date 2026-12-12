package gateway

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"
)

type hysteria2AuthRequest struct {
	Addr string `json:"addr"`
	Auth string `json:"auth"`
	Tx   int64  `json:"tx"`
}

type hysteria2AuthResponse struct {
	OK bool   `json:"ok"`
	ID string `json:"id,omitempty"`
}

func writeHysteria2AuthJSON(w http.ResponseWriter, resp hysteria2AuthResponse) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(resp)
}

func verifyHysteria2Auth(ctx context.Context, authStr, relayID string) (bool, string) {
	authStr = strings.TrimSpace(authStr)
	if authStr == "" {
		return false, ""
	}
	userPart, _, _ := strings.Cut(authStr, ":")

	rows, err := db.Query(ctx, `
		SELECT user_id, name, enabled, expires_at, relay_mode, relay_entry_ids::text,
		       relay_auth_override, bound_proxy_account
		FROM gateway_user_shares
		WHERE relay_auth_override <> ''
		  AND (bound_proxy_account = $1 OR relay_auth_override = $2)
	`, userPart, authStr)
	if err != nil {
		return false, ""
	}
	defer rows.Close()

	type candidate struct {
		userID        string
		name          string
		enabled       bool
		expiresAt     *time.Time
		relayMode     string
		relayEntryIDs []string
		authOverride  string
		boundAccount  string
	}
	var matched *candidate
	for rows.Next() {
		var (
			c            candidate
			expNull      sql.NullTime
			relayIDsJSON string
		)
		if scanErr := rows.Scan(
			&c.userID, &c.name, &c.enabled, &expNull, &c.relayMode, &relayIDsJSON,
			&c.authOverride, &c.boundAccount,
		); scanErr != nil {
			continue
		}
		if subtle.ConstantTimeCompare([]byte(c.authOverride), []byte(authStr)) != 1 {
			continue
		}
		if expNull.Valid {
			t := expNull.Time.UTC()
			c.expiresAt = &t
		}
		c.relayEntryIDs = unmarshalStringSlice(relayIDsJSON)
		cCopy := c
		matched = &cCopy
		break
	}
	if err := rows.Err(); err != nil || matched == nil {
		return false, ""
	}

	now := time.Now().UTC()
	if !matched.enabled || matched.relayMode == "direct" {
		return false, ""
	}
	if matched.expiresAt != nil && !now.Before(*matched.expiresAt) {
		return false, ""
	}

	if relayIDs := parseCommaSeparatedIDs(relayID); len(relayIDs) > 0 {
		allowed := false
		for _, rid := range relayIDs {
			var relayEnabled bool
			if err := db.QueryRow(ctx, `
				SELECT enabled FROM gateway_relay_entries WHERE id = $1 AND user_id = $2
			`, rid, matched.userID).Scan(&relayEnabled); err != nil || !relayEnabled {
				continue
			}
			if len(matched.relayEntryIDs) == 0 || slices.Contains(matched.relayEntryIDs, rid) {
				allowed = true
				break
			}
		}
		if !allowed {
			return false, ""
		}
	}

	accountID := strings.TrimSpace(matched.boundAccount)
	if accountID == "" {
		accountID = strings.TrimSpace(userPart)
	}
	if accountID == "" {
		accountID = matched.name
	}
	return true, accountID
}

func parseCommaSeparatedIDs(raw string) []string {
	var out []string
	for _, part := range strings.Split(raw, ",") {
		if id := strings.TrimSpace(part); id != "" {
			out = append(out, id)
		}
	}
	return out
}

func handleHysteria2HTTPAuth(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		writeHysteria2AuthJSON(w, hysteria2AuthResponse{OK: false})
		return
	}
	defer func() { _ = req.Body.Close() }()

	body, err := io.ReadAll(io.LimitReader(req.Body, 4096))
	if err != nil {
		writeHysteria2AuthJSON(w, hysteria2AuthResponse{OK: false})
		return
	}
	var payload hysteria2AuthRequest
	if err := json.Unmarshal(body, &payload); err != nil {
		writeHysteria2AuthJSON(w, hysteria2AuthResponse{OK: false})
		return
	}

	relayID := req.URL.Query().Get("relay")
	ok, accountID := verifyHysteria2Auth(req.Context(), payload.Auth, relayID)
	if !ok {
		writeHysteria2AuthJSON(w, hysteria2AuthResponse{OK: false})
		return
	}
	writeHysteria2AuthJSON(w, hysteria2AuthResponse{OK: true, ID: accountID})
}

// Hysteria2HTTPAuth authenticates incoming Hysteria2 client connections directly against
// NodePlane's gateway_user_shares (and optionally enforces per-relay assignment via ?relay=<id>).
//
//encore:api public raw method=POST path=/gateway/hy2/auth
func Hysteria2HTTPAuth(w http.ResponseWriter, req *http.Request) {
	handleHysteria2HTTPAuth(w, req)
}
