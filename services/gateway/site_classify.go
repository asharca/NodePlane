package gateway

import (
	"regexp"
	"strings"
)

// normalizeTrafficHost cleans up a raw host string for classification:
// lowercase, trim whitespace/trailing dot, strip port (including IPv6 bracket forms).
func normalizeTrafficHost(raw string) string {
	h := strings.TrimSpace(strings.ToLower(raw))
	h = strings.TrimRight(h, ".")
	// IPv6 bracket form: [::1]:443 -> [::1]
	if strings.HasPrefix(h, "[") {
		if idx := strings.LastIndex(h, "]:"); idx >= 0 {
			h = h[:idx+1]
		}
		return h
	}
	// Plain host:port — but only if the part after last ':' looks like a port number.
	if i := strings.LastIndexByte(h, ':'); i >= 0 {
		port := h[i+1:]
		isPort := len(port) > 0
		for _, c := range port {
			if c < '0' || c > '9' {
				isPort = false
				break
			}
		}
		if isPort {
			h = h[:i]
		}
	}
	// Collapse googlevideo CDN hostnames.
	h = googleVideoRe.ReplaceAllString(h, "googlevideo.com")
	return h
}

var googleVideoRe = regexp.MustCompile(`^rr\d+---sn-[^.]+\.googlevideo\.com$`)

// isNoiseTrafficHost returns true for hosts that are infrastructure noise
// (OCSP, CRL, connectivity probes, etc.) and should be excluded from analytics.
func isNoiseTrafficHost(host string) bool {
	if host == "" {
		return true
	}
	// Exact matches.
	switch host {
	case "connectivitycheck.gstatic.com",
		"captive.apple.com",
		"cp.cloudflare.com",
		"ctldl.windowsupdate.com":
		return true
	}
	// Prefix matches.
	if strings.HasPrefix(host, "ocsp.") || strings.HasPrefix(host, "crl.") {
		return true
	}
	// Suffix match.
	if strings.HasSuffix(host, ".lencr.org") {
		return true
	}
	// Substring matches.
	for _, sub := range []string{".ocsp.", ".crl.", "safebrowsing.", "connectivity-check."} {
		if strings.Contains(host, sub) {
			return true
		}
	}
	return false
}

type siteEntry struct {
	Brand    string
	Category string
}

