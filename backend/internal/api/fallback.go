package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"time"
)

// Fallback AI provider (OpenAI-compatible) used when Gemini is unavailable,
// e.g. the Google Cloud project behind GOOGLE_API_KEY has been suspended.
//
// Configuration via environment:
//   FALLBACK_API_KEY   API key for the explicit fallback provider.
//   FALLBACK_BASE_URL  OpenAI-compatible base URL including version path,
//                      e.g. https://api.groq.com/openai/v1,
//                      https://openrouter.ai/api/v1,
//                      https://api.openai.com/v1,
//                      http://localhost:11434/v1 (local Ollama, no key needed).
//   FALLBACK_MODEL     Model name. Sensible per-provider defaults apply when unset.
//   GROQ_API_KEY / GROK_API            Groq key (base https://api.groq.com/openai/v1, default model qwen/qwen3.8-27b).
//   OPENROUTER_API_KEY / OPENROUTER_API OpenRouter key (base https://openrouter.ai/api/v1, default model openrouter/free).
//   FALLBACK_SITE_URL  Optional HTTP-Referer sent to OpenRouter (default:
//                      https://dharma-pragya.vercel.app/). Also checks OPENROUTER_REFERER.
//   FALLBACK_APP_NAME  Optional X-Title sent to OpenRouter (default: DharmaPragya).
//                      Also checks OPENROUTER_TITLE.

type fallbackConfig struct {
	BaseURL string
	APIKey  string
	Model   string
	SiteURL string
	AppName string
}

func firstEnv(names ...string) string {
	for _, name := range names {
		if v := strings.TrimSpace(os.Getenv(name)); v != "" {
			return v
		}
	}
	return ""
}

func openRouterMeta() (siteURL, appName string) {
	siteURL = firstEnv("FALLBACK_SITE_URL", "OPENROUTER_REFERER")
	if siteURL == "" {
		siteURL = "https://dharma-pragya.vercel.app/"
	}
	appName = firstEnv("FALLBACK_APP_NAME", "OPENROUTER_TITLE")
	if appName == "" {
		appName = "DharmaPragya"
	}
	return siteURL, appName
}

// fallbackConfigsFromEnv returns an ordered chain of configured OpenAI-compatible
// fallback providers. When both Groq and OpenRouter keys are set (without an
// explicit FALLBACK_BASE_URL/FALLBACK_API_KEY override), Groq is tried first
// (higher free daily quota) and OpenRouter is the secondary failover.
func fallbackConfigsFromEnv() []fallbackConfig {
	siteURL, appName := openRouterMeta()
	explicitBase := strings.TrimRight(firstEnv("FALLBACK_BASE_URL", "OPENAI_BASE_URL"), "/")
	explicitKey := firstEnv("FALLBACK_API_KEY", "OPENAI_API_KEY")
	explicitModel := firstEnv("FALLBACK_MODEL")

	groqKey := firstEnv("GROQ_API_KEY", "GROK_API")
	orKey := firstEnv("OPENROUTER_API_KEY", "OPENROUTER_API")

	// Explicit FALLBACK_* / OPENAI_* configuration takes priority.
	if explicitBase != "" || explicitKey != "" {
		base := explicitBase
		if base == "" {
			base = "https://openrouter.ai/api/v1"
		}
		key := explicitKey
		if key == "" && !fallbackIsLocalBase(base) {
			if strings.Contains(base, "groq.com") {
				key = groqKey
			} else if strings.Contains(base, "openrouter.ai") {
				key = orKey
			}
		}
		model := explicitModel
		if model == "" {
			switch {
			case strings.Contains(base, "groq.com"):
				model = "qwen/qwen3.8-27b"
			case strings.Contains(base, "openrouter.ai"):
				model = "openrouter/free"
			case strings.Contains(base, "11434"), strings.Contains(base, "ollama"):
				model = "llama3.1"
			default:
				model = "gpt-4o-mini"
			}
		}
		cfgs := []fallbackConfig{{BaseURL: base, APIKey: key, Model: model, SiteURL: siteURL, AppName: appName}}
		if groqKey != "" && !strings.Contains(base, "groq.com") {
			cfgs = append(cfgs, fallbackConfig{BaseURL: "https://api.groq.com/openai/v1", APIKey: groqKey, Model: "qwen/qwen3.8-27b"})
		}
		if orKey != "" && !strings.Contains(base, "openrouter.ai") {
			cfgs = append(cfgs, fallbackConfig{BaseURL: "https://openrouter.ai/api/v1", APIKey: orKey, Model: "openrouter/free", SiteURL: siteURL, AppName: appName})
		}
		return cfgs
	}

	var cfgs []fallbackConfig
	if groqKey != "" {
		model := explicitModel
		if model == "" {
			model = "qwen/qwen3.8-27b"
		}
		cfgs = append(cfgs, fallbackConfig{
			BaseURL: "https://api.groq.com/openai/v1",
			APIKey:  groqKey,
			Model:   model,
		})
	}
	if orKey != "" {
		model := "openrouter/free"
		if groqKey == "" && explicitModel != "" {
			model = explicitModel
		}
		cfgs = append(cfgs, fallbackConfig{
			BaseURL: "https://openrouter.ai/api/v1",
			APIKey:  orKey,
			Model:   model,
			SiteURL: siteURL,
			AppName: appName,
		})
	}
	return cfgs
}

