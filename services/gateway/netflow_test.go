package gateway

import (
	"encoding/binary"
	"net/netip"
	"testing"
	"time"
)

func buildV9Packet(sourceID uint32, flowSets ...struct {
	id   uint16
	body []byte
}) []byte {
	pkt := make([]byte, 20)
	binary.BigEndian.PutUint16(pkt[0:2], 9)
	binary.BigEndian.PutUint16(pkt[2:4], uint16(len(flowSets)))
	binary.BigEndian.PutUint32(pkt[4:8], 1000)
	binary.BigEndian.PutUint32(pkt[8:12], 1796886400)
	binary.BigEndian.PutUint32(pkt[12:16], 1)
	binary.BigEndian.PutUint32(pkt[16:20], sourceID)

	for _, fs := range flowSets {
		hdr := make([]byte, 4)
		binary.BigEndian.PutUint16(hdr[0:2], fs.id)
		binary.BigEndian.PutUint16(hdr[2:4], uint16(4+len(fs.body)))
		pkt = append(pkt, hdr...)
		pkt = append(pkt, fs.body...)
	}
	return pkt
}

func buildIPFIXPacket(obsDomain uint32, sets ...struct {
	id   uint16
	body []byte
}) []byte {
	pkt := make([]byte, 16)
	binary.BigEndian.PutUint16(pkt[0:2], 10)
	binary.BigEndian.PutUint32(pkt[4:8], 1796886400)
	binary.BigEndian.PutUint32(pkt[8:12], 1)
	binary.BigEndian.PutUint32(pkt[12:16], obsDomain)

	for _, s := range sets {
		hdr := make([]byte, 4)
		binary.BigEndian.PutUint16(hdr[0:2], s.id)
		binary.BigEndian.PutUint16(hdr[2:4], uint16(4+len(s.body)))
		pkt = append(pkt, hdr...)
		pkt = append(pkt, s.body...)
	}
	binary.BigEndian.PutUint16(pkt[2:4], uint16(len(pkt)))
	return pkt
}

func TestNetflowV9TemplateAndDataDecoding(t *testing.T) {
	dec := newNetflowDecoder()

	// Data before template should be dropped cleanly.
	preData := make([]byte, 20)
	copy(preData[0:4], []byte{192, 168, 10, 55})
	copy(preData[4:8], []byte{113, 240, 76, 246})
	binary.BigEndian.PutUint32(preData[8:12], 1024)
	binary.BigEndian.PutUint32(preData[12:16], 5)
	binary.BigEndian.PutUint16(preData[16:18], 17)
	binary.BigEndian.PutUint16(preData[18:20], 6)

	recs, tpls, dropped := dec.decodePacket("172.16.1.2", buildV9Packet(1, struct {
		id   uint16
		body []byte
	}{id: 256, body: preData}))
	if len(recs) != 0 || tpls != 0 || dropped != 1 {
		t.Fatalf("expected dropped=1 before template, got recs=%d tpls=%d dropped=%d", len(recs), tpls, dropped)
	}

	// Build v9 template 256: SrcIP(8,4), DstIP(12,4), InBytes(1,4), InPkts(2,4), InputIface(10,2), OutputIface(14,2)
	tplBody := make([]byte, 4+6*4)
	binary.BigEndian.PutUint16(tplBody[0:2], 256)
	binary.BigEndian.PutUint16(tplBody[2:4], 6)
	fields := [][2]uint16{{8, 4}, {12, 4}, {1, 4}, {2, 4}, {10, 2}, {14, 2}}
	for i, f := range fields {
		binary.BigEndian.PutUint16(tplBody[4+i*4:6+i*4], f[0])
		binary.BigEndian.PutUint16(tplBody[6+i*4:8+i*4], f[1])
	}

	// Two data records + 2 bytes trailing padding.
	rec1 := make([]byte, 20)
	copy(rec1[0:4], []byte{192, 168, 10, 55})
	copy(rec1[4:8], []byte{113, 240, 76, 246})
	binary.BigEndian.PutUint32(rec1[8:12], 4096)
	binary.BigEndian.PutUint32(rec1[12:16], 10)
	binary.BigEndian.PutUint16(rec1[16:18], 17)
	binary.BigEndian.PutUint16(rec1[18:20], 13)

	rec2 := make([]byte, 20)
	copy(rec2[0:4], []byte{113, 240, 76, 246})
	copy(rec2[4:8], []byte{192, 168, 10, 55})
	binary.BigEndian.PutUint32(rec2[8:12], 65536)
	binary.BigEndian.PutUint32(rec2[12:16], 50)
	binary.BigEndian.PutUint16(rec2[16:18], 13)
	binary.BigEndian.PutUint16(rec2[18:20], 17)

	dataBody := append(append([]byte{}, rec1...), rec2...)
	dataBody = append(dataBody, 0x00, 0x00) // padding

	pkt := buildV9Packet(1,
		struct {
			id   uint16
			body []byte
		}{id: 0, body: tplBody},
		struct {
			id   uint16
			body []byte
		}{id: 256, body: dataBody},
	)

	recs, tpls, dropped = dec.decodePacket("172.16.1.2", pkt)
	if tpls != 1 || dropped != 0 || len(recs) != 2 {
		t.Fatalf("expected 1 template and 2 records, got tpls=%d recs=%d dropped=%d", tpls, len(recs), dropped)
	}
	if recs[0].SrcIP != netip.MustParseAddr("192.168.10.55") || recs[0].InBytes != 4096 || recs[0].InputIface != 17 || recs[0].OutputIface != 13 {
		t.Fatalf("unexpected first record: %+v", recs[0])
	}
	if recs[1].DstIP != netip.MustParseAddr("192.168.10.55") || recs[1].InBytes != 65536 || recs[1].Packets != 50 {
		t.Fatalf("unexpected second record: %+v", recs[1])
	}
}

