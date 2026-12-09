// services/checker/checker_test.go
package checker

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"encore.dev/beta/auth"
	"encore.dev/et"
	"github.com/google/uuid"

	authsvc "subs-check-re/services/auth"
)

func withAuth() context.Context {
	et.OverrideAuthInfo(auth.UID("test-user-id"), &authsvc.UserClaims{UserID: "test-user-id", Role: "admin"})
	return context.Background()
}

func TestTriggerCheckMissingSubscription(t *testing.T) {
	ctx := withAuth()
	_, err := TriggerCheck(ctx, "nonexistent-sub-id", nil)
	if err == nil {
		t.Error("expected error for missing subscription")
	}
}

func TestTriggerCheckJobMarksURLlessNodeGroup(t *testing.T) {
	userID := "manual-check-user-" + uuid.New().String()
	subID := "manual-check-sub-" + uuid.New().String()
	jobID, err := triggerCheckJob(context.Background(), subID, userID, "", "", "", defaultCheckOptions(), ` [] `)
	if err != nil {
		t.Fatalf("create check job: %v", err)
	}

	var nodeIDsJSON string
	var subURL string
	if err := db.QueryRow(context.Background(), `
		SELECT COALESCE(sub_url, ''), COALESCE(node_ids::text, '') FROM check_jobs WHERE id=$1
	`, jobID).Scan(&subURL, &nodeIDsJSON); err != nil {
		t.Fatalf("read check job: %v", err)
	}
	if subURL != "" || !isManualNodeJob(nodeIDsJSON) {
		t.Fatalf("expected URL-less manual-node marker, got url=%q node_ids=%q", subURL, nodeIDsJSON)
	}

	var decoded []string
	if err := json.Unmarshal([]byte(nodeIDsJSON), &decoded); err != nil || len(decoded) != 0 {
		t.Fatalf("invalid marker JSON %q: %v", nodeIDsJSON, err)
	}
}

func TestGetResultsNoJobs(t *testing.T) {
	ctx := withAuth()
	_, err := GetResults(ctx, "nonexistent-sub-id", nil)
	if err == nil {
		t.Error("expected error when no jobs exist")
	}
}

func TestListJobsEmpty(t *testing.T) {
	ctx := withAuth()
	resp, err := ListJobs(ctx, "nonexistent-sub-id", &ListJobsParams{Limit: 20, Offset: 0})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(resp.Jobs) != 0 {
		t.Errorf("expected 0 jobs, got %d", len(resp.Jobs))
	}
}

func TestExportAllMissingToken(t *testing.T) {
	req := httptest.NewRequest("GET", "/export/all", nil)
	w := httptest.NewRecorder()
	ExportAll(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Errorf("expected 401, got %d", w.Code)
	}
}

func TestGetResultsWithJobIDNotFound(t *testing.T) {
	ctx := withAuth()
	_, err := GetResults(ctx, "nonexistent-sub-id", &GetResultsParams{JobID: "nonexistent-job"})
	if err == nil {
		t.Error("expected error for nonexistent job")
	}
}

func TestParseProxies(t *testing.T) {
	// Clash YAML format
	yaml := []byte(`
proxies:
  - name: "test-node"
    type: ss
    server: 1.2.3.4
    port: 8388
    cipher: chacha20-ietf-poly1305
    password: "testpass"
`)
	proxies, err := parseProxies(yaml)
	if err != nil {
		t.Fatalf("parseProxies failed: %v", err)
	}
	if len(proxies) != 1 {
		t.Errorf("expected 1 proxy, got %d", len(proxies))
	}
	if proxies[0]["name"] != "test-node" {
		t.Errorf("expected name 'test-node', got %v", proxies[0]["name"])
	}
}

func TestDefaultCheckOptionsHasAllPlatforms(t *testing.T) {
	opts := defaultCheckOptions()
	if !opts.SpeedTest {
		t.Error("expected SpeedTest=true by default")
	}
	wantPlatforms := []string{"openai", "claude", "gemini", "netflix", "youtube", "disney", "tiktok"}
	for _, p := range wantPlatforms {
		found := false
		for _, m := range opts.MediaApps {
			if m == p {
				found = true
				break
			}
		}
		if !found {
			t.Errorf("expected platform %q in default MediaApps", p)
		}
	}
}

