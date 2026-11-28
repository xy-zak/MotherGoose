package book

import (
	"archive/zip"
	"bytes"
	"errors"
	"io"
	"io/fs"
	"strings"
	"testing"
)

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>T</title><meta name="duckling" content="1"></head><body><section id="a" data-page="1"><h1 id="b1">A</h1></section></body></html>`

func write(t *testing.T, old *Book, parts map[string]string, keep ...string) *Book {
	t.Helper()
	var ps []Part
	for _, n := range []string{HTML, Source, "images/0001.webp", "images/page-0002.png"} {
		if v, ok := parts[n]; ok {
			ps = append(ps, Part{Name: n, Body: strings.NewReader(v)})
		}
	}
	var buf bytes.Buffer
	if err := Write(&buf, old, ps, keep); err != nil {
		t.Fatal(err)
	}
	b, err := Open(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func read(t *testing.T, b *Book, name string) string {
	t.Helper()
	r, n, err := b.Part(name)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := io.ReadAll(r)
	if int64(len(data)) != n {
		t.Fatalf("%s: size %d, read %d", name, n, len(data))
	}
	return string(data)
}

func TestWriteAndRead(t *testing.T) {
	b := write(t, nil, map[string]string{HTML: html, Source: "%PDF-1.4 0123456789", "images/0001.webp": "RIFF"})
	if read(t, b, HTML) != html || read(t, b, "images/0001.webp") != "RIFF" {
		t.Fatal("parts changed on the way through")
	}
	// The original PDF is stored, so it can be read a piece at a time.
	r, _, _ := b.Part(Source)
	if _, ok := r.(*io.SectionReader); !ok {
		t.Fatalf("source.pdf is a %T, want a section of the file", r)
	}
	r.Seek(9, io.SeekStart)
	piece := make([]byte, 4)
	io.ReadFull(r, piece)
	if string(piece) != "0123" {
		t.Fatalf("range read %q", piece)
	}
	if _, _, err := b.Part("images/none.webp"); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("missing part: %v", err)
	}
}

func TestEditKeepsUnchangedParts(t *testing.T) {
	old := write(t, nil, map[string]string{HTML: html, Source: "%PDF-old", "images/0001.webp": "one"})
	b := write(t, old, map[string]string{HTML: "<p>new", "images/page-0002.png": "two"}, Source, "images/0001.webp")
	if read(t, b, HTML) != "<p>new" || read(t, b, Source) != "%PDF-old" || read(t, b, "images/0001.webp") != "one" || read(t, b, "images/page-0002.png") != "two" {
		t.Fatal("edit lost or changed a part")
	}
	if len(b.files) != 4 {
		t.Fatalf("parts: %d", len(b.files))
	}
	// Parts not kept are gone; parts that aren't there can't be kept.
	b = write(t, b, map[string]string{HTML: "<p>again"})
	if _, _, err := b.Part(Source); err == nil {
		t.Fatal("a part not kept survived")
	}
	if err := Write(io.Discard, b, nil, []string{HTML, Source}); err == nil {
		t.Fatal("kept a part the book doesn't have")
	}
	if err := Write(io.Discard, nil, []Part{{HTML, strings.NewReader("x")}}, []string{Source}); err == nil {
		t.Fatal("kept a part of no book")
	}
}

func TestWriteRefuses(t *testing.T) {
	cases := map[string][]Part{
		"no book.html": {{Source, strings.NewReader("%PDF")}},
		"twice":        {{HTML, strings.NewReader("a")}, {HTML, strings.NewReader("b")}},
		"traversal":    {{HTML, strings.NewReader("a")}, {"images/../x.png", strings.NewReader("b")}},
	}
	for what, parts := range cases {
		if err := Write(io.Discard, nil, parts, nil); err == nil {
			t.Errorf("%s: written", what)
		}
	}
}

// zipOf builds a zip by hand, with names Write would never produce.
func zipOf(t *testing.T, names ...string) (*bytes.Reader, int64) {
	t.Helper()
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	for _, n := range names {
		w, err := z.CreateHeader(&zip.FileHeader{Name: n, Method: zip.Store})
		if err != nil {
			t.Fatal(err)
		}
		w.Write([]byte("x"))
	}
	z.Close()
	return bytes.NewReader(buf.Bytes()), int64(buf.Len())
}

func TestOpenRefuses(t *testing.T) {
	cases := map[string][]string{
		"missing book.html": {Source},
		"parent folder":     {HTML, "../book.html"},
		"inside images":     {HTML, "images/../../etc.png"},
		"absolute":          {HTML, "/images/a.png"},
		"backslash":         {HTML, `images\a.png`},
		"unknown file":      {HTML, "script.js"},
		"unknown image":     {HTML, "images/a.svg"},
		"sub-folder":        {HTML, "images/x/a.png"},
		"hidden":            {HTML, "images/.a.png"},
		"duplicate":         {HTML, HTML},
	}
	for what, names := range cases {
		if _, err := Open(zipOf(t, names...)); err == nil {
			t.Errorf("%s: opened", what)
		}
	}
	if _, err := Open(bytes.NewReader([]byte("not a zip")), 9); err == nil {
		t.Error("opened a file that isn't a zip")
	}
	if _, err := Open(zipOf(t, HTML, Source, "images/0001.webp", "images/p-1.jpg")); err != nil {
		t.Errorf("a valid book: %v", err)
	}
}

func TestPartSizeLimit(t *testing.T) {
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	z.CreateHeader(&zip.FileHeader{Name: HTML, Method: zip.Deflate})
	w, _ := z.CreateHeader(&zip.FileHeader{Name: "images/big.png", Method: zip.Deflate})
	w.Write(make([]byte, MaxImage+1)) // compresses to almost nothing: a zip bomb in small
	z.Close()
	if _, err := Open(bytes.NewReader(buf.Bytes()), int64(buf.Len())); err == nil || !strings.Contains(err.Error(), "larger") {
		t.Fatalf("oversized part: %v", err)
	}
}