func TestIPFIXTemplateWithEnterpriseFieldAndWithdrawal(t *testing.T) {
	dec := newNetflowDecoder()

	// IPFIX template 300: SrcIP(8,4), DstIP(12,4), Enterprise(0x8000|1, 4, ent=14988), InBytes(1,8), InputIface(10,4), OutputIface(14,4)
	tplBody := make([]byte, 4)
	binary.BigEndian.PutUint16(tplBody[0:2], 300)
	binary.BigEndian.PutUint16(tplBody[2:4], 6)
	appendField := func(tid, flen uint16, ent uint32) {
		b := make([]byte, 4)
		binary.BigEndian.PutUint16(b[0:2], tid)
		binary.BigEndian.PutUint16(b[2:4], flen)
		tplBody = append(tplBody, b...)
		if tid&0x8000 != 0 {
			eb := make([]byte, 4)
			binary.BigEndian.PutUint32(eb, ent)
			tplBody = append(tplBody, eb...)
		}
	}
	appendField(8, 4, 0)
	appendField(12, 4, 0)
	appendField(0x8001, 4, 14988) // enterprise field with ID 1 must NOT overwrite standard IN_BYTES
	appendField(1, 8, 0)
	appendField(10, 4, 0)
	appendField(14, 4, 0)

	data := make([]byte, 28)
	copy(data[0:4], []byte{192, 168, 11, 72})
	copy(data[4:8], []byte{223, 5, 5, 5})
	binary.BigEndian.PutUint32(data[8:12], 999999) // enterprise value
	binary.BigEndian.PutUint64(data[12:20], 123456)
	binary.BigEndian.PutUint32(data[20:24], 17)
	binary.BigEndian.PutUint32(data[24:28], 13)

	pkt := buildIPFIXPacket(42,
		struct {
			id   uint16
			body []byte
		}{id: 2, body: tplBody},
		struct {
			id   uint16
			body []byte
		}{id: 300, body: data},
	)

	recs, tpls, dropped := dec.decodePacket("172.16.1.2", pkt)
	if tpls != 1 || dropped != 0 || len(recs) != 1 {
		t.Fatalf("expected 1 template and 1 record, got tpls=%d recs=%d dropped=%d", tpls, len(recs), dropped)
	}
	if recs[0].InBytes != 123456 || recs[0].SrcIP != netip.MustParseAddr("192.168.11.72") {
		t.Fatalf("unexpected IPFIX record: %+v", recs[0])
	}

	// Template withdrawal (fieldCount = 0).
	withdraw := make([]byte, 4)
	binary.BigEndian.PutUint16(withdraw[0:2], 300)
	binary.BigEndian.PutUint16(withdraw[2:4], 0)
	_, _, dropped = dec.decodePacket("172.16.1.2", buildIPFIXPacket(42,
		struct {
			id   uint16
			body []byte
		}{id: 2, body: withdraw},
		struct {
			id   uint16
			body []byte
		}{id: 300, body: data},
	))
	if dropped != 1 {
		t.Fatalf("expected dropped=1 after template withdrawal, got %d", dropped)
	}
}

