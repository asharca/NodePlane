package checker

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
)

// insertJob creates a minimal completed job row so insertResult's FK is satisfied.
func insertJob(t *testing.T, ctx context.Context, subID, userID string) string {
	t.Helper()
	id := uuid.New().String()
	if _, err := db.Exec(ctx, `
		INSERT INTO check_jobs (id, subscription_id, user_id, sub_url, options_json, status, created_at)
		VALUES ($1,$2,$3,'http://x','{}','completed',$4)
	`, id, subID, userID, time.Now()); err != nil {
		t.Fatalf("insert job: %v", err)
	}
	return id
}

// A node that has never been checked shows blank metrics and a nil last_checked_at.
func TestListNodesNeverChecked(t *testing.T) {
	ctx := context.Background()
	subID := uuid.New().String()
	if _, err := defaultJobStore.replaceNodes(ctx, subID, []map[string]any{
		{"name": "A", "type": "ss", "server": "1.1.1.1", "port": 1111},
	}); err != nil {
		t.Fatalf("replaceNodes: %v", err)
	}

	nodes, err := defaultJobStore.listNodes(ctx, subID)
	if err != nil {
		t.Fatalf("listNodes: %v", err)
	}
	if len(nodes) != 1 {
		t.Fatalf("expected 1 node, got %d", len(nodes))
	}
	n := nodes[0]
	if n.Alive || n.LatencyMs != 0 || n.SpeedKbps != 0 || n.LastCheckedAt != nil {
		t.Fatalf("unchecked node should be blank: %+v", n)
	}
}

// listNodes shows latest-per-node values; checking one node does not change another.
func TestListNodesLatestAndIsolation(t *testing.T) {
	ctx := context.Background()
	subID := uuid.New().String()
	userID := uuid.New().String()
	ids, err := defaultJobStore.replaceNodes(ctx, subID, []map[string]any{
		{"name": "A", "type": "ss", "server": "1.1.1.1", "port": 1111},
		{"name": "B", "type": "ss", "server": "2.2.2.2", "port": 2222},
	})
	if err != nil {
		t.Fatalf("replaceNodes: %v", err)
	}
	proxyA := map[string]any{"name": "A", "type": "ss", "server": "1.1.1.1", "port": 1111}
	proxyB := map[string]any{"name": "B", "type": "ss", "server": "2.2.2.2", "port": 2222}

	// Job 1: both nodes measured fully.
	job1 := insertJob(t, ctx, subID, userID)
	if err := defaultJobStore.insertResult(ctx, job1, ids[0], proxyA, nodeCheckResult{
		NodeName: "A", Alive: true, LatencyMs: 30, SpeedKbps: 500, Country: "US",
		Platforms: map[string]PlatformOutcome{"netflix": {Unlocked: true}},
	}); err != nil {
		t.Fatalf("insert A: %v", err)
	}
	if err := defaultJobStore.insertResult(ctx, job1, ids[1], proxyB, nodeCheckResult{
		NodeName: "B", Alive: true, LatencyMs: 80, SpeedKbps: 200, Country: "JP",
	}); err != nil {
		t.Fatalf("insert B: %v", err)
	}

	// Job 2: alive-only re-check of A (speed 0, no platforms, no country).
	job2 := insertJob(t, ctx, subID, userID)
	if err := defaultJobStore.insertResult(ctx, job2, ids[0], proxyA, nodeCheckResult{
		NodeName: "A", Alive: true, LatencyMs: 25,
	}); err != nil {
		t.Fatalf("insert A2: %v", err)
	}

	nodes, err := defaultJobStore.listNodes(ctx, subID)
	if err != nil {
		t.Fatalf("listNodes: %v", err)
	}
	byName := map[string]Node{}
	for _, n := range nodes {
		byName[n.NodeName] = n
	}
	a, b := byName["A"], byName["B"]

	// A: latency from latest (25), speed/country/platforms inherited from job1.
	if a.LatencyMs != 25 || a.SpeedKbps != 500 || a.Country != "US" {
		t.Fatalf("A latest+inherited wrong: %+v", a)
	}
	if o, ok := a.Platforms["netflix"]; !ok || !o.Unlocked {
		t.Fatalf("A should inherit netflix unlock: %+v", a.Platforms)
	}
	if a.LastCheckedAt == nil {
		t.Fatalf("A should have a last_checked_at")
	}
	// B: untouched by job2 — still job1's values.
	if b.LatencyMs != 80 || b.SpeedKbps != 200 || b.Country != "JP" {
		t.Fatalf("B should be unchanged: %+v", b)
	}
}

