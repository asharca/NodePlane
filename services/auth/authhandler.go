// services/auth/authhandler.go
package auth

import (
	"context"

	encauth "encore.dev/beta/auth"
	"encore.dev/beta/errs"
)

// UserClaims holds per-request auth data, available in all authenticated endpoints
// via encauth.Data[*UserClaims]().
type UserClaims struct {
	UserID      string
	Username    string
	DisplayName string
	Email       string
	Role        string
}

//encore:authhandler
func AuthHandler(ctx context.Context, token string) (encauth.UID, *UserClaims, error) {
	claims, err := validateJWT(token)
	if err != nil {
		return "", nil, errs.B().Code(errs.Unauthenticated).Msg("invalid or expired token").Err()
	}
	var username, displayName, email, role string
	err = db.QueryRow(ctx, `
		SELECT username, COALESCE(display_name, ''), COALESCE(email, ''), COALESCE(NULLIF(role, ''), 'user')
		FROM users
		WHERE id = $1
	`, claims.UserID).Scan(&username, &displayName, &email, &role)
	if err != nil {
		return "", nil, errs.B().Code(errs.Unauthenticated).Msg("user not found").Err()
	}
	return encauth.UID(claims.UserID), &UserClaims{
		UserID:      claims.UserID,
		Username:    username,
		DisplayName: displayName,
		Email:       email,
		Role:        role,
	}, nil
}
