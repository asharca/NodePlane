package checker

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

type probeTestRoundTripFunc func(*http.Request) (*http.Response, error)

func (f probeTestRoundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestProbeLatency_Requires2xxAndUsesHead(t *testing.T) {
	var gotMethod, gotURL string
	okClient := &http.Client{Transport: probeTestRoundTripFunc(func(req *http.Request) (*http.Response, error) {
		gotMethod = req.Method
		gotURL = req.URL.String()
		return &http.Response{
			StatusCode: http.StatusNoContent,
			Body:       http.NoBody,
			Header:     make(http.Header),
			Request:    req,
		}, nil
	})}

	alive, ms := probeLatency(context.Background(), okClient, "")
	if !alive || ms <= 0 {
		t.Fatalf("HTTP 204 must be alive with positive latency, got alive=%v ms=%d", alive, ms)
	}
	if gotMethod != http.MethodHead {
		t.Fatalf("probe method = %s, want HEAD", gotMethod)
	}
	if gotURL != defaultAliveTestURL {
		t.Fatalf("default probe URL = %q, want %q", gotURL, defaultAliveTestURL)
	}

	badGatewayClient := &http.Client{Transport: probeTestRoundTripFunc(func(req *http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusBadGateway,
			Body:       http.NoBody,
			Header:     make(http.Header),
			Request:    req,
		}, nil
	})}
	if alive, ms := probeLatency(context.Background(), badGatewayClient, ""); alive || ms != 0 {
		t.Fatalf("HTTP 502 must be rejected as dead, got alive=%v ms=%d", alive, ms)
	}
}

func TestProbeLatency_RejectsAndDoesNotFollowRedirect(t *testing.T) {
	followed := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/redirected" {
			followed = true
			w.WriteHeader(http.StatusNoContent)
			return
		}
		http.Redirect(w, req, "/redirected", http.StatusFound)
	}))
	defer server.Close()

	alive, _ := probeLatency(context.Background(), server.Client(), server.URL)
	if alive {
		t.Fatal("302 redirect response must be rejected (captive portal / hijack)")
	}
	if followed {
		t.Fatal("latency probe must not follow redirects")
	}
}
