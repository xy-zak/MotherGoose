// Player view: one tab per page of the live campaign, each in a kept-alive
// iframe so switching tabs never loses scroll position. On the host it is the
// referee view: any campaign, live or not (?campaign=), with the referee's
// pages too.
//
// Books share one All Books tab, with a strip of sub-tabs above the page to
// pick one (like whose copy), and on the host with two or more books, "all
// books" first: the combined view, every book of the campaign in one reader.
//
// Per-player pages: each player picks their name from the campaign's party
// (kept by a cookie the server sets) and sees their own copy. The referee
// sees the starting copy or any player's copy, chosen in a strip above the page.
//
// Tabs can be dragged into this device's own order. When they don't all fit,
// the ones at the end shrink by themselves; the open tab keeps its full size.
//
// This module loads the live campaign and draws the page, opens tabs and handles
// the keyboard and full screen. state.js holds what's loaded; tabs.js, who.js
// and tutorial.js are the rest.
import {
  $, aboutOverlay, agoText, allTags, api, campaignTitle, dashboardUrl, enc, isPage, attempt, audienceText, chips, esc, fitBar, ic, isHidden, isOnly,
  keysList, KIND_NAME, kv, listenEvents, liveTag, notice, overlay, PER_PLAYER_HINT, perPlayerTag,
  playerName, popMenu, SCOPE, scopeTag, shortcutAllowed, SHORTCUTS_NOTE, size, titleOf, toast,
  viewUrl, when, withIcon
} from '/_mg/ui.js';
import { tourRunning } from '/_mg/tour.js';
import { bootScreen, switchLinks } from '/_mg/fx.js';
import { activeFile, app, fileKey, frameKey, meName, previewing, S, whoNow } from './state.js';
import { arrange, BOOKS, bookGroup, drawFilterBtn, filterOverlay, fitTabs, redrawWhenFree, rowKey, tabRow } from './tabs.js';
import { renderWho, renderPick, renderAsk, pickName } from './who.js';
import { markSeen, primeSeen, seenState } from './seen.js';

// The top bar stays on one line: button words, then labels, give way (ui.js).
const fitHead = fitBar($('info'));
import { announce, dismissNotice, onServerMessage } from './notices.js';
import { tourName, tutorial } from './tutorial.js';
import { isJumpKey, quickJump } from '/_mg/jump.js';

const FULL_KEY = 'mg-full';      // full screen, kept for the campaign it was chosen in
const VIEW_AS_KEY = 'mg-view-as';
const pickKey = () => 'mg-pick:' + (S.session ? S.session.id : '');
const bookKey = () => 'mg-books:' + (S.session ? S.session.id : '');   // the book last open under All Books, on this device

// The referee view (the host) takes ?campaign= (the campaign shown; none:
// the live one), &page=<scope>/<file> (the tab) and &who=<player> (that
// player's copy). Players' devices get the live campaign whatever it says.
const params = new URLSearchParams(location.search);
let want = params.get('campaign') || null;
let urlPage = params.get('page'), urlWho = params.get('who');

// The referee's preview as a player, and whose copy each page shows, are
// kept for this tab (sessionStorage), so a reload doesn't lose them.
try { const v = sessionStorage.getItem(VIEW_AS_KEY); if (v !== null) S.viewAs = v; } catch (e) {}
function savePicks() {
  try { sessionStorage.setItem(pickKey(), JSON.stringify(Array.from(S.pick.entries()))); } catch (e) {}
}
function loadPicks() {
  S.pick.clear();
  try { (JSON.parse(sessionStorage.getItem(pickKey()) || '[]') || []).forEach(([k, v]) => S.pick.set(k, v)); } catch (e) {}
}
app.savePicks = savePicks;

// Whose copy a tab shows: a player id, '' for the starting copy (referee
// only), or null when there is nothing to show yet (no name picked).
function copyFor(f) {
  if (!f.perPlayer) return '';
  if (S.isHost && !previewing()) {
    const p = S.pick.get(fileKey(f)) || '';
    return S.players.some((x) => x.id === p) ? p : '';
  }
  return whoNow() || null;
}

// The combined view (host only): every book of the campaign in one reader,
// the first sub-tab of All Books, "all books". Its "modified" changes when a
// book comes, goes or is replaced, so its frame reloads like a viewer's.
function withCombined(files) {
  const books = files.filter((f) => f.kind === 'book');
  if (!S.isHost || previewing() || books.length < 2) return files;
  return files.concat({ scope: 'gm', name: 'combined', title: 'all books', kind: 'book', combined: true, tags: [], perPlayer: false,
    description: 'Every book of this campaign in one reader: one search, and notes and favourites that show in each book too.',
    modified: books.map((f) => fileKey(f) + '@' + f.modified).join(',') });
}

// Where a tab's frame loads from: the page or its viewer, or for the
// combined view the book reader with every book, in tab order.
function frameUrl(f, who, bust) {
  if (!f.combined) return viewUrl(S.session.id, f, bust, who, S.isHost && !previewing());
  return '/_mg/viewer/book.html?' + S.files.filter((x) => x.kind === 'book' && !x.combined)
    .map((x) => 'src=' + enc('/s/' + enc(S.session.id) + '/' + x.scope + '/' + enc(x.name))).join('&');
}

// The address says what is shown, so a reload or a copied link comes back to
// it: ?campaign=&page=&who= on the host, the tab in the hash on players' devices.
function setUrl() {
  const f = activeFile();
  const q = new URLSearchParams();
  if (want) q.set('campaign', want);
  if (f && S.isHost) { q.set('page', fileKey(f)); if (copyFor(f)) q.set('who', copyFor(f)); }
  const hash = f && !S.isHost ? '#' + encodeURIComponent(fileKey(f)) : '';
  try { history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + hash); } catch (e) {}
}

