// Duckling: makes books out of PDF rulebooks, on the referee's computer
// (docs/DUCKLING.md). The PDF is read here, in the browser, and nothing is
// sent anywhere until save.
//
// This module opens and reads the PDF (or a saved book, to edit it), draws
// the steps, and handles clicks and keys. review.js has the styles and
// contents steps, save.js the last one, tutorial.js the tour.
import * as pdfjsLib from '/_mg/vendor/pdfjs-4.10.38/pdf.min.mjs';
import { $, aboutOverlay, anyOverlayOpen, attempt, confirmDialog, dashboardUrl, enc, esc, fitBar, ic, keysList, overlay, shortcutAllowed, toast, withIcon } from '/_mg/ui.js';
import { switchLinks } from '/_mg/fx.js';
import { readPdf } from './read.js';
import { D, app, STEPS } from './state.js';
import * as review from './review.js';
import * as save from './save.js';
import { tutorial } from './tutorial.js';

const LIB = '/_mg/vendor/pdfjs-4.10.38/';
pdfjsLib.GlobalWorkerOptions.workerSrc = LIB + 'pdf.worker.min.mjs';

const view = $('view'), steps = $('steps'), picker = $('picker');
let loading = null;   // PDF.js's loading task, while the PDF opens
let reading = '';     // the name of the PDF being read
let insertAt = '';    // the section a PDF being picked goes into (editing a book)

// ---- open and read -----------------------------------------------------------------

const isPdf = (f) => f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name));

const openView = () =>
  '<div class="dk-narrow"><section class="mg-panel"><div class="mg-panel-title"><span class="t">' + ic('kind-book') + 'Make a book</span></div>' +
    '<p>Duckling turns a PDF rulebook into a <b>book</b>: pages players can read, search and annotate on any device, with the printed page one tap away.</p>' +
    '<button type="button" class="dk-drop" data-act="pick" title="Choose a PDF from this computer (o)">' + ic('upload', 'lg') +
      '<b>drop a PDF here, or press to choose one</b>' +
      '<span class="mg-muted mg-small">It is read on this computer: nothing is sent anywhere until you save.</span></button>' +
    (D.doc ? '<p class="mg-muted mg-small">The book ' + esc(D.title) + ' is still open: pick a step above to go back to it.</p>' : '') +
  '</section></div>';

const readView = () =>
  '<div class="dk-narrow"><section class="mg-panel"><div class="mg-panel-title"><span class="t">' + ic('search') + 'Reading</span></div>' +
    '<p class="dk-file">' + ic('kind-pdf') + '<span>' + esc(reading) + '</span></p>' +
    '<progress id="readBar" max="1" value="0"></progress>' +
    '<p id="readText" class="mg-muted">opening…</p>' +
    '<div class="dk-actions"><button type="button" class="mg-btn" data-act="cancel" title="Stop reading (esc)">' + withIcon('close', 'cancel') + '</button></div>' +
  '</section></div>';

function progress(done, total) {
  const bar = $('readBar'), text = $('readText');
  if (!bar) return;
  bar.max = total || 1;
  bar.value = done;
  text.textContent = 'page ' + done + ' of ' + total;
}

// askPassword resolves with the password typed, or null for cancel.
async function askPassword(again) {
  let input = null;
  const v = await overlay({
    title: 'Password', icon: 'only',
    body: '<p>' + (again ? 'That password isn\'t right. Try again.' : esc(reading) + ' is protected by a password.') + '</p>' +
      '<form><label class="mg-field"><span>Password</span><input class="mg-input" type="password" autocomplete="off"></label></form>',
    actions: [{ label: 'cancel', value: null, kind: 'quiet', icon: 'close' }, { label: 'open', value: 'ok', kind: 'primary', icon: 'check' }],
    onOpen: (d) => {
      input = d.querySelector('input');
      input.focus();
      d.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); d.querySelector('.primary').click(); });
    }
  });
  return v === 'ok' ? input.value : null;
}

/**
 * readFile reads a PDF (a File or Blob) on the read step: { pdf, analysis,
 * meta }, or null when it was cancelled or couldn't be read (then it goes
 * to the step back).
 */
