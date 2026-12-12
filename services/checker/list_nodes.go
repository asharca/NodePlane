// services/checker/list_nodes.go
package checker

import (
	"context"
	"encoding/json"
	"time"

	encauth "encore.dev/beta/auth"
	"encore.dev/beta/errs"

	authsvc "subs-check-re/services/auth"
	subsvc "subs-check-re/services/subscription"
)

// Node is a persisted node enriched with its latest-known result. Metrics are
// zero / Platforms empty / LastCheckedAt nil for a node that has never been
// checked. Inheritance mirrors GetResults: alive/latency/ip come from the most
// recent completed-job result row; speed/upload/country/platforms take the
// latest non-empty value per node identity (server:port).
type Node struct {
	NodeID          string                     `json:"node_id"`
	NodeName        string                     `json:"node_name"`
	NodeType        string                     `json:"node_type"`
	Enabled         bool                       `json:"enabled"`
	Alive           bool                       `json:"alive"`
	LatencyMs       int                        `json:"latency_ms"`
	JitterMs        int                        `json:"jitter_ms,omitempty"`
	PacketLossPct   int                        `json:"packet_loss_pct,omitempty"`
	SpeedKbps       int                        `json:"speed_kbps"`
	UploadSpeedKbps int                        `json:"upload_speed_kbps"`
	Country         string                     `json:"country"`
	IP              string                     `json:"ip"`
	Server          string                     `json:"server"`
	Port            int                        `json:"port"`
	Config          string                     `json:"config"`
	Platforms       map[string]PlatformOutcome `json:"platforms"`
	TrafficBytes    int64                      `json:"traffic_bytes"`
	LastCheckedAt   *time.Time                 `json:"last_checked_at,omitempty"`
}

// ListNodesResponse is returned by GET /subscription/:subscriptionID/nodes.
type ListNodesResponse struct {
	Nodes []Node `json:"nodes"`
}

// ListNodes returns the subscription's persisted nodes with their latest-known
// results, so the UI can display nodes immediately after fetch/import — before
// any check has run.
//
//encore:api auth method=GET path=/subscription/:subscriptionID/nodes
func ListNodes(ctx context.Context, subscriptionID string) (*ListNodesResponse, error) {
	_ = encauth.Data().(*authsvc.UserClaims)
	// Ownership: GetSubscription is user-scoped and errors if not owned.
	if _, err := subsvc.GetSubscription(ctx, subscriptionID); err != nil {
		return nil, errs.B().Code(errs.NotFound).Msg("subscription not found").Err()
	}

	nodes, err := defaultJobStore.listNodes(ctx, subscriptionID)
	if err != nil {
		return nil, errs.B().Code(errs.Internal).Msg("db error").Err()
	}
	return &ListNodesResponse{Nodes: nodes}, nil
}