// The frames that may exist right now, so nothing stale survives a roster,
// name or per-player change.
function wantedFrames() {
  const keep = new Set();
  S.files.forEach((f) => {
    if (!f.perPlayer) keep.add(fileKey(f));
    else if (S.isHost && !previewing()) { keep.add(frameKey(f, '')); S.players.forEach((p) => keep.add(frameKey(f, p.id))); }
    else if (whoNow()) keep.add(frameKey(f, whoNow()));
  });
  return keep;
}

// What a redraw would show: when a load changes none of it (players typing
// trigger loads every few seconds), the tab row isn't rebuilt, so its scroll
// position, focus and a press on a tab survive.
function shownState() {
  return JSON.stringify([S.session, S.isHost, S.viewAs, S.me, S.players, S.files.map((f) =>
    [f.scope, f.name, f.title, f.kind, f.modified, f.tags, f.description, f.perPlayer, f.hidden, f.audience, f.allowed])]);
}
let lastShown = '';

function dropFrame(k) {
  const fr = S.frames.get(k);
  if (fr) fr.remove();
  S.frames.delete(k); S.status.delete(k); S.versions.delete(k);
}

async function load() {
  let d;
  const q = new URLSearchParams();   // the server only honours these for the host
  if (want) q.set('campaign', want);
  if (S.viewAs !== null) q.set('as', S.viewAs);
  try { d = await api('GET', '/api/active' + (q.toString() ? '?' + q : '')); } catch (e) { return; }  // the event socket says when it's back
  // The campaign shown was deleted: back to the live one.
  if (want && d.isHost && !d.session) { want = null; setUrl(); return load(); }
  const newId = d.session ? d.session.id : null;
  const oldId = S.session ? S.session.id : null;
  const was = S.session;
  const wasKeys = S.files.map(fileKey), wasActive = S.active;
  if (newId !== oldId) {
    Array.from(S.frames.keys()).forEach(dropFrame);
    S.session = d.session;
    loadPicks();
    S.look.clear();
    if (oldId !== null) S.active = null;
    // Full screen comes back only within the campaign it was chosen in.
    let full = '';
    try { full = localStorage.getItem(FULL_KEY) || ''; } catch (e) {}
    if (newId && full === newId && !document.body.classList.contains('mg-full')) setFull(true, false);
  }
  // The tab and copy in the address, on the first load.
  if (urlPage) { S.active = urlPage; if (urlWho) S.pick.set(urlPage, urlWho); }
  urlPage = urlWho = null;
  // What was there before, to tell players about pages that arrive (or are
  // replaced) while they watch. Not on the first load, a session change or
  // a reconnect, when "new" would mean everything.
  const before = S.loaded && newId === oldId && S.serverUp && wasUp
    ? new Map(S.serverFiles.map((f) => [fileKey(f), f.modified])) : null;
  wasUp = S.serverUp;
  S.session = d.session;
  S.live = !!d.live;
  S.isHost = !!d.isHost;
  if (!S.isHost) S.viewAs = null;
  else if (d.session && !S.live && S.viewAs !== null) { setViewAs(null); return; }   // nothing for a player to see
  S.serverFiles = withCombined(d.files || []);
  S.files = arrange(S.serverFiles);
  S.players = d.players || [];
  S.me = d.me || null;
  // The open page went away (deleted, or no longer shown to this device):
  // say so, without saying why, and stay near where the player was.
  if (newId === oldId && wasActive && !S.files.some((f) => fileKey(f) === wasActive)) {
    const at = Math.max(0, wasKeys.indexOf(wasActive));
    const next = S.files[Math.min(at, S.files.length - 1)];
    S.active = next ? fileKey(next) : null;
    if (S.loaded && !tourRunning()) notice({ text: 'That page is no longer available.', icon: 'info' });
  }
  const keep = wantedFrames();
  const live = new Map(S.files.map((f) => [fileKey(f), f]));
  Array.from(S.frames.keys()).forEach((k) => {
    if (!keep.has(k)) { dropFrame(k); return; }
    const fr = S.frames.get(k), f = live.get(fr.dataset.file);
    // The viewers aren't told when their file is replaced: reload them.
    if (!isPage(f) && S.versions.get(k) !== f.modified) {
      S.versions.set(k, f.modified);
      fr.src = frameUrl(f, fr.dataset.who, f.modified);
    }
  });
  if (S.session && !S.isHost) {
    primeSeen();
    if (before) announce(before);
  }
  const now = shownState();
  if (now !== lastShown || !S.loaded) { lastShown = now; redrawWhenFree(); }
  else updateSync();
  endedJustNow = S.loaded && !newId && !!oldId ? true : newId ? false : endedJustNow;
  // Boot screens follow the live campaign, not the referee picking one.
  if (S.loaded && newId !== oldId && !tourRunning() && !want) {
    if (newId) bootScreen(liveScreen());
    else bootScreen(endScreen(was));
  }
  S.loaded = true;
}

let wasUp = false;  // the events socket was up at the last load
let endedJustNow = false;  // the session ended while this page was open

