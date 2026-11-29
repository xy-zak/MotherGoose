// Text styles of a PDF (font, size, bold, italic, small caps) and the role
// Duckling guesses for each: which style is body text, which are headings.
import { fold, lineText } from './layout.js';

export const ROLES = ['chapter', 'section', 'subsection', 'entry', 'body', 'box', 'caption', 'ignore'];

// Sizes rounded to 0.5 pt: the same style is often set at 9.98 and 10.02 pt.
export const styleKey = r => `${r.font}|${Math.round(r.size * 2) / 2}|${r.bold ? 'b' : ''}${r.italic ? 'i' : ''}${r.sc ? 'c' : ''}`;

const visible = t => t.replace(/\s/g, '').length;
const family = font => font.split(/[-,]/)[0];

// The style table: one row per style, most used first.
export function styleTable(pages) {
  const map = new Map();
  for (const p of pages) for (const l of p.lines) {
    for (const r of l.runs) {
      let s = map.get(r.s);
      if (!s) {
        const [font, size, f] = r.s.split('|');
        map.set(r.s, s = { key: r.s, font, size: +size, bold: f.includes('b'), italic: f.includes('i'), smallCaps: f.includes('c'), chars: 0, pages: new Set(), samples: [], role: 'body' });
      }
      s.chars += visible(r.t);
      s.pages.add(p.n);
    }
    const s = map.get(l.s), t = lineText(l).trim();
    if (!l.repeat && s.samples.length < 3 && t.length > 2 && !s.samples.includes(t)) s.samples.push(t.slice(0, 60));
  }
  return [...map.values()].sort((a, b) => b.chars - a.chars).map(s => ({ ...s, pages: s.pages.size, firstPage: [...s.pages][0] }));
}

// A line on its own: no neighbour of the same style just above or below it.
function alone(lines, i) {
  const l = lines[i];
  const near = o => o && o.region === l.region && !o.side === !l.side && o.s === l.s && Math.abs(o.base - l.base) < 1.6 * Math.max(o.size, l.size);
  return lineText(l).trim().length <= 80 && !near(lines[i - 1]) && !near(lines[i + 1]);
}

const TAG_ROLE = { H1: 'chapter', H2: 'section', H3: 'subsection', H4: 'entry', H5: 'entry', H6: 'entry', H: 'section', Artifact: 'ignore' };
const LEVEL_ROLE = ['chapter', 'chapter', 'section', 'subsection'];

export function guessRoles(analysis) {
  const { pages, styles, outline, outlineTrusted } = analysis;
  const st = new Map(styles.map(s => [s.key, { s, chars: 0, rep: 0, lines: 0, alone: 0, pages: new Set(), tags: {}, levels: {} }]));
  const text = pages.filter(p => (p.mode || p.suggested) === 'text');
  for (const p of text) p.lines.forEach((l, i) => {
    for (const r of l.runs) {
      const x = st.get(r.s), n = visible(r.t);
      x.chars += n;
      if (l.repeat) x.rep += n; else x.pages.add(p.n);
    }
    const x = st.get(l.s);
    if (l.repeat) return;
    // Heading and entry guesses count only lines wholly in this style, with a real word.
    if (l.runs.every(r => r.s === l.s) && /\p{L}{3}/u.test(lineText(l))) {
      x.lines++;
      if (alone(p.lines, i)) x.alone++;
    }
    if (l.tag) x.tags[l.tag] = (x.tags[l.tag] || 0) + 1;
  });
  const all = [...st.values()];
  const body = all.reduce((a, b) => (b.chars - b.rep > a.chars - a.rep ? b : a), all[0]);
  const roles = {};
  if (!body) return roles;
  const bs = body.s.size;
  const big = x => x.s.size >= bs * 1.15 && x.lines > 0 && x.alone >= x.lines / 2;

  // A trusted outline says which style each bookmarked heading is set in.
  if (outlineTrusted) {
    const walk = (items, depth) => items.forEach(it => {
      const f = fold(it.title.replace(/^\s*[\divxlc]+[.)]?\s+/i, ''));
      const lines = pages[it.page - 1]?.lines || [];
      lines.forEach((l, i) => {
        const x = st.get(l.s), t = fold(lineText(l));
        // Only big or bold lines of their own, most of the title long: not text that mentions it.
        if (x === body || l.repeat || (x.s.size < bs * 1.15 && !x.s.bold) || !alone(lines, i) || t.length < f.length * 0.5 || t.length > f.length * 1.5 + 4 || !(f.includes(t) || t.includes(f))) return;
        x.levels[depth] = (x.levels[depth] || 0) + 1;
      });
      walk(it.children, depth + 1);
    });
    walk(outline, 1);
  }
  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1])[0]?.[0];
  const calibrated = all.filter(x => top(x.levels));

  for (const x of all) {
    const s = x.s;
    const tag = TAG_ROLE[top(x.tags)];
    roles[s.key] = tag ? tag
      : x === body ? 'body'
      : top(x.levels) ? LEVEL_ROLE[Math.min(3, +top(x.levels))]
      : x.rep > x.chars / 2 ? 'ignore'
      : big(x) ? null // a heading: its level is set below
      : s.bold && !s.italic && Math.abs(s.size - bs) <= 0.5 && x.lines > 0 && x.alone >= x.lines / 2 ? 'entry'
      : family(s.font) !== family(body.s.font) && s.size >= bs * 0.85 && s.size <= bs * 1.15 && x.pages.size <= Math.max(2, text.length * 0.15) ? 'box'
      : 'body';
  }
  // Headings without a bookmark: like the nearest bookmarked size, else ranked by size.
  const sizes = [...new Set(all.filter(x => roles[x.s.key] === null).map(x => x.s.size))].sort((a, b) => b - a);
  for (const x of all) {
    if (roles[x.s.key] !== null) continue;
    const near = calibrated.reduce((a, c) => (!a || Math.abs(c.s.size - x.s.size) < Math.abs(a.s.size - x.s.size) ? c : a), null);
    roles[x.s.key] = near ? roles[near.s.key] : ['chapter', 'section', 'subsection'][Math.min(2, sizes.indexOf(x.s.size))];
  }
  return roles;
}
