'use strict';
// Design mode: the Optimise | Design switch, the canvas stage, the design's
// size and background, the New design window, adding images and text, and
// starting everything up. Loaded last of the design scripts.

(() => {
  const D = (window.ImaginifyDesign = window.ImaginifyDesign || {});
  const $ = (id) => document.getElementById(id);
  const S = D.state;
  const { invoke } = window.__TAURI__.core;
  const { open: openDialog } = window.__TAURI__.dialog;

  /** Last colour chosen, kept while the background is transparent. */
  let lastColour = '#ffffff';
  let nextImage = 1;
  /** Bumped by New design, so images still queued for the old design are dropped. */
  let generation = 0;

  // ---------- messages ----------

  D.toast = (text) => {
    const t = $('ds-toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(D.toast.timer);
    D.toast.timer = setTimeout(() => { t.hidden = true; }, 4000);
  };

  // ---------- screen switch ----------

  D.isActive = () => !$('screen-design').hidden;

  function showScreen(name) {
    const design = name === 'design';
    $('screen-optimise').hidden = design;
    $('screen-design').hidden = !design;
    document.querySelector('.topbar .actions').hidden = design;
    document.body.classList.toggle('mode-design', design);
    for (const [id, on] of [['mode-optimise', !design], ['mode-design', design]]) {
      const tab = $(id);
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
    }
    D.savePrefs({ screen: design ? 'design' : 'optimise' });
    if (design) {
      D.showOutDir();
      layout();
    }
  }

  function wireTabs() {
    const tabs = [$('mode-optimise'), $('mode-design')];
    tabs[0].addEventListener('click', () => showScreen('optimise'));
    tabs[1].addEventListener('click', () => showScreen('design'));
    for (const tab of tabs) {
      tab.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const other = tab === tabs[0] ? tabs[1] : tabs[0];
        other.focus();
        other.click();
      });
    }
  }

  // ---------- drawing ----------

  /** Redraw the canvas and the selection box at the current size. */
  D.render = () => {
    const view = $('ds-view');
    D.drawDoc(view.getContext('2d'), S.doc, S.viewPx);
    D.positionSel();
  };

  /** Size the canvas for the current zoom, then redraw. */
  function layout() {
    const stage = $('ds-stage');
    const doc = S.doc;
    if (!doc || !stage.clientWidth || !stage.clientHeight) return; // hidden
    const cs = getComputedStyle(stage);
    const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const fit = Math.min((stage.clientWidth - padX) / doc.width, (stage.clientHeight - padY) / doc.height);
    S.scale = S.zoom === 'fit' ? Math.max(0.01, fit) : Number(S.zoom);
    const frame = $('ds-frame');
    frame.style.width = `${Math.max(1, Math.round(doc.width * S.scale))}px`;
    frame.style.height = `${Math.max(1, Math.round(doc.height * S.scale))}px`;
    frame.classList.toggle('transparent', !doc.background);
    const view = $('ds-view');
    S.viewPx = D.viewResolution(doc, S.scale, window.devicePixelRatio);
    view.width = Math.max(1, Math.round(doc.width * S.viewPx));
    view.height = Math.max(1, Math.round(doc.height * S.viewPx));
    $('ds-info').textContent = `${doc.width} × ${doc.height} px · ${Math.round(S.scale * 100)}%`;
    D.render();
  }

  D.updateUndo = () => {
    $('ds-undo').disabled = !D.canUndo();
    $('ds-redo').disabled = !D.canRedo();
  };

  /** Everything except the canvas size. */
  D.refreshPanels = () => {
    D.render();
    D.renderLayers();
    D.renderProps();
    D.updateUndo();
  };

  /** Everything, after the design itself was replaced (undo, redo, New design). */
  D.refresh = () => {
    syncPanel();
    layout();
    D.renderLayers();
    D.renderProps();
    D.updateUndo();
  };

  // ---------- design settings ----------

  function syncPanel() {
    $('ds-w').value = S.doc.width;
    $('ds-h').value = S.doc.height;
    if (S.doc.background) lastColour = S.doc.background;
    $('ds-bg').value = lastColour;
    $('ds-transparent').checked = !S.doc.background;
    $('ds-size-err').hidden = true;
  }

  function showError(el, text) {
    el.textContent = text || '';
    el.hidden = !text;
  }

  function wirePanel() {
    $('ds-swap').addEventListener('click', () => {
      [$('ds-w').value, $('ds-h').value] = [$('ds-h').value, $('ds-w').value];
    });
    $('ds-size-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const err = D.sizeError($('ds-w').value, $('ds-h').value);
      showError($('ds-size-err'), err);
      if (err) return;
      const width = Number($('ds-w').value);
      const height = Number($('ds-h').value);
      if (width === S.doc.width && height === S.doc.height) return;
      D.checkpoint();
      S.doc.width = width;
      S.doc.height = height;
      D.savePrefs({ width, height });
      layout();
      D.updateUndo();
    });
    $('ds-bg').addEventListener('input', () => {
      D.checkpoint('background');
      lastColour = $('ds-bg').value;
      S.doc.background = lastColour;
      $('ds-transparent').checked = false;
      D.savePrefs({ background: S.doc.background });
      layout();
      D.updateUndo();
    });
    $('ds-transparent').addEventListener('change', () => {
      D.checkpoint();
      S.doc.background = $('ds-transparent').checked ? null : lastColour;
      D.savePrefs({ background: S.doc.background });
      layout();
      D.updateUndo();
    });
    $('ds-zoom').addEventListener('change', () => {
      S.zoom = $('ds-zoom').value;
      layout();
    });
    new ResizeObserver(() => { if (S.zoom === 'fit') layout(); }).observe($('ds-stage'));
  }

  // ---------- New design window ----------

  function markPreset() {
    const w = Number($('ds-new-w').value);
    const h = Number($('ds-new-h').value);
    for (const b of $('ds-presets').children) {
      b.setAttribute('aria-pressed', String(w === Number(b.dataset.width) && h === Number(b.dataset.height)));
    }
  }

  function buildPresets() {
    const grid = $('ds-presets');
    for (const p of D.PRESETS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ds-preset';
      b.dataset.width = p.width;
      b.dataset.height = p.height;
      const box = document.createElement('span');
      box.className = 'ds-shape-box';
      const shape = document.createElement('span');
      shape.className = 'ds-shape';
      const k = 34 / Math.max(p.width, p.height);
      shape.style.width = `${Math.round(p.width * k)}px`;
      shape.style.height = `${Math.round(p.height * k)}px`;
      box.append(shape);
      const text = document.createElement('span');
      const name = document.createElement('span');
      name.className = 'ds-preset-name';
      name.textContent = p.name;
      const size = document.createElement('span');
      size.className = 'ds-preset-size';
      size.textContent = `${p.width} × ${p.height}`;
      text.append(name, size);
      b.append(box, text);
      b.addEventListener('click', () => {
        $('ds-new-w').value = p.width;
        $('ds-new-h').value = p.height;
        markPreset();
      });
      grid.append(b);
    }
  }

  function openNewDialog() {
    const prefs = D.loadPrefs();
    $('ds-new-w').value = prefs.width;
    $('ds-new-h').value = prefs.height;
    $('ds-new-bg').value = prefs.background || lastColour;
    $('ds-new-transparent').checked = !prefs.background;
    markPreset();
    showError($('ds-new-err'), null);
    $('ds-new-warn').hidden = !D.hasUnexportedWork();
    $('ds-new-dialog').showModal();
  }

  function wireNewDialog() {
    buildPresets();
    $('ds-new-limit').textContent = `Up to ${D.MAX_SIDE} px per side.`;
    for (const id of ['ds-w', 'ds-h', 'ds-new-w', 'ds-new-h']) $(id).max = D.MAX_SIDE;
    $('ds-new').addEventListener('click', openNewDialog);
    $('ds-new-w').addEventListener('input', markPreset);
    $('ds-new-h').addEventListener('input', markPreset);
    $('ds-new-swap').addEventListener('click', () => {
      [$('ds-new-w').value, $('ds-new-h').value] = [$('ds-new-h').value, $('ds-new-w').value];
      markPreset();
    });
    $('ds-new-cancel').addEventListener('click', () => $('ds-new-dialog').close());
    $('ds-new-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const err = D.sizeError($('ds-new-w').value, $('ds-new-h').value);
      showError($('ds-new-err'), err);
      if (err) return;
      const background = $('ds-new-transparent').checked ? null : $('ds-new-bg').value;
      D.checkpoint();
      generation += 1;
      S.doc = D.newDoc({ width: Number($('ds-new-w').value), height: Number($('ds-new-h').value), background });
      S.sel = null;
      S.exportedRevision = S.revision; // nothing new to lose yet (undo still brings the old design back)
      D.savePrefs({ width: S.doc.width, height: S.doc.height, background });
      S.zoom = 'fit';
      $('ds-zoom').value = 'fit';
      $('ds-new-dialog').close();
      D.refresh();
    });
  }

  // ---------- adding images and text ----------

  const extOf = (p) => String(p).split(/[\\/]/).pop().split('.').pop().toLowerCase();
  const nameOf = (p) => String(p).split(/[\\/]/).pop();

  /**
   * Load one image through the app's decoder and place it, centred and fitted
   * to 80% of the design. The design is read again after loading: undo or redo
   * may have replaced it meanwhile, and the image goes into the current one.
   * Returns false when a New design made the image obsolete.
   */
  async function addImage(path, gen) {
    const buf = await invoke('design_image', { path, maxSide: Math.max(S.doc.width, S.doc.height) });
    if (gen !== generation) return false;
    const view = new DataView(buf);
    const width = view.getUint32(0, true);
    const height = view.getUint32(4, true);
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(buf, 9)], { type: 'image/png' }));
    if (gen !== generation) {
      bitmap.close();
      return false;
    }
    if (D.imagePixelsAfterEdit() + bitmap.width * bitmap.height > D.IMAGE_BUDGET_PIXELS) {
      bitmap.close();
      throw new Error('this design already holds as many large images as Imaginify can keep in memory. Remove some (undo history keeps removed ones for a while), or start a new design');
    }
    D.finishDrag(); // a drag in progress is recorded first, so undo steps back in order
    const doc = S.doc;
    D.checkpoint(); // before the image is stored, so releasing unused images cannot drop it
    const key = `img${nextImage++}`;
    D.images.set(key, { bitmap, name: nameOf(path), path, width, height });
    const k = Math.min(1, (doc.width * 0.8) / width, (doc.height * 0.8) / height);
    const w = Math.max(1, Math.round(width * k));
    const h = Math.max(1, Math.round(height * k));
    const l = {
      id: D.newId(), type: 'image', src: key, name: nameOf(path),
      x: Math.round((doc.width - w) / 2), y: Math.round((doc.height - h) / 2), w, h,
      opacity: 1, hidden: false, locked: false, lockRatio: true,
    };
    doc.layers.push(l);
    S.sel = l.id;
    D.refreshPanels();
    return true;
  }

  /** Add images one at a time (each is decoded in full, so never in parallel). */
  async function addImages(paths) {
    const images = paths.filter((p) => D.IMAGE_EXTS.includes(extOf(p)));
    const skipped = paths.length - images.length;
    const gen = generation;
    // One message at the end, so a later problem does not hide an earlier one.
    const problems = [];
    if (skipped) problems.push(`${skipped} ${skipped === 1 ? 'item was' : 'items were'} skipped: only image files can be placed on a design.`);
    for (const path of images) {
      try {
        if (!(await addImage(path, gen))) break; // a New design replaced the one these were for
      } catch (e) {
        problems.push(`${nameOf(path)} could not be added: ${e instanceof Error ? e.message : e}.`);
      }
    }
    if (problems.length) D.toast(problems.join(' '));
  }

  async function pickImages() {
    const picked = await openDialog({
      multiple: true,
      title: 'Choose images to place',
      filters: [{ name: 'Images', extensions: D.IMAGE_EXTS }],
    });
    if (picked) addImages(Array.isArray(picked) ? picked : [picked]);
  }

  /** Files dropped while the Design screen shows (routed here by main.js). */
  D.onDrop = (payload) => {
    D.showDropTarget(payload.type === 'enter' || payload.type === 'over');
    if (payload.type === 'drop' && payload.paths && payload.paths.length) addImages(payload.paths);
  };

  function addText() {
    const doc = S.doc;
    const size = Math.max(12, Math.round(Math.min(doc.width, doc.height) * 0.08));
    const w = Math.round(doc.width * 0.7);
    // Dark text on light or transparent backgrounds, white text on dark ones.
    const n = doc.background ? parseInt(doc.background.slice(1), 16) : 0xffffff;
    const dark = 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255) > 150;
    const l = {
      id: D.newId(), type: 'text', text: 'Your text here', font: 'Inter', size,
      color: dark ? '#111827' : '#ffffff', bold: true, italic: false, align: 'center',
      lineHeight: 1.2, letterSpacing: 0, stroke: null, shadow: null,
      x: Math.round((doc.width - w) / 2), y: 0, w, h: size, opacity: 1, hidden: false, locked: false,
    };
    D.layoutText(l);
    l.y = Math.round((doc.height - l.h) / 2);
    D.checkpoint();
    doc.layers.push(l);
    S.sel = l.id;
    D.refreshPanels();
    // Redraw when the font arrives, without rebuilding the panel (that would take focus from the text box).
    const redraw = () => {
      D.render();
      D.renderLayers();
      D.syncGeom();
    };
    document.fonts.load(D.fontString(l), l.text).then(redraw, redraw);
    const ta = $('ds-p-text');
    if (ta) {
      ta.focus();
      ta.select();
    }
  }

  // ---------- start ----------

  const prefs = D.loadPrefs();
  S.doc = D.newDoc(prefs);
  wireTabs();
  wirePanel();
  wireNewDialog();
  D.wireStage();
  D.wireLayers();
  D.wireExport();
  $('ds-add-image').addEventListener('click', pickImages);
  $('ds-add-text').addEventListener('click', addText);
  $('ds-undo').addEventListener('click', D.undo);
  $('ds-redo').addEventListener('click', D.redo);
  document.fonts.addEventListener('loadingdone', () => { if (D.isActive()) D.render(); });
  syncPanel();
  D.renderLayers();
  D.renderProps();
  D.updateUndo();
  showScreen(prefs.screen);
})();
