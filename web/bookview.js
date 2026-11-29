// Books (.duck): reading book.html, drawing it, searching it and exporting
// parts of it. Shared by the reader (viewer/book.js) and Duckling's preview,
// so a book looks the same in both. No MotherGoose state here: callers pass
// the parsed book and say how to find its pictures.
//
// A book's HTML comes from a file anyone could have put in the data folder,
// and it is shown inside MotherGoose's own origin. So it is parsed inert
// (DOMParser) and cleaned against an allowlist, the same way inject.js
// cleans HTML typed by players: no scripts, handlers, frames, forms, styles
// or outside addresses. Pictures may only come from the book's images/.
import { esc } from './ui.js';

const KEEP_TAGS = new Set(('SECTION ASIDE FIGURE FIGCAPTION IMG H1 H2 H3 H4 H5 H6 P UL OL LI DL DT DD TABLE CAPTION ' +
  'COLGROUP COL THEAD TBODY TFOOT TR TD TH STRONG EM B I U S SPAN BR SUB SUP SMALL A BLOCKQUOTE HR').split(' '));
// Removed with everything inside them; other unknown tags are unwrapped.
const DROP_TAGS = new Set(('APPLET AUDIO BASE BUTTON CANVAS DATALIST DIALOG EMBED FORM FRAME FRAMESET IFRAME INPUT LINK ' +
  'MATH META NOEMBED NOFRAMES NOSCRIPT OBJECT OPTGROUP OPTION PARAM PICTURE PLAINTEXT PORTAL SCRIPT SELECT SLOT ' +
  'SOURCE STYLE SVG TEMPLATE TEXTAREA TITLE TRACK VIDEO XMP').split(' '));
const KEEP_ATTRS = {
  '*': ['id', 'class', 'lang', 'dir', 'title'],
  SECTION: ['data-page', 'data-source', 'data-layout'],
  FIGURE: ['data-page'],
  IMG: ['src', 'alt', 'width', 'height'],
  A: ['href'],
  OL: ['start', 'type'],
  TD: ['colspan', 'rowspan'],
  TH: ['colspan', 'rowspan', 'scope'],
  COL: ['span'],
  COLGROUP: ['span']
};
const IMG_PATH = /^images\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:webp|png|jpe?g)$/i;
const HEADING = /^H[1-6]$/;
const LAYOUTS = ['one', 'two', 'cards'];

function cleanTree(parent) {
  let node = parent.firstChild;
  while (node) {
    const next = node.nextSibling;
    if (node.nodeType === 1) {
      const tag = node.nodeName.toUpperCase();
      if (DROP_TAGS.has(tag) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
        node.remove();
      } else if (!KEEP_TAGS.has(tag)) {
        cleanTree(node);
        while (node.firstChild) parent.insertBefore(node.firstChild, node);
        node.remove();
      } else {
        const keep = KEEP_ATTRS['*'].concat(KEEP_ATTRS[tag] || []);
        for (const a of Array.from(node.attributes)) {
          const n = a.name.toLowerCase();
          let ok = keep.includes(n);
          if (ok && n === 'src') ok = IMG_PATH.test(a.value) && !a.value.includes('..');
          if (ok && n === 'href') ok = a.value.charAt(0) === '#';   // links within the book only
          if (!ok) node.removeAttribute(a.name);
        }
        if (tag === 'IMG' && !node.hasAttribute('src')) node.remove();
        else cleanTree(node);
      }
    } else if (node.nodeType !== 3) {
      node.remove();   // comments, processing instructions
    }
    node = next;
  }
}

/** parseBook reads book.html into an inert, cleaned Document. */
export function parseBook(htmlText) {
  const doc = new DOMParser().parseFromString(String(htmlText || ''), 'text/html');
  const title = (doc.title || '').trim();
  const lang = doc.documentElement.getAttribute('lang') || '';
  cleanTree(doc.body);
  // A fresh head: only what the book needs, nothing from the file.
  doc.head.textContent = '';
  const t = doc.createElement('title');
  t.textContent = title;
  doc.head.appendChild(t);
  for (const a of Array.from(doc.documentElement.attributes)) doc.documentElement.removeAttribute(a.name);
  if (/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(lang)) doc.documentElement.setAttribute('lang', lang);
  for (const a of Array.from(doc.body.attributes)) doc.body.removeAttribute(a.name);
  return doc;
}

