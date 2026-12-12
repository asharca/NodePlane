package gateway

import (
	"context"
	"encoding/binary"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"encore.dev/rlog"
)

// ---------------------------------------------------------------------------
// SmartDNS Audit IP-to-Domain Reverse Cache
// ---------------------------------------------------------------------------

const (
	dnsIPMapTTL        = 60 * time.Minute
	dnsIPMapMaxEntries = 200_000
)

type dnsClientIPKey struct {
	clientIP string
	ip       string
}

type dnsIPEntry struct {
	host      string
	expiresAt time.Time
}

type dnsIPMapResponse struct {
	ClientMappings []struct {
		ClientIP string `json:"client_ip"`
		IP       string `json:"ip"`
		Host     string `json:"host"`
		TS       string `json:"ts"`
	} `json:"client_mappings"`
	GlobalMappings []struct {
		IP   string `json:"ip"`
		Host string `json:"host"`
		TS   string `json:"ts"`
	} `json:"global_mappings"`
	AuditLines int `json:"audit_lines"`
	CacheSize  int `json:"cache_size"`
}

type dnsIPResolver struct {
	mu        sync.RWMutex
	clientMap map[dnsClientIPKey]dnsIPEntry
	globalMap map[string]dnsIPEntry
	lastPoll  time.Time
}

func newDNSIPResolver() *dnsIPResolver {
	return &dnsIPResolver{
		clientMap: make(map[dnsClientIPKey]dnsIPEntry),
		globalMap: make(map[string]dnsIPEntry),
	}
}

func (r *dnsIPResolver) Record(clientIP, ip, host string, expiresAt time.Time) {
	if r == nil || ip == "" || host == "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if clientIP != "" {
		ck := dnsClientIPKey{clientIP: clientIP, ip: ip}
		if prev, ok := r.clientMap[ck]; !ok || expiresAt.After(prev.expiresAt) {
			r.clientMap[ck] = dnsIPEntry{host: host, expiresAt: expiresAt}
		}
	}
	if prev, ok := r.globalMap[ip]; !ok || expiresAt.After(prev.expiresAt) {
		r.globalMap[ip] = dnsIPEntry{host: host, expiresAt: expiresAt}
	}
}

func (r *dnsIPResolver) Resolve(clientIP, remoteIP string) (string, bool) {
	if r == nil || remoteIP == "" {
		return remoteIP, false
	}
	now := time.Now().UTC()
	r.mu.RLock()
	defer r.mu.RUnlock()

	if clientIP != "" {
		if e, ok := r.clientMap[dnsClientIPKey{clientIP: clientIP, ip: remoteIP}]; ok && now.Before(e.expiresAt) {
			return e.host, true
		}
	}
	if e, ok := r.globalMap[remoteIP]; ok && now.Before(e.expiresAt) {
		return e.host, true
	}
	return remoteIP, false
}

func (r *dnsIPResolver) PollOnce(ctx context.Context) {
	ep := loadSmartDNSEndpoint()
	if ep == "" || r == nil {
		return
	}
	secret := strings.TrimSpace(os.Getenv("HYSTERIA_STATS_SECRET"))

	r.mu.RLock()
	prevPoll := r.lastPoll
	r.mu.RUnlock()

	now := time.Now().UTC()
	var since time.Time
	if prevPoll.IsZero() {
		since = now.Add(-30 * time.Minute)
	} else {
		since = prevPoll.Add(-2 * time.Minute)
	}

	u := ep + "/dns/ip-map?since=" + url.QueryEscape(since.Format(time.RFC3339))
	tctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	client := &http.Client{Timeout: 5 * time.Second}
	var resp dnsIPMapResponse
	if err := fetchSmartDNSJSON(tctx, client, u, secret, &resp); err != nil {
		rlog.Warn("failed to fetch smartdns ip-map", "url", u, "err", err)
		return
	}

	r.mu.Lock()
	defer r.mu.Unlock()

	for _, cm := range resp.ClientMappings {
		cip := normalizeSmartDNSClientIP(cm.ClientIP)
		ip := normalizeSmartDNSClientIP(cm.IP)
		host := normalizeTrafficHost(cm.Host)
		if cip == "" || ip == "" || host == "" || isNoiseTrafficHost(host) {
			continue
		}
		exp := now.Add(dnsIPMapTTL)
		if ts, err := time.Parse(time.RFC3339, strings.TrimSpace(cm.TS)); err == nil {
			cand := ts.UTC().Add(dnsIPMapTTL)
			if cand.After(now) {
				exp = cand
			}
		}
		ck := dnsClientIPKey{clientIP: cip, ip: ip}
		if prev, ok := r.clientMap[ck]; !ok || exp.After(prev.expiresAt) {
			r.clientMap[ck] = dnsIPEntry{host: host, expiresAt: exp}
		}
	}

	for _, gm := range resp.GlobalMappings {
		ip := normalizeSmartDNSClientIP(gm.IP)
		host := normalizeTrafficHost(gm.Host)
		if ip == "" || host == "" || isNoiseTrafficHost(host) {
			continue
		}
		exp := now.Add(dnsIPMapTTL)
		if ts, err := time.Parse(time.RFC3339, strings.TrimSpace(gm.TS)); err == nil {
			cand := ts.UTC().Add(dnsIPMapTTL)
			if cand.After(now) {
				exp = cand
			}
		}
		if prev, ok := r.globalMap[ip]; !ok || exp.After(prev.expiresAt) {
			r.globalMap[ip] = dnsIPEntry{host: host, expiresAt: exp}
		}
	}

	// Prune expired entries and cap size.
	for k, v := range r.clientMap {
		if !now.Before(v.expiresAt) {
			delete(r.clientMap, k)
		}
	}
	for k, v := range r.globalMap {
		if !now.Before(v.expiresAt) {
			delete(r.globalMap, k)
		}
	}
	if len(r.clientMap) > dnsIPMapMaxEntries {
		for k := range r.clientMap {
			delete(r.clientMap, k)
			if len(r.clientMap) <= dnsIPMapMaxEntries {
				break
			}
		}
	}
	if len(r.globalMap) > dnsIPMapMaxEntries {
		for k := range r.globalMap {
			delete(r.globalMap, k)
			if len(r.globalMap) <= dnsIPMapMaxEntries {
				break
			}
		}
	}

	r.lastPoll = now
}

