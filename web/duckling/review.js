// The review: Styles (a role for each text style found) and Contents (the
// tree of sections, text or picture for each page, the original page beside
// its preview). The book is rebuilt from the analysis whenever a role or a
// page's mode changes. Contents edits are small DOM changes kept as a list
// and replayed after every rebuild, so they survive it; none of them changes
// an id, and merging keeps the merged heading's id on a paragraph.
import { esc, formOverlay, ic, withIcon } from '/_mg/ui.js';
import { parseBook, outline, renderSection } from '/_mg/bookview.js';
import { ROLES } from './styles.js';
import { buildBook } from './build.js';
import { pictureExt, renderPage } from './images.js';
import { D } from './state.js';

const ROLE_NAME = { chapter: 'chapter', section: 'section', subsection: 'subsection', entry: 'entry title', body: 'body', box: 'box', caption: 'caption', ignore: 'ignore' };
const LEVEL_NAME = ['', 'chapter', 'section', 'subsection', 'entry title'];
const $ = (id) => document.getElementById(id);

// ---- the book ------------------------------------------------------------------

/** bookHtml builds book.html from the analysis, the roles and the page modes. */
export const bookHtml = () => buildBook(D.analysis, {
  roles: D.roles, pageModes: D.pageModes, title: D.title, lang: D.lang, pictureExt
}).html;

/** rebuild makes D.doc again, with the contents edits applied. */
export function rebuild() {
  D.doc = parseBook(bookHtml());
  D.edits.forEach((e) => EDITS[e.op](D.doc, e));
}

/** finalDoc is the book to save: our own output (not sanitised), with the edits applied. */
export function finalDoc() {
  const doc = new DOMParser().parseFromString(bookHtml(), 'text/html');
  D.edits.forEach((e) => EDITS[e.op](doc, e));
  return doc;
}

const isSec = (el) => !!el && el.tagName === 'SECTION';
const heading = (sec) => { const h = sec.firstElementChild; return h && /^H[1-4]$/.test(h.tagName) ? h : null; };   // as bookview's outline reads it
const levelOf = (sec) => { const h = heading(sec); return h ? +h.tagName[1] : 1; };
const prevSec = (sec) => { let p = sec.previousElementSibling; while (p && !isSec(p)) p = p.previousElementSibling; return p; };
const parentSec = (sec) => isSec(sec.parentElement) ? sec.parentElement : null;
const chapterOf = (el) => { while (el && isSec(el.parentElement)) el = el.parentElement; return isSec(el) ? el : null; };

// retag swaps an element for another tag, keeping its attributes (its id) and content.
function retag(el, tag) {
  const n = el.ownerDocument.createElement(tag);
  for (const a of el.attributes) n.setAttribute(a.name, a.value);
  n.append(...el.childNodes);
  el.replaceWith(n);
  return n;
}
const shift = (sec, by) => sec.querySelectorAll('h1, h2, h3, h4').forEach((h) =>
  retag(h, 'h' + Math.min(4, Math.max(1, +h.tagName[1] + by))));

// Each edit works on any parsed copy of the book, and returns false when its
// section isn't there (any more) or the change doesn't apply.
const EDITS = {
  rename(doc, e) {
    const sec = doc.getElementById(e.id), h = isSec(sec) && heading(sec);
    if (!h) return false;
    h.textContent = e.title;
    return true;
  },
  // Lower: under the section before it, one level down. Raise: out of its
  // parent, at the parent's level, taking the sections after it along, so
  // the reading order never changes. Sections inside it move with it.
  level(doc, e) {
    const sec = doc.getElementById(e.id);
    if (!isSec(sec)) return false;
    if (e.by > 0) {
      const to = prevSec(sec);
      if (!to) return false;
      shift(sec, levelOf(to) + 1 - levelOf(sec));
      to.append(sec);
    } else {
      const to = parentSec(sec);
      if (!to) return false;
      shift(sec, levelOf(to) - levelOf(sec));
      let n;
      while ((n = sec.nextElementSibling)) sec.append(n);   // after the shift: they keep their level
      to.after(sec);
    }
    return true;
  },
  // Into the section just before it in reading order (or its parent, for a
  // first subsection). Its heading stays as a bold paragraph, with its id.
  merge(doc, e) {
    const sec = doc.getElementById(e.id);
    if (!isSec(sec)) return false;
    let to = prevSec(sec);
    if (to) { while (isSec(to.lastElementChild)) to = to.lastElementChild; } else to = parentSec(sec);
    if (!to) return false;
    const h = heading(sec);
    if (h) { const p = retag(h, 'p'), b = doc.createElement('strong'); b.append(...p.childNodes); p.append(b); }
    to.append(...sec.childNodes);
    sec.remove();
    return true;
  },
  remove(doc, e) {
    const sec = doc.getElementById(e.id);
    if (!isSec(sec)) return false;
    sec.remove();
    return true;
  }
};

