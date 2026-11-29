// Analysis + roles -> book.html (see docs/DUCKLING.md "The book").
// No DOM: runs in the browser and in Node.
import { fold } from '../bookview.js';
import { esc } from '../ui.js';
import { paragraphs, join } from './layout.js';

const LEVEL = { chapter: 1, section: 2, subsection: 3, entry: 4 };

export const pagePicture = (n, ext = 'webp') => `images/page-${String(n).padStart(4, '0')}.${ext}`;
// Picture pages are drawn this wide, capped so tall pages stay within what phone browsers can paint.
export function pictureSize(w, h, maxWidth = 1600) {
  const s = Math.min(maxWidth / w, Math.sqrt(16e6 / (w * h)));
  return { width: Math.round(w * s), height: Math.round(h * s) };
}
// Cut-out images: at most three times their printed size.
export const figureSize = ([x0, y0, x1, y1], maxWidth = 1600) => pictureSize(x1 - x0, y1 - y0, Math.min(maxWidth, 3 * (x1 - x0)));

// pageModes: {pageNumber: 'text'|'picture'|'ignore'}, overriding each page's mode.
// taken: section ids already in the book this is inserted into; source: the file
// name an inserted PDF came from (marks its top-level sections).
export function buildBook(analysis, { roles, pageModes = {}, title = 'Book', lang, nextId = 1, pictureExt = 'webp', taken = new Set(), source } = {}) {
  const styles = Object.fromEntries(analysis.styles.map(s => [s.key, s]));
  roles ||= Object.fromEntries(analysis.styles.map(s => [s.key, s.role]));
  const roleOf = k => roles[k] || 'body';
  const body = analysis.styles.find(s => roleOf(s.key) === 'body')?.size || 10;
  // A heading is a whole line in heading styles (or big type, digits, punctuation).
  const lineRole = l => {
    const r = roleOf(l.s);
    if (l.repeat || r === 'ignore') return 'ignore';
    if (l.margin) return 'margin';
    if (l.box) return 'box';
    if (!(r in LEVEL)) return r;
    return l.runs.every(x => roleOf(x.s) in LEVEL || styles[x.s]?.size >= body * 1.3 || /^[\p{P}\p{N}\s]*$/u.test(x.t)) ? r : 'body';
  };

  const out = [], open = [], pages = [], slugs = new Set(taken), pictures = [], images = [];
  const id = () => 'b' + nextId++;
  const slug = t => {
    let s = fold(t).replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 60).replace(/^-+|-+$/g, '') || 'section';
    if (/^b\d+$/.test(s)) s = 's-' + s; // never the same as a block id
    let u = s;
    for (let i = 2; slugs.has(u); i++) u = `${s}-${i}`;
    slugs.add(u);
    return u;
  };
  const section = (level, text, page) => {
    while (open.length && open.at(-1).level >= level) { out.push('</section>'); open.pop(); }
    const added = source && !open.length ? ` class="added" data-source="${esc(source)}"` : '';
    const s = { level, at: out.length, entries: 0, up: open.findLast(o => o.level <= 3) };
    out.push(`<section id="${slug(text)}" data-page="${page}"${added}>`, `<h${level} id="${id()}">${esc(text)}</h${level}>`);
    if (level <= 3) pages.push(s); else if (s.up) s.up.entries++;
    open.push(s);
  };
  const ensure = page => { if (!open.length) section(1, title, page); };
  const inline = runs => {
    const parts = [];
    for (const r of runs) {
      const s = styles[r.s] || {}, f = `${s.bold ? 'b' : ''}${s.italic ? 'i' : ''}${s.smallCaps ? 'c' : ''}`;
      if (parts.at(-1)?.f === f) parts.at(-1).t += r.t; else parts.push({ f, t: r.t });
    }
    return parts.map(({ f, t }) => {
      let h = esc(t);
      if (f.includes('c')) h = `<span class="sc">${h}</span>`;
      if (f.includes('i')) h = `<em>${h}</em>`;
      if (f.includes('b')) h = `<strong>${h}</strong>`;
      return h;
    }).join('');
  };

  const trim = runs => runs.map((r, i) => ({ ...r, t: i ? (i === runs.length - 1 ? r.t.trimEnd() : r.t) : (runs.length === 1 ? r.t.trim() : r.t.trimStart()) }));
  const table = b => {
    const row = (cells, tag) => '<tr>' + cells.map(c => `<${tag}>${c ? inline(trim(c)) : ''}</${tag}>`).join('') + '</tr>';
    out.push(`<table id="${id()}">`, ...b.rows.map((r, i) => (b.head && !i ? `<thead>${row(r, 'th')}</thead>` : row(r, 'td'))), '</table>');
  };
  const figure = ({ box: at, caption }, page) => {
    const box = at.map(v => Math.round(v * 100) / 100), { width, height } = figureSize(box);
    const n = nextId, path = `images/${String(n).padStart(4, '0')}.${pictureExt}`;
    out.push(`<figure id="${id()}"><img src="${path}" width="${width}" height="${height}" alt="">${caption ? `<figcaption>${inline(trim(caption))}</figcaption>` : ''}</figure>`);
    images.push({ path, page, box });
  };

  const flush = lines => {
    let list = null, wrap = null;
    const closeList = () => { if (list) out.push(`</${list}>`); list = null; };
    const close = () => { closeList(); if (wrap) out.push('</aside>'); wrap = null; };
    for (const b of paragraphs(lines, lineRole, styles)) {
      if (b.role === 'figure') { if (!b.box || wrap !== 'box ' + b.box) close(); ensure(b.page); figure(b.figure, b.page); continue; }
      if (b.role === 'table') { closeList(); ensure(b.page); table(b); continue; }
      const text = b.runs.map(r => r.t).join('').trim();
      if (!text) continue;
      // A "heading" longer than this is a bold paragraph, not a title.
      if (b.role in LEVEL && text.length <= 120) { close(); section(LEVEL[b.role], text, b.page); continue; }
      ensure(b.page);
      // One aside per box or margin note; text in a box style makes one too.
      const w = b.margin ? 'margin ' + b.margin : b.box ? 'box ' + b.box : b.role === 'box' ? 'box' : null;
      if (w !== wrap) { close(); if (w) out.push(`<aside id="${id()}" class="${w.split(' ')[0]}">`); wrap = w; }
      if (b.list !== list) { closeList(); if (b.list) out.push(`<${b.list} id="${id()}"${b.start > 1 ? ` start="${b.start}"` : ''}>`); list = b.list; }
      out.push(b.list ? `<li>${inline(b.runs)}</li>` : `<p id="${id()}">${inline(b.runs)}</p>`);
    }
    close();
  };

  // A figure goes after the line it follows (at), with its caption lines.
  const marker = (f, p) => {
    const cap = (f.caption || []).map(i => p.lines[i]).filter(l => lineRole(l) !== 'ignore');
    const caption = cap.length ? cap.slice(1).reduce((runs, l) => (join(runs, l.runs), runs), cap[0].runs.map(r => ({ ...r }))) : null;
    return { figure: { box: f.box, caption }, page: p.n, runs: [], box: f.inBox };
  };
  let lines = [];
  for (const p of analysis.pages) {
    const mode = pageModes[p.n] || p.mode;
    if (mode === 'ignore') continue;
    if (mode === 'text') {
      const figs = p.figures || [];
      for (const f of figs) if (f.at < 0) lines.push(marker(f, p));
      p.lines.forEach((l, i) => { lines.push(l); for (const f of figs) if (f.at === i) lines.push(marker(f, p)); });
      continue;
    }
    flush(lines);
    lines = [];
    ensure(p.n);
    const { width, height } = pictureSize(p.width, p.height);
    out.push(`<figure class="page" id="${id()}" data-page="${p.n}"><img src="${pagePicture(p.n, pictureExt)}" width="${width}" height="${height}" alt=""></figure>`);
    pictures.push(p.n);
  }
  flush(lines);
  while (open.pop()) out.push('</section>');
  // A page with three or more entries is suggested as cards; a page inside one that isn't says so.
  for (const s of pages) {
    const layout = s.entries >= 3 ? 'cards' : s.up?.entries >= 3 ? 'one' : '';
    if (layout) out[s.at] = out[s.at].replace(/>$/, ` data-layout="${layout}">`);
  }

  const html = `<!doctype html>
<html lang="${esc(lang || analysis.language || 'und')}">
<head><meta charset="utf-8"><title>${esc(title)}</title><meta name="duckling" content="1"></head>
<body>
${out.join('\n')}
</body>
</html>
`;
  return { html, pictures, images, nextId };
}
