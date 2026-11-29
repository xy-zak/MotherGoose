package store

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"testing"

	"mothergoose/internal/book"
)

// duckBytes is a small book: book.html and an original PDF.
func duckBytes(t *testing.T, html string) []byte {
	t.Helper()
	var buf bytes.Buffer
	err := book.Write(&buf, nil, []book.Part{{Name: book.HTML, Body: strings.NewReader(html)}, {Name: book.Source, Body: strings.NewReader(tinyPDF)}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func partText(t *testing.T, s *Store, id string, sc Scope, name, part string) string {
	t.Helper()
	p, err := s.OpenBookPart(id, sc, name, part)
	if err != nil {
		t.Fatalf("%s/%s: %v", name, part, err)
	}
	defer p.Close()
	b, _ := io.ReadAll(p)
	return string(b)
}

func TestBookKind(t *testing.T) {
	if k, ok := KindOf("Rules.DUCK"); !ok || k != KindBook {
		t.Fatalf("KindOf .duck = %q %v", k, ok)
	}
	if !HasState(KindBook) || IsPage(KindBook) || !CanBePerPlayer(Shared, KindBook) || CanBePerPlayer(GM, KindBook) {
		t.Fatal("book rules")
	}
	if MaxSize(KindBook) != 1<<30 || ContentType("a.duck") != "application/zip" {
		t.Fatal("book size or type")
	}

	s := newStore(t)
	sess, _ := s.CreateSession("Test", "")
	if _, err := s.SaveFile(sess.ID, Shared, "rules.duck", bytes.NewReader(duckBytes(t, "<p>hi"))); err != nil {
		t.Fatal(err)
	}
	if partText(t, s, sess.ID, Shared, "rules.duck", book.HTML) != "<p>hi" {
		t.Fatal("uploaded book's book.html")
	}
	// Uploads are checked whole: a zip that isn't a book, or not a zip at all.
	var bad bytes.Buffer
	book.Write(&bad, nil, []book.Part{{Name: book.HTML, Body: strings.NewReader("x")}}, nil)
	notBook := bytes.Replace(bad.Bytes(), []byte("book.html"), []byte("evil.html"), -1)
	for what, b := range map[string][]byte{"not a zip": []byte("hello"), "unknown part": notBook} {
		if _, err := s.SaveFile(sess.ID, Shared, "bad.duck", bytes.NewReader(b)); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v", what, err)
		}
	}
	if s.Exists(sess.ID, Shared, "bad.duck") {
		t.Fatal("a refused book was left behind")
	}
	if _, err := s.OpenBookPart(sess.ID, Shared, "rules.duck", "images/none.webp"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing part: %v", err)
	}
}

// Saving a book again replaces it but keeps its entries, like uploading a
// page again, and copies the parts it is told to keep.
func TestSaveBookKeepsEntriesAndParts(t *testing.T) {
	s := newStore(t)
	sess, _ := s.CreateSession("Test", "")
	id := sess.ID
	parts := func(html string) []book.Part {
		return []book.Part{{Name: book.HTML, Body: strings.NewReader(html)}, {Name: "images/0001.webp", Body: strings.NewReader("RIFF")}}
	}
	name, replaced, err := s.SaveBook(id, Shared, "Rules.duck", append(parts("<p>one"), book.Part{Name: book.Source, Body: strings.NewReader(tinyPDF)}), nil, false)
	if err != nil || name != "Rules.duck" || replaced {
		t.Fatalf("create: %q %v %v", name, replaced, err)
	}
	s.SetValue(id, Shared, name, "", "note:b1", json.RawMessage(`"mine"`))
	s.Flush()

	if _, replaced, err = s.SaveBook(id, Shared, name, parts("<p>two")[:1], []string{book.Source}, false); err != nil || !replaced {
		t.Fatalf("replace: %v %v", replaced, err)
	}
	if partText(t, s, id, Shared, name, book.HTML) != "<p>two" || partText(t, s, id, Shared, name, book.Source) != tinyPDF {
		t.Fatal("replaced book's parts")
	}
	if _, err := s.OpenBookPart(id, Shared, name, "images/0001.webp"); !errors.Is(err, ErrNotFound) {
		t.Fatal("a part not kept survived")
	}
	if val, _ := s.GetState(id, Shared, name, ""); string(val["note:b1"]) != `"mine"` {
		t.Fatalf("entries after replace: %v", val)
	}

	// Refused: keeping what isn't there, a name that isn't a book, the other side's name.
	if _, _, err := s.SaveBook(id, Shared, name, parts("x"), []string{"images/9.png"}, false); !errors.Is(err, ErrInvalid) {
		t.Fatalf("keep missing: %v", err)
	}
	if partText(t, s, id, Shared, name, book.HTML) != "<p>two" {
		t.Fatal("a refused save changed the book")
	}
	if _, _, err := s.SaveBook(id, Shared, "rules.html", parts("x"), nil, false); !errors.Is(err, ErrInvalid) {
		t.Fatalf("not .duck: %v", err)
	}
	if _, _, err := s.SaveBook(id, GM, name, parts("x"), nil, false); !errors.Is(err, ErrExists) {
		t.Fatalf("other side: %v", err)
	}
}

func TestBookTrashAndPerPlayer(t *testing.T) {
	s := newStore(t)
	sess, _ := s.CreateSession("Test", "")
	id := sess.ID
	s.AddPlayer(id, "Ana")
	s.SaveFile(id, Shared, "rules.duck", bytes.NewReader(duckBytes(t, "<p>hi")))
	on := true
	if _, _, err := s.UpdatePageMeta(id, Shared, "rules.duck", PageUpdate{PerPlayer: &on}); err != nil {
		t.Fatal(err)
	}
	s.SetValue(id, Shared, "rules.duck", "ana", "fav:a", json.RawMessage(`true`))
	if st, _ := s.GetState(id, Shared, "rules.duck", ""); len(st) != 0 {
		t.Fatalf("Ana's favourite reached the starting copy: %v", st)
	}

	tid, err := s.DeleteFile(id, Shared, "rules.duck")
	if err != nil || s.Exists(id, Shared, "rules.duck") {
		t.Fatalf("delete: %v", err)
	}
	if _, err := s.RestoreTrash(tid); err != nil {
		t.Fatal(err)
	}
	if partText(t, s, id, Shared, "rules.duck", book.HTML) != "<p>hi" {
		t.Fatal("book after put back")
	}
	if st, _ := s.GetState(id, Shared, "rules.duck", "ana"); string(st["fav:a"]) != "true" {
		t.Fatalf("Ana's copy after put back: %v", st)
	}
}

// A page arriving while its campaign is live is hidden before its file is in
// place, and a save that fails leaves nothing hidden behind.
func TestArrivingPagesHiddenFirst(t *testing.T) {
	s := newStore(t)
	sess, _ := s.CreateSession("Test", "")
	id := sess.ID
	hidden := func(sc Scope, name string) bool {
		t.Helper()
		f := findFile(mustFiles(t, s, id, sc), name)
		return f != nil && f.Hidden
	}
	html := func(name string, hide bool) {
		t.Helper()
		if _, _, err := s.SavePage(id, Shared, name, strings.NewReader("<p>hi"), hide); err != nil {
			t.Fatal(err)
		}
	}

	html("new.html", true)
	if !hidden(Shared, "new.html") {
		t.Fatal("a page saved with hide isn't hidden")
	}
	html("plain.html", false)
	html("plain.html", true) // replacing a page never hides it
	if hidden(Shared, "plain.html") {
		t.Fatal("replacing a page hid it")
	}

	bad := []book.Part{{Name: book.HTML, Body: strings.NewReader("x")}, {Name: "notes.txt", Body: strings.NewReader("x")}}
	if _, _, err := s.SaveBook(id, Shared, "bad.duck", bad, nil, true); err == nil {
		t.Fatal("a book with an unknown part was saved")
	}
	ok := []book.Part{{Name: book.HTML, Body: strings.NewReader("<p>one")}}
	if _, _, err := s.SaveBook(id, Shared, "bad.duck", ok, nil, false); err != nil {
		t.Fatal(err)
	}
	if hidden(Shared, "bad.duck") {
		t.Fatal("a failed save left the name hidden")
	}

	if _, err := s.SaveFile(id, GM, "notes.html", strings.NewReader("<p>gm")); err != nil {
		t.Fatal(err)
	}
	if err := s.MoveFile(id, GM, "notes.html", Shared, "", true); err != nil {
		t.Fatal(err)
	}
	if !hidden(Shared, "notes.html") {
		t.Fatal("a page moved to the players' side with hide isn't hidden")
	}
}