// ---------------------------------------------------------------------------
// NetFlow v9 (RFC 3954) & IPFIX (RFC 7011) Pure-Go Decoder
// ---------------------------------------------------------------------------

type netflowTemplateKey struct {
	exporter   string
	domainID   uint32
	templateID uint16
}

type netflowTemplateField struct {
	typeID     uint16
	length     uint16
	enterprise uint32
}

type netflowTemplate struct {
	fields      []netflowTemplateField
	recordBytes int
}

type netflowRecord struct {
	SrcIP        netip.Addr
	DstIP        netip.Addr
	PostNATSrcIP netip.Addr
	PostNATDstIP netip.Addr
	InBytes      uint64
	OutBytes     uint64
	Packets      uint64
	InputIface   uint32
	OutputIface  uint32
	SrcPort      uint16
	DstPort      uint16
	Proto        uint8
}

type netflowDecoder struct {
	mu        sync.RWMutex
	templates map[netflowTemplateKey]netflowTemplate
}

func newNetflowDecoder() *netflowDecoder {
	return &netflowDecoder{
		templates: make(map[netflowTemplateKey]netflowTemplate),
	}
}

func (d *netflowDecoder) setTemplate(key netflowTemplateKey, tpl netflowTemplate) {
	d.mu.Lock()
	d.templates[key] = tpl
	d.mu.Unlock()
}

func (d *netflowDecoder) deleteTemplate(key netflowTemplateKey) {
	d.mu.Lock()
	delete(d.templates, key)
	d.mu.Unlock()
}

func (d *netflowDecoder) getTemplate(key netflowTemplateKey) (netflowTemplate, bool) {
	d.mu.RLock()
	tpl, ok := d.templates[key]
	d.mu.RUnlock()
	return tpl, ok
}

func (d *netflowDecoder) templateCount() int {
	d.mu.RLock()
	n := len(d.templates)
	d.mu.RUnlock()
	return n
}

func (d *netflowDecoder) decodePacket(exporter string, pkt []byte) (records []netflowRecord, templatesUpdated int, droppedNoTemplate int) {
	if len(pkt) < 4 {
		return nil, 0, 0
	}
	version := binary.BigEndian.Uint16(pkt[0:2])
	switch version {
	case 9:
		return d.decodeV9(exporter, pkt)
	case 10:
		return d.decodeIPFIX(exporter, pkt)
	default:
		return nil, 0, 0
	}
}

