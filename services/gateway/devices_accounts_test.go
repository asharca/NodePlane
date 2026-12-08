package gateway

import (
	"testing"
	"time"
)

func TestParseRouterOSDHCPLeases(t *testing.T) {
	raw := `
   3 D address=192.168.11.86 mac-address=28:7F:CF:C1:5E:CB client-id=1:28:7f:cf:c1:5e:cb status=bound active-address=192.168.11.86 active-mac-address=28:7F:CF:C1:5E:CB host-name=DESKTOP-3OBHFD0 class-id=MSFT 5.0
   1   comment=旁路由 主力机 address=192.168.10.62 mac-address=00:E0:4C:68:90:A5 status=bound active-address=192.168.10.62
   0   comment=macmini address=192.168.11.2 mac-address=D0:11:E5:74:88:09 host-name=renheMac-mini status=bound active-address=192.168.11.2
   9   comment=待机测试 address=192.168.10.220 status=waiting
  10   address=invalid-ip status=bound
`
	leases := parseRouterOSDHCPLeases(raw)
	if len(leases) != 4 {
		t.Fatalf("expected 4 valid leases, got %d: %+v", len(leases), leases)
	}
	if leases[0].IP != "192.168.11.86" || leases[0].Hostname != "DESKTOP-3OBHFD0" || leases[0].Status != "bound" {
		t.Fatalf("unexpected lease[0]: %+v", leases[0])
	}
	if leases[1].IP != "192.168.10.62" || leases[1].RouterComment != "旁路由 主力机" {
		t.Fatalf("unexpected lease[1]: %+v", leases[1])
	}
	if leases[2].IP != "192.168.11.2" || leases[2].RouterComment != "macmini" || leases[2].Hostname != "renheMac-mini" {
		t.Fatalf("unexpected lease[2]: %+v", leases[2])
	}
	if leases[3].IP != "192.168.10.220" || leases[3].Status != "waiting" || leases[3].RouterComment != "待机测试" {
		t.Fatalf("unexpected lease[3]: %+v", leases[3])
	}
}

func TestResolveDisplayNamePriority(t *testing.T) {
	if got := resolveDisplayName(DeviceAlias{
		CustomName:    "我的MacMini",
		RouterComment: "macmini",
		DHCPHostname:  "renheMac-mini",
	}); got != "我的MacMini" {
		t.Fatalf("expected custom_name to win, got %q", got)
	}
	if got := resolveDisplayName(DeviceAlias{
		RouterComment: "旁路由",
		DHCPHostname:  "archlinux",
	}); got != "旁路由" {
		t.Fatalf("expected router_comment to beat dhcp_hostname, got %q", got)
	}
	if got := resolveDisplayName(DeviceAlias{
		DHCPHostname: "DESKTOP-123",
	}); got != "DESKTOP-123" {
		t.Fatalf("expected dhcp_hostname fallback, got %q", got)
	}
}

func TestHysteriaStatsTrackerDeltasAndResets(t *testing.T) {
	tr := newHysteriaStatsTracker()
	t0 := time.Date(2026, 12, 8, 14, 30, 10, 0, time.UTC)

	// First observation: establishes baseline without double-counting, records online count.
	tr.processSample(t0, "dev", map[string]hy2Counters{
		"admin": {Tx: 1000, Rx: 200},
	}, map[string]int{
		"admin": 2,
	})
	if buckets := tr.drainBuckets(); len(buckets) != 0 {
		t.Fatalf("expected 0 buckets on initial baseline, got %d", len(buckets))
	}
	on, _, _ := tr.snapshotOnlineAndStates()
	if on[hy2UserKey{Instance: "dev", Account: "admin"}] != 2 {
		t.Fatalf("expected live online count 2, got %+v", on)
	}

	// Second observation: incremental increase -> download=tx delta, upload=rx delta.
	tr.processSample(t0.Add(30*time.Second), "dev", map[string]hy2Counters{
		"admin": {Tx: 1500, Rx: 350},
	}, map[string]int{
		"admin": 3,
	})
	// Third observation: counter reset (smaller than prev, simulating external ?clear=1).
	tr.processSample(t0.Add(45*time.Second), "dev", map[string]hy2Counters{
		"admin": {Tx: 400, Rx: 100},
	}, map[string]int{
		"admin": 1,
	})

	buckets := tr.drainBuckets()
	if len(buckets) != 1 {
		t.Fatalf("expected 1 minute bucket, got %d", len(buckets))
	}
	if buckets[0].DownloadBytes != 900 || buckets[0].UploadBytes != 250 {
		t.Fatalf("expected download=900 upload=250 (500+400 / 150+100), got %+v", buckets[0])
	}
	if buckets[0].OnlineCount != 3 {
		t.Fatalf("expected max online_count=3, got %d", buckets[0].OnlineCount)
	}
}