// What the boot and shutdown screens say (fx.js types them out).
function liveScreen() {
  const n = S.files.length;
  return {
    lines: [].concat(
      [{ k: S.isHost ? 'opening the referee view' : 'connecting to the referee', ok: 'OK' },
       { k: 'loading "' + S.session.name + '"', ok: 'OK' }],
      S.session.gameType ? [{ k: 'game: ' + S.session.gameType }] : [],
      [{ k: n + ' page' + (n === 1 ? '' : 's') + (meName() ? ' · you are ' + meName() : '') }]),
    big: 'SESSION LIVE'
  };
}
function endScreen(was) {
  return {
    end: true,
    lines: [{ k: 'saving your entries', ok: 'OK' }, { k: 'closing "' + (was ? was.name : 'the session') + '"', ok: 'OK' }, { k: 'waiting for the referee' }],
    big: 'SESSION ENDED'
  };
}

function render() {
  $('adminLink').hidden = !S.isHost;
  $('adminLink').href = dashboardUrl(S.session && S.session.id);
  // On the host this is the referee view, in the referee's colour.
  const where = $('where');
  where.classList.toggle('referee', S.isHost);
  where.classList.toggle('players', !S.isHost);
  where.querySelector('use').setAttribute('href', '/_mg/icons.svg#' + (S.isHost ? 'referee' : 'players'));
  where.querySelector('.wl').textContent = S.isHost ? 'referee view' : 'player view';
  $('info').classList.toggle('host', S.isHost);
  drawFilterBtn();
  drawPagesBtn();
  drawViewAs();
  renderWho();
  const focused = document.activeElement && document.activeElement.closest && document.activeElement.closest('.tab');
  const focusKey = focused ? focused.dataset.key : null;
  const has = !!S.session && S.files.length > 0;
  $('stage').hidden = !has;
  $('empty').hidden = has;
  $('sessionBtn').innerHTML = S.session ? campaignTitle(S.session.name, S.session.gameType) : '<span class="label mg-muted">' + (S.isHost ? 'pick a campaign' : 'nothing live') + '</span>';
  $('sessionBtn').title = S.isHost ? 'Pick a campaign to show, live or not' : 'Details (i)';
  if (S.isHost) $('sessionBtn').setAttribute('aria-haspopup', 'menu');
  fitHead();
  document.title = S.session ? S.session.name + ' · MotherGoose' : 'MotherGoose';

  if (!S.session) {
    $('emptyEyebrow').textContent = 'waiting';
    $('emptyTitle').textContent = endedJustNow ? 'Session ended.' : 'Nothing is live yet.';
    $('emptyText').textContent = S.isHost
      ? 'Pick a campaign at the top to read and use its pages here, live or not. Players see a campaign once you go live in the referee\'s dashboard.'
      : endedJustNow
      ? 'Your entries are saved. This page wakes up by itself when the referee starts the next session.'
      : 'Keep this page open. It will update by itself when the referee starts the session.';
  } else if (!S.files.length) {
    $('emptyEyebrow').textContent = S.session.name;
    $('emptyTitle').textContent = 'No pages here yet.';
    $('emptyText').textContent = S.isHost
      ? 'Add pages to this campaign from the referee\'s dashboard, or drop them into its folder.'
      : 'The referee is still setting things up. Pages will appear here automatically.';
  }

  const tabs = $('tabs');
  tabs.textContent = '';
  // When both audiences are present (the referee on the host), each group of
  // tabs starts with a label in its colour.
  const grouped = S.files.some((f) => f.scope === 'gm');
  let lastScope = null;
  tabRow().forEach((t, i) => {
    if (grouped && lastScope !== t.scope) {
      const g = document.createElement('span');
      g.className = 'tab-group ' + SCOPE[t.scope].cls;
      g.setAttribute('aria-hidden', 'true');
      g.innerHTML = withIcon(SCOPE[t.scope].icon, SCOPE[t.scope].label);
      tabs.appendChild(g);
    }
    lastScope = t.scope;
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'tab');
    drawTab(b, t, i);
    tabs.appendChild(b);
  });

  if (!has) { S.active = null; S.shown = null; drawPoint(null); setUrl(); updateSync(); return; }
  let want = S.active;
  if (!want || !S.files.some((f) => fileKey(f) === want)) {
    const fromHash = decodeURIComponent(location.hash.slice(1));
    const first = tabRow()[0];
    want = S.files.some((f) => fileKey(f) === fromHash) ? fromHash : first ? rowKey(first) : fileKey(S.files[0]);
  }
  show(want, false);
  if (focusKey) { const t = document.querySelector('.tab[data-key="' + CSS.escape(focusKey) + '"]'); if (t) t.focus(); }
}

// A mark for a page: the referee pointed at it, or (players) new or updated here.
const markOf = (f) => S.look.has(fileKey(f)) ? 'look' : S.isHost ? '' : seenState(f);
// All Books shows the most pressing of its books' marks.
const groupMark = (g) => ['look', 'new', 'updated'].find((m) => g.books.some((f) => markOf(f) === m)) || '';
const MARK_TEXT = { look: 'The referee asked you to look at this.', new: 'New: you haven\'t opened it yet.', updated: 'Updated since you last opened it.' };
const markHtml = (mark) => mark ? '<span class="seen ' + mark + '" aria-hidden="true">' + (mark === 'look' ? 'look' : mark === 'new' ? 'new' : '') + '</span>' : '';

