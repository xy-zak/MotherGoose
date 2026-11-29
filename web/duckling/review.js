// The review: Styles (a role for each text style found) and Contents (the
// tree of sections, each page's layout, text, link or ignore for each PDF page,
// the original page beside its preview). The book is rebuilt from the
// analysis whenever a role or a page's mode changes. Contents edits are small
// DOM changes kept as a list and replayed after every rebuild, so they
// survive it; none of them changes an id, and merging keeps the merged
// heading's id on a paragraph.
//
// Editing a saved book works the same way, on the saved book.html instead of
// a build. A PDF inserted into it is one more edit, built again on every
// replay, so its styles and pages can still be changed.
import { enc, esc, formOverlay, ic, withIcon } from '/_mg/ui.js';
import * as bv from '/_mg/bookview.js';
import { ROLES } from './styles.js';
import { buildBook } from './build.js';
import { D } from './state.js';

const ROLE_NAME = { chapter: 'chapter', section: 'section', subsection: 'subsection', entry: 'entry title', body: 'body', box: 'box', caption: 'caption', ignore: 'ignore' };
const LEVEL_NAME = ['', 'chapter', 'section', 'subsection', 'entry title'];
const LAYOUTS = [['one', 'one column'], ['two', 'two columns'], ['cards', 'cards']];
// [mode, label, icon, title]: a 'picture' page is not transcribed, only linked to.
const MODES = [['text', 'text', 'text', 'Transcribe this page as text'],
  ['picture', 'link', 'kind-pdf', 'Put a link to this page of the original PDF in the book instead: maps, character sheets, full-page art'],
  ['ignore', 'ignore', 'hidden', 'Leave this page out of the book: contents, index, ads, licence pages']];
const $ = (id) => document.getElementById(id);

// ---- the book ------------------------------------------------------------------

/** bookHtml is the book before the contents edits: built from the analysis, or the saved book. */
function bookHtml() {
  if (D.book) return D.book.html;
  return buildBook(D.analysis, { roles: D.roles, pageModes: D.pageModes, title: D.title, lang: D.lang }).html;
}

/** rebuild makes D.doc again, with the contents edits applied. */
export function rebuild() {
  D.doc = bv.parseBook(bookHtml());
  D.edits.forEach((e) => EDITS[e.op](D.doc, e));
}

/** finalDoc is the book to save: our own output or the saved book (not sanitised), with the edits applied. */
export function finalDoc() {
  const doc = new DOMParser().parseFromString(bookHtml(), 'text/html');
  D.edits.forEach((e) => EDITS[e.op](doc, e));
  doc.title = D.title;
  doc.documentElement.lang = D.lang;
  return doc;
}

/** useBook starts editing a saved book, or carries on from the version just saved. info: { session, scope, name, source }. */
export function useBook(info, html) {
  reset();
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let next = 1;
  doc.querySelectorAll('[id]').forEach((el) => { const m = /^b(\d+)$/.exec(el.id); if (m) next = Math.max(next, +m[1] + 1); });
  D.book = Object.assign(info, { html, next, taken: new Set([...doc.querySelectorAll('section[id]')].map((s) => s.id)) });
  Object.assign(D, { inserts: [], edits: [], name: info.name, file: null, from: null, session: info.session, saved: { session: info.session, scope: info.scope, name: info.name },
    title: doc.title.trim() || info.name.replace(/\.duck$/i, ''), lang: doc.documentElement.lang || '', sel: '', page: 1, dirty: false });
  useLastInsert();
  rebuild();
}

/** useLastInsert points the styles and the original page at the last PDF inserted, or at none. */
export function useLastInsert() {
  const ins = D.inserts[D.inserts.length - 1];
  Object.assign(D, ins ? { pdf: ins.pdf, analysis: ins.analysis, roles: ins.roles, pageModes: ins.pageModes, page: 1 }
    : { pdf: null, analysis: null, roles: {}, pageModes: {} });
}

// Ids an inserted PDF must not take: the saved book's (deleted ones too, so a
// note or favourite left on one never lands on new text) and those in doc now.
function freeIds(doc) {
  let next = D.book.next;
  const taken = new Set(D.book.taken);
  doc.querySelectorAll('[id]').forEach((el) => {
    const m = /^b(\d+)$/.exec(el.id);
    if (m) next = Math.max(next, +m[1] + 1); else if (isSec(el)) taken.add(el.id);
  });
  return { next, taken };
}

