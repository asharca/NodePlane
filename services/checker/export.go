// services/checker/export.go
package checker

import (
	"context"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	settingssvc "subs-check-re/services/settings"
	subsvc "subs-check-re/services/subscription"
)

// Exporter renders the export response for a given (subscriptionID, userID)
// pair. Each adapter knows which loader to call (proxies vs. server-addresses)
// and how to format the output. Adapters live in this file because each is
// small enough that splitting them across files would be more noise than locality.
type Exporter interface {
	ContentType() string
	// Filename returns the file name for Content-Disposition, or "" to skip the header.
	Filename(opts ExportOpts) string
	// Export loads the necessary data and writes the response body.
	Export(ctx context.Context, w http.ResponseWriter, subscriptionID, userID string, opts ExportOpts) error
}

// ExportFilter narrows and re-ranks exported proxies for scenario-specific
// Mihomo proxy-providers (e.g. Pool-Relay, Pool-AI, Pool-Google-AI, Pool-Fast, Pool-General).
type ExportFilter struct {
	Top              int
	FallbackTop      int
	MinSpeedKbps     int
	MaxLatencyMs     int
	Platforms        []string
	Countries        []string
	ExcludeCountries []string
	PreferCountries  []string
	IncludeSubs      []string
	ExcludeSubs      []string
	ExcludeName      string
	ExcludeInfo      bool
	CleanIP          bool
	DedupIP          bool
	PerSubMax        int
	PerCountryMax    int
	PerServerMax     int
	StableName       bool
	StickyHead       bool
	Sort             string // "", "score", "ai_clean", "speed_desc", "latency_asc"
	excludeRe        *regexp.Regexp
}

func (f ExportFilter) active() bool {
	return f.Top > 0 ||
		f.FallbackTop > 0 ||
		f.MinSpeedKbps > 0 ||
		f.MaxLatencyMs > 0 ||
		len(f.Platforms) > 0 ||
		len(f.Countries) > 0 ||
		len(f.ExcludeCountries) > 0 ||
		len(f.PreferCountries) > 0 ||
		len(f.IncludeSubs) > 0 ||
		len(f.ExcludeSubs) > 0 ||
		f.ExcludeName != "" ||
		f.ExcludeInfo ||
		f.CleanIP ||
		f.DedupIP ||
		f.PerSubMax > 0 ||
		f.PerCountryMax > 0 ||
		f.PerServerMax > 0 ||
		f.StableName ||
		f.StickyHead ||
		f.Sort != ""
}

// ExportOpts carries target-specific knobs (e.g. RouterOS list name) plus
// metadata and optional quality-gating filters.
type ExportOpts struct {
	ListName string
	ClientIP string
	Filter   ExportFilter
}

// exporters is the dispatch table. New formats register here.
var exporters = map[string]Exporter{
	"clash":         clashExporter{},
	"base64":        base64Exporter{},
	"routeros":      routerOSExporter{},
	"mihomo-direct": mihomoDirectRulesExporter{},
}

// Export generates a subscription link from the latest completed check results.
// If subscriptionID is "all", combines nodes from all subscriptions.
//
// Supported targets: clash (default), base64, routeros
// For routeros target, use ?list=<address-list-name> (default: clash_servers)
// Optional quality-gate params: top, fallback_top, min_speed, max_latency,
// platforms, countries, include_subs, exclude_subs, exclude_name, sort.
//
//encore:api public raw method=GET path=/export/:subscriptionID
func Export(w http.ResponseWriter, req *http.Request) {
	parts := strings.Split(strings.Trim(req.URL.Path, "/"), "/")
	if len(parts) < 2 {
		http.Error(w, "invalid path", http.StatusBadRequest)
		return
	}
	dispatchExport(w, req, parts[1])
}

// ExportAll is a testable wrapper around the export-all path.
func ExportAll(w http.ResponseWriter, req *http.Request) {
	dispatchExport(w, req, "all")
}

