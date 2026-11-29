# MotherGoose architecture

How MotherGoose is put together, the rules that keep it simple, and how a request flows through it. The network protocol (endpoints, WebSocket messages, timings) has its own document: [NETWORK.md](NETWORK.md).

---

## What it is, and the constraints that shape it

MotherGoose is one program the referee runs on their own computer. It serves the referee's dashboard and the players' view over the local network, and keeps everything in a folder of plain files.

**Words.** People see **campaigns** (a folder of pages, a party and their entries) and **sessions** (one evening of play, from "go live" to "end session"). On disk and in the code a campaign is still a *session*: `data/sessions/<id>/session.json`, `store.Session`, `/api/admin/sessions/…`, the `{session}` in `/s/{session}/…`. As with the `shared/` and `gm/` folders (shown as "players" and "referee"), the names on disk stayed so existing data folders keep working; only what people read changed.

Five constraints drive almost every design decision:

1. **One binary, nothing to install.** Go, with the whole web UI embedded (`web/embed.go`). It has no database and no external services.
2. **A trusted LAN, not the internet.** There are no accounts, passwords or HTTPS. Access is decided by where a request comes from (the host computer or another device) and by which session is live.
3. **No build step for the UI.** Plain HTML, CSS and JavaScript ES modules, served as they are on disk. There is no bundler, no framework, and nothing to compile.
4. **A data folder people can read and edit by hand.** Sessions, pages and entries are ordinary files and JSON, safe to back up, copy into or fix with a text editor.
5. **Players' devices are anything with a browser**, including old phones. The PDF viewer uses PDF.js's legacy build, and the page script avoids modern-only syntax.

---

## The parts and how they depend on each other

```mermaid
flowchart TB
  subgraph go["Go: one process"]
    main["cmd/mothergoose<br/>flags · banner · open browser · shutdown"]
    subgraph server["internal/server: HTTP, access, live updates"]
      guard["guard.go<br/>Host header · CSRF · framing"]
      routes["server.go<br/>routes · Watch · changed()"]
      api["api_sessions.go · api_files.go · players.go · templates.go<br/>the JSON API"]
      pages["pages.go<br/>UI files · game pages · Markdown pages · the theme · the page script"]
      ws["ws.go<br/>/ws/file · /ws/events"]
      hub["hub.go<br/>rooms · fan-out · heartbeats"]
      notify["notify.go<br/>gathers 'changed' events"]
      http["http.go<br/>access checks · JSON · errors"]
    end
    subgraph store["internal/store: everything on disk"]
      sess["store.go · meta.go<br/>sessions · session.json"]
      files["files.go · kinds.go<br/>pages"]
      state["state.go<br/>entries: cached, saved after 500 ms"]
      roster["players.go<br/>party · per-player access"]
      fsu["fsutil.go<br/>atomic writes · broken files kept aside"]
    end
    pg["internal/pages<br/>Markdown to HTML · the self-contained check"]
    bk["internal/book<br/>.duck files: read · check · write"]
    fw["internal/firewall<br/>does the firewall let players in? · let them in (pkexec)"]
    webfs["web (embed.FS)"]
  end
  disk[("data/")]
  subgraph browser["Browsers"]
    adminui["Referee dashboard<br/>web/admin"]
    shellui["Player view, referee view on the host<br/>web/shell"]
    viewers["PDF, image and book viewers<br/>web/viewer"]
    duck["Duckling<br/>web/duckling"]
    game["Game pages<br/>+ sync.js and inject.js"]
  end

  main --> routes
  main --> store
  guard --> routes
  routes --> api & pages & ws
  api & pages & ws --> http
  api & pages & ws --> store
  api & ws --> hub
  api --> notify
  state -. "entries saved" .-> notify
  notify --> hub
  pages --> webfs
  pages & store --> pg
  api & pages & store --> bk
  api & main --> fw
  store --> fsu --> disk
  adminui & shellui & duck -- "fetch /api" --> api
  adminui & shellui -- "/ws/events" --> ws
  viewers & game -- "/ws/file" --> ws
  shellui -- "iframes" --> viewers & game
```

The dependency rules are these:

