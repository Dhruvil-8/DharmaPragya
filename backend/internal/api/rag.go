package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ragUnit is one row from corpus_v3_pd.jsonl (33,529 public-domain units).
type ragUnit struct {
	ID             string `json:"id"`
	Tradition      string `json:"tradition"`
	Source         string `json:"source"`
	AlignmentLevel string `json:"alignment_level"`
	Chapter        string `json:"chapter"`
	Ref            string `json:"ref"`
	Author         string `json:"author"`
	License        string `json:"license"`
	Sanskrit       string `json:"sanskrit"`
	English        string `json:"english"`
	DBSource       string `json:"db_source"`
	DBSectionID    *int   `json:"db_section_id"`
	DBChapterNum   *int   `json:"db_chapter_num"`
	EmbeddedLabel  string `json:"-"`
}

// ragHit is one scored retrieval result.
type ragHit struct {
	Unit  ragUnit
	Score float32
}

// ragResult holds a full semantic search result.
type ragResult struct {
	Query      string
	Top1Score  float32
	OutOfScope bool
	Overall    []ragHit
	RishiView  []ragHit
}

var (
	ragTraditionOrder = []string{
		"Shruti/Veda",
		"Shruti/Upanishad",
		"Itihasa/Gita",
		"Itihasa/Ramayana",
		"Itihasa/Mahabharata",
		"Purana",
		"Darshana/Stotra",
	}

	// Compact Sanskrit/Dharma term expansion for short queries (e.g. "type of dana" -> gift/charity/almsgiving).
	dharmaSynonyms = map[string]string{
		"dana":     "charity gift almsgiving giving donation",
		"daana":    "charity gift almsgiving giving donation",
		"dāna":     "charity gift almsgiving giving donation",
		"karma":    "action duty work results fruit",
		"dharma":   "righteousness duty law moral order",
		"bhakti":   "devotion love surrender worship",
		"moksha":   "liberation freedom emancipation salvation",
		"atman":    "self soul spirit eternal",
		"atma":     "self soul spirit eternal",
		"brahman":  "absolute supreme reality consciousness",
		"krodha":   "anger wrath rage",
		"kama":     "desire lust craving",
		"ahimsa":   "non-violence harmlessness compassion",
		"dhyana":   "meditation concentration contemplation",
		"shanti":   "peace calm tranquility",
		"guru":     "teacher preceptor master",
		"yajna":    "sacrifice offering worship",
		"tapas":    "austerity discipline penance",
		"shraddha": "faith trust reverence",
		"jnana":    "knowledge wisdom insight",
		"vairagya": "detachment renunciation dispassion",
		"kshama":   "forgiveness patience forbearance",
		"satya":    "truth truthfulness reality",
		"sattva":   "purity goodness harmony",
		"rajas":    "passion activity restlessness",
		"tamas":    "ignorance inertia darkness",
		"guna":     "quality mode nature sattva rajas tamas",
		"gunas":    "qualities modes nature sattva rajas tamas",
		"prana":    "breath life force vital energy",
		"maya":     "illusion appearance",
		"sankhya":  "knowledge philosophy wisdom",
		"shoka":    "grief sorrow lamentation",
	}

	globalRAG     *ragIndex
	globalRAGOnce sync.Once
	npyShapeRe    = regexp.MustCompile(`'shape'\s*:\s*\(\s*(\d+)\s*,\s*(\d+)\s*,?\s*\)`)

	// Bounded cache for query embeddings to avoid repeated CPU encodes on popular queries.
	embedCacheMu sync.Mutex
	embedCache   = make(map[string][]float32, 128)
)

// expandDharmaQuery appends English equivalents for common transliterated Sanskrit terms.
func expandDharmaQuery(q string) string {
	lower := strings.ToLower(q)
	tokens := strings.FieldsFunc(lower, func(r rune) bool {
		return r == ' ' || r == ',' || r == '?' || r == '.' || r == '!' || r == ';' || r == ':'
	})
	var extras []string
	seen := make(map[string]bool)
	for _, tok := range tokens {
		if syn, ok := dharmaSynonyms[tok]; ok && !seen[tok] {
			seen[tok] = true
			extras = append(extras, syn)
		}
	}
	if len(extras) == 0 {
		return q
	}
	return q + " (" + strings.Join(extras, ", ") + ")"
}

type ragIndex struct {
	units []ragUnit
	vecs  []float32 // flattened row-major (N * dim)
	dim   int
}

func defaultRAGDataDir() string {
	if d := strings.TrimSpace(os.Getenv("RAG_DATA_DIR")); d != "" {
		return d
	}
	candidates := []string{
		filepath.Join("data", "rag"),
		filepath.Join("backend", "data", "rag"),
		`D:\vector\dharma_lab`,
	}
	for _, c := range candidates {
		if _, err := os.Stat(filepath.Join(c, "corpus_v3_pd_qwen3_0.6b_fp16.npy")); err == nil {
			return c
		}
	}
	return ""
}

