'use strict';
// Design mode: the design data, size limits, presets and remembered choices.
// Shared through window.ImaginifyDesign (plain scripts, no bundler).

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

  const PREFS_KEY = 'imaginify.design.v1';
  const DEFAULTS = { width: 1080, height: 1080, background: '#ffffff', screen: 'optimise' };
  const COLOUR = /^#[0-9a-f]{6}$/i;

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
    return prefs;
  };

  D.savePrefs = (changes) => {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...D.loadPrefs(), ...changes })); } catch { /* storage unavailable */ }
  };
})();