// drawTab fills in a tab of the row: a page, or All Books (t.books).
function drawTab(b, t, i) {
  const num = i < 9 ? '<span class="n" aria-hidden="true">' + (i + 1) + '</span>' : '';
  b.className = 'tab ' + SCOPE[t.scope].cls;
  b.dataset.key = rowKey(t);
  b.dataset.scope = t.scope;
  if (t.books) {
    const n = t.books.filter((f) => !f.combined).length, mark = groupMark(t);
    b.title = 'All Books: ' + n + ' book' + (n === 1 ? '' : 's') + ', each a tab in the strip above the page' + (i < 9 ? ' (key ' + (i + 1) + ')' : '') +
      (mark ? '\n' + (mark === 'look' ? 'The referee asked you to look at one of them.' : mark === 'new' ? 'New: a book you haven\'t opened yet.' : 'A book was updated since you last opened it.') : '') + '\nDrag to reorder.';
    b.innerHTML = num + ic('kind-book') + '<span class="t">All Books</span><span class="ts" aria-hidden="true">Books</span>' + markHtml(mark) +
      '<span class="mg-vh">, ' + n + ' book' + (n === 1 ? '' : 's') + (mark === 'new' ? ', new' : mark === 'updated' ? ', updated' : mark === 'look' ? ', the referee asked you to look' : '') + '</span>';
    return;
  }
  const f = t;
  b.title = titleOf(f) + (f.description ? ': ' + f.description : '') + '  (' + SCOPE[f.scope].label + (i < 9 ? ', key ' + (i + 1) : '') + ')' +
    (f.perPlayer ? '\n' + PER_PLAYER_HINT + (S.isHost ? '. Pick whose copy above the page.' : '.') : '') +
    '\nDrag to reorder.';
  const mark = markOf(f);
  if (mark) b.title += '\n' + MARK_TEXT[mark];
  if (S.isHost && (isHidden(f) || isOnly(f))) {
    b.title += '\n' + (isHidden(f) ? 'Hidden from players. ' : '') + 'Shown to ' + audienceText(f, S.players) + '.';
    if (isHidden(f)) b.classList.add('hid');
  }
  const title = titleOf(f);
  // Shrunk tabs show the start of the name, less a leading article, so
  // "The Map" and "The Letter" don't both read "The".
  const short = title.replace(/^(the|a|an)\s+/i, '');
  b.innerHTML = num + badges(f) +
    '<span class="t">' + esc(title) + '</span><span class="ts" aria-hidden="true">' + esc(short) + '</span>' +
    (S.isHost && isOnly(f) ? '<span class="aud">' + esc(audienceText(f, S.players)) + '</span>' : '') +
    markHtml(mark) + '<span class="mg-vh">' + esc(tabWords(f, mark)) + '</span>';
}
// The icons before a page's name: its kind, per player, hidden or only some.
const badges = (f) => (f.kind !== 'html' ? ic(f.combined ? 'combined' : 'kind-' + f.kind) : '') +
  (f.perPlayer ? ic('player', 'per') : '') +
  (S.isHost && isHidden(f) ? ic('hidden', 'vis') : S.isHost && isOnly(f) ? ic('only', 'vis') : '');

// The strip of books above the page while one is open: a sub-tab each, in
// tab order ("all books", the combined view, first). Like whose copy.
function renderBooks(f) {
  const el = $('books');
  const g = f && f.kind === 'book' ? bookGroup() : null;
  el.hidden = !g;
  if (!g) { el.textContent = ''; return; }
  el.innerHTML = '<span class="pick-label">' + withIcon('kind-book', 'books') + '</span>' + g.books.map((x) => {
    const k = fileKey(x), on = x === f, mark = markOf(x);
    const title = x.combined ? x.description : titleOf(x) + (x.description ? ': ' + x.description : '') + (S.isHost && isHidden(x) ? '\nHidden from players.' : '') +
      (S.isHost && isOnly(x) ? '\nShown to ' + audienceText(x, S.players) + '.' : '') + (mark ? '\n' + MARK_TEXT[mark] : '');
    return '<button type="button" class="pick-btn ' + SCOPE[x.scope].cls + (S.isHost && isHidden(x) ? ' hid' : '') + '" role="tab" data-book="' + esc(k) + '" aria-selected="' + on + '" tabindex="' + (on ? 0 : -1) + '" title="' + esc(title) + '">' +
      badges(x) + '<span>' + esc(titleOf(x)) + '</span>' + markHtml(mark) +
      '<span class="mg-vh">' + esc(tabWords(x, mark)) + '</span></button>';
  }).join('');
  const on = el.querySelector('[aria-selected="true"]');
  if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
$('books').addEventListener('click', (e) => {
  const b = e.target.closest('[data-book]');
  if (b) show(b.dataset.book);
});
// Arrow keys move along the strip, like the tabs.
$('books').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const all = Array.from($('books').querySelectorAll('[data-book]'));
  const i = all.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  const n = all[(i + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length];
  show(n.dataset.book);
  const again = $('books').querySelector('[data-book="' + CSS.escape(n.dataset.book) + '"]');
  if (again) again.focus();
});

// tabWords is what a screen reader hears after a tab's name: its kind and
// marks, which sighted players get from icons.
function tabWords(f, mark) {
  const w = [];
  if (f.kind !== 'html') w.push(KIND_NAME[f.kind]);
  if (f.perPlayer) w.push(S.isHost && !previewing() ? 'per player' : 'your own copy');
  if (S.isHost && isHidden(f)) w.push('hidden from players');
  if (S.isHost && isOnly(f)) w.push('shown to ' + audienceText(f, S.players));
  if (f.scope === 'gm') w.push('referee page');
  if (mark === 'new') w.push('new'); else if (mark === 'updated') w.push('updated'); else if (mark === 'look') w.push('the referee asked you to look');
  return w.length ? ', ' + w.join(', ') : '';
}

// ---- the pages button, and the referee's "view as" ---------------------------------