// ---- the preview ------------------------------------------------------------------

// Picture pages are drawn from the PDF for the preview (save draws them again,
// full size). path -> Promise of an object URL.
const pictures = new Map();
/** reset forgets what was drawn for the PDF before. */
export function reset() {
  pictures.forEach((p) => p.then((u) => URL.revokeObjectURL(u), () => {}));
  pictures.clear();
  drawn = '';
}
// shortcut: all of a chapter's pictures are drawn before it shows; draw them as they scroll into view if long picture chapters feel slow.
async function picturesOf(sec) {
  const paths = [...new Set([...sec.querySelectorAll('img[src]')].map((i) => i.getAttribute('src')))];
  const urls = new Map();
  for (const p of paths) {
    const m = p.match(/page-(\d+)\./);
    if (!m) continue;   // shortcut: only whole-page pictures have a source in phase 2; cut-out images come with phase 3
    if (!pictures.has(p)) pictures.set(p, renderPage(D.pdf, +m[1], { maxWidth: 1000 }).then((b) => URL.createObjectURL(b)));
    urls.set(p, await pictures.get(p).catch(() => ''));
  }
  return urls;
}

let drawn = '';    // the chapter the preview shows
let drawSeq = 0;
/**
 * drawPreview shows el's chapter and scrolls to el (a section or a picture
 * page). With no el, it redraws the same chapter where it was.
 */
async function drawPreview(el) {
  const box = $('previewBox'), into = $('preview');   // box scrolls; into holds the chapter
  if (!box) return;
  const seq = ++drawSeq;
  const ch = chapterOf(el || D.doc.getElementById(drawn)) || D.doc.querySelector('body > section');
  const sel = $('chapter');
  sel.innerHTML = outline(D.doc).map((s) => '<option value="' + esc(s.id) + '">' + esc(s.title || 'untitled') + '</option>').join('');
  if (!ch) {
    into.innerHTML = '<p class="dk-empty mg-muted">Nothing to show yet: no section has a heading. Give a style the <b>chapter</b> role.</p>';
    drawn = '';
    return;
  }
  sel.value = ch.id;
  const urls = await picturesOf(ch);
  if (seq !== drawSeq || !box.isConnected) return;   // a newer draw has started
  const top = box.scrollTop, same = drawn === ch.id;
  renderSection(into, D.doc, ch.id, { resolveImg: (p) => urls.get(p) || '' });
  drawn = ch.id;
  const t = el && el !== ch && el.id && box.querySelector('[data-id="' + CSS.escape(el.id) + '"]');   // renderSection turns ids into data-id
  box.scrollTop = t ? box.scrollTop + t.getBoundingClientRect().top - box.getBoundingClientRect().top - 8 : (!el && same ? top : 0);
}

const previewPanel = () =>
  '<section class="mg-panel dk-prev"><div class="mg-panel-title"><span class="t">' + ic('view') + 'Preview</span>' +
    '<span class="side"><select class="mg-input dk-chapter" id="chapter" data-act="chapter" aria-label="Chapter shown" title="The chapter shown"></select></span></div>' +
  '<div class="dk-scroll" id="previewBox" tabindex="0" aria-label="Preview: as players will see it"><div class="book" id="preview"></div></div></section>';

// The element for page n: the last section or picture page starting on or before it.
function atPage(n) {
  let found = null;
  for (const el of D.doc.querySelectorAll('[data-page]')) if (+el.dataset.page <= n) found = el;
  return found;
}