func getRAGIndex() *ragIndex {
	globalRAGOnce.Do(func() {
		dir := defaultRAGDataDir()
		if dir == "" {
			return
		}
		idx, err := loadRAGIndex(
			filepath.Join(dir, "corpus_v3_pd.jsonl"),
			filepath.Join(dir, "corpus_v3_pd_qwen3_0.6b_fp16.npy"),
		)
		if err != nil {
			log.Printf("RAG index load skipped: %v", err)
			return
		}
		log.Printf("RAG index loaded: %d units x %d dims from %s", len(idx.units), idx.dim, dir)
		globalRAG = idx
	})
	return globalRAG
}

// float16ToFloat32 converts an IEEE-754 binary16 value to float32 in pure Go.
func float16ToFloat32(h uint16) float32 {
	sign := uint32(h>>15) & 1
	exp := uint32(h>>10) & 0x1F
	mant := uint32(h) & 0x3FF

	var bits uint32
	switch exp {
	case 0:
		if mant == 0 {
			bits = sign << 31
		} else {
			// subnormal
			expVal := int32(-14)
			for (mant & 0x400) == 0 {
				mant <<= 1
				expVal--
			}
			mant &= 0x3FF
			bits = (sign << 31) | (uint32(expVal+127) << 23) | (mant << 13)
		}
	case 0x1F:
		bits = (sign << 31) | (0xFF << 23) | (mant << 13)
	default:
		bits = (sign << 31) | ((exp + 112) << 23) | (mant << 13)
	}
	return math.Float32frombits(bits)
}

// readNPYFloat16 reads a 2D little-endian float16 NumPy .npy (v1 or v2) file into float32.
func readNPYFloat16(path string) ([]float32, int, int, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, 0, 0, err
	}
	defer f.Close()

	magic := make([]byte, 8)
	if _, err := io.ReadFull(f, magic); err != nil {
		return nil, 0, 0, err
	}
	if string(magic[:6]) != "\x93NUMPY" {
		return nil, 0, 0, fmt.Errorf("invalid npy magic")
	}
	major := magic[6]
	var headerLen int
	if major == 1 {
		b := make([]byte, 2)
		if _, err := io.ReadFull(f, b); err != nil {
			return nil, 0, 0, err
		}
		headerLen = int(binary.LittleEndian.Uint16(b))
	} else {
		b := make([]byte, 4)
		if _, err := io.ReadFull(f, b); err != nil {
			return nil, 0, 0, err
		}
		headerLen = int(binary.LittleEndian.Uint32(b))
	}
	header := make([]byte, headerLen)
	if _, err := io.ReadFull(f, header); err != nil {
		return nil, 0, 0, err
	}
	hs := string(header)
	if !strings.Contains(hs, "<f2") && !strings.Contains(hs, "f2") {
		return nil, 0, 0, fmt.Errorf("expected float16 (<f2) npy, got header: %s", strings.TrimSpace(hs))
	}
	m := npyShapeRe.FindStringSubmatch(hs)
	if len(m) != 3 {
		return nil, 0, 0, fmt.Errorf("could not parse npy shape from header: %s", strings.TrimSpace(hs))
	}
	rows, err1 := strconv.Atoi(m[1])
	cols, err2 := strconv.Atoi(m[2])
	if err1 != nil || err2 != nil || rows <= 0 || cols <= 0 {
		return nil, 0, 0, fmt.Errorf("invalid npy shape: %s x %s", m[1], m[2])
	}
	total := rows * cols
	raw := make([]byte, total*2)
	if _, err := io.ReadFull(f, raw); err != nil {
		return nil, 0, 0, err
	}
	out := make([]float32, total)
	for i := 0; i < total; i++ {
		h := binary.LittleEndian.Uint16(raw[i*2 : i*2+2])
		out[i] = float16ToFloat32(h)
	}
	return out, rows, cols, nil
}

func loadRAGIndex(jsonlPath, npyPath string) (*ragIndex, error) {
	f, err := os.Open(jsonlPath)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	units := make([]ragUnit, 0, 34000)
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 0, 64<<10), 2<<20)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var u ragUnit
		if err := json.Unmarshal([]byte(line), &u); err != nil {
			return nil, fmt.Errorf("jsonl line %d: %w", len(units)+1, err)
		}
		if u.Source == "Mahabharata" && u.DBChapterNum != nil &&
			strings.Contains(u.Chapter, "Book 6 (") &&
			*u.DBChapterNum >= 25 && *u.DBChapterNum <= 42 {
			u.EmbeddedLabel = "Bhagavad Gita (in MBH Bhishma Parva)"
		}
		units = append(units, u)
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}

	vecs, rows, dim, err := readNPYFloat16(npyPath)
	if err != nil {
		return nil, err
	}
	if rows != len(units) {
		return nil, fmt.Errorf("row count mismatch: jsonl=%d npy=%d", len(units), rows)
	}
	return &ragIndex{units: units, vecs: vecs, dim: dim}, nil
}

func matchesSourceFilter(u ragUnit, filter string) bool {
	f := strings.ToLower(strings.TrimSpace(filter))
	if f == "" || f == "all" {
		return true
	}
	return strings.Contains(strings.ToLower(u.Source), f) ||
		strings.Contains(strings.ToLower(u.Tradition), f)
}

