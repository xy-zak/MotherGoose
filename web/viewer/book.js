// Book reader, for .duck files: a PDF made into a book by Duckling. The
// book's parts are fetched one by one (/s/…/<book>.duck/book.html, its
// pictures as they scroll into view, source.pdf a piece at a time by the PDF
// viewer). One chapter is drawn at a time, so old phones keep up.
//
// Notes and favourites are the book's entries, saved and synced like a
// PDF's fields over /ws/file: "note:<block id>" (text) and "fav:<section id>"
// (true). Notes are only ever shown as text.
import { $, api, attempt, enc, esc, formOverlay, ic, isTyping, overlay, popMenu, toast } from '/_mg/ui.js';
import { parseBook, outline, renderSection, search, exportHTML } from '/_mg/bookview.js';

const params = new URLSearchParams(location.search);
const src = params.get('src') || '';
const player = params.get('player') || '';
const bust = params.get('v') || '';
const pagesEl = $('pages'), bookEl = $('book'), chapNav = $('chapNav');   // chapNav moves into each drawn chapter

function fail(msg) {
  $('error').textContent = msg;
  $('error').hidden = false;
  pagesEl.hidden = true;
}

// Only books served by this MotherGoose: /s/<session>/<scope>/<file>.duck.
const parts = /^\/s\/[^?#]+$/.test(src) ? src.slice(3).split('/') : [];
const cfg = (() => {
  if (parts.length !== 3 || !/\.duck$/i.test(parts[2])) return null;
  try { return { session: decodeURIComponent(parts[0]), scope: decodeURIComponent(parts[1]), file: decodeURIComponent(parts[2]) }; } catch (e) { return null; }
})();
const standalone = window.top === window;
if (standalone) document.body.classList.add('standalone');

const partUrl = (path) => src + '/' + path.split('/').map(enc).join('/') + (bust ? '?v=' + enc(bust) : '');
const resolveImg = (path) => partUrl(path);

let doc = null, toc = [], hasSource = false, isHost = false;
let chapter = '';        // the chapter drawn (a top-level section's id)
let favMode = false;     // drawing the favourites instead of a chapter
let panel = '';          // what the left panel shows: '', 'contents' or 'notes'
const state = {};        // entries: note:<id> and fav:<id>

const notes = () => {
  const out = {};
  for (const k in state) if (k.startsWith('note:') && typeof state[k] === 'string') out[k.slice(5)] = state[k];
  return out;
};
const isFav = (id) => state['fav:' + id] === true;
const favIds = () => toFlat(toc).map((n) => n.id).filter(isFav);   // book order
const toFlat = (list) => list.reduce((a, n) => a.concat([n], toFlat(n.children)), []);
const chapterOf = (id) => { const el = doc.getElementById(id); let s = el && el.closest('section'); while (s && s.parentElement.closest('section')) s = s.parentElement.closest('section'); return s ? s.id : ''; };
const titles = new Map();   // section id -> title, filled once the book is read
const titleOfSection = (id) => titles.get(id) || '';
const shown = (id) => bookEl.querySelector('[data-id="' + CSS.escape(id) + '"]');
const KEEP = 'mg-book:' + src;   // this device's place in the book

// ---- drawing ------------------------------------------------------------------------

function draw() {
  bookEl.textContent = '';
  if (favMode) {
    const favs = favIds();
    const ids = favs.filter((id) => !favs.some((o) => o !== id && doc.getElementById(o).contains(doc.getElementById(id))));
    if (!ids.length) {
      bookEl.innerHTML = '<p class="bk-empty">' + ic('star') + ' No favourites yet. Star a section with ' + ic('star') + ' beside its heading, and it appears here.</p>';
    }
    ids.forEach((id) => { const d = document.createElement('div'); bookEl.appendChild(d); renderSection(d, doc, id, { resolveImg }); });
  } else {
    renderSection(bookEl, doc, chapter, { resolveImg });
  }
  decorate();
  bookEl.appendChild(chapNav);   // at the end of the chapter, in line with its text
  drawChapNav();
  if (panel) drawPanel();
  hideNoteAdd();
}

// Each heading gets a star and a "⋯" menu; blocks with notes get their mark.
function decorate() {
  bookEl.querySelectorAll('section[data-id]').forEach((sec) => {
    const h = sec.firstElementChild;
    if (!h || !/^H[1-6]$/.test(h.tagName)) return;
    const acts = document.createElement('span');
    acts.className = 'bk-acts';
    acts.innerHTML = '<button type="button" class="mg-btn quiet small bk-star" data-fav="' + esc(sec.dataset.id) + '"></button>' +
      '<button type="button" class="mg-btn quiet small" data-menu="' + esc(sec.dataset.id) + '" aria-haspopup="menu" title="Note, original page, export">' + ic('more') + '</button>';
    acts.querySelector('[data-menu]').setAttribute('aria-label', 'More for ' + titleOfSection(sec.dataset.id));
    h.appendChild(acts);
  });
  drawMarks();
}

function drawMarks() {
  bookEl.querySelectorAll('.bk-note').forEach((n) => n.remove());
  bookEl.querySelectorAll('.has-note').forEach((n) => n.classList.remove('has-note'));
  bookEl.querySelectorAll('[data-fav]').forEach((b) => {
    const on = isFav(b.dataset.fav);
    b.setAttribute('aria-pressed', String(on));
    b.title = on ? 'Favourite: tap to unstar' : 'Star as a favourite';
    b.setAttribute('aria-label', (on ? 'Unstar ' : 'Star ') + titleOfSection(b.dataset.fav));
    b.innerHTML = ic('star');
  });
  const all = notes();
  for (const id in all) {
    const el = shown(id);
    if (!el || !all[id]) continue;
    el.classList.add('has-note');
    const n = document.createElement('button');
    n.type = 'button';
    n.className = 'bk-note';
    n.dataset.note = id;
    n.title = 'Edit this note';
    n.innerHTML = ic('note') + '<span></span>';
    n.querySelector('span').textContent = all[id];
    // After a heading's section start, the note goes under the heading.
    el.after(n);
  }
  $('favBtn').classList.toggle('has', favIds().length > 0);
}

function drawChapNav() {
  const nav = chapNav;
  const i = toc.findIndex((c) => c.id === chapter);
  const prev = toc[i - 1], next = toc[i + 1];
  nav.hidden = favMode || (!prev && !next);
  nav.innerHTML = (prev ? '<button type="button" class="mg-btn" data-go="' + esc(prev.id) + '">' + ic('prev') + '<span>' + esc(prev.title) + '</span></button>' : '<span></span>') +
    (next ? '<button type="button" class="mg-btn" data-go="' + esc(next.id) + '"><span>' + esc(next.title) + '</span>' + ic('next') + '</button>' : '');
  $('prev').disabled = favMode || !prev;
  $('next').disabled = favMode || !next;
}

// go shows a section or block: in the favourites when it's there, otherwise
// in its chapter.
function go(id, { flash = false } = {}) {
  if (!doc.getElementById(id)) return;
  if (!(favMode && shown(id))) {
    favMode = false;
    setFavButton();
    const c = chapterOf(id);
    if (c !== chapter || !bookEl.firstChild) { chapter = c; draw(); }
  }
  remember(id);
  const el = shown(id);
  if (!el) return;
  if (el.dataset.id === chapter && !flash) pagesEl.scrollTop = 0;
  else el.scrollIntoView({ block: 'start' });
  if (flash) {
    el.classList.remove('bk-flash');
    void el.offsetWidth;
    el.classList.add('bk-flash');
  }
}

function remember(id) {
  try { localStorage.setItem(KEEP, chapter); } catch (e) {}
  try { history.replaceState(null, '', '#' + encodeURIComponent(id)); } catch (e) {}
}

function step(d) {
  const i = toc.findIndex((c) => c.id === chapter);
  const n = toc[i + d];
  if (n && !favMode) go(n.id);
}

function setFavButton() {
  $('favBtn').setAttribute('aria-pressed', String(favMode));
  $('favBtn').classList.toggle('quiet', !favMode);
}
function toggleFavs() {
  favMode = !favMode;
  setFavButton();
  draw();
  pagesEl.scrollTop = 0;
}

// ---- the left panel: contents (of the chapter, or the favourites), or notes ---------------

function openPanel(what) {
  panel = panel === what ? '' : what;
  const on = !!panel;
  $('outline').hidden = !on;
  $('outlineBack').hidden = !on;
  for (const [b, w] of [['outlineBtn', 'contents'], ['notesBtn', 'notes']]) {
    $(b).setAttribute('aria-pressed', String(panel === w));
    $(b).classList.toggle('quiet', panel !== w);
  }
  if (!on) return;
  drawPanel();
  const cur = $('outlineList').querySelector('[aria-current="true"]') || $('outlineList').querySelector('button');
  if (cur) { cur.focus(); cur.scrollIntoView({ block: 'nearest' }); }
}
function closePanel() { if (panel) openPanel(panel); }

function drawPanel() {
  const list = $('outlineList');
  if (panel === 'notes') {
    $('panelTitle').textContent = 'Notes';
    $('panelIcon').setAttribute('href', '/_mg/icons.svg#note');
    const all = notes();
    // In book order.
    const ids = Array.from(doc.querySelectorAll('[id]')).map((e) => e.id).filter((id) => all[id]);
    list.innerHTML = ids.length ? '<ul class="bk-notes">' + ids.map((id) =>
      '<li><button type="button" class="item" data-go="' + esc(id) + '"><span class="where">' + esc(titleOfSection(doc.getElementById(id).closest('section').id)) + '</span>' +
      '<span class="txt">' + esc(all[id]) + '</span></button></li>').join('') + '</ul>'
      : '<p class="bk-empty">No notes yet. Tap a paragraph, a list, a table or a picture, then ' + ic('note') + ' <b>note</b>.</p>';
    return;
  }
  $('panelTitle').textContent = favMode ? 'Favourites' : 'Contents';
  $('panelIcon').setAttribute('href', '/_mg/icons.svg#' + (favMode ? 'star' : 'outline'));
  const item = (n, deep) => '<li><button type="button" class="item lv' + n.level + '" data-go="' + esc(n.id) + '"' +
    (n.id === chapter && !favMode ? ' aria-current="true"' : '') + '>' + (isFav(n.id) ? ic('star', 'fav') : '') + esc(n.title) + '</button>' +
    (deep && n.children.length ? '<ul>' + n.children.map((c) => item(c, true)).join('') + '</ul>' : '') + '</li>';
  if (favMode) {
    const favs = new Set(favIds());
    const top = toFlat(toc).filter((n) => favs.has(n.id) && !Array.from(favs).some((o) => o !== n.id && doc.getElementById(o).contains(doc.getElementById(n.id))));
    list.innerHTML = top.length ? '<ul>' + top.map((n) => item(n, true)).join('') + '</ul>' : '<p class="bk-empty">No favourites yet.</p>';
  } else {
    // Every chapter, and what's in the one being read.
    list.innerHTML = '<ul>' + toc.map((c) => item(c, c.id === chapter)).join('') + '</ul>';
  }
}

$('outlineList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-go]');
  if (!b) return;
  go(b.dataset.go, { flash: panel === 'notes' });
  if (innerWidth <= 900) closePanel();
});
$('outlineBtn').onclick = () => openPanel('contents');
$('notesBtn').onclick = () => openPanel('notes');
$('outlineClose').onclick = closePanel;
$('outlineBack').onclick = closePanel;
$('favBtn').onclick = toggleFavs;
$('prev').onclick = () => step(-1);
$('next').onclick = () => step(1);
chapNav.addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) { e.stopPropagation(); go(b.dataset.go); } });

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
  const res = q.trim().length < 2 ? null : search(doc, q, notes());
  const box = $('results');
  if (!res) { box.hidden = true; box.textContent = ''; $('findCount').textContent = ''; return; }
  $('findCount').textContent = res.length ? res.length + (res.length === 1 ? ' result' : ' results') : 'no matches';
  // shortcut: shows the first 100 results, enough to refine the search; page them if books need it.
  box.innerHTML = res.slice(0, 100).map((r) => '<button type="button" class="bk-hit" role="listitem" data-go="' + esc(r.blockId || r.sectionId) + '" data-sec="' + esc(r.sectionId) + '">' +
    '<span class="where">' + esc(r.path.concat([r.title]).join(' › ')) + '</span>' +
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
  go(doc.getElementById(b.dataset.go) ? b.dataset.go : b.dataset.sec, { flash: true });
  if (innerWidth <= 560) $('results').hidden = true;
});

