// Book reader, for .duck files: a PDF made into a book by Duckling. The
// book's parts are fetched one by one (/s/…/<book>.duck/book.html, its
// pictures as they scroll into view, source.pdf a piece at a time by the PDF
// viewer). One page is drawn at a time, so old phones keep up.
//
// With two or more src it is the combined view: every book of a campaign in
// one reader. It is the same code with a list of books instead of one; each
// book keeps its own entries and its own sync connection.
//
// Notes and favourites are each book's entries, saved and synced like a
// PDF's fields over /ws/file: "note:<block id>" or "note:<block id>@<start>-<end>"
// (text) and "fav:<section id>" ("always" or "session"; true reads as
// "always"). Notes are only ever shown as text.
import { $, api, attempt, enc, esc, formOverlay, ic, isTyping, notice, overlay, popMenu, toast } from '/_mg/ui.js';
import { parseBook, outline, pages, pageOf, renderPage, layoutOf, blockText, search, highlight, exportPages } from '/_mg/bookview.js';

const params = new URLSearchParams(location.search);
const player = params.get('player') || '';
const bust = params.get('v') || '';
const pagesEl = $('pages'), bookEl = $('book');
const LAYOUT_NAME = { one: 'one column', two: 'two columns', cards: 'cards' };

function fail(msg) {
  $('error').textContent = msg;
  $('error').hidden = false;
  pagesEl.hidden = true;
}

const load = (key, def) => { try { const v = localStorage.getItem(key); return v === null ? def : JSON.parse(v); } catch (e) { return def; } };
const save = (key, v) => { try { if (v === null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(v)); } catch (e) {} };