func (d *netflowDecoder) decodeV9(exporter string, pkt []byte) ([]netflowRecord, int, int) {
	if len(pkt) < 20 {
		return nil, 0, 0
	}
	sourceID := binary.BigEndian.Uint32(pkt[16:20])
	pos := 20
	var records []netflowRecord
	var templatesUpdated, droppedNoTemplate int

	for pos+4 <= len(pkt) {
		flowSetID := binary.BigEndian.Uint16(pkt[pos : pos+2])
		fsLen := int(binary.BigEndian.Uint16(pkt[pos+2 : pos+4]))
		if fsLen < 4 || pos+fsLen > len(pkt) {
			break
		}
		body := pkt[pos+4 : pos+fsLen]
		pos += fsLen

		switch {
		case flowSetID == 0:
			// Template FlowSet
			tpos := 0
			for tpos+4 <= len(body) {
				tplID := binary.BigEndian.Uint16(body[tpos : tpos+2])
				fieldCount := int(binary.BigEndian.Uint16(body[tpos+2 : tpos+4]))
				tpos += 4
				if fieldCount == 0 || tpos+fieldCount*4 > len(body) {
					break
				}
				fields := make([]netflowTemplateField, 0, fieldCount)
				recLen := 0
				valid := true
				for i := 0; i < fieldCount; i++ {
					tid := binary.BigEndian.Uint16(body[tpos : tpos+2])
					flen := binary.BigEndian.Uint16(body[tpos+2 : tpos+4])
					tpos += 4
					if flen == 0xffff {
						valid = false
					}
					fields = append(fields, netflowTemplateField{typeID: tid, length: flen})
					recLen += int(flen)
				}
				if valid && tplID >= 256 && recLen > 0 {
					d.setTemplate(netflowTemplateKey{exporter: exporter, domainID: sourceID, templateID: tplID}, netflowTemplate{
						fields:      fields,
						recordBytes: recLen,
					})
					templatesUpdated++
				}
			}
		case flowSetID == 1:
			// Options Template FlowSet - skip
			continue
		case flowSetID >= 256:
			tpl, ok := d.getTemplate(netflowTemplateKey{exporter: exporter, domainID: sourceID, templateID: flowSetID})
			if !ok || tpl.recordBytes <= 0 {
				droppedNoTemplate++
				continue
			}
			rpos := 0
			for rpos+tpl.recordBytes <= len(body) {
				rec := decodeFlowRecord(body[rpos:rpos+tpl.recordBytes], tpl.fields)
				records = append(records, rec)
				rpos += tpl.recordBytes
			}
		}
	}
	return records, templatesUpdated, droppedNoTemplate
}

func (d *netflowDecoder) decodeIPFIX(exporter string, pkt []byte) ([]netflowRecord, int, int) {
	if len(pkt) < 16 {
		return nil, 0, 0
	}
	declaredLen := int(binary.BigEndian.Uint16(pkt[2:4]))
	if declaredLen < 16 {
		return nil, 0, 0
	}
	msgLen := min(len(pkt), declaredLen)
	obsDomainID := binary.BigEndian.Uint32(pkt[12:16])

	pos := 16
	var records []netflowRecord
	var templatesUpdated, droppedNoTemplate int

	for pos+4 <= msgLen {
		setID := binary.BigEndian.Uint16(pkt[pos : pos+2])
		setLen := int(binary.BigEndian.Uint16(pkt[pos+2 : pos+4]))
		if setLen < 4 || pos+setLen > msgLen {
			break
		}
		body := pkt[pos+4 : pos+setLen]
		pos += setLen

		switch {
		case setID == 2:
			// IPFIX Template Set
			tpos := 0
			for tpos+4 <= len(body) {
				tplID := binary.BigEndian.Uint16(body[tpos : tpos+2])
				fieldCount := int(binary.BigEndian.Uint16(body[tpos+2 : tpos+4]))
				tpos += 4
				if fieldCount == 0 {
					// Template withdrawal
					d.deleteTemplate(netflowTemplateKey{exporter: exporter, domainID: obsDomainID, templateID: tplID})
					continue
				}
				fields := make([]netflowTemplateField, 0, fieldCount)
				recLen := 0
				valid := true
				truncated := false
				for i := 0; i < fieldCount; i++ {
					if tpos+4 > len(body) {
						truncated = true
						break
					}
					rawType := binary.BigEndian.Uint16(body[tpos : tpos+2])
					flen := binary.BigEndian.Uint16(body[tpos+2 : tpos+4])
					tpos += 4
					var enterprise uint32
					tid := rawType
					if rawType&0x8000 != 0 {
						if tpos+4 > len(body) {
							truncated = true
							break
						}
						enterprise = binary.BigEndian.Uint32(body[tpos : tpos+4])
						tpos += 4
						tid = rawType & 0x7fff
					}
					if flen == 0xffff {
						valid = false
					}
					fields = append(fields, netflowTemplateField{
						typeID:     tid,
						length:     flen,
						enterprise: enterprise,
					})
					recLen += int(flen)
				}
				if truncated {
					break
				}
				if valid && tplID >= 256 && recLen > 0 {
					d.setTemplate(netflowTemplateKey{exporter: exporter, domainID: obsDomainID, templateID: tplID}, netflowTemplate{
						fields:      fields,
						recordBytes: recLen,
					})
					templatesUpdated++
				}
			}
		case setID == 3:
			// Options Template Set - skip
			continue
		case setID >= 256:
			tpl, ok := d.getTemplate(netflowTemplateKey{exporter: exporter, domainID: obsDomainID, templateID: setID})
			if !ok || tpl.recordBytes <= 0 {
				droppedNoTemplate++
				continue
			}
			rpos := 0
			for rpos+tpl.recordBytes <= len(body) {
				rec := decodeFlowRecord(body[rpos:rpos+tpl.recordBytes], tpl.fields)
				records = append(records, rec)
				rpos += tpl.recordBytes
			}
		}
	}
	return records, templatesUpdated, droppedNoTemplate
}