// ---- styles --------------------------------------------------------------------------

function styleRow(s) {
  const look = 'font-size:' + Math.max(10, Math.min(26, +s.size || 12)) + 'px' + (s.bold ? ';font-weight:700' : '') +
    (s.italic ? ';font-style:italic' : '') + (s.smallCaps ? ';font-variant:small-caps' : '');
  const how = [s.font, s.size + ' pt', s.bold && 'bold', s.italic && 'italic', s.smallCaps && 'small caps'].filter(Boolean).join(' · ');
  return '<tr><td class="smp"><button type="button" class="dk-sample" data-act="style-show" data-key="' + esc(s.key) + '" style="' + look + '" title="Show where it\'s used">' +
      esc((s.samples || [])[0] || '…') + '</button><span class="mg-muted mg-small">' + esc(how) + '</span></td>' +
    '<td class="num">' + Number(s.chars).toLocaleString() + ' characters<br>' + s.pages + ' page' + (s.pages === 1 ? '' : 's') + '</td>' +
    '<td><select class="mg-input" data-act="role" data-key="' + esc(s.key) + '" aria-label="Role of ' + esc(how) + '">' +
      ROLES.map((r) => '<option value="' + r + '"' + (D.roles[s.key] === r ? ' selected' : '') + '>' + ROLE_NAME[r] + '</option>').join('') +
    '</select></td></tr>';
}

const stylesView = () =>
  '<div class="dk-review">' +
    '<section class="mg-panel dk-side"><div class="mg-panel-title"><span class="t">' + ic('font') + 'Styles</span>' +
      '<span class="side"><span class="count">' + D.analysis.styles.length + '</span></span></div>' +
      '<p class="mg-muted mg-small">Every text style in the PDF, with the role Duckling guessed. Change a role and the preview follows; a few changes usually fix a whole book. Press a sample to see where it\'s used.</p>' +
      '<div class="dk-scroll"><table class="dk-styles"><thead><tr><th>style</th><th class="num">used</th><th>role</th></tr></thead><tbody>' +
        D.analysis.styles.map(styleRow).join('') + '</tbody></table></div></section>' +
    previewPanel() + '</div>';

// ---- contents ---------------------------------------------------------------------------

const tool = (act, icon, label, title) => '<button type="button" class="mg-btn small quiet" data-act="' + act + '" title="' + title + '">' + withIcon(icon, label) + '</button>';

const contentsView = () =>
  '<div class="dk-review contents">' +
    '<section class="mg-panel dk-side"><div class="mg-panel-title"><span class="t">' + ic('outline') + 'Contents</span>' +
      '<span class="side"><span class="count" id="secCount"></span></span></div>' +
      '<div class="dk-tools" role="toolbar" aria-label="Change the selected section">' +
        tool('rename', 'edit', 'rename', 'Rename the section (F2)') +
        tool('raise', 'prev', 'raise', 'Raise it a level: out of the section it is in (Alt+←)') +
        tool('lower', 'next', 'lower', 'Lower it a level: into the section before it (Alt+→)') +
        tool('merge', 'up', 'merge', 'Merge it into the section before it: its heading becomes a bold line (m)') +
        tool('remove', 'delete', 'delete', 'Delete it, with everything in it: ads, index, licence pages (Delete)') +
        tool('undo', 'reset', 'undo', 'Undo the last change to the contents (Ctrl+Z)') +
      '</div>' +
      '<div class="dk-scroll"><ul class="dk-tree" id="tree" aria-label="Sections"></ul></div></section>' +
    '<section class="mg-panel dk-orig"><div class="mg-panel-title"><span class="t">' + ic('kind-pdf') + 'Original page</span></div>' +
      '<div class="dk-pager">' +
        '<button type="button" class="mg-btn small quiet" data-act="page" data-by="-1" title="Previous page (←)">' + withIcon('prev', 'previous') + '</button>' +
        '<span id="pageNo" class="dk-pageno"></span>' +
        '<button type="button" class="mg-btn small quiet" data-act="page" data-by="1" title="Next page (→)">' + withIcon('next', 'next') + '</button>' +
        '<span class="dk-mode" role="group" aria-label="This page in the book" id="pageMode"></span>' +
      '</div>' +
      '<p class="mg-muted mg-small" id="pageNote" hidden></p>' +
      '<div class="dk-scroll dk-canvas"><canvas id="orig" aria-label="The original page"></canvas></div></section>' +
    previewPanel() + '</div>';