// ---- structure ---------------------------------------------------------------------

const childSections = (el) => Array.from(el.children).filter((c) => c.tagName === 'SECTION');
const headingOf = (sec) => { const h = sec.firstElementChild; return h && HEADING.test(h.tagName) ? h : null; };
const sectionTitle = (sec) => { const h = headingOf(sec); return h ? textOf(h).trim() : ''; };

/** outline is the book's tree of sections, from their headings. */
export function outline(doc) {
  const walk = (el) => childSections(el).map((sec) => {
    const h = headingOf(sec);
    return {
      id: sec.id, title: sectionTitle(sec) || 'untitled', level: h ? +h.tagName.charAt(1) : 1,
      page: parseInt(sec.getAttribute('data-page'), 10) || null, children: walk(sec)
    };
  });
  return walk(doc.body);
}

const levelOf = (sec) => { const h = headingOf(sec); return h ? +h.tagName.charAt(1) : 0; };
// A page is an h1–h3 section, or a top-level one whatever its heading; the
// other sections (h4 entries) stay on the page around them.
const isPageSec = (sec) => { const l = levelOf(sec); return (l >= 1 && l <= 3) || !sec.parentElement || !sec.parentElement.closest('section'); };

/**
 * pages lists the book's pages in reading order:
 * [{ id, title, level, path: [titles above], parent: page id or '', layout }].
 */
export function pages(doc) {
  const list = [];
  const walk = (el, parent, path) => childSections(el).forEach((sec) => {
    if (!isPageSec(sec)) { walk(sec, parent, path); return; }
    const p = { id: sec.id, title: sectionTitle(sec) || 'untitled', level: levelOf(sec) || 1, path, parent, layout: layoutOf(doc, sec.id) };
    list.push(p);
    walk(sec, sec.id, path.concat([p.title]));
  });
  walk(doc.body, '', []);
  return list;
}

/** pageOf is the id of the page that shows a section or block ('' if none). */
export function pageOf(doc, elementId) {
  const el = elementId ? doc.getElementById(elementId) : null;
  for (let s = el && el.closest('section'); s; s = s.parentElement && s.parentElement.closest('section')) if (isPageSec(s)) return s.id;
  return '';
}

/** layoutOf is the layout Duckling suggests for a page: data-layout on it or above it, else 'one'. */
export function layoutOf(doc, pageId) {
  const el = doc.getElementById(pageId);
  const at = el && el.closest('[data-layout]');
  const v = at ? at.getAttribute('data-layout') : '';
  return LAYOUTS.includes(v) ? v : 'one';
}

/** blockText is the text a note's offsets count in (UTF-16 indices). */
export const blockText = (el) => el.textContent;

// pageClone copies a section without the pages nested in it (they are pages
// of their own). The copy stays in the book's inert document until its
// pictures point somewhere real: in the live one they would load at once.
function pageClone(doc, id) {
  const src = doc.getElementById(id);
  if (!src || src.tagName !== 'SECTION') return null;
  const sec = src.cloneNode(true);
  Array.from(sec.querySelectorAll('section')).filter((s) => { const l = levelOf(s); return l >= 1 && l <= 3; }).forEach((s) => s.remove());
  if (src.closest('section.added')) sec.classList.add('added');
  return sec;
}

// shown turns a copied section's ids into data-id (so a book's ids can't
// clash with the page's own) and points its pictures at resolveImg.
function shown(container, doc, sec, resolveImg) {
  if (!container.closest('.book')) container.classList.add('book');
  const lang = doc.documentElement.getAttribute('lang');
  if (lang) container.setAttribute('lang', lang);
  const byId = new Map();
  for (const el of [sec].concat(Array.from(sec.querySelectorAll('[id]')))) {
    byId.set(el.id, el);
    el.setAttribute('data-id', el.id);
    el.removeAttribute('id');
  }
  for (const img of sec.querySelectorAll('img')) {
    img.setAttribute('src', resolveImg ? resolveImg(img.getAttribute('src')) : img.getAttribute('src'));
    img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
  }
  container.appendChild(sec);
  return byId;
}

