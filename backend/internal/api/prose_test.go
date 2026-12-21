package api

import (
	"strings"
	"testing"
)

func TestLoadProseFromReaderGroupsConsecutiveChapters(t *testing.T) {
	sample := strings.Join([]string{
		`{"source":"Mahabharata","chapter":"Book 1, Section I","ref":"MBH 1.I (p1)","author":"K.M. Ganguli","english":"First paragraph."}`,
		`{"source":"Mahabharata","chapter":"Book 1, Section I","ref":"MBH 1.I (p2)","author":"K.M. Ganguli","english":"Second paragraph."}`,
		`{"source":"Mahabharata","chapter":"Book 1, Section II","ref":"MBH 1.II (p1)","author":"K.M. Ganguli","english":"Next section."}`,
	}, "\n")

	st, err := loadProseFromReader(strings.NewReader(sample))
	if err != nil {
		t.Fatalf("loadProseFromReader: %v", err)
	}
	secs := st.bySource["Mahabharata"]
	if len(secs) != 2 {
		t.Fatalf("expected 2 sections, got %d", len(secs))
	}
	if len(secs[0].Paragraphs) != 2 {
		t.Fatalf("expected 2 paragraphs in section 0, got %d", len(secs[0].Paragraphs))
	}
	if secs[1].Chapter != "Book 1, Section II" {
		t.Fatalf("unexpected section 1 chapter: %q", secs[1].Chapter)
	}
}

func TestLoadProseSkipsFrontMatterTOC(t *testing.T) {
	sample := strings.Join([]string{
		`{"source":"Garuda Purana","chapter":"Garuda Purana","ref":"GP #1","author":"Wood","english":"TOC banner"}`,
		`{"source":"Garuda Purana","chapter":"CHAPTER XIV deals with Heaven.","ref":"GP #2","author":"Wood","english":"TOC snippet"}`,
		`{"source":"Garuda Purana","chapter":"CHAPTER I.","ref":"GP #3","author":"Wood","english":"Real chapter 1."}`,
		`{"source":"Garuda Purana","chapter":"CHAPTER II.","ref":"GP #4","author":"Wood","english":"Real chapter 2."}`,
	}, "\n")

	st, err := loadProseFromReader(strings.NewReader(sample))
	if err != nil {
		t.Fatalf("loadProseFromReader: %v", err)
	}
	secs := st.bySource["Garuda Purana"]
	if len(secs) != 2 || secs[0].Index != 0 || secs[0].Chapter != "CHAPTER I." {
		t.Fatalf("expected TOC skipped and CHAPTER I. at index 0, got %+v", secs)
	}
}