func TestNetflowFilteringAndDNSResolution(t *testing.T) {
	t.Setenv("NETFLOW_EXCLUDE_IFINDEXES", "23,24,25")
	t.Setenv("NETFLOW_SITE_MAP", "192.168.10.0/23=贵阳,192.168.20.0/23=贵阳")

	resolver := newDNSIPResolver()
	exp := time.Now().UTC().Add(30 * time.Minute)
	resolver.Record("192.168.10.55", "113.240.76.246", "aegis.qq.com", exp)
	resolver.Record("", "114.114.114.114", "dns.example.cn", exp)

	col := newNetflowCollector(resolver)
	now := time.Date(2026, 12, 10, 7, 20, 15, 0, time.UTC)

	// 1. FakeIP destination -> skipped
	col.processRecord(now, "172.16.1.2", netflowRecord{
		SrcIP: netip.MustParseAddr("192.168.10.55"), DstIP: netip.MustParseAddr("198.18.0.5"),
		InBytes: 5000, InputIface: 17, OutputIface: 23,
	})
	// 2. Excluded WireGuard interface (23) -> skipped
	col.processRecord(now, "172.16.1.2", netflowRecord{
		SrcIP: netip.MustParseAddr("192.168.10.55"), DstIP: netip.MustParseAddr("104.18.2.2"),
		InBytes: 5000, InputIface: 17, OutputIface: 23,
	})
	// 3. Private remote IP (Zunyi server 10.0.10.2) -> skipped
	col.processRecord(now, "172.16.1.2", netflowRecord{
		SrcIP: netip.MustParseAddr("192.168.10.55"), DstIP: netip.MustParseAddr("10.0.10.2"),
		InBytes: 5000, InputIface: 17, OutputIface: 22,
	})
	// 4. Gateway .1 router IP -> skipped
	col.processRecord(now, "172.16.1.2", netflowRecord{
		SrcIP: netip.MustParseAddr("192.168.10.1"), DstIP: netip.MustParseAddr("223.5.5.5"),
		InBytes: 5000, InputIface: 17, OutputIface: 13,
	})
	// 5. Valid upload flow with per-client DNS match
	col.processRecord(now, "172.16.1.2", netflowRecord{
		SrcIP: netip.MustParseAddr("192.168.10.55"), DstIP: netip.MustParseAddr("113.240.76.246"),
		InBytes: 1200, Packets: 3, InputIface: 17, OutputIface: 13,
	})
	// 6. Valid download flow with per-client DNS match
	col.processRecord(now, "172.16.1.2", netflowRecord{
		SrcIP: netip.MustParseAddr("113.240.76.246"), DstIP: netip.MustParseAddr("192.168.10.55"),
		InBytes: 48000, Packets: 40, InputIface: 13, OutputIface: 17,
	})
	// 7. Valid download flow with global DNS match
	col.processRecord(now, "172.16.1.2", netflowRecord{
		SrcIP: netip.MustParseAddr("114.114.114.114"), DstIP: netip.MustParseAddr("192.168.11.72"),
		InBytes: 3000, Packets: 4, InputIface: 13, OutputIface: 17,
	})
	// 8. Valid download flow with no DNS match -> falls back to remote IP
	col.processRecord(now, "172.16.1.2", netflowRecord{
		SrcIP: netip.MustParseAddr("183.2.172.42"), DstIP: netip.MustParseAddr("192.168.11.72"),
		InBytes: 9000, Packets: 8, InputIface: 13, OutputIface: 17,
	})

	buf := col.drainBuffer()
	if len(buf) != 3 {
		t.Fatalf("expected 3 aggregated buckets, got %d: %+v", len(buf), buf)
	}

	bTS := now.Truncate(time.Minute)
	k1 := netflowBucketKey{bucketTS: bTS, sourceIP: "192.168.10.55", host: "aegis.qq.com", site: "贵阳"}
	if v := buf[k1]; v == nil || v.uploadBytes != 1200 || v.downloadBytes != 48000 || v.flowHits != 2 {
		t.Fatalf("unexpected bucket for aegis.qq.com: %+v", v)
	}
	k2 := netflowBucketKey{bucketTS: bTS, sourceIP: "192.168.11.72", host: "dns.example.cn", site: "贵阳"}
	if v := buf[k2]; v == nil || v.downloadBytes != 3000 {
		t.Fatalf("unexpected bucket for global DNS match: %+v", v)
	}
	k3 := netflowBucketKey{bucketTS: bTS, sourceIP: "192.168.11.72", host: "183.2.172.42", site: "贵阳"}
	if v := buf[k3]; v == nil || v.downloadBytes != 9000 {
		t.Fatalf("unexpected bucket for raw IP fallback: %+v", v)
	}
}

