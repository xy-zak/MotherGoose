// Page layout: text runs -> lines in reading order (columns, drop caps, small
// caps), repeated text across pages, and lines -> paragraphs and list items.
import { fold as foldText } from '../bookview.js';
import { styleKey } from './styles.js';

const median = a => [...a].sort((x, y) => x - y)[a.length >> 1] || 0;
export const lineText = l => l.runs.map(r => r.t).join('');
// For matching only: folded as search folds it, without spaces or punctuation.
export const fold = s => foldText(s).replace(/[^\p{L}\p{N}]+/gu, '');

// runs: [{t, x, base, w, size, font, bold, italic, sc, tag}] in top-down page points.
// backs: rectangles drawn behind text ({x, y, w, h}); marks: small drawn shapes (bullets).
export function layoutPage(runs, width, { backs = [], marks = [] } = {}) {
  for (const r of runs) { r.x1 = r.x + r.w; r.top = r.base - 0.8 * r.size; r.bottom = r.base + 0.2 * r.size; }
  let lines = [];
  xycut(glueDropCaps(runs), width * 0.15, []).forEach((leaf, region) => {
    const ls = leaf.cols ? tableLines(leaf, leaf.cols) : streams(buildLines(leaf));
    for (const l of ls) {
      l.region = region;
      if (leaf.cols) l.table = region + 1;
      if (leaf.every(r => r.margin)) l.margin = true;
      lines.push(l);
    }
  });
  lines = placeMargins(lines);
  bullets(lines, marks);
  boxes(lines, backs);
  return lines;
}

// Margin notes are read beside the main line at the same height, one note per
// block of lines, not as a column after the page.
function placeMargins(lines) {
  const main = lines.filter(l => !l.margin), notes = [];
  for (const l of lines) {
    const n = notes.at(-1), p = n?.at(-1);
    if (!l.margin) continue;
    if (p && p.region === l.region && l.top - p.bottom < 1.2 * l.size) n.push(l); else notes.push([l]);
  }
  if (!notes.length) return lines;
  const after = new Map();
  notes.forEach((n, i) => {
    n.forEach(l => { l.margin = i + 1; });
    let at = null;
    for (const l of main) if (l.top <= n[0].top + 0.5 * l.size && (!at || l.top >= at.top)) at = l;
    after.set(at, (after.get(at) || []).concat(n));
  });
  const out = [...(after.get(null) || [])];
  for (const l of main) out.push(l, ...(after.get(l) || []));
  return out;
}

// A line starting just right of a small drawn shape is a list item, when the
// page has two or more such lines (bullets drawn as pictures).
// shortcut: margin notes don't get bullets (their icons look like them); allow them if a book has lists there.
function bullets(lines, marks) {
  const at = new Map();
  for (const l of lines) {
    if (l.table || l.margin) continue;
    const m = marks.find(m => {
      const cy = m.y + m.h / 2, big = Math.max(m.w, m.h);
      return big <= 2.5 * l.size && big >= 0.3 * l.size && cy > l.top && cy < l.bottom + 0.2 * l.size
        && m.x + m.w <= l.x - 0.1 * l.size && m.x + m.w >= l.x - 2 * l.size;
    });
    // Bullets of one list line up and look alike.
    if (m) { const k = Math.round(m.x / 3) + '/' + Math.round(m.w) + 'x' + Math.round(m.h); at.set(k, (at.get(k) || []).concat(l)); }
  }
  for (const ls of at.values()) if (ls.length >= 2) for (const l of ls) l.bullet = true;
}

