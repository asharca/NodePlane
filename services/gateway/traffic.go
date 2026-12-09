package gateway

import (
	"context"
	"fmt"
	"strings"
	"time"

	"encore.dev/beta/errs"
)

type TrafficRangeParams struct {
	Range     string `query:"range"` // 1h, 6h, 24h, 7d, 14d
	SourceIP  string `query:"source_ip"`
	Host      string `query:"host"`
	Outbound  string `query:"outbound"`
	RuleGroup string `query:"rule_group"`
	Process   string `query:"process"`
}

func resolveRange(raw string) (since time.Time, bucketSeconds int) {
	now := time.Now().UTC()
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "1h":
		return now.Add(-1 * time.Hour), 60
	case "6h":
		return now.Add(-6 * time.Hour), 300
	case "7d":
		return now.Add(-7 * 24 * time.Hour), 3600
	case "14d":
		return now.Add(-14 * 24 * time.Hour), 7200
	default: // 24h
		return now.Add(-24 * time.Hour), 900
	}
}

func buildTrafficWhere(p *TrafficRangeParams) (clause string, args []any, since time.Time, bucketSeconds int) {
	rangeVal := ""
	if p != nil {
		rangeVal = p.Range
	}
	since, bucketSeconds = resolveRange(rangeVal)
	conds := []string{"bucket_ts >= $1"}
	args = []any{since}

	addEq := func(col, val string) {
		val = strings.TrimSpace(val)
		if val == "" {
			return
		}
		args = append(args, val)
		conds = append(conds, fmt.Sprintf("%s = $%d", col, len(args)))
	}
	if p != nil {
		addEq("source_ip", p.SourceIP)
		addEq("host", p.Host)
		addEq("outbound", p.Outbound)
		addEq("rule_group", p.RuleGroup)
		addEq("process", p.Process)
	}
	return strings.Join(conds, " AND "), args, since, bucketSeconds
}

type TrafficSummaryResponse struct {
	Range          string `json:"range"`
	UploadBytes    int64  `json:"upload_bytes"`
	DownloadBytes  int64  `json:"download_bytes"`
	ConnHits       int64  `json:"conn_hits"`
	DistinctHosts  int64  `json:"distinct_hosts"`
	DistinctNodes  int64  `json:"distinct_outbounds"`
	TopOutbound    string `json:"top_outbound"`
	TopRuleGroup   string `json:"top_rule_group"`
	RetentionDays  int    `json:"retention_days"`
	ApproxTableMB  float64 `json:"approx_table_mb"`
}

//encore:api auth method=GET path=/gateway/traffic/summary
func GetTrafficSummary(ctx context.Context, p *TrafficRangeParams) (*TrafficSummaryResponse, error) {
	claims, err := requireAuthUser()
	if err != nil {
		return nil, err
	}
	return queryTrafficSummary(ctx, claims.UserID, p)
}

func queryTrafficSummary(ctx context.Context, userID string, p *TrafficRangeParams) (*TrafficSummaryResponse, error) {
	cfg, _, _ := loadUserGatewayConfig(ctx, userID)

	where, args, _, _ := buildTrafficWhere(p)
	var up, down, hits, hosts, outbounds int64
	if err := db.QueryRow(ctx, `
		SELECT COALESCE(SUM(upload_bytes), 0),
		       COALESCE(SUM(download_bytes), 0),
		       COALESCE(SUM(conn_hits), 0),
		       COUNT(DISTINCT NULLIF(host, '')),
		       COUNT(DISTINCT outbound)
		FROM traffic_minute_stats
		WHERE `+where, args...).Scan(&up, &down, &hits, &hosts, &outbounds); err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to summarize traffic").Err()
	}

	var topOutbound, topRuleGroup string
	_ = db.QueryRow(ctx, `
		SELECT outbound FROM traffic_minute_stats
		WHERE `+where+`
		GROUP BY outbound ORDER BY SUM(upload_bytes + download_bytes) DESC LIMIT 1
	`, args...).Scan(&topOutbound)
	_ = db.QueryRow(ctx, `
		SELECT rule_group FROM traffic_minute_stats
		WHERE `+where+`
		GROUP BY rule_group ORDER BY SUM(upload_bytes + download_bytes) DESC LIMIT 1
	`, args...).Scan(&topRuleGroup)

	var tableBytes int64
	_ = db.QueryRow(ctx, `SELECT COALESCE(pg_total_relation_size('traffic_minute_stats'), 0)`).Scan(&tableBytes)

	rng := "24h"
	if p != nil && p.Range != "" {
		rng = p.Range
	}
	return &TrafficSummaryResponse{
		Range:         rng,
		UploadBytes:   up,
		DownloadBytes: down,
		ConnHits:      hits,
		DistinctHosts: hosts,
		DistinctNodes: outbounds,
		TopOutbound:   topOutbound,
		TopRuleGroup:  topRuleGroup,
		RetentionDays: cfg.TrafficRetentionDays,
		ApproxTableMB: float64(tableBytes) / (1024 * 1024),
	}, nil
}