- **`cmd` → `server` → `store`, and both → `pages` and `book`; `cmd` and `server` → `firewall`. Nothing goes the other way.** `internal/firewall` reads the firewall's settings (ufw's files, firewalld's `firewall-cmd`) and changes them only through `pkexec`, which asks the referee for their password; every value in that command comes from the check, never from a request. `internal/pages` works on bytes in memory only (Markdown in, HTML and reports out): no files, no HTTP, nothing of MotherGoose's own. `internal/book` is the same for books: it reads, checks and writes `.duck` zips from readers and writers, and the browser never handles a zip. The store imports neither `net/http` nor WebSockets. The server never opens a file in the data folder itself: it has no `os.Open`, `os.ReadDir` or `filepath` of its own, and asks the store instead. The only file it reads directly is from the embedded `web.FS`.
- **The store tells the server about saved entries through one callback** (`OnEntriesSaved`), registered at startup. The callback must return at once and never call back into the store.
- **The browser code depends on the server only through HTTP and the two WebSockets.** It has no shared code with Go, so the wire format in NETWORK.md is the contract.

---

## Architecture rules

These are the rules the code follows. A change that breaks one should change the rule here too, on purpose.

### Boundaries

1. **The store owns the data folder and its rules.**
   - It covers names, kinds, sizes and limits, what a valid roster is, which pages can be per player, and that entries exist only for pages that exist (`checkState`).
   - Store errors wrap one of three sentinels (`ErrNotFound`, `ErrInvalid`, `ErrExists`). Each is written as a sentence a referee can read, because it reaches the dashboard as it is.
2. **The server owns who may do what.**
   - The host check (`isHostRequest`), the live-campaign check (`canView`), whether this device may see a page at all (`canSee`: hidden pages, and pages shown only to some players) and which copy of a per-player page a request gets (`copyFor`) live in `internal/server`.
   - Every way a page reaches a player's device checks `canSee`: `/api/active` (the list of tabs), `/s/…` (the page, PDF or image itself, refused as 404), `/ws/file` (joining, and every edit), and "show to players". A player's device only ever gets its own copy of a per-player page.
   - When who sees what changes, `enforceAccess` closes the sockets of devices that lost a page; switching a page to or from per player closes players' sockets on it too, so one that ignores `reload` can't keep listening.
   - The store answers questions ("who is on the roster?"); the server decides.
3. **Every route goes through `guard` first** (Host header, cross-site requests, framing). Host-only routes are wrapped in `hostOnly` in `routes()`, in one place, so it's visible which routes are which.
4. **The UI talks to the server in one way per need:**
   - `api()` (in `ui.js`) for requests
   - `listenEvents()` for "something changed" (and the few other events, such as `show`)
   - `createSync()` (in `sync.js`) for a page's entries

### Changes and live updates

5. **A change to the data is followed by telling the clients, in this order:**
   1. change the store
   2. broadcast `reload` or `gone` to the rooms affected
   3. call `s.changed()`

   Steps 1 and 2 run under `syncMu` whenever the change touches a page's entries, or whether a page or copy exists (delete, move, reset, the per-player switch, removing a player, deleting a session). An edit arriving over `/ws/file` is checked and stored under the same lock, so it can't land between a delete and its `gone`.

   **Saving a page or a book (upload, Duckling) doesn't take `syncMu`.** It never changes entries or copies (a replaced page keeps them, a new one has none), and writing a large file under the lock would stall every live edit. The only race left is a referee deleting or moving the same page while it saves: the page can come back empty, with its entries still in the trash.

   **A page arriving on the players' side while its campaign is live is hidden before its file appears** (`SavePage`, `SaveBook` and `MoveFile` take `hide`; the server decides). Its details are written first, so no device can see it in between, and a save that fails takes the flag back. For the same reason, a move or rename carries a page's details across before the file.
6. **`changed()` never sends straight away.** It asks the notifier for an event within 150 ms, and saved entries ask for one at most every 5 s. Every event makes every dashboard refetch, so they're gathered up.
7. **Typing never waits for the disk.**
   - Entries are kept in memory and saved by a timer. The timer writes while holding `ioMu` but not `mu`.
   - `SetValue` and `GetState` take only `mu`.
   - Admin operations that move or remove state files take `ioMu` first, so a save can never land after one of them.
