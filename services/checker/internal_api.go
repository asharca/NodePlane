package checker

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"

	"encore.dev/beta/errs"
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

type ExportNodesParams struct {
	UserID       string   `json:"user_id"`
	IncludeSubs  []string `json:"include_subs"`
	ExcludeSubs  []string `json:"exclude_subs"`
	Countries    []string `json:"countries"`
	Platforms    []string `json:"platforms"`
	MinSpeedKbps int      `json:"min_speed_kbps"`
	MaxLatencyMs int      `json:"max_latency_ms"`
	Top          int      `json:"top"`
	ExcludeName  string   `json:"exclude_name"`
	Sort         string   `json:"sort"`
}

type ExportedNodeItem struct {
	ConfigJSON        string   `json:"config_json"`
	Name              string   `json:"name"`
	RawName           string   `json:"raw_name"`
	SubName           string   `json:"sub_name"`
	Country           string   `json:"country"`
	SpeedKbps         int      `json:"speed_kbps"`
	LatencyMs         int      `json:"latency_ms"`
	Alive             bool     `json:"alive"`
	UnlockedPlatforms []string `json:"unlocked_platforms"`
	Score             float64  `json:"score"`
}

type ExportNodesResponse struct {
	Nodes []ExportedNodeItem `json:"nodes"`
}

func normalizeFilterSlice(items []string, lower bool) []string {
	out := make([]string, 0, len(items))
	for _, s := range items {
		t := strings.TrimSpace(s)
		if t == "" {
			continue
		}
		if lower {
			t = strings.ToLower(t)
		} else {
			t = strings.ToUpper(t)
		}
		out = append(out, t)
	}
	return out
}

// ExportFilteredNodes returns alive, filtered node configs for hosted subscription generation.
//
//encore:api private method=POST path=/internal/export-nodes
func ExportFilteredNodes(ctx context.Context, p *ExportNodesParams) (*ExportNodesResponse, error) {
	if p == nil || strings.TrimSpace(p.UserID) == "" {
		return &ExportNodesResponse{Nodes: []ExportedNodeItem{}}, nil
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

	aliveRows := make([]exportedNode, 0, len(rows))
	for _, r := range rows {
		if r.Alive {
			aliveRows = append(aliveRows, r)
		}
	}

	sortMode := strings.ToLower(strings.TrimSpace(p.Sort))
	if sortMode == "" {
		sortMode = "score"
	} else if sortMode != "score" && sortMode != "ai_clean" && sortMode != "speed_desc" && sortMode != "latency_asc" {
		return nil, errs.B().Code(errs.InvalidArgument).Msg(fmt.Sprintf("invalid sort %q", sortMode)).Err()
	}

	filter := ExportFilter{
		Top:          p.Top,
		MinSpeedKbps: p.MinSpeedKbps,
		MaxLatencyMs: p.MaxLatencyMs,
		Platforms:    normalizeFilterSlice(p.Platforms, true),
		Countries:    normalizeFilterSlice(p.Countries, false),
		IncludeSubs:  normalizeFilterSlice(p.IncludeSubs, true),
		ExcludeSubs:  normalizeFilterSlice(p.ExcludeSubs, true),
		ExcludeName:  strings.TrimSpace(p.ExcludeName),
		Sort:         sortMode,
	}
	if filter.ExcludeName != "" {
		re, reErr := regexp.Compile(filter.ExcludeName)
		if reErr != nil {
			return nil, errs.B().Code(errs.InvalidArgument).Msg(fmt.Sprintf("invalid exclude_name: %v", reErr)).Err()
		}
		filter.excludeRe = re
	}

	filtered := applyExportFilterNodes(aliveRows, filter)
	out := make([]ExportedNodeItem, 0, len(filtered))
	for _, n := range filtered {
		rawCfg, mErr := json.Marshal(n.Config)
		if mErr != nil {
			continue
		}
		name, _ := n.Config["name"].(string)
		if name == "" {
			name = n.TaggedName
		}
		out = append(out, ExportedNodeItem{
			ConfigJSON:        string(rawCfg),
			Name:              name,
			RawName:           n.RawName,
			SubName:           n.SubName,
			Country:           n.Country,
			SpeedKbps:         n.SpeedKbps,
			LatencyMs:         n.LatencyMs,
			Alive:             n.Alive,
			UnlockedPlatforms: n.UnlockedKeys,
			Score:             n.Score,
		})
	}
	return &ExportNodesResponse{Nodes: out}, nil
}