function drawPagesBtn() {
  const b = $('pagesBtn');
  b.hidden = !S.files.length;
  b.innerHTML = withIcon('pages', 'pages') + '<span class="count">' + S.files.length + '</span>';
}

const viewAsLabel = () => !previewing() ? 'view as' : S.viewAs ? 'as ' + playerName(S.players, S.viewAs) : 'as a player with no name';
function drawViewAs() {
  const b = $('viewAsBtn');
  b.hidden = !S.isHost || !S.session;
  // Like point here: only while players can see the campaign (load() ends a preview when it isn't live).
  b.disabled = !S.live;
  b.title = S.live ? 'See this view as a player\'s device would' : 'View as works while this campaign is live: players can\'t see it now';
  b.innerHTML = withIcon('view', viewAsLabel());
  b.classList.toggle('on', previewing());
  const strip = $('previewStrip');
  strip.hidden = !previewing() || !S.session;
  if (!strip.hidden) {
    strip.innerHTML = ic('view') + '<span>Previewing <b></b>: exactly what that device shows. Typing here still saves.</span>' +
      '<button type="button" class="mg-btn small" data-stop-preview>' + withIcon('close', 'back to the referee view') + '</button>';
    strip.querySelector('b').textContent = S.viewAs ? playerName(S.players, S.viewAs) + '\'s device' : 'a device with no name picked';
  }
}
function setViewAs(v) {
  S.viewAs = v;
  try { if (v === null) sessionStorage.removeItem(VIEW_AS_KEY); else sessionStorage.setItem(VIEW_AS_KEY, v); } catch (e) {}
  Array.from(S.frames.keys()).forEach(dropFrame);   // pages open as the new viewer
  load();
}
$('viewAsBtn').addEventListener('click', () => popMenu($('viewAsBtn'), [
  { label: 'referee view (everything)', icon: 'referee', run: () => setViewAs(null) },
  '-',
  ...S.players.map((p) => ({ label: 'as ' + p.name, icon: 'player', run: () => setViewAs(p.id) })),
  { label: 'as a player with no name', icon: 'player', run: () => setViewAs('') }
], { label: 'View as' }));
$('previewStrip').addEventListener('click', (e) => { if (e.target.closest('[data-stop-preview]')) setViewAs(null); });

function show(key, focusTab) {
  // All Books opens the book last open under it here, or its first.
  if (key === BOOKS) {
    const g = bookGroup();
    if (!g) return;
    let last = '';
    try { last = localStorage.getItem(bookKey()) || ''; } catch (e) {}
    key = fileKey(g.books.find((x) => fileKey(x) === last) || g.books[0]);
  }
  const f = S.files.find((x) => fileKey(x) === key);
  if (!f) return;
  S.active = key;
  if (f.kind === 'book') try { localStorage.setItem(bookKey(), key); } catch (e) {}
  setUrl();
  drawPoint(f);
  const who = copyFor(f);
  renderPick(f, who);
  const fk = who === null ? null : frameKey(f, who);
  // A PDF viewer is heavy: on the host, a per-player PDF keeps one frame,
  // for the copy picked now, rather than one per player. (Pages are light,
  // and keeping theirs keeps each copy's scroll position.)
  if (fk && f.kind === 'pdf' && f.perPlayer) {
    Array.from(S.frames.keys()).forEach((k) => { if (k !== fk && k.startsWith(fileKey(f) + '#')) dropFrame(k); });
  }
  if (fk && !S.frames.has(fk)) {
    const fr = document.createElement('iframe');
    fr.src = frameUrl(f, who, !isPage(f) ? f.modified : '');
    fr.title = titleOf(f) + (who ? ': ' + playerName(S.players, who) : f.perPlayer ? ': starting copy' : '');
    if (!isPage(f)) fr.className = 'viewer';
    fr.setAttribute('allow', 'fullscreen');
    fr.dataset.file = fileKey(f);
    fr.dataset.who = who;
    S.frames.set(fk, fr);
    S.versions.set(fk, f.modified);
    // Pages and PDFs report their sync status; images have nothing to sync.
    S.status.set(fk, f.kind === 'image' ? 'static' : 'connecting');
    $('frames').appendChild(fr);
  }
  const changedTab = S.shown !== fk;
  S.shown = fk;
  dismissNotice(key);
  if (S.look.delete(key)) { const m = document.querySelector('.tab[data-key="' + CSS.escape(key) + '"] .seen.look'); if (m) m.remove(); }
  if (!S.isHost && seenState(f)) {
    markSeen(f);
    const mark = document.querySelector('.tab[data-key="' + CSS.escape(key) + '"] .seen');
    if (mark) mark.remove();
  }
  S.frames.forEach((fr, k) => { fr.hidden = k !== fk; });
  $('who').hidden = !!fk;
  if (!fk) renderAsk(f);
  renderBooks(f);
  // All Books: its mark follows the book just opened.
  const row = tabRow(), gi = row.findIndex((t) => t.books), gt = document.querySelector('.tab[data-key="' + BOOKS + '"]');
  if (f.kind === 'book' && gi >= 0 && gt) drawTab(gt, row[gi], gi);
  const tabKey = f.kind === 'book' ? BOOKS : key;
  let on = null;
  document.querySelectorAll('.tab').forEach((b) => {
    const is = b.dataset.key === tabKey;
    b.setAttribute('aria-selected', is ? 'true' : 'false');
    b.tabIndex = is ? 0 : -1; // roving focus: arrow keys move within the tab list
    if (is) on = b;
  });
  fitTabs();   // the open tab is never one of those shrunk to fit
  if (on) {
    if (changedTab || focusTab) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (focusTab) on.focus();
  }
  updateSync();
}


