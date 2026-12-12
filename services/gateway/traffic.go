package gateway

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"encore.dev/beta/errs"
)

type TrafficRangeParams struct {
	Range     string `query:"range"` // 1h, 6h, 24h, 7d, 14d, 30d, 90d, 180d, 365d, all, or custom:<start>..<end>
	Route     string `query:"route"` // "", "domestic", "overseas"
	SourceIP  string `query:"source_ip"`
	Host      string `query:"host"`
	Outbound  string `query:"outbound"`
	RuleGroup string `query:"rule_group"`
	Process   string `query:"process"`
}

func bucketSecondsForSpan(span time.Duration) int {
	switch {
	case span <= 2*time.Hour:
		return 60
	case span <= 12*time.Hour:
		return 300
	case span <= 48*time.Hour:
		return 900
	case span <= 10*24*time.Hour:
		return 3600
	case span <= 35*24*time.Hour:
		return 14400
	case span <= 120*24*time.Hour:
		return 43200
	default:
		return 86400
	}
}

func parseFlexibleTime(raw string, isEnd bool) (time.Time, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), true
		}
	}
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		loc = time.UTC
	}
	for _, layout := range []string{"2006-01-02T15:04:05", "2006-01-02T15:04", "2006-01-02 15:04:05", "2006-01-02 15:04"} {
		if t, err := time.ParseInLocation(layout, s, loc); err == nil {
			return t.UTC(), true
		}
	}
	if t, err := time.ParseInLocation("2006-01-02", s, loc); err == nil {
		if isEnd {
			t = t.Add(24*time.Hour - time.Second)
		}
		return t.UTC(), true
	}
	return time.Time{}, false
}

// resolveTimeWindow parses preset ranges (1h..365d, all) or custom ranges
// ("custom:<start>..<end>") into a UTC [since, until] window and bucket size.
func resolveTimeWindow(raw string) (since time.Time, until time.Time, hasUntil bool, bucketSeconds int) {
	now := time.Now().UTC()
	trimmed := strings.TrimSpace(raw)
	lower := strings.ToLower(trimmed)

	if strings.HasPrefix(lower, "custom:") {
		spec := strings.TrimSpace(trimmed[len("custom:"):])
		parts := strings.SplitN(spec, "..", 2)
		if len(parts) == 2 {
			s, okS := parseFlexibleTime(parts[0], false)
			e, okE := parseFlexibleTime(parts[1], true)
			if okS && okE {
				if s.After(e) {
					s, e = e, s
				}
				return s, e, true, bucketSecondsForSpan(e.Sub(s))
			}
			if okS {
				return s, now.Add(time.Hour), false, bucketSecondsForSpan(now.Sub(s))
			}
			if okE {
				return time.Unix(0, 0).UTC(), e, true, 86400
			}
		}
	}

	defaultUntil := now.Add(time.Hour)
	switch lower {
	case "1h":
		return now.Add(-1 * time.Hour), defaultUntil, false, 60
	case "6h":
		return now.Add(-6 * time.Hour), defaultUntil, false, 300
	case "7d":
		return now.Add(-7 * 24 * time.Hour), defaultUntil, false, 3600
	case "14d":
		return now.Add(-14 * 24 * time.Hour), defaultUntil, false, 7200
	case "30d":
		return now.Add(-30 * 24 * time.Hour), defaultUntil, false, 14400
	case "90d":
		return now.Add(-90 * 24 * time.Hour), defaultUntil, false, 43200
	case "180d":
		return now.Add(-180 * 24 * time.Hour), defaultUntil, false, 86400
	case "365d":
		return now.Add(-365 * 24 * time.Hour), defaultUntil, false, 86400
	case "all":
		return time.Unix(0, 0).UTC(), defaultUntil, false, 86400
	default: // 24h
		return now.Add(-24 * time.Hour), defaultUntil, false, 900
	}
}

func resolveRange(raw string) (since time.Time, bucketSeconds int) {
	since, _, _, bucketSeconds = resolveTimeWindow(raw)
	return since, bucketSeconds
}

const mihomoDirectCond = "LOWER(outbound) IN ('direct', '直连')"

