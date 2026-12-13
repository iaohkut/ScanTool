package server

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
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

func TestAdminUsernameAcceptsCurrentAndLegacyNames(t *testing.T) {
	for _, name := range []string{"admin", "ARTEX"} {
		if !isAdminUsername(name) {
			t.Errorf("%q must be accepted as the administrator username", name)
		}
	}
	for _, name := range []string{"", "Admin", "ADMIN", "artex", "admin ", "root"} {
		if isAdminUsername(name) {
			t.Errorf("%q must not be accepted as the administrator username", name)
		}
	}
}

func TestSignedTokenNamesCurrentAdminAndStaysValid(t *testing.T) {
	key := []byte("0123456789abcdef0123456789abcdef")
	tok, err := signJWT(key)
	if err != nil {
		t.Fatal(err)
	}
	if !verifyJWT(tok, key) {
		t.Fatal("freshly signed token must verify")
	}
	claims := jwt.RegisteredClaims{}
	if _, _, err := jwt.NewParser().ParseUnverified(tok, &claims); err != nil {
		t.Fatal(err)
	}
	if claims.Subject != AdminUsername {
		t.Fatalf("token subject = %q, want %q", claims.Subject, AdminUsername)
	}
	// Sessions issued before the change carry sub "ARTEX" and must stay signed in.
	legacy, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.RegisteredClaims{
		Subject:   "ARTEX",
		ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
	}).SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	if !verifyJWT(legacy, key) {
		t.Fatal("a pre-change token with sub ARTEX must still verify")
	}
}
