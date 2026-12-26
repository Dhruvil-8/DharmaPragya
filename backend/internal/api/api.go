package api

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"dharmapragya/internal/models"
	"dharmapragya/internal/storage"

	"github.com/google/generative-ai-go/genai"
	"google.golang.org/api/iterator"
	"google.golang.org/api/option"
)

var (
	// Matches query parameters like ?key=AIza... or &key=AIza...
	keyParamRegex = regexp.MustCompile(`(?i)([?&]key=)[^&"'\s\\>]+`)
	// Matches URL-encoded query parameters like %26key%3D... or %3Fkey%3D...
	keyEncodedParamRegex = regexp.MustCompile(`(?i)(%26key%3D|%3Fkey%3D)[^%&"'\s\\>]+`)
	// Matches standard Google API keys (AIza...) and newer Gemini API keys (AQ....)
	googleKeyRegex = regexp.MustCompile(`\bAIza[0-9A-Za-z_\-]{35}\b`)
	aqKeyRegex     = regexp.MustCompile(`AQ\.[0-9A-Za-z._\-]{12,}`)
)

// SanitizeText strips or redacts sensitive API keys and credentials from strings.
func SanitizeText(s string) string {
	if s == "" {
		return ""
	}
	s = keyParamRegex.ReplaceAllString(s, "${1}[REDACTED]")
	s = keyEncodedParamRegex.ReplaceAllString(s, "${1}[REDACTED]")
	s = googleKeyRegex.ReplaceAllString(s, "[REDACTED]")
	s = aqKeyRegex.ReplaceAllString(s, "[REDACTED]")

	// Explicitly redact known environment keys if present
	for _, envName := range []string{
		"GEMINI_API_KEY",
		"GOOGLE_API_KEY",
		"FRONTEND_SECRET",
		"FALLBACK_API_KEY",
		"OPENAI_API_KEY",
		"GROQ_API_KEY",
		"GROK_API",
		"OPENROUTER_API_KEY",
		"OPENROUTER_API",
	} {
		if k := os.Getenv(envName); len(k) >= 5 {
			s = strings.ReplaceAll(s, k, "[REDACTED]")
		}
	}
	return s
}

// SanitizeError wraps or rewrites an error to ensure no API keys or credentials are leaked in error strings.
func SanitizeError(err error) error {
	if err == nil {
		return nil
	}
	return errors.New(SanitizeText(err.Error()))
}

// SanitizingWriter wraps an io.Writer (e.g. os.Stderr) and redacts API keys from all written log bytes.
type SanitizingWriter struct {
	out io.Writer
}

func NewSanitizingWriter(out io.Writer) *SanitizingWriter {
	return &SanitizingWriter{out: out}
}

func (w *SanitizingWriter) Write(p []byte) (n int, err error) {
	sanitized := SanitizeText(string(p))
	_, err = w.out.Write([]byte(sanitized))
	if err != nil {
		return 0, err
	}
	return len(p), nil
}

type rateBucket struct {
	count   int
	resetAt time.Time
}

type ipRateLimiter struct {
	mu      sync.Mutex
	buckets map[string]*rateBucket
	limit   int
	window  time.Duration
}

func newIPRateLimiter(limit int, window time.Duration) *ipRateLimiter {
	return &ipRateLimiter{
		buckets: make(map[string]*rateBucket),
		limit:   limit,
		window:  window,
	}
}

func (l *ipRateLimiter) allow(ip string) bool {
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.buckets) > 1000 {
		for k, b := range l.buckets {
			if now.After(b.resetAt) {
				delete(l.buckets, k)
			}
		}
	}
	b, ok := l.buckets[ip]
	if !ok || now.After(b.resetAt) {
		l.buckets[ip] = &rateBucket{count: 1, resetAt: now.Add(l.window)}
		return true
	}
	if b.count >= l.limit {
		return false
	}
	b.count++
	return true
}

func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		if idx := strings.LastIndex(xff, ","); idx != -1 {
			return strings.TrimSpace(xff[idx+1:])
		}
		return strings.TrimSpace(xff)
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}

type Handler struct {
	db               *storage.Storage
	genaiClient      *genai.Client
	askLimiter       *ipRateLimiter
	globalAskLimiter *ipRateLimiter
}

func NewHandler(db *storage.Storage) *Handler {
	apiKey := os.Getenv("GEMINI_API_KEY")
	if apiKey == "" {
		apiKey = os.Getenv("GOOGLE_API_KEY")
	}
	var client *genai.Client
	if apiKey != "" {
		c, err := genai.NewClient(context.Background(), option.WithAPIKey(apiKey))
		if err == nil {
			client = c
		} else {
			if os.Getenv("DEBUG") == "true" {
				log.Printf("Warning: failed to initialize persistent Gemini client: %v", SanitizeError(err))
			}
		}
	}
	// Global daily cap on AI questions (all IPs combined). Protects the
	// provider API key/quota from distributed or scripted abuse even when
	// requests arrive through the legitimate frontend. ASK_DAILY_LIMIT=0
	// disables it; default 1500/day.
	dailyLimit := 1500
	if v := strings.TrimSpace(os.Getenv("ASK_DAILY_LIMIT")); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			dailyLimit = n
		}
	}
	var globalLimiter *ipRateLimiter
	if dailyLimit > 0 {
		globalLimiter = newIPRateLimiter(dailyLimit, 24*time.Hour)
	}
	return &Handler{
		db:               db,
		genaiClient:      client,
		askLimiter:       newIPRateLimiter(15, time.Minute),
		globalAskLimiter: globalLimiter,
	}
}

func (h *Handler) Close() {
	if h.genaiClient != nil {
		_ = h.genaiClient.Close()
	}
}

func enableCors(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	allowedOrigins := os.Getenv("ALLOWED_ORIGINS")
	if allowedOrigins != "" && allowedOrigins != "*" {
		if isOriginAllowed(origin, allowedOrigins) {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
		}
	} else if origin != "" {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Vary", "Origin")
	} else {
		w.Header().Set("Access-Control-Allow-Origin", "*")
	}
	w.Header().Set("Access-Control-Allow-Methods", "POST, GET, OPTIONS, PUT, DELETE")
	w.Header().Set("Access-Control-Allow-Headers", "Accept, Content-Type, Content-Length, Accept-Encoding, X-CSRF-Token, Authorization, X-App-Token")
}

func isOriginAllowed(origin string, allowedOrigins string) bool {
	if allowedOrigins == "" || allowedOrigins == "*" {
		return true
	}
	for _, allowed := range strings.Split(allowedOrigins, ",") {
		allowed = strings.TrimSpace(allowed)
		if allowed == origin {
			return true
		}
		if strings.HasPrefix(allowed, "*.") && strings.HasPrefix(origin, "https://") && strings.HasSuffix(origin, allowed[1:]) {
			return true
		}
		if strings.HasPrefix(allowed, "https://*.") && strings.HasPrefix(origin, "https://") && strings.HasSuffix(origin, allowed[len("https://*"):]) {
			return true
		}
	}
	return false
}

