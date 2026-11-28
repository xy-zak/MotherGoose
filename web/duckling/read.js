// Reads a PDF with PDF.js into an Analysis: each page's lines in reading order,
// the text styles with guessed roles, the bookmarks and the language.
// Runs in the browser and in Node; no DOM.
import { layoutPage, markRepeats, lineText, fold } from './layout.js';
import { styleTable, guessRoles } from './styles.js';

// PDF.js 4.10 operator codes, so this module doesn't need the library itself.
const OP = { save: 10, restore: 11, transform: 12, formBegin: 74, formEnd: 75 };
const IMAGE_OPS = new Set([83, 85, 86, 88]);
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
    p.suggested = p.chars < 80 || (tiny + p.rotated) > p.chars * 0.35 ? 'picture' : 'text';
    p.mode = p.suggested;
  }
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

  const runs = [], tags = [], sizes = {};
  let chars = 0, rotated = 0;
  for (const it of tc.items) {
    if (it.type) {
      if (it.type === 'endMarkedContent') tags.pop(); else tags.push(tagOf.get(it.id) || it.tag);
      continue;
    }
    const k = it.str.replace(/\s/g, '').length;
    if (!k) continue;
    chars += k;
    const m = mul(vp.transform, it.transform), size = Math.hypot(m[2], m[3]);
    // shortcut: rotated text is only counted (it can make the page a picture), not read; turn it upright in phase 3.
    if (Math.abs(m[1]) > 0.02 * size || m[0] <= 0) { rotated += k; continue; }
    const f = page.commonObjs.has(it.fontName) ? page.commonObjs.get(it.fontName) : null;
    const font = (f?.name || tc.styles[it.fontName]?.fontFamily || 'unknown').replace(/^[A-Z]{6}\+/, '');
    const rs = Math.round(size * 2) / 2;
    sizes[rs] = (sizes[rs] || 0) + k;
    runs.push({ t: it.str, x: m[4], base: m[5], w: it.width, size, font, bold: !!f?.bold || BOLD.test(font), italic: !!f?.italic || ITALIC.test(font), tag: tags.findLast(Boolean) });
  }
  const lines = layoutPage(runs, vp.width);
  for (const l of lines) {
    l.page = n;
    if (l.tag === 'Artifact') l.repeat = true; // tagged headers, footers and page numbers
  }
  return {
    n, width: vp.width, height: vp.height, mode: 'text', suggested: 'text', chars, rotated,
    lines, images: imageBoxes(ops, vp.transform), sizes, key: fold(lines.map(lineText).join('')),
  };
}

// Where images are drawn, following the transform stack of the operator list.
function imageBoxes(ops, vt) {
  const boxes = [], stack = [];
  let ctm = vt;
  ops.fnArray.forEach((fn, i) => {
    const a = ops.argsArray[i];
    if (fn === OP.save || fn === OP.formBegin) stack.push(ctm);
    if (fn === OP.restore || fn === OP.formEnd) ctm = stack.pop() || ctm;
    else if (fn === OP.transform) ctm = mul(ctm, a);
    else if (fn === OP.formBegin && a[0]) ctm = mul(ctm, a[0]);
    else if (IMAGE_OPS.has(fn)) {
      const xs = [0, ctm[0], ctm[2], ctm[0] + ctm[2]].map(v => v + ctm[4]), ys = [0, ctm[1], ctm[3], ctm[1] + ctm[3]].map(v => v + ctm[5]);
      const x = Math.min(...xs), y = Math.min(...ys);
      boxes.push({ x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y });
    }
  });
  return boxes;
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