// ---- notes ------------------------------------------------------------------------------

// A tap on a block (paragraph, list, table, picture, box) offers a note on it.
let noteFor = '';
function blockAt(target) {
  let el = target.closest('[data-id]');
  // A paragraph inside a box: the note goes on the box, the block search reads.
  while (el && el.parentElement && el.parentElement.tagName !== 'SECTION') el = el.parentElement.closest('[data-id]');
  if (!el || !bookEl.contains(el) || el.tagName === 'SECTION' || /^H[1-6]$/.test(el.tagName)) return null;
  return el;
}
function showNoteAdd(el) {
  noteFor = el.dataset.id;
  const b = $('noteAdd');
  const r = el.getBoundingClientRect(), p = pagesEl.getBoundingClientRect();
  b.hidden = false;
  b.querySelector('.lbl').textContent = notes()[noteFor] ? 'edit note' : 'note';
  b.style.top = Math.max(p.top + 4, r.top) + 'px';
  b.style.left = Math.min(innerWidth - b.offsetWidth - 6, r.right - b.offsetWidth) + 'px';
}
function hideNoteAdd() { $('noteAdd').hidden = true; noteFor = ''; }
pagesEl.addEventListener('scroll', hideNoteAdd, { passive: true });
$('noteAdd').onclick = () => editNote(noteFor);