async function readFile(blob, name, back) {
  reading = name;
  go('read');
  const abort = D.abort = new AbortController();
  const task = loading = pdfjsLib.getDocument({
    data: new Uint8Array(await blob.arrayBuffer()),   // a copy: PDF.js hands it to its worker
    isEvalSupported: false,   // never compile code from inside a PDF
    enableXfa: false,
    standardFontDataUrl: LIB + 'standard_fonts/'
  });
  task.onPassword = (update, reason) => askPassword(reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD)
    .then((pw) => { if (pw === null) cancel(); else update(pw); });
  let pdf = null;
  try {
    pdf = await task.promise;
    loading = null;
    progress(0, pdf.numPages);
    const [analysis, meta] = await Promise.all([
      readPdf(pdf, { onProgress: progress, signal: abort.signal }),
      pdf.getMetadata().catch(() => null)
    ]);
    if (abort.signal.aborted) { pdf.destroy(); return null; }
    return { pdf, analysis, meta };
  } catch (e) {
    if (pdf) pdf.destroy();
    if (abort.signal.aborted) return null;   // cancelled: already gone back
    loading = null;
    go(back);
    toast('Couldn\'t read ' + name + ': ' + e.message, true);
    return null;
  }
}

// The PDF's own title, unless it's only a file name ("Microsoft Word - x.doc").
function titleOf(meta, name) {
  const t = String((meta && meta.info && meta.info.Title) || '').trim();
  return t && !/\.\w{2,4}$/.test(t) ? t : name.replace(/\.pdf$/i, '');
}

/** openPdf reads a PDF and goes on to the styles, to make a book of it. from: where in a campaign it came from. */
async function openPdf(blob, name, from = null) {
  if (D.dirty && !(await confirmDialog('Open another PDF', 'The book from ' + D.name + ' isn\'t saved. Open another PDF and lose it?', 'open another', { icon: 'upload' }))) return;
  review.reset();
  Object.assign(D, { file: blob, name, from, book: null, inserts: [], pdf: null, analysis: null, doc: null, edits: [], sel: '', page: 1, dirty: false, saved: null });
  if (from) D.session = from.session;
  const r = await readFile(blob, name, 'open');
  if (!r) return;
  const { analysis, meta } = r;
  D.pdf = r.pdf;
  D.analysis = analysis;
  D.roles = Object.fromEntries(analysis.styles.map((s) => [s.key, s.role]));
  D.pageModes = Object.fromEntries(analysis.pages.map((p) => [p.n, p.mode]));
  D.lang = analysis.language === 'und' ? '' : analysis.language;   // not sure: save asks
  D.title = titleOf(meta, name);
  D.dirty = true;
  review.rebuild();
  go('styles');
}

/** insertPdf reads a PDF to go into the book being edited, at the end of section at. */
async function insertPdf(blob, name, at) {
  const r = await readFile(blob, name, 'contents');
  if (!r) return;
  D.inserts.push({ name, title: titleOf(r.meta, name), pdf: r.pdf, analysis: r.analysis,
    roles: Object.fromEntries(r.analysis.styles.map((s) => [s.key, s.role])),
    pageModes: Object.fromEntries(r.analysis.pages.map((p) => [p.n, p.mode])) });
  review.useLastInsert();
  D.edits.push({ op: 'insert', id: at, n: D.inserts.length - 1 });
  D.dirty = true;
  review.rebuild();
  go('styles');
}

function cancel() {
  if (D.abort) D.abort.abort();
  if (loading) loading.destroy();
  loading = null;
  go(D.book ? 'contents' : 'open');
  toast('Stopped reading ' + reading);
}

// A PDF from a campaign: /duckling?session=…&scope=…&file=….pdf
async function fromCampaign(session, scope, file) {
  let r;
  try { r = await fetch('/s/' + enc(session) + '/' + enc(scope) + '/' + enc(file)); } catch (e) { r = null; }
  if (!r || !r.ok) { toast('Couldn\'t get ' + file + ' from the campaign' + (r ? ': ' + r.statusText : '') + '.', true); return; }
  await openPdf(await r.blob(), file, { session, scope, file });
}

