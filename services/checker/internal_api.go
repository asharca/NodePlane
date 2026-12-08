package checker

import (
	"context"

	settingssvc "subs-check-re/services/settings"
)

// TopNode represents one high-performing node for notification summaries.
type TopNode struct {
	Name      string `json:"name"`
	SpeedKbps int    `json:"speed_kbps"`
	LatencyMs int    `json:"latency_ms"`
	Country   string `json:"country"`
}

// JobDetailedSummary contains detailed statistics for a completed job.
type JobDetailedSummary struct {
	JobID            string                `json:"job_id"`
	SubscriptionName string                `json:"subscription_name"`
	Available        int                   `json:"available"`
	Total            int                   `json:"total"`
	Platforms        PlatformUnlockSummary `json:"platforms"`
	AvgSpeedKbps     int                   `json:"avg_speed_kbps"`
	MaxSpeedKbps     int                   `json:"max_speed_kbps"`
	AvgLatencyMs     int                   `json:"avg_latency_ms"`
	TopNodes         []TopNode             `json:"top_nodes"`
	Countries        map[string]int        `json:"countries"`
}

// GetJobDetailedSummary returns detailed statistics for a completed check job.
//
//encore:api private method=GET path=/internal/check/:jobID/summary
func GetJobDetailedSummary(ctx context.Context, jobID string) (*JobDetailedSummary, error) {
	return loadJobSummary(ctx, jobID)
}

// NodeRuntimeSummary describes a node's latest check metrics for gateway enrichment.
type NodeRuntimeSummary struct {
	TaggedName        string   `json:"tagged_name"`
	RawName           string   `json:"raw_name"`
	SubscriptionName  string   `json:"subscription_name"`
	Alive             bool     `json:"alive"`
	SpeedKbps         int      `json:"speed_kbps"`
	LatencyMs         int      `json:"latency_ms"`
	Country           string   `json:"country"`
	UnlockedPlatforms []string `json:"unlocked_platforms"`
	Score             float64  `json:"score"`
}

type NodeSummariesParams struct {
	UserID string `query:"user_id"`
}

type NodeSummariesResponse struct {
	Nodes []NodeRuntimeSummary `json:"nodes"`
}

// GetLatestNodeSummaries returns latest check metrics for all nodes owned by user_id.
//
//encore:api private method=GET path=/internal/node-summaries
func GetLatestNodeSummaries(ctx context.Context, p *NodeSummariesParams) (*NodeSummariesResponse, error) {
	if p == nil || p.UserID == "" {
		return &NodeSummariesResponse{Nodes: []NodeRuntimeSummary{}}, nil
	}
	cfg, err := settingssvc.GetExportTagsForUser(ctx, p.UserID)
	if err != nil || cfg == nil {
		d := settingssvc.DefaultExportTags()
		cfg = &d
	}
	rows, err := loadLatestNodeRowsAcrossAllSubs(ctx, p.UserID, *cfg)
	if err != nil {
		return nil, err
	}
	out := make([]NodeRuntimeSummary, 0, len(rows))
	for _, r := range rows {
		out = append(out, NodeRuntimeSummary{
			TaggedName:        r.TaggedName,
			RawName:           r.RawName,
			SubscriptionName:  r.SubName,
			Alive:             r.Alive,
			SpeedKbps:         r.SpeedKbps,
			LatencyMs:         r.LatencyMs,
			Country:           r.Country,
			UnlockedPlatforms: r.UnlockedKeys,
			Score:             r.Score,
		})
	}
	return &NodeSummariesResponse{Nodes: out}, nil
}