// Only books served by this MotherGoose: /s/<session>/<scope>/<file>.duck.
function bookFrom(src) {
  const parts = /^\/s\/[^?#]+$/.test(src) ? src.slice(3).split('/') : [];
  if (parts.length !== 3 || !/\.duck$/i.test(parts[2])) return null;
  let cfg;
  try { cfg = { session: decodeURIComponent(parts[0]), scope: decodeURIComponent(parts[1]), file: decodeURIComponent(parts[2]) }; } catch (e) { return null; }
  const partUrl = (path) => src + '/' + path.split('/').map(enc).join('/') + (bust ? '?v=' + enc(bust) : '');
  return {
    src, cfg, partUrl, resolveImg: partUrl, doc: null, title: cfg.file.replace(/\.duck$/i, ''), hasSource: false,
    pages: [], byId: new Map(), kids: new Map(), titles: new Map(), order: [],
    open: new Set(load('mg-book-open:' + src, [])), layout: load('mg-book-layout:' + src, ''),
    state: {}, sync: null, status: 'connecting'
  };
}
// shortcut: the combined view reads and writes each book's starting copy (no player=); upgrade if referees ask for players' copies.
let books = params.getAll('src').map(bookFrom);
const combined = books.length > 1;
const standalone = window.top === window;
if (standalone) document.body.classList.add('standalone');

let cur = null;      // the page drawn: { B, id }
let flat = [];       // every page of every book, in reading order: { B, p }
let isHost = false;
const KEEP = 'mg-book:' + books.map((B) => B && B.src).join('|');   // this device's place
const at = (B, id) => books.indexOf(B) + ':' + id;
const fromAt = (s) => { const i = s.indexOf(':'); return { B: books[+s.slice(0, i)], id: s.slice(i + 1) }; };
const narrow = () => matchMedia('(max-width: 900px)').matches;

// ---- entries ------------------------------------------------------------------------

const favOf = (B, id) => { const v = B.state['fav:' + id]; return v === true || v === 'always' ? 'always' : v === 'session' ? 'session' : ''; };
const favIds = (B, kind) => B.order.filter((id) => favOf(B, id) === kind);   // book order
function notesOf(B) {
  const out = {};
  for (const k in B.state) if (k.startsWith('note:') && typeof B.state[k] === 'string' && B.state[k]) out[k] = B.state[k];
  return out;
}
// For search: every note's text under its block's id.
function notesByBlock(B) {
  const out = {}, all = notesOf(B);
  for (const k in all) { const id = k.slice(5).split('@')[0]; out[id] = (out[id] ? out[id] + ' ' : '') + all[k]; }
  return out;
}

function setEntry(B, key, v) {
  if (v === null) delete B.state[key]; else B.state[key] = v;
  if (B.sync) B.sync.changed(key);
  refresh(key.startsWith('note:'));
}
function applyRemote(B, key, v) {
  const ok = key.startsWith('note:') ? typeof v === 'string' : v === true || v === 'always' || v === 'session';
  if (ok) B.state[key] = v; else delete B.state[key];
  if (B.doc) refresh(key.startsWith('note:') && cur && cur.B === B);
}
// A snapshot brings every entry at once: redraw once, after the last. A
// note redraws the page (marks are drawn with it); a favourite only the stars.
let again = 0, notesChanged = false;
function refresh(notes) {
  notesChanged = notesChanged || notes;
  if (again) return;
  again = setTimeout(() => {
    again = 0;
    if (!cur) return;
    if (notesChanged) { notesChanged = false; draw(true); } else { drawStars(); drawFavs(); }
  }, 0);
}

// ---- drawing a page -----------------------------------------------------------------

const titleOf = (B, id) => B.titles.get(id) || 'untitled';
const shown = (id) => bookEl.querySelector('[data-id="' + CSS.escape(id) + '"]');
const layoutFor = (B, id) => B.layout || layoutOf(B.doc, id);

function draw(keepScroll) {
  const top = pagesEl.scrollTop;
  const { B, id } = cur;
  const sec = renderPage(bookEl, B.doc, id, { resolveImg: B.resolveImg, layout: B.layout || undefined, notes: notesOf(B) });
  // A heading with nothing under it but pages: list them, so the page isn't empty.
  const kids = B.kids.get(id) || [];
  if (kids.length && sec.children.length <= 1) {
    const ul = document.createElement('ul');
    ul.className = 'bk-sub';
    ul.innerHTML = kids.map((p) => '<li><button type="button" class="mg-btn quiet" data-go="' + esc(at(B, p.id)) + '">' + ic('next') + '<span></span></button></li>').join('');
    ul.querySelectorAll('span').forEach((s, i) => { s.textContent = kids[i].title; });
    bookEl.appendChild(ul);
  }
  decorate();
  drawNav();
  drawToc();
  drawFavs();
  $('layoutIcon').setAttribute('href', '/_mg/icons.svg#layout-' + layoutFor(B, id));
  hidePop();
  hideNoteAdd();
  pagesEl.scrollTop = keepScroll ? top : 0;
}

// Each page heading gets ☆ and "⋯"; each entry's title gets ☆.
function decorate() {
  bookEl.querySelectorAll('section[data-id]').forEach((sec) => {
    const h = sec.firstElementChild;
    if (!h || !/^H[1-6]$/.test(h.tagName)) return;
    const acts = document.createElement('span');
    acts.className = 'bk-acts';
    acts.innerHTML = '<button type="button" class="mg-btn quiet small bk-star" data-fav="' + esc(sec.dataset.id) + '" aria-haspopup="menu"></button>' +
      (sec.parentElement === bookEl ? '<button type="button" class="mg-btn quiet small" data-menu="' + esc(sec.dataset.id) + '" aria-haspopup="menu" title="Original page, export">' + ic('more') + '</button>' : '');
    if (acts.lastChild.dataset.menu) acts.lastChild.setAttribute('aria-label', 'More for ' + titleOf(cur.B, sec.dataset.id));
    h.appendChild(acts);
  });
  drawStars();
}

function drawStars() {
  bookEl.querySelectorAll('[data-fav]').forEach((b) => {
    const f = favOf(cur.B, b.dataset.fav), t = titleOf(cur.B, b.dataset.fav);
    b.setAttribute('aria-pressed', String(!!f));
    b.classList.toggle('on', !!f);
    b.title = f === 'always' ? 'Favourite' : f === 'session' ? 'Favourite this session' : 'Favourite…';
    b.setAttribute('aria-label', (f ? b.title + ': ' : 'Favourite ') + t);
    // The word says which kind, not the colour alone.
    b.innerHTML = ic('star') + (f === 'session' ? '<span class="bk-sess">session</span>' : '');
  });
}

function drawNav() {
  const i = flat.findIndex((x) => x.B === cur.B && x.p.id === cur.id);
  const prev = flat[i - 1], next = flat[i + 1];
  const btn = (x, label, icon, withTitle) => x
    ? '<button type="button" class="mg-btn quiet' + (withTitle ? '' : ' small') + '" data-go="' + esc(at(x.B, x.p.id)) + '" title="' + esc(label + ': ' + x.p.title) + '">' +
      (icon === 'prev' ? ic('prev') : '') + '<span>' + esc(withTitle ? x.p.title : label) + '</span>' + (icon === 'next' ? ic('next') : '') + '</button>'
    : '<span></span>';
  const p = cur.B.byId.get(cur.id);
  const crumbs = [];
  for (let a = p && p.parent; a; a = cur.B.byId.get(a).parent) crumbs.unshift(cur.B.byId.get(a));
  $('navTop').innerHTML = '<ol class="bk-crumbs">' +
    (combined ? '<li>' + ic('kind-book') + esc(cur.B.title) + '</li>' : '') +
    crumbs.map((c) => '<li><button type="button" class="bk-link" data-go="' + esc(at(cur.B, c.id)) + '">' + esc(c.title) + '</button></li>').join('') +
    '<li aria-current="page">' + esc(p ? p.title : '') + '</li></ol>' +
    '<span class="bk-pn">' + btn(prev, 'previous', 'prev') + btn(next, 'next', 'next') + '</span>';
  $('navBottom').innerHTML = btn(prev, 'previous', 'prev', true) + btn(next, 'next', 'next', true);
}

// go shows a page, or the page holding a section or block, scrolled to it.
// query: the words of a search to mark there.
function go(B, id, { flash = false, query = '' } = {}) {
  const pid = B && B.doc && pageOf(B.doc, id);
  if (!pid) return;
  if (!cur || cur.B !== B || cur.id !== pid) {
    cur = { B, id: pid };
    openBranch(B, pid);
    draw();
  }
  remember(id);
  if (narrow()) side('');
  const el = id === pid ? null : shown(id);
  if (!el) { pagesEl.scrollTop = 0; return; }
  const mark = query ? highlight(el, query) : null;
  (mark || el).scrollIntoView({ block: mark ? 'center' : 'start' });
  if (flash) {
    el.classList.remove('bk-flash');
    void el.offsetWidth;
    el.classList.add('bk-flash');
  }
}

function remember(id) {
  save(KEEP, at(cur.B, cur.id));
  try { history.replaceState(null, '', '#' + encodeURIComponent(combined ? at(cur.B, id) : id)); } catch (e) {}
}

function step(d) {
  const i = flat.findIndex((x) => x.B === cur.B && x.p.id === cur.id);
  const n = flat[i + d];
  if (n) go(n.B, n.p.id);
}

// ---- contents (left) ---------------------------------------------------------------

function openBranch(B, id) {
  for (let a = B.byId.get(id).parent; a; a = B.byId.get(a).parent) B.open.add(a);
  B.open.add('');   // the book itself, in the combined view
  save('mg-book-open:' + B.src, Array.from(B.open));
}

function drawToc() {
  const item = (B, p) => {
    const kids = B.kids.get(p.id) || [];
    const open = kids.length > 0 && B.open.has(p.id);
    return '<li class="d' + Math.min(p.depth, 2) + '"><div class="row">' + twisty(B, p.id, p.title, kids.length, open) +
      '<button type="button" class="item" data-go="' + esc(at(B, p.id)) + '"' + (cur.B === B && cur.id === p.id ? ' aria-current="page"' : '') + '>' + esc(p.title) + '</button></div>' +
      (open ? '<ul>' + kids.map((k) => item(B, k)).join('') + '</ul>' : '') + '</li>';
  };
  const tree = (B) => '<ul>' + (B.kids.get('') || []).map((p) => item(B, p)).join('') + '</ul>';
  $('tocList').innerHTML = !combined ? tree(books[0]) : '<ul class="bk-books">' + books.map((B) => {
    const open = B.open.has('');
    return '<li><div class="row">' + twisty(B, '', B.title, 1, open) +
      '<button type="button" class="item book" data-go="' + esc(at(B, B.pages[0].id)) + '">' + ic('kind-book') + esc(B.title) + '</button></div>' + (open ? tree(B) : '') + '</li>';
  }).join('') + '</ul>';
  const c = $('tocList').querySelector('[aria-current]');
  if (c) c.scrollIntoView({ block: 'nearest' });
}
const twisty = (B, id, title, n, open) => n
  ? '<button type="button" class="tw" data-tw="' + esc(at(B, id)) + '" aria-expanded="' + open + '" aria-label="' + (open ? 'Close ' : 'Open ') + esc(title) + '">' + (open ? '▾' : '▸') + '</button>'
  : '<span class="tw"></span>';

$('tocList').addEventListener('click', (e) => {
  const tw = e.target.closest('[data-tw]');
  if (tw) {
    const { B, id } = fromAt(tw.dataset.tw);
    if (B.open.has(id)) B.open.delete(id); else B.open.add(id);
    save('mg-book-open:' + B.src, Array.from(B.open));
    drawToc();
    const again = $('tocList').querySelector('[data-tw="' + CSS.escape(tw.dataset.tw) + '"]');
    if (again) again.focus();
  }
});

// ---- favourites (right) ------------------------------------------------------------

function drawFavs() {
  const group = (kind, label, empty) => {
    const rows = books.map((B) => ({ B, ids: favIds(B, kind) })).filter((r) => r.ids.length);
    return '<section class="bk-fgroup"><div class="bk-fhead"><h2>' + label + '</h2>' +
      (kind === 'session' && rows.length ? '<button type="button" class="mg-btn quiet small" id="clearSession" title="Remove every favourite of this session (undo is offered)">' + ic('close') + '<span>clear</span></button>' : '') + '</div>' +
      (rows.length ? rows.map(({ B, ids }) => (combined ? '<h3 class="bk-fbook">' + ic('kind-book') + esc(B.title) + '</h3>' : '') + '<ul>' + ids.map((id) => {
        const page = pageOf(B.doc, id);
        return '<li><button type="button" class="item" data-go="' + esc(at(B, id)) + '"' + (cur.B === B && cur.id === page ? ' aria-current="true"' : '') + '>' +
          '<span class="t">' + esc(titleOf(B, id)) + '</span>' + (page !== id ? '<span class="where">' + esc(titleOf(B, page)) + '</span>' : '') + '</button></li>';
      }).join('') + '</ul>').join('') : '<p class="bk-empty">' + empty + '</p>') + '</section>';
  };
  $('favList').innerHTML = group('always', 'always', 'None yet. ' + ic('star') + ' on a heading, then <b>favourite</b>: major rules, useful tables.') +
    group('session', 'this session', 'None yet. ' + ic('star') + ' then <b>favourite this session</b>: the next monster.');
}

function clearSession() {
  const gone = [];
  books.forEach((B) => favIds(B, 'session').forEach((id) => gone.push([B, id])));
  gone.forEach(([B, id]) => setEntry(B, 'fav:' + id, null));
  notice({
    text: 'Cleared ' + gone.length + (gone.length === 1 ? ' favourite' : ' favourites') + ' of this session.', icon: 'star',
    action: { label: 'undo', icon: 'reset', run: () => gone.forEach(([B, id]) => setEntry(B, 'fav:' + id, 'session')) }
  });
}

$('favList').addEventListener('click', (e) => { if (e.target.closest('#clearSession')) clearSession(); });

function starMenu(btn, B, id) {
  const f = favOf(B, id);
  popMenu(btn, [
    ...(f !== 'always' ? [{ label: 'favourite', icon: 'star', run: () => setEntry(B, 'fav:' + id, 'always') }] : []),
    ...(f !== 'session' ? [{ label: 'favourite this session', icon: 'star', run: () => setEntry(B, 'fav:' + id, 'session') }] : []),
    ...(f ? [{ label: 'remove', icon: 'close', run: () => setEntry(B, 'fav:' + id, null) }] : [])
  ], { label: 'Favourite ' + titleOf(B, id) });
}

// ---- narrow screens: both sides slide in --------------------------------------------

function side(which) {
  for (const [el, btn] of [['toc', 'tocBtn'], ['favs', 'favsBtn']]) {
    $(el).classList.toggle('open', which === el);
    $(btn).setAttribute('aria-pressed', String(which === el));
  }
  $('sideBack').hidden = !which;
  if (which) {
    const f = $(which).querySelector('[aria-current]') || $(which).querySelector('button.item, .bk-close');
    if (f) f.focus();
  }
}
document.addEventListener('click', (e) => {
  const s = e.target.closest('[data-side]');
  if (s) side(s.dataset.side && !$(s.dataset.side).classList.contains('open') ? s.dataset.side : '');
});
$('sideBack').onclick = () => side('');

// Every "go to" button: contents, favourites, previous and next, the breadcrumb.
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-go]');
  if (!b || !(b.closest('.bk-side') || b.closest('.bk-nav') || b.closest('.bk-sub'))) return;
  const { B, id } = fromAt(b.dataset.go);
  go(B, id, { flash: !!b.closest('#favs') && pageOf(B.doc, id) !== id });
});

