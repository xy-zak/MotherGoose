# Duckling

Duckling turns big PDF rulebooks into **books**: pages you can read, search, annotate and share inside MotherGoose. It runs on the referee's computer, works without the internet, and uses no AI service: everything happens inside MotherGoose itself.

This is the plan. Nothing here is built yet; the phases at the end say in what order it gets built.

---

## Decisions

| Question | Decision |
|---|---|
| A separate program, or part of MotherGoose? | Part of MotherGoose (one program), with its own workspace at `/duckling` |
| Scanned PDFs (pages that are only pictures) | Detected and reported now; offline OCR in a later phase |
| Art, maps and diagrams | Taken into the book, and every section has **original page** to see the printed page |
| Who sees notes and favourites | MotherGoose's existing **per player** switch: shared by default, each player's own when it's on |
| Adding a smaller PDF to a book | Transcribed and inserted at a place you pick, marked *added* |
| Exporting a section or the favourites | Both: download a standalone `.html`, or add it to the campaign as a players' page |
| Fixing a transcription by hand | Styles and structure (roles for font styles; rename, re-level, merge, delete sections; text or picture per page), no word-by-word editing |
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
book.html     the transcription: plain HTML (sections, headings, paragraphs, lists, tables, figures), readable in any browser on its own
images/       pictures taken from the PDF (WebP where the browser can make it, otherwise JPEG or PNG)
source.pdf    the original PDF, for "original page" (optional; stored uncompressed so it can be sent a piece at a time)
```

**Why a zip and not one big `.html`:**
- One page is still one file, so everything MotherGoose does with pages keeps working unchanged: move, rename, trash, put back, duplicate campaign, export all, per player.
- Pictures load only when someone scrolls to them, which matters on phones.
- The original PDF can be sent a piece at a time (HTTP range requests), so opening page 214 on a phone doesn't download a 300 MB file.
- A single `.html` with hundreds of pictures inside would be 50 MB or more before anyone could read a word.

**`book.html`** looks like this:

```html
<!doctype html>
<html lang="de">
<head><meta charset="utf-8"><title>Kodex der Magie</title><meta name="duckling" content="1"></head>
<body>
<section id="traditionen" data-page="10">
  <h1 id="b12">Traditionen</h1>
  <section id="blut-trinken" data-page="18">
    <h3 id="b913">Blut trinken</h3>
    <p id="b914"><strong>Probe:</strong> MU/IN/CH</p>
    <figure id="b920"><img src="images/0042.webp" width="620" height="440" alt=""><figcaption>…</figcaption></figure>
    <aside id="b921" class="box">…</aside>
  </section>