/**
 * renderPage draws one page: its heading, its blocks and its entries, not
 * the pages under it. layout overrides the book's data-layout; notes
 * ({ 'note:<block>' or 'note:<block>@<start>-<end>': text }) are drawn as
 * .bk-noted (data-note: the keys, space-separated). Returns the drawn
 * section, or null.
 */
export function renderPage(container, doc, pageId, { resolveImg, layout, notes } = {}) {
  container.textContent = '';
  const sec = pageClone(doc, pageId);
  if (!sec) return null;
  sec.setAttribute('data-layout', LAYOUTS.includes(layout) ? layout : layoutOf(doc, pageId));
  const byId = shown(container, doc, sec, resolveImg);
  if (notes) markNotes(byId, notes);
  return sec;
}

const NOTE_KEY = /^(?:note:)?([^@]+)(?:@(\d+)-(\d+))?$/;
function markNotes(byId, notes) {
  for (const key of Object.keys(notes)) {
    const m = NOTE_KEY.exec(key);
    const el = m && typeof notes[key] === 'string' && notes[key] ? byId.get(m[1]) : null;
    if (!el) continue;
    const k = key.startsWith('note:') ? key : 'note:' + key;
    // Offsets that don't fit the block any more fall back to the whole block.
    if (m[2] !== undefined && +m[2] < +m[3] && +m[3] <= blockText(el).length && markRange(el, +m[2], +m[3], k)) continue;
    el.classList.add('bk-noted', 'whole');
    el.setAttribute('data-note', ((el.getAttribute('data-note') || '') + ' ' + k).trim());
    el.tabIndex = 0;
  }
}

// markRange wraps the text from start to end (offsets in blockText) in
// spans, one per text node it crosses. False when only spaces are there.
function markRange(el, start, end, key) {
  const segs = [];
  let pos = 0;
  const w = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t; (t = w.nextNode());) {
    const a = Math.max(start, pos), b = Math.min(end, pos + t.data.length);
    if (a < b && /\S/.test(t.data.slice(a - pos, b - pos))) segs.push([t, a - pos, b - pos]);
    pos += t.data.length;
  }
  segs.forEach(([t, a, b], i) => {
    let node = t;
    if (a > 0) node = node.splitText(a);
    if (b - a < node.data.length) node.splitText(b - a);
    const span = el.ownerDocument.createElement('span');
    span.className = 'bk-noted';
    span.setAttribute('data-note', key);
    if (!i) span.tabIndex = 0;
    node.replaceWith(span);
    span.appendChild(node);
  });
  return segs.length > 0;
}

/**
 * renderSection draws one section with everything under it (Duckling's
 * preview). Ids become data-id, so a book's ids can't
 * clash with the page's own. resolveImg(path) gives a picture's address.
 * It returns the drawn section, or null when there is no such section.
 */
export function renderSection(container, doc, sectionId, { resolveImg } = {}) {
  container.textContent = '';
  const src = doc.getElementById(sectionId);
  if (!src || src.tagName !== 'SECTION') return null;
  const sec = src.cloneNode(true);   // inert until shown() has pointed its pictures
  shown(container, doc, sec, resolveImg);
  return sec;
}

// ---- search ----------------------------------------------------------------------------

const SPECIAL = { 'ß': 'ss', 'ẞ': 'ss', 'æ': 'ae', 'Æ': 'ae', 'ø': 'o', 'Ø': 'o', 'œ': 'oe', 'Œ': 'oe', 'ł': 'l', 'Ł': 'l', 'đ': 'd', 'Đ': 'd', 'ı': 'i' };
const SPECIAL_RE = /[ßẞæÆøØœŒłŁđĐı]/g;
const MARKS = /\p{M}/gu;