// ---- the page's own clicks: stars, menus, links, notes -------------------------------

bookEl.addEventListener('click', (e) => {
  const fav = e.target.closest('[data-fav]');
  if (fav) { starMenu(fav, cur.B, fav.dataset.fav); return; }
  const menu = e.target.closest('[data-menu]');
  if (menu) { pageMenu(menu, cur.B, menu.dataset.menu); return; }
  const a = e.target.closest('a[href^="#"]');
  if (a) { e.preventDefault(); go(cur.B, decodeURIComponent(a.getAttribute('href').slice(1))); return; }
  if (String(getSelection())) return;   // selecting words, not tapping
  const noted = e.target.closest('.bk-noted');
  if (noted) { showPop(noted, true); return; }
  const block = blockAt(e.target);
  if (block && pending.key !== 'note:' + block.dataset.id) showNoteAdd({ key: 'note:' + block.dataset.id, rect: block.getBoundingClientRect() });
  else hideNoteAdd();
});

function pageMenu(btn, B, id) {
  const sec = B.doc.getElementById(id);
  const page = parseInt((sec.closest('[data-page]') || sec).getAttribute('data-page'), 10);
  // An added section's data-page is a page of another PDF, not of source.pdf.
  const original = B.hasSource && !sec.closest('section.added');
  popMenu(btn, [
    ...(original ? [{ label: 'original page' + (page ? ' (' + page + ')' : ''), icon: 'kind-pdf', disabled: !page, run: () => originalPage(B, page) }, '-'] : []),
    { label: 'download this page', icon: 'export', run: () => download([{ doc: B.doc, ids: [id], resolveImg: B.resolveImg, layout: B.layout }], titleOf(B, id)) },
    ...(isHost ? [{ label: 'add this page to campaign', icon: 'add', run: () => addToCampaign(B, [{ doc: B.doc, ids: [id], resolveImg: B.resolveImg, layout: B.layout }], titleOf(B, id)) }] : [])
  ], { label: 'More for ' + titleOf(B, id) });
}