</section>
<section id="eigene-kreatur" class="added" data-source="eigene-kreatur.pdf">…</section>
</body>
</html>
```

- **`<meta name="duckling" content="1">`** is the format version.
- **`data-page`** is the page of the original PDF where a section starts (for **original page**).
- **`lang`** is the book's language (see *Languages*).
- **Ids never change.** Each section has a readable id (`blut-trinken`, `-2` for a repeat) and each block a short one (`b914`). Editing the book or inserting a PDF never changes an existing id; new content gets new ones. That is what keeps notes attached.

**Notes and favourites are ordinary entries** of the book, saved and synced like a PDF's fields:

| Key | Value |
|---|---|
| `note:<block id>` | the note's text |
| `fav:<section id>` | `true` |

So they are synced live, per player when the switch is on, go to the trash when cleared, and are included in export all, with nothing new on the server for them. One key per note means two people editing different notes never overwrite each other.

**Rules for the store** (`internal/book`, checked when a `.duck` is saved, uploaded or copied in by hand):
- `book.html` must be there. Only `book.html`, `images/<name>.webp|.png|.jpg` and `source.pdf` are allowed. No absolute paths, no `..`.
- A book can be up to 1 GB (the original PDF of a 500-page book can be several hundred MB).
- Books have entries (`HasState`), can be per player (`CanBePerPlayer`), and are shown by a viewer, not served as a web page (`IsPage` is false).

---

## Reading a book

The reader is `web/viewer/book.html`, opened like the PDF viewer (`/_mg/viewer/book.html?src=/s/…/players-handbook.duck`).

- **Contents:** a sidebar from the headings. One chapter is drawn at a time, so old phones stay responsive.
- **Search:**
  - A result must contain every word typed. Words match their beginnings (`spell` finds `spells`).
  - Case, accents and ß don't matter (see *Languages*); `"quotes"` search for an exact phrase.
  - A section's headings count as part of its text, so `bone spell` finds *Bone Crusher* inside the *Spells* chapter.
  - Results are the smallest sections that contain all the words, heading matches first, with the words highlighted.
  - Notes are searched too.
- **Notes** on any paragraph, heading, list, table or picture: a mark in the margin, and a list of all notes. Shown as text only, never as HTML (ARCHITECTURE rule 12).
- **Favourites:** a star on any section. The *Favourites* view is a mini-book: the starred sections in book order, with their own contents.
- **Export** a section, or the favourites, as one standalone `.html`: the section's HTML with its pictures as `data:` URLs, `tokens.css` and the book styles inlined, and `<meta name="mothergoose" content="theme">`. It passes the self-contained check, so it is an ordinary MotherGoose page.
  - **download** saves the file.
  - **add to campaign** uploads it as a players' page through the existing upload, then opens its **who can see it** (for example, only Ana).
- **Original page** on every section opens that page of `source.pdf` in the existing PDF viewer, in a read-only mode.
- **Display settings** (theme, font, animations) apply to books like everywhere else. Decorative fonts from the PDF are not copied; the printed look is one tap away in **original page**.

---

## Making a book: the Duckling workspace

`/duckling`, on the referee's computer only (`hostOnly`). The PDF is read in the browser, on that computer. Nothing is sent anywhere until **save**.

1. **Open** a PDF from the computer, or one already in a campaign (**⋯ → make a book** on a PDF's row, or **+ add → book from a PDF**). Password-protected PDFs ask for their password.
2. **Read** the PDF page by page, with progress and **cancel**.
3. **Styles:** every text style found (font, size, bold or italic, a sample, how often it's used) with the role Duckling guessed: *chapter*, *section*, *subsection*, *entry title*, *body*, *box*, *caption* or *ignore*. Changing a role redraws the preview at once. A few changes usually fix a whole book.
4. **Contents:** the tree of sections. Rename, raise or lower a level, merge into the one before, delete (ads, index, licence pages). Each page has a **text / picture** switch. The original page and its transcription are side by side.
5. **Save:** campaign, players' or referee's side, title, language, and **keep the original PDF** (on). The preview uses the reader's own drawing code (`web/bookview.js`), so it is exactly what players will see.

**Editing a book later:** **⋯ → edit in Duckling** on a book's row opens the Contents step, with **insert a PDF here**: the smaller PDF goes through steps 2–4 and lands under the chosen heading, marked *added*. Saving sends only what changed.

---

## How the transcription works

Everything runs in the browser on the referee's computer, with the bundled PDF.js. Duckling uses the PDF's own structure first, statistics about its layout next, and the referee's review last.

### First: text or picture?

- A page with little or no text (covers, maps, full-page art) becomes **one picture of the whole page**, exactly as printed, background and all.
- A page whose text is mostly tiny or rotated labels over drawings (a character sheet) is **suggested** as a picture.
- Every other page is transcribed. The review can flip any page either way.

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
| Rotated text | Turned upright before looking for columns and tables | Kodex pp. 24–25 |
| Lists | Bullet characters, numbers, or a small picture repeated at the start of lines | Memento (bullets drawn as pictures) |
| Tables | Text in aligned columns across several lines | Kodex |
| Repeated text | Running headers, footers and page numbers (the same text at the same spot on many pages) are dropped | Both |
| Paragraphs | Lines join into paragraphs. A line-end hyphen is removed when the next line starts lowercase. Indentation that shifts around a drop cap, a box or a hanging indent doesn't split a paragraph | Both |
| Images | Page-sized images under text are backgrounds: skipped. Small images repeated across pages are ornaments: skipped. The rest are cut out as drawn, and small italic text just under one becomes its caption. Reuse alone isn't enough to spot backgrounds: Memento uses several different textures | Both |

### Speed

PDF.js read the text, fonts and layout of the 30-page Kodex sample in about 2 s, and the 17-page Memento sample in under 1 s. A 500-page book should take well under a minute for text; pictures add to that. Reading happens one page at a time, and each page is released before the next, so memory stays flat.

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
web/duckling/        NEW  index.html, duckling.js (entry), state.js (D), read.js, layout.js, styles.js, build.js, images.js, review.js, tutorial.js
```