async function editNote(id) {
  if (!id) return;
  hideNoteAdd();
  const el = doc.getElementById(id);
  const what = el ? (el.textContent || '').trim().slice(0, 60) : '';
  const v = await formOverlay({
    title: 'Note', icon: 'note',
    fields: [{ name: 'text', label: what ? 'On "' + what + (what.length >= 60 ? '…' : '') + '"' : 'Note', hint: 'empty removes it', value: notes()[id] || '', multiline: true, max: 10000 }]
  });
  if (!v) return;
  setEntry('note:' + id, v.text.trim() ? v.text : null);
}

bookEl.addEventListener('click', (e) => {
  const fav = e.target.closest('[data-fav]');
  if (fav) { setEntry('fav:' + fav.dataset.fav, isFav(fav.dataset.fav) ? null : true); return; }
  const menu = e.target.closest('[data-menu]');
  if (menu) { sectionMenu(menu, menu.dataset.menu); return; }
  const note = e.target.closest('[data-note]');
  if (note) { editNote(note.dataset.note); return; }
  const a = e.target.closest('a[href^="#"]');
  if (a) { e.preventDefault(); go(decodeURIComponent(a.getAttribute('href').slice(1))); return; }
  if (window.getSelection && String(window.getSelection())) return;   // selecting text, not tapping
  const block = blockAt(e.target);
  if (block && block.dataset.id !== noteFor) showNoteAdd(block); else hideNoteAdd();
});