func TestOneActiveJobPerSubscriptionConstraint(t *testing.T) {
	ctx := context.Background()
	subID := "constraint-sub-" + uuid.New().String()

	insert := func(id, status string) error {
		_, err := db.Exec(ctx, `
			INSERT INTO check_jobs (id, subscription_id, user_id, sub_url, status, created_at)
			VALUES ($1, $2, 'test-user-id', 'http://example.test/sub', $3, NOW())
		`, id, subID, status)
		return err
	}

	if err := insert(uuid.New().String(), "queued"); err != nil {
		t.Fatalf("first active job insert failed: %v", err)
	}
	if err := insert(uuid.New().String(), "running"); err == nil {
		t.Error("expected unique violation for second active job on same subscription")
	}
	if err := insert(uuid.New().String(), "completed"); err != nil {
		t.Errorf("completed job should not conflict: %v", err)
	}
}

func TestRecoverOrphanedJobs(t *testing.T) {
	ctx := context.Background()
	mkJob := func(status string) string {
		id := uuid.New().String()
		if _, err := db.Exec(ctx, `
			INSERT INTO check_jobs (id, subscription_id, user_id, sub_url, status, created_at)
			VALUES ($1, $2, 'test-user-id', 'http://example.test/sub', $3, NOW())
		`, id, "orphan-sub-"+uuid.New().String(), status); err != nil {
			t.Fatalf("insert: %v", err)
		}
		return id
	}
	runningID := mkJob("running")
	queuedID := mkJob("queued")
	completedID := mkJob("completed")

	if _, err := recoverOrphanedJobs(ctx); err != nil {
		t.Fatalf("recoverOrphanedJobs: %v", err)
	}

	assertStatus := func(id, want string) {
		var got string
		if err := db.QueryRow(ctx, `SELECT status FROM check_jobs WHERE id=$1`, id).Scan(&got); err != nil {
			t.Fatalf("query: %v", err)
		}
		if got != want {
			t.Errorf("job %s: want status %q, got %q", id, want, got)
		}
	}
	assertStatus(runningID, "failed")
	assertStatus(queuedID, "failed")
	assertStatus(completedID, "completed")
}

func TestCountingTransport(t *testing.T) {
	body := "hello world" // 11 bytes
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(body))
	}))
	defer srv.Close()

	ct := &countingTransport{base: http.DefaultTransport}
	client := &http.Client{Transport: ct}
	resp, err := client.Get(srv.URL)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	io.ReadAll(resp.Body)
	resp.Body.Close()

	got := atomic.LoadInt64(&ct.bytes)
	if got != int64(len(body)) {
		t.Errorf("want %d bytes, got %d", len(body), got)
	}
}

func TestMeasureSpeedPartialDownload(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(make([]byte, 512))
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		time.Sleep(60 * time.Second)
	}))
	defer srv.Close()

	ctx := context.Background()
	speed := measureSpeedWithTimeout(ctx, http.DefaultTransport, srv.URL, 300*time.Millisecond)
	if speed == 0 {
		t.Error("expected non-zero speed for partial download")
	}
}

func TestApplyOptionDefaults_PreservesExplicitAliveOnly(t *testing.T) {
	// Explicit empty media + no speed = alive-only. Must NOT be reset to full.
	o := CheckOptions{SpeedTest: false, UploadSpeedTest: false, MediaApps: []string{}}
	applyOptionDefaults(&o)
	if o.SpeedTest || len(o.MediaApps) != 0 {
		t.Errorf("alive-only must be preserved, got %+v", o)
	}
}

func TestApplyOptionDefaults_DefaultsNilMedia(t *testing.T) {
	// Omitted media (nil) defaults to the built-in platform list.
	o := CheckOptions{SpeedTest: true, MediaApps: nil}
	applyOptionDefaults(&o)
	if len(o.MediaApps) == 0 {
		t.Error("nil media must default to built-in list")
	}
}
