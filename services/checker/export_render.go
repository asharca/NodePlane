package checker

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"gopkg.in/yaml.v3"
)

// renderClash writes a Clash YAML document containing the proxies list.
func renderClash(w io.Writer, proxies []map[string]any) error {
	data, err := yaml.Marshal(map[string]any{"proxies": proxies})
	if err != nil {
		return fmt.Errorf("yaml: %w", err)
	}
	_, err = w.Write(data)
	return err
}

// renderBase64 writes the proxies encoded as a single base64-encoded line list,
// matching the V2Ray-style subscription format.
func renderBase64(w io.Writer, proxies []map[string]any) error {
	lines := []string{}
	for _, p := range proxies {
		if uri := proxyToURI(p); uri != "" {
			lines = append(lines, uri)
		}
	}
	encoded := base64.StdEncoding.EncodeToString([]byte(strings.Join(lines, "\n")))
	_, err := fmt.Fprint(w, encoded)
	return err
}

// renderRouterOS writes a RouterOS .rsc script that rebuilds the firewall
// address-list for the given server addresses.
func renderRouterOS(w io.Writer, servers []string, listName string) error {
	if _, err := fmt.Fprintf(w, "/ip firewall address-list remove [find where list=%s]\n", listName); err != nil {
		return err
	}
	for _, s := range servers {
		if _, err := fmt.Fprintf(w, "/ip firewall address-list add list=%s address=%s\n", listName, s); err != nil {
			return err
		}
	}
	return nil
}

const (
	directNodeLookupPerHostTimeout = 1500 * time.Millisecond
	directNodeLookupTotalBudget    = 4 * time.Second
	directNodeLookupConcurrency    = 16
)

var lookupDirectNodeIPsFn = defaultLookupDirectNodeIPs

func defaultLookupDirectNodeIPs(ctx context.Context, host string) ([]net.IP, error) {
	lookupCtx, cancel := context.WithTimeout(ctx, directNodeLookupPerHostTimeout)
	defer cancel()

	addrs, err := net.DefaultResolver.LookupIPAddr(lookupCtx, host)
	if err != nil {
		return nil, err
	}
	ips := make([]net.IP, 0, len(addrs))
	for _, addr := range addrs {
		if addr.IP != nil {
			ips = append(ips, addr.IP)
		}
	}
	return ips, nil
}

// isPublicDirectNodeIP reports whether ip is a routable public address suitable
// for a Mihomo DIRECT rule, excluding private, loopback, link-local, and
// Mihomo Fake-IP (198.18.0.0/15) ranges.
func isPublicDirectNodeIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	if ip.IsUnspecified() || ip.IsLoopback() || ip.IsMulticast() ||
		ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsPrivate() {
		return false
	}
	if ip4 := ip.To4(); ip4 != nil {
		// Exclude RFC 2544 / Mihomo fake-ip range 198.18.0.0/15.
		if ip4[0] == 198 && (ip4[1] == 18 || ip4[1] == 19) {
			return false
		}
	}
	return true
}

func formatDirectNodeCIDR(ip net.IP) (rule string, key string, ok bool) {
	if ip == nil {
		return "", "", false
	}
	if ip4 := ip.To4(); ip4 != nil {
		s := ip4.String()
		return fmt.Sprintf("IP-CIDR,%s/32,no-resolve\n", s), s, true
	}
	s := ip.String()
	return fmt.Sprintf("IP-CIDR6,%s/128,no-resolve\n", s), s, true
}

// renderMihomoDirectRules renders a classical Mihomo rule-provider list of node
// server IPs/domains so gateway Mihomo can force upstream relay connections direct
// and avoid routing proxy hops back into the proxy chain.
func renderMihomoDirectRules(w io.Writer, servers []string) error {
	return renderMihomoDirectRulesWithLookup(context.Background(), w, servers, nil)
}

// renderMihomoDirectRulesContext resolves domain-based node hosts concurrently to
// public IP-CIDR rules in addition to emitting DOMAIN rules, preventing IP-mode or
// sniffed proxy traffic from bypassing DOMAIN rules and looping through another node.
func renderMihomoDirectRulesContext(ctx context.Context, w io.Writer, servers []string) error {
	return renderMihomoDirectRulesWithLookup(ctx, w, servers, lookupDirectNodeIPsFn)
}