func buildTrafficWhere(p *TrafficRangeParams) (clause string, args []any, since time.Time, bucketSeconds int) {
	rangeVal := ""
	if p != nil {
		rangeVal = p.Range
	}
	var (
		until    time.Time
		hasUntil bool
	)
	since, until, hasUntil, bucketSeconds = resolveTimeWindow(rangeVal)
	conds := []string{"bucket_ts >= $1"}
	args = []any{since}
	if hasUntil {
		args = append(args, until)
		conds = append(conds, fmt.Sprintf("bucket_ts <= $%d", len(args)))
	}

	addEq := func(col, val string) {
		val = strings.TrimSpace(val)
		if val == "" {
			return
		}
		args = append(args, val)
		conds = append(conds, fmt.Sprintf("%s = $%d", col, len(args)))
	}
	if p != nil {
		switch strings.ToLower(strings.TrimSpace(p.Route)) {
		case "mihomo_direct":
			conds = append(conds, mihomoDirectCond)
		case "overseas", "mihomo_overseas":
			conds = append(conds, "NOT ("+mihomoDirectCond+")")
		}
		addEq("source_ip", p.SourceIP)
		addEq("host", p.Host)
		addEq("outbound", p.Outbound)
		addEq("rule_group", p.RuleGroup)
		addEq("process", p.Process)
	}
	return strings.Join(conds, " AND "), args, since, bucketSeconds
}