func fallbackConfigFromEnv() fallbackConfig {
	cfgs := fallbackConfigsFromEnv()
	if len(cfgs) > 0 {
		return cfgs[0]
	}
	siteURL, appName := openRouterMeta()
	return fallbackConfig{
		BaseURL: "https://openrouter.ai/api/v1",
		Model:   "openrouter/free",
		SiteURL: siteURL,
		AppName: appName,
	}
}

func fallbackIsLocalBase(base string) bool {
	return strings.Contains(base, "localhost") ||
		strings.Contains(base, "127.0.0.1") ||
		strings.Contains(base, "0.0.0.0") ||
		strings.Contains(base, "[::1]")
}

// fallbackConfigured reports whether a usable fallback provider is set up.
// Remote providers need an API key; local ones (Ollama) do not.
func fallbackConfigured() bool {
	for _, cfg := range fallbackConfigsFromEnv() {
		if cfg.APIKey != "" || fallbackIsLocalBase(cfg.BaseURL) {
			return true
		}
	}
	return false
}

type oaMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type oaChatRequest struct {
	Model    string      `json:"model"`
	Messages []oaMessage `json:"messages"`
	Stream   bool        `json:"stream,omitempty"`
}

type oaChatResponse struct {
	Model   string `json:"model"`
	Choices []struct {
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	} `json:"choices"`
}

type oaChatStreamChunk struct {
	Choices []struct {
		Delta struct {
			Content string `json:"content"`
		} `json:"delta"`
	} `json:"choices"`
}

func (c fallbackConfig) newRequest(ctx context.Context, payload []byte) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/chat/completions", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if c.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.APIKey)
	}
	if strings.Contains(c.BaseURL, "openrouter.ai") {
		// Attribution headers recommended by OpenRouter.
		if c.SiteURL != "" {
			req.Header.Set("HTTP-Referer", c.SiteURL)
		}
		if c.AppName != "" {
			req.Header.Set("X-Title", c.AppName)
		}
	}
	return req, nil
}

const fallbackRouterInstruction = `Respond with ONLY a single JSON object (no markdown fences, no extra text) with keys: "reasoning" (string), "intent" (string: verse_breakdown | practical_life | quick_definition | deep_philosophy), "is_on_topic" (boolean), "sanskrit_keywords" (array of 3-6 Devanagari words), "english_keywords" (array of 3-6 English terms), "verses" (array of {"source": string, "chapter": integer, "verse": integer}).`

const fallbackSynthInstruction = `Respond with ONLY a single JSON object (no markdown fences, no extra text) with keys: "answer" (string, the full natural markdown response) and "verified_citation_indices" (array of integers, 0-indexed indices of the retrieved verses you actually used; exclude irrelevant ones).`

