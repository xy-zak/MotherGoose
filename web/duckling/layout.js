// Page layout: text runs -> lines in reading order (columns, drop caps, small
// caps), repeated text across pages, and lines -> paragraphs and list items.
import { fold as foldText } from '../bookview.js';
import { styleKey } from './styles.js';

const median = a => [...a].sort((x, y) => x - y)[a.length >> 1] || 0;
export const lineText = l => l.runs.map(r => r.t).join('');
// For matching only: folded as search folds it, without spaces or punctuation.
export const fold = s => foldText(s).replace(/[^\p{L}\p{N}]+/gu, '');

// runs: [{t, x, base, w, size, font, bold, italic, sc, tag}] in top-down page points.
export function layoutPage(runs, width) {
  for (const r of runs) { r.x1 = r.x + r.w; r.top = r.base - 0.8 * r.size; r.bottom = r.base + 0.2 * r.size; }
  const lines = [];
  xycut(glueDropCaps(runs), width * 0.15, []).forEach((leaf, region) => {
    for (const l of streams(buildLines(leaf))) { l.region = region; lines.push(l); }
  });
  return lines;
}

// A very large first letter belongs to the first word of the line beside its top,
// not to wherever its baseline falls.
function glueDropCaps(runs) {
  const body = median(runs.map(r => r.size));
  return runs.filter(d => {
    if (d.size < 2.5 * body || !/^\p{L}$/u.test(d.t.trim())) return true;
    let best = null;
    for (const r of runs) {
      if (r === d || r.size > d.size / 2 || r.x < d.x + d.w / 2 || r.x - d.x1 > d.size || r.base < d.top || r.base > d.bottom) continue;
      if (!best || r.base < best.base - 1 || (Math.abs(r.base - best.base) <= 1 && r.x < best.x)) best = r;
    }
    if (!best) return true;
    best.t = d.t.trim() + best.t.trimStart();
    best.x = d.x;
    return false;
  });
}

// Columns: blank vertical strips across the whole region. Narrow pieces are table
// cells or labels, not columns, so they stay with their neighbour.
function splitX(runs, minCol) {
  if (runs.length < 2) return null;
  const size = median(runs.map(r => r.size));
  if (Math.max(...runs.map(r => r.bottom)) - Math.min(...runs.map(r => r.top)) < 2.5 * size) return null;
  const s = [...runs].sort((a, b) => a.x - b.x);
  const groups = [[s[0]]];
  let right = s[0].x1;
  for (const r of s.slice(1)) {
    if (r.x - right >= 0.9 * size) groups.push([r]); else groups.at(-1).push(r);
    right = Math.max(right, r.x1);
  }
  const wide = g => Math.max(...g.map(r => r.x1)) - Math.min(...g.map(r => r.x)) >= minCol;
  const out = [];
  for (const g of groups) {
    if (out.length && (!wide(g) || !wide(out.at(-1)))) out[out.length - 1] = out.at(-1).concat(g); else out.push(g);
  }
  return out.length > 1 ? out : null;
}

function splitY(runs) {
  const size = median(runs.map(r => r.size));
  const s = [...runs].sort((a, b) => a.top - b.top);
  const strips = [[s[0]]];
  let bottom = s[0].bottom;
  for (const r of s.slice(1)) {
    if (r.top - bottom >= 0.6 * size) strips.push([r]); else strips.at(-1).push(r);
    bottom = Math.max(bottom, r.bottom);
  }
  return strips;
}

const ncols = (runs, minCol) => splitX(runs, minCol)?.length || 1;

// Recursive XY-cut, columns first. Horizontal strips are regrouped while their
// column structure stays the same, so a gap that happens to line up across two
// columns doesn't interleave them; a full-width line (a title) ends a group.
function xycut(runs, minCol, out) {
  if (!runs.length) return out;
  const cols = splitX(runs, minCol);
  if (cols) { cols.forEach(c => xycut(c, minCol, out)); return out; }
  const groups = [];
  for (const s of splitY(runs)) {
    const g = groups.at(-1);
    if (g && ncols(g.concat(s), minCol) === Math.max(ncols(g, minCol), ncols(s, minCol))) groups[groups.length - 1] = g.concat(s);
    else groups.push(s);
  }
  if (groups.length > 1) groups.forEach(g => xycut(g, minCol, out)); else out.push(runs);
  return out;
}

