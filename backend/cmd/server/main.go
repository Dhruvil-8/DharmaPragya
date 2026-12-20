package main

import (
	"archive/zip"
	"compress/gzip"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"dharmapragya/internal/api"
	"dharmapragya/internal/storage"

	"github.com/joho/godotenv"
)

type gzipResponseWriter struct {
	io.Writer
	http.ResponseWriter
	wroteHeader bool
	skipGzip    bool
}

func (w *gzipResponseWriter) WriteHeader(status int) {
	w.wroteHeader = true
	if status == http.StatusNotModified || status == http.StatusNoContent {
		w.skipGzip = true
		w.Header().Del("Content-Encoding")
	}
	w.ResponseWriter.WriteHeader(status)
}

func (w *gzipResponseWriter) Write(b []byte) (int, error) {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	if w.skipGzip {
		return w.ResponseWriter.Write(b)
	}
	return w.Writer.Write(b)
}

func (w *gzipResponseWriter) Flush() {
	if w.skipGzip {
		if f, ok := w.ResponseWriter.(http.Flusher); ok {
			f.Flush()
		}
		return
	}
	if f, ok := w.Writer.(interface{ Flush() error }); ok {
		_ = f.Flush()
	}
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func gzipMiddleware(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions || !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			next(w, r)
			return
		}
		w.Header().Set("Content-Encoding", "gzip")
		gz := gzip.NewWriter(w)
		gzw := &gzipResponseWriter{Writer: gz, ResponseWriter: w}
		defer func() {
			if !gzw.skipGzip {
				_ = gz.Close()
			}
		}()
		next(gzw, r)
	}
}

func ensureUnpacked(dbPath, zipPath string) {
	if _, err := os.Stat(dbPath); err == nil {
		return // DB file already exists
	}
	if _, err := os.Stat(zipPath); os.IsNotExist(err) {
		return
	}
	log.Printf("Unpacking %s -> %s for first-time startup...", zipPath, dbPath)
	r, err := zip.OpenReader(zipPath)
	if err != nil {
		log.Printf("Warning: could not open zip %s: %v", zipPath, err)
		return
	}
	defer r.Close()

	for _, f := range r.File {
		if strings.HasSuffix(f.Name, ".db") {
			rc, err := f.Open()
			if err != nil {
				log.Printf("Warning: could not read %s: %v", f.Name, err)
				continue
			}
			out, err := os.OpenFile(dbPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, f.Mode())
			if err != nil {
				rc.Close()
				log.Printf("Warning: could not create %s: %v", dbPath, err)
				continue
			}
			_, copyErr := io.Copy(out, rc)
			out.Close()
			rc.Close()
			if copyErr != nil {
				_ = os.Remove(dbPath)
				log.Printf("Warning: failed to unpack %s: %v", dbPath, copyErr)
				continue
			}
			log.Printf("Successfully unpacked %s", dbPath)
			break
		}
	}
}

func isDeploymentEnv() bool {
	return os.Getenv("DEPLOYED") == "true" ||
		os.Getenv("SILENT_LOGS") == "true" ||
		os.Getenv("ENV") == "production" ||
		os.Getenv("ENVIRONMENT") == "production" ||
		os.Getenv("SPACE_ID") != "" || // Hugging Face Spaces automatically sets SPACE_ID
		os.Getenv("SPACE_REPO_NAME") != "" ||
		os.Getenv("PORT") == "7860" || // Hugging Face Spaces default port
		os.Getenv("PRODUCTION") == "true"
}

func main() {
	_ = godotenv.Load()

	// In deployment / production environments (e.g. Hugging Face Spaces),
	// completely discard terminal output so that zero data/errors are printed
	// to public container or space logs.
	if isDeploymentEnv() && strings.ToLower(os.Getenv("DEBUG")) != "true" {
		log.SetOutput(io.Discard)
	} else {
		log.SetOutput(api.NewSanitizingWriter(os.Stderr))
	}
	dbPath := "./data/scriptures.db"
	vedasDBPath := "./data/vedas.db"
	dictDBPath := "./data/dictionary.db"

	ensureUnpacked(dbPath, "./data/scriptures.zip")
	ensureUnpacked(vedasDBPath, "./data/vedas.zip")
	ensureUnpacked(dictDBPath, "./data/dictionary.zip")

	db, err := storage.NewSQLiteStorage(dbPath, vedasDBPath, dictDBPath)
	if err != nil {
		log.Fatalf("Failed to open databases: %v", err)
	}
	defer db.Close()

	handler := api.NewHandler(db)
	defer handler.Close()

	http.HandleFunc("/api/read", gzipMiddleware(handler.ReadVerses))
	http.HandleFunc("/api/prose", gzipMiddleware(handler.ReadProse))
	http.HandleFunc("/api/search", gzipMiddleware(handler.SearchVerses))
	http.HandleFunc("/api/veda/read", gzipMiddleware(handler.ReadVedas))
	http.HandleFunc("/api/veda/search", gzipMiddleware(handler.SearchVedas))
	http.HandleFunc("/api/dictionary/lookup", gzipMiddleware(handler.LookupDictionaryWord))
	http.HandleFunc("/api/ask", handler.AskAI)
	
	// Serve static audio files (publicly accessible for HTML5 audio streaming)
	audioHandler := http.StripPrefix("/api/audio/", http.FileServer(http.Dir("../raw_data/gita/audio")))
	http.HandleFunc("/api/audio/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Range, Accept, Content-Type")
		if r.Method == "OPTIONS" {
			return
		}
		audioHandler.ServeHTTP(w, r)
	})

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	log.Printf("Server listening on :%s (scriptures.db + vedas.db + dictionary.db active)\n", port)
	srv := &http.Server{
		Addr:              ":" + port,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      120 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	if err := srv.ListenAndServe(); err != nil {
		log.Fatalf("Server failed: %v", err)
	}
}