type TrafficSeriesPoint struct {
	Timestamp     string `json:"timestamp"`
	UploadBytes   int64  `json:"upload_bytes"`
	DownloadBytes int64  `json:"download_bytes"`
	ConnHits      int64  `json:"conn_hits"`
}

type TrafficTimeseriesResponse struct {
	BucketSeconds int                  `json:"bucket_seconds"`
	Points        []TrafficSeriesPoint `json:"points"`
}

//encore:api auth method=GET path=/gateway/traffic/timeseries
func GetTrafficTimeseries(ctx context.Context, p *TrafficRangeParams) (*TrafficTimeseriesResponse, error) {
	if _, err := requireAuthUser(); err != nil {
		return nil, err
	}
	return queryTrafficTimeseries(ctx, p)
}

func queryTrafficTimeseries(ctx context.Context, p *TrafficRangeParams) (*TrafficTimeseriesResponse, error) {
	where, args, _, bucketSecs := buildTrafficWhere(p)
	args = append(args, bucketSecs)
	stepParam := fmt.Sprintf("$%d::double precision", len(args))

	rows, err := db.Query(ctx, `
		SELECT (to_timestamp(floor(extract(epoch from bucket_ts) / `+stepParam+`) * `+stepParam+`) AT TIME ZONE 'UTC') AS bucket,
		       SUM(upload_bytes),
		       SUM(download_bytes),
		       SUM(conn_hits)
		FROM traffic_minute_stats
		WHERE `+where+`
		GROUP BY bucket
		ORDER BY bucket ASC
	`, args...)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to query traffic timeseries").Err()
	}
	defer rows.Close()

	points := make([]TrafficSeriesPoint, 0)
	for rows.Next() {
		var ts time.Time
		var up, down, hits int64
		if err := rows.Scan(&ts, &up, &down, &hits); err != nil {
			return nil, errs.B().Code(errs.Internal).Msg("scan timeseries failed").Err()
		}
		points = append(points, TrafficSeriesPoint{
			Timestamp:     ts.UTC().Format(time.RFC3339),
			UploadBytes:   up,
			DownloadBytes: down,
			ConnHits:      hits,
		})
	}
	return &TrafficTimeseriesResponse{
		BucketSeconds: bucketSecs,
		Points:        points,
	}, nil
}

type TrafficBreakdownParams struct {
	Range     string `query:"range"`
	GroupBy   string `query:"group_by"` // outbound, rule_group, host, source_ip, process
	Limit     int    `query:"limit"`
	SourceIP  string `query:"source_ip"`
	Host      string `query:"host"`
	Outbound  string `query:"outbound"`
	RuleGroup string `query:"rule_group"`
	Process   string `query:"process"`
}

type TrafficBreakdownRow struct {
	Label         string `json:"label"`
	DisplayName   string `json:"display_name,omitempty"`
	Site          string `json:"site,omitempty"`
	Detail        string `json:"detail,omitempty"`
	UploadBytes   int64  `json:"upload_bytes"`
	DownloadBytes int64  `json:"download_bytes"`
	TotalBytes    int64  `json:"total_bytes"`
	ConnHits      int64  `json:"conn_hits"`
}

