package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type mihomoClient struct {
	baseURL string
	secret  string
	http    *http.Client
}

func newMihomoClient(baseURL, secret string) *mihomoClient {
	return &mihomoClient{
		baseURL: strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		secret:  strings.TrimSpace(secret),
		http:    &http.Client{Timeout: 12 * time.Second},
	}
}

type MihomoVersion struct {
	Version string `json:"version"`
	Meta    bool   `json:"meta"`
}

type MihomoDelayEntry struct {
	Time  string `json:"time"`
	Delay int    `json:"delay"`
}

type MihomoProxy struct {
	Name    string             `json:"name"`
	Type    string             `json:"type"`
	Alive   bool               `json:"alive"`
	Now     string             `json:"now"`
	All     []string           `json:"all"`
	History []MihomoDelayEntry `json:"history"`
	UDP     bool               `json:"udp"`
	Dialer  string             `json:"dialer-proxy"`
}

type mihomoProxiesEnvelope struct {
	Proxies map[string]MihomoProxy `json:"proxies"`
}

type MihomoProvider struct {
	Name        string        `json:"name"`
	Type        string        `json:"type"`
	VehicleType string        `json:"vehicleType"`
	UpdatedAt   string        `json:"updatedAt"`
	Proxies     []MihomoProxy `json:"proxies"`
}

type mihomoProvidersEnvelope struct {
	Providers map[string]MihomoProvider `json:"providers"`
}

type MihomoConnectionMetadata struct {
	Network         string `json:"network"`
	Type            string `json:"type"`
	SourceIP        string `json:"sourceIP"`
	DestinationIP   string `json:"destinationIP"`
	SourcePort      string `json:"sourcePort"`
	DestinationPort string `json:"destinationPort"`
	Host            string `json:"host"`
	Process         string `json:"process"`
	InboundName     string `json:"inboundName"`
	InboundUser     string `json:"inboundUser"`
	InboundIP       string `json:"inboundIP"`
}

type MihomoConnection struct {
	ID          string                   `json:"id"`
	Metadata    MihomoConnectionMetadata `json:"metadata"`
	Upload      int64                    `json:"upload"`
	Download    int64                    `json:"download"`
	Start       string                   `json:"start"`
	Chains      []string                 `json:"chains"`
	Rule        string                   `json:"rule"`
	RulePayload string                   `json:"rulePayload"`
}

type MihomoConnectionsResponse struct {
	DownloadTotal int64              `json:"downloadTotal"`
	UploadTotal   int64              `json:"uploadTotal"`
	Connections   []MihomoConnection `json:"connections"`
}

type MihomoRuleExtra struct {
	Disabled  bool   `json:"disabled"`
	HitCount  int64  `json:"hitCount"`
	HitAt     string `json:"hitAt"`
	MissCount int64  `json:"missCount"`
	MissAt    string `json:"missAt"`
}

type MihomoRule struct {
	Index   int              `json:"index"`
	Type    string           `json:"type"`
	Payload string           `json:"payload"`
	Proxy   string           `json:"proxy"`
	Size    int              `json:"size"`
	Extra   *MihomoRuleExtra `json:"extra,omitempty"`
}

type mihomoRulesEnvelope struct {
	Rules []MihomoRule `json:"rules"`
}

type MihomoRuleProvider struct {
	Name        string `json:"name"`
	Behavior    string `json:"behavior"`
	Format      string `json:"format"`
	RuleCount   int    `json:"ruleCount"`
	Type        string `json:"type"`
	VehicleType string `json:"vehicleType"`
	UpdatedAt   string `json:"updatedAt"`
}

type mihomoRuleProvidersEnvelope struct {
	Providers map[string]MihomoRuleProvider `json:"providers"`
}

func (c *mihomoClient) doJSON(ctx context.Context, method, path string, body any, out any) error {
	return c.doJSONWithClient(ctx, c.http, method, path, body, out)
}

func (c *mihomoClient) doJSONWithClient(ctx context.Context, httpClient *http.Client, method, path string, body any, out any) error {
	if c.baseURL == "" {
		return fmt.Errorf("mihomo_api_url is not configured")
	}
	var bodyReader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return err
		}
		bodyReader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, bodyReader)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.secret != "" {
		req.Header.Set("Authorization", "Bearer "+c.secret)
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	respBytes, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := strings.TrimSpace(string(respBytes))
		if msg == "" {
			msg = resp.Status
		}
		return fmt.Errorf("mihomo %s %s failed (%d): %s", method, path, resp.StatusCode, msg)
	}
	if out != nil && len(respBytes) > 0 {
		if err := json.Unmarshal(respBytes, out); err != nil {
			return fmt.Errorf("decode mihomo response: %w", err)
		}
	}
	return nil
}