- **`internal/book` owns the file format,** in Go only. The browser never reads or writes zips: the reader fetches parts by URL, and Duckling posts parts to the server, which writes the `.duck` (unchanged parts are copied across on an edit).
- **Saving a book follows rule 5:** change the store, broadcast `reload` to the book's rooms, then `changed()`.
- **Reused as they are:** `tokens.css` and `theme.css`, `prefs.js` (display settings), `tips.js`, `ui.js` (API, overlays, notices, events), `tour.js`, `fx.js`, `jump.js`, `sync.js` (notes and favourites), PDF.js, the icon sprite, uploads, **who can see it**, per player, the trash, atomic writes.

### Changes to MotherGoose itself

- Books in the dashboard and player view: `viewUrl` and `isPage` in `ui.js`, `KIND_LABEL`/`KIND_NAME`, a `kind-book` icon (`scripts/icons.py`).
- **+ add → book from a PDF**, **⋯ → make a book** on PDF rows, **⋯ → edit in Duckling** on book rows, a link to Duckling in the top bar.
- A read-only mode in the PDF viewer, for a book's `source.pdf` (no `/ws/file`).
- A Duckling line in Getting started.
- Docs: README (the page-type table, Duckling), ARCHITECTURE (kinds, data model, frontend), NETWORK (the new routes), the glossary.

### New words

| Concept | Word |
|---|---|
| A transcribed PDF | **book** (the file is a `.duck`) |
| Turning a PDF into a book | **make a book** |
| A comment on part of a book | **note** |
| A starred section | **favourite**; the collection is **favourites** |
| A book page kept as an image | **picture page** |
| Content inserted from another PDF | **added** |

---

## Phases

Each phase ends with something that works on its own.

1. **Books in MotherGoose.** The `.duck` format (`internal/book`), the kind in the store, the parts route, the reader with contents, search, notes, favourites, export and original page, and books in both dashboards. Tested with a small book made by hand. This comes first because it settles the format both halves share, and the reader can be tested before any transcription exists.
2. **Duckling, text.** The workspace, reading, the text-or-picture decision (whole-page pictures), bookmarks, font styles, small caps, drop caps, columns, repeated text, paragraphs, lists, language, the Styles and Contents steps, saving, and the dashboard entry points.
3. **Duckling, the rest of the layout.** Cut-out images and captions, boxes from drawn shapes, margin notes, rotated text, bullets drawn as pictures, tables.
4. **Editing.** Insert a PDF into a book; edit a saved book (keeping every id).
5. **Finishing.** Duckling tutorial, Getting started, README, ARCHITECTURE, NETWORK.
6. **Later: OCR** for scans and broken fonts.

---

## Testing

- **Go:** `go test -race ./...`, next to the existing tests.
  - `internal/book`: a valid book, a missing `book.html`, `..` and absolute paths, unknown files, size limits, an edit that keeps unchanged parts.
  - The store: the `.duck` kind, per player, trash and put back with a book.
  - The server: who can see each part of a book from each kind of device (like `visibility_test.go`), range requests on `source.pdf`, saving a book and the `reload` that follows.
- **Browsers:** the reader and Duckling are checked with headless Chromium, with the test scripts kept outside the repository. As for the rest of the UI: both dashboards, a book as two different players, per player on and off, an exported section opened offline.
- **Sample PDFs:** the transcription is tuned against real books (so far *Kodex der Magie*, German, and *Memento Mori*, English). They are published books, so they are never added to the repository.

---

## Known limits

- **No converter gets every PDF right.** The likely weak spots are complex tables, text wrapped around art, and headings drawn as artwork (they come through as pictures). The Styles step, the text-or-picture switch and **original page** are the safety net.
- **The rules above have been checked against what PDF.js reports for the two samples,** not yet run as a converter. Accuracy will show in phase 2.
- **Picture times are not measured yet.**