func decodeFlowRecord(raw []byte, fields []netflowTemplateField) netflowRecord {
	var rec netflowRecord
	pos := 0
	for _, f := range fields {
		flen := int(f.length)
		if pos+flen > len(raw) {
			break
		}
		val := raw[pos : pos+flen]
		pos += flen

		if f.enterprise != 0 {
			continue
		}
		switch f.typeID {
		case 8: // IPV4_SRC_ADDR
			if len(val) == 4 {
				rec.SrcIP = netip.AddrFrom4([4]byte(val))
			}
		case 12: // IPV4_DST_ADDR
			if len(val) == 4 {
				rec.DstIP = netip.AddrFrom4([4]byte(val))
			}
		case 27: // IPV6_SRC_ADDR
			if len(val) == 16 {
				rec.SrcIP = netip.AddrFrom16([16]byte(val))
			}
		case 28: // IPV6_DST_ADDR
			if len(val) == 16 {
				rec.DstIP = netip.AddrFrom16([16]byte(val))
			}
		case 225: // postNATSourceIPv4Address
			if len(val) == 4 {
				rec.PostNATSrcIP = netip.AddrFrom4([4]byte(val))
			}
		case 226: // postNATDestinationIPv4Address
			if len(val) == 4 {
				rec.PostNATDstIP = netip.AddrFrom4([4]byte(val))
			}
		case 281: // postNATSourceIPv6Address
			if len(val) == 16 {
				rec.PostNATSrcIP = netip.AddrFrom16([16]byte(val))
			}
		case 282: // postNATDestinationIPv6Address
			if len(val) == 16 {
				rec.PostNATDstIP = netip.AddrFrom16([16]byte(val))
			}
		case 1, 85: // IN_BYTES / octetTotalCount
			if v, ok := readBigUint64(val); ok {
				if rec.InBytes == 0 || f.typeID == 1 {
					rec.InBytes = v
				}
			}
		case 23: // OUT_BYTES
			if v, ok := readBigUint64(val); ok {
				rec.OutBytes = v
			}
		case 2, 24, 86: // IN_PKTS / OUT_PKTS / packetTotalCount
			if v, ok := readBigUint64(val); ok {
				rec.Packets += v
			}
		case 10: // INPUT_SNMP
			if v, ok := readBigUint64(val); ok {
				rec.InputIface = uint32(v)
			}
		case 14: // OUTPUT_SNMP
			if v, ok := readBigUint64(val); ok {
				rec.OutputIface = uint32(v)
			}
		case 7: // L4_SRC_PORT
			if v, ok := readBigUint64(val); ok {
				rec.SrcPort = uint16(v)
			}
		case 11: // L4_DST_PORT
			if v, ok := readBigUint64(val); ok {
				rec.DstPort = uint16(v)
			}
		case 4: // PROTOCOL
			if len(val) >= 1 {
				rec.Proto = val[0]
			}
		}
	}
	return rec
}

func readBigUint64(b []byte) (uint64, bool) {
	if len(b) == 0 || len(b) > 8 {
		return 0, false
	}
	var out uint64
	for _, c := range b {
		out = (out << 8) | uint64(c)
	}
	return out, true
}

// ---------------------------------------------------------------------------
// NetFlow Minute Collector & DB Persistence
// ---------------------------------------------------------------------------

var defaultNetflowLANs = []string{
	"192.168.10.0/23",
	"192.168.20.0/23",
	"192.168.99.0/24",
}

var staticGatewayClientIPs = map[string]bool{
	"192.168.10.1": true,
	"192.168.20.1": true,
	"192.168.99.1": true,
	"10.0.0.1":     true,
	"10.0.1.1":     true,
	"10.0.10.1":    true,
	"10.0.200.1":   true,
	"192.168.5.1":  true,
	"10.10.10.1":   true,
	"10.8.0.1":     true,
}

type netflowSiteRule struct {
	prefix netip.Prefix
	site   string
}

type netflowBucketKey struct {
	bucketTS time.Time
	sourceIP string
	host     string
	site     string
}

