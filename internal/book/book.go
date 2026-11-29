// Package book reads, checks and writes .duck files: a book made from a PDF,
// stored as a zip of book.html, its pictures and (optionally) the original
// PDF. Like internal/pages it works on readers and writers only: no files of
// the data folder, no HTTP.
package book

import (
	"archive/zip"
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"regexp"
	"strings"
	"time"
)

// The parts of a book.
const (
	HTML   = "book.html"
	Source = "source.pdf"
)

// Limits for each part. The whole book is limited by the store.
const (
	MaxHTML   = 64 << 20 // the transcription of a 500-page book is a few MB
	MaxImage  = 32 << 20 // same as an image page
	MaxSource = 1 << 30
	MaxParts  = 20000
)

var imageRe = regexp.MustCompile(`^images/[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(webp|png|jpg)$`)

// ValidPart reports whether name may be a part of a book. Only book.html,
// source.pdf and images/<name>.webp|png|jpg are, which rules out absolute
// paths, "..", folders and anything else.
func ValidPart(name string) bool {
	return name == HTML || name == Source || imageRe.MatchString(name)
}

func maxPart(name string) uint64 {
	switch name {
	case HTML:
		return MaxHTML
	case Source:
		return MaxSource
	}
	return MaxImage
}

// ContentType is the media type a part is served with.
func ContentType(name string) string {
	switch {
	case name == HTML:
		return "text/html; charset=utf-8"
	case name == Source:
		return "application/pdf"
	case strings.HasSuffix(name, ".webp"):
		return "image/webp"
	case strings.HasSuffix(name, ".png"):
		return "image/png"
	}
	return "image/jpeg"
}

// Book is an opened, checked .duck.
type Book struct {
	r     io.ReaderAt
	files map[string]*zip.File
}

// Open reads a .duck's list of parts and checks it.
func Open(r io.ReaderAt, size int64) (*Book, error) {
	z, err := zip.NewReader(r, size)
	if err != nil {
		return nil, errors.New("isn't a book (.duck): it can't be read as a zip")
	}
	if len(z.File) > MaxParts {
		return nil, fmt.Errorf("has more than %d parts", MaxParts)
	}
	b := &Book{r: r, files: map[string]*zip.File{}}
	for _, f := range z.File {
		if !ValidPart(f.Name) {
			return nil, fmt.Errorf("holds %q: a book has only book.html, images/*.webp|png|jpg and source.pdf", f.Name)
		}
		if b.files[f.Name] != nil {
			return nil, fmt.Errorf("holds %q twice", f.Name)
		}
		if f.UncompressedSize64 > maxPart(f.Name) {
			return nil, fmt.Errorf("%q is larger than %d MiB", f.Name, maxPart(f.Name)>>20)
		}
		if f.Method != zip.Store && f.Method != zip.Deflate {
			return nil, fmt.Errorf("%q is compressed in a way MotherGoose can't read", f.Name)
		}
		b.files[f.Name] = f
	}
	if b.files[HTML] == nil {
		return nil, errors.New("has no book.html")
	}
	return b, nil
}

// Part opens one part of the book. A part stored uncompressed (pictures and
// the original PDF, as Write stores them) is read straight from the file, so
// it can be sent a piece at a time. A missing part is fs.ErrNotExist.
func (b *Book) Part(name string) (io.ReadSeeker, int64, error) {
	f := b.files[name]
	if f == nil {
		return nil, 0, fmt.Errorf("%q: %w", name, fs.ErrNotExist)
	}
	if f.Method == zip.Store {
		off, err := f.DataOffset()
		if err != nil {
			return nil, 0, err
		}
		return io.NewSectionReader(b.r, off, int64(f.UncompressedSize64)), int64(f.UncompressedSize64), nil
	}
	// shortcut: a compressed part (only book.html, from Write) is read whole, within MaxHTML; stream it if books made elsewhere compress big parts.
	rc, err := f.Open()
	if err != nil {
		return nil, 0, err
	}
	defer rc.Close()
	data, err := io.ReadAll(io.LimitReader(rc, int64(maxPart(name))+1))
	if err != nil {
		return nil, 0, err
	}
	return bytes.NewReader(data), int64(len(data)), nil
}

// Part is a new part of a book being written.
type Part struct {
	Name string
	Body io.Reader
}

// Write writes a book: the parts given, and the parts named in keep copied
// across unchanged from old (the book it replaces; nil for a new one).
// book.html must be among them. Pictures and the original PDF are stored
// uncompressed, so they can be sent a piece at a time.
func Write(w io.Writer, old *Book, parts []Part, keep []string) error {
	seen := map[string]bool{}
	add := func(name string) error {
		if !ValidPart(name) {
			return fmt.Errorf("%q can't be part of a book: only book.html, images/*.webp|png|jpg and source.pdf", name)
		}
		if seen[name] {
			return fmt.Errorf("%q is given twice", name)
		}
		seen[name] = true
		return nil
	}
	for _, p := range parts {
		if err := add(p.Name); err != nil {
			return err
		}
	}
	for _, name := range keep {
		if err := add(name); err != nil {
			return err
		}
		if old == nil || old.files[name] == nil {
			return fmt.Errorf("%q can't be kept: the book doesn't have it", name)
		}
	}
	if !seen[HTML] {
		return errors.New("has no book.html")
	}
	z := zip.NewWriter(w)
	now := time.Now() // or unzip tools show a date of 0
	for _, p := range parts {
		method := zip.Store
		if p.Name == HTML {
			method = zip.Deflate
		}
		out, err := z.CreateHeader(&zip.FileHeader{Name: p.Name, Method: method, Modified: now})
		if err != nil {
			return err
		}
		if _, err := io.Copy(out, p.Body); err != nil {
			return err
		}
	}
	for _, name := range keep {
		if err := z.Copy(old.files[name]); err != nil {
			return err
		}
	}
	return z.Close()
}