function originalPage(B, n) {
  window.open('/_mg/viewer/pdf.html?src=' + enc(B.src + '/source.pdf') + '#page=' + n, '_blank', 'noopener');
}

// ---- notes ------------------------------------------------------------------------------

// The block a note goes on: a section's own child (paragraph, heading, list,
// table, picture, box), whatever was tapped inside it.
function blockAt(node) {
  let el = node && (node.nodeType === 1 ? node : node.parentElement);
  el = el && el.closest('[data-id]');
  while (el && el.parentElement && el.parentElement.tagName !== 'SECTION') el = el.parentElement.closest('[data-id]');
  if (!el || !bookEl.contains(el) || el.tagName === 'SECTION' || el.closest('.bk-acts')) return null;
  return el;
}

// Where a point falls in a block's text, as blockText counts it (the stars
// and menus drawn into headings aren't the book's text).
function offsetIn(block, node, off) {
  const r = document.createRange();
  r.setStart(block, 0);
  r.setEnd(node, off);
  const f = r.cloneContents();
  f.querySelectorAll('.bk-acts').forEach((x) => x.remove());
  return f.textContent.length;
}

let pending = {};   // the note "add note" would make: { key }
function showNoteAdd({ key, rect }) {
  pending = { key };
  const b = $('noteAdd'), p = pagesEl.getBoundingClientRect();
  b.hidden = false;
  b.style.top = Math.min(Math.max(p.top + 4, rect.top - b.offsetHeight - 6 < p.top ? rect.bottom + 6 : rect.top - b.offsetHeight - 6), innerHeight - b.offsetHeight - 4) + 'px';
  b.style.left = Math.max(4, Math.min(innerWidth - b.offsetWidth - 6, rect.right - b.offsetWidth)) + 'px';
}
function hideNoteAdd() { $('noteAdd').hidden = true; pending = {}; }
pagesEl.addEventListener('scroll', () => { hideNoteAdd(); if (!pop.pinned) hidePop(); }, { passive: true });
$('noteAdd').addEventListener('mousedown', (e) => e.preventDefault());   // keeps the selection
$('noteAdd').onclick = () => { const k = pending.key; if (k) editNote(cur.B, k); };