const treeHtml = (items) => items.map((s) =>
  '<li><button type="button" class="dk-sec" data-act="sec" data-id="' + esc(s.id) + '" data-level="' + s.level + '"' +
    (s.id === D.sel ? ' aria-current="true" tabindex="0"' : ' tabindex="-1"') + '>' +
    '<span class="tt">' + esc(s.title || 'untitled') + '</span><span class="lv">' + (LEVEL_NAME[s.level] || '') + (s.page ? ' · p. ' + s.page : '') + '</span></button>' +
    (s.children && s.children.length ? '<ul>' + treeHtml(s.children) + '</ul>' : '') + '</li>').join('');

function drawTree() {
  const tree = $('tree');
  if (!tree) return;
  const hadFocus = tree.contains(document.activeElement);
  const items = outline(D.doc);
  const count = (list) => list.reduce((n, s) => n + 1 + count(s.children || []), 0);
  $('secCount').textContent = count(items);
  tree.innerHTML = items.length ? treeHtml(items) : '<li class="dk-empty mg-muted">No sections yet: give a style the <b>chapter</b> role.</li>';
  const cur = tree.querySelector('[aria-current="true"]') || tree.querySelector('.dk-sec');
  if (cur) { cur.tabIndex = 0; if (hadFocus) cur.focus(); cur.scrollIntoView({ block: 'nearest' }); }
  // What can be done to the selected section.
  const sec = D.sel && D.doc.getElementById(D.sel);
  const can = { rename: !!sec, raise: sec && !!parentSec(sec), lower: sec && !!prevSec(sec), merge: sec && !!(prevSec(sec) || parentSec(sec)), remove: !!sec, undo: D.edits.length > 0 };
  document.querySelectorAll('.dk-tools [data-act]').forEach((b) => { b.disabled = !can[b.dataset.act]; });
}

function drawPage() {
  const n = D.page, p = D.analysis.pages[n - 1] || {};
  const mode = D.pageModes[n] || p.mode;
  $('pageNo').textContent = 'page ' + n + ' of ' + D.analysis.numPages;
  $('pageMode').innerHTML = ['text', 'picture'].map((m) =>
    '<button type="button" class="mg-btn small" data-act="mode" data-mode="' + m + '" aria-pressed="' + (m === mode) + '" title="' +
      (m === 'text' ? 'Transcribe this page as text' : 'Keep this page as one picture, exactly as printed') + '">' +
      withIcon(m === mode ? 'check' : (m === 'text' ? 'text' : 'kind-image'), m) + '</button>').join('');
  const note = $('pageNote');
  note.textContent = !p.chars && mode === 'text' ? 'No text found on this page: it may be a scan. Keep it as a picture.'
    : p.suggested && p.suggested !== mode ? 'Duckling suggested ' + p.suggested + ' for this page.' : '';
  note.hidden = !note.textContent;
  drawOriginal(n);
}

let origTask = null;
async function drawOriginal(n) {
  const c = $('orig');
  if (!c) return;
  if (origTask) origTask.cancel();
  origTask = null;
  const page = await D.pdf.getPage(n);
  if (D.page !== n || !c.isConnected) return;
  const w = c.parentElement.clientWidth || 400;
  const vp = page.getViewport({ scale: (w / page.getViewport({ scale: 1 }).width) * (window.devicePixelRatio || 1) });
  c.width = Math.floor(vp.width);
  c.height = Math.floor(vp.height);
  const task = origTask = page.render({ canvasContext: c.getContext('2d'), viewport: vp });
  try { await task.promise; } catch (e) { /* cancelled: a newer page is being drawn */ }
}

/** select picks a section (or the section holding a picture page) and shows its page. */
function select(el, page) {
  if (!el) return;
  const sec = isSec(el) ? el : el.closest('section');
  D.sel = sec ? sec.id : '';
  D.page = page || +el.dataset.page || D.page;
  drawTree();
  drawPage();
  drawPreview(el);
}

