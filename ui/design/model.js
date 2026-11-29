'use strict';
// Design mode: the design data, layers, undo history, size limits, presets
// and remembered choices. Shared through window.ImaginifyDesign (plain
// scripts, no bundler).

(() => {
  const D = (window.ImaginifyDesign = window.ImaginifyDesign || {});

  /** Longest side of a design. Mirrors MAX_DESIGN_SIDE in core/src/design.rs. */
  D.MAX_SIDE = 8192;

  D.PRESETS = [
    { name: 'Instagram post', width: 1080, height: 1080 },
    { name: 'Instagram portrait', width: 1080, height: 1350 },
    { name: 'Story / Reel', width: 1080, height: 1920 },
    { name: 'YouTube thumbnail', width: 1280, height: 720 },
    { name: 'Full HD', width: 1920, height: 1080 },
    { name: 'A4 at 300 dpi', width: 2480, height: 3508 },
  ];

  /** Bundled fonts (ui/fonts/fonts.css). `fallback` is used only while a font loads. */
  D.FONTS = [
    { family: 'Inter', fallback: 'sans-serif' },
    { family: 'Roboto', fallback: 'sans-serif' },
    { family: 'Montserrat', fallback: 'sans-serif' },
    { family: 'Poppins', fallback: 'sans-serif' },
    { family: 'Playfair Display', fallback: 'serif' },
    { family: 'Lora', fallback: 'serif' },
    { family: 'Bebas Neue', fallback: 'sans-serif' },
    { family: 'Pacifico', fallback: 'cursive' },
  ];

  /** File types an image layer can come from (same list as the Optimise screen). */
  D.IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'tif', 'tiff', 'gif'];

  /** Everything the Design screen shows. `doc` is the only part undo restores. */
  /**
   * `revision` moves on with every edit, undo and redo; `exportedRevision` is
   * the revision the last successful export drew.
   */
  D.state = { doc: null, sel: null, zoom: 'fit', scale: 1, viewPx: 1, revision: 0, exportedRevision: 0 };

  /** Image keys an export in progress is drawing, so they are never released under it. */
  D.pinnedImages = new Set();

  /** True when the design has changes that were never exported (designs cannot be saved in 1.2.0). */
  D.hasUnexportedWork = () => D.state.revision !== D.state.exportedRevision && D.state.doc.layers.length > 0;

  /** Placed images by key: { bitmap, name, width, height } (width/height of the original file). */
  D.images = new Map();

  /** Most decoded pixels all placed images may hold at once (4 bytes each, so about 800 MB). */
  D.IMAGE_BUDGET_PIXELS = 200e6;

  /** Pixels an export has reserved for sharper copies it is loading or drawing. */
  D.reservedPixels = 0;


  const PREFS_KEY = 'imaginify.design.v1';
  const DEFAULTS = {
    width: 1080, height: 1080, background: '#ffffff', screen: 'optimise',
    format: 'png', quality: 88, name: 'Design',
  };
  const FORMATS = ['png', 'jpeg', 'webp'];
  const COLOUR = /^#[0-9a-f]{6}$/i;
  const HISTORY_MAX = 100;
  /** Edits with the same key within this many ms share one undo step (typing, sliding). */
  const COALESCE_MS = 1000;

  let nextLayer = 1;
  D.newId = () => `L${nextLayer++}`;

  /** Error message for a width/height pair (numbers or form strings), or null when valid. */
  D.sizeError = (width, height) => {
    const w = Number(width);
    const h = Number(height);
    if (String(width).trim() === '' || String(height).trim() === '' || !Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) {
      return 'Enter a whole number of pixels for both width and height.';
    }
    if (w > D.MAX_SIDE || h > D.MAX_SIDE) return `Each side can be at most ${D.MAX_SIDE} px.`;
    return null;
  };

  /** A new, empty design. `background` is a #rrggbb colour, or null for transparent. */
  D.newDoc = ({ width, height, background }) => ({
    version: 1,
    width,
    height,
    background,
    layers: [],
  });

  D.selected = () => D.state.doc.layers.find((l) => l.id === D.state.sel) || null;

  /** What the Layers list calls a layer. */
  D.layerName = (l) => {
    if (l.type === 'image') return l.name;
    const first = l.text.split('\n')[0].trim();
    if (!first) return 'Empty text';
    return first.length > 30 ? `${first.slice(0, 30)}…` : first;
  };

  // ---------- undo / redo ----------

  let undoStack = [];
  let redoStack = [];
  let lastKey = null;
  let lastTime = 0;

  const snapshot = () => JSON.stringify({ doc: D.state.doc, sel: D.state.sel });

  /** Record a state captured earlier (e.g. at the start of a drag) as one undo step. */
  D.pushUndo = (snap) => {
    undoStack.push(snap);
    if (undoStack.length > HISTORY_MAX) undoStack.shift();
    redoStack = [];
    lastKey = null;
    D.state.revision += 1;
    D.releaseImages();
  };

  /**
   * Free placed images that neither the design nor its undo/redo history uses
   * any more (after history is trimmed or redo is discarded).
   */
  D.releaseImages = () => {
    const used = usedImages(true);
    for (const [key, im] of D.images) {
      if (!used.has(key) && !D.pinnedImages.has(key)) {
        im.bitmap.close();
        D.images.delete(key);
      }
    }
  };

  /** Save the state before a change. Changes with the same key in quick succession share one step. */
  D.checkpoint = (key) => {
    D.state.revision += 1; // every edit counts, including ones merged into the previous undo step
    const now = Date.now();
    if (key && key === lastKey && now - lastTime < COALESCE_MS) {
      lastTime = now;
      return;
    }
    D.pushUndo(snapshot());
    lastKey = key || null;
    lastTime = now;
  };

  /** Image keys the current design and the undo (and optionally redo) history refer to. */
  function usedImages(withRedo) {
    const used = new Set(D.state.doc ? D.state.doc.layers.map((l) => l.src).filter(Boolean) : []);
    for (const snap of withRedo ? undoStack.concat(redoStack) : undoStack) {
      for (const m of snap.matchAll(/"src":"(img\d+)"/g)) used.add(m[1]);
    }
    return used;
  }

  /**
   * Pixels placed images will still hold after the next edit, plus what an
   * export has reserved. An edit discards redo, so images only redo refers to
   * do not count; images an export is drawing do.
   */
  D.imagePixelsAfterEdit = () => {
    const used = usedImages(false);
    for (const key of D.pinnedImages) used.add(key);
    let n = D.reservedPixels;
    for (const [key, im] of D.images) if (used.has(key)) n += im.bitmap.width * im.bitmap.height;
    return n;
  };

  /** Pixels held right now: every placed image in memory (redo-only ones too) plus reservations. */
  D.imagePixelsHeld = () => {
    let n = D.reservedPixels;
    for (const im of D.images.values()) n += im.bitmap.width * im.bitmap.height;
    return n;
  };

  D.snapshot = snapshot;
  D.canUndo = () => undoStack.length > 0;
  D.canRedo = () => redoStack.length > 0;

  function restore(snap) {
    if (D.cancelDrag) D.cancelDrag(); // a drag on the replaced design must not record or move anything
    const o = JSON.parse(snap);
    D.state.doc = o.doc;
    D.state.sel = o.doc.layers.some((l) => l.id === o.sel) ? o.sel : null;
    D.state.revision += 1;
    lastKey = null;
    D.refresh();
  }

  D.undo = () => {
    if (!undoStack.length) return;
    redoStack.push(snapshot());
    restore(undoStack.pop());
  };

  D.redo = () => {
    if (!redoStack.length) return;
    undoStack.push(snapshot());
    restore(redoStack.pop());
  };

  // ---------- remembered choices ----------

  /** Remembered choices, checked so a damaged or old entry falls back to the defaults. */
  D.loadPrefs = () => {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {}; } catch { saved = {}; }
    const prefs = { ...DEFAULTS };
    if (typeof saved !== 'object') return prefs;
    // Only real numbers count: a damaged entry must fall back, never throw while the screen starts.
    if (typeof saved.width === 'number' && typeof saved.height === 'number' && !D.sizeError(saved.width, saved.height)) {
      prefs.width = saved.width;
      prefs.height = saved.height;
    }
    if (saved.background === null || (typeof saved.background === 'string' && COLOUR.test(saved.background))) {
      prefs.background = saved.background;
    }
    if (saved.screen === 'design' || saved.screen === 'optimise') prefs.screen = saved.screen;
    if (FORMATS.includes(saved.format)) prefs.format = saved.format;
    if (Number.isInteger(saved.quality) && saved.quality >= 1 && saved.quality <= 100) prefs.quality = saved.quality;
    if (typeof saved.name === 'string' && saved.name.length <= 200) prefs.name = saved.name;
    return prefs;
  };

  D.savePrefs = (changes) => {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...D.loadPrefs(), ...changes })); } catch { /* storage unavailable */ }
  };
})();
