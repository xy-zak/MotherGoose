# Duckling

Duckling turns big PDF rulebooks into **books**: pages you can read, search, annotate and share inside MotherGoose. It runs on the referee's computer, works without the internet, and uses no AI service: everything happens inside MotherGoose itself.

This is the plan. Phases 1 to 7 are built; OCR (phase 8) comes later. Where the build differs from the first plan, this page says what was built. Some of it changes MotherGoose as a whole: the referee view (see *The referee view*).

---

## Decisions

| Question | Decision |
|---|---|
| A separate program, or part of MotherGoose? | Part of MotherGoose (one program), with its own workspace at `/duckling` |
| Scanned PDFs (pages that are only pictures) | Detected and reported now; offline OCR in a later phase |
| Art, maps and diagrams | Not copied into the book: each one becomes a link to its page of the original PDF (with its caption), and every section has **original page** too |
| Who sees notes and favourites | MotherGoose's existing **per player** switch: shared by default, each player's own when it's on |
| What a reader's page is | One sub-section (or a section without sub-sections), not a whole chapter |
| Page layouts | **one column**, **two columns** or **cards** (each entry, such as a spell or a monster, as a card in a grid). Duckling suggests one per section; each reader can change it on their device |
| Contents | Always shown on the left (not a toggle), chapters and sections collapsible, three clearly different levels |
| Notes | On the words selected (or a whole paragraph). That text is underlined and coloured; the note shows on hover or tap |
| Favourites | Two kinds: **always** (major rules, useful tables) and **this session** (the next monster), which stay until the referee clears them. Listed in a favourites contents, always shown on the right |
| Cross-referencing | A **combined view** in the referee view: every book of the campaign in one reader, with one search, notes and favourites |
| The referee view | Opens without a live session, on any campaign. Clicking a page in the dashboard opens it there, in the same tab |
| Adding a smaller PDF to a book | Transcribed and inserted at a place you pick, marked *added* |
| Exporting a section or the favourites | Both: download a standalone `.html`, or add it to the campaign as a players' page |
| Fixing a transcription by hand | Styles and structure (roles for font styles; rename, re-level, merge, delete sections; text, link or ignore per page), no word-by-word editing |
| File extension | `.duck` (people see the word **book**) |
| Languages | Any left-to-right language, text kept exactly as printed. Right-to-left later, if needed |

---

## Why Duckling is part of MotherGoose

- **Books are read inside MotherGoose.** They open on players' devices with live sync, per-player copies, hide and reveal. So the reader is MotherGoose code whichever way Duckling is built.
- **The PDF engine is already there.** Duckling reads PDFs with PDF.js, which MotherGoose bundles (4.10.38, `web/vendor/`). It gives every piece of text with its position, size and font (bold and italic included), the PDF's bookmarks, its tags when it has them, its images and its drawn shapes. No new dependency, nothing to install, and the build for all six platforms stays as it is.
- **A separate program would mean two of everything:** server, theme, display settings, PDF engine, build and releases, and an export-then-import step between them.
- **Saving straight into a campaign** and **"send this section to one player"** need MotherGoose's store and its rules about who sees what.
- **Duckling still feels like its own app:** its own page, name, icon and tutorial, and the channel-switch effect (`fx.js`) when moving between it and the dashboard. If a separate download is ever wanted, a `cmd/duckling` that starts the same server at `/duckling` is about 20 lines.

---

## The book: a `.duck` file

A book is one file, `players-handbook.duck`. It is a zip:

```
book.html     the transcription: plain HTML (sections, headings, paragraphs, lists, tables), readable in any browser on its own
source.pdf    the original PDF, for "original page" and the picture links (kept by default; stored uncompressed so it can be sent a piece at a time)
images/       only in books made before pictures became links: pictures taken from the PDF
```

**Why a zip and not one big `.html`:**
- One page is still one file, so everything MotherGoose does with pages keeps working unchanged: move, rename, trash, put back, duplicate campaign, export all, per player.
- The original PDF can be sent a piece at a time (HTTP range requests), so opening page 214 on a phone doesn't download a 300 MB file.
- The original PDF stays a separate part, so the transcription opens at once however big the PDF is.

**`book.html`** looks like this:

```html
<!doctype html>
<html lang="de">
<head><meta charset="utf-8"><title>Kodex der Magie</title><meta name="duckling" content="1"></head>
<body>
<section id="traditionen" data-page="10">
  <h1 id="b12">Traditionen</h1>
  <section id="die-animistenkraefte" data-page="18" data-layout="cards">
  <h3 id="b880">Die Animistenkräfte im Detail</h3>
  <section id="blut-trinken" data-page="18">
    <h4 id="b913">Blut trinken</h4>
    <p id="b914"><strong>Probe:</strong> MU/IN/CH</p>
    <p id="b920" class="pdf-ref"><a href="#pdf=18">Picture on page 18 of the original PDF: …</a></p>
    <aside id="b921" class="box">…</aside>
  </section>
  </section>
</section>
<section id="eigene-kreatur" class="added" data-source="eigene-kreatur.pdf">…</section>
</body>
</html>
```

- **`<meta name="duckling" content="1">`** is the format version.
- **`data-page`** is the page of the original PDF where a section starts (for **original page**).
- **`lang`** is the book's language (see *Languages*).
- **`data-layout`** (`one`, `two` or `cards`) is the layout Duckling suggests for a section's pages; without it, a page is one column.
- **Ids never change.** Each section has a readable id (`blut-trinken`, `-2` for a repeat) and each block a short one (`b914`). Editing the book or inserting a PDF never changes an existing id; new content gets new ones. That is what keeps notes attached.

**Notes and favourites are ordinary entries** of the book, saved and synced like a PDF's fields:

| Key | Value |
|---|---|
| `note:<block id>` | a note on the whole block: its text |
| `note:<block id>@<start>-<end>` | a note on some words of the block (character offsets in its text): its text |
| `fav:<section id>` | `"always"` or `"session"` (`true`, from books made before, reads as `"always"`) |

So they are synced live, per player when the switch is on, go to the trash when cleared, and are included in export all, with nothing new on the server for them. One key per note means two people editing different notes never overwrite each other. A block's text never changes once a book is saved (edits keep it), so offsets stay right; if they ever don't fit, the note falls back to the whole block.

**Rules for the store** (`internal/book`, checked when a `.duck` is saved, uploaded or copied in by hand):
- `book.html` must be there. Only `book.html`, `images/<name>.webp|.png|.jpg` and `source.pdf` are allowed. No absolute paths, no `..`.
- A book can be up to 1 GB (the original PDF of a 500-page book can be several hundred MB).
- Books have entries (`HasState`), can be per player (`CanBePerPlayer`), and are shown by a viewer, not served as a web page (`IsPage` is false).

---

## Reading a book

The reader is `web/viewer/book.html`, opened like the PDF viewer (`/_mg/viewer/book.html?src=/s/…/players-handbook.duck`).

```
┌──────────────┬────────────────────────────────────┬──────────────┐
│ CONTENTS     │ Traditionen › Animistenkräfte      │ FAVOURITES   │
│              │                                    │              │
│ ▾ TRADITIONEN│  Die Animistenkräfte im Detail  ☆  │ always       │
│   ▸ Animisten│  ┌──────────┐ ┌──────────┐         │  Zauberregeln│
│   ▾ Animisten│  │Blut      │ │Brazoraghs│         │  Waffentabel.│
│     kräfte   │  │trinken   │ │Hieb      │         │ this session │
│   ·  Im Detai│  │Probe: …  │ │Probe: …  │         │  Harte Haut  │
│ ▸ ERWEITERTE │  └──────────┘ └──────────┘         │  clear       │
│              │ ‹ Animisten  🔍 ✎ ≣ ⤓  Erweiterte ›│              │
└──────────────┴────────────────────────────────────┴──────────────┘
```

