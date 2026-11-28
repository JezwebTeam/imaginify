'use strict';
// Design mode: the Optimise | Design switch, the canvas stage, the design's
// size and background, and the New design window.

(() => {
  const D = (window.ImaginifyDesign = window.ImaginifyDesign || {});
  const $ = (id) => document.getElementById(id);

  let doc = null;
  let zoom = 'fit';
  let scale = 1;
  /** Last colour chosen, kept while the background is transparent. */
  let lastColour = '#ffffff';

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
    if (design) layout();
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

  // ---------- stage ----------

  function layout() {
    const stage = $('ds-stage');
    if (!doc || !stage.clientWidth || !stage.clientHeight) return; // hidden
    const cs = getComputedStyle(stage);
    const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const fit = Math.min((stage.clientWidth - padX) / doc.width, (stage.clientHeight - padY) / doc.height);
    scale = zoom === 'fit' ? Math.max(0.01, fit) : Number(zoom);
    const frame = $('ds-frame');
    frame.style.width = `${Math.max(1, Math.round(doc.width * scale))}px`;
    frame.style.height = `${Math.max(1, Math.round(doc.height * scale))}px`;
    frame.classList.toggle('transparent', !doc.background);
    const view = $('ds-view');
    const px = D.viewResolution(doc, scale, window.devicePixelRatio);
    view.width = Math.max(1, Math.round(doc.width * px));
    view.height = Math.max(1, Math.round(doc.height * px));
    D.drawDoc(view.getContext('2d'), doc, px);
    $('ds-info').textContent = `${doc.width} × ${doc.height} px · ${Math.round(scale * 100)}%`;
  }

  // ---------- design settings ----------

  function syncPanel() {
    $('ds-w').value = doc.width;
    $('ds-h').value = doc.height;
    if (doc.background) lastColour = doc.background;
    $('ds-bg').value = lastColour;
    $('ds-transparent').checked = !doc.background;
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
      doc.width = Number($('ds-w').value);
      doc.height = Number($('ds-h').value);
      D.savePrefs({ width: doc.width, height: doc.height });
      layout();
    });
    $('ds-bg').addEventListener('input', () => {
      lastColour = $('ds-bg').value;
      doc.background = lastColour;
      $('ds-transparent').checked = false;
      D.savePrefs({ background: doc.background });
      layout();
    });
    $('ds-transparent').addEventListener('change', () => {
      doc.background = $('ds-transparent').checked ? null : lastColour;
      D.savePrefs({ background: doc.background });
      layout();
    });
    $('ds-zoom').addEventListener('change', () => {
      zoom = $('ds-zoom').value;
      layout();
    });
    new ResizeObserver(() => { if (zoom === 'fit') layout(); }).observe($('ds-stage'));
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
    $('ds-new-warn').hidden = doc.layers.length === 0;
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
      doc = D.newDoc({ width: Number($('ds-new-w').value), height: Number($('ds-new-h').value), background });
      D.savePrefs({ width: doc.width, height: doc.height, background });
      zoom = 'fit';
      $('ds-zoom').value = 'fit';
      $('ds-new-dialog').close();
      syncPanel();
      layout();
    });
  }

  // ---------- start ----------

  const prefs = D.loadPrefs();
  doc = D.newDoc(prefs);
  wireTabs();
  wirePanel();
  wireNewDialog();
  syncPanel();
  showScreen(prefs.screen);
})();
