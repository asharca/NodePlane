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
// (OCSP, CRL, connectivity probes, reverse DNS, local discovery, NTP, etc.)
// and should be excluded from analytics.
func isNoiseTrafficHost(host string) bool {
	if host == "" {
		return true
	}
	if !strings.Contains(host, ".") {
		return true
	}
	// Exact matches.
	switch host {
	case "connectivitycheck.gstatic.com",
		"captive.apple.com",
		"cp.cloudflare.com",
		"ctldl.windowsupdate.com",
		"_dns.resolver.arpa",
		"time.apple.com",
		"time.windows.com",
		"ntp.aliyun.com":
		return true
	}
	// Prefix matches.
	if strings.HasPrefix(host, "ocsp.") || strings.HasPrefix(host, "crl.") {
		return true
	}
	// Suffix matches.
	for _, suf := range []string{
		".lencr.org",
		".in-addr.arpa",
		".ip6.arpa",
		".local",
		".lan",
		".home.arpa",
	} {
		if strings.HasSuffix(host, suf) {
			return true
		}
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
	"gemini.google.com":                        {"Gemini / Google", "AI"},
	"gemini.google":                            {"Gemini / Google", "AI"},
	"gemini.gstatic.com":                       {"Gemini / Google", "AI"},
	"geminiweb-pa.clients6.google.com":         {"Gemini / Google", "AI"},
	"aistudio.google.com":                      {"Gemini / Google", "AI"},
	"generativelanguage.googleapis.com":        {"Gemini / Google", "AI"},
	"alkalimakersuite-pa.clients6.google.com":  {"Gemini / Google", "AI"},
	"aisandbox-pa.googleapis.com":              {"Gemini / Google", "AI"},
	"deepmind.google":                          {"Gemini / Google", "AI"},
	"antigravity.google":                       {"Antigravity / Google AI", "AI"},
	"antigravity.google.com":                   {"Antigravity / Google AI", "AI"},
	"daily-cloudcode-pa.googleapis.com":        {"Antigravity / Google AI", "AI"},
	"cloudcode-pa.googleapis.com":              {"Antigravity / Google AI", "AI"},
	"aicode.googleapis.com":                    {"Antigravity / Google AI", "AI"},
	"jetski-webchannel.googleapis.com":         {"Antigravity / Google AI", "AI"},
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
	"doubao.com":                          {"豆包", "AI"},
	"moonshot.cn":                         {"Kimi", "AI"},
	"tongyi.aliyun.com":                   {"通义千问", "AI"},
	"qianwen.aliyun.com":                  {"通义千问", "AI"},
	"yuanbao.tencent.com":                 {"腾讯元宝", "AI"},
	"chatglm.cn":                          {"智谱清言", "AI"},
	"zhipuai.cn":                          {"智谱清言", "AI"},
	"yiyan.baidu.com":                     {"文心一言", "AI"},
	"coze.cn":                             {"扣子", "AI"},

	// 办公
	"dingtalk.com":        {"钉钉", "办公"},
	"feishu.cn":           {"飞书", "办公"},
	"feishu.net":          {"飞书", "办公"},
	"larkoffice.com":      {"飞书", "办公"},
	"work.weixin.qq.com":  {"企业微信", "办公"},
	"wecom.work":          {"企业微信", "办公"},
	"wps.cn":              {"WPS / 金山文档", "办公"},
	"kdocs.cn":            {"WPS / 金山文档", "办公"},
	"yuque.com":           {"语雀", "办公"},
	"meeting.tencent.com": {"腾讯会议", "办公"},
	"voovmeeting.com":     {"腾讯会议", "办公"},
	"zoom.us":             {"Zoom", "办公"},
	"figma.com":           {"Figma", "办公"},
	"notion.so":           {"Notion", "办公"},
	"lanhuapp.com":        {"蓝湖", "办公"},
	"mastergo.com":        {"MasterGo", "办公"},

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
	"csdn.net":            {"CSDN", "开发"},
	"juejin.cn":           {"掘金", "开发"},
	"cnblogs.com":         {"博客园", "开发"},
	"gitee.com":           {"Gitee", "开发"},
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
	"bilibili.com":      {"哔哩哔哩", "影音"},
	"hdslb.com":         {"哔哩哔哩", "影音"},
	"twitch.tv":         {"Twitch", "影音"},
	"douyin.com":        {"抖音", "影音"},
	"douyinvod.com":     {"抖音", "影音"},
	"douyinpic.com":     {"抖音", "影音"},
	"iesdouyin.com":     {"抖音", "影音"},
	"amemv.com":         {"抖音", "影音"},
	"kuaishou.com":      {"快手", "影音"},
	"kwimgs.com":        {"快手", "影音"},
	"iqiyi.com":         {"爱奇艺", "影音"},
	"qiyipic.com":       {"爱奇艺", "影音"},
	"v.qq.com":          {"腾讯视频", "影音"},
	"youku.com":         {"优酷", "影音"},
	"mgtv.com":          {"芒果TV", "影音"},
	"music.163.com":     {"网易云音乐", "影音"},
	"y.qq.com":          {"QQ音乐", "影音"},
	"huya.com":          {"虎牙", "影音"},
	"douyu.com":         {"斗鱼", "影音"},
	"steampowered.com":  {"Steam", "影音"},
	"steamstatic.com":   {"Steam", "影音"},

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
	"linkedin.com":     {"LinkedIn", "社交"},
	"threads.net":      {"Threads", "社交"},
	"weixin.qq.com":    {"微信", "社交"},
	"wechat.com":       {"微信", "社交"},
	"qpic.cn":          {"微信", "社交"},
	"qq.com":           {"QQ", "社交"},
	"qlogo.cn":         {"QQ", "社交"},
	"weibo.com":        {"微博", "社交"},
	"weibo.cn":         {"微博", "社交"},
	"xiaohongshu.com":  {"小红书", "社交"},
	"xhscdn.com":       {"小红书", "社交"},
	"zhihu.com":        {"知乎", "社交"},
	"zhimg.com":        {"知乎", "社交"},
	"douban.com":       {"豆瓣", "社交"},
	"tieba.baidu.com":  {"百度贴吧", "社交"},

	// 搜索
	"google.com":     {"Google", "搜索"},
	"google.com.hk":  {"Google", "搜索"},
	"gstatic.com":    {"Google", "搜索"},
	"bing.com":       {"Bing", "搜索"},
	"baidu.com":      {"百度", "搜索"},
	"duckduckgo.com": {"DuckDuckGo", "搜索"},
	"sogou.com":      {"搜狗", "搜索"},
	"so.com":         {"360搜索", "搜索"},
	"toutiao.com":    {"今日头条", "搜索"},
	"sina.com.cn":    {"新浪", "搜索"},
	"163.com":        {"网易", "搜索"},
	"sohu.com":       {"搜狐", "搜索"},
	"ifeng.com":      {"凤凰网", "搜索"},

	// 购物
	"taobao.com":    {"淘宝 / 天猫", "购物"},
	"tmall.com":     {"淘宝 / 天猫", "购物"},
	"jd.com":        {"京东", "购物"},
	"360buyimg.com": {"京东", "购物"},
	"pinduoduo.com": {"拼多多", "购物"},
	"yangkeduo.com": {"拼多多", "购物"},
	"meituan.com":   {"美团", "购物"},
	"ele.me":        {"饿了么", "购物"},
	"ctrip.com":     {"携程", "购物"},
	"12306.cn":      {"12306", "购物"},
	"amap.com":      {"高德地图", "购物"},
	"autonavi.com":  {"高德地图", "购物"},
	"map.baidu.com": {"百度地图", "购物"},
	"dianping.com":  {"大众点评", "购物"},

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
	if outbound == "DIRECT" || outbound == "国内直连" || ruleGroup == "DIRECT" || ruleGroup == "直连优先" || ruleGroup == "ROS-直连" {
		return "", "国内直连"
	}
	if ruleGroup == "DNS" && (strings.HasSuffix(host, ".cn") || outbound == "国内直连") {
		return "", "国内直连"
	}
	return "", "其他"
}