// Words selected inside one block offer a note on them.
let selTimer = 0;
document.addEventListener('selectionchange', () => {
  clearTimeout(selTimer);
  selTimer = setTimeout(() => {
    const s = getSelection();
    if (!cur || !s.rangeCount || s.isCollapsed) { if (pending.sel) hideNoteAdd(); return; }
    const r = s.getRangeAt(0);
    const block = blockAt(r.startContainer);
    if (!block) return;
    const start = offsetIn(block, r.startContainer, r.startOffset);
    const end = block.contains(r.endContainer) ? offsetIn(block, r.endContainer, r.endOffset) : blockText(block).length;
    if (end <= start || !blockText(block).slice(start, end).trim()) return;
    showNoteAdd({ key: 'note:' + block.dataset.id + '@' + start + '-' + end, rect: r.getBoundingClientRect() });
    pending.sel = true;
  }, 250);
});

const NOTE = /^note:([^@]+)(?:@(\d+)-(\d+))?$/;
// The words a note is on (from the book, not the page drawn).
function notedText(B, key) {
  const m = NOTE.exec(key);
  const el = m && B.doc.getElementById(m[1]);
  let t = el ? blockText(el) : '';
  if (m && m[2] !== undefined && +m[2] < +m[3] && +m[3] <= t.length) t = t.slice(+m[2], +m[3]);
  t = t.replace(/\s+/g, ' ').trim();
  return t.length > 80 ? t.slice(0, 80) + '…' : t;
}

async function editNote(B, key) {
  hideNoteAdd();
  hidePop();
  const what = notedText(B, key);
  const v = await formOverlay({
    title: 'Note', icon: 'note',
    fields: [{ name: 'text', label: what ? 'On "' + what + '"' : 'Note', hint: 'empty removes it', value: B.state[key] || '', multiline: true, max: 10000 }]
  });
  if (!v) return;
  setEntry(B, key, v.text.trim() ? v.text : null);
  getSelection().removeAllRanges();
}

function deleteNote(B, key) {
  const was = B.state[key];
  setEntry(B, key, null);
  notice({ text: 'Note deleted.', icon: 'note', action: { label: 'undo', icon: 'reset', run: () => setEntry(B, key, was) } });
}

// The note popover: shown on hover or focus, kept open (with edit and delete) on a click, a tap or Enter.
let pop = {};
function showPop(el, pinned) {
  if (pop.pinned && !pinned) return;
  const keys = [];
  for (let n = el; n && bookEl.contains(n); n = n.parentElement.closest('.bk-noted')) {
    (n.getAttribute('data-note') || '').split(' ').forEach((k) => { if (k && cur.B.state[k] && !keys.includes(k)) keys.push(k); });
  }
  if (!keys.length) return;
  pop = { el, pinned };
  const box = $('notePop');
  box.innerHTML = keys.map((k) => '<div class="n"><p class="txt"></p>' + (pinned
    ? '<div class="acts"><button type="button" class="mg-btn quiet small" data-edit="' + esc(k) + '">' + ic('edit') + '<span>edit</span></button>' +
      '<button type="button" class="mg-btn quiet small" data-del="' + esc(k) + '">' + ic('delete') + '<span>delete</span></button></div>' : '') + '</div>').join('');
  box.querySelectorAll('.txt').forEach((p, i) => { p.textContent = cur.B.state[keys[i]]; });
  box.classList.toggle('pinned', pinned);
  box.hidden = false;
  const r = el.getClientRects()[0] || el.getBoundingClientRect();
  const h = box.offsetHeight, w = box.offsetWidth;
  box.style.top = (r.bottom + 6 + h <= innerHeight ? r.bottom + 6 : Math.max(4, r.top - h - 6)) + 'px';
  box.style.left = Math.max(4, Math.min(innerWidth - w - 4, r.left)) + 'px';
  if (pinned && el.matches(':focus')) { const b = box.querySelector('button'); if (b) b.focus(); }
}
function hidePop(back) {
  if ($('notePop').hidden) return;
  $('notePop').hidden = true;
  if (back && pop.el && pop.el.isConnected) pop.el.focus();
  pop = {};
}
bookEl.addEventListener('mouseover', (e) => { const n = e.target.closest('.bk-noted'); if (n) showPop(n, false); });
bookEl.addEventListener('mouseout', (e) => {
  if (pop.pinned || !pop.el) return;
  const to = e.relatedTarget;
  if (!(to && (to.closest('#notePop') || (to.closest('.bk-noted') && pop.el.contains(to))))) hidePop();
});
$('notePop').addEventListener('mouseleave', () => { if (!pop.pinned) hidePop(); });
bookEl.addEventListener('focusin', (e) => { if (e.target.matches('.bk-noted')) showPop(e.target, false); });
bookEl.addEventListener('focusout', (e) => { if (!pop.pinned && e.target === pop.el && !(e.relatedTarget && e.relatedTarget.closest('#notePop'))) hidePop(); });
bookEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('.bk-noted')) { e.preventDefault(); showPop(e.target, true); }
});
$('notePop').addEventListener('click', (e) => {
  const ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-del]');
  if (ed) editNote(cur.B, ed.dataset.edit);
  else if (del) { hidePop(); deleteNote(cur.B, del.dataset.del); }
});
// A click anywhere else closes a kept-open note.
document.addEventListener('mousedown', (e) => {
  if (pop.pinned && !e.target.closest('#notePop') && !e.target.closest('.bk-noted')) hidePop();
});