// fallbackChat performs a non-streaming chat completion and returns the
// assistant's message content.
func fallbackChat(ctx context.Context, cfg fallbackConfig, system, user string) (string, error) {
	payload, err := json.Marshal(oaChatRequest{
		Model: cfg.Model,
		Messages: []oaMessage{
			{Role: "system", Content: system},
			{Role: "user", Content: user},
		},
	})
	if err != nil {
		return "", err
	}
	req, err := cfg.newRequest(ctx, payload)
	if err != nil {
		return "", err
	}
	client := &http.Client{Timeout: 180 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return "", SanitizeError(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return "", SanitizeError(err)
	}
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("fallback provider status %d: %s", resp.StatusCode, SanitizeText(strings.TrimSpace(string(body))))
	}
	var parsed oaChatResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return "", SanitizeError(err)
	}
	if len(parsed.Choices) == 0 || strings.TrimSpace(parsed.Choices[0].Message.Content) == "" {
		return "", fmt.Errorf("fallback provider returned empty response")
	}
	if os.Getenv("DEBUG") == "true" && parsed.Model != "" {
		log.Printf("Fallback chat served by %s (model=%s)", cfg.BaseURL, parsed.Model)
	}
	return parsed.Choices[0].Message.Content, nil
}

// fallbackChatAny tries each configured fallback provider in order until one succeeds.
func fallbackChatAny(ctx context.Context, system, user string) (string, error) {
	cfgs := fallbackConfigsFromEnv()
	if len(cfgs) == 0 {
		return "", fmt.Errorf("no fallback provider configured")
	}
	var lastErr error
	for _, cfg := range cfgs {
		if cfg.APIKey == "" && !fallbackIsLocalBase(cfg.BaseURL) {
			continue
		}
		out, err := fallbackChat(ctx, cfg, system, user)
		if err == nil {
			return out, nil
		}
		lastErr = err
		if os.Getenv("DEBUG") == "true" {
			log.Printf("Fallback provider %s failed: %v", cfg.BaseURL, SanitizeError(err))
		}
	}
	if lastErr == nil {
		return "", fmt.Errorf("no usable fallback provider configured")
	}
	return "", lastErr
}

// fallbackChatStreamAny tries each configured fallback provider in order for streaming.
// Once any chunk has been delivered, it will not switch providers mid-stream.
func fallbackChatStreamAny(ctx context.Context, system, user string, onChunk func(string)) (bool, error) {
	cfgs := fallbackConfigsFromEnv()
	if len(cfgs) == 0 {
		return false, fmt.Errorf("no fallback provider configured")
	}
	var lastErr error
	for _, cfg := range cfgs {
		if cfg.APIKey == "" && !fallbackIsLocalBase(cfg.BaseURL) {
			continue
		}
		sent, err := fallbackChatStream(ctx, cfg, system, user, onChunk)
		if err == nil || sent {
			return sent, err
		}
		lastErr = err
		if os.Getenv("DEBUG") == "true" {
			log.Printf("Fallback streaming provider %s failed: %v", cfg.BaseURL, SanitizeError(err))
		}
	}
	if lastErr == nil {
		return false, fmt.Errorf("no usable fallback provider configured")
	}
	return false, lastErr
}

// fallbackChatStream performs a streaming chat completion, invoking onChunk
// for every text fragment. It reports whether any chunk was delivered.
func fallbackChatStream(ctx context.Context, cfg fallbackConfig, system, user string, onChunk func(string)) (bool, error) {
	payload, err := json.Marshal(oaChatRequest{
		Model: cfg.Model,
		Messages: []oaMessage{
			{Role: "system", Content: system},
			{Role: "user", Content: user},
		},
		Stream: true,
	})
	if err != nil {
		return false, err
	}
	req, err := cfg.newRequest(ctx, payload)
	if err != nil {
		return false, err
	}
	client := &http.Client{Timeout: 180 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return false, SanitizeError(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		return false, fmt.Errorf("fallback provider status %d: %s", resp.StatusCode, SanitizeText(strings.TrimSpace(string(body))))
	}

	sentAny := false
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64<<10), 1<<20)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" || data == "[DONE]" {
			if data == "[DONE]" {
				break
			}
			continue
		}
		var chunk oaChatStreamChunk
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			continue
		}
		for _, ch := range chunk.Choices {
			if ch.Delta.Content != "" {
				sentAny = true
				onChunk(ch.Delta.Content)
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return sentAny, SanitizeError(err)
	}
	return sentAny, nil
}