func buildNetflowWhere(p *TrafficRangeParams) (clause string, args []any, eligible bool) {
	rangeVal := ""
	if p != nil {
		rangeVal = p.Range
		switch strings.ToLower(strings.TrimSpace(p.Route)) {
		case "overseas", "mihomo_overseas", "mihomo_direct":
			return "", nil, false
		}
		if strings.TrimSpace(p.Outbound) != "" || strings.TrimSpace(p.RuleGroup) != "" || strings.TrimSpace(p.Process) != "" {
			return "", nil, false
		}
	}
	since, until, hasUntil, _ := resolveTimeWindow(rangeVal)
	conds := []string{"bucket_ts >= $1"}
	args = []any{since}
	if hasUntil {
		args = append(args, until)
		conds = append(conds, fmt.Sprintf("bucket_ts <= $%d", len(args)))
	}
	if p != nil {
		if v := strings.TrimSpace(p.SourceIP); v != "" {
			args = append(args, v)
			conds = append(conds, fmt.Sprintf("source_ip = $%d", len(args)))
		}
		if v := strings.TrimSpace(p.Host); v != "" {
			args = append(args, v)
			conds = append(conds, fmt.Sprintf("host = $%d", len(args)))
		}
	}
	return strings.Join(conds, " AND "), args, true
}
type TrafficSummaryResponse struct {
	Range                     string  `json:"range"`
	UploadBytes               int64   `json:"upload_bytes"`
	DownloadBytes             int64   `json:"download_bytes"`
	ConnHits                  int64   `json:"conn_hits"`
	DomesticUploadBytes       int64   `json:"domestic_upload_bytes"`
	DomesticDownloadBytes     int64   `json:"domestic_download_bytes"`
	DomesticBytes             int64   `json:"domestic_bytes"`
	MihomoDirectUploadBytes   int64   `json:"mihomo_direct_upload_bytes"`
	MihomoDirectDownloadBytes int64   `json:"mihomo_direct_download_bytes"`
	MihomoDirectBytes         int64   `json:"mihomo_direct_bytes"`
	OverseasUploadBytes       int64   `json:"overseas_upload_bytes"`
	OverseasDownloadBytes     int64   `json:"overseas_download_bytes"`
	OverseasBytes             int64   `json:"overseas_bytes"`
	DistinctHosts             int64   `json:"distinct_hosts"`
	DistinctNodes             int64   `json:"distinct_outbounds"`
	TopOutbound               string  `json:"top_outbound"`
	TopRuleGroup              string  `json:"top_rule_group"`
	RetentionDays             int     `json:"retention_days"`
	ApproxTableMB             float64 `json:"approx_table_mb"`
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

	routeFilter := ""
	if p != nil {
		routeFilter = strings.ToLower(strings.TrimSpace(p.Route))
	}
	includeOverseas := routeFilter != "domestic"

	where, args, _, _ := buildTrafficWhere(p)
	nfWhere, nfArgs, nfEligible := buildNetflowWhere(p)

	var overseasUp, overseasDown, mihomoDirectUp, mihomoDirectDown, overseasHits, hosts, outbounds int64
	var topOutbound, topRuleGroup string
	if includeOverseas {
		if err := db.QueryRow(ctx, `
			SELECT COALESCE(SUM(CASE WHEN NOT (`+mihomoDirectCond+`) THEN upload_bytes ELSE 0 END), 0),
			       COALESCE(SUM(CASE WHEN NOT (`+mihomoDirectCond+`) THEN download_bytes ELSE 0 END), 0),
			       COALESCE(SUM(CASE WHEN `+mihomoDirectCond+` THEN upload_bytes ELSE 0 END), 0),
			       COALESCE(SUM(CASE WHEN `+mihomoDirectCond+` THEN download_bytes ELSE 0 END), 0),
			       COALESCE(SUM(conn_hits), 0),
			       COUNT(DISTINCT NULLIF(host, '')),
			       COUNT(DISTINCT outbound)
			FROM traffic_minute_stats
			WHERE `+where, args...).Scan(&overseasUp, &overseasDown, &mihomoDirectUp, &mihomoDirectDown, &overseasHits, &hosts, &outbounds); err != nil {
			return nil, errs.B().Code(errs.Internal).Msg("failed to summarize traffic").Err()
		}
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
	}

	var domUp, domDown, domHits int64
	if nfEligible {
		if err := db.QueryRow(ctx, `
			SELECT COALESCE(SUM(upload_bytes), 0),
			       COALESCE(SUM(download_bytes), 0),
			       COALESCE(SUM(flow_hits), 0)
			FROM lan_netflow_host_minute_stats
			WHERE `+nfWhere, nfArgs...).Scan(&domUp, &domDown, &domHits); err != nil {
			return nil, errs.B().Code(errs.Internal).Msg("failed to summarize netflow traffic").Err()
		}
		if includeOverseas {
			// nfEligible guarantees only bucket_ts, optional source_ip, and optional host are set,
			// so args matches nfArgs identically.
			var combinedHosts int64
			if err := db.QueryRow(ctx, `
				SELECT COUNT(*) FROM (
					SELECT NULLIF(host, '') AS h FROM traffic_minute_stats WHERE `+where+`
					UNION
					SELECT NULLIF(host, '') AS h FROM lan_netflow_host_minute_stats WHERE `+nfWhere+`
				) t WHERE h IS NOT NULL
			`, nfArgs...).Scan(&combinedHosts); err == nil {
				hosts = combinedHosts
			}
		} else {
			_ = db.QueryRow(ctx, `
				SELECT COUNT(DISTINCT NULLIF(host, ''))
				FROM lan_netflow_host_minute_stats
				WHERE `+nfWhere, nfArgs...).Scan(&hosts)
		}
	}

	var tableBytes, nfTableBytes int64
	_ = db.QueryRow(ctx, `SELECT COALESCE(pg_total_relation_size('traffic_minute_stats'), 0)`).Scan(&tableBytes)
	_ = db.QueryRow(ctx, `SELECT COALESCE(pg_total_relation_size('lan_netflow_host_minute_stats'), 0)`).Scan(&nfTableBytes)

	rng := "24h"
	if p != nil && p.Range != "" {
		rng = p.Range
	}
	return &TrafficSummaryResponse{
		Range:                     rng,
		UploadBytes:               overseasUp + mihomoDirectUp + domUp,
		DownloadBytes:             overseasDown + mihomoDirectDown + domDown,
		ConnHits:                  overseasHits + domHits,
		DomesticUploadBytes:       domUp,
		DomesticDownloadBytes:     domDown,
		DomesticBytes:             domUp + domDown,
		MihomoDirectUploadBytes:   mihomoDirectUp,
		MihomoDirectDownloadBytes: mihomoDirectDown,
		MihomoDirectBytes:         mihomoDirectUp + mihomoDirectDown,
		OverseasUploadBytes:       overseasUp,
		OverseasDownloadBytes:     overseasDown,
		OverseasBytes:             overseasUp + overseasDown,
		DistinctHosts:             hosts,
		DistinctNodes:             outbounds,
		TopOutbound:               topOutbound,
		TopRuleGroup:              topRuleGroup,
		RetentionDays:             cfg.TrafficRetentionDays,
		ApproxTableMB:             float64(tableBytes+nfTableBytes) / (1024 * 1024),
	}, nil
}

