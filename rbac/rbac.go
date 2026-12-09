package rbac

import (
	"encore.dev/middleware"
	authsvc "subs-check-re/services/auth"
)

//encore:middleware global target=all
func EnforceGlobalRBAC(req middleware.Request, next middleware.Next) middleware.Response {
	return authsvc.EnforceRBAC(req, next)
}
