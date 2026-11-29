// Reads a PDF with PDF.js into an Analysis: each page's lines in reading order,
// the text styles with guessed roles, the bookmarks and the language.
// Runs in the browser and in Node; no DOM.
import { layoutPage, markRepeats, lineText, fold, within } from './layout.js';
import { styleTable, guessRoles } from './styles.js';

// PDF.js 4.10 operator codes, so this module doesn't need the library itself.
const OP = { save: 10, restore: 11, transform: 12, formBegin: 74, formEnd: 75, path: 91, rectangle: 19 };
const IMAGE_OPS = new Set([83, 85, 86, 88]);
const FILLS = new Set([22, 23, 24, 25, 26, 27]);
// Coordinates each path operator takes: moveTo, lineTo, curveTo, curveTo2, curveTo3, closePath, rectangle.
const PATH_ARGS = { 13: 2, 14: 2, 15: 6, 16: 4, 17: 4, 18: 0, 19: 4 };
const BOLD = /bold|black|heavy|semibold|demi/i;
const ITALIC = /italic|oblique/i;
const TAGS = /^(H\d?|P|LI|Lbl|LBody|Caption|Note|TD|TH|Figure)$/;

const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];

export async function readPdf(pdfDoc, { onProgress, signal } = {}) {
  const numPages = pdfDoc.numPages, pages = [];
  for (let n = 1; n <= numPages; n++) {
    signal?.throwIfAborted();
    const page = await pdfDoc.getPage(n);
    try { pages.push(await readPage(page, n)); } finally { page.cleanup(); }
    onProgress?.(n, numPages);
  }
  const outline = await readOutline(pdfDoc);
  const flat = [];
  (function walk(items) { for (const it of items) { flat.push(it); walk(it.children); } })(outline);
  // Bookmarks are trusted when most titles are printed on the page they point to
  // (Kodex's two bookmarks are file names).
  const found = flat.filter(it => pages[it.page - 1]?.key.includes(fold(it.title.replace(/^\s*[\divxlc]+[.)]?\s+/i, '')))).length;
  const outlineTrusted = flat.length >= 2 && found >= flat.length * 0.6;

  markRepeats(pages);
  // Body size from all pages, then text or picture per page.
  const sizes = {};
  for (const p of pages) for (const [s, c] of Object.entries(p.sizes)) sizes[s] = (sizes[s] || 0) + c;
  const body = +Object.keys(sizes).reduce((a, b) => (sizes[b] > sizes[a] ? b : a), 10);
  for (const p of pages) {
    const tiny = Object.entries(p.sizes).reduce((a, [s, c]) => a + (s < body * 0.6 ? c : 0), 0);
    p.suggested = p.chars < 80 || (tiny + p.rotated) > p.chars * 0.35 ? 'picture' : skipped(p) ? 'ignore' : 'text';
    p.mode = p.suggested;
  }
  figures(pages, body);
  // The words first: Memento's details say Italian (its publisher's language).
  let language = guessLanguage(pages);
  if (language === 'und') language = ((await pdfDoc.getMetadata().catch(() => null))?.info?.Language || 'und').split('-')[0].toLowerCase();
  for (const p of pages) { delete p.key; delete p.sizes; }
  const analysis = { numPages, outline, outlineTrusted, language, pages, styles: styleTable(pages) };
  const roles = guessRoles(analysis);
  for (const s of analysis.styles) s.role = roles[s.key];
  return analysis;
}

