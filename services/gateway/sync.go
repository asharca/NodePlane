package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"encore.dev/pubsub"
	"encore.dev/rlog"
	"github.com/google/uuid"

	checkersvc "subs-check-re/services/checker"
)

var _ = pubsub.NewSubscription(
	checkersvc.JobCompletedTopic,
	"gateway-refresh-on-job-completed",
	pubsub.SubscriptionConfig[*checkersvc.JobCompletedEvent]{
		Handler: handleJobCompleted,
	},
)

func handleJobCompleted(ctx context.Context, event *checkersvc.JobCompletedEvent) error {
	if event == nil || event.UserID == "" {
		return nil
	}
	cfg, secret, err := loadUserGatewayConfig(ctx, event.UserID)
	if err != nil {
		rlog.Warn("gateway failed to load config on job complete", "user_id", event.UserID, "err", err)
		return nil
	}
	if !cfg.AutoRefreshAfterCheck || strings.TrimSpace(cfg.MihomoAPIURL) == "" {
		return nil
	}
	_, err = refreshProvidersForUser(ctx, event.UserID, "auto", nil, cfg, secret)
	if err != nil {
		rlog.Warn("auto refresh mihomo providers failed", "job_id", event.JobID, "err", err)
	}
	return nil
}

type SyncLogEntry struct {
	ID           string    `json:"id"`
	TriggerType  string    `json:"trigger_type"`
	Providers    []string  `json:"providers"`
	Status       string    `json:"status"`
	ErrorMessage string    `json:"error_message"`
	DurationMs   int       `json:"duration_ms"`
	CreatedAt    time.Time `json:"created_at"`
}

func refreshProvidersForUser(
	ctx context.Context,
	userID string,
	triggerType string,
	requested []string,
	cfg GatewayConfig,
	secret string,
) (*SyncLogEntry, error) {
	started := time.Now()
	client := newMihomoClient(cfg.MihomoAPIURL, secret)

	targets := make([]string, 0, len(requested))
	for _, p := range requested {
		p = strings.TrimSpace(p)
		if p != "" {
			targets = append(targets, p)
		}
	}

	if len(targets) == 0 {
		existing, err := client.GetProviders(ctx)
		if err != nil {
			entry := recordSyncLog(ctx, userID, triggerType, cfg.AutoRefreshProviders, "failed", err.Error(), started)
			return entry, err
		}
		for _, p := range cfg.AutoRefreshProviders {
			if prov, ok := existing[p]; ok && strings.EqualFold(prov.VehicleType, "HTTP") {
				targets = append(targets, p)
			}
		}
		// If none of the configured names matched yet, refresh all HTTP providers present.
		if len(targets) == 0 {
			for name, prov := range existing {
				if strings.EqualFold(prov.VehicleType, "HTTP") {
					targets = append(targets, name)
				}
			}
		}
	}

	var errsList []string
	succeeded := 0
	for _, p := range targets {
		if err := client.RefreshProvider(ctx, p); err != nil {
			errsList = append(errsList, p+": "+err.Error())
		} else {
			succeeded++
		}
	}

	status := "succeeded"
	errMsg := strings.Join(errsList, "; ")
	if len(targets) == 0 {
		status = "failed"
		errMsg = "no HTTP proxy-providers found in Mihomo"
	} else if len(errsList) > 0 {
		if succeeded > 0 {
			status = "partial"
		} else {
			status = "failed"
		}
	}

	entry := recordSyncLog(ctx, userID, triggerType, targets, status, errMsg, started)
	if status == "failed" {
		return entry, errors.New(errMsg)
	}
	return entry, nil
}

func recordSyncLog(ctx context.Context, userID, triggerType string, providers []string, status, errMsg string, started time.Time) *SyncLogEntry {
	if providers == nil {
		providers = []string{}
	}
	pJSON, _ := json.Marshal(providers)
	durationMs := int(time.Since(started).Milliseconds())
	entry := &SyncLogEntry{
		ID:           uuid.New().String(),
		TriggerType:  triggerType,
		Providers:    providers,
		Status:       status,
		ErrorMessage: errMsg,
		DurationMs:   durationMs,
		CreatedAt:    time.Now(),
	}
	_, _ = db.Exec(ctx, `
		INSERT INTO gateway_sync_logs (id, user_id, trigger_type, providers, status, error_message, duration_ms, created_at)
		VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8)
	`, entry.ID, userID, entry.TriggerType, string(pJSON), entry.Status, entry.ErrorMessage, entry.DurationMs, entry.CreatedAt)
	return entry
}
