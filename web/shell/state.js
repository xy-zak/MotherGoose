// The player view's state, shared by its modules. shell.js loads the data
// and draws the page: it fills in S and sets app's functions, which the other
// modules call.
import { playerName } from '/_mg/ui.js';

export const S = {
  session: null, files: [], isHost: false, serverUp: false,
  live: false,         // the campaign shown is the live one (the host can show any: the referee view)
  serverFiles: [],     // the pages in the referee's order (files is in this device's)
  loaded: false,       // after the first load, a session starting or ending is shown
  players: [],         // the live session's roster: [{ id, name }]
  me: null,            // this device's player id in it, or null
  active: null,        // the open tab: fileKey
  shown: null,         // the frame on screen: frameKey, or null (the "who are you?" panel)
  pick: new Map(),     // referee only: fileKey -> whose copy is shown ('' = the starting copy)
  frames: new Map(),   // frameKey -> iframe
  status: new Map(),   // frameKey -> sync status reported by the page or viewer
  versions: new Map(), // frameKey -> modified time the frame was loaded with (PDFs, images)
  viewAs: null,        // referee only: previewing as this player ('' = no name), or null for the full view
  look: new Set()      // pages the referee pointed at that the player put off ("later")
};

/** previewing: the referee is looking at the player view as a player's device would. */
export const previewing = () => S.isHost && S.viewAs !== null;
/** whoNow is the player this view acts as: the device's pick, or the one previewed. */
export const whoNow = () => (previewing() ? S.viewAs || null : S.me);

/** Set by shell.js: redraw, open a tab, reload, full screen, the details overlay. */
export const app = {
  render: () => {}, show: () => {}, load: async () => {}, setFull: () => {}, detailsOverlay: () => {},
  dropFrames: () => {}, reconnectEvents: () => {}, savePicks: () => {}
};

export const fileKey = (f) => f.scope + '/' + f.name;
// A per-player page has one frame per copy: "shared/sheet.html#ana", and
// "shared/sheet.html#" for the starting copy.
export const frameKey = (f, who) => f.perPlayer ? fileKey(f) + '#' + who : fileKey(f);
export const activeFile = () => S.files.find((f) => fileKey(f) === S.active);
export const meName = () => S.me ? playerName(S.players, S.me) : '';