const isSec = (el) => !!el && el.tagName === 'SECTION';
const heading = (sec) => { const h = sec.firstElementChild; return h && /^H[1-4]$/.test(h.tagName) ? h : null; };   // as bookview's outline reads it
const levelOf = (sec) => { const h = heading(sec); return h ? +h.tagName[1] : 1; };
const prevSec = (sec) => { let p = sec.previousElementSibling; while (p && !isSec(p)) p = p.previousElementSibling; return p; };
const parentSec = (sec) => isSec(sec.parentElement) ? sec.parentElement : null;
// The reader's page an element is on: a section with an h1–h3; entries (h4) belong to their page.
const pageSecOf = (el) => { let s = el && el.closest('section'); while (s && levelOf(s) > 3 && parentSec(s)) s = parentSec(s); return s; };
const layoutOf = (sec) => { const s = sec && sec.closest('section[data-layout]'); return (s && s.getAttribute('data-layout')) || 'one'; };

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
  // The one edit that changes a block's text (a heading's): a note on part of
  // it may no longer fit its words, and then falls back to the whole heading.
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
  },
  layout(doc, e) {
    const sec = doc.getElementById(e.id);
    if (!isSec(sec)) return false;
    sec.setAttribute('data-layout', e.layout);
    return true;
  },
  // D.inserts[e.n], read while editing: its top-level sections become the
  // last ones inside section e.id, a level below it, marked added.
  insert(doc, e) {
    const at = doc.getElementById(e.id), ins = D.inserts[e.n];
    if (!isSec(at) || !ins) return false;
    const { next, taken } = freeIds(doc);
    const add = new DOMParser().parseFromString(buildBook(ins.analysis, { roles: ins.roles, pageModes: ins.pageModes, title: ins.title,
      nextId: next, taken, source: ins.name }).html, 'text/html');
    const lang = add.documentElement.lang;
    for (const s of [...add.body.children].filter(isSec)) {
      const n = doc.importNode(s, true);
      shift(n, levelOf(at) + 1 - levelOf(n));
      if (lang && lang !== 'und' && lang !== D.lang) n.setAttribute('lang', lang);
      at.append(n);
    }
    return true;
  }
};

// ---- pictures and links -----------------------------------------------------------

// Only a book saved before picture links has pictures (images/ in it); new ones never do.
const partUrl = (path) => '/s/' + enc(D.book.session) + '/' + enc(D.book.scope) + '/' + enc(D.book.name) + '/' + path.split('/').map(enc).join('/');

/** reset forgets the PDFs open. */
export function reset() {
  new Set([D.pdf, ...D.inserts.map((i) => i.pdf)]).forEach((p) => p && p.destroy());
  drawn = '';
}

/** showPdfPage follows a picture link (#pdf=n) in the preview, without leaving Duckling. */
export function showPdfPage(n) {
  // A saved book's links are to its own source.pdf: opened like the reader does.
  if (D.book) { if (D.book.source) window.open('/_mg/viewer/pdf.html?src=' + enc(partUrl('source.pdf')) + '#page=' + n, '_blank', 'noopener'); return; }
  if (!D.analysis || n < 1 || n > D.analysis.numPages || D.step !== 'contents') return;
  D.page = n;
  drawPage();
}

// ---- the preview ------------------------------------------------------------------

let drawn = '';    // the page the preview shows
/**
 * drawPreview shows el's page as the reader draws it, and scrolls to el (a
 * section or a block in one). With no el, it redraws the same page where it was.
 */
function drawPreview(el) {
  const box = $('previewBox'), into = $('preview');   // box scrolls; into holds the page
  if (!box) return;
  const unit = pageSecOf(el || D.doc.getElementById(drawn)) || D.doc.querySelector('body > section');
  const sel = $('chapter');
  sel.innerHTML = bv.pages(D.doc).map((s) =>
    '<option value="' + esc(s.id) + '">' + esc((s.path || []).concat(s.title || 'untitled').join(' › ')) + '</option>').join('');
  if (!unit) {
    into.innerHTML = '<p class="dk-empty mg-muted">Nothing to show yet: no section has a heading. Give a style the <b>chapter</b> role.</p>';
    drawn = '';
    return;
  }
  sel.value = unit.id;
  const top = box.scrollTop, same = drawn === unit.id;
  bv.renderPage(into, D.doc, unit.id, { resolveImg: (p) => (D.book ? partUrl(p) : ''), layout: layoutOf(unit) });
  drawn = unit.id;
  const t = el && el !== unit && el.id && box.querySelector('[data-id="' + CSS.escape(el.id) + '"]');   // bookview turns ids into data-id
  box.scrollTop = t ? box.scrollTop + t.getBoundingClientRect().top - box.getBoundingClientRect().top - 8 : (!el && same ? top : 0);
}

