// Save: the book goes into a campaign as a .duck. book.html and (when kept,
// as by default: the picture links open it) the original PDF are posted as
// parts; the server writes the zip (internal/book). An edited book replaces
// itself, keeping the parts it already has by name (its PDF, and the pictures
// of a book made before picture links).
import { api, confirmDialog, dashboardUrl, enc, esc, ic, notice, refereeUrl, SCOPE, toast, withIcon } from '/_mg/ui.js';
import { finalDoc, useBook } from './review.js';
import { D, app } from './state.js';

let sessions = [];   // the campaigns, loaded when the step opens
let busy = false;

const LANG = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;

/** openDashboard goes to the dashboard the way its links do: the screen switches off. */
export function openDashboard(id) {
  const a = document.createElement('a');
  a.href = dashboardUrl(id);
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
    // Made here: going to the dashboard leaves Duckling, and the book with it.
    return '<div class="dk-narrow"><section class="mg-panel">' + title +
      '<p>A book is saved into a campaign, and there are none yet. Make one for it here.</p>' +
      '<form class="dk-form" data-act="new-campaign"><label class="mg-field"><span>Campaign name</span><input class="mg-input" name="name" maxlength="120" required></label>' +
      '<div class="dk-actions"><button type="submit" class="mg-btn primary">' + withIcon('add', 'make the campaign') + '</button></div></form></section></div>';
  }
  if (D.book) return editForm(title);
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
        '<span class="hint">for original page on every section and the links to pictures; the book gets as big as the PDF (' + Math.round(D.file.size / 1048576) + ' MB)</span></span></label>' +
      '<p class="mg-muted mg-small" id="saveStatus" aria-live="polite"></p>' +
      '<div class="dk-actions">' + (D.saved ? savedLinks() : '') +
        '<button type="submit" class="mg-btn primary" title="Save the book into the campaign">' + withIcon('check', 'save') + '</button></div>' +
    '</form></section></div>';
}

// Editing: the book stays where it is; only its title and language can change here.
function editForm(title) {
  const s = sessions.find((x) => x.id === D.book.session);
  return '<div class="dk-narrow"><section class="mg-panel">' + title +
    '<form class="dk-form" id="saveForm" data-act="save" novalidate>' +
      '<p class="dk-file">' + ic('kind-book') + '<span>' + esc(D.book.name) + ' <span class="mg-muted">in ' + esc(s ? s.name : D.book.session) +
        ', for the ' + esc(SCOPE[D.book.scope].label) + '</span></span></p>' +
      '<p class="mg-muted mg-small">Saving replaces the book. Its notes and favourites stay: every section and paragraph keeps its id.</p>' +
      '<label class="mg-field"><span>Title</span><input class="mg-input" name="title" maxlength="200" required value="' + esc(D.title) + '"></label>' +
      '<label class="mg-field"><span>Language <span class="hint">a code like en, de or fr</span></span>' +
        '<input class="mg-input dk-lang" name="lang" maxlength="20" required value="' + esc(D.lang) + '" autocomplete="off" spellcheck="false"></label>' +
      '<p class="mg-muted mg-small" id="saveStatus" aria-live="polite"></p>' +
      '<div class="dk-actions">' + savedLinks() +
        '<button type="submit" class="mg-btn primary" title="Save the changes into the book">' + withIcon('check', 'save') + '</button></div>' +
    '</form></section></div>';
}

// In the same tab, like every switch between Duckling and the rest of MotherGoose.
const savedLinks = () =>
  '<a class="mg-btn players" href="' + refereeUrl(D.saved.session, { scope: D.saved.scope, name: D.saved.name }) + '" data-switch="players" title="Open the book in the referee view">' + withIcon('open', 'open the book') + '</a>' +
  '<a class="mg-btn referee" href="' + dashboardUrl(D.saved.session) + '" data-switch="referee" title="Go to the campaign in the dashboard">' + withIcon('dashboard', 'open the dashboard') + '</a>';

async function save(form) {
  if (busy) return;
  const f = form.elements, ed = D.book;
  const s = sessions.find((x) => x.id === (ed ? ed.session : f.session.value));
  const scope = ed ? ed.scope : f.scope.value, title = f.title.value.trim(), lang = f.lang.value.trim();
  const name = ed ? ed.name : f.name.value.trim().replace(/\.duck$/i, '') + '.duck';
  if (!s) { toast('That campaign isn\'t there any more.', true); return; }
  if (!title) { toast('The book needs a title.', true); f.title.focus(); return; }
  if (name === '.duck' || /[/\\]/.test(name)) { toast('The file name can\'t be empty or have / or \\ in it.', true); f.name.focus(); return; }
  if (!LANG.test(lang)) { toast('The language is a short code, like en, de or pt-BR.', true); f.lang.focus(); return; }
  const taken = !ed && (s.files[scope] || []).some((x) => x.name === name);
  const refs = D.doc.querySelectorAll('.pdf-ref a').length;
  if (!ed && !f.keep.checked && refs && !(await confirmDialog('Without the PDF', 'The book has ' + refs + ' link' + (refs === 1 ? '' : 's') + ' to pictures in the original PDF. Without the PDF, they won\'t open. Save without it?', 'save without it', { icon: 'warning' }))) return;
  if (taken && !(await confirmDialog('Replace book', '"' + s.name + '" already has ' + name + ' for the ' + SCOPE[scope].label + '. Replace it? Its notes and favourites stay.', 'replace', { icon: 'upload' }))) return;
  D.title = title; D.lang = lang; D.session = s.id;
  const status = (t) => { const el = document.getElementById('saveStatus'); if (el) el.textContent = t; };
  const lock = (on) => form.querySelectorAll('input, select, button').forEach((el) => { el.disabled = on; });
  busy = true;
  lock(true);
  try {
    const doc = finalDoc();
    const html = '<!doctype html>\n' + doc.documentElement.outerHTML;
    const fd = new FormData();
    fd.append('scope', scope);
    fd.append('name', name);
    fd.append('book', new Blob([html], { type: 'text/html' }), 'book.html');
    // Only a book being edited has parts to keep; new content never has pictures.
    const keep = ed ? [...new Set([...doc.querySelectorAll('img[src^="images/"]')].map((i) => i.getAttribute('src')))] : [];
    if (ed && ed.source) keep.push('source.pdf');
    keep.forEach((k) => fd.append('keep', k));
    if (!ed && f.keep.checked) fd.append('source', D.file, 'source.pdf');
    status('Saving…');
    const r = await api('POST', '/api/admin/sessions/' + enc(s.id) + '/books', fd);
    D.saved = { session: s.id, scope: r.scope, name: r.name };
    D.dirty = false;
    if (!taken) (s.files[r.scope] = s.files[r.scope] || []).push({ name: r.name });
    // Editing goes on from what was saved, so the next save sends only what changes after it.
    if (ed) useBook({ session: ed.session, scope: ed.scope, name: ed.name, source: ed.source }, html);
    notice({ text: (r.replaced ? 'Replaced the book in ' : 'Saved the book in ') + s.name + (r.hidden ? ', hidden because the session is live (reveal it when ready)' : '') + ':', strong: r.name, icon: 'check', ms: 15000,
      action: { label: 'open the dashboard', icon: 'dashboard', run: () => openDashboard(s.id) } });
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
  async 'new-campaign'(form) {
    const s = await api('POST', '/api/admin/sessions', { name: form.elements.name.value.trim() });
    D.session = s.id;
    await draw(document.getElementById('view'));
  }
};