func TestParseRouterOSExcludedWGIfIndexes(t *testing.T) {
	terse := `
20 R  comment=Dedicated-200M name=vlan214-Dedicated_200M type=vlan
21 R  comment=WG-W2 Zunyi via pppoe-wan2 name=wg-zunyi-wan2 type=wg
22 R  comment=WG-W2 Zunyi via pppoe-wan3 name=wg-zunyi-wan3 type=wg
23 R  comment=WG-W2 Zunyi via pppoe-wan4 name=wg-zunyi-wan4 type=wg
`
	oid := `
20 R  name=.1.3.6.1.2.1.2.2.1.2.21
21 R  name=.1.3.6.1.2.1.2.2.1.2.23
22 R  name=.1.3.6.1.2.1.2.2.1.2.24
23 R  name=.1.3.6.1.2.1.2.2.1.2.25
`
	got := parseRouterOSExcludedWGIfIndexes(terse, oid)
	if len(got) != 3 || !got[23] || !got[24] || !got[25] {
		t.Fatalf("expected {23,24,25}, got %+v", got)
	}
}

func TestNetFlowMergesWithSmartDNSAndLANActorDetail(t *testing.T) {
	if db == nil {
		t.Skip("no DB available")
	}
	ctx := withGatewayAdminAuth("admin-netflow-test")
	testIP := "192.168.10.246"

	_, _ = db.Exec(ctx, `DELETE FROM lan_netflow_host_minute_stats WHERE source_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM lan_dns_host_minute_stats WHERE client_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM traffic_minute_stats WHERE source_ip = $1`, testIP)
	_, _ = db.Exec(ctx, `DELETE FROM gateway_device_aliases WHERE ip = $1`, testIP)
	defer func() {
		_, _ = db.Exec(ctx, `DELETE FROM lan_netflow_host_minute_stats WHERE source_ip = $1`, testIP)
		_, _ = db.Exec(ctx, `DELETE FROM lan_dns_host_minute_stats WHERE client_ip = $1`, testIP)
		_, _ = db.Exec(ctx, `DELETE FROM gateway_device_aliases WHERE ip = $1`, testIP)
	}()

	nowBucket := time.Now().UTC().Truncate(time.Minute)

	// Flush NetFlow buckets via collector.
	col := newNetflowCollector(newDNSIPResolver())
	col.resolver.Record(testIP, "113.240.76.246", "www.douyin.com", nowBucket.Add(time.Hour))
	col.resolver.Record(testIP, "220.181.38.148", "dingtalk.com", nowBucket.Add(time.Hour))
	col.processRecord(nowBucket, "172.16.1.2", netflowRecord{
		SrcIP: netip.MustParseAddr("113.240.76.246"), DstIP: netip.MustParseAddr(testIP),
		InBytes: 5_000_000, Packets: 3000, InputIface: 13, OutputIface: 17,
	})
	col.processRecord(nowBucket, "172.16.1.2", netflowRecord{
		SrcIP: netip.MustParseAddr("220.181.38.148"), DstIP: netip.MustParseAddr(testIP),
		InBytes: 1_000_000, Packets: 800, InputIface: 13, OutputIface: 17,
	})
	if err := col.flush(ctx); err != nil {
		t.Fatalf("netflow flush failed: %v", err)
	}

	// Seed matching SmartDNS hits for www.douyin.com + an extra DNS-only domain.
	if _, err := db.Exec(ctx, `
		INSERT INTO lan_dns_host_minute_stats (bucket_ts, client_ip, host, domain_group, hits)
		VALUES
			($1, $2, 'www.douyin.com', 'gui-direct', 25),
			($1, $2, 'static.example.cn', 'gui-direct', 1)
	`, nowBucket, testIP); err != nil {
		t.Fatalf("seed lan_dns_host_minute_stats: %v", err)
	}

	t.Setenv("HYSTERIA_ACTIVITY_ENDPOINTS", "")
	t.Setenv("SMARTDNS_ACTIVITY_ENDPOINT", "")

	actorsResp, err := ListTrafficActors(ctx, &ListTrafficActorsParams{Range: "24h", Kind: "lan_device", Search: testIP})
	if err != nil {
		t.Fatalf("ListTrafficActors failed: %v", err)
	}
	if len(actorsResp.Actors) != 1 || actorsResp.Actors[0].RangeBytes != 6_000_000 {
		t.Fatalf("expected actor RangeBytes=6000000, got %+v", actorsResp.Actors)
	}

	detail, err := GetTrafficActorDetail(ctx, "lan_device", testIP, &ActorDetailParams{Range: "24h"})
	if err != nil {
		t.Fatalf("GetTrafficActorDetail failed: %v", err)
	}
	if detail.Actor.RangeBytes != 6_000_000 {
		t.Fatalf("expected detail RangeBytes=6000000, got %d", detail.Actor.RangeBytes)
	}
	if len(detail.TopSites) == 0 || detail.TopSites[0].Host != "www.douyin.com" ||
		detail.TopSites[0].TotalBytes != 5_000_000 || detail.TopSites[0].Hits != 25 {
		t.Fatalf("expected merged NetFlow bytes + SmartDNS hits on top site, got %+v", detail.TopSites)
	}
	if len(detail.Categories) == 0 || detail.Categories[0].Category != "影音" || detail.Categories[0].Bytes != 5_000_000 {
		t.Fatalf("expected byte-weighted category 影音, got %+v", detail.Categories)
	}

	var hmBytes int64
	for _, b := range detail.HourlyHeatmap {
		hmBytes += b.Bytes
	}
	if hmBytes != 6_000_000 {
		t.Fatalf("expected heatmap total bytes=6000000, got %d", hmBytes)
	}
}