async function readPage(page, n) {
  const vp = page.getViewport({ scale: 1 });
  const ops = await page.getOperatorList(); // also loads the fonts into commonObjs
  const tc = await page.getTextContent({ includeMarkedContent: true });
  // Tagged PDFs: marked content id -> the nearest meaningful structure role (H1, P, LI…),
  // skipping wrappers such as Chromium's NonStruct.
  const tagOf = new Map();
  (function walk(node, role) {
    if (TAGS.test(node?.role)) role = node.role;
    for (const c of node?.children || []) if (c.type === 'content') tagOf.set(c.id, role); else walk(c, role);
  })(await page.getStructTree().catch(() => null), '');

  const runs = [], turned = {}, tags = [], sizes = {};
  let chars = 0, rotated = 0;
  for (const it of tc.items) {
    if (it.type) {
      if (it.type === 'endMarkedContent') tags.pop(); else tags.push(tagOf.get(it.id) || it.tag);
      continue;
    }
    const k = it.str.replace(/\s/g, '').length;
    if (!k) continue;
    chars += k;
    const m = mul(vp.transform, it.transform), size = Math.hypot(m[2], m[3]), len = Math.hypot(m[0], m[1]) || 1;
    const dx = m[0] / len, dy = m[1] / len;
    // Text at a slant is only counted (it can make the page a picture), not read.
    if (Math.abs(dx) > 0.02 && Math.abs(dy) > 0.02) { rotated += k; continue; }
    const f = page.commonObjs.has(it.fontName) ? page.commonObjs.get(it.fontName) : null;
    const font = (f?.name || tc.styles[it.fontName]?.fontFamily || 'unknown').replace(/^[A-Z]{6}\+/, '');
    const rs = Math.round(size * 2) / 2;
    sizes[rs] = (sizes[rs] || 0) + k;
    const run = { t: it.str, x: m[4], base: m[5], w: it.width, size, font, bold: !!f?.bold || BOLD.test(font), italic: !!f?.italic || ITALIC.test(font), tag: tags.findLast(Boolean) };
    if (Math.abs(dy) <= 0.02 && dx > 0) { runs.push(run); continue; }
    // Turned text (a table set sideways) is turned upright: coordinates along and across its direction.
    (turned[Math.round(Math.atan2(dy, dx) / (Math.PI / 2))] ||= []).push({ ...run, x: dx * m[4] + dy * m[5], base: -dy * m[4] + dx * m[5], at: [m[4], m[5]] });
  }
  const g = graphics(ops, vp.transform);
  const full = b => b.w >= vp.width * 0.9 && b.h >= vp.height * 0.9;
  const images = g.images.filter(b => !full(b));
  const backs = images.concat(g.shapes.filter(b => b.w >= 40 && b.h >= 20 && !full(b)));
  const marks = g.images.concat(g.shapes).filter(b => b.w <= 30 && b.h <= 30 && b.w >= 2 && b.h >= 2);
  const lines = layoutPage(runs, vp.width, { backs, marks });
  // Images with text on them (a banner, a box) aren't figures. A caption may overlap
  // the bottom, and short lines of text wrapped around a picture may fall inside it.
  const on = (b, [x, y]) => x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h, sideways = Object.values(turned).flat();
  for (const b of images) {
    const ls = lines.filter(l => l.x < b.x + b.w && l.x1 > b.x && (l.top + l.bottom) / 2 > b.y && (l.top + l.bottom) / 2 < b.y + 0.75 * b.h && /\p{L}/u.test(lineText(l)));
    b.text = ls.filter(l => within(b, l)).length * 2 > ls.length || sideways.some(r => on(b, r.at));
  }
  for (const group of Object.values(turned)) {
    const offset = lines.length ? Math.max(...lines.map(l => l.region)) + 1 : 0;
    // shortcut: turned text is read after the page's upright text and without its boxes or bullets; place it by position if books need that.
    for (const l of layoutPage(group, vp.height)) { l.region += offset; if (l.table) l.table += offset; l.turned = true; lines.push(l); }
  }
  for (const l of lines) {
    l.page = n;
    if (l.tag === 'Artifact') l.repeat = true; // tagged headers, footers and page numbers
  }
  return {
    n, width: vp.width, height: vp.height, mode: 'text', suggested: 'text', chars, rotated,
    lines, images, sizes, key: fold(lines.map(lineText).join('')),
  };
}

