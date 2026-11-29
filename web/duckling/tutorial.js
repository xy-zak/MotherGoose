// The Duckling tutorial. It tours the workspace as it is: with a book open,
// it moves through the steps to show each one; without, it explains them on
// the row of steps. It changes nothing in the book, and ends on the step it
// started from.
import { ic } from '/_mg/ui.js';
import { startTour, tourRunning } from '/_mg/tour.js';
import { D, app } from './state.js';

const stepBtn = (step) => '.dk-step[data-step="' + step + '"]';
const canShow = (step) => D.step !== 'read' &&   // going elsewhere would stop the reading
  (step === 'open' || (step === 'styles' ? !!D.analysis : step !== 'read' && !!D.doc));

// A step's target that first goes to that step of Duckling (when it can),
// then highlights sel there; otherwise, that step's button. The tour reads
// targets on every frame, so this only goes once.
const on = (step, sel) => () => {
  if (D.step !== step && canShow(step)) app.go(step);
  return D.step === step ? sel : stepBtn(step);
};

function tourSteps() {
  const editing = !!D.book;
  return [
    { section: 'Welcome', title: 'Duckling', text:
      '<p>Duckling turns a PDF rulebook into a <b>book</b>: pages players can read, search and annotate on any device, with the printed page one tap away. Everything happens on this computer; nothing is sent anywhere until you save.</p>' +
      '<p>This tour shows each step' + (D.doc ? ', using the book that is open. Nothing in it changes' : '') + '. Use <b>next</b> and <b>back</b> (or <kbd>←</kbd> <kbd>→</kbd>), or click the timeline at the bottom. <kbd>esc</kbd> ends the tour.</p>' },
    { section: 'Steps', title: 'Five steps', target: '#steps', text:
      '<p><b>open</b>, <b>read</b>, <b>styles</b>, <b>contents</b> and <b>save</b>, in order. Once a PDF is read, you can go back and forth between the last three as often as you like; <b>next</b> at the end of the row goes on.</p>' },

    { section: 'Open and read', title: 'Open a PDF', target: on('open', '.dk-drop'), text:
      '<p>Drop a PDF here, or press to choose one (<kbd>o</kbd>). From the dashboard, <b>⋯ → make a book</b> on a PDF\'s row, or <b>+ add → book from a PDF</b>, opens it here straight away.</p>' +
      '<p>A PDF with a password asks for it.</p>' },
    { section: 'Open and read', title: 'Read', target: stepBtn('read'), text:
      '<p>Duckling reads the PDF page by page: its text, fonts and layout, and where the pictures worth seeing are. A bar shows how far it has got, and <b>cancel</b> (<kbd>esc</kbd>) stops it.</p>' +
      '<p>A 30-page PDF takes a few seconds; a big rulebook, under a minute.</p>' },

    { section: 'Styles', title: 'A role for each style', target: on('styles', '.dk-side'), text:
      '<p>Every text style found in the PDF (font, size, bold or italic), with a sample and how often it\'s used, and the role Duckling guessed: <b>chapter</b>, <b>section</b>, <b>subsection</b>, <b>entry title</b> (a spell, a monster), <b>body</b>, <b>box</b>, <b>caption</b> or <b>ignore</b>.</p>' +
      '<p>When a heading comes out as body text, or page numbers get in, change its role. A few changes usually fix a whole book. Press a sample to see where it\'s used.</p>' },
    { section: 'Styles', title: 'The preview', target: on('styles', '.dk-prev'), text:
      '<p>The book as players will see it, drawn by the reader itself, one page at a time. It follows every change at once; pick another page from the list at the top.</p>' },

    { section: 'Contents', title: 'The sections', target: on('contents', '.dk-side'), text:
      '<p>The book\'s tree of chapters, sections and subsections. Pick one, then:</p>' +
      '<ul><li>' + ic('edit') + ' <b>rename</b> it (<kbd>F2</kbd>)</li>' +
      '<li>' + ic('prev') + ' <b>raise</b> or ' + ic('next') + ' <b>lower</b> its level (<kbd>Alt</kbd> <kbd>←</kbd> <kbd>→</kbd>)</li>' +
      '<li>' + ic('up') + ' <b>merge</b> it into the one before (<kbd>m</kbd>): its heading becomes a bold line</li>' +
      '<li>' + ic('delete') + ' <b>delete</b> it: ads, the index, licence pages (<kbd>Delete</kbd>)</li>' +
      '<li>' + ic('reset') + ' <b>undo</b> the last change (<kbd>Ctrl</kbd> <kbd>Z</kbd>)</li></ul>' +
      '<p>The words themselves are never changed.</p>' },
    { section: 'Contents', title: 'Layout', target: on('contents', '.dk-layout'), text:
      '<p>How a page is laid out in the reader: <b>one column</b>, <b>two columns</b>, or <b>cards</b>, each entry (a spell, a monster) as a card in a grid.</p>' +
      '<p>Duckling suggests cards where a page holds three or more entries. Each reader can still change it on their own device.</p>' },
    { section: 'Contents', title: 'Text, link or ignore', target: on('contents', '.dk-orig'), text:
      '<p>The original page, beside its transcription. <kbd>←</kbd> <kbd>→</kbd> turn the pages.</p>' +
      '<p><b>text</b>, <b>link</b> or <b>ignore</b> decides how this page goes into the book. Maps, character sheets and full-page art are best as a <b>link</b>: the book says where they are, and players open that page of the original PDF. Duckling suggests one for each page.</p>' +
      '<p>Pictures are never copied into the book. Where a page has one worth seeing, the book has a link to it, with its caption; press it in the preview to see that page here.</p>' +
      (editing && !D.analysis ? '<p>When editing a saved book, this shows the PDF you insert into it.</p>' : '') },

    { section: 'Save', title: 'Save into a campaign', target: on('save', '.dk-narrow .mg-panel'), text: () =>
      (D.book
        ? '<p>Saving replaces the book where it is. You can change its title and language.</p>'
        : '<p>Pick the campaign, whether it\'s for the <b class="players">players</b> or only the <b class="referee">referee</b>, the title, the file name and the language (it gives the right word breaks and screen reader voice).</p>' +
          '<p><b>keep the original PDF</b> lets every section show its <b>original page</b>, and makes the links to pictures open; the book then gets as big as the PDF.</p>') +
      '<p>Then <b>open the book</b> in the referee view, or <b>open the dashboard</b>.</p>' },

    { section: 'Editing a book', title: 'Edit a saved book', target: editing ? on('contents', '[data-act="insert"]') : null, text:
      '<p>' + (editing ? 'This is a saved book, opened' : 'A saved book opens here') + ' from <b>⋯ → edit in Duckling</b> on its row in the dashboard, at <b>contents</b>. Rename, re-level, merge, delete and layout work as before, and every section and paragraph keeps its id, so players\' notes and favourites stay where they were.</p>' +
      '<p>' + ic('kind-pdf') + ' <b>insert a PDF here</b> adds a smaller PDF (a new monster, an errata) under the section picked: it is read, you check its <b>styles</b>, and its sections land at the end of that section, marked <b>added</b>. Saving sends only what is new.</p>' },

    { section: 'Done', title: 'That\'s Duckling', target: 'header [data-act="help"]', text:
      '<p>Run it again any time: ' + ic('help') + ' <b>help</b> (<kbd>?</kbd>), then ' + ic('tutorial') + ' <b>Duckling tutorial</b>.</p>' }
  ];
}

export function tutorial() {
  if (tourRunning()) return;
  const was = D.step;
  startTour({
    name: 'Duckling tutorial',
    steps: tourSteps(),
    onEnd: () => { if (D.step !== was && was !== 'read') app.go(was); }
  });
}