func renderMihomoDirectRulesWithLookup(ctx context.Context, w io.Writer, servers []string, lookupFn func(context.Context, string) ([]net.IP, error)) error {
	seen := make(map[string]struct{}, len(servers))
	seenIPs := make(map[string]struct{}, len(servers))
	var domains []string

	for _, raw := range servers {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		if _, ok := seen[s]; ok {
			continue
		}
		seen[s] = struct{}{}
		if ip := net.ParseIP(s); ip != nil {
			rule, key, ok := formatDirectNodeCIDR(ip)
			if !ok {
				continue
			}
			seenIPs[key] = struct{}{}
			if _, err := io.WriteString(w, rule); err != nil {
				return err
			}
			continue
		}
		domains = append(domains, s)
		if _, err := fmt.Fprintf(w, "DOMAIN,%s\n", s); err != nil {
			return err
		}
	}

	if lookupFn == nil || len(domains) == 0 {
		return nil
	}

	resolveCtx, cancel := context.WithTimeout(ctx, directNodeLookupTotalBudget)
	defer cancel()

	sem := make(chan struct{}, directNodeLookupConcurrency)
	var mu sync.Mutex
	resolvedIPs := make(map[string]net.IP)
	var wg sync.WaitGroup

	for _, domain := range domains {
		if resolveCtx.Err() != nil {
			break
		}
		wg.Add(1)
		go func(host string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-resolveCtx.Done():
				return
			}

			ips, err := lookupFn(resolveCtx, host)
			if err != nil {
				return
			}
			mu.Lock()
			defer mu.Unlock()
			for _, ip := range ips {
				if !isPublicDirectNodeIP(ip) {
					continue
				}
				_, key, ok := formatDirectNodeCIDR(ip)
				if !ok {
					continue
				}
				if _, exists := seenIPs[key]; exists {
					continue
				}
				resolvedIPs[key] = ip
			}
		}(domain)
	}
	wg.Wait()

	if len(resolvedIPs) == 0 {
		return nil
	}
	keys := make([]string, 0, len(resolvedIPs))
	for k := range resolvedIPs {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	for _, k := range keys {
		rule, _, ok := formatDirectNodeCIDR(resolvedIPs[k])
		if !ok {
			continue
		}
		if _, err := io.WriteString(w, rule); err != nil {
			return err
		}
	}
	return nil
}

// proxyToURI converts a mihomo proxy config map to a URI string.
// Supports ss, trojan, vless, vmess. Returns "" for unknown types.
func proxyToURI(p map[string]any) string {
	ptype, _ := p["type"].(string)
	name, _ := p["name"].(string)
	server, _ := p["server"].(string)
	port := fmt.Sprint(p["port"])

	switch ptype {
	case "ss":
		cipher, _ := p["cipher"].(string)
		password, _ := p["password"].(string)
		userinfo := base64.StdEncoding.EncodeToString([]byte(cipher + ":" + password))
		return fmt.Sprintf("ss://%s@%s:%s#%s", userinfo, server, port, urlEncode(name))
	case "trojan":
		password, _ := p["password"].(string)
		return fmt.Sprintf("trojan://%s@%s:%s#%s", password, server, port, urlEncode(name))
	case "vless":
		uuid, _ := p["uuid"].(string)
		network, _ := p["network"].(string)
		tls, _ := p["tls"].(bool)
		params := ""
		if network != "" {
			params += "type=" + network
		}
		if tls {
			if params != "" {
				params += "&"
			}
			params += "security=tls"
		}
		if params != "" {
			params = "?" + params
		}
		return fmt.Sprintf("vless://%s@%s:%s%s#%s", uuid, server, port, params, urlEncode(name))
	case "vmess":
		uuid, _ := p["uuid"].(string)
		network, _ := p["network"].(string)
		aid := 0
		if v, ok := p["alterId"].(int); ok {
			aid = v
		}
		vmessObj := map[string]any{
			"v": "2", "ps": name, "add": server, "port": port,
			"id": uuid, "aid": aid, "net": network, "type": "none",
			"host": "", "path": "", "tls": "",
		}
		if tls, ok := p["tls"].(bool); ok && tls {
			vmessObj["tls"] = "tls"
		}
		vmessJSON, _ := json.Marshal(vmessObj)
		return "vmess://" + base64.StdEncoding.EncodeToString(vmessJSON)
	}
	return ""
}

func urlEncode(s string) string {
	return strings.NewReplacer(" ", "%20", "#", "%23", "&", "%26").Replace(s)
}

// clientIP extracts the real client IP from the request.
func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		if ip, _, err := net.SplitHostPort(strings.SplitN(xff, ",", 2)[0]); err == nil {
			return ip
		}
		return strings.TrimSpace(strings.SplitN(xff, ",", 2)[0])
	}
	if ip, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return ip
	}
	return r.RemoteAddr
}
