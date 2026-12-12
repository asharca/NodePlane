// services/auth/users.go
package auth

import (
	"context"
	"strings"
	"time"

	encauth "encore.dev/beta/auth"
	"encore.dev/beta/errs"
)

func requireAdminClaims() (*UserClaims, error) {
	claims, ok := encauth.Data().(*UserClaims)
	if !ok || claims == nil {
		return nil, errs.B().Code(errs.Unauthenticated).Msg("missing auth data").Err()
	}
	if claims.Role != "admin" {
		return nil, errs.B().Code(errs.PermissionDenied).Msg("需要管理员权限").Err()
	}
	return claims, nil
}

type AdminUserItem struct {
	ID           string `json:"id"`
	Username     string `json:"username"`
	Email        string `json:"email"`
	DisplayName  string `json:"display_name"`
	Role         string `json:"role"`
	RoleSource   string `json:"role_source"`
	AuthProvider string `json:"auth_provider"`
	IsEnvAdmin   bool   `json:"is_env_admin"`
	CreatedAt    string `json:"created_at"`
}

type AdminUsersResponse struct {
	Users      []AdminUserItem `json:"users"`
	Total      int             `json:"total"`
	AdminCount int             `json:"admin_count"`
}

type AdminUpdateUserRoleParams struct {
	Role string `json:"role"`
}

//encore:api auth method=GET path=/auth/admin/users
func AdminListUsers(ctx context.Context) (*AdminUsersResponse, error) {
	if _, err := requireAdminClaims(); err != nil {
		return nil, err
	}

	cfg := loadOIDCSettings()
	rows, err := db.Query(ctx, `
		SELECT id,
		       username,
		       COALESCE(email, ''),
		       COALESCE(display_name, ''),
		       COALESCE(NULLIF(role, ''), 'user'),
		       COALESCE(NULLIF(role_source, ''), 'auto'),
		       COALESCE(oidc_sub, ''),
		       created_at
		FROM users
		ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, created_at ASC
	`)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("查询用户列表失败").Err()
	}
	defer rows.Close()

	resp := &AdminUsersResponse{
		Users: []AdminUserItem{},
	}
	for rows.Next() {
		var (
			item      AdminUserItem
			oidcSub   string
			createdAt time.Time
		)
		if err := rows.Scan(
			&item.ID,
			&item.Username,
			&item.Email,
			&item.DisplayName,
			&item.Role,
			&item.RoleSource,
			&oidcSub,
			&createdAt,
		); err != nil {
			continue
		}
		item.AuthProvider = "local"
		if oidcSub != "" {
			item.AuthProvider = "oidc"
		}
		item.IsEnvAdmin = isEnvLockedAdmin(cfg, item.ID, item.Email, oidcSub)
		item.CreatedAt = createdAt.UTC().Format(time.RFC3339)
		if item.Role == "admin" {
			resp.AdminCount++
		}
		resp.Users = append(resp.Users, item)
	}
	resp.Total = len(resp.Users)
	return resp, nil
}

//encore:api auth method=PATCH path=/auth/admin/users/:id/role
func AdminUpdateUserRole(ctx context.Context, id string, p *AdminUpdateUserRoleParams) (*AdminUserItem, error) {
	claims, err := requireAdminClaims()
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("request body required").Err()
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("缺少用户 ID").Err()
	}
	nextRole := strings.ToLower(strings.TrimSpace(p.Role))
	if nextRole != "admin" && nextRole != "user" {
		return nil, errs.B().Code(errs.InvalidArgument).Msg("role must be admin or user").Err()
	}

	var (
		username    string
		email       string
		displayName string
		curRole     string
		oidcSub     string
		createdAt   time.Time
	)
	err = db.QueryRow(ctx, `
		SELECT username,
		       COALESCE(email, ''),
		       COALESCE(display_name, ''),
		       COALESCE(NULLIF(role, ''), 'user'),
		       COALESCE(oidc_sub, ''),
		       created_at
		FROM users
		WHERE id = $1
	`, id).Scan(&username, &email, &displayName, &curRole, &oidcSub, &createdAt)
	if err != nil {
		return nil, errs.B().Code(errs.NotFound).Msg("用户不存在").Err()
	}

	cfg := loadOIDCSettings()
	envAdmin := isEnvLockedAdmin(cfg, id, email, oidcSub)

	if nextRole == "user" {
		if id == claims.UserID {
			return nil, errs.B().Code(errs.FailedPrecondition).Msg("不能取消自己的管理员权限").Err()
		}
		if envAdmin {
			return nil, errs.B().Code(errs.FailedPrecondition).Msg("该账号由环境配置锁定为超级管理员，无法在此取消").Err()
		}
		if curRole == "admin" {
			var adminCount int
			if err := db.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE role = 'admin'`).Scan(&adminCount); err != nil {
				return nil, errs.B().Code(errs.Internal).Msg("检查管理员数量失败").Err()
			}
			if adminCount <= 1 {
				return nil, errs.B().Code(errs.FailedPrecondition).Msg("系统至少需要保留一名管理员").Err()
			}
		}
	}

	_, err = db.Exec(ctx, `
		UPDATE users
		SET role = $2,
		    role_source = 'manual'
		WHERE id = $1
	`, id, nextRole)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("更新用户角色失败").Err()
	}

	provider := "local"
	if oidcSub != "" {
		provider = "oidc"
	}
	return &AdminUserItem{
		ID:           id,
		Username:     username,
		Email:        email,
		DisplayName:  displayName,
		Role:         nextRole,
		RoleSource:   "manual",
		AuthProvider: provider,
		IsEnvAdmin:   envAdmin,
		CreatedAt:    createdAt.UTC().Format(time.RFC3339),
	}, nil
}
