package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func clearFallbackEnv(t *testing.T) {
	t.Helper()
	for _, k := range []string{"FALLBACK_API_KEY", "FALLBACK_BASE_URL", "FALLBACK_MODEL", "FALLBACK_SITE_URL", "FALLBACK_APP_NAME", "OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENROUTER_API_KEY", "OPENROUTER_API", "OPENROUTER_REFERER", "OPENROUTER_TITLE", "GROQ_API_KEY", "GROK_API"} {
		t.Setenv(k, "")
	}
}

func mockFallbackServer(t *testing.T) *httptest.Server {
	t.Helper()
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		var req oaChatRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if req.Stream {
			w.Header().Set("Content-Type", "text/event-stream")
			for _, txt := range []string{"Hello ", "world"} {
				chunk := oaChatStreamChunk{}
				chunk.Choices = append(chunk.Choices, struct {
					Delta struct {
						Content string `json:"content"`
					} `json:"delta"`
				}{})
				chunk.Choices[0].Delta.Content = txt
				b, _ := json.Marshal(chunk)
				w.Write([]byte("data: " + string(b) + "\n\n"))
			}
			w.Write([]byte("data: [DONE]\n\n"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		resp := oaChatResponse{Model: "mock-model"}
		resp.Choices = append(resp.Choices, struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		}{})
		resp.Choices[0].Message.Content = `{"answer":"ok"}`
		json.NewEncoder(w).Encode(resp)
	})
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	return srv
}

func TestFallbackChatNonStreaming(t *testing.T) {
	srv := mockFallbackServer(t)
	cfg := fallbackConfig{BaseURL: srv.URL + "/v1", APIKey: "test-key", Model: "mock-model"}
	out, err := fallbackChat(context.Background(), cfg, "system", "user")
	if err != nil {
		t.Fatalf("fallbackChat error: %v", err)
	}
	if out != `{"answer":"ok"}` {
		t.Fatalf("unexpected output: %q", out)
	}
}

func TestFallbackChatStreaming(t *testing.T) {
	srv := mockFallbackServer(t)
	cfg := fallbackConfig{BaseURL: srv.URL + "/v1", APIKey: "test-key", Model: "mock-model"}
	var sb strings.Builder
	sent, err := fallbackChatStream(context.Background(), cfg, "system", "user", func(txt string) { sb.WriteString(txt) })
	if err != nil {
		t.Fatalf("fallbackChatStream error: %v", err)
	}
	if !sent {
		t.Fatal("expected sentAny=true")
	}
	if sb.String() != "Hello world" {
		t.Fatalf("unexpected streamed text: %q", sb.String())
	}
}

func TestFallbackConfiguredLogic(t *testing.T) {
	clearFallbackEnv(t)
	if fallbackConfigured() {
		t.Fatal("no key and default remote base should not be configured")
	}

	t.Setenv("FALLBACK_API_KEY", "sk-test")
	if !fallbackConfigured() {
		t.Fatal("FALLBACK_API_KEY set should be configured")
	}
	cfg := fallbackConfigFromEnv()
	if !strings.HasSuffix(cfg.BaseURL, "openrouter.ai/api/v1") {
		t.Fatalf("expected default openrouter base, got %q", cfg.BaseURL)
	}
	if cfg.Model != "openrouter/free" {
		t.Fatalf("expected default openrouter model openrouter/free, got %q", cfg.Model)
	}
	if cfg.SiteURL != "https://dharma-pragya.vercel.app/" {
		t.Fatalf("expected default openrouter site URL, got %q", cfg.SiteURL)
	}
	if cfg.AppName != "DharmaPragya" {
		t.Fatalf("expected default openrouter app name, got %q", cfg.AppName)
	}

	req, err := cfg.newRequest(context.Background(), []byte(`{}`))
	if err != nil {
		t.Fatalf("newRequest error: %v", err)
	}
	if got := req.Header.Get("HTTP-Referer"); got != "https://dharma-pragya.vercel.app/" {
		t.Fatalf("expected HTTP-Referer header, got %q", got)
	}
	if got := req.Header.Get("X-Title"); got != "DharmaPragya" {
		t.Fatalf("expected X-Title header, got %q", got)
	}

	clearFallbackEnv(t)
	t.Setenv("GROK_API", "gsk_test")
	t.Setenv("OPENROUTER_API", "sk-or-test")
	cfgs := fallbackConfigsFromEnv()
	if len(cfgs) != 2 {
		t.Fatalf("expected 2 chained fallback providers, got %d", len(cfgs))
	}
	if !strings.Contains(cfgs[0].BaseURL, "groq.com") || cfgs[0].Model != "qwen/qwen3.8-27b" {
		t.Fatalf("expected Groq qwen/qwen3.8-27b first, got %s (%s)", cfgs[0].BaseURL, cfgs[0].Model)
	}
	if !strings.Contains(cfgs[1].BaseURL, "openrouter.ai") || cfgs[1].Model != "openrouter/free" {
		t.Fatalf("expected OpenRouter openrouter/free second, got %s (%s)", cfgs[1].BaseURL, cfgs[1].Model)
	}

	clearFallbackEnv(t)
	t.Setenv("FALLBACK_BASE_URL", "http://localhost:11434/v1")
	if !fallbackConfigured() {
		t.Fatal("local base without key should be configured (Ollama)")
	}
	if cfg := fallbackConfigFromEnv(); cfg.Model != "llama3.1" {
		t.Fatalf("expected default ollama model llama3.1, got %q", cfg.Model)
	}
}