// Runs on one baseline make a line; smaller runs just above it (superscripts) join it.
function buildLines(runs) {
  const lines = [];
  for (const r of [...runs].sort((a, b) => b.size - a.size)) {
    const l = lines.find(l => Math.abs(l.base - r.base) <= 0.1 * Math.min(l.size, r.size) + 0.3
      || (r.size < 0.8 * l.size && r.base > l.top && r.base <= l.base + 0.3 && r.x <= l.x1 + 0.3 * l.size && r.x1 >= l.x - 0.3 * l.size));
    if (l) { l.runs.push(r); l.x = Math.min(l.x, r.x); l.x1 = Math.max(l.x1, r.x1); }
    else lines.push({ base: r.base, size: r.size, x: r.x, x1: r.x1, runs: [r] });
  }
  // A box beside the text can share its baselines: a gap where the size changes splits the line.
  return lines.flatMap(l => {
    const rs = l.runs.sort((a, b) => a.x - b.x), parts = [[rs[0]]];
    for (let i = 1; i < rs.length; i++) {
      const a = rs[i - 1], b = rs[i];
      if (b.x - a.x1 > 0.5 * Math.min(a.size, b.size) && Math.abs(a.size - b.size) >= 0.4) parts.push([b]); else parts.at(-1).push(b);
    }
    return parts.map(runs => ({ ...l, runs }));
  }).map(finishLine).filter(l => l.runs.length);
}

function finishLine(l) {
  const rs = l.runs;
  smallCaps(rs);
  const runs = [], chars = {};
  let prev;
  for (const r of rs) {
    if (prev && r.t === prev.t && Math.abs(r.x - prev.x) < 1) continue; // text drawn twice for a bolder look
    const space = prev && r.x - prev.x1 > 0.15 * Math.min(r.size, prev.size) && !/\s$/.test(runs.at(-1).t) && !/^\s/.test(r.t);
    const s = styleKey(r);
    if (space) runs.at(-1).t += ' ';
    if (runs.at(-1)?.s === s) runs.at(-1).t += r.t; else runs.push({ t: r.t, s });
    chars[s] = (chars[s] || 0) + r.t.length;
    prev = r;
  }
  runs[0].t = runs[0].t.trimStart();
  runs.at(-1).t = runs.at(-1).t.trimEnd();
  const s = Object.keys(chars).reduce((a, b) => (chars[b] > chars[a] ? b : a));
  const size = Math.max(...rs.filter(r => styleKey(r) === s).map(r => r.size));
  const tag = rs.find(r => r.tag)?.tag;
  return {
    x: rs[0].x, x1: Math.max(...rs.map(r => r.x1)), base: l.base, size, s,
    top: Math.min(...rs.map(r => r.top)), bottom: Math.max(...rs.map(r => r.bottom)),
    runs: runs.filter(r => r.t), ...(tag && { tag }),
  };
}