type netflowBucketVal struct {
	uploadBytes   int64
	downloadBytes int64
	packets       int64
	flowHits      int32
}

type netflowCollector struct {
	listenAddr      string
	guiyangExporter string
	lanCIDRs        []netip.Prefix
	siteRules       []netflowSiteRule
	resolver        *dnsIPResolver
	decoder         *netflowDecoder

	mu                        sync.Mutex
	staticExcludedGlobal      map[uint32]bool
	staticExcludedByExporter  map[string]map[uint32]bool
	dynamicExcludedByExporter map[string]map[uint32]bool
	staticExcludedClients     map[string]bool
	infraIPs                  map[string]bool
	buffer                    map[netflowBucketKey]*netflowBucketVal

	// Diagnostic counters
	packetsTotal         int64
	recordsAccepted      int64
	upBytesAccepted      int64
	downBytesAccepted    int64
	dnsResolved          int64
	droppedExcludedIface int64
	droppedNoTemplate    int64
	loggedFirstFlush     bool
}

func newNetflowCollector(resolver *dnsIPResolver) *netflowCollector {
	listenAddr := strings.TrimSpace(os.Getenv("NETFLOW_LISTEN_ADDR"))
	guiyangExporter := strings.TrimSpace(os.Getenv("NETFLOW_GUIYANG_EXPORTER_IP"))
	if guiyangExporter == "" {
		guiyangExporter = "172.16.1.2"
	}

	rawLANs := strings.TrimSpace(os.Getenv("NETFLOW_LAN_CIDRS"))
	var lanStrs []string
	if rawLANs == "" {
		lanStrs = defaultNetflowLANs
	} else {
		lanStrs = strings.Split(rawLANs, ",")
	}
	var lanCIDRs []netip.Prefix
	for _, s := range lanStrs {
		if p, err := netip.ParsePrefix(strings.TrimSpace(s)); err == nil {
			lanCIDRs = append(lanCIDRs, p.Masked())
		}
	}

	staticGlobal := make(map[uint32]bool)
	staticByExp := make(map[string]map[uint32]bool)
	for _, s := range strings.Split(os.Getenv("NETFLOW_EXCLUDE_IFINDEXES"), ",") {
		s = strings.TrimSpace(s)
		if s == "" {
			continue
		}
		if exp, idStr, ok := strings.Cut(s, ":"); ok {
			exp = strings.TrimSpace(exp)
			idStr = strings.TrimSpace(idStr)
			if id, err := strconv.ParseUint(idStr, 10, 32); err == nil && exp != "" {
				if staticByExp[exp] == nil {
					staticByExp[exp] = make(map[uint32]bool)
				}
				staticByExp[exp][uint32(id)] = true
			}
			continue
		}
		if id, err := strconv.ParseUint(s, 10, 32); err == nil {
			staticGlobal[uint32(id)] = true
		}
	}

	staticClients := make(map[string]bool)
	for _, s := range strings.Split(os.Getenv("NETFLOW_EXCLUDE_CLIENT_IPS"), ",") {
		s = strings.TrimSpace(s)
		if s != "" {
			staticClients[s] = true
		}
	}

	var siteRules []netflowSiteRule
	for _, part := range strings.Split(os.Getenv("NETFLOW_SITE_MAP"), ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		kv := strings.SplitN(part, "=", 2)
		if len(kv) != 2 {
			continue
		}
		p, err := netip.ParsePrefix(strings.TrimSpace(kv[0]))
		site := strings.TrimSpace(kv[1])
		if err == nil && site != "" {
			siteRules = append(siteRules, netflowSiteRule{prefix: p.Masked(), site: site})
		}
	}

	infra := make(map[string]bool, len(infraHardcoded)+len(staticGatewayClientIPs)+len(staticClients))
	for k := range infraHardcoded {
		infra[k] = true
	}
	for k := range staticGatewayClientIPs {
		infra[k] = true
	}
	for k := range staticClients {
		infra[k] = true
	}

	return &netflowCollector{
		listenAddr:                listenAddr,
		guiyangExporter:           guiyangExporter,
		lanCIDRs:                  lanCIDRs,
		siteRules:                 siteRules,
		resolver:                  resolver,
		decoder:                   newNetflowDecoder(),
		staticExcludedGlobal:      staticGlobal,
		staticExcludedByExporter:  staticByExp,
		dynamicExcludedByExporter: make(map[string]map[uint32]bool),
		staticExcludedClients:     staticClients,
		infraIPs:                  infra,
		buffer:                    make(map[netflowBucketKey]*netflowBucketVal),
	}
}

