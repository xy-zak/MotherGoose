package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"mothergoose/internal/store"
)

// activeFor is /api/active as a device gets it: the campaign, whether it is
// live, and its pages.
func (f *fixture) activeFor(t *testing.T, q string, edit func(*http.Request)) (id string, live bool, names []string) {
	t.Helper()
	var resp struct {
		Session *struct{ ID string } `json:"session"`
		Live    bool                 `json:"live"`
		Files   []store.FileInfo     `json:"files"`
	}
	if err := json.Unmarshal(f.request("GET", "/api/active"+q, "", edit).Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Session != nil {
		id = resp.Session.ID
	}
	for _, fi := range resp.Files {
		names = append(names, fi.Scope.Label()+":"+fi.Name)
	}
	return id, resp.Live, names
}

// The referee view opens any campaign on the host, live or not; players'
// devices only ever get the live one, whatever they ask for.
func TestRefereeViewAnyCampaign(t *testing.T) {
	f := setup(t) // "Night Market" is live
	other, _ := f.st.CreateSession("Sunken Keep", "")
	f.st.SaveFile(other.ID, store.Shared, "map.html", strings.NewReader("<p>map"))
	f.st.SaveFile(other.ID, store.GM, "notes.html", strings.NewReader("<p>notes"))
	q := "?campaign=" + other.ID
	ana := withCookie(nil)

	if id, live, names := f.activeFor(t, q, nil); id != other.ID || live || strings.Join(names, ",") != "players:map.html,referee:notes.html" {
		t.Errorf("host, not live: %s live=%v %v", id, live, names)
	}
	if id, live, _ := f.activeFor(t, "?campaign="+f.id, nil); id != f.id || !live {
		t.Errorf("host, live: %s live=%v", id, live)
	}
	if id, live, _ := f.activeFor(t, "", nil); id != f.id || !live {
		t.Errorf("host, no campaign: %s live=%v", id, live)
	}
	if id, _, _ := f.activeFor(t, "?campaign=nope", nil); id != "" {
		t.Errorf("host, missing campaign: %s", id)
	}
	if id, live, names := f.activeFor(t, q, ana); id != f.id || !live || strings.Join(names, ",") != "players:sheet.html" {
		t.Errorf("player asking for another campaign: %s live=%v %v", id, live, names)
	}

	// Its pages stay closed to players, by every route.
	for _, p := range []string{"/s/" + other.ID + "/shared/map.html", "/ws/file?session=" + other.ID + "&scope=shared&file=map.html"} {
		if code := f.request("GET", p, "", ana).Code; code != 403 {
			t.Errorf("player GET %s = %d, want 403", p, code)
		}
	}
	if code := f.request("GET", "/s/"+other.ID+"/shared/map.html", "", nil).Code; code != 200 {
		t.Errorf("host GET map.html = %d", code)
	}

	// Nothing live: players get nothing, the host still gets what it asks for.
	f.st.SetActive("")
	if id, _, _ := f.activeFor(t, q, ana); id != "" {
		t.Errorf("player, nothing live: %s", id)
	}
	if id, live, _ := f.activeFor(t, q, nil); id != other.ID || live {
		t.Errorf("host, nothing live: %s live=%v", id, live)
	}
}

// The referee view of a campaign that isn't live hears about its changes
// (the "changed" event goes to every listener), and its pages sync.
func TestRefereeViewNotLiveUpdates(t *testing.T) {
	f := setup(t)
	f.srv.isHost = testIsHost
	other, _ := f.st.CreateSession("Sunken Keep", "")
	f.st.SaveFile(other.ID, store.Shared, "map.html", strings.NewReader("<textarea id=n></textarea>"))
	ts := httptest.NewServer(f.srv)
	defer ts.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	events, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(ts.URL, "http")+"/ws/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer events.CloseNow()
	page, _, err := websocket.Dial(ctx, wsURL(ts, other.ID, "shared", "map.html", ""), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer page.CloseNow()
	readMsg(ctx, t, page) // snapshot
	page.Write(ctx, websocket.MessageText, []byte(`{"type":"set","key":"#n","value":"x","seq":1}`))
	if m := readMsg(ctx, t, page); m["type"] != "ack" {
		t.Fatalf("got %v, want ack", m)
	}
	// A player's device can't join it.
	if _, _, err := dialAs(ctx, t, wsURL(ts, other.ID, "shared", "map.html", ""), whoCookieFor(other.ID, "")); err == nil {
		t.Error("a player joined a campaign that isn't live")
	}

	if rec := f.request("PUT", "/api/admin/sessions/"+other.ID+"/files/shared/map.html/meta", `{"description":"the keep"}`, nil); rec.Code != 200 {
		t.Fatalf("meta: %d", rec.Code)
	}
	for {
		m := readMsg(ctx, t, events)
		if m["type"] == "changed" {
			break
		}
	}
}
