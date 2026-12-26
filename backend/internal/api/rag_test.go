package api

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func float32ToFloat16Bits(f float32) uint16 {
	// Handles simple test values cleanly
	switch f {
	case 0:
		return 0x0000
	case 1:
		return 0x3C00
	case -1:
		return 0xBC00
	case 0.5:
		return 0x3800
	default:
		bits := math.Float32bits(f)
		sign := uint16((bits >> 16) & 0x8000)
		exp := int((bits>>23)&0xFF) - 127 + 15
		mant := uint16((bits >> 13) & 0x03FF)
		return sign | uint16(exp<<10) | mant
	}
}

func writeTestNPY(t *testing.T, path string, rows, cols int, data []float32) {
	t.Helper()
	var buf bytes.Buffer
	buf.WriteString("\x93NUMPY\x01\x00")
	hdr := "{'descr': '<f2', 'fortran_order': False, 'shape': (" +
		string(rune('0'+rows)) + ", " + string(rune('0'+cols)) + "), }"
	for (10+len(hdr))%16 != 15 {
		hdr += " "
	}
	hdr += "\n"
	hl := make([]byte, 2)
	binary.LittleEndian.PutUint16(hl, uint16(len(hdr)))
	buf.Write(hl)
	buf.WriteString(hdr)
	for _, v := range data {
		b := make([]byte, 2)
		binary.LittleEndian.PutUint16(b, float32ToFloat16Bits(v))
		buf.Write(b)
	}
	if err := os.WriteFile(path, buf.Bytes(), 0o600); err != nil {
		t.Fatalf("write npy: %v", err)
	}
}

func TestRAGLoadAndSearch(t *testing.T) {
	dir := t.TempDir()
	jsonl := filepath.Join(dir, "corpus_v3_pd.jsonl")
	npy := filepath.Join(dir, "corpus_v3_pd_qwen3_0.6b_fp16.npy")

	units := []ragUnit{
		{ID: "bg_2_47", Tradition: "Itihasa/Gita", Source: "Bhagavad Gita", Ref: "BG 2.47", AlignmentLevel: "verse", Author: "PD", English: "Duty without fruits"},
		{ID: "rv_1_1_1", Tradition: "Shruti/Veda", Source: "Rigveda", Ref: "RV 1.1.1", AlignmentLevel: "verse", Author: "Griffith", English: "I laud Agni"},
	}
	var jbuf bytes.Buffer
	for _, u := range units {
		b, _ := json.Marshal(u)
		jbuf.Write(b)
		jbuf.WriteByte('\n')
	}
	if err := os.WriteFile(jsonl, jbuf.Bytes(), 0o600); err != nil {
		t.Fatalf("write jsonl: %v", err)
	}
	writeTestNPY(t, npy, 2, 2, []float32{1, 0, 0, 1})

	idx, err := loadRAGIndex(jsonl, npy)
	if err != nil {
		t.Fatalf("loadRAGIndex: %v", err)
	}
	res := idx.search([]float32{1, 0}, "duty", "", 2, 0.45)
	if res.OutOfScope {
		t.Fatalf("expected in-scope, got out-of-scope")
	}
	if len(res.Overall) == 0 || res.Overall[0].Unit.Ref != "BG 2.47" {
		t.Fatalf("expected BG 2.47 #1, got %+v", res.Overall)
	}

	oos := idx.search([]float32{0.2, 0.2}, "stock tip", "", 2, 0.45)
	if !oos.OutOfScope {
		t.Fatalf("expected out-of-scope for score %.3f", oos.Top1Score)
	}
	filt := idx.search([]float32{1, 0}, "agni", "Rigveda", 2, 0.45)
	if len(filt.Overall) != 1 || filt.Overall[0].Unit.Ref != "RV 1.1.1" {
		t.Fatalf("expected filtered RV 1.1.1, got %+v", filt.Overall)
	}
}

func TestExpandDharmaQuery(t *testing.T) {
	got := expandDharmaQuery("type of dana")
	if !strings.Contains(got, "charity") || !strings.Contains(got, "almsgiving") {
		t.Fatalf("expected dana synonym expansion, got %q", got)
	}
	plain := "what is the weather tomorrow"
	if expandDharmaQuery(plain) != plain {
		t.Fatalf("expected non-dharma query unchanged")
	}
}