func (c *netflowCollector) isLAN(ip netip.Addr) bool {
	if !ip.IsValid() {
		return false
	}
	ip = ip.Unmap()
	for _, p := range c.lanCIDRs {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

func (c *netflowCollector) resolveSite(ip netip.Addr) string {
	unmapped := ip.Unmap()
	for _, sr := range c.siteRules {
		if sr.prefix.Contains(unmapped) {
			return sr.site
		}
	}
	return inferSiteFromIP(unmapped.String())
}

func (c *netflowCollector) isExcludedIfaceLocked(exporter string, ifIndex uint32) bool {
	if ifIndex == 0 {
		return false
	}
	if c.staticExcludedGlobal[ifIndex] {
		return true
	}
	if exporter != "" {
		if m := c.staticExcludedByExporter[exporter]; m != nil && m[ifIndex] {
			return true
		}
		if m := c.dynamicExcludedByExporter[exporter]; m != nil && m[ifIndex] {
			return true
		}
	}
	return false
}

func (c *netflowCollector) isInfraIPLocked(ip string) bool {
	return c.infraIPs[ip]
}

func (c *netflowCollector) processRecord(now time.Time, exporter string, rec netflowRecord) {
	if !rec.SrcIP.IsValid() || !rec.DstIP.IsValid() {
		return
	}
	src := rec.SrcIP.Unmap()
	dst := rec.DstIP.Unmap()
	var postDst netip.Addr
	if rec.PostNATDstIP.IsValid() && !rec.PostNATDstIP.IsUnspecified() {
		postDst = rec.PostNATDstIP.Unmap()
	}

	bytes := rec.InBytes
	if bytes == 0 {
		bytes = rec.OutBytes
	}
	if bytes == 0 {
		return
	}

	srcLAN := c.isLAN(src)
	dstLAN := c.isLAN(dst)
	postDstLAN := postDst.IsValid() && c.isLAN(postDst)

	var clientIP, remoteIP netip.Addr
	var upBytes, downBytes int64
	switch {
	case srcLAN && !dstLAN && !postDstLAN:
		// LAN -> WAN upload (skips hairpin NAT where postDst is LAN).
		clientIP = src
		remoteIP = dst
		upBytes = int64(bytes)
	case !srcLAN && dstLAN:
		// WAN -> LAN direct-routed download (non-NAT).
		clientIP = dst
		remoteIP = src
		downBytes = int64(bytes)
	case !srcLAN && !dstLAN && postDstLAN:
		// WAN -> LAN NAT-returned download (RouterOS IPFIX puts WAN IP in DstIP
		// and actual LAN client IP in postNATDestinationIPv4Address / IE 226).
		clientIP = postDst
		remoteIP = src
		downBytes = int64(bytes)
	default:
		// Ignore LAN<->LAN, hairpin NAT, or WAN<->WAN flows.
		return
	}

	if fakeIPPrefix.Contains(remoteIP) || !isPublicClientIP(remoteIP.String()) {
		return
	}

	clientStr := clientIP.String()
	remoteStr := remoteIP.String()

	c.mu.Lock()
	excluded := c.isExcludedIfaceLocked(exporter, rec.InputIface) || c.isExcludedIfaceLocked(exporter, rec.OutputIface)
	if excluded {
		c.droppedExcludedIface++
		c.mu.Unlock()
		return
	}
	if c.isInfraIPLocked(clientStr) {
		c.mu.Unlock()
		return
	}
	c.mu.Unlock()

	host, resolved := c.resolver.Resolve(clientStr, remoteStr)
	if resolved {
		norm := normalizeTrafficHost(host)
		if norm == "" || isNoiseTrafficHost(norm) {
			host = remoteStr
			resolved = false
		} else {
			host = norm
		}
	} else {
		host = remoteStr
	}

	site := c.resolveSite(clientIP)
	bucketTS := now.UTC().Truncate(time.Minute)
	k := netflowBucketKey{
		bucketTS: bucketTS,
		sourceIP: clientStr,
		host:     host,
		site:     site,
	}

	c.mu.Lock()
	if resolved {
		c.dnsResolved++
	}
	c.recordsAccepted++
	c.upBytesAccepted += upBytes
	c.downBytesAccepted += downBytes

	bv := c.buffer[k]
	if bv == nil {
		bv = &netflowBucketVal{}
		c.buffer[k] = bv
	}
	bv.uploadBytes += upBytes
	bv.downloadBytes += downBytes
	bv.packets += int64(rec.Packets)
	bv.flowHits++
	c.mu.Unlock()
}

func (c *netflowCollector) handlePacket(now time.Time, exporter string, pkt []byte) {
	records, _, droppedNoTpl := c.decoder.decodePacket(exporter, pkt)
	c.mu.Lock()
	c.packetsTotal++
	c.droppedNoTemplate += int64(droppedNoTpl)
	c.mu.Unlock()

	for _, rec := range records {
		c.processRecord(now, exporter, rec)
	}
}

func (c *netflowCollector) drainBuffer() map[netflowBucketKey]*netflowBucketVal {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.buffer) == 0 {
		return nil
	}
	out := c.buffer
	c.buffer = make(map[netflowBucketKey]*netflowBucketVal)
	return out
}

func (c *netflowCollector) flush(ctx context.Context) error {
	if db == nil {
		return nil
	}
	buf := c.drainBuffer()
	if len(buf) == 0 {
		return nil
	}

	const chunkSize = 1000
	tsList := make([]time.Time, 0, len(buf))
	ipList := make([]string, 0, len(buf))
	hostList := make([]string, 0, len(buf))
	upList := make([]int64, 0, len(buf))
	downList := make([]int64, 0, len(buf))
	pktList := make([]int64, 0, len(buf))
	hitsList := make([]int32, 0, len(buf))
	siteList := make([]string, 0, len(buf))

	for k, v := range buf {
		tsList = append(tsList, k.bucketTS)
		ipList = append(ipList, k.sourceIP)
		hostList = append(hostList, k.host)
		upList = append(upList, v.uploadBytes)
		downList = append(downList, v.downloadBytes)
		pktList = append(pktList, v.packets)
		hitsList = append(hitsList, v.flowHits)
		siteList = append(siteList, k.site)
	}

	for start := 0; start < len(tsList); start += chunkSize {
		end := min(start+chunkSize, len(tsList))
		if _, err := db.Exec(ctx, `
			INSERT INTO lan_netflow_host_minute_stats (
				bucket_ts, source_ip, host, upload_bytes, download_bytes, packets, flow_hits, site
			)
			SELECT * FROM UNNEST(
				$1::timestamptz[], $2::text[], $3::text[],
				$4::bigint[], $5::bigint[], $6::bigint[],
				$7::int[], $8::text[]
			)
			ON CONFLICT (bucket_ts, source_ip, host) DO UPDATE SET
				upload_bytes   = lan_netflow_host_minute_stats.upload_bytes + EXCLUDED.upload_bytes,
				download_bytes = lan_netflow_host_minute_stats.download_bytes + EXCLUDED.download_bytes,
				packets        = lan_netflow_host_minute_stats.packets + EXCLUDED.packets,
				flow_hits      = lan_netflow_host_minute_stats.flow_hits + EXCLUDED.flow_hits,
				site           = CASE
					WHEN EXCLUDED.site <> '' THEN EXCLUDED.site
					ELSE lan_netflow_host_minute_stats.site
				END
		`, tsList[start:end], ipList[start:end], hostList[start:end],
			upList[start:end], downList[start:end], pktList[start:end],
			hitsList[start:end], siteList[start:end]); err != nil {
			return err
		}
	}

	c.mu.Lock()
	first := !c.loggedFirstFlush
	c.loggedFirstFlush = true
	c.mu.Unlock()
	if first {
		c.logStats("netflow first batch flushed")
	}
	return nil
}

func (c *netflowCollector) logStats(msg string) {
	c.mu.Lock()
	pkts := c.packetsTotal
	acc := c.recordsAccepted
	up := c.upBytesAccepted
	down := c.downBytesAccepted
	res := c.dnsResolved
	dropIf := c.droppedExcludedIface
	dropTpl := c.droppedNoTemplate
	c.mu.Unlock()
	rlog.Info(msg,
		"packets", pkts,
		"templates", c.decoder.templateCount(),
		"accepted", acc,
		"up_bytes", up,
		"down_bytes", down,
		"dns_resolved", res,
		"dropped_excluded_iface", dropIf,
		"dropped_no_template", dropTpl,
	)
}

func (c *netflowCollector) run(ctx context.Context) {
	if c.listenAddr == "" {
		return
	}

	pc, err := net.ListenPacket("udp", c.listenAddr)
	if err != nil {
		rlog.Error("failed to bind netflow UDP listener", "addr", c.listenAddr, "err", err)
		return
	}
	if uc, ok := pc.(*net.UDPConn); ok {
		_ = uc.SetReadBuffer(4 << 20)
	}
	rlog.Info("netflow UDP collector listening", "addr", c.listenAddr, "lan_cidrs", len(c.lanCIDRs))

	go func() {
		<-ctx.Done()
		_ = pc.Close()
	}()

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		flushTicker := time.NewTicker(15 * time.Second)
		diagTicker := time.NewTicker(5 * time.Minute)
		defer flushTicker.Stop()
		defer diagTicker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-flushTicker.C:
				fctx, cancel := context.WithTimeout(ctx, 10*time.Second)
				if err := c.flush(fctx); err != nil {
					rlog.Warn("failed to flush netflow stats", "err", err)
				}
				cancel()
			case <-diagTicker.C:
				c.logStats("netflow collector stats")
			}
		}
	}()

	buf := make([]byte, 65535)
	for {
		n, addr, err := pc.ReadFrom(buf)
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				break
			}
			rlog.Warn("netflow UDP read error", "err", err)
			continue
		}
		exporter := ""
		if addr != nil {
			exporter = addr.String()
			if host, _, splitErr := net.SplitHostPort(exporter); splitErr == nil {
				exporter = host
			}
		}
		c.handlePacket(time.Now().UTC(), exporter, buf[:n])
	}

	wg.Wait()
	// Best-effort final flush on shutdown.
	fctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	_ = c.flush(fctx)
	cancel()
}