func TestIPFIXPostNATDownloadAndHairpinFiltering(t *testing.T) {
	t.Setenv("NETFLOW_EXCLUDE_IFINDEXES", "23,24,25")
	t.Setenv("NETFLOW_SITE_MAP", "192.168.10.0/23=贵阳,192.168.20.0/23=贵阳")

	resolver := newDNSIPResolver()
	now := time.Date(2026, 12, 10, 7, 30, 15, 0, time.UTC)
	resolver.Record("192.168.10.126", "112.65.193.167", "cdn.example.cn", time.Now().UTC().Add(30*time.Minute))

	col := newNetflowCollector(resolver)

	// IPFIX template 310:
	// SrcIP(8,4), DstIP(12,4), PostNATSrcIP(225,4), PostNATDstIP(226,4),
	// InBytes(1,8), InPkts(2,8), InputIface(10,4), OutputIface(14,4) -> 40 bytes/record.
	fields := [][2]uint16{{8, 4}, {12, 4}, {225, 4}, {226, 4}, {1, 8}, {2, 8}, {10, 4}, {14, 4}}
	tplBody := make([]byte, 4+len(fields)*4)
	binary.BigEndian.PutUint16(tplBody[0:2], 310)
	binary.BigEndian.PutUint16(tplBody[2:4], uint16(len(fields)))
	for i, f := range fields {
		binary.BigEndian.PutUint16(tplBody[4+i*4:6+i*4], f[0])
		binary.BigEndian.PutUint16(tplBody[6+i*4:8+i*4], f[1])
	}

	makeRec := func(src, dst, postSrc, postDst [4]byte, inBytes, pkts uint64, inIf, outIf uint32) []byte {
		r := make([]byte, 40)
		copy(r[0:4], src[:])
		copy(r[4:8], dst[:])
		copy(r[8:12], postSrc[:])
		copy(r[12:16], postDst[:])
		binary.BigEndian.PutUint64(r[16:24], inBytes)
		binary.BigEndian.PutUint64(r[24:32], pkts)
		binary.BigEndian.PutUint32(r[32:36], inIf)
		binary.BigEndian.PutUint32(r[36:40], outIf)
		return r
	}

	var dataBody []byte
	// 1. LAN -> WAN masqueraded upload
	dataBody = append(dataBody, makeRec(
		[4]byte{192, 168, 10, 126}, [4]byte{112, 65, 193, 167},
		[4]byte{10, 80, 20, 182}, [4]byte{112, 65, 193, 167},
		2048, 12, 17, 20,
	)...)
	// 2. WAN -> LAN NAT-returned download (DstIP is WAN IP, PostNATDstIP is LAN client IP)
	dataBody = append(dataBody, makeRec(
		[4]byte{112, 65, 193, 167}, [4]byte{10, 80, 20, 182},
		[4]byte{112, 65, 193, 167}, [4]byte{192, 168, 10, 126},
		65536, 48, 20, 17,
	)...)
	// 3. Hairpin NAT LAN -> WAN_IP -> LAN -> skipped
	dataBody = append(dataBody, makeRec(
		[4]byte{192, 168, 10, 126}, [4]byte{221, 13, 23, 50},
		[4]byte{192, 168, 10, 1}, [4]byte{192, 168, 10, 10},
		4096, 6, 17, 17,
	)...)
	// 4. WireGuard download (in_if=23) -> dropped by NETFLOW_EXCLUDE_IFINDEXES
	dataBody = append(dataBody, makeRec(
		[4]byte{104, 21, 45, 75}, [4]byte{192, 168, 11, 2},
		[4]byte{104, 21, 45, 75}, [4]byte{192, 168, 11, 2},
		9000, 9, 23, 17,
	)...)

	pkt := buildIPFIXPacket(1,
		struct {
			id   uint16
			body []byte
		}{id: 2, body: tplBody},
		struct {
			id   uint16
			body []byte
		}{id: 310, body: dataBody},
	)
	col.handlePacket(now, "172.16.1.2", pkt)

	col.mu.Lock()
	dropIf := col.droppedExcludedIface
	upTotal := col.upBytesAccepted
	downTotal := col.downBytesAccepted
	col.mu.Unlock()

	if dropIf != 1 {
		t.Fatalf("expected droppedExcludedIface=1, got %d", dropIf)
	}
	if upTotal != 2048 || downTotal != 65536 {
		t.Fatalf("expected up=2048 down=65536, got up=%d down=%d", upTotal, downTotal)
	}

	buf := col.drainBuffer()
	if len(buf) != 1 {
		t.Fatalf("expected 1 aggregated bucket, got %d: %+v", len(buf), buf)
	}
	k := netflowBucketKey{
		bucketTS: now.Truncate(time.Minute),
		sourceIP: "192.168.10.126",
		host:     "cdn.example.cn",
		site:     "贵阳",
	}
	v := buf[k]
	if v == nil || v.uploadBytes != 2048 || v.downloadBytes != 65536 || v.flowHits != 2 || v.packets != 60 {
		t.Fatalf("unexpected aggregated bucket for %+v: %+v", k, v)
	}
}

