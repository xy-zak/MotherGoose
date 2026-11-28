// Save: the book goes into a campaign as a .duck. book.html, the pictures of
// picture pages and (when kept) the original PDF are posted as parts; the
// server writes the zip (internal/book).
import { api, confirmDialog, enc, esc, ic, notice, SCOPE, toast, viewUrl, withIcon } from '/_mg/ui.js';
import { renderPage } from './images.js';
import { finalDoc } from './review.js';
import { D, app } from './state.js';

let sessions = [];   // the campaigns, loaded when the step opens
let busy = false;

const dashUrl = (id) => '/admin' + (id ? '#/s/' + enc(id) : '');
const LANG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;

/** openDashboard goes to the dashboard the way its links do: the screen switches off. */
export function openDashboard(id) {
  const a = document.createElement('a');
  a.href = dashUrl(id);
  a.dataset.switch = 'referee';
  document.body.appendChild(a);
  a.click();   // fx.js's switchLinks takes it from here
  a.remove();
}

export async function draw(view) {
  view.innerHTML = '<div class="dk-narrow"><section class="mg-panel"><p class="mg-muted">Loading the campaigns…</p></section></div>';
  try { sessions = await api('GET', '/api/admin/sessions'); } catch (e) { toast(e.message, true); sessions = []; }
  if (D.step === 'save') view.innerHTML = form();
}

function form() {
  const title = '<div class="mg-panel-title"><span class="t">' + ic('check') + 'Save the book</span></div>';
  if (!sessions.length) {
    return '<div class="dk-narrow"><section class="mg-panel">' + title +
      '<p>A book is saved into a campaign, and there are none yet. Make one in the dashboard, then come back to this tab: the book is still here.</p>' +
      '<div class="dk-actions"><a class="mg-btn referee" href="/admin" target="_blank" rel="noopener" title="Opens the dashboard in a new tab">' + withIcon('dashboard', 'open the dashboard') + '</a>' +
      '<button type="button" class="mg-btn" data-act="reload-campaigns">' + withIcon('reset', 'look again') + '</button></div></section></div>';
  }
  const scope = (D.saved && D.saved.scope) || (D.from && D.from.scope) || 'shared';
  const file = (D.saved && D.saved.name) || D.name.replace(/\.pdf$/i, '') + '.duck';
  const side = (sc, hint) => '<label><input type="radio" name="scope" value="' + sc + '"' + (sc === scope ? ' checked' : '') + '>' +
    '<span><b>' + ic(SCOPE[sc].icon) + ' ' + SCOPE[sc].label + '</b><span class="hint">' + hint + '</span></span></label>';
  return '<div class="dk-narrow"><section class="mg-panel">' + title +
    '<form class="dk-form" id="saveForm" data-act="save" novalidate>' +
      '<label class="mg-field"><span>Campaign</span><select class="mg-input" name="session">' +
        sessions.map((s) => '<option value="' + esc(s.id) + '"' + (s.id === D.session ? ' selected' : '') + '>' + esc(s.name) + (s.gameType ? ' (' + esc(s.gameType) + ')' : '') + '</option>').join('') +
      '</select></label>' +
      '<fieldset class="mg-choice"><legend>Who it\'s for</legend>' +
        side('shared', 'players can open it once you reveal it, like any players\' page') +
        side('gm', 'only you, on this computer') + '</fieldset>' +
      '<label class="mg-field"><span>Title</span><input class="mg-input" name="title" maxlength="200" required value="' + esc(D.title) + '"></label>' +
      '<label class="mg-field"><span>File name <span class="hint">the page\'s name in the campaign</span></span><input class="mg-input" name="name" maxlength="115" required value="' + esc(file) + '"></label>' +
      '<label class="mg-field"><span>Language <span class="hint">a code like en, de or fr: it gives the right word breaks and screen reader voice</span></span>' +
        '<input class="mg-input dk-lang" name="lang" maxlength="20" required value="' + esc(D.lang) + '" autocomplete="off" spellcheck="false"></label>' +
      '<label class="mg-field check"><input type="checkbox" name="keep" checked><span>keep the original PDF' +
        '<span class="hint">for original page on every section; the book gets as big as the PDF (' + Math.round(D.file.size / 1048576) + ' MB)</span></span></label>' +
      '<p class="mg-muted mg-small" id="saveStatus" aria-live="polite"></p>' +
      '<div class="dk-actions">' + (D.saved ? savedLinks() : '') +
        '<button type="submit" class="mg-btn primary" title="Save the book into the campaign">' + withIcon('check', 'save') + '</button></div>' +
    '</form></section></div>';
}