// Point here (host): asks every player who can see the open page to look at
// it now. Only while its campaign is live, and not while it's hidden.
function drawPoint(f) {
  const b = $('pointBtn');
  b.hidden = !S.isHost || previewing() || !f || f.scope !== 'shared';
  if (b.hidden) return;
  b.disabled = !S.live || isHidden(f);
  b.innerHTML = withIcon('point', 'point here');
  b.title = !S.live ? 'Point here works while this campaign is live' : isHidden(f) ? 'Hidden from players: reveal it in the referee\'s dashboard first'
    : 'Point here: ask every player who can see this page to look at it now';
}
$('pointBtn').addEventListener('click', attempt(async () => {
  const f = activeFile();
  if (!f || !S.session) return;
  const r = await api('POST', '/api/admin/sessions/' + enc(S.session.id) + '/files/' + f.scope + '/' + enc(f.name) + '/show');
  const n = r && r.devices || 0;
  toast(n ? 'Pointed ' + n + ' device' + (n === 1 ? '' : 's') + ' to ' + titleOf(f) : 'No player\'s device that can see ' + titleOf(f) + ' is connected', !n);
}));

// The referee view's campaign picker: any campaign, live or not.
async function campaignMenu() {
  const list = await api('GET', '/api/admin/sessions');
  popMenu($('sessionBtn'), list.map((c) => ({
    label: c.name + (c.active ? ' (live)' : ''), icon: S.session && c.id === S.session.id ? 'check' : c.active ? 'live' : 'sessions',
    run: () => { want = c.id; S.active = null; setUrl(); load(); }
  })).concat(list.length ? ['-'] : [], [{ label: 'details', icon: 'info', run: detailsOverlay }]), { label: 'Campaign' });
}

function step(delta) {
  const list = tabRow();
  const f = activeFile();
  const i = list.findIndex((t) => t.books ? t.books.includes(f) : t === f);
  if (i < 0 || !list.length) return;
  show(rowKey(list[(i + delta + list.length) % list.length]), true);
}

// ---- connection state ----------------------------------------------------------

// What the connection button says. Players see words (the port means
// nothing to them); the referee sees LIVE. Before anything is live
// it reads "waiting", not a green LIVE.
const STATUS_TEXT = { live: 'connected', static: 'connected', waiting: 'waiting', connecting: 'connecting', offline: 'offline', closed: 'closed', down: 'offline' };
const STATUS_HINT = {
  live: 'Connected: what you type is saved and shared', static: 'Connected',
  waiting: 'Connected, waiting for the referee to start the session',
  connecting: 'Connecting…', offline: 'Offline: your changes are kept and sent when you\'re back',
  closed: 'This page was closed: what you type here isn\'t saved',
  down: 'Can\'t reach the referee\'s computer: check you\'re on the same Wi-Fi. Your changes are kept and sent when you\'re back'
};

function syncState() {
  if (!S.serverUp) return 'down';
  if (!S.session) return 'waiting';
  if (!S.shown) return 'live';   // nothing open that syncs
  return S.status.get(S.shown) || 'connecting';
}

let connectingTimer = 0;
function updateSync() {
  let st = syncState();
  // "connecting" only shows when it takes a while, so opening a tab doesn't flash amber.
  clearTimeout(connectingTimer);
  if (st === 'connecting') {
    connectingTimer = setTimeout(() => { if (syncState() === 'connecting') drawSync('connecting'); }, 800);
    if (!$('syncBtn').classList.contains('mg-state')) st = 'live';
  }
  drawSync(st);
  markTabs();
}

// markTabs puts a "!" on tabs whose page has lost its connection while the
// server is still there (one page's socket dropped): what's typed there is
// kept and sent once it reconnects. When the server is gone, the status
// says so for every page at once instead.
function markTabs() {
  const g = bookGroup();
  document.querySelectorAll('#tabs .tab[data-key]').forEach((t) => {
    const keys = t.dataset.key === BOOKS ? (g ? g.books.map(fileKey) : []) : [t.dataset.key];
    let off = false;
    if (S.serverUp) S.status.forEach((st, k) => { if (st === 'offline' && keys.some((key) => k === key || k.startsWith(key + '#'))) off = true; });
    let m = t.querySelector('.offmark');
    if (off && !m) {
      m = document.createElement('span');
      m.className = 'offmark';
      m.textContent = '!';
      m.title = 'Reconnecting: changes on this page are kept and sent when it\'s back';
      m.setAttribute('aria-label', 'reconnecting');
      t.appendChild(m);
    } else if (!off && m) m.remove();
  });
}
function drawSync(st) {
  const ok = st === 'live' || st === 'static';
  // Green LIVE on the host only when players can see the campaign shown.
  const lit = ok && (!S.isHost || S.live);
  const btn = $('syncBtn');
  btn.classList.toggle('is-live', lit);
  btn.classList.toggle('mg-state', !lit);
  btn.classList.toggle('notlive', ok && !lit);
  btn.classList.toggle('err', st === 'down' || st === 'closed');
  btn.classList.toggle('warn', st === 'connecting' || st === 'offline');
  if (ok && !lit) $('syncLabel').innerHTML = 'not live<span class="hide-sm">: players can\'t see this</span>';
  else $('syncLabel').textContent = ok && S.isHost ? 'LIVE' : STATUS_TEXT[st] || st;
  btn.title = (ok && S.isHost && !S.live ? 'Connected. Not live: players can\'t see this campaign' : STATUS_HINT[st] || st) + ' (i for details)';
  const fs = $('fullStatus');
  fs.className = 'full-status ' + (ok ? 'ok' : st === 'down' || st === 'closed' ? 'err' : 'warn');
  fs.textContent = ok ? '● connected' : '● ' + (STATUS_TEXT[st] || st);
  fs.hidden = !document.body.classList.contains('mg-full');
  announceConnection(st);
  fitHead();
}