// listNodes is the read-only query behind ListNodes. It is a store method so it
// can be tested without an auth context.
func (s *jobStore) listNodes(ctx context.Context, subscriptionID string) ([]Node, error) {
	crKey := nodeIdentityKey("cr")
	nodeKey := identityKeyExpr("n.config", "n.name")

	rows, err := db.Query(ctx, `
		WITH node_keys AS (
			SELECT n.id, n.name, COALESCE(n.type,'') AS type, n.enabled,
			       COALESCE(n.server,'') AS server, COALESCE(n.port,0) AS port,
			       COALESCE(n.config::text,'') AS config,
			       (`+nodeKey+`) AS node_key
			FROM nodes n
			WHERE n.subscription_id = $1
		),
		hist AS (
			SELECT `+crKey+` AS node_key, cr.alive, cr.latency_ms,
			       COALESCE(cr.jitter_ms, 0) AS jitter_ms,
			       COALESCE(cr.packet_loss_pct, 0) AS packet_loss_pct,
			       cr.ip, cr.speed_kbps, cr.upload_speed_kbps,
			       cr.speed_tested, cr.upload_tested,
			       cr.country, cr.platforms, cr.traffic_bytes, cr.checked_at
				FROM check_results cr
				JOIN check_jobs cj ON cj.id = cr.job_id
				WHERE cj.subscription_id = $1
				  AND cj.status = 'completed'
		),
		recent_hist AS (
			SELECT * FROM hist WHERE checked_at >= NOW() - INTERVAL '7 days'
		),
		latest AS (
			SELECT DISTINCT ON (node_key) node_key, alive, latency_ms, jitter_ms, packet_loss_pct,
			       speed_kbps, upload_speed_kbps, speed_tested, upload_tested,
			       country, ip, traffic_bytes, checked_at
			FROM hist ORDER BY node_key, checked_at DESC
		),
		spd AS (
			SELECT DISTINCT ON (node_key) node_key, speed_kbps
			FROM recent_hist WHERE speed_kbps > 0 ORDER BY node_key, checked_at DESC
		),
		upl AS (
			SELECT DISTINCT ON (node_key) node_key, upload_speed_kbps
			FROM recent_hist WHERE upload_speed_kbps > 0 ORDER BY node_key, checked_at DESC
		),
		ctry AS (
			SELECT DISTINCT ON (node_key) node_key, country
			FROM recent_hist WHERE country <> '' ORDER BY node_key, checked_at DESC
		),
		plat_kv AS (
			SELECT DISTINCT ON (node_key, kv.key) node_key, kv.key AS key, kv.value AS value
			FROM recent_hist CROSS JOIN LATERAL jsonb_each(recent_hist.platforms) AS kv(key, value)
			WHERE recent_hist.platforms IS NOT NULL AND recent_hist.platforms <> '{}'::jsonb
			ORDER BY node_key, kv.key, recent_hist.checked_at DESC
		),
		plat AS (
			SELECT node_key, jsonb_object_agg(key, value) AS platforms
			FROM plat_kv GROUP BY node_key
		)
		SELECT nk.id, nk.name, nk.type, nk.enabled, nk.server, nk.port, nk.config,
		       COALESCE(latest.alive, false),
		       COALESCE(latest.latency_ms, 0),
		       COALESCE(latest.jitter_ms, 0),
		       COALESCE(latest.packet_loss_pct, 0),
		       CASE WHEN COALESCE(latest.speed_tested, false) THEN COALESCE(latest.speed_kbps, 0)
		            WHEN COALESCE(latest.speed_kbps, 0) > 0 THEN latest.speed_kbps
		            ELSE COALESCE(spd.speed_kbps, 0)
		       END,
		       CASE WHEN COALESCE(latest.upload_tested, false) THEN COALESCE(latest.upload_speed_kbps, 0)
		            WHEN COALESCE(latest.upload_speed_kbps, 0) > 0 THEN latest.upload_speed_kbps
		            ELSE COALESCE(upl.upload_speed_kbps, 0)
		       END,
		       CASE WHEN COALESCE(latest.country, '') <> '' THEN latest.country
		            ELSE COALESCE(ctry.country, '')
		       END,
		       COALESCE(latest.ip, ''),
		       COALESCE(plat.platforms, '{}'::jsonb),
		       COALESCE(latest.traffic_bytes, 0),
		       latest.checked_at
		FROM node_keys nk
		LEFT JOIN latest ON latest.node_key = nk.node_key
		LEFT JOIN spd  ON spd.node_key  = nk.node_key
		LEFT JOIN upl  ON upl.node_key  = nk.node_key
		LEFT JOIN ctry ON ctry.node_key = nk.node_key
		LEFT JOIN plat ON plat.node_key = nk.node_key
		ORDER BY nk.name
	`, subscriptionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []Node
	for rows.Next() {
		var n Node
		var platformsJSON []byte
		var checkedAt *time.Time
		if err := rows.Scan(
			&n.NodeID, &n.NodeName, &n.NodeType, &n.Enabled, &n.Server, &n.Port, &n.Config,
			&n.Alive, &n.LatencyMs, &n.JitterMs, &n.PacketLossPct,
			&n.SpeedKbps, &n.UploadSpeedKbps, &n.Country, &n.IP,
			&platformsJSON, &n.TrafficBytes, &checkedAt,
		); err != nil {
			return nil, err
		}
		if len(platformsJSON) > 0 {
			_ = json.Unmarshal(platformsJSON, &n.Platforms)
		}
		if n.Platforms == nil {
			n.Platforms = map[string]PlatformOutcome{}
		}
		n.LastCheckedAt = checkedAt
		out = append(out, n)
	}
	if out == nil {
		out = []Node{}
	}
	return out, rows.Err()
}