// siteRegistry maps domain suffixes to (brand, category).
// Entries are matched longest-suffix-first by classifySite.
var siteRegistry = map[string]siteEntry{
	// AI
	"claude.ai":                           {"Claude / Anthropic", "AI"},
	"anthropic.com":                       {"Claude / Anthropic", "AI"},
	"claude.com":                          {"Claude / Anthropic", "AI"},
	"claudeusercontent.com":               {"Claude / Anthropic", "AI"},
	"openai.com":                          {"ChatGPT / OpenAI", "AI"},
	"chatgpt.com":                         {"ChatGPT / OpenAI", "AI"},
	"oaistatic.com":                       {"ChatGPT / OpenAI", "AI"},
	"oaiusercontent.com":                  {"ChatGPT / OpenAI", "AI"},
	"gemini.google.com":                   {"Gemini / Google", "AI"},
	"aistudio.google.com":                 {"Gemini / Google", "AI"},
	"generativelanguage.googleapis.com":   {"Gemini / Google", "AI"},
	"x.ai":                               {"Grok / xAI", "AI"},
	"grok.com":                            {"Grok / xAI", "AI"},
	"cursor.sh":                           {"Cursor", "AI"},
	"cursor.com":                          {"Cursor", "AI"},
	"cursorapi.com":                       {"Cursor", "AI"},
	"perplexity.ai":                       {"Perplexity", "AI"},
	"copilot.microsoft.com":               {"Copilot", "AI"},
	"githubcopilot.com":                   {"Copilot", "AI"},
	"deepseek.com":                        {"DeepSeek", "AI"},
	"poe.com":                             {"Poe", "AI"},

	// 开发
	"github.com":          {"GitHub", "开发"},
	"githubusercontent.com": {"GitHub", "开发"},
	"githubassets.com":    {"GitHub", "开发"},
	"gitlab.com":          {"GitLab", "开发"},
	"docker.com":          {"Docker", "开发"},
	"docker.io":           {"Docker", "开发"},
	"npmjs.org":           {"npm", "开发"},
	"npmmirror.com":       {"npm", "开发"},
	"pypi.org":            {"PyPI", "开发"},
	"pythonhosted.org":    {"PyPI", "开发"},
	"pkg.go.dev":          {"Go", "开发"},
	"golang.org":          {"Go", "开发"},
	"stackoverflow.com":   {"StackOverflow", "开发"},
	"cloudflare.com":      {"Cloudflare", "开发"},
	"workers.dev":         {"Cloudflare", "开发"},
	"pages.dev":           {"Cloudflare", "开发"},
	"vercel.com":          {"Vercel / Netlify", "开发"},
	"netlify.com":         {"Vercel / Netlify", "开发"},
	"gshbzw.com":          {"内部/业务服务", "开发"},
	"rhdata.cn":           {"内部/业务服务", "开发"},
	"rhzy.ai":             {"内部/业务服务", "开发"},
	"qtyh.net":            {"内部/业务服务", "开发"},

	// 影音
	"youtube.com":    {"YouTube", "影音"},
	"googlevideo.com": {"YouTube", "影音"},
	"ytimg.com":      {"YouTube", "影音"},
	"youtu.be":       {"YouTube", "影音"},
	"netflix.com":    {"Netflix", "影音"},
	"nflxvideo.net":  {"Netflix", "影音"},
	"nflximg.net":    {"Netflix", "影音"},
	"spotify.com":    {"Spotify", "影音"},
	"scdn.co":        {"Spotify", "影音"},
	"disneyplus.com": {"Disney+", "影音"},
	"bamgrid.com":    {"Disney+", "影音"},
	"dssott.com":     {"Disney+", "影音"},
	"tiktok.com":     {"TikTok / CapCut", "影音"},
	"tiktokcdn.com":  {"TikTok / CapCut", "影音"},
	"tiktokv.com":    {"TikTok / CapCut", "影音"},
	"capcutapi.com":  {"TikTok / CapCut", "影音"},
	"bilibili.com":   {"哔哩哔哩", "影音"},
	"hdslb.com":      {"哔哩哔哩", "影音"},
	"twitch.tv":      {"Twitch", "影音"},

	// 社交
	"x.com":           {"Twitter / X", "社交"},
	"twitter.com":     {"Twitter / X", "社交"},
	"twimg.com":       {"Twitter / X", "社交"},
	"telegram.org":    {"Telegram", "社交"},
	"t.me":            {"Telegram", "社交"},
	"telegra.ph":      {"Telegram", "社交"},
	"whatsapp.com":    {"WhatsApp", "社交"},
	"whatsapp.net":    {"WhatsApp", "社交"},
	"discord.com":     {"Discord", "社交"},
	"discord.gg":      {"Discord", "社交"},
	"discordapp.com":  {"Discord", "社交"},
	"instagram.com":   {"Instagram", "社交"},
	"cdninstagram.com": {"Instagram", "社交"},
	"facebook.com":    {"Facebook", "社交"},
	"fbcdn.net":       {"Facebook", "社交"},
	"reddit.com":      {"Reddit", "社交"},
	"redd.it":         {"Reddit", "社交"},
	"linkedin.com":    {"LinkedIn", "社交"},
	"threads.net":     {"Threads", "社交"},

	// 搜索
	"google.com":     {"Google", "搜索"},
	"google.com.hk":  {"Google", "搜索"},
	"gstatic.com":    {"Google", "搜索"},
	"bing.com":       {"Bing", "搜索"},
	"baidu.com":      {"百度", "搜索"},
	"duckduckgo.com": {"DuckDuckGo", "搜索"},

	// 金融
	"binance.com":   {"Binance", "金融"},
	"bnbstatic.com": {"Binance", "金融"},
	"okx.com":       {"OKX", "金融"},
	"bybit.com":     {"Bybit", "金融"},
	"stripe.com":    {"Stripe", "金融"},
	"stripecdn.com": {"Stripe", "金融"},
	"paypal.com":    {"PayPal", "金融"},

	// 基础设施
	"apple.com":          {"Apple / iCloud", "基础设施"},
	"icloud.com":         {"Apple / iCloud", "基础设施"},
	"mzstatic.com":       {"Apple / iCloud", "基础设施"},
	"aaplimg.com":        {"Apple / iCloud", "基础设施"},
	"push.apple.com":     {"Apple / iCloud", "基础设施"},
	"microsoft.com":      {"Microsoft", "基础设施"},
	"windows.com":        {"Microsoft", "基础设施"},
	"windowsupdate.com":  {"Microsoft", "基础设施"},
	"live.com":           {"Microsoft", "基础设施"},
	"office.com":         {"Microsoft", "基础设施"},
	"office.net":         {"Microsoft", "基础设施"},
	"msftncsi.com":       {"Microsoft", "基础设施"},
	"msn.com":            {"Microsoft", "基础设施"},
	"googleapis.com":     {"Google 服务", "基础设施"},
	"gvt2.com":           {"Google 服务", "基础设施"},
	"gvt1.com":           {"Google 服务", "基础设施"},
	"1e100.net":          {"Google 服务", "基础设施"},
	"amazonaws.com":      {"AWS", "基础设施"},
	"cloudfront.net":     {"CloudFront", "基础设施"},
	"fastly.net":         {"Fastly", "基础设施"},
	"akamai.net":         {"Akamai", "基础设施"},
	"akamaized.net":      {"Akamai", "基础设施"},
	"pool.ntp.org":       {"NTP", "基础设施"},
}

// classifySite resolves a (brand, category) for a host by longest-suffix match
// against the site registry. If no match is found, falls back based on routing.
func classifySite(host, outbound, ruleGroup string) (brand, category string) {
	// Try exact match, then drop leftmost label repeatedly.
	h := host
	for {
		if e, ok := siteRegistry[h]; ok {
			return e.Brand, e.Category
		}
		dot := strings.IndexByte(h, '.')
		if dot < 0 || dot == len(h)-1 {
			break
		}
		h = h[dot+1:]
	}
	// Fallback.
	if outbound == "DIRECT" || ruleGroup == "DIRECT" || ruleGroup == "直连优先" {
		return "", "国内直连"
	}
	return "", "其他"
}