func TestPerExporterIfaceAndZunyiClientExclusion(t *testing.T) {
	t.Setenv("NETFLOW_LAN_CIDRS", "192.168.10.0/23,10.0.1.0/24,10.0.10.0/24")
	t.Setenv("NETFLOW_EXCLUDE_IFINDEXES", "172.16.1.2:23,172.16.1.2:24")
	t.Setenv("NETFLOW_EXCLUDE_CLIENT_IPS", "10.0.10.2,10.0.10.4")
	t.Setenv("NETFLOW_SITE_MAP", "192.168.10.0/23=贵阳,10.0.1.0/24=遵义,10.0.10.0/24=遵义")

	resolver := newDNSIPResolver()
	now := time.Date(2026, 12, 10, 7, 45, 0, 0, time.UTC)
	resolver.Record("10.0.1.50", "110.242.68.66", "www.baidu.com", time.Now().UTC().Add(30*time.Minute))

	col := newNetflowCollector(resolver)

	// 1. Guiyang exporter with ifIndex 23 -> dropped
	col.processRecord(now, "172.16.1.2", netflowRecord{
		SrcIP: netip.MustParseAddr("192.168.10.55"), DstIP: netip.MustParseAddr("110.242.68.66"),
		InBytes: 1000, InputIface: 17, OutputIface: 23,
	})
	// 2. Zunyi exporter (10.0.10.1) with ifIndex 23 -> NOT excluded for Zunyi
	col.processRecord(now, "10.0.10.1", netflowRecord{
		SrcIP: netip.MustParseAddr("10.0.1.50"), DstIP: netip.MustParseAddr("110.242.68.66"),
		InBytes: 4096, Packets: 5, InputIface: 16, OutputIface: 23,
	})
	// 3. Zunyi exporter NAT-return download (IE 226) for 10.0.1.50
	col.processRecord(now, "10.0.10.1", netflowRecord{
		SrcIP: netip.MustParseAddr("110.242.68.66"), DstIP: netip.MustParseAddr("218.201.210.211"),
		PostNATDstIP: netip.MustParseAddr("10.0.1.50"),
		InBytes:      32768, Packets: 24, InputIface: 3, OutputIface: 16,
	})
	// 4. Excluded gateway/server client IPs (10.0.10.2 and 10.0.10.4) -> dropped
	col.processRecord(now, "10.0.10.1", netflowRecord{
		SrcIP: netip.MustParseAddr("10.0.10.4"), DstIP: netip.MustParseAddr("104.129.54.183"),
		InBytes: 50000, InputIface: 17, OutputIface: 2,
	})
	col.processRecord(now, "10.0.10.1", netflowRecord{
		SrcIP: netip.MustParseAddr("10.0.10.2"), DstIP: netip.MustParseAddr("120.79.1.1"),
		InBytes: 50000, InputIface: 17, OutputIface: 3,
	})

	buf := col.drainBuffer()
	if len(buf) != 1 {
		t.Fatalf("expected exactly 1 bucket for 10.0.1.50, got %d: %+v", len(buf), buf)
	}
	k := netflowBucketKey{
		bucketTS: now.Truncate(time.Minute),
		sourceIP: "10.0.1.50",
		host:     "www.baidu.com",
		site:     "遵义",
	}
	v := buf[k]
	if v == nil || v.uploadBytes != 4096 || v.downloadBytes != 32768 || v.flowHits != 2 {
		t.Fatalf("unexpected Zunyi bucket %+v: %+v", k, v)
	}
	col.mu.Lock()
	dropIf := col.droppedExcludedIface
	col.mu.Unlock()
	if dropIf != 1 {
		t.Fatalf("expected droppedExcludedIface=1 (only Guiyang exporter), got %d", dropIf)
	}
}