function sectionMenu(btn, id) {
  const sec = doc.getElementById(id);
  const page = sec && parseInt((sec.closest('[data-page]') || sec).getAttribute('data-page'), 10);
  const h = sec && sec.firstElementChild;
  popMenu(btn, [
    { label: notes()[h && h.id] ? 'edit note' : 'note', icon: 'note', disabled: !(h && h.id), run: () => editNote(h.id) },
    { label: isFav(id) ? 'unstar' : 'star as a favourite', icon: 'star', run: () => setEntry('fav:' + id, isFav(id) ? null : true) },
    ...(hasSource ? [{ label: 'original page' + (page ? ' (' + page + ')' : ''), icon: 'kind-pdf', disabled: !page, run: () => originalPage(page) }] : []),
    '-',
    { label: 'download', icon: 'export', run: () => download([id], titleOfSection(id)) },
    ...(isHost ? [{ label: 'add to campaign', icon: 'add', run: () => addToCampaign([id], titleOfSection(id)) }] : [])
  ], { label: 'More for ' + titleOfSection(id) });
}

function originalPage(n) {
  window.open('/_mg/viewer/pdf.html?src=' + enc(src + '/source.pdf') + '#page=' + n, '_blank', 'noopener');
}

// ---- export -----------------------------------------------------------------------------

const bookTitle = () => doc.title || cfg.file.replace(/\.duck$/i, '');

$('exportBtn').onclick = () => {
  const favs = favIds();
  const ch = titleOfSection(chapter);
  popMenu($('exportBtn'), [
    { label: 'download this chapter', icon: 'export', disabled: favMode, run: () => download([chapter], ch) },
    { label: 'download favourites', icon: 'star', disabled: !favs.length, run: () => download(favs, bookTitle() + ': favourites') },
    ...(isHost ? ['-',
      { label: 'add this chapter to campaign', icon: 'add', disabled: favMode, run: () => addToCampaign([chapter], ch) },
      { label: 'add favourites to campaign', icon: 'add', disabled: !favs.length, run: () => addToCampaign(favs, bookTitle() + ': favourites') }] : [])
  ], { above: true, label: 'Export' });
};