// ---------------------------------------------------------------------------
// Dynamic RouterOS Interface & Infrastructure Refresh
// ---------------------------------------------------------------------------

var (
	rosIfaceNameRe = regexp.MustCompile(`(?:^|\s)name=([^\s]+)`)
	rosIfaceTypeRe = regexp.MustCompile(`(?:^|\s)type=([^\s]+)`)
	rosOIDNameRe   = regexp.MustCompile(`name=\.1\.3\.6\.1\.2\.1\.2\.2\.1\.2\.(\d+)`)
)

// parseRouterOSExcludedWGIfIndexes extracts OID ifIndexes for WireGuard interfaces
// (type=wg or name starting with wg-) from `/interface/print terse` and `/interface/print oid`.
func parseRouterOSExcludedWGIfIndexes(terseOut, oidOut string) map[uint32]bool {
	wgIndices := make(map[int]bool)
	var allTerseNames []string

	// Parse terse lines in order to find which list positions are WireGuard interfaces.
	for _, rawLine := range strings.Split(terseOut, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "Flags:") {
			continue
		}
		nm := rosIfaceNameRe.FindStringSubmatch(line)
		if len(nm) < 2 {
			continue
		}
		name := nm[1]
		isWG := strings.HasPrefix(strings.ToLower(name), "wg-")
		if tm := rosIfaceTypeRe.FindStringSubmatch(line); len(tm) >= 2 && strings.EqualFold(tm[1], "wg") {
			isWG = true
		}
		idx := len(allTerseNames)
		allTerseNames = append(allTerseNames, name)
		if isWG {
			wgIndices[idx] = true
		}
	}

	out := make(map[uint32]bool)
	if len(wgIndices) == 0 {
		return out
	}

	// Parse OID blocks in matching order (each interface block has name=.1.3.6.1.2.1.2.2.1.2.<ifIndex>).
	oidMatches := rosOIDNameRe.FindAllStringSubmatch(oidOut, -1)
	for pos, m := range oidMatches {
		if wgIndices[pos] {
			if id, err := strconv.ParseUint(m[1], 10, 32); err == nil {
				out[uint32(id)] = true
			}
		}
	}
	return out
}

