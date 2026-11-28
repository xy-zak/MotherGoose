package server

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"mothergoose/internal/store"
)

// saveBook posts a book the way Duckling does. fields are text fields
// ("scope", "name", "keep" as name=value), files are file parts (field,
// file name, contents).
func (f *fixture) saveBook(t *testing.T, edit func(*http.Request), fields []string, files ...[3]string) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	for _, kv := range fields {
		k, v, _ := strings.Cut(kv, "=")
		mw.WriteField(k, v)
	}
	for _, fl := range files {
		w, _ := mw.CreateFormFile(fl[0], fl[1])
		w.Write([]byte(fl[2]))
	}
	mw.Close()
	req := httptest.NewRequest("POST", "/api/admin/sessions/"+f.id+"/books", &body)
	req.Host, req.RemoteAddr = "localhost:8080", host
	req.Header.Set("Content-Type", mw.FormDataContentType())
	if edit != nil {
		edit(req)
	}
	rec := httptest.NewRecorder()
	f.srv.ServeHTTP(rec, req)
	return rec
}

const bookHTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Rules</title><meta name="duckling" content="1"></head><body><section id="a" data-page="1"><h1 id="b1">A</h1></section></body></html>`

// addBook saves rules.duck on the players' side, with a picture and the original PDF.
func (f *fixture) addBook(t *testing.T) {
	t.Helper()
	rec := f.saveBook(t, nil, []string{"scope=shared", "name=rules.duck"},
		[3]string{"book", "book.html", bookHTML}, [3]string{"image", "0001.png", string(pngBytes(t))}, [3]string{"source", "rules.pdf", tinyPDF})
	if rec.Code != 200 {
		t.Fatalf("save book: %d %s", rec.Code, rec.Body.String())
	}
}

func TestBookParts(t *testing.T) {
	f := setup(t)
	f.st.SetActive("") // not live, so the new book isn't hidden
	f.addBook(t)
	f.st.SetActive(f.id)
	base := "/s/" + f.id + "/shared/rules.duck/"

	rec := f.do("GET", base+"book.html", player)
	h := rec.Header()
	if rec.Code != 200 || rec.Body.String() != bookHTML || h.Get("Content-Type") != "text/html; charset=utf-8" ||
		!strings.HasPrefix(h.Get("Content-Security-Policy"), "sandbox") || h.Get("X-Content-Type-Options") != "nosniff" || h.Get("Cache-Control") != "no-cache" {
		t.Fatalf("book.html: %d %v %q", rec.Code, h, rec.Body.String())
	}
	if rec := f.do("GET", base+"images/0001.png", player); rec.Code != 200 || rec.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("image: %d %v", rec.Code, rec.Header())
	}
	for _, p := range []string{"images/none.png", "images/a.svg", "script.js"} {
		if rec := f.do("GET", base+p, host); rec.Code != 404 {
			t.Errorf("%s: %d", p, rec.Code)
		}
	}
	if rec := f.do("GET", "/s/"+f.id+"/shared/sheet.html/book.html", host); rec.Code != 404 {
		t.Errorf("a part of a page that isn't a book: %d", rec.Code)
	}

	// The original PDF comes a piece at a time.
	req := httptest.NewRequest("GET", base+"source.pdf", nil)
	req.Host, req.RemoteAddr = "localhost:8080", player
	req.Header.Set("Range", "bytes=0-7")
	rr := httptest.NewRecorder()
	f.srv.ServeHTTP(rr, req)
	if rr.Code != http.StatusPartialContent || rr.Body.String() != "%PDF-1.4" || rr.Header().Get("Content-Type") != "application/pdf" {
		t.Fatalf("range: %d %q %v", rr.Code, rr.Body.String(), rr.Header())
	}
}

// Who may see a book's parts follows who may see the book, from each kind of device.
func TestBookPartVisibility(t *testing.T) {
	f := setup(t)
	f.addBook(t) // live: arrives hidden
	f.st.AddPlayer(f.id, "Ana")
	f.st.AddPlayer(f.id, "Ben")
	ana, ben, nobody := withCookie(whoCookieFor(f.id, "ana")), withCookie(whoCookieFor(f.id, "ben")), withCookie(nil)
	devices := map[string]func(*http.Request){"host": nil, "ana": ana, "ben": ben, "no pick": nobody}
	check := func(want map[string]bool) {
		t.Helper()
		for name, edit := range devices {
			for _, part := range []string{"book.html", "images/0001.png", "source.pdf"} {
				code := f.request("GET", "/s/"+f.id+"/shared/rules.duck/"+part, "", edit).Code
				if (code == 200) != want[name] || (!want[name] && code != 404) {
					t.Errorf("%s as %s: %d, want %v", part, name, code, want[name])
				}
			}
		}
	}
	all := map[string]bool{"host": true, "ana": true, "ben": true, "no pick": true}
	check(map[string]bool{"host": true})
	f.setVis(t, "rules.duck", `{"hidden":false,"audience":"only","allowed":["ana"]}`)
	check(map[string]bool{"host": true, "ana": true})
	f.setVis(t, "rules.duck", `{"audience":""}`)
	check(all)
	// Per player: the parts are the same for everyone.
	f.setVis(t, "rules.duck", `{"perPlayer":true}`)
	check(all)

	// Referee's books never reach players; nor do books of a campaign that isn't live.
	f.saveBook(t, nil, []string{"scope=gm", "name=secret.duck"}, [3]string{"book", "book.html", bookHTML})
	if code := f.do("GET", "/s/"+f.id+"/gm/secret.duck/book.html", player).Code; code != 403 {
		t.Errorf("player, referee's book: %d", code)
	}
	if code := f.do("GET", "/s/"+f.id+"/gm/secret.duck/book.html", host).Code; code != 200 {
		t.Errorf("host, referee's book: %d", code)
	}
	f.st.SetActive("")
	if code := f.do("GET", "/s/"+f.id+"/shared/rules.duck/book.html", player).Code; code != 403 {
		t.Errorf("player, campaign not live: %d", code)
	}
}

func TestSaveBookRoute(t *testing.T) {
	f := setup(t)
	ts := httptest.NewServer(f.srv)
	defer ts.Close()

	rec := f.saveBook(t, nil, []string{"scope=shared", "name=rules.duck"}, [3]string{"book", "book.html", bookHTML}, [3]string{"source", "x.pdf", tinyPDF})
	var res map[string]any
	json.Unmarshal(rec.Body.Bytes(), &res)
	if rec.Code != 200 || res["name"] != "rules.duck" || res["scope"] != "shared" || res["replaced"] != false || res["hidden"] != true {
		t.Fatalf("create: %d %v", rec.Code, res)
	}

	// Someone has it open: replacing it tells them to reload.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, wsURL(ts, f.id, "shared", "rules.duck", ""), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	if m := readMsg(ctx, t, c); m["type"] != "snapshot" {
		t.Fatalf("first message: %v", m)
	}
	rec = f.saveBook(t, nil, []string{"scope=shared", "name=rules.duck", "keep=source.pdf"}, [3]string{"book", "book.html", "<p>new"})
	json.Unmarshal(rec.Body.Bytes(), &res)
	if rec.Code != 200 || res["replaced"] != true {
		t.Fatalf("replace: %d %v", rec.Code, res)
	}
	if m := readMsg(ctx, t, c); m["type"] != "reload" {
		t.Fatalf("after replace: %v", m)
	}
	if body := f.do("GET", "/s/"+f.id+"/shared/rules.duck/source.pdf", host).Body.String(); body != tinyPDF {
		t.Fatalf("kept source.pdf: %q", body)
	}

	// Refused: from a player's device, without book.html, keeping what isn't there, a bad scope.
	if rec := f.saveBook(t, func(r *http.Request) { r.RemoteAddr = player }, []string{"scope=shared", "name=x.duck"}, [3]string{"book", "book.html", bookHTML}); rec.Code != 403 {
		t.Errorf("from a player: %d", rec.Code)
	}
	for what, fields := range map[string][]string{
		"no book.html": {"scope=shared", "name=y.duck"},
		"keep missing": {"scope=shared", "name=rules.duck", "keep=images/9.png"},
		"bad scope":    {"scope=nope", "name=y.duck"},
		"not a book":   {"scope=shared", "name=y.html"},
	} {
		files := [][3]string{{"book", "book.html", bookHTML}}
		if what == "no book.html" {
			files = nil
		}
		if rec := f.saveBook(t, nil, fields, files...); rec.Code != 400 {
			t.Errorf("%s: %d %s", what, rec.Code, rec.Body.String())
		}
	}
	if f.st.Exists(f.id, store.Shared, "y.duck") || f.st.Exists(f.id, store.Shared, "x.duck") {
		t.Fatal("a refused book was saved")
	}
}

func TestDucklingIsHostOnly(t *testing.T) {
	f := setup(t)
	for _, p := range []string{"/duckling", "/duckling/"} {
		if got := f.do("GET", p, player).Code; got != 403 {
			t.Errorf("%s from a player: %d", p, got)
		}
		if got := f.do("GET", p, host).Code; got != 200 {
			t.Errorf("%s from the host: %d", p, got)
		}
	}
}