// Screen readers hear when the connection drops and comes back, not every flicker.
let lastAnnounced = null;
function announceConnection(st) {
  const bad = st === 'down' || st === 'offline';
  if (lastAnnounced === null) { lastAnnounced = bad; return; }
  if (bad === lastAnnounced) return;
  lastAnnounced = bad;
  const live = $('srStatus');
  if (live) live.textContent = bad ? 'Connection lost. Your changes are kept.' : 'Connected again.';
}

// Status reports from pages (posted by inject.js) and the PDF viewer.
window.addEventListener('message', (e) => {
  if (e.origin !== location.origin || !e.data || e.data.mg !== 'status') return;
  S.frames.forEach((fr, k) => { if (fr.contentWindow === e.source) S.status.set(k, e.data.status); });
  updateSync();
});

// ---- overlays -------------------------------------------------------------------

function detailsOverlay() {
  const f = activeFile();
  const st = syncState();
  const rows = [
    ['campaign', S.session ? campaignTitle(S.session.name, S.session.gameType) + ' <span class="mg-muted">' + (S.live ? 'live now' : 'not live: players can\'t see this') + '</span>' : '<span class="mg-muted">none live</span>'],
    ['you are', S.isHost ? 'the referee (this is the host computer)'
      : S.me ? '<b>' + esc(meName()) + '</b> <span class="mg-muted">a player, on this device</span>'
      : 'a player' + (S.players.length ? ' <span class="mg-muted">no name picked yet: use "who are you?" at the top</span>' : '')],
    ['server', S.serverUp ? liveTag() + ' <span class="mg-muted">at ' + esc(location.host) + '</span>'
      : '<span class="mg-state err">unreachable</span> <span class="mg-muted">check this device is on the same Wi-Fi as the referee\'s computer</span>'],
  ];
  if (f) {
    const who = copyFor(f);
    rows.push(
      ['page', '<b>' + esc(titleOf(f)) + '</b>'],
      ['about', f.description ? '<span class="desc">' + esc(f.description) + '</span>' : '<span class="mg-muted">no description</span>'],
      ['tags', chips(f.tags) || '<span class="mg-muted">none</span>'],
      ['for', scopeTag(f.scope) + (f.perPlayer ? ' ' + perPlayerTag() : '')]
    );
    if (f.perPlayer) {
      rows.push(['copy', who === null ? '<span class="mg-muted">none yet: ' + (S.players.length ? 'pick your name first' : 'the referee hasn\'t added players') + '</span>'
        : S.isHost ? (who ? '<b>' + esc(playerName(S.players, who)) + '</b>\'s copy' : 'the starting copy <span class="mg-muted">each player\'s copy starts from it</span>')
        : 'yours, as <b>' + esc(meName()) + '</b> <span class="mg-muted">only you and the referee see it</span>']);
    }
    if (!f.combined) rows.push(
      ['file', esc(f.name)],
      ['type', f.kind === 'html' ? 'HTML page: entries are saved and synced' : f.kind === 'md' ? 'Markdown page: ticked boxes are saved and synced'
        : f.kind === 'pdf' ? 'PDF: form fields are saved and synced' : f.kind === 'book' ? 'Book: notes and favourites are saved and synced' : KIND_NAME[f.kind]],
      ['size', size(f.size)],
      ['changed', esc(when(f.modified)) + ' <span class="mg-muted">(' + esc(agoText(f.modified)) + ')</span>'],
      ['sync', f.kind === 'image' ? '<span class="mg-muted">nothing to sync</span>' : !S.shown ? '<span class="mg-muted">nothing open</span>'
        : esc(STATUS_HINT[st] || st)]
    );
  }
  overlay({ title: 'Details', icon: 'info', wide: true, body: kv(rows) });
}

async function helpOverlay() {
  const keys = [
    ['f', 'full screen on / off'], ['esc', 'leave full screen'], ['1 – 9', 'jump to a tab'],
    ['[  ]', 'previous / next tab'], ['t', 'filter the tabs by tag'], ['ctrl k  /', 'jump to a page'], ['← →', 'move between tabs (when a tab has focus)'], ['i', 'details'], ['?', 'this help']
  ];
  const mouse = [
    ['drag a tab', 'put the tabs in your own order (on this device)'],
    ['many tabs', 'the ones you\'re not on shrink to fit; the open one stays full size']
  ];
  // On a tablet the touch gestures come first; keyboard shortcuts follow,
  // for when a keyboard is attached.
  const touch = matchMedia('(pointer: coarse)').matches;
  const gestures = [
    [ic('pages') + ' pages', 'every page in a list, with search: the quickest way to find one'],
    ['tap the status', 'connection and page details'],
    ['hold a tab, then drag', 'put the tabs in your own order (on this device)'],
    ['pinch', 'zoom a PDF or a picture; double-tap to zoom in a step'],
    ['tap a checklist line', 'tick its box (Markdown pages)']
  ];
  const keysPart = '<hr class="mg-rule"><div class="mg-section-label">Keyboard shortcuts' + (touch ? ' (with a keyboard)' : '') + '</div>' + keysList(keys) + SHORTCUTS_NOTE;
  const v = await overlay({
    title: 'Help',
    icon: 'help',
    body: '<p><b>New here?</b> The <b>' + tourName() + '</b> walks you through every part of this screen, one step at a time.</p>' +
      (touch ? '<hr class="mg-rule"><div class="mg-section-label">Touch</div>' + kv(gestures) + keysPart
        : keysPart + '<hr class="mg-rule"><div class="mg-section-label">Tabs</div>' + kv(mouse)),
    actions: [{ label: tourName(), value: 'tour', kind: 'primary', icon: 'tutorial' }]
  });
  if (v === 'tour') tutorial();
}