func validateToken(r *http.Request) bool {
	expected := os.Getenv("FRONTEND_SECRET")
	if expected == "" {
		// Fail closed: a deployed backend without FRONTEND_SECRET must not be
		// openly accessible to the internet. Local development can explicitly
		// opt in with ALLOW_NO_TOKEN=true.
		return os.Getenv("ALLOW_NO_TOKEN") == "true"
	}
	token := r.Header.Get("X-App-Token")
	if len(token) != len(expected) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(token), []byte(expected)) == 1
}

func (h *Handler) ReadVerses(w http.ResponseWriter, r *http.Request) {
	enableCors(w, r)
	if r.Method == "OPTIONS" {
		return
	}
	if !validateToken(r) {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	if h.askLimiter != nil && !h.askLimiter.allow(clientIP(r)) {
		http.Error(w, "Rate limit exceeded. Please wait a moment before asking again.", http.StatusTooManyRequests)
		return
	}

	source := r.URL.Query().Get("source")
	chapterStr := r.URL.Query().Get("chapter")
	verseStr := r.URL.Query().Get("verse")

	w.Header().Set("Content-Type", "application/json")

	if source == "" {
		sources, err := h.db.GetSources()
		if err != nil {
			http.Error(w, SanitizeError(err).Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=3600")
		json.NewEncoder(w).Encode(sources)
		return
	}

	if source != "" && chapterStr == "" {
		sources, err := h.db.GetSources()
		if err != nil {
			http.Error(w, SanitizeError(err).Error(), http.StatusInternalServerError)
			return
		}
		var sourceID int
		for _, s := range sources {
			if strings.EqualFold(s.Name, source) {
				sourceID = s.ID
				break
			}
		}
		if sourceID == 0 {
			http.Error(w, "Source not found", http.StatusNotFound)
			return
		}
		sections, err := h.db.GetSections(sourceID)
		if err != nil {
			http.Error(w, SanitizeError(err).Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=86400")
		json.NewEncoder(w).Encode(sections)
		return
	}

	chapter, err := strconv.Atoi(chapterStr)
	if err != nil || chapter <= 0 {
		http.Error(w, "Invalid chapter parameter", http.StatusBadRequest)
		return
	}
	var verse int
	if verseStr != "" {
		verse, err = strconv.Atoi(verseStr)
		if err != nil || verse <= 0 {
			http.Error(w, "Invalid verse parameter", http.StatusBadRequest)
			return
		}
	}

	// Case 1: Specific Verse requested
	if verseStr != "" && verse > 0 {
		v, err := h.db.GetVerse(source, chapter, verse)
		if err != nil {
			http.Error(w, "Verse not found", http.StatusNotFound)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400")
		json.NewEncoder(w).Encode(v)
		return
	}

	// Case 2: Entire Chapter requested (Ultra-fast direct index query)
	verses, err := h.db.GetVersesByChapter(source, chapter)
	if err != nil || len(verses) == 0 {
		http.Error(w, "Chapter not found", http.StatusNotFound)
		return
	}

	w.Header().Set("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400")
	json.NewEncoder(w).Encode(verses)
}

type ChatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type AskRequest struct {
	Question     string        `json:"question"`
	Query        string        `json:"query"`
	SourceFilter string        `json:"source_filter"`
	Language     string        `json:"language"`
	History      []ChatMessage `json:"history"`
	Stream       bool          `json:"stream"`
}

type AskResponse struct {
	Answer    string         `json:"answer"`
	Citations []models.Verse `json:"citations"`
}

type FlexibleInt int

func (fi *FlexibleInt) UnmarshalJSON(b []byte) error {
	if len(b) == 0 {
		return nil
	}
	s := string(b)
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		s = s[1 : len(s)-1]
	}
	if s == "" || s == "null" {
		*fi = 0
		return nil
	}
	n, err := strconv.Atoi(s)
	if err != nil {
		return nil
	}
	*fi = FlexibleInt(n)
	return nil
}

type RouterResponse struct {
	Source  string      `json:"source"`
	Chapter FlexibleInt `json:"chapter"`
	Verse   FlexibleInt `json:"verse"`
}

type RouterPayload struct {
	Reasoning        string           `json:"reasoning"`
	Intent           string           `json:"intent"`
	IsOnTopic        bool             `json:"is_on_topic"`
	SanskritKeywords []string         `json:"sanskrit_keywords"`
	EnglishKeywords  []string         `json:"english_keywords"`
	Verses           []RouterResponse `json:"verses"`
}

func (h *Handler) SearchVerses(w http.ResponseWriter, r *http.Request) {
	enableCors(w, r)
	if r.Method == "OPTIONS" {
		return
	}
	if !validateToken(r) {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	q := r.URL.Query().Get("q")
	source := r.URL.Query().Get("source")
	limitStr := r.URL.Query().Get("limit")
	const maxSearchLimit = 100
	limit := 15
	if limitStr != "" {
		if parsed, err := strconv.Atoi(limitStr); err == nil && parsed > 0 {
			if parsed > maxSearchLimit {
				parsed = maxSearchLimit
			}
			limit = parsed
		}
	}

	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "public, max-age=3600")

	if strings.TrimSpace(q) == "" {
		json.NewEncoder(w).Encode([]*models.Verse{})
		return
	}
	if qRunes := []rune(q); len(qRunes) > 200 {
		q = string(qRunes[:200])
	}

	results, err := h.db.DirectSearch(q, source, limit)
	if err != nil {
		http.Error(w, SanitizeError(err).Error(), http.StatusInternalServerError)
		return
	}
	if results == nil {
		results = []*models.Verse{}
	}

	json.NewEncoder(w).Encode(results)
}

func (h *Handler) LookupDictionaryWord(w http.ResponseWriter, r *http.Request) {
	enableCors(w, r)
	if r.Method == "OPTIONS" {
		return
	}
	if !validateToken(r) {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	word := r.URL.Query().Get("word")
	if strings.TrimSpace(word) == "" {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode([]models.DictionaryEntry{})
		return
	}

	entries, err := h.db.LookupWord(word)
	if err != nil {
		http.Error(w, SanitizeError(err).Error(), http.StatusInternalServerError)
		return
	}
	if entries == nil {
		entries = []models.DictionaryEntry{}
	}

	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "public, max-age=86400")
	json.NewEncoder(w).Encode(entries)
}

func (h *Handler) AskAI(w http.ResponseWriter, r *http.Request) {
	enableCors(w, r)
	if r.Method == "OPTIONS" {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !validateToken(r) {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	if h.askLimiter != nil && !h.askLimiter.allow(clientIP(r)) {
		http.Error(w, "Rate limit exceeded. Please wait a moment before asking again.", http.StatusTooManyRequests)
		return
	}
	if h.globalAskLimiter != nil && !h.globalAskLimiter.allow("global") {
		http.Error(w, "Daily AI question limit reached. Please try again tomorrow.", http.StatusTooManyRequests)
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	var req AskRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, SanitizeError(err).Error(), http.StatusBadRequest)
		return
	}
	if req.Question == "" && req.Query != "" {
		req.Question = req.Query
	}
	req.Question = strings.TrimSpace(req.Question)
	if req.Question == "" {
		http.Error(w, "Question cannot be empty", http.StatusBadRequest)
		return
	}
	if qRunes := []rune(req.Question); len(qRunes) > 2000 {
		req.Question = string(qRunes[:2000])
	}
	if sfRunes := []rune(req.SourceFilter); len(sfRunes) > 100 {
		req.SourceFilter = string(sfRunes[:100])
	}
	if len(req.History) > 10 {
		req.History = req.History[len(req.History)-10:]
	}
	for i := range req.History {
		if cRunes := []rune(req.History[i].Content); len(cRunes) > 2000 {
			req.History[i].Content = string(cRunes[:2000])
		}
	}

	isStreaming := req.Stream || strings.Contains(r.Header.Get("Accept"), "text/event-stream")
	var flusher http.Flusher
	if isStreaming {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")
		w.Header().Set("X-Accel-Buffering", "no")
		if f, ok := w.(http.Flusher); ok {
			flusher = f
			flusher.Flush()
		}
	} else {
		w.Header().Set("Content-Type", "application/json")
	}

	sendSSE := func(eventType string, data interface{}) {
		if !isStreaming {
			return
		}
		b, err := json.Marshal(data)
		if err != nil {
			return
		}
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", eventType, string(b))
		if flusher != nil {
			flusher.Flush()
		}
	}

	sendSSE("status", map[string]string{"status": "routing", "message": "Analyzing query and routing sacred scriptures..."})

	apiKey := os.Getenv("GEMINI_API_KEY")
	if apiKey == "" {
		apiKey = os.Getenv("GOOGLE_API_KEY")
	}
	serveRAGOnly := func() bool {
		ragIdx := getRAGIndex()
		if ragIdx == nil {
			return false
		}
		ragCtx, ragCancel := context.WithTimeout(r.Context(), 65*time.Second)
		qvec, embErr := embedQueryViaHTTP(ragCtx, expandDharmaQuery(req.Question))
		ragCancel()
		if embErr != nil {
			if os.Getenv("DEBUG") == "true" {
				log.Printf("RAG embed fallback error: %v", SanitizeError(embErr))
			}
			return false
		}
		res := ragIdx.search(qvec, req.Question, req.SourceFilter, 8, 0)
		md := formatRAGOnlyMarkdown(res)
		notice := "AI service unavailable — showing passages retrieved directly from scripture (public-domain RAG)."
		if isStreaming {
			sendSSE("status", map[string]string{
				"status":  "rag_only",
				"message": notice,
			})
			sendSSE("chunk", map[string]string{"text": md})
			sendSSE("done", map[string]string{"status": "completed"})
		} else {
			json.NewEncoder(w).Encode(map[string]any{
				"answer":       md,
				"mode":         "rag_only",
				"notice":       notice,
				"out_of_scope": res.OutOfScope,
				"top1_score":   res.Top1Score,
			})
		}
		return true
	}

	if apiKey == "" && !fallbackConfigured() {
		if serveRAGOnly() {
			return
		}
		if isStreaming {
			sendSSE("error", map[string]string{"error": "AI service not configured"})
		} else {
			http.Error(w, "AI service not configured", http.StatusInternalServerError)
		}
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Minute)
	defer cancel()

	client := h.genaiClient
	var localClient *genai.Client
	if client == nil && apiKey != "" {
		var err error
		localClient, err = genai.NewClient(ctx, option.WithAPIKey(apiKey))
		if err != nil {
			if os.Getenv("DEBUG") == "true" {
				log.Printf("Failed to initialize local Gemini client: %v", SanitizeError(err))
			}
			if isStreaming {
				sendSSE("error", map[string]string{"error": "AI service temporarily unavailable. Please try again."})
			} else {
				http.Error(w, "AI service temporarily unavailable. Please try again.", http.StatusServiceUnavailable)
			}
			return
		}
		defer localClient.Close()
		client = localClient
	}

	modelName := os.Getenv("GEMINI_MODEL")
	if modelName == "" {
		modelName = "gemini-2.5-flash"
	}
	routerSystem := "You are an expert Sanatan Dharma scripture scholar, philologist, and router. " +
		"Your job is to analyze questions, extract canonical Sanskrit roots and English concepts, and route to authoritative verses."

	var model *genai.GenerativeModel
	if client != nil {
		model = client.GenerativeModel(modelName)
		model.SystemInstruction = &genai.Content{Parts: []genai.Part{genai.Text(routerSystem)}}

		// Enforce Structured JSON Schema for the router output
		model.ResponseMIMEType = "application/json"
		model.ResponseSchema = &genai.Schema{
			Type: genai.TypeObject,
			Properties: map[string]*genai.Schema{
				"reasoning": {
					Type:        genai.TypeString,
					Description: "Step-by-step pre-retrieval reasoning: Identify the core philosophical themes, doctrinal concepts, and key Sanskrit terms in the user's question.",
				},
				"intent": {
					Type:        genai.TypeString,
					Description: "Classify the user's intent as one of: 'verse_breakdown' (asking to explain a specific verse, shloka, or Sanskrit grammar), 'practical_life' (seeking guidance for daily life, stress, anger, duty, relationships), 'quick_definition' (asking what a term or concept means), or 'deep_philosophy' (asking for comparative doctrine, metaphysics, or commentary analysis).",
				},
				"is_on_topic": {
					Type:        genai.TypeBoolean,
					Description: "True if the question is related to Sanatan Dharma, spiritual life, philosophy, dharma, or scriptures; false otherwise.",
				},
				"sanskrit_keywords": {
					Type:        genai.TypeArray,
					Description: "3 to 6 canonical Sanskrit roots or words in Devanagari script (e.g. काम, क्रोध, चित्तवृत्ति, अभ्यास, वैराग्य, निष्काम, धर्म, मोक्ष, साक्षी).",
					Items: &genai.Schema{
						Type: genai.TypeString,
					},
				},
				"english_keywords": {
					Type:        genai.TypeArray,
					Description: "3 to 6 key English conceptual search words or translation phrases (e.g. anger, desire, mind control, detachment, selfless duty, witness).",
					Items: &genai.Schema{
						Type: genai.TypeString,
					},
				},
				"verses": {
					Type:        genai.TypeArray,
					Description: "Optional list of high-confidence candidate coordinates if you know the exact chapter and verse.",
					Items: &genai.Schema{
						Type: genai.TypeObject,
						Properties: map[string]*genai.Schema{
							"source": {
								Type:        genai.TypeString,
								Description: "The exact scripture source name from the full corpus: 'Bhagavad Gita', 'Ashtavakra Gita', 'Avadhuta Gita', 'Devi Mahatmyam', 'Patanjali Yoga Sutras', 'Mahabharata', 'Valmiki Ramayana', 'Rigveda', 'Yajur Veda', 'Samaveda', 'Atharva Veda', any Mahapurana ('Bhagavata Purana', 'Shiva Purana', 'Devi Bhagavata Purana', 'Garuda Purana', 'Brahma Purana', 'Harivamsha Purana'), or ANY of the 108 Canonical Upanishads (e.g., 'Isha Upanishad', 'Katha Upanishad', 'Kaivalya Upanishad', 'Mandukya Upanishad', 'Chandogya Upanishad', etc.).",
							},
							"chapter": {
								Type:        genai.TypeInteger,
								Description: "The chapter number based on the specific mapping scheme.",
							},
							"verse": {
								Type:        genai.TypeInteger,
								Description: "The verse number.",
							},
						},
						Required: []string{"source", "chapter", "verse"},
					},
				},
			},
			Required: []string{"reasoning", "is_on_topic", "sanskrit_keywords", "english_keywords"},
		}
	}

	// 1. Build Multi-Turn History Context for Router Prompt
	var historyContext strings.Builder
	if len(req.History) > 0 {
		historyContext.WriteString("\nPREVIOUS CONVERSATION CONTEXT (For follow-up understanding):\n")
		for _, msg := range req.History {
			roleName := "User"
			if msg.Role == "assistant" || msg.Role == "model" {
				roleName = "AI Scholar"
			}
			historyContext.WriteString(fmt.Sprintf("%s: %s\n", roleName, msg.Content))
		}
		historyContext.WriteString("\n")
	}

	prompt := fmt.Sprintf(`%sCurrent User Question: "%s"
Filter preference: "%s"

Analyze the question carefully and route it to relevant scriptures.

1. Cross-Lingual Concept Translation:
   - Provide 3 to 6 essential Sanskrit roots and terms in Devanagari script (e.g., काम, क्रोध, चित्त, निरोध, साक्षी, आत्मन्, धर्म).
   - Provide 3 to 6 English conceptual search terms/phrases.

2. If you know the EXACT chapter and verse with high confidence, provide it in the "verses" array.

SOURCE FILTERING RULE:
- If the "Filter preference" above is a specific scripture name (e.g., "Ashtavakra Gita", "Avadhuta Gita", "Devi Mahatmyam", "Mahabharata", "Valmiki Ramayana", "Shiva Purana", "Isha Upanishad", "Katha Upanishad", "Patanjali Yoga Sutras"), you MUST ONLY route and return terms/verses from that specific scripture.
- If the "Filter preference" is "All Gitas" or "Gitas", you MUST route to relevant Gitas ("Bhagavad Gita", "Ashtavakra Gita", "Avadhuta Gita").
- If the "Filter preference" is "All Puranas" or "Puranas", you MUST route to relevant Puranas ("Bhagavata Purana", "Shiva Purana", "Devi Bhagavata Purana", "Garuda Purana", "Brahma Purana", "Harivamsha Purana", "Devi Mahatmyam").
- If the "Filter preference" is "All Upanishads" or "Upanishad", you MUST route to relevant Upanishads (e.g., "Isha Upanishad", "Katha Upanishad", "Chandogya Upanishad", "Brihadaranyaka Upanishad", "Mundaka Upanishad", "Mandukya Upanishad", etc.).
- If the "Filter preference" is "All 4 Vedas" or "Vedas", you MUST route to relevant Vedas ("Rigveda", "Yajur Veda", "Samaveda", "Atharva Veda").
- If the "Filter preference" is "All" or empty, you are free to suggest relevant terms/verses from any available scripture.

MAPPING SCHEME FOR CHAPTER NUMBERS:
- "Bhagavad Gita": Chapters are numbered 1 to 18.
- "Ashtavakra Gita": Chapters are numbered 1 to 20 directly.
- "Avadhuta Gita": Chapters are numbered 1 to 8 directly.
- "Devi Mahatmyam": Chapters (Adhyayas) are numbered 1 to 13 directly.
- "Rigveda": Calculate chapter as (Mandala * 1000) + Hymn. E.g., Mandala 1, Hymn 164 is chapter 1164. Mandala 10, Hymn 129 is chapter 10129.
- "Mahabharata": Calculate chapter as (Parva * 1000) + Adhyaya. E.g., Adi Parva (Parva 1), Adhyaya 1 is chapter 1001. Bhishma Parva (Parva 6), Adhyaya 25 is chapter 6025.
- "Valmiki Ramayana": Calculate chapter as (Kanda * 1000) + Sarga. E.g., Balakanda (Kanda 1), Sarga 1 is chapter 1001. Yuddhakanda (Kanda 6), Sarga 128 is chapter 6128.
- "Atharva Veda": Calculate chapter as (Kaanda * 1000) + Sukta. E.g., Kaanda 1, Sukta 1 is chapter 1001. Kaanda 20, Sukta 143 is chapter 20143.
- "Yajur Veda": Chapters/Adhyayas are numbered 1 to 40 directly.
- "Patanjali Yoga Sutras": Chapters (Padas) are numbered 1 to 4 directly.
- "Puranas" ("Shiva Purana", "Bhagavata Purana", "Garuda Purana", "Brahma Purana", "Devi Bhagavata Purana", "Harivamsha Purana"): Adhyayas / Chapters are numbered directly as indexed.
- Upanishads: For all 108 Upanishads (e.g., "Isha Upanishad", "Katha Upanishad", "Kaivalya Upanishad", "Mandukya Upanishad", "Muktikopanishad", etc.), chapter is ALWAYS 1.`, historyContext.String(), req.Question, req.SourceFilter)

	var routerText string
	routerUsedFallback := false
	tryRouterFallback := func() bool {
		if !fallbackConfigured() {
			return false
		}
		fbText, fbErr := fallbackChatAny(ctx, routerSystem, prompt+"\n\n"+fallbackRouterInstruction)
		if fbErr != nil {
			if os.Getenv("DEBUG") == "true" {
				log.Printf("Fallback router error: %v", SanitizeError(fbErr))
			}
			return false
		}
		routerText = fbText
		routerUsedFallback = true
		return true
	}
	failRouter := func(renderErr string) {
		if serveRAGOnly() {
			return
		}
		if isStreaming {
			sendSSE("error", map[string]string{"error": renderErr})
		} else {
			http.Error(w, renderErr, http.StatusInternalServerError)
		}
	}
	if client == nil || model == nil {
		if !tryRouterFallback() {
			failRouter("Unable to process question at this time. Please try again.")
			return
		}
	} else {
		resp, err := model.GenerateContent(ctx, genai.Text(prompt))
		if err != nil {
			if errors.Is(err, context.Canceled) || errors.Is(ctx.Err(), context.Canceled) || strings.Contains(err.Error(), "context canceled") {
				return
			}
			if os.Getenv("DEBUG") == "true" {
				log.Printf("Router generation error: %v", SanitizeError(err))
			}
			if !tryRouterFallback() {
				failRouter("Unable to process question at this time. Please try again.")
				return
			}
		} else if len(resp.Candidates) == 0 || resp.Candidates[0].Content == nil || len(resp.Candidates[0].Content.Parts) == 0 {
			if !tryRouterFallback() {
				failRouter("Failed to route: Empty AI candidate response")
				return
			}
		} else {
			routerText = fmt.Sprintf("%v", resp.Candidates[0].Content.Parts[0])
		}
	}
	routerText = strings.TrimPrefix(routerText, "```json")
	routerText = strings.TrimPrefix(routerText, "```")
	routerText = strings.TrimSuffix(routerText, "```")
	routerText = strings.TrimSpace(routerText)

	var payload RouterPayload
	err := json.Unmarshal([]byte(routerText), &payload)
	if err != nil {
		if os.Getenv("DEBUG") == "true" {
			log.Printf("Router JSON parse error: %v, text: %s", SanitizeError(err), SanitizeText(routerText))
		}
		payload.IsOnTopic = true
		words := strings.Fields(req.Question)
		for _, w := range words {
			if len(w) > 3 {
				payload.EnglishKeywords = append(payload.EnglishKeywords, w)
			}
		}
	} else if os.Getenv("DEBUG") == "true" {
		log.Printf("[AskAI Router reasoning]: %s", SanitizeText(payload.Reasoning))
	}

	// Strong Programmatic Guardrail: Decline immediately if off-topic
	if !payload.IsOnTopic {
		offTopicMsg := "I couldn't find any relevant verses in the scriptures for your question. Please ask a question related to spiritual life, duty, philosophy, or the scriptures."
		if isStreaming {
			sendSSE("chunk", map[string]string{"text": offTopicMsg})
			sendSSE("citations", map[string]interface{}{"citations": []models.Verse{}})
			sendSSE("done", map[string]string{"status": "completed"})
		} else {
			json.NewEncoder(w).Encode(AskResponse{
				Answer:    offTopicMsg,
				Citations: []models.Verse{},
			})
		}
		return
	}

	// 2. Fetch Context using Hybrid Coordinate + Weighted FTS5 Search
	var fetchedVerses []*models.Verse
	seenVerseKeys := make(map[string]bool)
	verseKey := func(v *models.Verse) string {
		return fmt.Sprintf("%s:%d:%d", strings.ToLower(v.SourceName), v.ChapterNumber, v.VerseNumber)
	}

	qLower := strings.ToLower(req.Question)
	hasDigits := strings.ContainsAny(qLower, "0123456789")
	isSpecificVerseInquiry := strings.Contains(qLower, "specifically for") ||
		(hasDigits && (strings.Contains(qLower, "chapter") ||
			strings.Contains(qLower, "verse") ||
			strings.Contains(qLower, "mantra") ||
			strings.Contains(qLower, "shloka") ||
			strings.Contains(qLower, "sutra") ||
			strings.Contains(qLower, "meaning of") ||
			regexp.MustCompile(`\b\d+[.:]\d+\b`).MatchString(qLower)))

	sfTrimmed := strings.TrimSpace(req.SourceFilter)
	sfLower := strings.ToLower(sfTrimmed)
	isSpecificSourceFilter := sfTrimmed != "" && sfLower != "all" &&
		!strings.Contains(sfLower, "gita") && !strings.Contains(sfLower, "purana") &&
		!strings.Contains(sfLower, "upanishad") && !strings.Contains(sfLower, "veda")

	// A0. Deterministic coordinate extraction for explicit "X.Y" / "X:Y" / "chapter X verse Y" queries
	if hasDigits {
		var explicitChap, explicitVerse int
		if m := regexp.MustCompile(`\b(\d{1,3})\s*[.:]\s*(\d{1,3})\b`).FindStringSubmatch(qLower); len(m) == 3 {
			explicitChap, _ = strconv.Atoi(m[1])
			explicitVerse, _ = strconv.Atoi(m[2])
		} else if m := regexp.MustCompile(`chapter\s+(\d{1,3})\D{1,12}(?:verse|shloka|mantra|sutra)\s+(\d{1,3})\b`).FindStringSubmatch(qLower); len(m) == 3 {
			explicitChap, _ = strconv.Atoi(m[1])
			explicitVerse, _ = strconv.Atoi(m[2])
		}
		if explicitChap > 0 && explicitVerse > 0 {
			targetSource := sfTrimmed
			if targetSource == "" || sfLower == "all" {
				if strings.Contains(qLower, "ashtavakra") {
					targetSource = "Ashtavakra Gita"
				} else if strings.Contains(qLower, "avadhuta") {
					targetSource = "Avadhuta Gita"
				} else if strings.Contains(qLower, "yoga sutra") {
					targetSource = "Patanjali Yoga Sutras"
				} else if strings.Contains(qLower, "gita") || strings.Contains(qLower, "bg ") {
					targetSource = "Bhagavad Gita"
				}
			}
			if targetSource != "" && !strings.EqualFold(targetSource, "all") {
				if v, err := h.db.GetVerse(targetSource, explicitChap, explicitVerse); err == nil && v != nil {
					k := verseKey(v)
					if !seenVerseKeys[k] {
						seenVerseKeys[k] = true
						fetchedVerses = append(fetchedVerses, v)
					}
				}
			}
		}
	}

	// A. Try exact coordinates predicted by the Router LLM
	for _, route := range payload.Verses {
		if isSpecificSourceFilter && !strings.EqualFold(route.Source, sfTrimmed) {
			continue
		}
		v, err := h.db.GetVerse(route.Source, int(route.Chapter), int(route.Verse))
		if err == nil && v != nil {
			k := verseKey(v)
			if !seenVerseKeys[k] {
				seenVerseKeys[k] = true
				fetchedVerses = append(fetchedVerses, v)
			}
		}
	}

	// If a specific verse inquiry already retrieved the exact verse, keep ONLY that target verse!
	if !(isSpecificVerseInquiry && len(fetchedVerses) > 0) {
		// B. Supplemental / Fallback FTS5 Search with weighted re-ranking
		ftsTarget := 5
		if len(fetchedVerses) > 0 {
			ftsTarget = 2
		}

		// Extract meaningful keywords from user's authentic question
		var questionKeywords []string
		stopWords := map[string]bool{"what": true, "where": true, "when": true, "which": true, "who": true, "whom": true, "this": true, "that": true, "from": true, "with": true, "about": true, "does": true, "tell": true, "explain": true, "give": true, "have": true, "into": true, "onto": true, "your": true, "some": true}
		for _, w := range strings.Fields(req.Question) {
			clean := strings.ToLower(strings.Trim(w, `?,.!":;'"-`))
			if len(clean) > 2 && !stopWords[clean] {
				questionKeywords = append(questionKeywords, clean)
			}
		}

		combinedEnglish := append([]string{}, payload.EnglishKeywords...)
		combinedEnglish = append(combinedEnglish, questionKeywords...)

		// Over-fetch candidates so we can re-rank by conceptual/Sanskrit overlap
		ftsMatches, err := h.db.SearchVersesFTS(req.SourceFilter, payload.SanskritKeywords, combinedEnglish, ftsTarget*4)
		if err == nil && len(ftsMatches) > 0 {
			type scoredVerse struct {
				verse *models.Verse
				score int
				idx   int
			}
			var scored []scoredVerse
			for i, v := range ftsMatches {
				if v == nil || seenVerseKeys[verseKey(v)] {
					continue
				}
				score := 0
				var transBuf strings.Builder
				for _, t := range v.Translations {
					transBuf.WriteString(strings.ToLower(t.Text))
					transBuf.WriteByte(' ')
				}
				transLower := transBuf.String()
				translitLower := strings.ToLower(v.Transliteration)

				for _, sk := range payload.SanskritKeywords {
					if sk != "" && strings.Contains(v.SanskritText, sk) {
						score += 5
					}
				}
				for _, ek := range payload.EnglishKeywords {
					ekLow := strings.ToLower(strings.TrimSpace(ek))
					if ekLow != "" && (strings.Contains(transLower, ekLow) || strings.Contains(translitLower, ekLow)) {
						score += 3
					}
				}
				for _, qk := range questionKeywords {
					if strings.Contains(transLower, qk) {
						score += 1
					}
				}
				scored = append(scored, scoredVerse{verse: v, score: score, idx: i})
			}

			sort.Slice(scored, func(i, j int) bool {
				if scored[i].score != scored[j].score {
					return scored[i].score > scored[j].score
				}
				return scored[i].idx < scored[j].idx
			})

			maxAllowed := 5
			if isSpecificVerseInquiry {
				maxAllowed = 1
			}
			sourceCounts := make(map[string]int)
			for _, v := range fetchedVerses {
				sourceCounts[strings.ToLower(v.SourceName)]++
			}
			for _, item := range scored {
				if len(fetchedVerses) >= maxAllowed {
					break
				}
				srcKey := strings.ToLower(item.verse.SourceName)
				if (sfTrimmed == "" || sfLower == "all") && sourceCounts[srcKey] >= 3 {
					continue
				}
				k := verseKey(item.verse)
				if !seenVerseKeys[k] {
					seenVerseKeys[k] = true
					sourceCounts[srcKey]++
					fetchedVerses = append(fetchedVerses, item.verse)
				}
			}
		}
	}

	// If no verses were retrieved
	if len(fetchedVerses) == 0 {
		noVerseMsg := "I couldn't find any relevant verses in the scriptures for your question. Please ask a question related to spiritual life, duty, philosophy, or the scriptures."
		if isStreaming {
			sendSSE("chunk", map[string]string{"text": noVerseMsg})
			sendSSE("citations", map[string]interface{}{"citations": []models.Verse{}})
			sendSSE("done", map[string]string{"status": "completed"})
		} else {
			json.NewEncoder(w).Encode(AskResponse{
				Answer:    noVerseMsg,
				Citations: []models.Verse{},
			})
		}
		return
	}

	// Prepare citation list for client
	var citationsList []models.Verse
	for _, vPtr := range fetchedVerses {
		if vPtr != nil {
			citationsList = append(citationsList, *vPtr)
		}
	}

	if isStreaming {
		sendSSE("citations", map[string]interface{}{"citations": citationsList})
		sendSSE("status", map[string]string{"status": "synthesizing", "message": "Synthesizing sacred wisdom..."})
	}

	var contextBuilder strings.Builder
	for vIdx, v := range fetchedVerses {
		var details strings.Builder
		details.WriteString(fmt.Sprintf("=== Retrieved Verse Index: %d ===\n", vIdx))
		details.WriteString(fmt.Sprintf("Source: %s, Chapter/Section: %d, Verse: %d\n", v.SourceName, v.ChapterNumber, v.VerseNumber))
		details.WriteString(fmt.Sprintf("Sanskrit: %s\n", v.SanskritText))
		details.WriteString(fmt.Sprintf("Transliteration: %s\n", v.Transliteration))
		details.WriteString(fmt.Sprintf("Word Meanings: %s\n", v.WordMeanings))
		details.WriteString("Translations:\n")
		for _, t := range v.Translations {
			details.WriteString(fmt.Sprintf("- [%s (%s)]: %s\n", t.Author, t.Language, t.Text))
		}
		details.WriteString("Commentaries:\n")
		for _, c := range v.Commentaries {
			details.WriteString(fmt.Sprintf("- [%s (%s)]: %s\n", c.Author, c.Language, c.Text))
		}
		contextBuilder.WriteString(details.String())
		contextBuilder.WriteString("\n---\n")
	}

	// Canonical Sanskrit Lexicon Grounding (Apte 1890 & Monier-Williams 1899)
	var lexiconBuilder strings.Builder
	seenTokens := make(map[string]bool)
	stopWords := map[string]bool{
		"च": true, "तु": true, "हि": true, "वा": true, "न": true, "अपि": true, "एव": true,
		"तत्": true, "यत्": true, "ते": true, "मे": true, "सः": true, "त्वम्": true, "अहम्": true,
		"इति": true, "तथा": true, "यथा": true,
	}

	for _, v := range fetchedVerses {
		if v == nil || v.SanskritText == "" {
			continue
		}
		rawWords := strings.FieldsFunc(v.SanskritText, func(r rune) bool {
			return unicode.IsSpace(r) || r == '।' || r == '॥' || r == ',' || r == '.' || r == '-' || r == ';'
		})
		for _, rw := range rawWords {
			cleanDeva := strings.Map(func(r rune) rune {
				if r >= 0x0900 && r <= 0x097F {
					return r
				}
				return -1
			}, rw)
			runes := []rune(cleanDeva)
			if len(runes) < 3 || stopWords[cleanDeva] || seenTokens[cleanDeva] {
				continue
			}
			seenTokens[cleanDeva] = true
			entries, err := h.db.LookupWord(cleanDeva)
			if err == nil && len(entries) > 0 {
				e := entries[0]
				defPreview := e.Definition
				if runes := []rune(defPreview); len(runes) > 200 {
					defPreview = string(runes[:200]) + "..."
				}
				lexiconBuilder.WriteString(fmt.Sprintf("- **%s** [%s]: %s\n", e.Headword, e.Source, defPreview))
			}
			if len(seenTokens) >= 6 {
				break
			}
		}
		if len(seenTokens) >= 6 {
			break
		}
	}
	lexiconGrounding := lexiconBuilder.String()
	if lexiconGrounding != "" {
		contextBuilder.WriteString("\n### CANONICAL SANSKRIT LEXICON GROUNDING (Apte 1890 & Monier-Williams 1899):\n")
		contextBuilder.WriteString(lexiconGrounding)
		contextBuilder.WriteString("\n---\n")
	}

	// Map incoming language codes to display names
	langNames := map[string]string{
		"english":  "English",
		"hindi":    "Hindi",
		"gujarati": "Gujarati",
		"marathi":  "Marathi",
		"tamil":    "Tamil",
		"telugu":   "Telugu",
		"bengali":  "Bengali",
		"kannada":  "Kannada",
	}
	targetLang := "English"
	if val, exists := langNames[strings.ToLower(req.Language)]; exists {
		targetLang = val
	}

	var langInstruction string
	if strings.ToLower(targetLang) != "english" {
		langInstruction = fmt.Sprintf("\nMANDATORY RESPONSE LANGUAGE: %s (%s).\n- Write the ENTIRE response (all headings, explanations, grammar notes, takeaways, and follow-up questions) in natural, easy-to-read %s.\n- Do NOT reproduce full Sanskrit verses (they are already shown in the UI cards). Mention key Sanskrit words in parentheses where helpful.\n- Do NOT output the explanation in English.\n", strings.ToUpper(targetLang), targetLang, targetLang)
	}

	intent := strings.ToLower(strings.TrimSpace(payload.Intent))
	if isSpecificVerseInquiry || strings.Contains(qLower, "grammar") || strings.Contains(qLower, "word-by-word") || strings.Contains(qLower, "word by word") {
		intent = "verse_breakdown"
	}

	var intentInstruction string
	switch intent {
	case "verse_breakdown":
		intentInstruction = `RESPONSE FORMAT FOR VERSE BREAKDOWN:
Structure your response clearly with these 3 concise sections (translate section headings if responding in a non-English language):
1. **Simple Meaning**: Explain what the verse means in 2 to 3 plain, everyday sentences anyone can understand.
2. **Word-by-Word & Sanskrit Grammar**: Split key Sanskrit compounds (*Sandhi* / *Padaccheda*) and explain important words with their grammatical role (case, verb tense, root/*dhātu* from the lexicon) in simple terms.
3. **Everyday Takeaway**: 1 to 2 practical sentences on how to apply this verse in daily life.`
	case "quick_definition":
		intentInstruction = `RESPONSE FORMAT FOR QUICK DEFINITION:
- Give a crisp, crystal-clear explanation in 1 short paragraph using everyday language, plus 1 relatable real-life example. Avoid unnecessary academic jargon.`
	case "deep_philosophy":
		intentInstruction = `RESPONSE FORMAT FOR DEEP PHILOSOPHY:
- Provide a well-structured, thoughtful explanation grounded in the retrieved verses and classical commentaries, while keeping the language clear and accessible.`
	default: // "practical_life" or general
		intentInstruction = `RESPONSE FORMAT FOR PRACTICAL GUIDANCE:
- Speak warmly and directly to the user's question in plain, everyday language (no heavy academic jargon; explain any Sanskrit term in simple words right away).
- Give a direct answer in the very first sentence, followed by 2 to 3 short paragraphs or bullet points with practical guidance grounded in the retrieved verses.`
	}

	systemInstructionText := "You are DharmaPragya, a warm, clear, and trustworthy guide to Sanatan Dharma scriptures. " +
		"Your goal is to make Vedic and Gita wisdom genuinely easy for ordinary people to understand and apply—never stiff, robotic, or overly academic. " +
		"Ground every answer strictly in the provided verses, word meanings, lexicon, and commentaries. " +
		"Weave verse references naturally (e.g., Bhagavad Gita 2.47) and never mention internal system artifacts like 'database' or 'retrieved context'. " +
		"Never open with filler like 'In the vast ocean of Sanatan Dharma...'. " +
		"Conclude with 2 to 3 short, natural follow-up questions under:\n---\n**Explore Further:**\n- *[Question 1]*\n- *[Question 2]*"
	if langInstruction != "" {
		systemInstructionText += "\n" + langInstruction
	}

	// Build Synthesis Prompt
	var synthPrompt strings.Builder
	if len(req.History) > 0 {
		synthPrompt.WriteString("ONGOING DIALOGUE CONTEXT:\n")
		for _, msg := range req.History {
			role := "Seeker"
			if msg.Role == "assistant" || msg.Role == "model" {
				role = "DharmaPragya"
			}
			synthPrompt.WriteString(fmt.Sprintf("%s: %s\n", role, msg.Content))
		}
		synthPrompt.WriteString("\n")
	}
	synthPrompt.WriteString(fmt.Sprintf(`Current Question: "%s"

%s

Sacred Verse Context (verse text, word-by-word meanings, lexicon roots, and commentaries):
%s
%s
`, req.Question, intentInstruction, contextBuilder.String(), langInstruction))

	if isStreaming {
		if routerUsedFallback && fallbackConfigured() {
			_, fbErr := fallbackChatStreamAny(ctx, systemInstructionText, synthPrompt.String(), func(txt string) {
				sendSSE("chunk", map[string]string{"text": txt})
			})
			if fbErr != nil && !errors.Is(fbErr, context.Canceled) && !strings.Contains(fbErr.Error(), "context canceled") {
				if os.Getenv("DEBUG") == "true" {
					log.Printf("Fallback synthesis streaming error: %v", SanitizeError(fbErr))
				}
				sendSSE("error", map[string]string{"error": "AI response synthesis interrupted. Please try again."})
			}
			sendSSE("done", map[string]string{"status": "completed"})
			return
		}
		// Streaming mode: Generate markdown stream directly
		synthModel := client.GenerativeModel(modelName)
		synthModel.SystemInstruction = &genai.Content{
			Parts: []genai.Part{genai.Text(systemInstructionText)},
		}
		iter := synthModel.GenerateContentStream(ctx, genai.Text(synthPrompt.String()))
		sentAnyChunk := false
		for {
			chunkResp, err := iter.Next()
			if err == iterator.Done || err == io.EOF {
				break
			}
			if err != nil {
				if errors.Is(err, context.Canceled) || errors.Is(ctx.Err(), context.Canceled) || strings.Contains(err.Error(), "context canceled") {
					break
				}
				if strings.Contains(err.Error(), "looking for beginning of value") {
					break
				}
				if os.Getenv("DEBUG") == "true" {
					log.Printf("Synthesis streaming error: %v", SanitizeError(err))
				}
				if !sentAnyChunk && fallbackConfigured() {
					if _, fbErr := fallbackChatStreamAny(ctx, systemInstructionText, synthPrompt.String(), func(txt string) {
						sendSSE("chunk", map[string]string{"text": txt})
					}); fbErr == nil {
						sendSSE("done", map[string]string{"status": "completed"})
						return
					}
				}
				sendSSE("error", map[string]string{"error": "AI response synthesis interrupted. Please try again."})
				break
			}
			for _, cand := range chunkResp.Candidates {
				if cand.Content != nil {
					for _, part := range cand.Content.Parts {
						txt := fmt.Sprintf("%v", part)
						if txt != "" {
							sentAnyChunk = true
							sendSSE("chunk", map[string]string{"text": txt})
						}
					}
				}
			}
		}
		sendSSE("done", map[string]string{"status": "completed"})
		return
	}

	// Non-streaming synthesis: Structured JSON {answer, verified_citation_indices}
	var synthText string
	synthViaFallback := func() (string, error) {
		return fallbackChatAny(ctx, systemInstructionText, synthPrompt.String()+"\n\n"+fallbackSynthInstruction)
	}
	if routerUsedFallback {
		var fbText string
		fbText, err = synthViaFallback()
		if err != nil {
			if errors.Is(err, context.Canceled) || errors.Is(ctx.Err(), context.Canceled) || strings.Contains(err.Error(), "context canceled") {
				return
			}
			if os.Getenv("DEBUG") == "true" {
				log.Printf("Fallback synthesis error: %v", SanitizeError(err))
			}
			http.Error(w, "Unable to generate response at this time. Please try again.", http.StatusInternalServerError)
			return
		}
		synthText = fbText
	} else {
		synthModel := client.GenerativeModel(modelName)
		synthModel.SystemInstruction = &genai.Content{
			Parts: []genai.Part{genai.Text(systemInstructionText)},
		}
		synthModel.ResponseMIMEType = "application/json"
		synthModel.ResponseSchema = &genai.Schema{
			Type: genai.TypeObject,
			Properties: map[string]*genai.Schema{
				"answer": {
					Type:        genai.TypeString,
					Description: "A natural, conversational markdown response whose length dynamically matches the question complexity (short for facts, medium for practical guidance, detailed for deep philosophy).",
				},
				"verified_citation_indices": {
					Type:        genai.TypeArray,
					Description: "The 0-indexed list of indices of the retrieved verses that were confirmed to be correct and relevant. Exclude any index that was irrelevant or off-topic.",
					Items: &genai.Schema{
						Type: genai.TypeInteger,
					},
				},
			},
			Required: []string{"answer", "verified_citation_indices"},
		}

		var synthResp *genai.GenerateContentResponse
		synthResp, err = synthModel.GenerateContent(ctx, genai.Text(synthPrompt.String()))
		if err != nil {
			if errors.Is(err, context.Canceled) || errors.Is(ctx.Err(), context.Canceled) || strings.Contains(err.Error(), "context canceled") {
				return
			}
			if os.Getenv("DEBUG") == "true" {
				log.Printf("Synthesis generation error: %v", SanitizeError(err))
			}
			var fbText string
			fbText, err = synthViaFallback()
			if err != nil {
				http.Error(w, "Unable to generate response at this time. Please try again.", http.StatusInternalServerError)
				return
			}
			synthText = fbText
		} else if len(synthResp.Candidates) == 0 || synthResp.Candidates[0].Content == nil || len(synthResp.Candidates[0].Content.Parts) == 0 {
			var fbText string
			fbText, err = synthViaFallback()
			if err != nil {
				http.Error(w, "Failed to synthesize: Empty AI candidate response", http.StatusInternalServerError)
				return
			}
			synthText = fbText
		} else {
			synthText = fmt.Sprintf("%v", synthResp.Candidates[0].Content.Parts[0])
		}
	}
	synthText = strings.TrimPrefix(synthText, "```json")
	synthText = strings.TrimPrefix(synthText, "```")
	synthText = strings.TrimSuffix(synthText, "```")
	synthText = strings.TrimSpace(synthText)

	type SynthPayload struct {
		Answer                  string `json:"answer"`
		VerifiedCitationIndices []int  `json:"verified_citation_indices"`
	}

	var synthPayload SynthPayload
	err = json.Unmarshal([]byte(synthText), &synthPayload)
	if err != nil {
		if os.Getenv("DEBUG") == "true" {
			log.Printf("Synthesis JSON parse error: %v, text: %s", SanitizeError(err), SanitizeText(synthText))
		}
		json.NewEncoder(w).Encode(AskResponse{
			Answer:    SanitizeText(synthText),
			Citations: citationsList,
		})
		return
	}

	var verifiedCitations []models.Verse
	for _, idx := range synthPayload.VerifiedCitationIndices {
		if idx >= 0 && idx < len(fetchedVerses) {
			verifiedCitations = append(verifiedCitations, *fetchedVerses[idx])
		}
	}

	if len(verifiedCitations) == 0 && len(fetchedVerses) > 0 {
		verifiedCitations = append(verifiedCitations, *fetchedVerses[0])
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(AskResponse{
		Answer:    synthPayload.Answer,
		Citations: verifiedCitations,
	})
}

func (h *Handler) ReadVedas(w http.ResponseWriter, r *http.Request) {
	enableCors(w, r)
	if r.Method == "OPTIONS" {
		return
	}
	if !validateToken(r) {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	if h.askLimiter != nil && !h.askLimiter.allow(clientIP(r)) {
		http.Error(w, "Rate limit exceeded. Please wait a moment before asking again.", http.StatusTooManyRequests)
		return
	}

	veda := r.URL.Query().Get("veda")
	div1Str := r.URL.Query().Get("div1")
	div2Str := r.URL.Query().Get("div2")

	w.Header().Set("Content-Type", "application/json")

	if veda == "" {
		vedas, err := h.db.GetVedas()
		if err != nil {
			http.Error(w, SanitizeError(err).Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=86400")
		json.NewEncoder(w).Encode(vedas)
		return
	}

	if veda != "" && div1Str == "" {
		sections, err := h.db.GetVedaSections(veda)
		if err != nil {
			http.Error(w, SanitizeError(err).Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=86400")
		json.NewEncoder(w).Encode(sections)
		return
	}

	var div1, div2 int
	if div1Str != "" {
		var err error
		div1, err = strconv.Atoi(div1Str)
		if err != nil || div1 < 0 {
			http.Error(w, "Invalid div1 parameter", http.StatusBadRequest)
			return
		}
	}
	if div2Str != "" {
		var err error
		div2, err = strconv.Atoi(div2Str)
		if err != nil || div2 < 0 {
			http.Error(w, "Invalid div2 parameter", http.StatusBadRequest)
			return
		}
	}

	mantras, err := h.db.GetVedaMantras(veda, div1, div2)
	if err != nil {
		http.Error(w, SanitizeError(err).Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400")
	json.NewEncoder(w).Encode(mantras)
}

func (h *Handler) SearchVedas(w http.ResponseWriter, r *http.Request) {
	enableCors(w, r)
	if r.Method == "OPTIONS" {
		return
	}
	if !validateToken(r) {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	if h.askLimiter != nil && !h.askLimiter.allow(clientIP(r)) {
		http.Error(w, "Rate limit exceeded. Please wait a moment before asking again.", http.StatusTooManyRequests)
		return
	}

	q := r.URL.Query().Get("q")
	veda := r.URL.Query().Get("veda")
	limitStr := r.URL.Query().Get("limit")
	const maxSearchLimit = 100
	limit := 15
	if limitStr != "" {
		if parsed, err := strconv.Atoi(limitStr); err == nil && parsed > 0 {
			if parsed > maxSearchLimit {
				parsed = maxSearchLimit
			}
			limit = parsed
		}
	}

	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "public, max-age=3600")

	if strings.TrimSpace(q) == "" {
		json.NewEncoder(w).Encode([]models.VedaMantra{})
		return
	}
	if qRunes := []rune(q); len(qRunes) > 200 {
		q = string(qRunes[:200])
	}

	results, err := h.db.SearchVedas(q, veda, limit)
	if err != nil {
		http.Error(w, SanitizeError(err).Error(), http.StatusInternalServerError)
		return
	}
	if results == nil {
		results = []models.VedaMantra{}
	}

	json.NewEncoder(w).Encode(results)
}