// A canceled/failed run can contain rows from workers that observed context
// cancellation as a probe failure. Those partial rows must not replace the
// last trustworthy result from a completed job.
func TestListNodesIgnoresFailedJobResults(t *testing.T) {
	ctx := context.Background()
	subID := uuid.New().String()
	userID := uuid.New().String()
	proxy := map[string]any{"name": "A", "type": "ss", "server": "1.1.1.1", "port": 1111}
	ids, err := defaultJobStore.replaceNodes(ctx, subID, []map[string]any{proxy})
	if err != nil {
		t.Fatalf("replaceNodes: %v", err)
	}

	completedJob := insertJob(t, ctx, subID, userID)
	if err := defaultJobStore.insertResult(ctx, completedJob, ids[0], proxy, nodeCheckResult{
		NodeName: "A", Alive: true, LatencyMs: 42,
	}); err != nil {
		t.Fatalf("insert completed result: %v", err)
	}

	failedJob := insertJob(t, ctx, subID, userID)
	if _, err := db.Exec(ctx, `UPDATE check_jobs SET status='failed' WHERE id=$1`, failedJob); err != nil {
		t.Fatalf("mark failed: %v", err)
	}
	if err := defaultJobStore.insertResult(ctx, failedJob, ids[0], proxy, nodeCheckResult{
		NodeName: "A", Alive: false,
	}); err != nil {
		t.Fatalf("insert failed-job result: %v", err)
	}

	nodes, err := defaultJobStore.listNodes(ctx, subID)
	if err != nil {
		t.Fatalf("listNodes: %v", err)
	}
	if len(nodes) != 1 {
		t.Fatalf("expected 1 node, got %d", len(nodes))
	}
	if !nodes[0].Alive || nodes[0].LatencyMs != 42 {
		t.Fatalf("failed job replaced last completed liveness: %+v", nodes[0])
	}
}

func TestListNodesMatchesNodesWithProtocolDiscriminators(t *testing.T) {
	ctx := context.Background()
	subID := "sub-proto-id-" + uuid.New().String()
	userID := "user-proto-id"

	proxies := []map[string]any{
		{"name": "JP-Relay", "type": "vmess", "server": "relay.example", "port": 443, "uuid": "uuid-jp", "ws-opts": map[string]any{"path": "/jp"}},
		{"name": "US-Relay", "type": "vmess", "server": "relay.example", "port": 443, "uuid": "uuid-us", "ws-opts": map[string]any{"path": "/us"}},
	}
	ids, err := defaultJobStore.replaceNodes(ctx, subID, proxies)
	if err != nil {
		t.Fatalf("replaceNodes: %v", err)
	}

	jobID := insertJob(t, ctx, subID, userID)
	if err := defaultJobStore.insertResult(ctx, jobID, ids[0], proxies[0], nodeCheckResult{
		NodeName: "JP-Relay", Alive: true, LatencyMs: 55, JitterMs: 4, SpeedKbps: 1200, SpeedTested: true, Country: "JP", IP: "1.1.1.1",
		Platforms: map[string]PlatformOutcome{"openai": {Unlocked: true, Status: "Yes"}},
	}); err != nil {
		t.Fatalf("insert JP: %v", err)
	}
	if err := defaultJobStore.insertResult(ctx, jobID, ids[1], proxies[1], nodeCheckResult{
		NodeName: "US-Relay", Alive: true, LatencyMs: 140, JitterMs: 9, SpeedKbps: 2400, SpeedTested: true, Country: "US", IP: "2.2.2.2",
		Platforms: map[string]PlatformOutcome{"gemini": {Unlocked: true, Status: "Yes"}},
	}); err != nil {
		t.Fatalf("insert US: %v", err)
	}

	nodes, err := defaultJobStore.listNodes(ctx, subID)
	if err != nil {
		t.Fatalf("listNodes: %v", err)
	}
	if len(nodes) != 2 {
		t.Fatalf("want 2 nodes, got %d", len(nodes))
	}
	byName := map[string]Node{}
	for _, n := range nodes {
		byName[n.NodeName] = n
	}
	jp := byName["JP-Relay"]
	if !jp.Alive || jp.LatencyMs != 55 || jp.SpeedKbps != 1200 || jp.Country != "JP" || !jp.Platforms["openai"].Unlocked || jp.Platforms["gemini"].Unlocked {
		t.Fatalf("JP-Relay mismatch: %+v", jp)
	}
	us := byName["US-Relay"]
	if !us.Alive || us.LatencyMs != 140 || us.SpeedKbps != 2400 || us.Country != "US" || !us.Platforms["gemini"].Unlocked || us.Platforms["openai"].Unlocked {
		t.Fatalf("US-Relay mismatch: %+v", us)
	}
}
