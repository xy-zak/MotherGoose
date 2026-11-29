// Duckling's state, shared by its modules. duckling.js opens and reads the
// PDF and draws the steps; review.js (styles, contents) and save.js change D
// and ask app to redraw.

export const D = {
  step: 'open',      // open · read · styles · contents · save
  from: null,        // { session, scope, file } when opened from a campaign
  book: null,        // editing a saved book: { session, scope, name, html, next, taken, source, added }
  inserts: [],       // PDFs inserted while editing: [{ name, title, pdf, analysis, roles, pageModes }]
  session: '',       // the campaign to save into (?session= preselects it)
  name: '',          // the PDF's file name
  file: null,        // the PDF itself (a Blob), sent as source.pdf on save
  pdf: null,         // PDF.js document (while editing: the last PDF inserted)
  abort: null,       // AbortController while reading
  progress: [0, 0],  // pages read, of
  analysis: null,    // readPdf's result (while editing: the last inserted PDF's, or none)
  roles: {},         // style key -> role
  pageModes: {},     // page number -> 'text' | 'picture' (a link to it) | 'ignore'
  edits: [],         // contents edits, replayed after every rebuild: [{ op, id, ... }]
  doc: null,         // the book, parsed (bookview.parseBook), with the edits applied
  title: '',
  lang: '',
  sel: '',           // the section picked in contents
  page: 1,           // the page shown in contents
  dirty: false,      // read but not saved yet
  saved: null        // { session, scope, name } after a save
};

/** Set by duckling.js: redraw the whole step, or go to another one. */
export const app = { render: () => {}, go: () => {} };

export const STEPS = [
  ['open', 'open', 'upload'],
  ['read', 'read', 'search'],
  ['styles', 'styles', 'font'],
  ['contents', 'contents', 'outline'],
  ['save', 'save', 'check']
];