function goPage(n) {
  if (n < 1 || n > D.analysis.numPages) return;
  const el = atPage(n);
  if (el) select(el, n);
  else { D.page = n; drawPage(); }
}

// After an edit: keep the selection if it's still there, or take the section before it.
function afterEdit(before) {
  const all = [...D.doc.querySelectorAll('section')];
  const el = D.doc.getElementById(D.sel) || before || all[0];
  if (el && el.isConnected) select(el, D.page); else { D.sel = ''; drawTree(); drawPreview(null); }
}

function edit(e) {
  const all = [...D.doc.querySelectorAll('section')];
  const before = all[all.indexOf(D.doc.getElementById(e.id)) - 1];
  if (!e.id || !EDITS[e.op](D.doc, e)) return;
  D.edits.push(e);
  afterEdit(before);
}

// ---- drawing, clicks and keys ---------------------------------------------------------------

export function draw(view) {
  view.innerHTML = D.step === 'styles' ? stylesView() : contentsView();
  if (D.step === 'styles') { drawPreview(null); return; }
  const el = (D.sel && D.doc.getElementById(D.sel)) || D.doc.querySelector('section') || atPage(D.page);
  if (el) select(el, D.sel ? D.page : 0);
  else { drawTree(); drawPage(); drawPreview(null); }
}

let roleTimer = 0;
export const acts = {
  role(el) {
    D.roles[el.dataset.key] = el.value;
    clearTimeout(roleTimer);
    roleTimer = setTimeout(() => { rebuild(); drawPreview(null); }, 120);
  },
  'style-show'(el) {
    const s = D.analysis.styles.find((x) => x.key === el.dataset.key);
    const t = s && atPage(s.firstPage);
    if (t) drawPreview(t);
  },
  chapter(el) { drawPreview(D.doc.getElementById(el.value)); },
  sec(el) { select(D.doc.getElementById(el.dataset.id)); },
  async rename() {
    const sec = D.sel && D.doc.getElementById(D.sel);
    if (!sec) return;
    const h = heading(sec);
    const v = await formOverlay({ title: 'Rename section', icon: 'edit', submitLabel: 'rename',
      fields: [{ name: 'title', label: 'Title', value: h ? h.textContent.trim() : '', max: 200, required: true }] });
    if (v && v.title.trim()) edit({ op: 'rename', id: D.sel, title: v.title.trim() });
  },
  raise() { edit({ op: 'level', id: D.sel, by: -1 }); },
  lower() { edit({ op: 'level', id: D.sel, by: 1 }); },
  merge() { edit({ op: 'merge', id: D.sel }); },
  remove() { edit({ op: 'remove', id: D.sel }); },
  undo() {
    if (!D.edits.length) return;
    D.edits.pop();
    rebuild();
    afterEdit(null);
  },
  page(el) { goPage(D.page + +el.dataset.by); },
  mode(el) {
    D.pageModes[D.page] = el.dataset.mode;
    rebuild();
    goPage(D.page);
  }
};

/** keys handles the contents step's shortcuts; true when it used the key. */
export function keys(e) {
  if (D.step !== 'contents') return false;
  const k = e.key, inTree = !!(e.target.closest && e.target.closest('#tree'));
  if (inTree && (k === 'ArrowDown' || k === 'ArrowUp') && !e.altKey) {
    const all = [...document.querySelectorAll('#tree .dk-sec')];
    const next = all[all.indexOf(e.target.closest('.dk-sec')) + (k === 'ArrowDown' ? 1 : -1)];
    if (next) { select(D.doc.getElementById(next.dataset.id)); }
    return true;
  }
  if (e.altKey && k === 'ArrowLeft') acts.raise();
  else if (e.altKey && k === 'ArrowRight') acts.lower();
  else if (e.altKey || e.metaKey) return false;
  else if (k === 'F2') acts.rename();
  else if (k === 'Delete') acts.remove();
  else if (k === 'm') acts.merge();
  else if ((e.ctrlKey && k === 'z')) acts.undo();
  else if (e.ctrlKey) return false;
  else if (k === 'ArrowLeft') goPage(D.page - 1);
  else if (k === 'ArrowRight') goPage(D.page + 1);
  else return false;
  return true;
}