/** fold is a string as search compares it: no case, accents or ß. */
export function fold(str) {
  return String(str || '').replace(SPECIAL_RE, (c) => SPECIAL[c]).normalize('NFKD').replace(MARKS, '').toLowerCase();
}

// foldMap folds s and says, for each folded character, where it came from,
// so a match found in the folded text can be marked in the original.
function foldMap(s) {
  let out = '';
  const at = [];
  let i = 0;
  for (const ch of s) {
    const f = fold(ch);
    out += f;
    for (let k = 0; k < f.length; k++) at.push(i);
    i += ch.length;
  }
  at.push(i);
  return { text: out, at };
}

// Text with a space wherever a block or line break separates words.
const BREAKS = /^(?:BR|P|LI|TD|TH|TR|DT|DD|FIGCAPTION|CAPTION|H[1-6]|ASIDE|FIGURE|BLOCKQUOTE|UL|OL|TABLE)$/;
function textOf(el) {
  let out = '';
  const walk = (n) => {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) out += c.data;
      else if (c.nodeType === 1) {
        const b = BREAKS.test(c.tagName);
        if (b) out += ' ';
        walk(c);
        if (b) out += ' ';
      }
    }
  };
  walk(el);
  return out.replace(/\s+/g, ' ');
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const WORD = /[\p{L}\p{N}]+/gu;

// terms turns a query into regular expressions over folded text: each word
// matches the start of a word; "a phrase" matches those words in a row.
function terms(query) {
  const out = [];
  const add = (words, phrase) => {
    if (!words.length) return;
    // (^|non-letter) rather than a lookbehind, which older phones lack: group 1
    // is that character, so a match's text starts after it.
    out.push(new RegExp('(^|[^\\p{L}\\p{N}])' + words.map(escRe).join('[^\\p{L}\\p{N}]+') + (phrase ? '(?![\\p{L}\\p{N}])' : ''), 'gu'));
  };
  const q = fold(query);
  const rest = q.replace(/"([^"]*)"?/g, (m, p) => { add(p.match(WORD) || [], true); return ' '; });
  for (const w of rest.match(WORD) || []) add([w], false);
  return out;
}
const has = (re, s) => { re.lastIndex = 0; return re.test(s); };

// What search reads of a book, worked out once per book.
const indexes = new WeakMap();
function indexOf(doc) {
  let idx = indexes.get(doc);
  if (idx) return idx;
  const sections = [];
  const walk = (el, parent) => childSections(el).forEach((sec) => {
    const h = headingOf(sec);
    const blocks = Array.from(sec.children).filter((c) => c.tagName !== 'SECTION' && c !== h)
      .map((b) => ({ id: b.id, text: textOf(b).trim() })).filter((b) => b.text || b.id);
    const s = { id: sec.id, title: sectionTitle(sec), head: fold(sectionTitle(sec)), headId: h ? h.id : '', blocks, parent, children: [] };
    s.own = fold(blocks.map((b) => b.text).join(' '));
    s.order = sections.length;
    sections.push(s);
    if (parent) parent.children.push(s);
    walk(sec, s);
  });
  walk(doc.body, null);
  idx = { sections };
  indexes.set(doc, idx);
  return idx;
}