type TrafficBreakdownResponse struct {
	GroupBy string                `json:"group_by"`
	Rows    []TrafficBreakdownRow `json:"rows"`
}

//encore:api auth method=GET path=/gateway/traffic/breakdown
func GetTrafficBreakdown(ctx context.Context, p *TrafficBreakdownParams) (*TrafficBreakdownResponse, error) {
	if _, err := requireAuthUser(); err != nil {
		return nil, err
	}
	return queryTrafficBreakdown(ctx, p)
}

func queryTrafficBreakdown(ctx context.Context, p *TrafficBreakdownParams) (*TrafficBreakdownResponse, error) {
	groupBy := "outbound"
	limit := 50
	var rangeParams *TrafficRangeParams
	if p != nil {
		if p.GroupBy != "" {
			groupBy = strings.TrimSpace(p.GroupBy)
		}
		if p.Limit > 0 && p.Limit <= 200 {
			limit = p.Limit
		}
		rangeParams = &TrafficRangeParams{
			Range:     p.Range,
			SourceIP:  p.SourceIP,
			Host:      p.Host,
			Outbound:  p.Outbound,
			RuleGroup: p.RuleGroup,
			Process:   p.Process,
		}
	}

	var col string
	switch groupBy {
	case "outbound":
		col = "outbound"
	case "rule_group":
		col = "rule_group"
	case "host":
		col = "host"
	case "source_ip":
		col = "source_ip"
	case "process":
		col = "process"
	default:
		return nil, errs.B().Code(errs.InvalidArgument).Msg("invalid group_by dimension").Err()
	}

	where, args, _, _ := buildTrafficWhere(rangeParams)
	args = append(args, limit)
	limitParam := fmt.Sprintf("$%d", len(args))

	rows, err := db.Query(ctx, `
		SELECT COALESCE(NULLIF(`+col+`, ''), '(empty)') AS label,
		       SUM(upload_bytes) AS up,
		       SUM(download_bytes) AS down,
		       SUM(upload_bytes + download_bytes) AS total,
		       SUM(conn_hits) AS hits
		FROM traffic_minute_stats
		WHERE `+where+`
		GROUP BY label
		ORDER BY total DESC
		LIMIT `+limitParam, args...)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("failed to query traffic breakdown").Err()
	}
	defer rows.Close()

	out := make([]TrafficBreakdownRow, 0)
	for rows.Next() {
		var r TrafficBreakdownRow
		if err := rows.Scan(&r.Label, &r.UploadBytes, &r.DownloadBytes, &r.TotalBytes, &r.ConnHits); err != nil {
			return nil, errs.B().Code(errs.Internal).Msg("scan breakdown failed").Err()
		}
		out = append(out, r)
	}
	if groupBy == "source_ip" && len(out) > 0 {
		aliasMap := loadDeviceAliasMap(ctx)
		for i := range out {
			if a, ok := aliasMap[out[i].Label]; ok {
				out[i].DisplayName = a.DisplayName
				out[i].Site = a.Site
			} else {
				out[i].Site = inferSiteFromIP(out[i].Label)
			}
		}
		// Attach proxy-account correlation details for Hysteria2 source IPs.
		rngStr := "24h"
		if rangeParams != nil && rangeParams.Range != "" {
			rngStr = rangeParams.Range
		}
		detailSince, _ := resolveRange(rngStr)
		detailMap := buildClientIPDetailMap(ctx, detailSince)
		for i := range out {
			if d, ok := detailMap[out[i].Label]; ok {
				out[i].Detail = d
			}
		}
	}
	return &TrafficBreakdownResponse{GroupBy: groupBy, Rows: out}, nil
}

//encore:api auth method=DELETE path=/gateway/traffic
func ClearTraffic(ctx context.Context) error {
	if _, err := requireAuthUser(); err != nil {
		return err
	}
	if _, err := db.Exec(ctx, `TRUNCATE TABLE traffic_minute_stats`); err != nil {
		return errs.B().Code(errs.Internal).Msg("failed to clear traffic stats").Err()
	}
	return nil
}