// notes in the toolbar: every note, in book order.
function notesList() {
  const rows = [];
  books.forEach((B) => {
    const all = notesOf(B), order = new Map();
    Array.from(B.doc.querySelectorAll('[id]')).forEach((el, i) => order.set(el.id, i));
    const keyed = Object.keys(all).map((k) => { const m = NOTE.exec(k); return m && order.has(m[1]) ? { k, id: m[1], o: order.get(m[1]), s: +(m[2] || 0) } : null; }).filter(Boolean);
    keyed.sort((a, b) => a.o - b.o || a.s - b.s);
    keyed.forEach((x) => rows.push({ B, key: x.k, id: x.id }));
  });
  const body = document.createElement('div');
  body.className = 'bk-notes';
  body.innerHTML = rows.length ? '<ul>' + rows.map((r) => {
    const page = pageOf(r.B.doc, r.id);
    return '<li><button type="button" class="item" data-go="' + esc(at(r.B, r.id)) + '"><span class="where">' + esc((combined ? r.B.title + ' › ' : '') + titleOf(r.B, page)) + '</span>' +
      '<span class="q"></span><span class="txt"></span></button></li>';
  }).join('') + '</ul>' : '<p class="bk-empty">No notes yet. Select some words, or tap a paragraph, a heading, a list, a table or a picture, then ' + ic('note') + ' <b>add note</b>.</p>';
  body.querySelectorAll('.q').forEach((q, i) => { const t = notedText(rows[i].B, rows[i].key); q.textContent = t ? '"' + t + '"' : ''; });
  body.querySelectorAll('.txt').forEach((t, i) => { t.textContent = rows[i].B.state[rows[i].key]; });
  overlay({
    title: 'Notes', icon: 'note', body,
    onOpen: (d) => body.addEventListener('click', (e) => {
      const b = e.target.closest('[data-go]');
      if (!b) return;
      d.close();
      const { B, id } = fromAt(b.dataset.go);
      go(B, id, { flash: true });
    })
  });
}
$('notesBtn').onclick = notesList;

// ---- layout -------------------------------------------------------------------------------

$('layoutBtn').onclick = () => {
  const B = cur.B, suggested = layoutOf(B.doc, cur.id);
  const set = (l) => { B.layout = l; save('mg-book-layout:' + B.src, l || null); draw(true); };
  popMenu($('layoutBtn'), [
    { label: 'as suggested (here: ' + LAYOUT_NAME[suggested] + ')', icon: B.layout ? 'reset' : 'check', run: () => set('') },
    '-',
    ...['one', 'two', 'cards'].map((l) => ({ label: LAYOUT_NAME[l], icon: B.layout === l ? 'check' : 'layout-' + l, run: () => set(l) }))
  ], { above: true, label: 'Layout' + (combined ? ' of ' + B.title : '') });
};

// ---- search --------------------------------------------------------------------------

let findTimer = 0;
function openFind() {
  $('find').hidden = false;
  $('findInput').focus();
  $('findInput').select();
  if ($('findInput').value.trim()) $('results').hidden = false;
}
function closeFind() {
  $('find').hidden = true;
  $('results').hidden = true;
  pagesEl.focus();
}
function runFind() {
  const q = $('findInput').value;
  const res = q.trim().length < 2 ? null : books.reduce((all, B) => all.concat(search(B.doc, q, notesByBlock(B)).map((r) => Object.assign(r, { B }))), []);
  const box = $('results');
  if (!res) { box.hidden = true; box.textContent = ''; $('findCount').textContent = ''; return; }
  $('findCount').textContent = res.length ? res.length + (res.length === 1 ? ' result' : ' results') : 'no matches';
  // shortcut: shows the first 100 results (book by book), enough to refine the search; page them if books need it.
  box.innerHTML = res.slice(0, 100).map((r) => '<button type="button" class="bk-hit" role="listitem" data-go="' + esc(at(r.B, r.blockId || r.sectionId)) + '">' +
    '<span class="where">' + (combined ? ic('kind-book') : '') + esc((combined ? [r.B.title] : []).concat(r.path, [r.title]).join(' › ')) + '</span>' +
    '<span class="snip">' + r.snippet + '</span></button>').join('');   // snippets come escaped, with <mark>
  box.hidden = !res.length;
}
$('findInput').addEventListener('input', () => { clearTimeout(findTimer); findTimer = setTimeout(runFind, 200); });
$('findInput').addEventListener('focus', () => { if ($('results').firstChild && $('findInput').value.trim()) $('results').hidden = false; });
$('find').addEventListener('submit', (e) => {
  e.preventDefault();
  clearTimeout(findTimer);
  runFind();
  const first = $('results').querySelector('[data-go]');
  if (first) first.click();
});
$('findClose').onclick = closeFind;
$('findBtn').onclick = () => ($('find').hidden ? openFind() : closeFind());
$('results').addEventListener('click', (e) => {
  const b = e.target.closest('[data-go]');
  if (!b) return;
  $('results').querySelectorAll('[aria-current]').forEach((x) => x.removeAttribute('aria-current'));
  b.setAttribute('aria-current', 'true');
  const { B, id } = fromAt(b.dataset.go);
  go(B, id, { flash: true, query: $('findInput').value });
  if (innerWidth <= 560) $('results').hidden = true;
});

// ---- export -----------------------------------------------------------------------------

const favParts = (kind) => books.map((B) => ({ doc: B.doc, ids: favIds(B, kind), resolveImg: B.resolveImg, layout: B.layout })).filter((p) => p.ids.length);
const favTitle = (what) => (combined ? 'Favourites' : cur.B.title + ': favourites') + what;