func parseCSVParam(raw string, lower bool) []string {
	var out []string
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if lower {
			part = strings.ToLower(part)
		} else {
			part = strings.ToUpper(part)
		}
		out = append(out, part)
	}
	return out
}

func parsePositiveInt(raw string) int {
	if raw == "" {
		return 0
	}
	v, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || v <= 0 {
		return 0
	}
	return v
}

func parseBoolParam(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

func parseExportFilter(req *http.Request) (ExportFilter, error) {
	q := req.URL.Query()
	f := ExportFilter{
		Top:              parsePositiveInt(q.Get("top")),
		FallbackTop:      parsePositiveInt(q.Get("fallback_top")),
		MinSpeedKbps:     parsePositiveInt(q.Get("min_speed")),
		MaxLatencyMs:     parsePositiveInt(q.Get("max_latency")),
		Platforms:        parseCSVParam(q.Get("platforms"), true),
		Countries:        parseCSVParam(q.Get("countries"), false),
		ExcludeCountries: parseCSVParam(q.Get("exclude_countries"), false),
		PreferCountries:  parseCSVParam(q.Get("prefer_countries"), false),
		IncludeSubs:      parseCSVParam(q.Get("include_subs"), true),
		ExcludeSubs:      parseCSVParam(q.Get("exclude_subs"), true),
		ExcludeName:      strings.TrimSpace(q.Get("exclude_name")),
		ExcludeInfo:      parseBoolParam(q.Get("exclude_info")),
		CleanIP:          parseBoolParam(q.Get("clean_ip")),
		DedupIP:          parseBoolParam(q.Get("dedup_ip")),
		PerSubMax:        parsePositiveInt(q.Get("per_sub_max")),
		PerCountryMax:    parsePositiveInt(q.Get("per_country_max")),
		PerServerMax:     parsePositiveInt(q.Get("per_server_max")),
		StableName:       parseBoolParam(q.Get("stable_name")),
		StickyHead:       parseBoolParam(q.Get("sticky_head")),
		Sort:             strings.ToLower(strings.TrimSpace(q.Get("sort"))),
	}
	if f.Sort != "" && f.Sort != "score" && f.Sort != "ai_clean" && f.Sort != "speed_desc" && f.Sort != "latency_asc" {
		return f, fmt.Errorf("invalid sort %q", f.Sort)
	}
	if f.ExcludeName != "" {
		re, err := regexp.Compile(f.ExcludeName)
		if err != nil {
			return f, fmt.Errorf("invalid exclude_name regex: %w", err)
		}
		f.excludeRe = re
	}
	return f, nil
}

func dispatchExport(w http.ResponseWriter, req *http.Request, subscriptionID string) {
	ctx := req.Context()

	token := req.URL.Query().Get("token")
	if token == "" {
		http.Error(w, "token required", http.StatusUnauthorized)
		return
	}
	userResp, err := settingssvc.GetUserIDByAPIKey(ctx, token)
	if err != nil {
		http.Error(w, "invalid token", http.StatusUnauthorized)
		return
	}

	filter, err := parseExportFilter(req)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	target := req.URL.Query().Get("target")
	if target == "" {
		target = "clash"
	}
	exporter, ok := exporters[target]
	if !ok {
		exporter = exporters["clash"]
	}

	opts := ExportOpts{
		ListName: req.URL.Query().Get("list"),
		ClientIP: clientIP(req),
		Filter:   filter,
	}
	if opts.ListName == "" {
		opts.ListName = "clash_servers"
	}

	w.Header().Set("Content-Type", exporter.ContentType())
	if fn := exporter.Filename(opts); fn != "" {
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, fn))
	}

	if err := exporter.Export(ctx, w, subscriptionID, userResp.UserID, opts); err != nil {
		// Headers may already be flushed by Render; best-effort error reporting.
		_, _ = fmt.Fprintf(w, "\n# export error: %v\n", err)
	}
}

