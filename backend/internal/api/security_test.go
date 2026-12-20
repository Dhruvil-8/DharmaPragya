package api

import (
	"net/http/httptest"
	"testing"
)

func TestValidateTokenFailsClosedWithoutSecret(t *testing.T) {
	t.Setenv("FRONTEND_SECRET", "")
	t.Setenv("ALLOW_NO_TOKEN", "")
	req := httptest.NewRequest("GET", "/api/search?q=x", nil)
	if validateToken(req) {
		t.Fatal("empty FRONTEND_SECRET must fail closed, got allow")
	}

	t.Setenv("ALLOW_NO_TOKEN", "true")
	if !validateToken(req) {
		t.Fatal("ALLOW_NO_TOKEN=true should allow tokenless requests (local dev only)")
	}
}

func TestValidateTokenWithSecret(t *testing.T) {
	t.Setenv("FRONTEND_SECRET", "test-secret-0123456789abcdef")
	t.Setenv("ALLOW_NO_TOKEN", "")

	noToken := httptest.NewRequest("GET", "/api/search?q=x", nil)
	if validateToken(noToken) {
		t.Fatal("request without token must be rejected when secret is set")
	}

	wrong := httptest.NewRequest("GET", "/api/search?q=x", nil)
	wrong.Header.Set("X-App-Token", "wrong-secret-0123456789abcde")
	if validateToken(wrong) {
		t.Fatal("request with wrong token must be rejected")
	}

	ok := httptest.NewRequest("GET", "/api/search?q=x", nil)
	ok.Header.Set("X-App-Token", "test-secret-0123456789abcdef")
	if !validateToken(ok) {
		t.Fatal("request with correct token must be allowed")
	}
}