$('sessionBtn').addEventListener('click', attempt(() => S.isHost ? campaignMenu() : detailsOverlay()));
$('syncBtn').addEventListener('click', detailsOverlay);
$('helpBtn').addEventListener('click', helpOverlay);
$('aboutBtn').addEventListener('click', () => aboutOverlay());
$('whoBtn').addEventListener('click', attempt(pickName));
$('filterBtn').addEventListener('click', filterOverlay);
$('pagesBtn').addEventListener('click', () => jump());

// ---- full screen ------------------------------------------------------------------
// Collapses the app UI to the tab strip, and also asks the browser for real
// full screen where it's supported (not on iPhone). Leaving browser full
// screen with the browser's own controls leaves our mode too.

let ownFullscreen = false;
const root = document.documentElement;
const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;

function setFull(on, browserToo = true) {
  document.body.classList.toggle('mg-full', on);
  try { localStorage.setItem(FULL_KEY, on && S.session ? S.session.id : ''); } catch (e) {}
  $('fullStatus').hidden = !on;
  const b = $('fullBtn');
  b.innerHTML = on ? withIcon('shrink', 'shrink') : withIcon('full', 'full screen');
  b.title = on ? 'Shrink: show the app bar again (f or esc)' : 'Full screen (f)';
  b.setAttribute('aria-pressed', String(on));
  fitTabs();
  if (on && browserToo && !fsElement()) {
    const req = root.requestFullscreen || root.webkitRequestFullscreen;
    if (req) {
      try {
        Promise.resolve(req.call(root)).then(() => { ownFullscreen = true; }, () => {});
      } catch (e) {}
    }
  } else if (!on && fsElement() && ownFullscreen) {
    ownFullscreen = false;
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (exit) try { Promise.resolve(exit.call(document)).catch(() => {}); } catch (e) {}
  }
}
const onFsChange = () => {
  if (!fsElement() && ownFullscreen) { ownFullscreen = false; setFull(false); }
};
document.addEventListener('fullscreenchange', onFsChange);
document.addEventListener('webkitfullscreenchange', onFsChange);
$('fullBtn').addEventListener('click', () => setFull(!document.body.classList.contains('mg-full')));

// The collapsed layout comes back in load(), for the campaign it was chosen
// in (browser full screen needs a click, so not that).
$('fullBtn').innerHTML = withIcon('full', 'full screen');

// ---- keyboard ----------------------------------------------------------------------

// Quick jump: every tab, by title, file name, description or tag.
function jump() {
  if (!S.files.length) return;
  quickJump({
    title: 'Jump to a page', placeholder: 'page or #tag',
    items: S.files.map((f) => ({
      title: titleOf(f), sub: SCOPE[f.scope].label + (f.perPlayer ? ' · per player' : ''), icon: f.combined ? 'combined' : 'kind-' + f.kind, cls: SCOPE[f.scope].cls,
      tags: f.tags, text: f.name + ' ' + (f.description || ''), run: () => show(fileKey(f), true)
    }))
  });
}

document.addEventListener('keydown', (e) => {
  if (isJumpKey(e) && !document.querySelector('dialog[open]')) { e.preventDefault(); jump(); return; }
  if (!shortcutAllowed(e)) return;
  const k = e.key;
  if (k === '/') { e.preventDefault(); jump(); return; }
  if (k === 'f') { setFull(!document.body.classList.contains('mg-full')); }
  else if (k === 'Escape' && document.body.classList.contains('mg-full')) { setFull(false); }
  else if (/^[1-9]$/.test(k) && tabRow()[+k - 1]) { show(rowKey(tabRow()[+k - 1]), true); }
  else if (k === 't' && allTags(S.files).length) { filterOverlay(); }
  else if (k === '[') { step(-1); }
  else if (k === ']') { step(1); }
  else if ((k === 'ArrowRight' || k === 'ArrowLeft') && e.target.closest && e.target.closest('.tabs')) { step(k === 'ArrowRight' ? 1 : -1); }
  else if (k === 'i') { detailsOverlay(); }
  else if (k === '?') { helpOverlay(); }
  else return;
  e.preventDefault();
});

// ---- live updates ---------------------------------------------------------------------

// Opened by the tutorial button on the referee's start page: start the tour
// once the page is in and has switched on.
const wantTour = params.has('tour');
if (wantTour) setUrl();

app.render = render;
app.show = show;
app.load = load;
// After picking another name: frames reopen as the new player, and the
// events socket reconnects so the server knows who this device is now.
app.dropFrames = (which) => Array.from(S.frames.keys()).filter((k) => !which || which(k)).forEach(dropFrame);
app.setFull = setFull;
app.detailsOverlay = detailsOverlay;

switchLinks();
const events = listenEvents(load, (up) => { S.serverUp = up; updateSync(); }, onServerMessage);
app.reconnectEvents = () => events.reconnect();
load().then(async () => {
  if (!wantTour) return;
  for (let i = 0; i < 20 && document.documentElement.classList.contains('mg-arrive'); i++) await new Promise((r) => setTimeout(r, 100));
  tutorial();
});