// Where images and filled shapes are drawn (top-down page points), following
// the transform stack of the operator list. Images carry a key (their pixel
// size) to spot the same picture on other pages.
function graphics(ops, vt) {
  const images = [], shapes = [], stack = [];
  let ctm = vt;
  const box = (x0, y0, x1, y1) => {
    const xs = [x0, x1, x0, x1].map((x, i) => ctm[0] * x + ctm[2] * (i < 2 ? y0 : y1) + ctm[4]);
    const ys = [x0, x1, x0, x1].map((x, i) => ctm[1] * x + ctm[3] * (i < 2 ? y0 : y1) + ctm[5]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  };
  ops.fnArray.forEach((fn, i) => {
    const a = ops.argsArray[i];
    if (fn === OP.save || fn === OP.formBegin) stack.push(ctm);
    if (fn === OP.restore || fn === OP.formEnd) ctm = stack.pop() || ctm;
    else if (fn === OP.transform) ctm = mul(ctm, a);
    else if (fn === OP.formBegin && a[0]) ctm = mul(ctm, a[0]);
    else if (IMAGE_OPS.has(fn)) {
      const img = typeof a[0] === 'string' ? { width: a[1], height: a[2] } : a[0] || {};
      images.push({ ...box(0, 0, 1, 1), key: img.width + 'x' + img.height });
    } else if (FILLS.has(fn) && ops.fnArray[i - 1] === OP.path) {
      // PDF.js's own path bounds leave out curves, so they are measured here.
      const [kinds, args] = ops.argsArray[i - 1], xs = [], ys = [];
      let k = 0;
      for (const op of kinds) {
        const n = PATH_ARGS[op] ?? 0, c = args.slice(k, k + n);
        k += n;
        if (op === OP.rectangle) { xs.push(c[0], c[0] + c[2]); ys.push(c[1], c[1] + c[3]); } else for (let j = 0; j < n; j += 2) { xs.push(c[j]); ys.push(c[j + 1]); }
      }
      if (xs.length) shapes.push(box(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)));
    }
  });
  return { images, shapes };
}

// Pages to leave out of the book (the referee can take them back): a printed
// table of contents, and the credits.
const SKIP_TITLES = new Set(['inhalt', 'inhaltsverzeichnis', 'contents', 'tableofcontents', 'sommaire', 'indice', 'impressum', 'credits', 'imprint', 'colophon', 'mentionslegales', 'crediti', 'creditos']);
function skipped(p) {
  const ls = p.lines.filter(l => !l.repeat && /\p{L}{3}/u.test(lineText(l)));
  if (ls.some(l => SKIP_TITLES.has(fold(lineText(l))))) return true;
  // Mostly lines ending in a page number, the numbers going up (not a table of values).
  const nums = p.lines.filter(l => !l.repeat).map(l => lineText(l).match(/(?:^|[\s.…·_])(\d{1,4})$/)?.[1]).filter(Boolean).map(Number);
  return nums.length >= 10 && nums.length >= ls.length * 0.5 && nums.filter((v, i) => i && v >= nums[i - 1]).length >= (nums.length - 1) * 0.7;
}