const fileStem = (title) => (title.replace(/[\\/:*?"<>|#%]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'section');
const make = (ids, title) => exportHTML(doc, ids, { title, lang: doc.documentElement.getAttribute('lang') || '', resolveImg });

const download = attempt(async (ids, title) => {
  toast('Making ' + title + '…');
  const html = await make(ids, title);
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

// add to campaign: a players' page made of these sections, then who sees it.
const addToCampaign = attempt(async (ids, title) => {
  const base = '/api/admin/sessions/' + enc(cfg.session);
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
  fd.append('files', new File([await make(ids, title)], chosen.name, { type: 'text/html' }), chosen.name);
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

// ---- entries: sync --------------------------------------------------------------------

let sync = null;
function setEntry(key, v) {
  if (v === null) delete state[key]; else state[key] = v;
  if (sync) sync.changed(key);
  drawMarks();
  if (panel) drawPanel();
}
// A snapshot brings every entry at once: redraw once, after the last.
let redraw = 0;
function applyRemote(key, v) {
  const ok = key.startsWith('note:') ? typeof v === 'string' : v === true;
  if (ok) state[key] = v; else delete state[key];
  if (redraw) return;
  redraw = setTimeout(() => {
    redraw = 0;
    if (!doc) return;
    if (favMode) draw();
    else { drawMarks(); if (panel) drawPanel(); }
  }, 0);
}

function setStatus(s) {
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

function connect() {
  let q = 'session=' + enc(cfg.session) + '&scope=' + enc(cfg.scope) + '&file=' + enc(cfg.file);
  if (player) q += '&player=' + enc(player);
  sync = window.createSync({
    query: q,
    accept: (key) => key.startsWith('note:') || key.startsWith('fav:'),
    read: (key) => (key in state ? state[key] : null),
    apply: applyRemote,
    onStatus: setStatus
  });
}

// ---- keys ------------------------------------------------------------------------------

document.addEventListener('keydown', (e) => {
  if (!doc) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f') { e.preventDefault(); openFind(); return; }
  if (e.key === 'Escape' && !$('find').hidden && (e.target === $('findInput') || !isTyping(e))) { e.preventDefault(); closeFind(); return; }
  if (e.key === 'Escape' && panel) { e.preventDefault(); closePanel(); return; }
  if (e.key === 'Escape' && !$('noteAdd').hidden) { hideNoteAdd(); return; }
  if (isTyping(e) || document.querySelector('dialog[open]')) return;
  if (e.key === '/') openFind();
  else if (e.key === 'o') openPanel('contents');
  else if (e.key === 'f') toggleFavs();
  else if (e.key === 'n' || e.key === 'j') step(1);
  else if (e.key === 'p' || e.key === 'k') step(-1);
  else return;
  e.preventDefault();
});

// ---- open ------------------------------------------------------------------------------

async function main() {
  const name = cfg.file;
  $('name').textContent = name;
  document.title = name + ' · MotherGoose';
  const r = await fetch(partUrl('book.html'));
  if (!r.ok) throw new Error(r.status === 404 ? 'This book isn\'t here any more, or isn\'t shown to you.' : 'The server said ' + r.status + '.');
  doc = parseBook(await r.text());
  toc = outline(doc);
  toFlat(toc).forEach((n) => titles.set(n.id, n.title));
  if (!toc.length) { fail('This book has no sections to show.'); return; }
  if (doc.title) { $('name').textContent = doc.title; document.title = doc.title + ' · MotherGoose'; }
  connect();
  // Original page needs the PDF kept in the book; only the referee adds to a campaign.
  fetch(partUrl('source.pdf'), { method: 'HEAD' }).then((x) => { hasSource = x.ok; }).catch(() => {});
  fetch('/api/info').then((x) => { isHost = x.ok; }).catch(() => {});

  let start = '';
  try { start = decodeURIComponent(location.hash.slice(1)); } catch (e) {}
  if (!start || !doc.getElementById(start)) { try { start = localStorage.getItem(KEEP) || ''; } catch (e) {} }
  if (!start || !doc.getElementById(start)) start = toc[0].id;
  go(start);
}

if (!cfg) fail('This reader only opens books from this MotherGoose server.');
else main().catch((e) => { console.error('[MotherGoose book]', e); fail('Couldn\'t open this book: ' + (e && e.message ? e.message : e)); });