type TrafficSeriesPoint struct {
	Timestamp         string `json:"timestamp"`
	UploadBytes       int64  `json:"upload_bytes"`
	DownloadBytes     int64  `json:"download_bytes"`
	ConnHits          int64  `json:"conn_hits"`
	DomesticBytes     int64  `json:"domestic_bytes"`
	MihomoDirectBytes int64  `json:"mihomo_direct_bytes"`
	OverseasBytes     int64  `json:"overseas_bytes"`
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
	routeFilter := ""
	if p != nil {
		routeFilter = strings.ToLower(strings.TrimSpace(p.Route))
	}
	includeOverseas := routeFilter != "domestic"

	where, args, _, bucketSecs := buildTrafficWhere(p)
	nfWhere, nfArgs, nfEligible := buildNetflowWhere(p)

	// For "all", adapt bucket granularity to the actual stored time span so
	// short histories still show rich resolution while multi-month spans stay clean.
	if p != nil && strings.EqualFold(strings.TrimSpace(p.Range), "all") {
		var minTS, maxTS *time.Time
		_ = db.QueryRow(ctx, `
			SELECT MIN(ts), MAX(ts) FROM (
				SELECT MIN(bucket_ts) AS ts FROM traffic_minute_stats
				UNION ALL
				SELECT MAX(bucket_ts) AS ts FROM traffic_minute_stats
				UNION ALL
				SELECT MIN(bucket_ts) AS ts FROM lan_netflow_host_minute_stats
				UNION ALL
				SELECT MAX(bucket_ts) AS ts FROM lan_netflow_host_minute_stats
			) t WHERE ts IS NOT NULL
		`).Scan(&minTS, &maxTS)
		if minTS != nil && maxTS != nil && maxTS.After(*minTS) {
			bucketSecs = bucketSecondsForSpan(maxTS.Sub(*minTS))
		}
	}
	bucketMap := make(map[time.Time]*TrafficSeriesPoint)
	var keys []time.Time
	ensureBucket := func(ts time.Time) *TrafficSeriesPoint {
		utc := ts.UTC()
		if pt, ok := bucketMap[utc]; ok {
			return pt
		}
		pt := &TrafficSeriesPoint{Timestamp: utc.Format(time.RFC3339)}
		bucketMap[utc] = pt
		keys = append(keys, utc)
		return pt
	}

	if includeOverseas {
		qArgs := append(append([]any{}, args...), bucketSecs)
		stepParam := fmt.Sprintf("$%d::double precision", len(qArgs))
		rows, err := db.Query(ctx, `
			SELECT (to_timestamp(floor(extract(epoch from bucket_ts) / `+stepParam+`) * `+stepParam+`) AT TIME ZONE 'UTC') AS bucket,
			       SUM(upload_bytes),
			       SUM(download_bytes),
			       SUM(conn_hits),
			       SUM(CASE WHEN `+mihomoDirectCond+` THEN upload_bytes + download_bytes ELSE 0 END),
			       SUM(CASE WHEN NOT (`+mihomoDirectCond+`) THEN upload_bytes + download_bytes ELSE 0 END)
			FROM traffic_minute_stats
			WHERE `+where+`
			GROUP BY bucket
			ORDER BY bucket ASC
		`, qArgs...)
		if err != nil {
			return nil, errs.B().Code(errs.Internal).Msg("failed to query traffic timeseries").Err()
		}
		for rows.Next() {
			var ts time.Time
			var up, down, hits, mihomoDirect, over int64
			if err := rows.Scan(&ts, &up, &down, &hits, &mihomoDirect, &over); err != nil {
				rows.Close()
				return nil, errs.B().Code(errs.Internal).Msg("scan timeseries failed").Err()
			}
			pt := ensureBucket(ts)
			pt.UploadBytes += up
			pt.DownloadBytes += down
			pt.ConnHits += hits
			pt.MihomoDirectBytes += mihomoDirect
			pt.OverseasBytes += over
		}
		rows.Close()
	}

	if nfEligible {
		qArgs := append(append([]any{}, nfArgs...), bucketSecs)
		stepParam := fmt.Sprintf("$%d::double precision", len(qArgs))
		nfRows, err := db.Query(ctx, `
			SELECT (to_timestamp(floor(extract(epoch from bucket_ts) / `+stepParam+`) * `+stepParam+`) AT TIME ZONE 'UTC') AS bucket,
			       SUM(upload_bytes),
			       SUM(download_bytes),
			       SUM(flow_hits)
			FROM lan_netflow_host_minute_stats
			WHERE `+nfWhere+`
			GROUP BY bucket
			ORDER BY bucket ASC
		`, qArgs...)
		if err != nil {
			return nil, errs.B().Code(errs.Internal).Msg("failed to query netflow timeseries").Err()
		}
		for nfRows.Next() {
			var ts time.Time
			var up, down, hits int64
			if err := nfRows.Scan(&ts, &up, &down, &hits); err != nil {
				nfRows.Close()
				return nil, errs.B().Code(errs.Internal).Msg("scan netflow timeseries failed").Err()
			}
			pt := ensureBucket(ts)
			pt.UploadBytes += up
			pt.DownloadBytes += down
			pt.ConnHits += hits
			pt.DomesticBytes += up + down
		}
		nfRows.Close()
	}

	sort.Slice(keys, func(i, j int) bool { return keys[i].Before(keys[j]) })
	points := make([]TrafficSeriesPoint, 0, len(keys))
	for _, k := range keys {
		points = append(points, *bucketMap[k])
	}
	return &TrafficTimeseriesResponse{
		BucketSeconds: bucketSecs,
		Points:        points,
	}, nil
}