// Figures: images that aren't backgrounds, too small, under text, or repeated
// across pages (ornaments). Each gets its caption (small or italic lines just
// under it) and the line it follows in reading order (at: -1 before the page).
function figures(pages, body) {
  const key = b => b.key + '@' + Math.round(b.w) + 'x' + Math.round(b.h);
  const seen = new Map();
  for (const p of pages) for (const b of p.images) seen.set(key(b), (seen.get(key(b)) || new Set()).add(p.n));
  for (const p of pages) {
    const figs = [];
    for (const b of p.images) {
      const x0 = Math.max(0, b.x), y0 = Math.max(0, b.y), x1 = Math.min(p.width, b.x + b.w), y1 = Math.min(p.height, b.y + b.h);
      // shortcut: a picture under 40 pt either way is a decoration, not a figure; lower it if small figures go missing.
      if (b.text || x1 - x0 < 40 || y1 - y0 < 40) continue;
      if (seen.get(key(b)).size >= 3 && b.w * b.h < p.width * p.height / 4) continue;
      // Pictures drawn on top of each other are one figure.
      const area = ([a, b, c, d]) => (c - a) * (d - b);
      const f = figs.find(f => Math.max(0, Math.min(f.box[2], x1) - Math.max(f.box[0], x0)) * Math.max(0, Math.min(f.box[3], y1) - Math.max(f.box[1], y0)) > 0.5 * Math.min(area(f.box), area([x0, y0, x1, y1])));
      if (f) f.box = [Math.min(f.box[0], x0), Math.min(f.box[1], y0), Math.max(f.box[2], x1), Math.max(f.box[3], y1)];
      else figs.push({ box: [x0, y0, x1, y1] });
    }
    delete p.images;
    if (!figs.length) continue;
    const text = p.lines.filter(l => !l.repeat && !l.turned), mid = l => (l.x + l.x1) / 2, boxes = new Map();
    const small = l => { const [, size, flags] = l.s.split('|'); return flags.includes('i') || +size < body * 0.95; };
    for (const l of text) if (l.box) { const b = boxes.get(l.box) || [Infinity, Infinity, -Infinity, -Infinity]; boxes.set(l.box, [Math.min(b[0], l.x), Math.min(b[1], l.top), Math.max(b[2], l.x1), Math.max(b[3], l.bottom)]); }
    for (const f of figs) {
      const [x0, y0, x1, y1] = f.box, h = y1 - y0;
      // A figure on a box belongs in it.
      for (const [k, b] of boxes) if ((x0 + x1) / 2 > b[0] && (x0 + x1) / 2 < b[2] && (y0 + y1) / 2 > b[1] && (y0 + y1) / 2 < b[3]) f.inBox = k;
      const first = text.filter(l => !l.caption && mid(l) > x0 && mid(l) < x1 && l.top >= y1 - h / 4 && l.top <= y1 + 2 * l.size && small(l)).sort((a, b) => a.top - b.top)[0];
      if (first) {
        const cap = [first];
        for (let l = text[text.indexOf(first) + 1]; l && l.s === first.s && l.region === first.region && l.top - cap.at(-1).bottom < l.size && cap.length < 3; l = text[text.indexOf(l) + 1]) cap.push(l);
        const after = text[text.indexOf(cap.at(-1)) + 1];
        // Three short lines at most, set apart from what follows: else it's text.
        if (!(after && after.region === first.region && after.top - cap.at(-1).bottom < first.size && cap.length === 3)) {
          for (const l of cap) l.caption = true;
          f.caption = cap.map(l => p.lines.indexOf(l));
        }
      }
      // After the last line above it in its column, else the last line above its middle; not inside a note or another box.
      const above = (ls) => ls.reduce((a, l) => Math.max(a, p.lines.indexOf(l)), -1);
      const main = text.filter(l => !l.caption && !l.margin && (!l.box || l.box === f.inBox));
      const col = main.filter(l => l.x < x1 && l.x1 > x0 && l.top < y0);
      f.at = col.length ? above(col) : above(main.filter(l => l.top < (y0 + y1) / 2));
      // Not inside a table: after its last row.
      if (p.lines[f.at]?.table) f.at = p.lines.findLastIndex(l => l.table === p.lines[f.at].table);
    }
    p.figures = figs;
  }
}

// [{title, page, children}]; page is 1-based, or 0 when the target can't be found.
async function readOutline(pdfDoc) {
  const resolve = items => Promise.all((items || []).map(async it => {
    let page = 0;
    try {
      const dest = typeof it.dest === 'string' ? await pdfDoc.getDestination(it.dest) : it.dest;
      const ref = dest?.[0];
      if (ref != null) page = (typeof ref === 'number' ? ref : await pdfDoc.getPageIndex(ref)) + 1;
    } catch { /* a broken bookmark keeps page 0 */ }
    return { title: it.title.replace(/\s+/g, ' ').trim(), page, children: await resolve(it.items) };
  }));
  return resolve(await pdfDoc.getOutline().catch(() => null));
}

// Common words of each language; the most hits wins if it clearly leads.
const WORDS = {
  en: 'the and of to is in that it you for with are this be on as or an',
  de: 'der die und das ist nicht mit den ein eine zu von auf für sich dem des auch wird',
  fr: 'le la les et des est une un du pour dans que qui sur pas au avec ce',
  es: 'el la los las y que de en es un una por con para se del al no su',
  it: 'il la che di e è un una per con non del della le gli si sono nel',
  nl: 'de het een en van is dat niet op met voor zijn ook aan er te om',
};
const SETS = Object.entries(WORDS).map(([k, w]) => [k, new Set(w.split(' '))]);
function guessLanguage(pages) {
  const score = Object.fromEntries(SETS.map(([k]) => [k, 0]));
  for (const p of pages) for (const l of p.lines) for (const w of lineText(l).toLowerCase().split(/[^\p{L}]+/u)) {
    for (const [k, s] of SETS) if (s.has(w)) score[k]++;
  }
  const [a, b] = Object.entries(score).sort((x, y) => y[1] - x[1]);
  return a[1] >= 20 && a[1] >= b[1] * 1.3 ? a[0] : 'und';
}