// Fake small caps store "Participants" as a big "p" and small "arTicipanTs":
// the size says the case. Fonts named …SC… do it on purpose; elsewhere one
// word in one font mixing two sizes is the same trick.
const SC_FONT = /smallcaps|small ?caps|[-_+ ,]sc\d*\b/i;
function smallCaps(rs) {
  for (let i = 0; i < rs.length;) {
    const named = SC_FONT.test(rs[i].font);
    let j = i + 1;
    while (j < rs.length && rs[j].font === rs[i].font && (named || rs[j].x - rs[j - 1].x1 < 0.15 * rs[j].size)) j++;
    const g = rs.slice(i, j), sizes = g.map(r => r.size), ref = Math.max(...sizes), mixed = Math.min(...sizes) < ref * 0.88;
    if (named || (mixed && ref < Math.min(...sizes) * 1.8 && g.every(r => /\p{L}/u.test(r.t)))) {
      for (const r of g) {
        if (mixed) r.t = r.size < ref * 0.88 ? r.t.toLowerCase() : r.t.toUpperCase();
        else if (/\p{Ll}\p{Lu}/u.test(r.t)) r.t = r.t.toLowerCase().replace(/(^|[\s/-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
        r.size = ref;
        r.sc = true;
      }
    }
    i = j;
  }
}

// Lines side by side at nearly the same height (a box beside the text, or columns
// too close to cut) are two streams: the side one is read after the paragraph it
// interrupts.
function streams(lines) {
  lines.sort((a, b) => a.top - b.top);
  const overlapY = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.3 * Math.min(a.bottom - a.top, b.bottom - b.top);
  const overlapX = (a, b) => a.x < b.x1 && b.x < a.x1;
  let main = [], side = [];
  for (const l of lines) {
    const m = main.slice(-2), s = side.at(-1);
    const o = m.find(o => overlapY(o, l) && !overlapX(o, l));
    if (o) {
      // Of the two, the one further from the line before them is the intruder.
      const p = main[main.indexOf(o) - 1];
      if (p && Math.abs(l.x - p.x) < Math.abs(o.x - p.x)) { main.splice(main.indexOf(o), 1); side.push(o); main.push(l); } else side.push(l);
    } else if (s && overlapX(s, l) && !m.some(o => overlapX(o, l)) && l.top - s.bottom < s.size) side.push(l);
    else main.push(l);
  }
  if (!side.length) return main;
  if (side.length > main.length) [main, side] = [side, main];
  side.forEach(l => { l.side = true; });
  const end = Math.max(...side.map(l => l.bottom));
  let at = main.findIndex((l, i) => i > 0 && l.top > end && l.top - main[i - 1].bottom > 0.6 * l.size);
  if (at < 0) at = main.length;
  return [...main.slice(0, at), ...side, ...main.slice(at)];
}

// Running headers, footers and page numbers: the same text (any digits) at the
// same height near the top or bottom of three or more pages.
export function markRepeats(pages) {
  const seen = new Map();
  const keys = (p, l) => {
    if (l.top > p.height * 0.12 && l.bottom < p.height * 0.88) return [];
    const t = lineText(l).toLowerCase().replace(/\d+/g, '#').replace(/\s/g, ''), b = Math.round(l.base / p.height * 50);
    return [b - 1, b, b + 1].map(k => t + '@' + k);
  };
  for (const p of pages) for (const l of p.lines) {
    const k = keys(p, l)[1];
    if (k) seen.set(k, (seen.get(k) || new Set()).add(p.n));
  }
  for (const p of pages) for (const l of p.lines) {
    const n = new Set(keys(p, l).flatMap(k => [...(seen.get(k) || [])])).size;
    if (n >= 3) l.repeat = true;
  }
}

const BULLET = /^\s*[•●○◦▪▫■□◆◇►▸‣⁃✓✗]\s*/u;
const NUMBER = /^\s*(\d{1,3})[.)]\s+/;
const CJK = /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/;
const HYPHEN = /[-\u00AD]$/;
// "Kampf- und Zauber": the hyphen stays before a conjunction.
const CONJ = /^(und|oder|bzw|sowie|bis|and|or|to|et|ou|y|o|e|en|of)\b/;
const ENDS = /[.!?:…"”»)]$/;

function join(runs, add) {
  const last = runs.at(-1), a = last.t, b = add[0].t;
  if (HYPHEN.test(a) && /^\p{Ll}/u.test(b) && !CONJ.test(b)) last.t = a.slice(0, -1);
  else if (a.endsWith('\u00AD')) last.t = a.slice(0, -1);
  else if (!HYPHEN.test(a) && !CJK.test(a.at(-1)) && !CJK.test(b[0])) last.t += ' ';
  for (const r of add) {
    if (runs.at(-1).s === r.s) runs.at(-1).t += r.t; else runs.push({ ...r });
  }
}

// Lines -> blocks: [{role, runs, page, list?: 'ul'|'ol', start?}]. Lines are in
// reading order across pages; role(line) says what each line is.
export function paragraphs(lines, role, styles) {
  const blocks = [], right = new Map();
  for (const l of lines) {
    const k = l.page + '/' + l.region + (l.side ? 's' : '');
    right.set(k, Math.max(right.get(k) || 0, l.x1));
  }
  const bold = r => styles[r.s]?.bold;
  const label = l => bold(l.runs[0]) && l.runs.some(r => !bold(r)) && (/:\s*$/.test(l.runs[0].t) || /^\s*:/.test(l.runs[1]?.t || ''));
  let cur = null;
  lines.forEach((l, i) => {
    const r = role(l);
    if (r === 'ignore') return;
    const text = lineText(l), list = BULLET.test(text) ? 'ul' : NUMBER.test(text) ? 'ol' : null;
    const p = cur?.last, next = lines[i + 1], size = Math.max(p?.size || 0, l.size);
    const sameRegion = p && p.page === l.page && p.region === l.region && !p.side === !l.side;
    const prevText = p && lineText(p);
    const breaks = !p || cur.role !== r || list || !!p.side !== !!l.side
      || (!sameRegion ? !/[\p{L}\p{N},;\u00AD-]$/u.test(prevText) || r !== 'body' || label(l) || p.runs.at(-1).s !== l.runs[0].s
        : l.base - p.base > 1.5 * size || l.base <= p.base || l.x >= p.x1
          || (ENDS.test(prevText) && l.x > p.x + 0.5 * size && next && next.region === l.region && !next.side === !l.side && l.x > next.x + 0.5 * size)
          || label(l)
          || (ENDS.test(prevText) && p.x1 < right.get(p.page + '/' + p.region + (p.side ? 's' : '')) - 2 * size));
    if (!breaks) { join(cur.runs, l.runs); cur.last = l; return; }
    cur = { role: r, runs: l.runs.map(x => ({ ...x })), page: l.page, last: l };
    if (list) {
      const m = text.match(NUMBER);
      cur.list = list;
      if (m) cur.start = +m[1];
      cur.runs[0].t = cur.runs[0].t.replace(list === 'ul' ? BULLET : NUMBER, '');
    }
    blocks.push(cur);
  });
  for (const b of blocks) delete b.last;
  return blocks;
}