// snippet is about 160 characters of text around the first match, escaped,
// with every match in it marked.
function snippet(text, res) {
  const m = foldMap(text);
  const spans = [];
  for (const re of res) {
    re.lastIndex = 0;
    let x;
    while ((x = re.exec(m.text))) {
      spans.push([m.at[x.index + x[1].length], m.at[x.index + x[0].length]]);
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  const first = spans.length ? spans[0][0] : 0;
  let from = Math.max(0, first - 60);
  if (from > 0) { const sp = text.indexOf(' ', from); if (sp > 0 && sp < first) from = sp + 1; }
  let to = Math.min(text.length, from + 160);
  if (to < text.length) { const sp = text.lastIndexOf(' ', to); if (sp > first) to = sp; }
  let out = from > 0 ? '…' : '', pos = from;
  for (const [a, b] of spans) {
    if (a < pos || b > to) continue;
    out += esc(text.slice(pos, a)) + '<mark>' + esc(text.slice(a, b)) + '</mark>';
    pos = b;
  }
  return out + esc(text.slice(pos, to)) + (to < text.length ? '…' : '');
}

/**
 * search finds the smallest sections holding every word of the query. A
 * section's headings (its own and those above it) count as its text, and
 * so do the notes on its blocks (notes: { blockId: text }). Results whose
 * own heading matches come first, then book order. Each has a snippet
 * (escaped HTML, matches in <mark>), blockId (the block it came from) and
 * pageId (the page showing that block).
 */
export function search(doc, query, notes = {}) {
  const res = terms(query);
  if (!res.length) return [];
  const { sections } = indexOf(doc);
  const noteText = (s) => fold(s.blocks.concat(s.headId ? [{ id: s.headId }] : []).map((b) => notes[b.id] || '').join(' '));
  // Bottom-up: which terms each section's whole subtree holds.
  const inTree = new Map();
  for (let i = sections.length - 1; i >= 0; i--) {
    const s = sections[i];
    const own = s.head + ' ' + s.own + ' ' + noteText(s);
    inTree.set(s, res.map((re, k) => has(re, own) || s.children.some((c) => inTree.get(c)[k])));
  }
  const inPath = (s, k) => { for (let p = s.parent; p; p = p.parent) if (has(res[k], p.head)) return true; return false; };
  const matches = (s) => res.every((re, k) => inTree.get(s)[k] || inPath(s, k));
  const out = [];
  for (const s of sections) {
    if (!matches(s) || s.children.some(matches)) continue;
    const headHits = res.filter((re) => has(re, s.head)).length;
    // The block with the most matching words, notes included.
    let best = null, bestN = 0;
    const consider = (id, text) => {
      const n = res.filter((re) => has(re, fold(text))).length;
      if (n > bestN) { best = { id, text }; bestN = n; }
    };
    const scan = (x) => {
      x.blocks.forEach((b) => { consider(b.id, b.text); if (notes[b.id]) consider(b.id, 'note: ' + notes[b.id]); });
      if (x.headId && notes[x.headId]) consider(x.headId, 'note: ' + notes[x.headId]);
      x.children.forEach(scan);
    };
    scan(s);
    if (!best) best = { id: s.headId, text: (s.blocks[0] && s.blocks[0].text) || '' };
    const path = [];
    for (let p = s.parent; p; p = p.parent) path.unshift(p.title);
    out.push({
      sectionId: s.id, title: s.title || 'untitled', path, blockId: best.id || s.headId, pageId: pageOf(doc, best.id || s.id),
      snippet: snippet(best.text, res), score: headHits * 10 + bestN, order: s.order, headHits
    });
  }
  out.sort((a, b) => b.headHits - a.headHits || a.order - b.order);
  out.forEach((r) => { delete r.order; delete r.headHits; });
  return out;
}

/**
 * highlight marks the words of a query found in a drawn element (<mark>),
 * and returns the first mark, or null. Matches across tags aren't marked.
 */
export function highlight(el, query) {
  const res = terms(query);
  const nodes = [];
  const w = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t; (t = w.nextNode());) nodes.push(t);
  let first = null;
  for (const t of nodes) {
    const m = foldMap(t.data);
    const spans = [];
    for (const re of res) {
      re.lastIndex = 0;
      let x;
      while ((x = re.exec(m.text))) spans.push([m.at[x.index + x[1].length], m.at[x.index + x[0].length]]);
    }
    spans.sort((a, b) => a[0] - b[0]);
    // From the end, so the offsets before stay right; overlaps are skipped.
    let end = Infinity, earliest = null;
    for (let i = spans.length - 1; i >= 0; i--) {
      const [a, b] = spans[i];
      if (b > end || a >= b) continue;
      const mid = t.splitText(a);
      mid.splitText(b - a);
      const mk = el.ownerDocument.createElement('mark');
      mid.replaceWith(mk);
      mk.appendChild(mid);
      end = a;
      earliest = mk;
    }
    if (!first) first = earliest;
  }
  return first;
}

// ---- export ------------------------------------------------------------------------------

/**
 * exportHTML makes one standalone page of some sections (with everything
 * under them), in book order: pictures inlined as data: URLs, MotherGoose's
 * tokens and the book styles inlined, and following the theme when
 * MotherGoose serves it. It passes MotherGoose's self-contained check.
 */
export function exportHTML(doc, sectionIds, { title = '', lang = '', resolveImg } = {}) {
  return exportParts([{ doc, ids: sectionIds, resolveImg, whole: true }], title, lang);
}

/**
 * exportPages is exportHTML for pages and entries as the reader shows them
 * (a page without the pages under it), from one book or several:
 * parts = [{ doc, ids, resolveImg, layout }] (layout: the reader's override).
 */
export function exportPages(parts, { title = '', lang = '' } = {}) {
  return exportParts(parts, title, lang);
}

async function exportParts(parts, title, lang) {
  const [tokens, bookCss] = await Promise.all(['/_mg/tokens.css', '/_mg/book.css'].map((u) =>
    fetch(u).then((r) => { if (!r.ok) throw new Error('Couldn\'t load ' + u); return r.text(); })));
  const l = lang || parts[0].doc.documentElement.getAttribute('lang') || 'en';
  const main = document.createElement('main');
  main.className = 'book';
  const imgs = [];
  parts.forEach((p, n) => {
    const want = new Set(p.ids);
    const out = [];
    // In book order; what an earlier pick already holds isn't added twice.
    for (const s of Array.from(p.doc.querySelectorAll('section')).filter((x) => want.has(x.id))) {
      if (out.some((o) => o.id === s.id || o.querySelector('#' + CSS.escape(s.id)))) continue;
      const sec = p.whole ? s.cloneNode(true) : pageClone(p.doc, s.id);
      if (!p.whole) sec.setAttribute('data-layout', LAYOUTS.includes(p.layout) ? p.layout : layoutOf(p.doc, s.id));
      out.push(sec);
    }
    const partLang = p.doc.documentElement.getAttribute('lang');
    out.forEach((sec) => {
      if (partLang && partLang !== l) sec.setAttribute('lang', partLang);
      // Several books can share ids: each book's get its own prefix.
      if (parts.length > 1) {
        for (const el of [sec].concat(Array.from(sec.querySelectorAll('[id]')))) el.id = 'k' + n + '-' + el.id;
        sec.querySelectorAll('a[href^="#"]').forEach((a) => a.setAttribute('href', '#k' + n + '-' + a.getAttribute('href').slice(1)));
      }
      sec.querySelectorAll('img').forEach((img) => {
        const url = p.resolveImg ? p.resolveImg(img.getAttribute('src')) : img.getAttribute('src');
        img.removeAttribute('src');   // until its data: URL is in: in the live document it would load
        imgs.push([img, url]);
      });
      main.appendChild(sec);
    });
  });
  // Links to parts of the book that aren't in this page go nowhere.
  const ids = new Set(Array.from(main.querySelectorAll('[id]')).map((e) => e.id));
  main.querySelectorAll('a[href]').forEach((a) => { if (!ids.has(a.getAttribute('href').slice(1))) a.removeAttribute('href'); });
  const cache = new Map();
  await Promise.all(imgs.map(async ([img, url]) => {
    if (!cache.has(url)) cache.set(url, dataURL(url));
    img.setAttribute('src', await cache.get(url));
  }));
  return '<!doctype html>\n<html lang="' + esc(l) + '">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="mothergoose" content="theme">\n' +
    '<title>' + esc(title || parts[0].doc.title || 'Book') + '</title>\n' +
    // Fonts are left out: their files can't be inside the page. MotherGoose
    // adds them back when it serves the page; on its own it uses the fallbacks.
    '<style>\n' + tokens.replace(/@font-face\s*\{[^}]*\}/g, '') + '\n</style>\n<style>\n' + bookCss + '\n</style>\n</head>\n' +
    '<body class="book-page">\n' + main.outerHTML + '\n</body>\n</html>\n';
}

async function dataURL(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('Couldn\'t load a picture of the book (' + r.status + ')');
  const blob = await r.blob();
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}