// --- Adapters ---

type clashExporter struct{}

func (clashExporter) ContentType() string          { return "text/yaml; charset=utf-8" }
func (clashExporter) Filename(_ ExportOpts) string { return "" }
func (clashExporter) Export(ctx context.Context, w http.ResponseWriter, subID, userID string, opts ExportOpts) error {
	proxies, err := loadExportProxiesWithFilter(ctx, subID, userID, opts.Filter)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return nil
	}
	logExport(ctx, subID, userID, opts.ClientIP)
	return renderClash(w, proxies)
}

type base64Exporter struct{}

func (base64Exporter) ContentType() string          { return "text/plain; charset=utf-8" }
func (base64Exporter) Filename(_ ExportOpts) string { return "" }
func (base64Exporter) Export(ctx context.Context, w http.ResponseWriter, subID, userID string, opts ExportOpts) error {
	proxies, err := loadExportProxiesWithFilter(ctx, subID, userID, opts.Filter)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return nil
	}
	logExport(ctx, subID, userID, opts.ClientIP)
	return renderBase64(w, proxies)
}

type routerOSExporter struct{}

func (routerOSExporter) ContentType() string { return "text/plain; charset=utf-8" }
func (routerOSExporter) Filename(opts ExportOpts) string {
	return opts.ListName + ".rsc"
}
func (routerOSExporter) Export(ctx context.Context, w http.ResponseWriter, subID, userID string, opts ExportOpts) error {
	servers, notFound, err := latestServerAddresses(ctx, subID, userID)
	if notFound {
		http.Error(w, "subscription not found", http.StatusNotFound)
		return nil
	}
	if err != nil {
		http.Error(w, "db error", http.StatusInternalServerError)
		return nil
	}
	return renderRouterOS(w, servers, opts.ListName)
}

type mihomoDirectRulesExporter struct{}

func (mihomoDirectRulesExporter) ContentType() string          { return "text/plain; charset=utf-8" }
func (mihomoDirectRulesExporter) Filename(_ ExportOpts) string { return "" }
func (mihomoDirectRulesExporter) Export(ctx context.Context, w http.ResponseWriter, subID, userID string, _ ExportOpts) error {
	servers, notFound, err := latestServerAddresses(ctx, subID, userID)
	if notFound {
		http.Error(w, "subscription not found", http.StatusNotFound)
		return nil
	}
	if err != nil {
		http.Error(w, "db error", http.StatusInternalServerError)
		return nil
	}
	return renderMihomoDirectRulesContext(ctx, w, servers)
}

// loadExportProxies fetches the per-user export tag config once, then routes
// single-vs-all to the right loader.
func loadExportProxies(ctx context.Context, subID, userID string) ([]map[string]any, error) {
	return loadExportProxiesWithFilter(ctx, subID, userID, ExportFilter{})
}

func loadExportProxiesWithFilter(ctx context.Context, subID, userID string, filter ExportFilter) ([]map[string]any, error) {
	cfg, err := settingssvc.GetExportTagsForUser(ctx, userID)
	if err != nil || cfg == nil {
		// On a settings-service error, fall back to full defaults so export
		// names stay consistent (not just the speed tag).
		d := settingssvc.DefaultExportTags()
		cfg = &d
	}
	if subID == "all" {
		return latestUsableProxiesAcrossAllSubsFiltered(ctx, userID, *cfg, filter)
	}
	prefs := exportPrefs{Sort: "speed_desc"}
	if sub, err := subsvc.GetSubscriptionByID(ctx, &subsvc.GetByIDParams{ID: subID}); err == nil {
		prefs = exportPrefs{IncludeDead: sub.ExportIncludeDead, Sort: sub.ExportSort}
	}
	return latestUsableProxiesFiltered(ctx, subID, userID, *cfg, prefs, filter)
}