const previewPanel = () =>
  '<section class="mg-panel dk-prev"><div class="mg-panel-title"><span class="t">' + ic('view') + 'Preview</span>' +
    '<span class="side"><select class="mg-input dk-chapter" id="chapter" data-act="chapter" aria-label="Page shown" title="The page shown"></select></span></div>' +
  '<div class="dk-scroll" id="previewBox" tabindex="0" aria-label="Preview: as players will see it"><div class="book" id="preview"></div></div></section>';

// While editing, the original page and text, link or ignore are about the PDF inserted last.
const inserted = () => D.book && D.inserts[D.inserts.length - 1];
const fromPdf = (el) => { const ins = inserted(), a = el.closest('section.added'); return !D.book || !!(ins && a && a.getAttribute('data-source') === ins.name); };

// The element for page n: the last section starting on or before it.
function atPage(n) {
  let found = null;
  for (const el of D.doc.querySelectorAll('[data-page]')) if (+el.dataset.page <= n && fromPdf(el)) found = el;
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
  '<div class="dk-review contents' + (D.analysis ? '' : ' no-orig') + '">' +
    '<section class="mg-panel dk-side"><div class="mg-panel-title"><span class="t">' + ic('outline') + 'Contents</span>' +
      '<span class="side"><span class="count" id="secCount"></span></span></div>' +
      '<div class="dk-tools" role="toolbar" aria-label="Change the selected section">' +
        tool('rename', 'edit', 'rename', 'Rename the section (F2)') +
        tool('raise', 'prev', 'raise', 'Raise it a level: out of the section it is in (Alt+←)') +
        tool('lower', 'next', 'lower', 'Lower it a level: into the section before it (Alt+→)') +
        tool('merge', 'up', 'merge', 'Merge it into the section before it: its heading becomes a bold line (m)') +
        tool('remove', 'delete', 'delete', 'Delete it, with everything in it: ads, index, licence pages (Delete)') +
        tool('undo', 'reset', 'undo', 'Undo the last change to the contents (Ctrl+Z)') +
        (D.book ? tool('insert', 'kind-pdf', 'insert a PDF here', 'Read a PDF and add its sections at the end of this one, marked added') : '') +
        '<label class="dk-layout" title="How this page is laid out in the reader; each reader can still change it on their device">' +
          '<span class="mg-small">layout</span><select class="mg-input" id="layoutSel" data-act="layout" aria-label="Layout of this page">' +
          LAYOUTS.map(([v, l]) => '<option value="' + v + '">' + l + '</option>').join('') + '</select></label>' +
      '</div>' +
      '<div class="dk-scroll"><ul class="dk-tree" id="tree" aria-label="Sections"></ul></div></section>' +
    (D.analysis ? '<section class="mg-panel dk-orig"><div class="mg-panel-title"><span class="t">' + ic('kind-pdf') + 'Original page</span></div>' +
      '<div class="dk-pager">' +
        '<button type="button" class="mg-btn small quiet" data-act="page" data-by="-1" title="Previous page (←)">' + withIcon('prev', 'previous') + '</button>' +
        '<span id="pageNo" class="dk-pageno"></span>' +
        '<button type="button" class="mg-btn small quiet" data-act="page" data-by="1" title="Next page (→)">' + withIcon('next', 'next') + '</button>' +
        '<span class="dk-mode" role="group" aria-label="This page in the book" id="pageMode"></span>' +
      '</div>' +
      '<p class="mg-muted mg-small" id="pageNote" hidden></p>' +
      '<div class="dk-scroll dk-canvas"><canvas id="orig" aria-label="The original page"></canvas></div></section>' : '') +
    previewPanel() + '</div>';

// Under each title: its level, where it starts, and what isn't the default (a layout, added).
function treeNote(s) {
  const el = D.doc.getElementById(s.id), lay = el && el.getAttribute('data-layout');
  return (LEVEL_NAME[s.level] || '') + (s.page ? ' · p. ' + s.page : '') +
    (lay && lay !== 'one' ? ' · ' + (LAYOUTS.find((l) => l[0] === lay) || [0, lay])[1] : '') + (el && el.classList.contains('added') ? ' · added' : '');
}
const treeHtml = (items) => items.map((s) =>
  '<li><button type="button" class="dk-sec" data-act="sec" data-id="' + esc(s.id) + '" data-level="' + s.level + '"' +
    (s.id === D.sel ? ' aria-current="true" tabindex="0"' : ' tabindex="-1"') + '>' +
    '<span class="tt">' + esc(s.title || 'untitled') + '</span><span class="lv">' + esc(treeNote(s)) + '</span></button>' +
    (s.children && s.children.length ? '<ul>' + treeHtml(s.children) + '</ul>' : '') + '</li>').join('');

function drawTree() {
  const tree = $('tree');
  if (!tree) return;
  const hadFocus = tree.contains(document.activeElement);
  const items = bv.outline(D.doc);
  const count = (list) => list.reduce((n, s) => n + 1 + count(s.children || []), 0);
  $('secCount').textContent = count(items);
  tree.innerHTML = items.length ? treeHtml(items) : '<li class="dk-empty mg-muted">No sections yet: give a style the <b>chapter</b> role.</li>';
  const cur = tree.querySelector('[aria-current="true"]') || tree.querySelector('.dk-sec');
  if (cur) { cur.tabIndex = 0; if (hadFocus) cur.focus(); cur.scrollIntoView({ block: 'nearest' }); }
  // What can be done to the selected section.
  const sec = D.sel && D.doc.getElementById(D.sel);
  const can = { rename: !!sec, raise: sec && !!parentSec(sec), lower: sec && !!prevSec(sec), merge: sec && !!(prevSec(sec) || parentSec(sec)), remove: !!sec, undo: D.edits.length > 0, insert: !!sec, layout: !!sec };
  document.querySelectorAll('.dk-tools [data-act]').forEach((b) => { b.disabled = !can[b.dataset.act]; });
  if (sec) $('layoutSel').value = layoutOf(pageSecOf(sec));
}

function drawPage() {
  const n = D.page, p = D.analysis.pages[n - 1] || {};
  const mode = D.pageModes[n] || p.mode;
  $('pageNo').textContent = 'page ' + n + ' of ' + D.analysis.numPages;
  $('pageMode').innerHTML = MODES.map(([m, label, icon, title]) =>
    '<button type="button" class="mg-btn small" data-act="mode" data-mode="' + m + '" aria-pressed="' + (m === mode) + '" title="' + title + '">' +
      withIcon(m === mode ? 'check' : icon, label) + '</button>').join('');
  const note = $('pageNote'), said = MODES.find((x) => x[0] === p.suggested);
  note.textContent = !p.chars && mode === 'text' ? 'No text found on this page: it may be a scan. Make it a link to the original.'
    : said && p.suggested !== mode ? 'Duckling suggested ' + said[1] + ' for this page.' : '';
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

/** select picks a section (or the section holding el) and shows its page. */
function select(el, page) {
  if (!el) return;
  const sec = isSec(el) ? el : el.closest('section');
  D.sel = sec ? sec.id : '';
  D.page = page || (fromPdf(el) && +el.dataset.page) || D.page;
  drawTree();
  if ($('pageNo')) drawPage();
  drawPreview(el);
}

function goPage(n) {
  if (!D.analysis || n < 1 || n > D.analysis.numPages) return;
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
  D.dirty = true;
  afterEdit(before);
}

// ---- drawing, clicks and keys ---------------------------------------------------------------

export function draw(view) {
  view.innerHTML = D.step === 'styles' ? stylesView() : contentsView();
  if (D.step === 'styles') { drawPreview(null); return; }
  const el = (D.sel && D.doc.getElementById(D.sel)) || D.doc.querySelector('section') || atPage(D.page);
  if (el) select(el, D.sel ? D.page : 0);
  else { drawTree(); if ($('pageNo')) drawPage(); drawPreview(null); }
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
  layout(el) {
    const p = pageSecOf(D.doc.getElementById(D.sel));
    if (p && layoutOf(p) !== el.value) edit({ op: 'layout', id: p.id, layout: el.value });
  },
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
    if (D.edits.pop().op === 'insert') {
      D.inserts.pop().pdf.destroy();
      useLastInsert();
    }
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
