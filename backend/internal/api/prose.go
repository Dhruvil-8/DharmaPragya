package api

import (
	"archive/zip"
	"bufio"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

type proseRecord struct {
	Source  string `json:"source"`
	Chapter string `json:"chapter"`
	Ref     string `json:"ref"`
	Author  string `json:"author"`
	English string `json:"english"`
}

type proseSection struct {
	Index      int      `json:"index"`
	Chapter    string   `json:"chapter"`
	Author     string   `json:"author"`
	Paragraphs []string `json:"paragraphs"`
}

type proseTOCItem struct {
	Index      int    `json:"index"`
	Chapter    string `json:"chapter"`
	Author     string `json:"author"`
	ChunkCount int    `json:"chunk_count"`
}

type proseStore struct {
	bySource map[string][]proseSection
}

var (
	globalProse     *proseStore
	globalProseOnce sync.Once
)

func loadProseFromReader(r io.Reader) (*proseStore, error) {
	store := &proseStore{bySource: make(map[string][]proseSection)}
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64<<10), 2<<20)

	lastIdx := make(map[string]int)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var rec proseRecord
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			continue
		}
		src := strings.TrimSpace(rec.Source)
		ch := strings.TrimSpace(rec.Chapter)
		txt := strings.TrimSpace(rec.English)
		if src == "" || txt == "" {
			continue
		}
		if ch == "" {
			ch = src
		}
		sections := store.bySource[src]
		if idx, ok := lastIdx[src]; ok && sections[idx].Chapter == ch {
			sections[idx].Paragraphs = append(sections[idx].Paragraphs, txt)
			store.bySource[src] = sections
		} else {
			sections = append(sections, proseSection{
				Index:      len(sections),
				Chapter:    ch,
				Author:     strings.TrimSpace(rec.Author),
				Paragraphs: []string{txt},
			})
			lastIdx[src] = len(sections) - 1
			store.bySource[src] = sections
		}
	}
	// Remove stray front-matter / Table-of-Contents lines captured before the real Chapter I / Section I / Canto I.
	firstRealRe := regexp.MustCompile(`(?i)\b(section\s+i\b|chapter\s+i\b|chapter\s+1\b|canto\s+i\b|canto\s+1\b)`)
	for src, secs := range store.bySource {
		start := 0
		for i := 0; i < len(secs) && i < 4; i++ {
			ch := strings.TrimSpace(secs[i].Chapter)
			if strings.HasSuffix(ch, "Section 0") || ch == src || ch == "Valmiki Ramayana (Griffith)" {
				start = i + 1
				continue
			}
			// If a later Roman chapter from the PDF TOC precedes Chapter I / Canto I, skip past it
			if i > 0 && firstRealRe.MatchString(ch) {
				start = i
				break
			}
		}
		if start > 0 && start < len(secs) {
			trimmed := make([]proseSection, len(secs)-start)
			for i, s := range secs[start:] {
				s.Index = i
				trimmed[i] = s
			}
			store.bySource[src] = trimmed
		}
	}
	return store, scanner.Err()
}

func getProseStore() *proseStore {
	globalProseOnce.Do(func() {
		jsonlCandidates := []string{
			filepath.Join("data", "rag", "prose_pd.jsonl"),
			filepath.Join("data", "prose_pd.jsonl"),
			filepath.Join("backend", "data", "rag", "prose_pd.jsonl"),
		}
		for _, p := range jsonlCandidates {
			if f, err := os.Open(p); err == nil {
				st, lerr := loadProseFromReader(f)
				f.Close()
				if lerr == nil {
					log.Printf("Prose store loaded from %s (%d sources)", p, len(st.bySource))
					globalProse = st
					return
				}
			}
		}

		zipCandidates := []string{
			filepath.Join("data", "prose.zip"),
			filepath.Join("backend", "data", "prose.zip"),
		}
		for _, zp := range zipCandidates {
			zr, err := zip.OpenReader(zp)
			if err != nil {
				continue
			}
			for _, f := range zr.File {
				if strings.HasSuffix(f.Name, ".jsonl") {
					rc, oerr := f.Open()
					if oerr == nil {
						st, lerr := loadProseFromReader(rc)
						rc.Close()
						zr.Close()
						if lerr == nil {
							log.Printf("Prose store loaded from %s (%d sources)", zp, len(st.bySource))
							globalProse = st
							return
						}
					}
					break
				}
			}
			zr.Close()
		}
	})
	return globalProse
}

// ReadProse serves seamless section-level public-domain English prose for epics & Puranas.
// Separate from Sanskrit ReadVerses so Sanskrit-first tables remain untouched.
//
//   GET /api/prose?source=Mahabharata&list=1     -> section index (TOC)
//   GET /api/prose?source=Mahabharata&section=0  -> full seamless prose for section 0
func (h *Handler) ReadProse(w http.ResponseWriter, r *http.Request) {
	enableCors(w, r)
	if r.Method == http.MethodOptions {
		return
	}
	if !validateToken(r) {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	w.Header().Set("Content-Type", "application/json")

	source := strings.TrimSpace(r.URL.Query().Get("source"))
	if source == "" {
		http.Error(w, "source is required", http.StatusBadRequest)
		return
	}

	store := getProseStore()
	if store == nil {
		http.Error(w, "English prose archive unavailable", http.StatusServiceUnavailable)
		return
	}

	sections, ok := store.bySource[source]
	if !ok || len(sections) == 0 {
		json.NewEncoder(w).Encode(map[string]any{
			"source":         source,
			"total_sections": 0,
			"sections":       []proseTOCItem{},
		})
		return
	}

	if r.URL.Query().Get("list") == "1" {
		toc := make([]proseTOCItem, len(sections))
		for i, s := range sections {
			toc[i] = proseTOCItem{
				Index:      s.Index,
				Chapter:    s.Chapter,
				Author:     s.Author,
				ChunkCount: len(s.Paragraphs),
			}
		}
		json.NewEncoder(w).Encode(map[string]any{
			"source":         source,
			"total_sections": len(sections),
			"sections":       toc,
		})
		return
	}

	secIdx := 0
	if raw := strings.TrimSpace(r.URL.Query().Get("section")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed >= 0 {
			secIdx = parsed
		}
	}
	if secIdx >= len(sections) {
		secIdx = len(sections) - 1
	}

	cur := sections[secIdx]
	json.NewEncoder(w).Encode(map[string]any{
		"source":         source,
		"total_sections": len(sections),
		"section_index":  cur.Index,
		"chapter":        cur.Chapter,
		"author":         cur.Author,
		"paragraphs":     cur.Paragraphs,
	})
}
