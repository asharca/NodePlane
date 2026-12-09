// services/auth/rbac_middleware.go
package auth

import (
	encauth "encore.dev/beta/auth"
	"encore.dev/beta/errs"
	"encore.dev/middleware"
)

func IsEmployeeAllowedEndpoint(service, endpoint string) bool {
	switch service {
	case "auth":
		return endpoint == "Me" ||
			endpoint == "GetLogoutURL" ||
			endpoint == "ExchangeOIDC" ||
			endpoint == "Login" ||
			endpoint == "Register" ||
			endpoint == "AuthConfig"
	case "gateway":
		return endpoint == "GetPortalMe" ||
			endpoint == "ApplyOverseasAccess" ||
			endpoint == "ToggleOverseasAccess" ||
			endpoint == "CancelOverseasRequest"
	default:
		return false
	}
}

func isEmployeeAllowedEndpoint(service, endpoint string) bool {
	return IsEmployeeAllowedEndpoint(service, endpoint)
}

func EnforceRBAC(req middleware.Request, next middleware.Next) middleware.Response {
	claims, ok := encauth.Data().(*UserClaims)
	if !ok || claims == nil {
		return next(req)
	}
	if claims.Role == "admin" {
		return next(req)
	}
	data := req.Data()
	if data != nil && IsEmployeeAllowedEndpoint(data.Service, data.Endpoint) {
		return next(req)
	}
	return middleware.Response{
		Err: errs.B().Code(errs.PermissionDenied).Msg("需要管理员权限").Err(),
	}
}