// A saved book, to edit: /duckling?session=…&scope=…&book=….duck
async function openBook(session, scope, name) {
  const base = '/s/' + enc(session) + '/' + enc(scope) + '/' + enc(name) + '/';
  const [r, src] = await Promise.all([
    fetch(base + 'book.html', { cache: 'no-store' }).catch(() => null),
    fetch(base + 'source.pdf', { method: 'HEAD' }).catch(() => null)
  ]);
  if (!r || !r.ok) { toast('Couldn\'t get ' + name + ' from the campaign' + (r ? ': ' + r.statusText : '') + '.', true); return; }
  review.useBook({ session, scope, name, source: !!(src && src.ok) }, await r.text());
  go('contents');
}

// pick asks for a PDF: to make a book of, or (at: a section id) to insert there.
function pick(at = '') {
  insertAt = at;
  picker.value = '';
  picker.click();
}

// ---- the steps ------------------------------------------------------------------------

function drawSteps() {
  const at = STEPS.findIndex((s) => s[0] === D.step);
  const next = at >= 2 && at < 4 && STEPS[at + 1];
  steps.innerHTML = STEPS.map(([id, label, icon], i) => {
    const can = id === D.step || id === 'open' || (id === 'styles' ? !!D.analysis : id !== 'read' && !!D.doc);
    return '<button type="button" class="dk-step" data-act="step" data-step="' + id + '"' + (id === D.step ? ' aria-current="step"' : '') + (can ? '' : ' disabled') + '>' +
      '<span class="n">' + (i + 1) + '</span>' + withIcon(icon, label) + '</button>';
  }).join('') +
    (next ? '<button type="button" class="mg-btn primary small dk-next" data-act="step" data-step="' + next[0] + '" title="Next: ' + next[1] + '">' + withIcon('next', 'next: ' + next[1]) + '</button>' : '');
}

let fitHead = null;
function drawHead() {
  if (!fitHead) fitHead = fitBar(document.querySelector('header.mg-head'));
  const shown = D.doc ? D.title : D.name;
  $('bookSeg').innerHTML = shown ? ic(D.doc ? 'kind-book' : 'kind-pdf') + '<span class="label">' + esc(shown) + '</span>' : '<span class="label mg-muted">no PDF open</span>';
  $('dashLink').href = dashboardUrl(D.session);
  document.title = (shown ? shown + ' · ' : '') + 'Duckling';
}

function render() {
  view.dataset.step = D.step;
  drawSteps();
  drawHead();
  if (D.step === 'open') view.innerHTML = openView();
  else if (D.step === 'read') view.innerHTML = readView();
  else if (D.step === 'save') save.draw(view);
  else review.draw(view);
}

function go(step) {
  D.step = step;
  render();
}
app.render = render;
app.go = go;

// ---- help ---------------------------------------------------------------------------

async function helpOverlay() {
  const keys = [
    ['o', 'open a PDF (first step)'], ['↑ ↓', 'move through the sections (contents)'], ['← →', 'previous or next page (contents)'],
    ['F2', 'rename the section'], ['alt ← →', 'raise or lower its level'], ['m', 'merge it into the one before'],
    ['delete', 'delete it'], ['ctrl z', 'undo the last change to the contents'], ['?', 'this help'], ['esc', 'close a popup, or stop reading']
  ];
  const v = await overlay({
    title: 'Help', icon: 'help',
    body: '<p><b>Duckling</b> makes a <b>book</b> from a PDF in five steps: open it, let Duckling read it, check the <b>styles</b> (which text is a heading and which is body text), tidy the <b>contents</b>, and save it into a campaign.</p>' +
      '<p>The words are never changed. When something comes out wrong, a role, or making a page a <b>link</b> to the original, usually fixes it, and players can always see the <b>original page</b>. Pictures aren\'t copied into the book: where there is one worth seeing, the book links to its page of the PDF.</p>' +
      '<p>To change a saved book, use <b>⋯ → edit in Duckling</b> on its row in the dashboard. <b>insert a PDF here</b> then adds a smaller PDF under any section.</p>' +
      '<p><b>New here?</b> The <b>Duckling tutorial</b> walks through every step.</p>' +
      '<hr class="mg-rule"><div class="mg-section-label">Keyboard shortcuts</div>' + keysList(keys),
    actions: [{ label: 'Duckling tutorial', value: 'tour', kind: 'primary', icon: 'tutorial' }]
  });
  if (v === 'tour') tutorial();
}