$('exportBtn').onclick = () => {
  const B = cur.B, page = [{ doc: B.doc, ids: [cur.id], resolveImg: B.resolveImg, layout: B.layout }], pt = titleOf(B, cur.id);
  const always = favParts('always'), session = favParts('session');
  popMenu($('exportBtn'), [
    { label: 'download this page', icon: 'export', run: () => download(page, pt) },
    { label: 'download favourites', icon: 'star', disabled: !always.length, run: () => download(always, favTitle('')) },
    { label: 'download this session\'s favourites', icon: 'star', disabled: !session.length, run: () => download(session, favTitle(', this session')) },
    ...(isHost ? ['-',
      { label: 'add this page to campaign', icon: 'add', run: () => addToCampaign(B, page, pt) },
      { label: 'add favourites to campaign', icon: 'add', disabled: !always.length, run: () => addToCampaign(B, always, favTitle('')) },
      { label: 'add this session\'s favourites to campaign', icon: 'add', disabled: !session.length, run: () => addToCampaign(B, session, favTitle(', this session')) }] : [])
  ], { above: true, label: 'Export' });
};

const fileStem = (title) => (title.replace(/[\\/:*?"<>|#%]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'section');
const make = (parts, title) => exportPages(parts, { title, lang: parts.length === 1 ? parts[0].doc.documentElement.getAttribute('lang') || '' : '' });

const download = attempt(async (parts, title) => {
  toast('Making ' + title + '…');
  const html = await make(parts, title);
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileStem(title) + '.html';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast('Downloaded ' + a.download);
});

// add to campaign: a players' page made of these pages, then who sees it.
const addToCampaign = attempt(async (B, parts, title) => {
  const base = '/api/admin/sessions/' + enc(B.cfg.session);
  const s = await api('GET', base);
  const taken = new Set((s.files.shared || []).map((f) => f.name.toLowerCase()));
  let name = fileStem(title) + '.html';
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = fileStem(title) + '-' + i + '.html';
  const players = s.players || [];
  const form = document.createElement('form');
  form.className = 'mg-dialog-body';
  form.style.padding = '0';
  form.innerHTML = '<label class="mg-field"><span>File name <span class="hint">a players\' page in ' + esc(s.name) + '</span></span>' +
      '<input class="mg-input" name="name" maxlength="190" required value="' + esc(name) + '"></label>' +
    '<fieldset class="mg-choice"><legend>Shown to <span class="hint">the referee always sees it</span></legend>' +
      '<label><input type="radio" name="audience" value="" checked><span>every player</span></label>' +
      '<label><input type="radio" name="audience" value="only"><span>only these players</span></label>' +
      (players.length ? players.map((p) => '<label class="mg-field check bk-p"><input type="checkbox" name="allowed" value="' + esc(p.id) + '" disabled><span>' + ic('player') + esc(p.name) + '</span></label>').join('')
        : '<p class="mg-muted">No players in the party yet.</p>') +
    '</fieldset><button type="submit" hidden></button>';
  form.addEventListener('change', () => {
    const only = !!form.querySelector('[name=audience][value=only]:checked');
    form.querySelectorAll('[name=allowed]').forEach((i) => { i.disabled = !only; });
  });
  let chosen = null;
  form.addEventListener('submit', (e) => { e.preventDefault(); form.closest('dialog').querySelector('.mg-dialog-foot .primary').click(); });
  const v = await overlay({
    title: 'Add to campaign', icon: 'add', body: form,
    actions: [{ label: 'cancel', value: null, kind: 'quiet', icon: 'close' }, { label: 'add to campaign', value: 'add', kind: 'primary', icon: 'add' }],
    canClose: (val) => {
      if (val !== 'add') return true;
      if (!form.reportValidity()) return false;
      chosen = {
        name: form.elements.name.value.trim(),
        audience: form.querySelector('[name=audience]:checked').value,
        allowed: Array.from(form.querySelectorAll('[name=allowed]:checked')).map((i) => i.value)
      };
      return true;
    }
  });
  if (v !== 'add' || !chosen) return;
  if (!/\.html?$/i.test(chosen.name)) chosen.name += '.html';
  toast('Making ' + title + '…');
  const fd = new FormData();
  fd.append('scope', 'shared');
  fd.append('files', new File([await make(parts, title)], chosen.name, { type: 'text/html' }), chosen.name);
  const r = await api('POST', base + '/files', fd);
  if (r.errors && r.errors.length) throw new Error(r.errors[0]);
  const saved = (r.saved || [])[0] || chosen.name;
  if (chosen.audience === 'only') {
    await api('PUT', base + '/files/shared/' + enc(saved) + '/meta', { audience: 'only', allowed: chosen.allowed });
  }
  const who = chosen.audience === 'only'
    ? 'only ' + (chosen.allowed.map((id) => (players.find((p) => p.id === id) || { name: id }).name).join(', ') || 'you')
    : 'every player';
  toast('Added ' + saved + ' for ' + who + ((r.hidden || []).length ? ': hidden, because the session is live. Reveal it from its row when ready.' : '.'));
});

// ---- sync --------------------------------------------------------------------------------

// The combined view shows its least happy connection.
function setStatus() {
  const rank = ['live', 'connecting', 'offline', 'closed'];
  const s = books.reduce((w, B) => (rank.indexOf(B.status) > rank.indexOf(w) ? B.status : w), 'live');
  if (!standalone) {
    try { window.parent.postMessage({ mg: 'status', status: s }, location.origin); } catch (e) {}
    return;
  }
  const el = $('sync');
  el.hidden = false;
  if (s === 'live') {
    el.className = 'vsync mg-live';
    el.textContent = 'LIVE';
    el.title = 'Notes and favourites are saved and synced live';
  } else {
    el.className = 'vsync mg-state ' + (s === 'connecting' ? 'warn' : 'err');
    el.textContent = s;
    el.title = { connecting: 'Connecting…', offline: 'Offline: changes will sync when back', closed: 'This book was closed by the referee' }[s] || s;
  }
}

function connect(B) {
  let q = 'session=' + enc(B.cfg.session) + '&scope=' + enc(B.cfg.scope) + '&file=' + enc(B.cfg.file);
  if (player) q += '&player=' + enc(player);
  B.sync = window.createSync({
    query: q,
    accept: (key) => key.startsWith('note:') || key.startsWith('fav:'),
    read: (key) => (key in B.state ? B.state[key] : null),
    apply: (key, v) => applyRemote(B, key, v),
    onStatus: (s) => { B.status = s; setStatus(); }
  });
}

// ---- keys ------------------------------------------------------------------------------

document.addEventListener('keydown', (e) => {
  if (!cur) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f') { e.preventDefault(); openFind(); return; }
  if (e.key === 'Escape' && !$('find').hidden && (e.target === $('findInput') || !isTyping(e))) { e.preventDefault(); closeFind(); return; }
  if (e.key === 'Escape' && !$('notePop').hidden) { e.preventDefault(); hidePop(true); return; }
  if (e.key === 'Escape' && !$('sideBack').hidden) { e.preventDefault(); side(''); return; }
  if (e.key === 'Escape' && !$('noteAdd').hidden) { hideNoteAdd(); return; }
  if (isTyping(e) || document.querySelector('dialog[open], .mg-menu') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '/') openFind();
  else if (e.key === 'o' && narrow()) side($('toc').classList.contains('open') ? '' : 'toc');
  else if (e.key === 'f' && narrow()) side($('favs').classList.contains('open') ? '' : 'favs');
  else if (e.key === 'ArrowRight' || e.key === 'n' || e.key === 'j') step(1);
  else if (e.key === 'ArrowLeft' || e.key === 'p' || e.key === 'k') step(-1);
  else return;
  e.preventDefault();
});

// ---- open ------------------------------------------------------------------------------

async function read(B) {
  const r = await fetch(B.partUrl('book.html'));
  if (!r.ok) throw new Error(r.status === 404 ? 'This book isn\'t here any more, or isn\'t shown to you.' : 'The server said ' + r.status + '.');
  B.doc = parseBook(await r.text());
  if (B.doc.title) B.title = B.doc.title;
  B.pages = pages(B.doc);
  B.pages.forEach((p) => {
    p.depth = p.parent ? B.byId.get(p.parent).depth + 1 : 0;
    B.byId.set(p.id, p);
    if (!B.kids.has(p.parent)) B.kids.set(p.parent, []);
    B.kids.get(p.parent).push(p);
  });
  const walk = (list) => list.forEach((n) => { B.titles.set(n.id, n.title); B.order.push(n.id); walk(n.children); });
  walk(outline(B.doc));
  if (!B.pages.length) throw new Error('This book has no sections to show.');
}

async function main() {
  const names = books.map((B) => B.cfg.file);
  $('name').textContent = combined ? 'combined view' : names[0];
  document.title = (combined ? 'Combined view' : names[0]) + ' · MotherGoose';
  if (combined) $('nameIcon').setAttribute('href', '/_mg/icons.svg#combined');
  const read1 = await Promise.all(books.map((B) => read(B).then(() => '', (e) => B.cfg.file + ': ' + e.message)));
  const errs = read1.filter(Boolean);
  books = books.filter((B, i) => !read1[i]);
  if (!books.length) { fail('Couldn\'t open ' + (combined ? 'these books' : 'this book') + ': ' + errs.join(' ')); return; }
  errs.forEach((m) => toast('Couldn\'t open ' + m, true));
  if (!combined) { $('name').textContent = books[0].title; document.title = books[0].title + ' · MotherGoose'; }
  flat = books.reduce((all, B) => all.concat(B.pages.map((p) => ({ B, p }))), []);
  books.forEach((B) => {
    connect(B);
    // Original page needs the PDF kept in the book.
    fetch(B.partUrl('source.pdf'), { method: 'HEAD' }).then((x) => { B.hasSource = x.ok; }).catch(() => {});
  });
  // Only the referee adds to a campaign.
  fetch('/api/info').then((x) => { isHost = x.ok; }).catch(() => {});

  // Where to start: the address, then this device's last place, then the beginning.
  let start = '';
  try { start = decodeURIComponent(location.hash.slice(1)); } catch (e) {}
  if (!combined && start) start = '0:' + start;
  const saved = load(KEEP, '');
  const ok = (s) => { if (!s || s.indexOf(':') < 0) return null; const x = fromAt(s); return x.B && pageOf(x.B.doc, x.id) ? x : null; };
  const where = ok(start) || ok(saved) || { B: books[0], id: books[0].pages[0].id };
  go(where.B, where.id, { flash: where.id !== pageOf(where.B.doc, where.id) });
}

if (!books.length || books.some((B) => !B)) fail('This reader only opens books from this MotherGoose server.');
else main().catch((e) => { console.error('[MotherGoose book]', e); fail('Couldn\'t open this book: ' + (e && e.message ? e.message : e)); });