type TrafficBreakdownParams struct {
	Range     string `query:"range"`
	Route     string `query:"route"`    // "", "domestic", "overseas"
	GroupBy   string `query:"group_by"` // outbound, rule_group, host, source_ip, process
	Limit     int    `query:"limit"`
	SourceIP  string `query:"source_ip"`
	Host      string `query:"host"`
	Outbound  string `query:"outbound"`
	RuleGroup string `query:"rule_group"`
	Process   string `query:"process"`
}

type TrafficBreakdownRow struct {
	Label             string `json:"label"`
	DisplayName       string `json:"display_name,omitempty"`
	Site              string `json:"site,omitempty"`
	Detail            string `json:"detail,omitempty"`
	UploadBytes       int64  `json:"upload_bytes"`
	DownloadBytes     int64  `json:"download_bytes"`
	TotalBytes        int64  `json:"total_bytes"`
	ConnHits          int64  `json:"conn_hits"`
	DomesticBytes     int64  `json:"domestic_bytes"`
	MihomoDirectBytes int64  `json:"mihomo_direct_bytes"`
	OverseasBytes     int64  `json:"overseas_bytes"`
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
	routeFilter := ""
	limit := 50
	var rangeParams *TrafficRangeParams
	if p != nil {
		if p.GroupBy != "" {
			groupBy = strings.TrimSpace(p.GroupBy)
		}
		routeFilter = strings.ToLower(strings.TrimSpace(p.Route))
		if p.Limit > 0 && p.Limit <= 200 {
			limit = p.Limit
		}
		rangeParams = &TrafficRangeParams{
			Range:     p.Range,
			Route:     p.Route,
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

	includeOverseas := routeFilter != "domestic"
	supportsNetflow := groupBy == "host" || groupBy == "source_ip"

	out := make([]TrafficBreakdownRow, 0)
	if !supportsNetflow {
		if !includeOverseas {
			return &TrafficBreakdownResponse{GroupBy: groupBy, Rows: out}, nil
		}
		where, args, _, _ := buildTrafficWhere(rangeParams)
		args = append(args, limit)
		limitParam := fmt.Sprintf("$%d", len(args))
		rows, err := db.Query(ctx, `
			SELECT COALESCE(NULLIF(`+col+`, ''), '(empty)') AS label,
			       SUM(upload_bytes) AS up,
			       SUM(download_bytes) AS down,
			       SUM(upload_bytes + download_bytes) AS total,
			       SUM(conn_hits) AS hits,
			       SUM(CASE WHEN `+mihomoDirectCond+` THEN upload_bytes + download_bytes ELSE 0 END) AS mihomo_direct,
			       SUM(CASE WHEN NOT (`+mihomoDirectCond+`) THEN upload_bytes + download_bytes ELSE 0 END) AS over
			FROM traffic_minute_stats
			WHERE `+where+`
			GROUP BY label
			ORDER BY total DESC
			LIMIT `+limitParam, args...)
		if err != nil {
			return nil, errs.B().Code(errs.Internal).Msg("failed to query traffic breakdown").Err()
		}
		defer rows.Close()
		for rows.Next() {
			var r TrafficBreakdownRow
			if err := rows.Scan(&r.Label, &r.UploadBytes, &r.DownloadBytes, &r.TotalBytes, &r.ConnHits, &r.MihomoDirectBytes, &r.OverseasBytes); err != nil {
				return nil, errs.B().Code(errs.Internal).Msg("scan breakdown failed").Err()
			}
			out = append(out, r)
		}
		return &TrafficBreakdownResponse{GroupBy: groupBy, Rows: out}, nil
	}

	// Merged host or source_ip breakdown combining Mihomo (overseas) + RouterOS NetFlow (domestic).
	merged := make(map[string]*TrafficBreakdownRow)
	scanLimit := max(limit*4, 500)

	if includeOverseas {
		where, args, _, _ := buildTrafficWhere(rangeParams)
		qArgs := append(append([]any{}, args...), scanLimit)
		limitParam := fmt.Sprintf("$%d", len(qArgs))
		rows, err := db.Query(ctx, `
			SELECT COALESCE(NULLIF(`+col+`, ''), '(empty)') AS label,
			       SUM(upload_bytes) AS up,
			       SUM(download_bytes) AS down,
			       SUM(upload_bytes + download_bytes) AS total,
			       SUM(conn_hits) AS hits,
			       SUM(CASE WHEN `+mihomoDirectCond+` THEN upload_bytes + download_bytes ELSE 0 END) AS mihomo_direct,
			       SUM(CASE WHEN NOT (`+mihomoDirectCond+`) THEN upload_bytes + download_bytes ELSE 0 END) AS over
			FROM traffic_minute_stats
			WHERE `+where+`
			GROUP BY label
			ORDER BY total DESC
			LIMIT `+limitParam, qArgs...)
		if err != nil {
			return nil, errs.B().Code(errs.Internal).Msg("failed to query traffic breakdown").Err()
		}
		for rows.Next() {
			var label string
			var up, down, total, hits, mihomoDirect, over int64
			if err := rows.Scan(&label, &up, &down, &total, &hits, &mihomoDirect, &over); err != nil {
				rows.Close()
				return nil, errs.B().Code(errs.Internal).Msg("scan breakdown failed").Err()
			}
			r := merged[label]
			if r == nil {
				r = &TrafficBreakdownRow{Label: label}
				merged[label] = r
			}
			r.UploadBytes += up
			r.DownloadBytes += down
			r.TotalBytes += total
			r.ConnHits += hits
			r.MihomoDirectBytes += mihomoDirect
			r.OverseasBytes += over
		}
		rows.Close()
	}

	if nfWhere, nfArgs, nfEligible := buildNetflowWhere(rangeParams); nfEligible {
		qArgs := append(append([]any{}, nfArgs...), scanLimit)
		limitParam := fmt.Sprintf("$%d", len(qArgs))
		nfRows, err := db.Query(ctx, `
			SELECT COALESCE(NULLIF(`+col+`, ''), '(empty)') AS label,
			       SUM(upload_bytes) AS up,
			       SUM(download_bytes) AS down,
			       SUM(upload_bytes + download_bytes) AS total,
			       SUM(flow_hits) AS hits
			FROM lan_netflow_host_minute_stats
			WHERE `+nfWhere+`
			GROUP BY label
			ORDER BY total DESC
			LIMIT `+limitParam, qArgs...)
		if err != nil {
			return nil, errs.B().Code(errs.Internal).Msg("failed to query netflow breakdown").Err()
		}
		for nfRows.Next() {
			var label string
			var up, down, total, hits int64
			if err := nfRows.Scan(&label, &up, &down, &total, &hits); err != nil {
				nfRows.Close()
				return nil, errs.B().Code(errs.Internal).Msg("scan netflow breakdown failed").Err()
			}
			r := merged[label]
			if r == nil {
				r = &TrafficBreakdownRow{Label: label}
				merged[label] = r
			}
			r.UploadBytes += up
			r.DownloadBytes += down
			r.TotalBytes += total
			r.ConnHits += hits
			r.DomesticBytes += total
		}
		nfRows.Close()
	}

	out = make([]TrafficBreakdownRow, 0, len(merged))
	for _, r := range merged {
		out = append(out, *r)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].TotalBytes != out[j].TotalBytes {
			return out[i].TotalBytes > out[j].TotalBytes
		}
		if out[i].ConnHits != out[j].ConnHits {
			return out[i].ConnHits > out[j].ConnHits
		}
		return out[i].Label < out[j].Label
	})
	if len(out) > limit {
		out = out[:limit]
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
		detailSince, detailUntil, _, _ := resolveTimeWindow(rngStr)
		detailMap := buildClientIPDetailMapRange(ctx, detailSince, detailUntil)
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
	if _, err := db.Exec(ctx, `TRUNCATE TABLE traffic_minute_stats, lan_netflow_host_minute_stats`); err != nil {
		return errs.B().Code(errs.Internal).Msg("failed to clear traffic stats").Err()
	}
	return nil
}