- **Three columns on wide screens:** the contents on the left and the favourites on the right are always shown, not toggled. On screens too narrow for three columns (below the 900 px breakpoint) they can't fit beside the page, so each slides in from a button, and closes again when a page is picked.
- **Pages:** a page is one sub-section, or a section without sub-sections. Text between a heading and its first sub-heading is a page of its own (the chapter's introduction). Entries (a spell, a monster) stay on their sub-section's page. **previous** and **next**, named after the page they go to, sit at the two ends of the toolbar at the bottom (on phones, a row of their own above it), so they're always there however far down the page is; ← → also move through the book in order. Moving to a page, a heading, a search result or a note is a quick scroll, never a cut. With retro animations a new page rolls in like a CRT slipping its vertical hold (skewed, over-bright, scanlines, a flicker), and switching between the text and the original PDF changes channel like switching dashboards (off to a line, then on through static). Reduced makes both a short fade; off makes them instant. Only one page is drawn at a time, so even a 500-page book stays light on old phones.
- **Title page:** every book opens on a title page the reader makes (it isn't in `book.html`): the title, the file name, how many chapters and pages, the language, whether the original PDF is included, and the chapters as links. It is the first entry in the contents (`#_mg-title`), and previous and next reach it like any page.
- **Every block in its own box:** each paragraph, list, table, picture link and box of a page has a thin frame, with space between them. With a mouse, hovering one fades the others, so the line being read stands out. Headings have their own colours by level (chapters mauve, sections blue, sub-sections peach, entries green), from the Catppuccin palette and mixed toward the text colour where Latte needs it.
- **Picture links:** a picture or picture page appears as a link to its page of the original PDF; following it switches the reader to the original PDF at that page. When the book has no `source.pdf`, or in content added from another PDF, it is plain text saying where to look.
- **Contents:**
  - Three clearly different levels: chapters bold and larger; sections in normal weight; sub-sections indented, smaller and muted, with a guide line.
  - Chapters and sections collapse and expand (▸ ▾). The current page is highlighted (a thin frame and a fill, like every selection in MotherGoose) and its branch is opened by itself. What's open is remembered on that device, per book.
- **Layouts:** **one column**, **two columns** or **cards**.
  - **cards** shows each entry as a card in a grid that flows across the screen (one card per row on phones). Text before the first entry spans the full width.
  - **two columns** falls back to one column on narrow screens.
  - Duckling suggests a layout per section (cards where a page holds three or more entries, otherwise one column) and the referee can change it in the Contents step. A **layout** switch in the reader overrides it on that device, for that book.
- **Search:**
  - A result must contain every word typed. Words match their beginnings (`spell` finds `spells`).
  - Case, accents and ß don't matter (see *Languages*); `"quotes"` search for an exact phrase.
  - A section's headings count as part of its text, so `bone spell` finds *Bone Crusher* inside the *Spells* chapter.
  - Results are the smallest sections that contain all the words, heading matches first, with the words highlighted. Picking one opens its page at the match.
  - Notes are searched too.
- **Notes:**
  - Select some words and choose **add note**, or tap a paragraph, heading, list, table or picture to note all of it.
  - Text with a note is underlined and drawn in the note colour (the underline means it doesn't rely on colour alone, rule 22). Nothing sits in the margin.
  - Hovering shows the note; clicking or tapping keeps it open, with **edit** and **delete**. It can also be reached with the keyboard (Tab, then Enter).
  - Notes are shown as text only, never as HTML (rule 12). **notes** in the toolbar lists every note in the book.
- **Favourites:**
  - Two stars side by side on a page heading (or an entry's title), each a toggle, with no menu: **favourite** (kept until removed: major rules, useful tables) and **favourite this session** (the next monster). Pressing the other one switches kinds.
  - The two look different everywhere: **always** is a filled yellow star, **this session** a dashed pink star with the word *session*. A favourite page's boxes take the same colour, solid for always and dashed for this session, so it doesn't rely on colour alone.
  - The favourites contents on the right lists both groups, **always** and **this session**, in book order. Picking one opens its page.
  - **clear** on *this session* removes them all at once (with **undo**). Nothing clears them by itself, not even ending the session.
- **Export** a page, or a favourites group, as one standalone `.html`: the HTML with its pictures as `data:` URLs, `tokens.css` and the book styles inlined, and `<meta name="mothergoose" content="theme">`. It passes the self-contained check, so it is an ordinary MotherGoose page.
  - **download** saves the file.
  - **add to campaign** uploads it as a players' page through the existing upload, then opens its **who can see it** (for example, only Ana).
- **original PDF** in the toolbar (or `v`) switches the reader between the book's text and `source.pdf`, at the page the text is on, inside the reader: the PDF viewer, read-only, fills the page column above the toolbar, and its **fit** shows the whole page there. **original page** in a page's ⋯ and the picture links do the same. Going anywhere in the book (or Esc) switches back, and the text keeps its place. Without `source.pdf` the switch is off.
- **Display settings** (theme, font, text sizes, animations) apply to books like everywhere else: chapter and section headings follow **Headings**, smaller headings **Subheadings**, the text **Body**, captions and margin notes **Small text**. Decorative fonts from the PDF are not copied; the printed look is one tap away in **original page**.

---

## The referee view

This part changes MotherGoose as a whole, not only books.

### The dashboard arranges, the referee view is where pages are used

Today the referee has three ways to look at a page: the dashboard's **open ↗** (the page alone, in a new tab), the player view on the host computer (every page as tabs, but only while a campaign is live), and Duckling's preview. That's one too many, and none of them is the obvious place to sit and read, take notes or cross-reference.

The split from here on:

- **The dashboard (`/admin`) arranges:** campaigns, adding and removing pages, their order, who sees what, the party, go live, the trash. Nothing is read or typed into there.
- **The referee view (`/` on the host computer) is where pages are used:** reading, typing, notes, favourites, books and the combined view. It shows every page of a campaign (players' pages blue, the referee's orange), with the same tabs the players have, so the referee also sees what they see.
- **Clicking a page in the dashboard** (its row, or **open**) opens it in the referee view, in the same tab, with that page's tab selected. A per-player page's copies (in its **info**) open the same way, with that player's copy chosen in the whose-copy strip. Ctrl-click or middle-click still opens a new tab, for a second screen, because they stay ordinary links.

Why not merge the two screens into one? They do different jobs with different layouts: the dashboard is two columns of page rows to drag between, and the referee view is the players' own tab layout. Merging them would make both worse. One click switches between them, in the same tab, so it feels like one app with two rooms.

### Changes

- **No live session needed.** On the host computer the referee view opens any campaign, live or not: the dashboard passes the campaign it has open (`/?campaign=<id>`), and a campaign picker in the info bar switches between them. When the campaign shown isn't live, the info bar says **not live: players can't see this**, and **point here** is off. Players' devices are unchanged: they still see only the live campaign. On the server, `/api/active` takes `campaign` from the host only; the host may already open every campaign's pages (`canView`).
- **One tab.** Switching between the dashboard, the referee view and Duckling always stays in the same tab, with the channel-switch effect. Today the dashboard's **player view** and **player tutorial** buttons, and Duckling's **open the dashboard** and **open the book**, open new tabs, so each round trip adds one. New tabs stay only for things outside the app: the players' join address, downloads.
- **Words:** on the host computer the player view is the **referee view** (the button reads **referee view**); players' devices keep **player view**. The dashboard is still the **referee's dashboard**.

### The combined view

Books don't get a tab each: one **All Books** tab holds them, with a strip of sub-tabs, one per book (like the whose-copy strip of a per-player page). Its first sub-tab, **all books**, puts every book of the campaign (players' and referee's) into one reader, for cross-referencing. That one is on the host computer only, with two or more books; players see only their own books' sub-tabs. The sub-tab last open is remembered per campaign on that device.

- **Contents:** each book is a top-level entry, with its chapters, sections and sub-sections under it, collapsible as in a single book.
- **Search** runs across every book at once. Results say which book they're from, and the words in all of them are folded the same way, so a German and an English book can be searched together.
- **Notes and favourites** are written into each book's own entries, so a note made in the combined view shows in that book too, and the other way round. The favourites contents groups them by book.
- **Export** works the same, and a favourites group can mix pages from several books.

Each book keeps its own sync connection (`createSync` per book), so this needs nothing new on the server. The combined view reads and writes each book's **starting copy**: on a per-player book, players' copies are seen in that book's own sub-tab, with the whose-copy strip.

---

## Making a book: the Duckling workspace

`/duckling`, on the referee's computer only (`hostOnly`). The PDF is read in the browser, on that computer. Nothing is sent anywhere until **save**.

1. **Open** a PDF from the computer, or one already in a campaign (**⋯ → make a book** on a PDF's row, or **+ add → book from a PDF**). Password-protected PDFs ask for their password.
2. **Read** the PDF page by page, with progress and **cancel**.
3. **Styles:** every text style found (font, size, bold or italic, a sample, how often it's used) with the role Duckling guessed: *chapter*, *section*, *subsection*, *entry title*, *body*, *box*, *caption* or *ignore*. Changing a role redraws the preview at once. A few changes usually fix a whole book.
4. **Contents:** the tree of sections. Rename, raise or lower a level, merge into the one before, delete (ads, index, licence pages), and choose each section's **layout** (suggested: cards where a page holds three or more entries). Each PDF page has a **text / link / ignore** switch (link puts a link to that page of the original PDF in its place; ignore leaves the page out of the book). The original page and its transcription are side by side.
5. **Save:** campaign, players' or referee's side, title, language, and **keep the original PDF** (on). With no campaigns yet, Duckling asks for a name and makes one, since going to the dashboard would leave the book behind. After saving, **open the book** opens it in the referee view and **open the dashboard** goes to its campaign, both in the same tab. The preview uses the reader's own drawing code (`web/bookview.js`), so it is exactly what players will see.

**Editing a book later:** **⋯ → edit in Duckling** on a book's row opens the Contents step, with **insert a PDF here**: the smaller PDF goes through steps 2–4 and lands under the chosen heading, marked *added*. Its picture links are plain text naming that PDF and page, since only the book's own PDF is stored. Saving sends only what changed.

---

## How the transcription works

Everything runs in the browser on the referee's computer, with the bundled PDF.js. Duckling uses the PDF's own structure first, statistics about its layout next, and the referee's review last.

### First: text, link or ignore?

- A page with little or no text (covers, maps, full-page art) becomes **a link to that page** of the original PDF.
- A page whose text is mostly tiny or rotated labels over drawings (a character sheet) is **suggested** as a link.
- A contents or credits page (a title such as *Inhalt*, *Contents* or *Credits*, or lines that mostly end in rising page numbers) is **suggested** as **ignore**: left out, since the reader has its own contents and search.
- Every other page is transcribed. The review can switch any page to text, link or ignore.

### Then, on text pages

| Rule | What it does | Seen in |
|---|---|---|
| Tags | Tagged (accessible) PDFs say what is a heading, paragraph, list or table. Used directly when present | – |
| Bookmarks | Set the heading levels, but only when most bookmark titles are found as text on the page they point to | Memento Mori (three real levels, matching 43 / 28 / 22 pt); Kodex (two file names: ignored) |
| Font styles | Body text is the style with the most characters. Larger styles on short lines of their own are headings, ranked by size. A line that is all bold at body size is an entry title; a bold label followed by plain text is a stat line. Bold and italic inside a line are kept | Kodex spells (*Blut trinken*, "**Probe:** MU/IN/CH"); Memento ("**Difficulty 1:** …") |
| Small caps | Fonts that fake small caps store words in mixed case ("parTicipanTs"). The word's case is rebuilt ("Participants") and shown in small caps. Recognised by the font name (`…SC…`) or by one word mixing two sizes | Memento |
| Drop caps | A very large first letter is glued back onto the first word ("F" + "rom"). Read top to bottom it would land lines later | Memento |
| Columns | Found from blank strips that run down the page, not from gaps inside a line: justified columns can be only 15 pt apart | Kodex |
| Margin notes | A much narrower column becomes notes beside the paragraph at the same height, not a column read afterwards | Memento |
| Boxes | Text in its own font, or on a large drawn shape, becomes a box (`<aside>`), placed after the paragraph it interrupts. Pages have hundreds of small shapes (textures, borders); only large ones behind text count | Kodex (Andalus font); Memento (grey shape, body font) |
| Rotated text | Turned upright, read after the page's upright text | Kodex pp. 24–25 (now text, not pictures) |
| Lists | Bullet characters, numbers, or a small picture repeated at the start of lines | Memento (bullets drawn as pictures) |
| Tables | Text in aligned columns across several lines | Kodex |
| Repeated text | Running headers, footers and page numbers (the same text at the same spot on many pages) are dropped | Both |
| Paragraphs | Lines join into paragraphs. A line-end hyphen is removed when the next line starts lowercase. Indentation that shifts around a drop cap, a box or a hanging indent doesn't split a paragraph | Both |
| Images | Page-sized images under text are backgrounds: skipped. Small images repeated across pages are ornaments: skipped. The rest become a link to their page of the original PDF (pictures in a row on one page share one link), and small italic text just under one becomes its caption. Reuse alone isn't enough to spot backgrounds: Memento uses several different textures | Both |

### Speed

PDF.js read the text, fonts and layout of the 30-page Kodex sample in about 2 s, and the 17-page Memento sample in under 1 s. A 500-page book should take well under a minute. Reading happens one page at a time, and each page is released before the next, so memory stays flat.

### Not handled yet

- **Scanned pages** (no text) and **text that decodes to gibberish** (fonts without a character map) are listed in the review. Both need OCR: a later phase, with Tesseract bundled like PDF.js (about 15 MB).
- **Right-to-left languages** (Arabic, Hebrew).
- **Chinese, Japanese and Korean PDFs** may need PDF.js's character maps, which aren't bundled (about 1.5 MB). Added when someone needs them.

---

## Languages

- **The text is kept exactly as printed.** PDF.js gives the real characters (ä ö ü ß, é, ł, Greek, Cyrillic…). Duckling never translates, strips or swaps them. Typographic ligatures (`ﬁ`) become plain letters (`fi`).
- **Search folds only for matching.** The query and the book are both compared without case or accents, with ß as ss, æ as ae, ø as o. So `grosser` finds *Großer* and `Großer` finds *grosser*; the book still shows *Großer*. Words are split on Unicode letters and digits, so search works in any language.
- **A book has a language.** Duckling guesses it from the PDF's details or its common words, the referee can change it, and it is saved as `<html lang="…">`. That gives correct word breaking on narrow screens and correct pronunciation in screen readers.
- **Joining lines:** a line-end hyphen is removed only before a lowercase letter (any alphabet with capital letters). Chinese and Japanese lines join without a space.
- Duckling's and MotherGoose's own buttons and menus stay in English.

---

## Code layout and what is shared

One Go module, one program. New parts follow the existing rules in [ARCHITECTURE.md](ARCHITECTURE.md): the store owns the data folder, the server owns who may do what, no build step for the UI, one module per feature.

```
internal/book/       NEW  reads, checks and writes .duck files; works on bytes and readers only, like internal/pages
internal/store/      + KindBook in kinds.go (.duck), the 1 GB limit, reading one part of a book
internal/server/     + GET  /s/{session}/{scope}/{file}/{part...}   a part of a book, with the same access checks as the book
                     + POST /api/admin/sessions/{id}/books          save a new book or changes to one (only changed parts are sent)
                     + GET  /duckling                               the workspace (host only)
web/bookview.js      NEW  draws a book, search, export: shared by the reader and Duckling's preview
web/viewer/book.*    NEW  the reader
web/duckling/        NEW  index.html, duckling.js (entry), state.js (D), read.js, layout.js, styles.js, build.js, review.js, tutorial.js
web/shell/           + the referee view: any campaign without a live session, the All Books tab and its combined view
```

- **`internal/book` owns the file format,** in Go only. The browser never reads or writes zips: the reader fetches parts by URL, and Duckling posts parts to the server, which writes the `.duck` (unchanged parts are copied across on an edit).
- **Saving a book works like an upload:** change the store, broadcast `reload` to the book's rooms, then `changed()`, without `syncMu` (rule 5 says why). A new players' book saved while the campaign is live is hidden before its file appears.
- **Reused as they are:** `tokens.css` and `theme.css`, `prefs.js` (display settings), `tips.js`, `ui.js` (API, overlays, notices, events), `tour.js`, `fx.js`, `jump.js`, `sync.js` (notes and favourites), PDF.js, the icon sprite, uploads, **who can see it**, per player, the trash, atomic writes.

### Changes to MotherGoose itself

- Books in the dashboard and player view: `viewUrl` and `isPage` in `ui.js`, `KIND_LABEL`/`KIND_NAME`, a `kind-book` icon (`scripts/icons.py`).
- **+ add → book from a PDF**, **⋯ → make a book** on PDF rows, **⋯ → edit in Duckling** on book rows, a link to Duckling in the top bar.
- A read-only mode in the PDF viewer, for a book's `source.pdf` (no `/ws/file`).
- The referee view (see *The referee view*): any campaign without a live session (`/api/active?campaign=`, host only), a campaign picker, **not live** in the info bar, the combined view.
- Dashboard rows (and a per-player page's copies) open in the referee view, in the same tab, with that page selected.
- Every switch between the dashboard, the referee view and Duckling stays in the same tab.
- A Duckling line in Getting started.
- Docs: README (the page-type table, Duckling), ARCHITECTURE (kinds, data model, frontend), NETWORK (the new routes), the glossary.

### New words

| Concept | Word |
|---|---|
| A transcribed PDF | **book** (the file is a `.duck`) |
| Turning a PDF into a book | **make a book** |
| A comment on part of a book | **note** |
| A starred page | **favourite** (**always** or **this session**); the list on the right is **favourites** |
| The player view on the host computer | **referee view** |
| Every book of a campaign in one reader | **combined view** |
| One column, two columns or cards | **layout** |
| A book page replaced by a link to the original page | **picture page** (a *link* page) |
| Content inserted from another PDF | **added** |

---

## Phases

Each phase ends with something that works on its own.

1. **Books in MotherGoose** (done). The `.duck` format, the kind in the store, the parts route, the first reader, books in the dashboard.
2. **Duckling, text** (done). The workspace, reading, text or picture, bookmarks, font styles, small caps, drop caps, columns, repeated text, paragraphs, lists, language, the Styles and Contents steps, saving, the dashboard entry points.
3. **The reader, reworked** (done). Pages per sub-section with previous and next; contents always shown, collapsible, three clear levels; the favourites contents on the right with **always** and **this session**; notes on selected words, underlined and coloured, shown on hover or tap; the three layouts, with `data-layout` suggested in Duckling's Contents step; narrow screens with both sides sliding in.
4. **The referee view** (done). No live session needed, the campaign picker, dashboard rows opening there in the same tab, one tab for every switch, the words; then the combined view. This changes MotherGoose as a whole, so it gets its own phase and its own pass through both tutorials.
5. **Duckling, the rest of the layout** (done). Cut-out images and captions, boxes from drawn shapes, margin notes, rotated text, bullets drawn as pictures, tables, contents pages suggested as *ignore*.
6. **Editing** (done). Insert a PDF into a book; edit a saved book (keeping every id).
7. **Finishing** (done). Duckling tutorial, Getting started, README, ARCHITECTURE, NETWORK.
   Then a round of UI changes (done): pictures became links to the original PDF; the title page; previous and next in the bottom toolbar; a box per block with the hover fade; two looks of favourite; heading colours; quick scrolling; the All Books tab; text sizes in Display settings; menus that open upwards from a bottom toolbar.
8. **Later: OCR** for scans and broken fonts.

Phases 3 and 4 come before the transcription work because they change how every book (and every page) is used, and they touch different files: 3 is the reader and `bookview.js`, 4 is the player view, the dashboard and the server's `/api/active`.

---

## Testing

- **Go:** `go test -race ./...`, next to the existing tests.
  - `internal/book`: a valid book, a missing `book.html`, `..` and absolute paths, unknown files, size limits, an edit that keeps unchanged parts.
  - The store: the `.duck` kind, per player, trash and put back with a book.
  - The server: who can see each part of a book from each kind of device (like `visibility_test.go`), range requests on `source.pdf`, saving a book and the `reload` that follows.
- **Browsers:** the reader and Duckling are checked with headless Chromium, with the test scripts kept outside the repository. As for the rest of the UI: both dashboards, a book as two different players, per player on and off, an exported section opened offline. For the referee view: a campaign that isn't live on the host while a player's device sees only the live one, switching back and forth without new tabs, and the combined view with a German and an English book.
- **Sample PDFs:** the transcription is tuned against real books (so far *Kodex der Magie*, German, and *Memento Mori*, English). They are published books, so they are never added to the repository.

---

## Known limits

- **No converter gets every PDF right.** The likely weak spots are complex tables, text wrapped around art, and headings drawn as artwork (they come through as pictures). The Styles step, the text / link / ignore switch and **original page** are the safety net.
- **The rules above have been tuned on two samples only.** Other layouts, ragged-right text and non-Latin scripts are untested.
- **Shortcuts the engine takes**, each easy to spot in **original page** and fixed in the review:
  - Rotated text is read after the page's upright text, not where it sits.
  - A table whose columns are all wide is read as page columns, not a table.
  - Margin notes are found only when their type is smaller than the body's.
  - Pictures under 40 pt are taken as decoration and left out.
  - Kodex p. 26's body text, set in *Andalus*, is guessed as a box, because that font is the book's box font: one role change in Styles fixes it.