func (c *mihomoClient) GetVersion(ctx context.Context) (*MihomoVersion, error) {
	var v MihomoVersion
	if err := c.doJSON(ctx, http.MethodGet, "/version", nil, &v); err != nil {
		return nil, err
	}
	return &v, nil
}

func (c *mihomoClient) GetProxies(ctx context.Context) (map[string]MihomoProxy, error) {
	var env mihomoProxiesEnvelope
	if err := c.doJSON(ctx, http.MethodGet, "/proxies", nil, &env); err != nil {
		return nil, err
	}
	return env.Proxies, nil
}

func (c *mihomoClient) SelectProxy(ctx context.Context, groupName, targetName string) error {
	path := "/proxies/" + url.PathEscape(groupName)
	return c.doJSON(ctx, http.MethodPut, path, map[string]string{"name": targetName}, nil)
}

func (c *mihomoClient) TestDelay(ctx context.Context, proxyName, testURL string, timeoutMs int) (int, error) {
	if testURL == "" {
		testURL = "https://www.gstatic.com/generate_204"
	}
	if timeoutMs <= 0 {
		timeoutMs = 5000
	}
	q := url.Values{}
	q.Set("url", testURL)
	q.Set("timeout", fmt.Sprintf("%d", timeoutMs))
	path := "/proxies/" + url.PathEscape(proxyName) + "/delay?" + q.Encode()
	var res struct {
		Delay int `json:"delay"`
	}
	if err := c.doJSON(ctx, http.MethodGet, path, nil, &res); err != nil {
		return 0, err
	}
	return res.Delay, nil
}

func (c *mihomoClient) GetProviders(ctx context.Context) (map[string]MihomoProvider, error) {
	var env mihomoProvidersEnvelope
	if err := c.doJSON(ctx, http.MethodGet, "/providers/proxies", nil, &env); err != nil {
		return nil, err
	}
	return env.Providers, nil
}

func (c *mihomoClient) RefreshProvider(ctx context.Context, providerName string) error {
	path := "/providers/proxies/" + url.PathEscape(providerName)
	return c.doJSON(ctx, http.MethodPut, path, nil, nil)
}

func (c *mihomoClient) GetConnections(ctx context.Context) (*MihomoConnectionsResponse, error) {
	var res MihomoConnectionsResponse
	if err := c.doJSON(ctx, http.MethodGet, "/connections", nil, &res); err != nil {
		return nil, err
	}
	return &res, nil
}

func (c *mihomoClient) CloseConnection(ctx context.Context, id string) error {
	return c.doJSON(ctx, http.MethodDelete, "/connections/"+url.PathEscape(id), nil, nil)
}

func (c *mihomoClient) CloseAllConnections(ctx context.Context) error {
	return c.doJSON(ctx, http.MethodDelete, "/connections", nil, nil)
}

func (c *mihomoClient) GetRules(ctx context.Context) ([]MihomoRule, error) {
	var env mihomoRulesEnvelope
	if err := c.doJSON(ctx, http.MethodGet, "/rules", nil, &env); err != nil {
		return nil, err
	}
	return env.Rules, nil
}

func (c *mihomoClient) SetRulesDisabled(ctx context.Context, updates map[string]bool) error {
	if len(updates) == 0 {
		return nil
	}
	return c.doJSON(ctx, http.MethodPatch, "/rules/disable", updates, nil)
}

func (c *mihomoClient) ReloadConfig(ctx context.Context) error {
	hc := &http.Client{Timeout: 45 * time.Second}
	return c.doJSONWithClient(ctx, hc, http.MethodPut, "/configs?force=true", map[string]string{
		"path":    "",
		"payload": "",
	}, nil)
}

func (c *mihomoClient) GetRuleProviders(ctx context.Context) (map[string]MihomoRuleProvider, error) {
	var env mihomoRuleProvidersEnvelope
	if err := c.doJSON(ctx, http.MethodGet, "/providers/rules", nil, &env); err != nil {
		return nil, err
	}
	return env.Providers, nil
}

func (c *mihomoClient) RefreshRuleProvider(ctx context.Context, name string) error {
	hc := &http.Client{Timeout: 30 * time.Second}
	path := "/providers/rules/" + url.PathEscape(name)
	return c.doJSONWithClient(ctx, hc, http.MethodPut, path, nil, nil)
}
