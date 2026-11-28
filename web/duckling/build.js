// Analysis + roles -> book.html (see docs/DUCKLING.md "The book").
// No DOM: runs in the browser and in Node.
import { fold } from '../bookview.js';
import { esc } from '../ui.js';
import { paragraphs } from './layout.js';

const LEVEL = { chapter: 1, section: 2, subsection: 3, entry: 4 };

export const pagePicture = (n, ext = 'webp') => `images/page-${String(n).padStart(4, '0')}.${ext}`;
// Picture pages are drawn this wide, capped so tall pages stay within what phone browsers can paint.
export function pictureSize(w, h, maxWidth = 1600) {
  const s = Math.min(maxWidth / w, Math.sqrt(16e6 / (w * h)));
  return { width: Math.round(w * s), height: Math.round(h * s) };
}

// pageModes: {pageNumber: 'text'|'picture'}, overriding each page's mode.
export function buildBook(analysis, { roles, pageModes = {}, title = 'Book', lang, nextId = 1, pictureExt = 'webp' } = {}) {
  const styles = Object.fromEntries(analysis.styles.map(s => [s.key, s]));
  roles ||= Object.fromEntries(analysis.styles.map(s => [s.key, s.role]));
  const roleOf = k => roles[k] || 'body';
  const body = analysis.styles.find(s => roleOf(s.key) === 'body')?.size || 10;
  // A heading is a whole line in heading styles (or big type, digits, punctuation).
  const lineRole = l => {
    const r = roleOf(l.s);
    if (l.repeat) return 'ignore';
    if (!(r in LEVEL)) return r;
    return l.runs.every(x => roleOf(x.s) in LEVEL || styles[x.s]?.size >= body * 1.3 || /^[\p{P}\p{N}\s]*$/u.test(x.t)) ? r : 'body';
  };

  const out = [], open = [], slugs = new Set(), pictures = [];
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
    while (open.length && open.at(-1) >= level) { out.push('</section>'); open.pop(); }
    out.push(`<section id="${slug(text)}" data-page="${page}">`, `<h${level} id="${id()}">${esc(text)}</h${level}>`);
    open.push(level);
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

  const flush = lines => {
    let list = null, box = false;
    const close = () => {
      if (list) out.push(`</${list}>`);
      if (box) out.push('</aside>');
      list = null; box = false;
    };
    for (const b of paragraphs(lines, lineRole, styles)) {
      const text = b.runs.map(r => r.t).join('').trim();
      if (!text) continue;
      // A "heading" longer than this is a bold paragraph, not a title.
      if (b.role in LEVEL && text.length <= 120) { close(); section(LEVEL[b.role], text, b.page); continue; }
      ensure(b.page);
      if (b.list !== list || (b.role === 'box') !== box) {
        close();
        if (b.role === 'box') { out.push(`<aside id="${id()}" class="box">`); box = true; }
        if (b.list) { out.push(`<${b.list} id="${id()}"${b.start > 1 ? ` start="${b.start}"` : ''}>`); list = b.list; }
      }
      out.push(b.list ? `<li>${inline(b.runs)}</li>` : `<p id="${id()}">${inline(b.runs)}</p>`);
    }
    close();
  };

  let lines = [];
  for (const p of analysis.pages) {
    const mode = pageModes[p.n] || p.mode;
    if (mode === 'text') { lines.push(...p.lines); continue; }
    flush(lines);
    lines = [];
    ensure(p.n);
    const { width, height } = pictureSize(p.width, p.height);
    out.push(`<figure class="page" id="${id()}" data-page="${p.n}"><img src="${pagePicture(p.n, pictureExt)}" width="${width}" height="${height}" alt=""></figure>`);
    pictures.push(p.n);
  }
  flush(lines);
  while (open.pop()) out.push('</section>');

  const html = `<!doctype html>
<html lang="${esc(lang || analysis.language || 'und')}">
<head><meta charset="utf-8"><title>${esc(title)}</title><meta name="duckling" content="1"></head>
<body>
${out.join('\n')}
</body>
</html>
`;
  return { html, pictures, nextId };
}
