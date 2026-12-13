package server

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestExtractTokenCookieNamesAndPrecedence(t *testing.T) {
	req := func(cookies ...*http.Cookie) *http.Request {
		r := httptest.NewRequest(http.MethodGet, "/api/tasks", nil)
		for _, c := range cookies {
			r.AddCookie(c)
		}
		return r
	}
	if got := extractToken(req(&http.Cookie{Name: "scantool_token", Value: "new"})); got != "new" {
		t.Fatalf("scantool_token: got %q", got)
	}
	// Sessions created before the rename must stay signed in.
	if got := extractToken(req(&http.Cookie{Name: "scopeweaver_token", Value: "pre"})); got != "pre" {
		t.Fatalf("pre-rename scopeweaver_token: got %q", got)
	}
	if got := extractToken(req(&http.Cookie{Name: "artex_token", Value: "up"})); got != "up" {
		t.Fatalf("upstream artex_token: got %q", got)
	}
	both := req(&http.Cookie{Name: "artex_token", Value: "up"}, &http.Cookie{Name: "scopeweaver_token", Value: "pre"}, &http.Cookie{Name: "scantool_token", Value: "new"})
	if got := extractToken(both); got != "new" {
		t.Fatalf("scantool_token must win, got %q", got)
	}
	r := req(&http.Cookie{Name: "scopeweaver_token", Value: "pre"})
	r.Header.Set("Authorization", "Bearer header")
	if got := extractToken(r); got != "header" {
		t.Fatalf("Authorization header must win, got %q", got)
	}
}