// ---- clicks, keys and drops -----------------------------------------------------------------

const ACTS = Object.assign({
  about: () => aboutOverlay(),
  help: helpOverlay,
  pick: () => pick(),
  insert: () => pick(D.sel),
  cancel,
  step: (el) => (D.step === 'read' && el.dataset.step !== 'read' ? cancel() : go(el.dataset.step))
}, review.acts, save.acts);

// One handler for the page: buttons by click, selects by change, forms by submit.
function dispatch(e) {
  const el = e.target.closest && e.target.closest('[data-act]');
  if (!el || el.closest('dialog') || !ACTS[el.dataset.act]) return;
  const kind = el.matches('form') ? 'submit' : el.matches('select, input') ? 'change' : 'click';
  if (e.type !== kind) return;
  e.preventDefault();
  attempt(ACTS[el.dataset.act])(el, e);
}
['click', 'change', 'submit'].forEach((t) => document.addEventListener(t, dispatch));

// A picture link in the preview (#pdf=n) shows that page here; it never leaves Duckling.
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('#preview a[href^="#pdf="]');
  if (!a) return;
  e.preventDefault();
  review.showPdfPage(parseInt(a.getAttribute('href').slice(5), 10));
});

picker.addEventListener('change', () => {
  const f = picker.files[0];
  if (f && insertAt) attempt(insertPdf)(f, f.name, insertAt);
  else if (f) attempt(openPdf)(f, f.name);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && D.step === 'read' && !document.querySelector('dialog[open]')) { cancel(); return; }
  // The contents' keys include alt and ctrl ones, which shortcutAllowed leaves to fields.
  const field = e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  if (!field && !anyOverlayOpen() && review.keys(e)) { e.preventDefault(); return; }
  if (!shortcutAllowed(e)) return;
  if (e.key === '?') { e.preventDefault(); helpOverlay(); }
  else if (e.key === 'o' && D.step === 'open') pick();
});

// Files dropped anywhere never replace the page (the book would be lost);
// on the first step, a PDF opens.
document.addEventListener('dragover', (e) => {
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  view.classList.toggle('drag', D.step === 'open');
});
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) view.classList.remove('drag'); });
document.addEventListener('drop', (e) => {
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  view.classList.remove('drag');
  if (D.step !== 'open') return;
  const f = [...e.dataTransfer.files].find(isPdf);
  if (f) attempt(openPdf)(f, f.name); else toast('That isn\'t a PDF: Duckling makes books from PDFs.', true);
});

// Leaving with a book that isn't saved asks first: the dashboard link here,
// the browser for a reload or closing the tab.
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[data-switch]');
  if (!a || !D.dirty || a.target === '_blank') return;
  e.preventDefault();
  confirmDialog('Leave Duckling', 'The book from ' + D.name + ' isn\'t saved. Leave and lose it?', 'leave', { icon: 'close' })
    .then((ok) => { if (ok) { D.dirty = false; a.click(); } });
}, true);
addEventListener('beforeunload', (e) => { if (D.dirty) e.preventDefault(); });

// ---- start ------------------------------------------------------------------------------

switchLinks();
const q = new URLSearchParams(location.search);
D.session = q.get('session') || '';
render();
if (D.session && q.get('scope') && q.get('book')) {
  attempt(openBook)(D.session, q.get('scope'), q.get('book'));
} else if (D.session && q.get('scope') && q.get('file')) {
  attempt(fromCampaign)(D.session, q.get('scope'), q.get('file'));
}