const savedLinks = () =>
  '<a class="mg-btn" href="' + viewUrl(D.saved.session, { kind: 'book', scope: D.saved.scope, name: D.saved.name }) + '" target="_blank" rel="noopener" title="Open the saved book in a new tab">' + withIcon('open', 'open the book') + '</a>' +
  '<a class="mg-btn referee" href="' + dashUrl(D.saved.session) + '" data-switch="referee" title="Go to the campaign in the dashboard">' + withIcon('dashboard', 'open in MotherGoose') + '</a>';

async function save(form) {
  if (busy) return;
  const f = form.elements;
  const s = sessions.find((x) => x.id === f.session.value);
  const scope = f.scope.value, title = f.title.value.trim(), lang = f.lang.value.trim();
  const name = f.name.value.trim().replace(/\.duck$/i, '') + '.duck';
  if (!s) return;
  if (!title) { toast('The book needs a title.', true); f.title.focus(); return; }
  if (name === '.duck' || /[/\\]/.test(name)) { toast('The file name can\'t be empty or have / or \\ in it.', true); f.name.focus(); return; }
  if (!LANG.test(lang)) { toast('The language is a short code, like en, de or pt-BR.', true); f.lang.focus(); return; }
  const taken = (s.files[scope] || []).some((x) => x.name === name);
  if (taken && !(await confirmDialog('Replace book', '"' + s.name + '" already has ' + name + ' for the ' + SCOPE[scope].label + '. Replace it? Its notes and favourites stay.', 'replace', { icon: 'upload' }))) return;
  D.title = title; D.lang = lang; D.session = s.id;
  const status = (t) => { const el = document.getElementById('saveStatus'); if (el) el.textContent = t; };
  const lock = (on) => form.querySelectorAll('input, select, button').forEach((el) => { el.disabled = on; });
  busy = true;
  lock(true);
  try {
    const doc = finalDoc();
    const fd = new FormData();
    fd.append('scope', scope);
    fd.append('name', name);
    fd.append('book', new Blob(['<!doctype html>\n' + doc.documentElement.outerHTML], { type: 'text/html' }), 'book.html');
    const pics = [...new Set([...doc.querySelectorAll('img[src^="images/"]')].map((i) => i.getAttribute('src')))];
    for (let i = 0; i < pics.length; i++) {
      const m = pics[i].match(/page-(\d+)\./);
      if (!m) continue;   // shortcut: only whole-page pictures in phase 2; cut-out images come with phase 3
      status('Drawing picture page ' + (i + 1) + ' of ' + pics.length + '…');
      fd.append('image', await renderPage(D.pdf, +m[1], {}), pics[i].slice('images/'.length));
    }
    if (f.keep.checked) fd.append('source', D.file, 'source.pdf');
    status('Saving…');
    const r = await api('POST', '/api/admin/sessions/' + enc(s.id) + '/books', fd);
    D.saved = { session: s.id, scope: r.scope, name: r.name };
    D.dirty = false;
    if (!taken) (s.files[r.scope] = s.files[r.scope] || []).push({ name: r.name });
    notice({ text: (r.replaced ? 'Replaced the book in ' : 'Saved the book in ') + s.name + (r.hidden ? ', hidden because the session is live (reveal it when ready)' : '') + ':', strong: r.name, icon: 'check', ms: 15000,
      action: { label: 'open in MotherGoose', icon: 'dashboard', run: () => openDashboard(s.id) } });
    app.render();
  } catch (e) {
    lock(false);   // what was typed stays, to try again
    status('');
    throw e;
  } finally {
    busy = false;
  }
}

export const acts = {
  save,
  async 'reload-campaigns'() { await draw(document.getElementById('view')); }
};