8. **Lock order:** `syncMu` (server), then `trashMu`, then `ioMu`, then `mu` (store), then `hub.mu`. `metaMu` (`session.json` read-modify-write) is never held together with `ioMu` or `mu`. The notifier's lock is a leaf: nothing is called while holding it.
9. **Every `session.json` change goes through `updateMeta`.** It reads, changes and writes under `metaMu`, and repairs or sets aside a broken file instead of failing. Every write in the data folder is atomic (`writeAtomic`: temporary file, fsync, rename, fsync the folder).

### The UI

10. **No build step, and modules by feature.**
    - Each page has one entry module (`admin/admin.js`, `shell/shell.js`, `viewer/pdf.js`).
    - Each page's feature modules sit next to it.
    - Its shared state is one object in its own `state.js` (`A` for the dashboard, `S` for the player view).
    - An `app` object of functions lets feature modules ask the entry module to refresh or redraw without importing it, so there are no import cycles.
11. **Anything two pages need lives in `web/ui.js`:** formatting, escaping, the API helper, overlays, keyboard-shortcut checks and `listenEvents`. There are no local copies.

    The exceptions are the classic scripts, which can't import modules:
    - `prefs.js` and `tips.js` run before any module, on every page.
    - `sync.js`, `inject.js` and `page-theme.js` run inside other people's HTML pages.

    The few helpers these repeat (`esc` in `prefs.js`, the display settings' keys and values in `page-theme.js`) say so in a comment.

    Bigger shared modules sit beside `ui.js` and are imported by both pages: `fx.js` (boot screens), `tour.js` (guided tours) and `jump.js` (quick jump).
12. **Views are HTML strings, and every value from data goes through `esc()`.** Text set from data uses `textContent`. HTML typed by players into editable areas is cleaned against an allowlist before it is shown (`inject.js`), because it can come from any device.
13. **Listeners on redrawn content are attached once, to the container,** and find their target with `closest()`. A redraw never adds listeners.
14. **One sync client.**
    - `sync.js` holds everything about the `/ws/file` connection: batching, acks, echo suppression, reconnecting and dead-connection checks. When the device wakes or comes back online, a quiet connection is replaced at once (`listenEvents` does the same), and changes that haven't reached the server are mirrored to `sessionStorage`, so typing done offline survives a reload.
    - `inject.js` (HTML pages) and `pdf.js` (PDFs) only read and write their fields.
    - The server serves `sync.js` and `inject.js` as one script, wrapped in a function, so a game page gets exactly one global: `window.MotherGoose`.
15. **Styles:** `tokens.css` holds the palettes, the semantic tokens and the fonts, with no styles of their own, so pages that ask for the theme (and Markdown pages) can have them too. `theme.css` imports it and holds everything else shared (components, notices, motion). Each page's own layout is in its own stylesheet (`admin/admin.css`, `shell/shell.css`, `viewer/viewer.css`); Markdown pages use `md.css`.

    Display settings work as attributes on `<html>`:
    - `prefs.js` sets `data-theme`, `data-font`, `data-labels`, `data-motion` and `data-anim` before the first paint, and the text sizes as inline custom properties: `--sz-heading`, `--sz-subheading`, `--sz-body`, `--sz-small` (unitless, absent at 100%; keys `mg-size-*`).
    - `page-theme.js` sets `data-theme`, `data-font` and the text sizes the same way in pages that follow the theme.
    - `tokens.css` multiplies `--fs-title`, `--fs-subtitle` (panel titles, section labels), `--fs-body` and `--fs-small` by them, and `book.css` sizes book headings so each setting changes only its own kind of text.
    - CSS keys off those attributes.
16. **Every dialog animates closed.** `prefs.js` patches `HTMLDialogElement.prototype.close` once, for every page. Code just calls `dialog.close()`. The tutorial opts a dialog out with the `mg-toured` class.
17. **Touch scale (R1).** On a coarse pointer (tablets, phones) `tokens.css` steps the size tokens up: text 16 / 15 / 13, `--btn-h` 40, `--btn-h-small` 36, `--tab-h` 44, `--input-h` 40, `--check` 22, and inputs never below 16px (or iOS zooms in). Components use the tokens (`--btn-h`, `--tab-h`, …), never fixed heights, so the whole UI follows, and so do pages that follow the theme. Above 100% body text, control heights grow with it (`--grow`); on a coarse pointer they keep at least the sizes above.
18. **Button kinds by role (R2).** **primary** is the main action, at most one per area; **danger** is for what can't be undone; **quiet** is for toolbars and secondary actions; **go-live / end-session** start and end a session; **players / referee** say who a page is for and are never combined with primary. One action has one kind and one word in a given kind of place (toolbars quiet, dialog footers default or primary).
19. **Dialog footers (R3).** The footer sticks to the bottom of the popup. Secondary actions (`side: 'left'` in `overlay()`) sit on the left; cancel and the primary action sit on the right. Rarer and dangerous actions are shown in the popup rather than hidden: page info has an **Actions** section (move, clear entries, delete). `more: true` can still put actions in a "more…" menu, for a footer with no room. A popup with a form passes `canClose` so edits are never lost silently.
20. **Layers (R4).** The order is the `--z-*` ladder in `tokens.css`. Toasts and notices share one stack in the top layer (a popover, shown again on each message), so they appear above open popups; it sits bottom left, clear of the viewers' toolbar (bottom right) and search bar (top right), and under the bars on narrow screens.
21. **Words (R5).** One word per concept; the glossary is below.
22. **State is never colour-only (R6).** A state also has a shape, an icon or a word (dashed for hidden, a lock for "only", "new" beside the dot, the connection state in words).
23. **Breakpoints (R7).** `max-width: 560px` (narrow) and `max-width: 900px` (medium), plus `pointer: coarse` for touch. No other widths. The one exception is a container, not the window: the dashboard's page columns rearrange their cards below 420 px of their own width (`@container col`), which touch sizes reach on a 1024 px screen.

### Glossary

The words the UI, tutorials, README and errors use. Code names (`template`, `shared`, `gm`, `reset`) stay as they are; only what people read follows this.

| Concept | Word | Not |
|---|---|---|
| A folder of pages, a party and entries | **campaign** | session (in the UI) |
| One evening, from go live to end session | **session** | |
| An item in a column, a tab | **page** | file (except where it means the file on disk) |
| The gallery of built-in pages | **template** ("Add a template"; each is a ready-made page) | |
| A per-player page's default values | **starting copy** | template (that word is for the gallery) |
| Asking players to look at a page | **point here** | show |
| Whether players get a page yet | **hide / reveal** | |
| Clearing what was typed | **clear entries** | reset |
| Putting back from the trash | **put back** (or **undo** right after) | restore |
| The players' screen | **player view** | player dashboard |
| The player view on the host computer, any campaign, live or not | **referee view** | player view (on the host) |
| The referee's screen | **referee's dashboard** | |
| The player view's info popup | **details** | campaign / session / connection details |
| Removing the tag filter | **clear filter** | clear, show all |
| A PDF transcribed by Duckling (a `.duck` file) | **book**; making one is **make a book** | duck, document |
| A book page replaced by a link to that page of the original PDF | **picture page** (a *link* page) | scan |
| Content inserted into a book from another PDF | **added** | imported |
| One column, two columns or cards | **layout** | view, mode |
| A comment on some words or a block of a book | **note** | annotation, comment |
| A starred book page: kept until removed, or until the referee clears the session's | **favourite** (**always** or **this session**); the list on the right is **favourites** | bookmark, pin |
| The tab that holds a campaign's books, one sub-tab each | **All Books** | library |
| Every book of a campaign in one reader (host only) | **combined view**, the sub-tab **all books** | combined tab |

Button labels are lowercase ("join info", "ok", "making HTML pages"); popup titles are in sentence case ("Join Info" stays the popup's name).

---

## Data model

```mermaid
erDiagram
  CONFIG ||--o| SESSION : "live session"
  SESSION ||--o{ PAGE : "shared/ and gm/"
  SESSION ||--o{ PLAYER : "party (roster)"
  PAGE ||--o| ENTRIES : "its own (the template, when per player)"
  PAGE ||--o{ COPY : "per player"
  PLAYER ||--o{ COPY : "fills in"
  CONFIG {
    string activeSession "config.json"
  }
  SESSION {
    string id "folder name: a slug of the name"
    string name
    string gameType
    time created
    map pages "per page: description, tags, perPlayer, hidden, audience, allowed"
    map order "per scope: the referee's page order"
  }
  PAGE {
    string scope "shared (players) or gm (referee)"
    string name "file name: .html .htm .md .markdown .pdf .png .jpg .jpeg .duck"
    string kind "html, md, pdf, image or book"
  }
  PLAYER {
    string id "slug of the name, kept on rename"
    string name
  }
  ENTRIES {
    map values "field key to JSON value: state/scope/file.json"
  }
  COPY {
    map values "state/players/player/file.json"
  }
```

On disk:

```
data/
  config.json                         which session is live
  sessions/<id>/
    session.json                      name, game type, players, page details (who sees them too), order
    shared/<page>                     players' pages
    gm/<page>                         referee's pages
    state/<scope>/<page>.json         a page's entries (the template, when per player)
    state/players/<player>/<page>.json  one player's copy
  trash/<item>/                       something deleted or cleared, kept 30 days (see store/trash.go)
```

These rules follow from the model:

- **HTML pages, Markdown pages (their task-list boxes), PDFs and books (notes and favourites) have entries.** Images have none (`HasState`).
- **Only players' HTML pages, PDFs and books can be per player** (`CanBePerPlayer`).
- **A book is one file,** a zip of `book.html`, `source.pdf` (kept by default) and, in books made before pictures became links, `images/`, checked by `internal/book` whenever it is saved, uploaded or copied in. Its parts are served one at a time (`/s/<session>/<scope>/<book>.duck/<part>`, with the book's own access rules), and `source.pdf` in ranges. A book's notes are `note:<block id>` or `note:<block id>@<start>-<end>` (text), its favourites `fav:<section id>` (`"always"` or `"session"`): ordinary entries, so nothing on the server knows about them. Ids in `book.html` never change, which keeps them attached.
- **Only players' pages can be hidden or shown to some players.** "Only" with nobody allowed means the referee alone; a player removed from the party is taken off every list, so a page never falls open to everyone. A page moved to the referee's side loses these settings.
- **HTML and Markdown pages are one file.** `CheckPage` refuses one that loads files from beside it, on upload; a page copied in by hand is reported in its info instead.
- **A copy starts from the template.** A player's copy that doesn't exist yet reads as the template. It becomes a file the first time that player writes to it.
- **Switching per player off keeps the copies,** and so does removing a player unless the referee says otherwise. They come back when the switch or the player does.
- **Deleting a page takes its entries and every copy with it** (to the trash), so a new page with the same name starts empty.
- **Nothing the referee deletes or clears is gone at once.** Pages (with entries and copies), campaigns, cleared entries and removed players go to `trash/` for 30 days, and can be put back. A page put back under a taken name gets a free one; entries put back replace what was typed since.
- **Limits:** names up to 120 characters, game types 60, descriptions 1,000, 12 tags of 32, 24 players with names of 40. Each field value is up to 1 MiB, HTML pages and images up to 32 MB, Markdown pages up to 8 MB, PDFs up to 100 MB, and books up to 1 GB.

---

## How a request flows

Take the referee deleting a page while a player has it open:

```mermaid
sequenceDiagram
  autonumber
  participant R as Referee dashboard
  participant G as guard
  participant H as apiDeleteFile
  participant St as store
  participant Hub as hub
  participant N as notifier
  participant P as Player's page
  participant V as Player view

  R->>G: DELETE /api/admin/sessions/{id}/files/shared/sheet.html
  G->>G: Host header ok, same-origin, not framed
  G->>H: hostOnly: from the host computer
  H->>H: lock syncMu
  H->>St: DeleteFile
  St->>St: remove the page, its details, every copy and its entries (ioMu, mu)
  H->>Hub: gone, to every room of sheet.html
  Hub-->>P: {"type":"gone"}
  P->>P: shows "closed", stops sending
  H->>H: unlock syncMu
  H->>N: changed(): an event within 150 ms
  H-->>R: 204
  R->>R: refresh() at once
  N->>Hub: Event("changed")
  Hub-->>V: {"type":"changed"}
  V->>G: GET /api/active
  V->>V: drops the tab
```

The other flows follow the same shape:

- **A player types:** `inject.js` or `pdf.js`, then `sync.js` (batched for 200 ms), then `/ws/file`. Then `handleSet`, under `syncMu`: re-check access, `store.SetValue` (memory), pass it on to the room, ack. 500 ms later the store saves it, and the notifier tells the dashboards. NETWORK.md has the timings.
- **Opening a page:** the shell creates an `<iframe>`. For an HTML page, `serveGameFile` checks access, picks the copy and adds the entries and the page script. Then `sync.js` connects, and `joinCopy` sends the snapshot and joins the room in one step under `syncMu`. PDFs and images are sent as they are; the PDF viewer gets its entries over `/ws/file` the same way.
- **A file dropped into the data folder by hand:** `Watch` sees the fingerprint change within 2 s, and calls `changed()`.

---

## Frontend structure

```mermaid
flowchart LR
  subgraph classic["Classic scripts"]
    prefs["prefs.js<br/>display settings · dialog close"]
    tips["tips.js<br/>hover hints"]
    sync["sync.js<br/>createSync"]
    inject["inject.js<br/>HTML page fields"]
  end
  ui["ui.js<br/>shared helpers"]
  fx["fx.js<br/>boot screens · switch links"]
  tour["tour.js<br/>guided tours"]
  jump["jump.js<br/>quick jump"]
  subgraph admin["Referee dashboard: admin/"]
    aj["admin.js"] --> ast["state.js"]
    aj --> aov["overlays.js"]
    aj --> apg["pages.js"]
    aj --> atu["tutorial.js"]
    atu --> aov
    apg --> aov
  end
  subgraph shell["Player view: shell/"]
    sj["shell.js"] --> sst["state.js"]
    sj --> stb["tabs.js"]
    sj --> swh["who.js"]
    sj --> stu["tutorial.js"]
    sj --> sno["notices.js"]
    sj --> sse["seen.js"]
    sno --> sse
  end
  pdf["viewer/pdf.js"]
  aj & aov & apg & atu & ast --> ui
  sj & stb & swh & stu & sst --> ui
  aj & sj --> fx
  stb --> fx
  atu & stu --> tour
  aj & sj --> tour
  aj & sj --> jump
  aov --> tour
  jump --> ui
  fx --> ui
  tour --> ui
  pdf --> ui
  pdf -. "window.createSync" .-> sync
  inject -. "wrapped together by the server" .-> sync
```

| Page | Loads | Entry | Owns |
|---|---|---|---|
| `/admin` | `theme.css` (with `tokens.css`), `admin/admin.css`, `prefs.js`, `tips.js` | `admin/admin.js` | Campaigns list, the open campaign, party, tag filter, page columns, actions, keyboard |
| `/` | `theme.css` (with `tokens.css`), `shell/shell.css`, `prefs.js`, `tips.js` | `shell/shell.js` | Loading the live campaign, tabs and frames, sync status, full screen, keyboard. On the host it is the referee view (see below) |
| `/duckling` | `theme.css` (with `tokens.css`), `book.css`, `duckling/duckling.css`, `prefs.js`, `tips.js`, PDF.js | `duckling/duckling.js` | Making a book from a PDF, and editing a saved one (host only) |
| `/_mg/viewer/pdf.html` | `theme.css`, PDF.js's `pdf_viewer.css`, `viewer/viewer.css`, `prefs.js`, `tips.js`, `sync.js` | `viewer/pdf.js` | PDF.js viewer, zoom and pages, search, contents, form fields, filled export |
| `/_mg/viewer/image.html` | `theme.css`, `viewer/viewer.css`, `prefs.js`, `tips.js` | `viewer/image.js` | Fit to screen, actual size |
| `/_mg/viewer/book.html?src=<book>` (two or more `src`: the combined view) | `theme.css`, `viewer/viewer.css`, `book.css`, `viewer/book.css`, `prefs.js`, `tips.js`, `sync.js` | `viewer/book.js` | Pages, contents, favourites, notes, layout, search, export, original page |
| `/s/<session>/<scope>/<page>.html` | the referee's own page, plus `/_mg/inject.js` (and `tokens.css` with `page-theme.js` when the page asks to follow the theme) | `inject.js` | Saving and syncing the page's fields; `window.MotherGoose` |
| `/s/<session>/<scope>/<page>.md` | the Markdown, turned into HTML by `internal/pages`, with `md.css` inlined, the theme and `/_mg/inject.js` | `inject.js` | The same: task-list boxes are fields |
| `/_mg/guide/` | `web/guide/SKILL.md`, rendered like a Markdown page | – | The guide to making pages (the raw file is also an AI skill) |

What each feature module does:

| Module | What it does |
|---|---|
| `admin/overlays.js` | Join Info (with the `.local` name), data folder, campaign details and editing, a page's info popup (who sees it, its check, party and copies), hide/reveal and show, the template gallery, the guide, renaming and removing players |
| `admin/pages.js` | Uploads and what checking them found, files dropped from the computer, dragging pages to reorder or move them (the tag filter hides rows but never changes the order of the hidden ones) |
| `admin/tutorial.js` | The referee tutorial, with its example campaign |
| `shell/seen.js` | Which pages this device has opened, for the new and updated marks on tabs |
| `shell/notices.js` | Notices for pages that appear or change while a player watches, and the "look at this" prompt |
| `jump.js` | Quick jump (Ctrl+K or /), used by both dashboards |
| `shell/tabs.js` | This device's tab order and sizes (books move as one **All Books** tab; the sub-tab last open is `mg-books:<campaign>`), shrink-to-fit, the tag filter, the tab menu, dragging tabs (the filter never changes the order of the tabs it hides) |
| `shell/who.js` | The name in the top bar, picking or changing it, the "who are you?" panel, the referee's whose-copy strip |
| `shell/tutorial.js` | The player tutorial, and on the host the referee view's (the same tour, with the campaign picker, point here and All Books) |
| `bookview.js` | A book, shared by the reader and Duckling's preview so both draw it the same way: `parseBook` (inert and cleaned against an allowlist), `outline`, `pages` (a page is an h1–h3 section; h4 entries stay on it), `pageOf`, `layoutOf` (`data-layout`, default one column), `renderPage` (one page, with its notes drawn), `renderSection`, `blockText` (what note offsets count in), `fold`, `search`, `highlight`, `exportHTML` and `exportPages` (one standalone page, pictures inlined). Book ids are drawn as `data-id`, so they can't clash with the page's own |
| `book.css` | How a book's content looks: headings, boxes, margin notes, figures, tables (they scroll sideways inside their own box), *added* sections, the three layouts and notes (`--note`, from the theme's teal, underlined so it isn't colour alone). Inlined into exports |
| `viewer/book.js` | The reader. One `createSync` per book; this device keeps what's open in the contents (`mg-book-open:<src>`), its layout override (`mg-book-layout:<src>`) and the page it was on (`mg-book:<srcs>`) in `localStorage` |
| `duckling/read.js`, `layout.js`, `styles.js` | Reading a PDF with PDF.js into an analysis: lines in reading order (columns, margin notes, boxes, rotated text, tables, drop caps, small caps), repeated text, the text styles and the role guessed for each, text, link or ignore per page. No DOM: they run in Node too |
| `duckling/build.js` | The analysis and the roles to `book.html` (ids, `data-layout`, `taken` ids and `class="added"` for an inserted PDF); pictures and picture pages become `<p class="pdf-ref">` links to their page of `source.pdf` |
| `duckling/review.js` | The Styles and Contents steps: roles, the preview (through `bookview.js`), contents edits replayed after every rebuild (none changes an id), text, link or ignore per page, insert a PDF |
| `duckling/save.js` | Saving into a campaign (making the campaign first when there is none), only what changed on an edit, and the links to the referee view and the dashboard |
| `duckling/tutorial.js` | The Duckling tutorial |

**The referee view.** On the host, `/` shows any campaign, live or not: `/?campaign=<id>` (the campaign shown; none: the live one), `&page=<scope>/<file>` (the tab) and `&who=<player>` (that player's copy), all kept in the address as they change. `/api/active?campaign=` answers for that campaign on the host only, with `live`; players' devices always get the live campaign. The campaign picker is on the campaign's name. When the campaign shown isn't live, the bar says **not live** and **point here** and **view as** are off. Every link between the dashboard, the referee view and Duckling (`refereeUrl`, `dashboardUrl` in `ui.js`) is an ordinary link with `data-switch`, in the same tab. Books share one **All Books** tab, where the first book would be, with a strip of book sub-tabs (`#books`, like the whose-copy strip; a deep link to a book selects it there). Its first sub-tab, **all books** (host only, two or more books), is the combined view: the book reader with every book's `src`, in tab order, reading and writing each book's starting copy.

How the dashboard and the player view manage their state:

- **Loading:** a page loads everything it shows in one go (`refresh()` in the dashboard, `load()` in the player view), and redraws from its state object.
- **When it reloads:** on every `changed` event, after its own actions, on reconnect, and (dashboard only) every 60 s and when the tab becomes visible.
- **No partial updates:** the data is small, so refetching is simpler and can't drift out of step.
- **Redraws wait while you're busy:** the dashboard holds a redraw while the referee is typing, dragging or touring, then catches up. The player view keeps each page's `<iframe>` alive across redraws, so switching tabs never reloads a page.

---

## Adding things

**A new API route**
1. Add the handler to the file for its topic (`api_sessions.go`, `api_files.go`, `players.go`, `templates.go`) and register it in `routes()`. Wrap it in `hostOnly` unless players must reach it.
2. Read the body with `decodeBody`/`bodyError`, and report store errors with `storeError`.
3. Put the rule in the store, not the handler, if it's about the data.
4. After the change: broadcast to the rooms affected (under `syncMu` if it touches entries, or whether a page exists), then call `s.changed()`.
5. Add a test next to the others. Document the route in NETWORK.md.

**A new kind of page**
- Add it to `KindOf`, `MaxSize`, `ContentType` and `checkContent` (`kinds.go`), and decide `HasState`, `IsPage` and `CanBePerPlayer`.
- A kind shown as a web page (`IsPage`, like Markdown) is turned into HTML in `readPage` (`pages.go`), checked by `CheckPage` on the way in, and gets the page script like HTML. In the UI, `isPage` (`ui.js`) keeps it out of the viewers.
- Otherwise, add a viewer under `web/viewer/` if browsers can't show it directly, and route it in `viewUrl` (`ui.js`). If it has entries, its viewer uses `createSync` like `pdf.js`.
- Add its icon (`kind-<kind>`) to `scripts/icons.py`, and its name to `KIND_LABEL`/`KIND_NAME`.

**A new template**
- Add the file to `web/templates/` and an entry to `templates.json`. It must pass `CheckPage` with no warnings (one file, every field named), and follow the theme with fallbacks; `TestTemplates` checks both.

**A new display setting**
- Add it to `prefs.js` as a `data-*` attribute on `<html>`, with a default that sets no attribute.
- Key the CSS off it in `theme.css`, or in `tokens.css` for colours and fonts (Markdown pages, templates and pages that ask for the theme get `tokens.css` too, and `page-theme.js` would need to copy the new attribute).

**A new dashboard feature**
- Put it in a module next to `admin.js` or `shell.js`, reading the page's state object.
- Ask for a refresh through `app`, and import shared helpers from `ui.js`.
- Use one delegated listener on its container.

---

## Testing

- **Go:** `go test -race ./...`.
  - The store tests cover sessions, files, entries, copies, broken files, saving without blocking, and concurrent creates.
  - The server tests cover access, CSRF and rebinding, the API routes, live sync, acks, joining while someone writes, edits after a delete or move, the notifier, the page script, who sees what (every route, for each kind of device), sockets closed when access is lost, "show to players", Markdown pages, the self-contained check on upload, the theme opt-in and the templates.
  - The `pages` tests cover Markdown (task boxes, links, what is left out) and the self-contained check.
- **Browsers:** there is no automated browser test in the repository, and the sample PDFs Duckling is tuned on are published books, kept out of it. Changes to the UI or the sync clients should be tried in a browser: both dashboards, both tutorials, an HTML page, a Markdown page and a fillable PDF on two devices, a hidden and a restricted page as two different players, and an exported copy offline.

---

## Known trade-offs and future work

- **No partial updates.** Every `changed` event refetches whole listings. That's fine for a table of players, and the notifier keeps it to a few refetches. A very large session (hundreds of pages) would want per-session events.
- **Host detection trusts the remote address.** Anything that relays other devices' requests from this machine (a local reverse proxy, some VPNs) would make them count as the host. The README's security notes say not to expose the port, but don't mention this case yet.
- **The first read of a page's entries happens under the store lock.** Each copy is read from disk once, then cached. Only saving was moved off the lock, because it happens continuously.
- **`session.json` is re-read for every access check** (`Access`). It's small and cached by the OS, but a busy campaign with many pages open does read it often.
- **A device's name is read when its sockets connect.** After picking another name, the player view reopens its pages and its events socket, so the server knows who it is now.
- **The self-contained check reads markup, not behaviour.** It sees `src`, `<link href>`, `srcset`, `url()` and `@import`, but not what a script fetches by itself.
- **The dialog-close patch** changes a platform prototype. It's done once, in `prefs.js`, and it is the reason dialogs close the same way everywhere. A page that loads MotherGoose's scripts gets it too.