// Text on a large drawn shape (or a picture behind it) is a box, unless the shape
// holds one line (a banner, a page number) or a table.
export const within = (b, l) => l.x >= b.x - 2 && l.x1 <= b.x + b.w + 2 && (l.top + l.bottom) / 2 > b.y && (l.top + l.bottom) / 2 < b.y + b.h;
const overlaps = (b, l) => l.x < b.x + b.w && l.x1 > b.x && (l.top + l.bottom) / 2 > b.y && (l.top + l.bottom) / 2 < b.y + b.h;
function boxes(lines, backs) {
  // Largest first, so a frame drawn in several layers is one box. Text that only
  // runs into the shape (wrapped around a picture) doesn't make it a box.
  [...backs].sort((a, b) => b.w * b.h - a.w * a.h).forEach((b, i) => {
    const ls = lines.filter(l => !l.box && within(b, l));
    if (ls.length < 2 || lines.filter(l => overlaps(b, l)).length >= 2 * ls.length) return;
    if (ls.filter(l => l.table).length * 2 >= ls.length || ls.every(l => l.margin)) return;
    for (const l of ls) if (!l.table) l.box = i + 1;
  });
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

// Blank vertical strips across the whole region: the runs between them, left to right.
function gaps(runs, short = false, gap = 0.9) {
  if (runs.length < 2) return [runs];
  const size = median(runs.map(r => r.size));
  // Lines need not line up for that: a single line of justified text can have wide gaps.
  if (!short && Math.max(...runs.map(r => r.bottom)) - Math.min(...runs.map(r => r.top)) < 2.5 * size) return [runs];
  const s = [...runs].sort((a, b) => a.x - b.x);
  const groups = [[s[0]]];
  let right = s[0].x1;
  for (const r of s.slice(1)) {
    if (r.x - right >= gap * size) groups.push([r]); else groups.at(-1).push(r);
    right = Math.max(right, r.x1);
  }
  return groups;
}

const span = g => Math.max(...g.map(r => r.x1)) - Math.min(...g.map(r => r.x));

// Columns: narrow pieces are table cells or labels, not columns, so they stay with their neighbour.
function splitX(raw, minCol) {
  const out = [];
  for (const g of raw) {
    if (out.length && (span(g) < minCol || span(out.at(-1)) < minCol)) out[out.length - 1] = out.at(-1).concat(g); else out.push(g);
  }
  return out.length > 1 ? out : null;
}

// Baselines of runs, clustered: [[run…]] top to bottom.
function rowsOf(runs) {
  const size = median(runs.map(r => r.size)), rows = [];
  for (const r of [...runs].sort((a, b) => a.base - b.base)) {
    if (rows.length && r.base - rows.at(-1)[0].base <= 0.3 * size) rows.at(-1).push(r); else rows.push([r]);
  }
  return rows;
}

// Page columns: two or more, all wide, or one of them body text (wide and justified).
function pageColumns(raw, minCol) {
  if (raw.length < 2) return false;
  // shortcut: a table whose columns are all wide is read as page columns; tell them apart if books need it.
  // (A page number or a stray mark in a column of its own doesn't count.)
  if (raw.filter(g => rowsOf(g).length >= 3).every(g => span(g) >= 1.6 * minCol)) return true;
  // Wide columns whose lines don't line up are page columns, each maybe with its own table.
  const cols = splitX(raw, minCol);
  if (cols?.every(c => span(c) >= 2 * minCol)) {
    const rows = rowsOf(raw.flat()), col = new Map(cols.flatMap((c, i) => c.map(r => [r, i])));
    if (rows.filter(row => new Set(row.map(r => col.get(r))).size >= 2).length < rows.length * 0.6) return true;
  }
  const width = span(raw.flat());
  return raw.some(g => {
    const w = span(g), x1 = Math.max(...g.map(r => r.x1)), gr = rowsOf(g);
    return w >= minCol && w >= 0.25 * width && gr.length >= 6 && median(gr.map(row => span(row) / w)) >= 0.8
      && gr.filter(row => x1 - Math.max(...row.map(r => r.x1)) < 1).length >= gr.length / 2;
  });
}

// Text in aligned columns across several lines: rows with text in two or more
// columns, and three columns or some column ragged (short cells): two full
// columns may be a paragraph with spaces that happen to line up.
function isTable(raw, minCol) {
  if (raw.length < 2 || pageColumns(raw, minCol)) return false;
  const rows = rowsOf(raw.flat());
  if (rows.length < 3) return false;
  const col = new Map(raw.flatMap((g, i) => g.map(r => [r, i])));
  const shared = rows.filter(row => new Set(row.map(r => col.get(r))).size >= 2).length;
  return shared >= Math.max(3, rows.length / 3) && (raw.filter(g => rowsOf(g).length >= 3).length >= 3 || raw.some(g => median(rowsOf(g).map(row => span(row) / span(g))) < 0.6));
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

const ncols = runs => gaps(runs, true).length;

// Recursive XY-cut, columns first. Horizontal strips are regrouped while their
// column structure stays the same, so a gap that happens to line up across two
// columns doesn't interleave them; a full-width line (a title) ends a group.
// A table is a leaf with its columns (cols: [x where each starts]); a much
// narrower column at the edge holds margin notes.
function xycut(runs, minCol, out) {
  if (!runs.length) return out;
  // Table columns can sit closer than page columns.
  const raw5 = gaps(runs, false, 0.5);
  if (isTable(raw5, minCol) && !pageColumns(gaps(runs), minCol) && tableLeaf(runs, raw5, minCol, out)) return out;
  const raw = gaps(runs);
  const cols = splitX(raw, minCol);
  if (cols) {
    const widest = cols.reduce((a, c) => (span(c) > span(a) ? c : a));
    for (const c of [cols[0], cols.at(-1)]) {
      // shortcut: margin notes are recognised by their smaller type too; drop that test if same-size notes turn up.
      if (span(c) < 0.5 * span(widest) && span(c) < 2 * minCol && median(c.map(r => r.size)) < 0.95 * median(widest.map(r => r.size))) for (const r of c) r.margin = true;
    }
    cols.forEach(c => xycut(c, minCol, out));
    return out;
  }
  const groups = [];
  for (const s of splitY(runs)) {
    const g = groups.at(-1);
    if (g && (ncols(g.concat(s)) === Math.max(ncols(g), ncols(s)) || tableGoesOn(g, s, minCol))) groups[groups.length - 1] = g.concat(s);
    else groups.push(s);
  }
  if (groups.length > 1) { groups.forEach(g => xycut(g, minCol, out)); return out; }
  // A region that can't be cut: blank strips, but a wide cell closing one of them?
  // Then the places where cells start in many rows are the columns.
  if (raw5.length >= 2) {
    const starts = columnStarts(rowsOf(runs), []).slice(1), byStart = [[], ...starts.map(() => [])];
    for (const r of runs) byStart[starts.findLastIndex(x => x <= r.x) + 1].push(r);
    if (starts.length >= raw5.length && isTable(byStart, minCol) && tableLeaf(runs, byStart, minCol, out)) return out;
  }
  const band = tableBand(runs, minCol);
  if (band) band.forEach(g => xycut(g, minCol, out)); else out.push(runs);
  return out;
}

// Pushes a table (cols: [x where each column starts], the first -Infinity) and
// cuts what is above and below it; false when too few rows are left.
function tableLeaf(runs, raw, minCol, out) {
  const rows = rowsOf(runs), has = g => rows.filter(row => row.some(r => g.includes(r))).length;
  // A sparse first column (a stray mark) goes with the next.
  while (raw.length > 2 && has(raw[0]) < rows.length / 3) raw = [raw[0].concat(raw[1]), ...raw.slice(2)];
  // Lines above or below with text in the first column only are a title or a heading, not rows.
  const first = new Set(raw[0]), solo = row => row.every(r => first.has(r));
  let a = 0, b = rows.length;
  while (a < b && solo(rows[a])) a++;
  while (b > a && solo(rows[b - 1])) b--;
  if (b - a < 3) return false;
  const table = rows.slice(a, b).flat();
  table.cols = columnStarts(rows.slice(a, b), raw);
  xycut(rows.slice(0, a).flat(), minCol, out);
  out.push(table);
  xycut(rows.slice(b).flat(), minCol, out);
  return true;
}

// Where a table's columns start: x positions where cells start in many rows
// (a wide cell can close the blank strip between two columns), or else the
// blank strips. -> [x…], the first -Infinity.
function columnStarts(rows, raw) {
  const size = median(rows.flat().map(r => r.size)), xs = [];
  rows.forEach((row, i) => [...row].sort((a, b) => a.x - b.x).forEach((r, j, s) => {
    if (!j || r.x - s[j - 1].x1 >= 0.15 * size) xs.push([r.x, i]);
  }));
  xs.sort((a, b) => a[0] - b[0]);
  const starts = [];
  for (let k = 0; k < xs.length;) {
    let m = k + 1;
    while (m < xs.length && xs[m][0] - xs[m - 1][0] <= 0.5 * size) m++;
    if (new Set(xs.slice(k, m).map(x => x[1])).size >= Math.max(2, rows.length / 4)) starts.push(xs[k][0] - 0.25 * size);
    k = m;
  }
  if (starts.length >= raw.length) return [-Infinity, ...starts.slice(1)];
  return raw.map((g, i) => (i ? (Math.max(...raw[i - 1].map(r => r.x1)) + Math.min(...g.map(r => r.x))) / 2 : -Infinity));
}

// Rows of a table can be spaced apart: a strip joins the table above it when
// together they are still a table with (nearly) the same columns.
function tableGoesOn(g, s, minCol) {
  const u = gaps(g.concat(s), true, 0.5);
  return u.length >= Math.max(3, gaps(g, true, 0.5).length - 1) && isTable(u, minCol);
}

// In a region that can't be cut further, a run of rows with wide gaps inside
// them may be a table between paragraphs: [before, table, after], or null.
function tableBand(runs, minCol) {
  const rows = rowsOf(runs), x0 = Math.min(...runs.map(r => r.x));
  const gapped = row => [...row].sort((a, b) => a.x - b.x).some((r, i, s) => i && r.x - Math.max(...s.slice(0, i).map(q => q.x1)) >= 0.5 * r.size);
  for (let i = 0; i < rows.length - 2; i++) {
    if (!gapped(rows[i])) continue;
    let last = i;
    for (let j = i + 1; j < rows.length && j - last <= 2; j++) if (gapped(rows[j])) last = j;
    // Indented lines just after the last row continue its cells.
    while (last + 1 < rows.length && Math.min(...rows[last + 1].map(r => r.x)) > x0 + rows[last][0].size && rows[last + 1][0].base - rows[last][0].base < 1.5 * rows[last][0].size) last++;
    if (last - i < 2 || (i === 0 && last === rows.length - 1)) continue;
    const band = rows.slice(i, last + 1).flat();
    if (isTable(gaps(band, false, 0.5), minCol)) return [rows.slice(0, i).flat(), band, rows.slice(last + 1).flat()];
  }
  return null;
}

// A table's lines: one per baseline, with its text split into cells (cells: [runs|null]).
function tableLines(runs, cols) {
  const rows = rowsOf(runs), used = new Set(runs.map(r => cols.findLastIndex(x => x <= r.x)));
  cols = cols.filter((x, i) => used.has(i));
  return rows.map(row => {
    const cells = cols.map(() => []);
    for (const r of row) cells[cols.findLastIndex(x => x <= r.x)].push(r);
    const done = cells.map(c => (c.length ? finishLine({ base: row[0].base, runs: c.sort((a, b) => a.x - b.x) }) : null));
    const parts = done.filter(Boolean), main = parts.reduce((a, c) => (lineText(c).length > lineText(a).length ? c : a));
    return {
      ...main, x: parts[0].x, x1: Math.max(...parts.map(c => c.x1)),
      top: Math.min(...parts.map(c => c.top)), bottom: Math.max(...parts.map(c => c.bottom)),
      runs: parts.flatMap((c, i) => c.runs.map((r, j) => (i < parts.length - 1 && j === c.runs.length - 1 ? { ...r, t: r.t + ' ' } : r))),
      cells: done.map(c => c?.runs || null),
    };
  });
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
  // A box or a caption beside the text can share its baselines: a gap where the
  // size changes, or a wide one next to italic text, splits the line. (Fake small
  // caps change size inside one font, with word spaces between; justified text
  // can have wide gaps.)
  return lines.flatMap(l => {
    const rs = l.runs.sort((a, b) => a.x - b.x), parts = [[rs[0]]];
    for (let i = 1; i < rs.length; i++) {
      const a = rs[i - 1], b = rs[i], gap = b.x - a.x1, size = Math.min(a.size, b.size);
      if ((gap > (a.font === b.font ? 1.5 : 0.5) * size && Math.abs(a.size - b.size) >= 0.4) || (gap > 3 * size && a.italic !== b.italic)) parts.push([b]); else parts.at(-1).push(b);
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
// "3. Word" "3) Word" and "3 - Word" (Memento's "1- Name"); "(see page\n81) and" is no list.
const NUMBER = /^\s*(\d{1,3})(?:[.)]|\s?[-–])\s+(?=[^\s\p{Ll}\d])/u;
const CJK = /[　-鿿가-힯＀-￯]/;
// A line-end hyphen after a letter; "word -" is a dash and stays.
const HYPHEN = /\p{L}[-‐­]$/u;
// "Kampf- und Zauber": the hyphen stays before a conjunction.
const CONJ = /^(und|oder|bzw|sowie|bis|and|or|to|et|ou|y|o|e|en|of)\b/;
const ENDS = /[.!?:…"”»)]$/;

// Joins a line's runs onto a block's: the hyphen goes only before a lowercase letter.
export function join(runs, add) {
  const last = runs.at(-1), a = last.t, b = add[0].t;
  if (a.endsWith('­')) last.t = a.slice(0, -1);
  else if (HYPHEN.test(a) && /^\p{Ll}/u.test(b) && !CONJ.test(b)) last.t = a.slice(0, -1);
  else if ((!HYPHEN.test(a) || CONJ.test(b)) && !CJK.test(a.at(-1)) && !CJK.test(b[0])) last.t += ' ';
  for (const r of add) {
    if (runs.at(-1).s === r.s) runs.at(-1).t += r.t; else runs.push({ ...r });
  }
}

// A table's lines -> rows of cells (runs|null). A line with an empty first cell
// continues its row; so does one set closer to the line before than rows are to
// each other, when some rows do take several lines, and the rest of a word
// broken in the first column.
function tableRows(lines) {
  const d = lines.slice(1).map((l, i) => l.base - lines[i].base);
  const min = Math.min(...d), two = lines.some(l => !l.cells[0]) && min < 0.85 * Math.max(...d);
  const rows = [];
  lines.forEach((l, i) => {
    const copy = c => c && c.map(r => ({ ...r }));
    const goesOn = !l.cells[0] || (two && d[i - 1] <= 1.15 * min)
      || (HYPHEN.test(lines[i - 1]?.cells[0]?.at(-1).t.trimEnd() || '') && l.cells.every((c, j) => !j || !c));
    if (!i || !goesOn) { rows.push(l.cells.map(copy)); return; }
    const row = rows.at(-1);
    l.cells.forEach((c, j) => { if (c) { if (row[j]) join(row[j], c); else row[j] = copy(c); } });
  });
  return rows;
}

// Lines -> blocks: [{role, runs, page, list?: 'ul'|'ol', start?, box?, margin?}],
// tables {role: 'table', rows, head} and figures {role: 'figure', figure}.
// Lines are in reading order across pages; role(line) says what each line is.
// Boxes, margin notes and figures that interrupt a paragraph come after it.
export function paragraphs(lines, role, styles) {
  const blocks = [], right = new Map();
  for (const l of lines) {
    if (l.figure) continue;
    const k = l.page + '/' + l.region + (l.side ? 's' : '');
    right.set(k, Math.max(right.get(k) || 0, l.x1));
  }
  const bold = r => styles[r.s]?.bold;
  const label = l => bold(l.runs[0]) && l.runs.some(r => !bold(r)) && (/:\s*$/.test(l.runs[0].t) || /^\s*:/.test(l.runs[1]?.t || ''));
  const listOf = l => (l.bullet || BULLET.test(lineText(l)) ? 'ul' : NUMBER.test(lineText(l)) ? 'ol' : null);
  const aside = (l, r) => !!(l.figure || l.margin || l.box || r === 'box');
  let cur = null;
  const held = [];

  const breaks = (l, r, i, list) => {
    const p = cur?.last, next = lines[i + 1], size = Math.max(p?.size || 0, l.size);
    if (!p || cur.role !== r || list || !!p.side !== !!l.side || p.box !== l.box || p.margin !== l.margin || ((p.box || p.margin) && p.page !== l.page)) return true;
    const sameRegion = p.page === l.page && p.region === l.region;
    const prevText = lineText(p);
    if (!sameRegion) return !/[\p{L}\p{N},;­-]$/u.test(prevText) || r !== 'body' || label(l) || p.runs.at(-1).s !== l.runs[0].s;
    const short = p.x1 < right.get(p.page + '/' + p.region + (p.side ? 's' : '')) - 2 * size;
    return l.base - p.base > 1.5 * size || l.base <= p.base || l.x >= p.x1
      // An indented first line, when the line after it isn't indented too.
      || ((ENDS.test(prevText) || short) && l.x > p.x + 0.5 * size && next && next.region === l.region && !next.side === !l.side && l.x > next.x + 0.5 * size)
      || label(l)
      || (ENDS.test(prevText) && short)
      // A short bold line on its own (a title in a box or a note) ends there.
      || (short && p.runs.every(bold) && !l.runs.every(bold));
  };

  const add = (l, r, i) => {
    if (l.figure) { blocks.push(cur = { role: 'figure', figure: l.figure, page: l.page, last: l, ...(l.box && { box: l.page + '/' + l.box }) }); return; }
    if (l.table) {
      if (cur?.role === 'table' && cur.last.page === l.page && cur.last.table === l.table) { cur.lines.push(l); cur.last = l; return; }
      blocks.push(cur = { role: 'table', lines: [l], page: l.page, last: l });
      return;
    }
    const text = lineText(l), list = listOf(l);
    if (!breaks(l, r, i, list)) { join(cur.runs, l.runs); cur.last = l; return; }
    cur = { role: r, runs: l.runs.map(x => ({ ...x })), page: l.page, last: l };
    if (l.box) cur.box = l.page + '/' + l.box;
    if (l.margin) cur.margin = l.page + '/' + l.margin;
    if (list) {
      const m = !l.bullet && text.match(NUMBER);
      cur.list = list;
      if (m) cur.start = +m[1];
      if (!l.bullet) cur.runs[0].t = cur.runs[0].t.replace(list === 'ul' ? BULLET : NUMBER, '');
    }
    blocks.push(cur);
  };

  lines.forEach((l, i) => {
    if (l.caption) return;
    const r = l.figure ? 'figure' : role(l);
    if (r === 'ignore') return;
    if (cur && aside(l, r) && !aside(cur.last, cur.role)) { held.push([l, r, i]); return; }
    const sameTable = cur?.role === 'table' && l.table === cur.last.table && l.page === cur.last.page;
    if (held.length && (cur.role === 'table' ? !sameTable : l.table || breaks(l, r, i, listOf(l)))) held.splice(0).forEach(h => add(...h));
    add(l, r, i);
  });
  held.forEach(h => add(...h));
  for (const b of blocks) {
    if (b.role === 'table') {
      b.rows = tableRows(b.lines);
      b.head = b.rows.length > 1 && b.rows[0].every(c => !c || c.every(r => bold(r) || !r.t.trim()));
      delete b.lines;
    }
    delete b.last;
  }
  return blocks;
}
