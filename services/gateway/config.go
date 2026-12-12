package gateway

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"strings"

	"encore.dev/storage/sqldb"
)

var db = sqldb.NewDatabase("gateway", sqldb.DatabaseConfig{
	Migrations: "./migrations",
})

func defaultGatewayConfig() (GatewayConfig, string) {
	apiURL := strings.TrimSpace(os.Getenv("MIHOMO_API_URL"))
	if apiURL == "" {
		apiURL = "http://host.docker.internal:9090"
	}
	secret := strings.TrimSpace(os.Getenv("MIHOMO_SECRET"))

	return GatewayConfig{
		MihomoAPIURL:          apiURL,
		HasSecret:             secret != "",
		AutoRefreshAfterCheck: true,
		AutoRefreshProviders:  []string{"Pool-Relay", "Pool-Google-AI-US", "Pool-Google-AI-Alt", "Pool-AI", "Pool-Fast", "Pool-General", "Rhzy"},
		ClaudeGuardEnabled:    true,
		ClaudeGroupName:       "Claude",
		ResidentialGroupName:  "住宅IP",
		ResidentialProxyNames: []string{"🏠静态住宅ip", "住宅IP"},
		CelerityPanelURL:      "",
		TrafficRetentionDays:  0, // 0 = unlimited retention (no automatic purge)
		ConfigEditable:        isConfigEditable(),
		ConfigPath:            mihomoConfigPath(),
	}, secret
}

func loadUserGatewayConfig(ctx context.Context, userID string) (GatewayConfig, string, error) {
	defCfg, defSecret := defaultGatewayConfig()
	if userID == "" {
		return defCfg, defSecret, nil
	}

	var (
		apiURL, secret, claudeGroup, resGroup, celerityURL string
		autoRefresh, claudeGuard                           bool
		providersJSON, resNamesJSON                        []byte
		retentionDays                                      int
	)
	err := db.QueryRow(ctx, `
		SELECT mihomo_api_url, mihomo_secret, auto_refresh_after_check,
		       auto_refresh_providers, claude_guard_enabled, claude_group_name,
		       residential_group_name, residential_proxy_names,
		       celerity_panel_url, traffic_retention_days
		FROM gateway_config
		WHERE user_id = $1
	`, userID).Scan(
		&apiURL, &secret, &autoRefresh,
		&providersJSON, &claudeGuard, &claudeGroup,
		&resGroup, &resNamesJSON,
		&celerityURL, &retentionDays,
	)
	if err == sql.ErrNoRows {
		return defCfg, defSecret, nil
	}
	if err != nil {
		return defCfg, defSecret, err
	}

	cfg := defCfg
	if strings.TrimSpace(apiURL) != "" {
		cfg.MihomoAPIURL = strings.TrimSpace(apiURL)
	}
	if strings.TrimSpace(secret) != "" {
		defSecret = strings.TrimSpace(secret)
	}
	cfg.HasSecret = defSecret != ""
	cfg.AutoRefreshAfterCheck = autoRefresh
	cfg.ClaudeGuardEnabled = claudeGuard
	if strings.TrimSpace(claudeGroup) != "" {
		cfg.ClaudeGroupName = strings.TrimSpace(claudeGroup)
	}
	if strings.TrimSpace(resGroup) != "" {
		cfg.ResidentialGroupName = strings.TrimSpace(resGroup)
	}
	cfg.CelerityPanelURL = strings.TrimSpace(celerityURL)
	if retentionDays >= 0 {
		cfg.TrafficRetentionDays = retentionDays
	}
	cfg.ConfigEditable = isConfigEditable()
	cfg.ConfigPath = mihomoConfigPath()
	var providers []string
	if len(providersJSON) > 0 && json.Unmarshal(providersJSON, &providers) == nil && len(providers) > 0 {
		cfg.AutoRefreshProviders = providers
	}
	var resNames []string
	if len(resNamesJSON) > 0 && json.Unmarshal(resNamesJSON, &resNames) == nil && len(resNames) > 0 {
		cfg.ResidentialProxyNames = resNames
	}
	return cfg, defSecret, nil
}

func loadActiveCollectorTarget(ctx context.Context) (apiURL, secret string, retentionDays int) {
	defCfg, defSecret := defaultGatewayConfig()
	apiURL = defCfg.MihomoAPIURL
	secret = defSecret
	retentionDays = defCfg.TrafficRetentionDays

	var dbURL, dbSecret string
	var dbDays int
	err := db.QueryRow(ctx, `
		SELECT mihomo_api_url, mihomo_secret, traffic_retention_days
		FROM gateway_config
		ORDER BY updated_at DESC
		LIMIT 1
	`).Scan(&dbURL, &dbSecret, &dbDays)
	if err == nil {
		if strings.TrimSpace(dbURL) != "" {
			apiURL = strings.TrimSpace(dbURL)
		}
		if strings.TrimSpace(dbSecret) != "" {
			secret = strings.TrimSpace(dbSecret)
		}
		if dbDays >= 0 {
			retentionDays = dbDays
		}
	}
	return apiURL, secret, retentionDays
}
func loadActiveGatewayConfig(ctx context.Context) (GatewayConfig, string) {
	var userID string
	err := db.QueryRow(ctx, `
		SELECT user_id
		FROM gateway_config
		ORDER BY updated_at DESC
		LIMIT 1
	`).Scan(&userID)
	if err == nil && strings.TrimSpace(userID) != "" {
		if cfg, sec, loadErr := loadUserGatewayConfig(ctx, userID); loadErr == nil {
			return cfg, sec
		}
	}
	return defaultGatewayConfig()
}