func TestDomesticVsOverseasSplitQueriesAndActorDetail(t *testing.T) {
	if db == nil {
		t.Skip("no DB available")
	}
	ctx := withGatewayAdminAuth("admin-route-split-test")
	ip1 := "10.0.1.247"
	cleanup := func() {
		_, _ = db.Exec(ctx, `DELETE FROM lan_netflow_host_minute_stats WHERE source_ip = $1`, ip1)
		_, _ = db.Exec(ctx, `DELETE FROM traffic_minute_stats WHERE source_ip = $1`, ip1)
		_, _ = db.Exec(ctx, `DELETE FROM lan_dns_host_minute_stats WHERE client_ip = $1`, ip1)
	}
	cleanup()
	defer cleanup()

	nowBucket := time.Now().UTC().Truncate(time.Minute)

	// Overseas Mihomo traffic (claude.ai + mixed host github.com)
	if _, err := db.Exec(ctx, `
		INSERT INTO traffic_minute_stats (bucket_ts, host, rule_group, outbound, process, source_ip, upload_bytes, download_bytes, conn_hits)
		VALUES
			($1, 'claude.ai', 'Claude', '住宅IP', '', $2, 1000, 9000, 10),
			($1, 'github.com', '开发', '香港-1', '', $2, 500, 1500, 4)
	`, nowBucket, ip1); err != nil {
		t.Fatalf("insert traffic_minute_stats: %v", err)
	}

	// Domestic ROS NetFlow traffic (www.baidu.com + mixed host github.com)
	if _, err := db.Exec(ctx, `
		INSERT INTO lan_netflow_host_minute_stats (bucket_ts, source_ip, host, upload_bytes, download_bytes, packets, flow_hits, site)
		VALUES
			($1, $2, 'www.baidu.com', 2000, 18000, 30, 8, '遵义'),
			($1, $2, 'github.com', 100, 900, 5, 2, '遵义')
	`, nowBucket, ip1); err != nil {
		t.Fatalf("insert lan_netflow_host_minute_stats: %v", err)
	}

	t.Setenv("HYSTERIA_ACTIVITY_ENDPOINTS", "")
	t.Setenv("SMARTDNS_ACTIVITY_ENDPOINT", "")

	// Summary filtered by source_ip
	sumAll, err := queryTrafficSummary(ctx, "admin-route-split-test", &TrafficRangeParams{Range: "1h", SourceIP: ip1})
	if err != nil {
		t.Fatalf("queryTrafficSummary all failed: %v", err)
	}
	if sumAll.DomesticBytes != 21000 || sumAll.OverseasBytes != 12000 ||
		sumAll.UploadBytes != 3600 || sumAll.DownloadBytes != 29400 || sumAll.DistinctHosts != 3 {
		t.Fatalf("unexpected summary all: %+v", sumAll)
	}

	sumDom, err := queryTrafficSummary(ctx, "admin-route-split-test", &TrafficRangeParams{Range: "1h", Route: "domestic", SourceIP: ip1})
	if err != nil {
		t.Fatalf("queryTrafficSummary domestic failed: %v", err)
	}
	if sumDom.DomesticBytes != 21000 || sumDom.OverseasBytes != 0 || sumDom.DownloadBytes != 18900 || sumDom.DistinctHosts != 2 {
		t.Fatalf("unexpected summary domestic: %+v", sumDom)
	}

	// Timeseries merged point
	tsResp, err := queryTrafficTimeseries(ctx, &TrafficRangeParams{Range: "1h", SourceIP: ip1})
	if err != nil {
		t.Fatalf("queryTrafficTimeseries failed: %v", err)
	}
	if len(tsResp.Points) != 1 || tsResp.Points[0].DomesticBytes != 21000 || tsResp.Points[0].OverseasBytes != 12000 {
		t.Fatalf("unexpected timeseries points: %+v", tsResp.Points)
	}

	// Breakdown by host merges github.com across both tables
	bdHost, err := queryTrafficBreakdown(ctx, &TrafficBreakdownParams{Range: "1h", GroupBy: "host", SourceIP: ip1, Limit: 10})
	if err != nil {
		t.Fatalf("queryTrafficBreakdown host failed: %v", err)
	}
	if len(bdHost.Rows) != 3 {
		t.Fatalf("expected 3 breakdown rows, got %+v", bdHost.Rows)
	}
	for _, r := range bdHost.Rows {
		if r.Label == "github.com" && (r.DomesticBytes != 1000 || r.OverseasBytes != 2000 || r.TotalBytes != 3000) {
			t.Fatalf("expected merged github.com row, got %+v", r)
		}
	}

	// Actor summary + detail split
	actorsResp, err := ListTrafficActors(ctx, &ListTrafficActorsParams{Range: "1h", Kind: "lan_device", Search: ip1})
	if err != nil {
		t.Fatalf("ListTrafficActors failed: %v", err)
	}
	if len(actorsResp.Actors) != 1 || actorsResp.Actors[0].DomesticBytes != 21000 || actorsResp.Actors[0].OverseasBytes != 12000 || actorsResp.Actors[0].Site != "遵义" {
		t.Fatalf("unexpected actor summary: %+v", actorsResp.Actors)
	}

	detail, err := GetTrafficActorDetail(ctx, "lan_device", ip1, &ActorDetailParams{Range: "1h"})
	if err != nil {
		t.Fatalf("GetTrafficActorDetail failed: %v", err)
	}
	if detail.Actor.DomesticBytes != 21000 || detail.Actor.OverseasBytes != 12000 {
		t.Fatalf("unexpected detail actor split: %+v", detail.Actor)
	}
	routeByHost := map[string]string{}
	for _, s := range detail.TopSites {
		routeByHost[s.Host] = s.Route
	}
	if routeByHost["www.baidu.com"] != "domestic" || routeByHost["claude.ai"] != "overseas" || routeByHost["github.com"] != "mixed" {
		t.Fatalf("unexpected site routes: %+v", routeByHost)
	}
	var hmDom, hmOver int64
	for _, hb := range detail.HourlyHeatmap {
		hmDom += hb.DomesticBytes
		hmOver += hb.OverseasBytes
	}
	if hmDom != 21000 || hmOver != 12000 {
		t.Fatalf("expected heatmap dom=21000 over=12000, got dom=%d over=%d", hmDom, hmOver)
	}

	// Mihomo DIRECT / 直连 traffic is split into mihomo_direct_bytes instead of overseas_bytes
	if _, err := db.Exec(ctx, `
		INSERT INTO traffic_minute_stats (bucket_ts, source_ip, host, outbound, rule_group, process, upload_bytes, download_bytes, conn_hits)
		VALUES
			($1, $2, 'cn.example.com', 'DIRECT', '国内直连', '', 500, 1500, 2),
			($1, $2, 'cn2.example.com', '直连', '国内直连', '', 300, 700, 1)
	`, nowBucket, ip1); err != nil {
		t.Fatalf("insert mihomo direct traffic_minute_stats: %v", err)
	}

	sumSplit, err := queryTrafficSummary(ctx, "admin-route-split-test", &TrafficRangeParams{Range: "1h", SourceIP: ip1})
	if err != nil {
		t.Fatalf("queryTrafficSummary split failed: %v", err)
	}
	if sumSplit.DomesticBytes != 21000 || sumSplit.MihomoDirectBytes != 3000 || sumSplit.OverseasBytes != 12000 {
		t.Fatalf("expected dom=21000 mihomo_direct=3000 over=12000, got %+v", sumSplit)
	}

	sumMD, err := queryTrafficSummary(ctx, "admin-route-split-test", &TrafficRangeParams{Range: "1h", Route: "mihomo_direct", SourceIP: ip1})
	if err != nil {
		t.Fatalf("queryTrafficSummary mihomo_direct failed: %v", err)
	}
	if sumMD.DomesticBytes != 0 || sumMD.MihomoDirectBytes != 3000 || sumMD.OverseasBytes != 0 {
		t.Fatalf("expected mihomo_direct-only summary, got %+v", sumMD)
	}

	sumOver, err := queryTrafficSummary(ctx, "admin-route-split-test", &TrafficRangeParams{Range: "1h", Route: "overseas", SourceIP: ip1})
	if err != nil {
		t.Fatalf("queryTrafficSummary overseas failed: %v", err)
	}
	if sumOver.DomesticBytes != 0 || sumOver.MihomoDirectBytes != 0 || sumOver.OverseasBytes != 12000 {
		t.Fatalf("expected overseas-only summary, got %+v", sumOver)
	}
}