func (c *netflowCollector) refreshInfraAndIfaces(ctx context.Context) {
	if c == nil {
		return
	}

	// 1. Refresh infrastructure IP set from DB.
	dbInfra := loadInfrastructureIPSet(ctx)
	mergedInfra := make(map[string]bool, len(dbInfra)+len(staticGatewayClientIPs)+len(c.staticExcludedClients))
	for k := range staticGatewayClientIPs {
		mergedInfra[k] = true
	}
	for k := range c.staticExcludedClients {
		mergedInfra[k] = true
	}
	for k, v := range dbInfra {
		if v {
			mergedInfra[k] = true
		}
	}

	c.mu.Lock()
	c.infraIPs = mergedInfra
	c.mu.Unlock()

	// 2. Refresh WireGuard ifIndexes from Guiyang RouterOS if MCP is configured.
	cfg := loadRouterOSMCPConfig()
	if cfg.URL == "" {
		return
	}
	hasGuiyang := false
	for _, dev := range cfg.Devices {
		if strings.EqualFold(strings.TrimSpace(dev), "guiyang") {
			hasGuiyang = true
			break
		}
	}
	if !hasGuiyang {
		return
	}

	tctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	terseOut, err1 := callRouterOSMCPRead(tctx, cfg, "guiyang", "/interface/print terse")
	oidOut, err2 := callRouterOSMCPRead(tctx, cfg, "guiyang", "/interface/print oid")
	if err1 != nil || err2 != nil {
		return
	}
	wgIfs := parseRouterOSExcludedWGIfIndexes(terseOut, oidOut)
	if len(wgIfs) > 0 {
		c.mu.Lock()
		c.dynamicExcludedByExporter[c.guiyangExporter] = wgIfs
		c.mu.Unlock()
	}
}