func (idx *ragIndex) search(qvec []float32, query, sourceFilter string, topK int, minScore float32) ragResult {
	if len(qvec) != idx.dim {
		return ragResult{Query: query, OutOfScope: true}
	}
	if topK <= 0 {
		topK = 8
	}
	hasFilter := sourceFilter != "" && !strings.EqualFold(strings.TrimSpace(sourceFilter), "all")
	if minScore <= 0 {
		if hasFilter {
			minScore = 0.25
		} else {
			minScore = 0.40
		}
	}
	var top1 float32 = -1
	overall := make([]ragHit, 0, topK+1)
	bestByTrad := make(map[string]ragHit, len(ragTraditionOrder))

	dim := idx.dim
	for i := range idx.units {
		u := idx.units[i]
		if hasFilter && !matchesSourceFilter(u, sourceFilter) {
			continue
		}
		base := i * dim
		var dot float32
		for j := 0; j < dim; j++ {
			dot += idx.vecs[base+j] * qvec[j]
		}
		if dot > top1 {
			top1 = dot
		}
		if !hasFilter {
			if prev, ok := bestByTrad[u.Tradition]; !ok || dot > prev.Score {
				bestByTrad[u.Tradition] = ragHit{Unit: u, Score: dot}
			}
		}
		if len(overall) < topK || dot > overall[len(overall)-1].Score {
			overall = append(overall, ragHit{Unit: u, Score: dot})
			sort.Slice(overall, func(a, b int) bool { return overall[a].Score > overall[b].Score })
			if len(overall) > topK {
				overall = overall[:topK]
			}
		}
	}

	rishi := make([]ragHit, 0, len(ragTraditionOrder))
	for _, tr := range ragTraditionOrder {
		if h, ok := bestByTrad[tr]; ok && h.Score >= minScore {
			rishi = append(rishi, h)
		}
	}

	return ragResult{
		Query:      query,
		Top1Score:  top1,
		OutOfScope: top1 < minScore,
		Overall:    overall,
		RishiView:  rishi,
	}
}

// embedQueryViaHTTP calls EMBED_URL (default http://127.0.0.1:8788/embed)
// which accepts {"text":"..."} (or llama.cpp {"content":"..."}) and returns
// {"embedding":[...]} (float32 slice).
func embedQueryViaHTTP(ctx context.Context, text string) ([]float32, error) {
	cacheKey := strings.ToLower(strings.TrimSpace(text))
	embedCacheMu.Lock()
	if cached, ok := embedCache[cacheKey]; ok {
		embedCacheMu.Unlock()
		return cached, nil
	}
	embedCacheMu.Unlock()

	embedURL := strings.TrimSpace(os.Getenv("EMBED_URL"))
	if embedURL == "" {
		embedURL = "http://127.0.0.1:8788/embed"
	}
	payload, err := json.Marshal(map[string]string{
		"text":    text,
		"content": text,
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, embedURL, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 60 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return nil, fmt.Errorf("embed service status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var parsed struct {
		Embedding []float32 `json:"embedding"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&parsed); err != nil {
		return nil, err
	}
	if len(parsed.Embedding) == 0 {
		return nil, fmt.Errorf("empty embedding returned")
	}

	embedCacheMu.Lock()
	if len(embedCache) >= 128 {
		for k := range embedCache {
			delete(embedCache, k)
			break
		}
	}
	embedCache[cacheKey] = parsed.Embedding
	embedCacheMu.Unlock()
	return parsed.Embedding, nil
}

// formatRAGOnlyMarkdown renders a clean, honest RAG-only answer when AI synthesis is unavailable.
func formatRAGOnlyMarkdown(res ragResult) string {
	var sb strings.Builder
	sb.WriteString("> **AI service unavailable** — showing verified passages retrieved directly from scripture *(public-domain semantic RAG · English corpus + linked Sanskrit)*.\n\n")
	if res.OutOfScope {
		sb.WriteString(fmt.Sprintf("No strong match was found in the scripture corpus for this question (top similarity `%.2f`). Try rephrasing around a philosophical concept, life dilemma, or scripture topic.\n", res.Top1Score))
		return sb.String()
	}
	hits := res.RishiView
	if len(hits) == 0 {
		hits = res.Overall
	}
	for _, h := range hits {
		u := h.Unit
		label := u.Ref
		if u.EmbeddedLabel != "" {
			label = fmt.Sprintf("%s — %s", u.Ref, u.EmbeddedLabel)
		}
		sb.WriteString(fmt.Sprintf("### %s · %s *(%.2f)*\n", label, u.Source, h.Score))
		if u.Sanskrit != "" {
			sb.WriteString(fmt.Sprintf("> %s\n\n", strings.TrimSpace(u.Sanskrit)))
		}
		snippet := strings.TrimSpace(u.English)
		if r := []rune(snippet); len(r) > 650 {
			snippet = string(r[:650]) + "…"
		}
		sb.WriteString(snippet + "\n")
		sb.WriteString(fmt.Sprintf("\n*%s · %s · %s*\n\n", u.Tradition, u.AlignmentLevel, u.Author))
	}
	return sb.String()
}
