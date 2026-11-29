'use strict';
// Design mode: the Layers list, layer actions, and the properties of the
// selected image or text layer.

(() => {
  const D = (window.ImaginifyDesign = window.ImaginifyDesign || {});
  const $ = (id) => document.getElementById(id);
  const S = D.state;

  // Static icon markup only (never user text).
  const ICON = {
    image: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><rect x="2" y="3" width="12" height="10" rx="1.5"/><circle cx="6" cy="6.5" r="1.2"/><path d="M2.5 12l3.5-3.5 2.5 2.5 2-2 3 3"/></svg>',
    text: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 4.5V3h10v1.5M8 3v10M6 13h4"/></svg>',
    eye: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>',
    eyeOff: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/><path d="M2.5 2.5l11 11"/></svg>',
    lock: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3.5" y="7" width="9" height="6.5" rx="1"/><path d="M5.5 7V5a2.5 2.5 0 015 0v2"/></svg>',
    unlock: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3.5" y="7" width="9" height="6.5" rx="1"/><path d="M5.5 7V5a2.5 2.5 0 014.8-1"/></svg>',
    left: '<svg viewBox="0 0 16 16" width="14" height="14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2 4h12M2 8h8M2 12h11"/></svg>',
    center: '<svg viewBox="0 0 16 16" width="14" height="14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2 4h12M4 8h8M3 12h10"/></svg>',
    right: '<svg viewBox="0 0 16 16" width="14" height="14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2 4h12M6 8h8M3 12h11"/></svg>',
  };

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // ---------- selection and layer actions ----------

  D.select = (id) => {
    S.sel = id;
    D.renderLayers();
    D.renderProps();
    D.positionSel();
  };

  function iconButton(svg, label, active, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `ds-icon${active ? ' active' : ''}`;
    b.innerHTML = svg;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  D.renderLayers = () => {
    const list = $('ds-layer-list');
    const layers = S.doc.layers;
    list.replaceChildren();
    for (let i = layers.length - 1; i >= 0; i--) {
      const l = layers[i];
      const li = document.createElement('li');
      li.className = `ds-layer${l.id === S.sel ? ' on' : ''}${l.hidden ? ' is-hidden' : ''}`;
      const icon = document.createElement('span');
      icon.className = 'ds-layer-icon';
      icon.innerHTML = l.type === 'image' ? ICON.image : ICON.text;
      const name = document.createElement('span');
      name.className = 'ds-layer-name';
      name.textContent = D.layerName(l);
      li.append(
        icon,
        name,
        iconButton(l.hidden ? ICON.eyeOff : ICON.eye, l.hidden ? 'Show layer' : 'Hide layer', l.hidden, () => {
          D.checkpoint();
          l.hidden = !l.hidden;
          D.render();
          D.renderLayers();
          D.updateUndo();
        }),
        iconButton(l.locked ? ICON.lock : ICON.unlock, l.locked ? 'Unlock layer' : 'Lock layer', l.locked, () => {
          D.checkpoint();
          l.locked = !l.locked;
          D.render();
          D.renderLayers();
          if (l.id === S.sel) D.renderProps();
          D.updateUndo();
        }),
      );
      li.addEventListener('click', () => D.select(l.id));
      list.append(li);
    }
    $('ds-layers-empty').hidden = layers.length > 0;
    const l = D.selected();
    const i = l ? layers.indexOf(l) : -1;
    $('ds-layer-up').disabled = !l || i === layers.length - 1;
    $('ds-layer-down').disabled = !l || i === 0;
    $('ds-layer-dup').disabled = !l;
    $('ds-layer-del').disabled = !l;
  };

  D.moveLayer = (dir) => {
    const l = D.selected();
    if (!l) return;
    const layers = S.doc.layers;
    const i = layers.indexOf(l);
    const j = i + dir;
    if (j < 0 || j >= layers.length) return;
    D.checkpoint();
    layers.splice(i, 1);
    layers.splice(j, 0, l);
    D.render();
    D.renderLayers();
    D.updateUndo();
  };

  D.duplicateLayer = () => {
    const l = D.selected();
    if (!l) return;
    D.checkpoint();
    const copy = JSON.parse(JSON.stringify(l));
    copy.id = D.newId();
    copy.x += 20;
    copy.y += 20;
    copy.locked = false;
    S.doc.layers.splice(S.doc.layers.indexOf(l) + 1, 0, copy);
    S.sel = copy.id;
    D.refreshPanels();
  };

  D.deleteLayer = () => {
    const l = D.selected();
    if (!l) return;
    D.checkpoint();
    S.doc.layers.splice(S.doc.layers.indexOf(l), 1);
    S.sel = null;
    D.refreshPanels();
    D.toast(`Deleted “${D.layerName(l)}”. Undo brings it back.`);
  };

  // ---------- properties ----------

  const TPL_GEOMETRY = `
    <div class="ds-group">
      <span class="ds-label">Position and size <span class="dim">px</span></span>
      <div class="ds-fields">
        <label>X <input id="ds-p-x" type="number" step="1"></label>
        <label>Y <input id="ds-p-y" type="number" step="1"></label>
        <label>W <input id="ds-p-w" type="number" min="1" step="1"></label>
        <label>H <input id="ds-p-h" type="number" min="1" step="1"></label>
      </div>
      <div class="row gap"><button type="button" id="ds-p-centre" class="small">Centre on canvas</button></div>
    </div>
    <div class="ds-group">
      <span class="ds-label">Opacity <output id="ds-p-opacity-out" class="dim"></output></span>
      <input type="range" id="ds-p-opacity" min="0" max="100" class="ds-range">
    </div>
    <p id="ds-p-locked" class="ds-warn" hidden>This layer is locked, so it can't be moved on the canvas. Unlock it in the Layers list.</p>`;

  const TPL_IMAGE = `
    <div class="ds-group">
      <span class="ds-label">Image</span>
      <p id="ds-p-name" class="ds-filename"></p>
      <span id="ds-p-natural" class="dim small"></span>
    </div>
    ${TPL_GEOMETRY}
    <label class="check"><input type="checkbox" id="ds-p-ratio"> Keep the image's shape when resizing</label>
    <div class="ds-group">
      <span class="ds-label">Quick placement</span>
      <div class="row gap wrap">
        <button type="button" id="ds-p-fit" class="small" title="Whole image visible, as big as fits">Fit canvas</button>
        <button type="button" id="ds-p-fill" class="small" title="Covers the canvas; edges may be cut off">Fill canvas</button>
        <button type="button" id="ds-p-original" class="small">Original size</button>
      </div>
    </div>`;

  const TPL_TEXT = `
    <div class="ds-group">
      <span class="ds-label">Text</span>
      <textarea id="ds-p-text" rows="3" aria-label="Text"></textarea>
    </div>
    <div class="ds-group">
      <span class="ds-label">Font</span>
      <select id="ds-p-font" aria-label="Font"></select>
      <div class="ds-fields">
        <label>Size (px) <input id="ds-p-size" type="number" min="4" max="2000" step="1"></label>
        <label>Colour <input id="ds-p-color" type="color"></label>
      </div>
      <div class="row gap wrap">
        <div class="ds-seg" role="group" aria-label="Style">
          <button type="button" id="ds-p-bold" title="Bold"><b>B</b></button>
          <button type="button" id="ds-p-italic" title="Italic"><i>I</i></button>
        </div>
        <div class="ds-seg" role="group" aria-label="Alignment">
          <button type="button" data-align="left" title="Align left">${ICON.left}</button>
          <button type="button" data-align="center" title="Align centre">${ICON.center}</button>
          <button type="button" data-align="right" title="Align right">${ICON.right}</button>
        </div>
      </div>
      <div class="ds-fields">
        <label>Line spacing <input id="ds-p-line" type="number" min="0.5" max="3" step="0.05"></label>
        <label>Letter spacing <input id="ds-p-spacing" type="number" min="-50" max="200" step="1"></label>
      </div>
    </div>
    <div class="ds-group">
      <span class="ds-label">Effects</span>
      <label class="check"><input type="checkbox" id="ds-p-stroke-on"> Outline</label>
      <div class="ds-fields ds-sub" id="ds-p-stroke-row">
        <label>Colour <input id="ds-p-stroke-color" type="color"></label>
        <label>Width <input id="ds-p-stroke-width" type="number" min="1" max="60" step="1"></label>
      </div>
      <label class="check"><input type="checkbox" id="ds-p-shadow-on"> Shadow</label>
      <div class="ds-fields ds-sub" id="ds-p-shadow-row">
        <label>Colour <input id="ds-p-shadow-color" type="color"></label>
        <label>Blur <input id="ds-p-shadow-blur" type="number" min="0" max="200" step="1"></label>
      </div>
    </div>
    ${TPL_GEOMETRY}`;

  /** After a property edit: redraw without rebuilding the panel, so the field keeps focus. */
  function after() {
    D.render();
    D.renderLayers();
    D.syncGeom();
    D.updateUndo();
  }

  function bindNumber(id, get, set) {
    const el = $(id);
    el.value = get();
    el.addEventListener('input', () => {
      const v = parseFloat(el.value);
      if (!Number.isFinite(v)) return;
      D.checkpoint(id + S.sel);
      set(v);
      after();
    });
  }

  function bindColour(id, get, set) {
    const el = $(id);
    el.value = get();
    el.addEventListener('input', () => {
      D.checkpoint(id + S.sel);
      set(el.value);
      after();
    });
  }

  function bindToggle(id, get, set) {
    const el = $(id);
    el.setAttribute('aria-pressed', String(get()));
    el.addEventListener('click', () => {
      D.checkpoint();
      set(!get());
      el.setAttribute('aria-pressed', String(get()));
      after();
    });
  }

  /** Refresh the position fields (skipping the one being typed in) after a drag or nudge. */
  D.syncGeom = () => {
    const l = D.selected();
    if (!l) return;
    for (const [id, v] of [['ds-p-x', l.x], ['ds-p-y', l.y], ['ds-p-w', l.w], ['ds-p-h', l.h]]) {
      const el = $(id);
      if (el && el !== document.activeElement) el.value = v;
    }
  };

  function wireGeometry(l) {
    bindNumber('ds-p-x', () => l.x, (v) => { l.x = Math.round(v); });
    bindNumber('ds-p-y', () => l.y, (v) => { l.y = Math.round(v); });
    bindNumber('ds-p-w', () => l.w, (v) => {
      const w = clamp(Math.round(v), 1, D.MAX_SIDE * 4);
      if (l.type === 'image' && l.lockRatio) l.h = Math.max(1, Math.round((l.h * w) / l.w));
      l.w = w;
    });
    if (l.type === 'image') {
      bindNumber('ds-p-h', () => l.h, (v) => {
        const h = clamp(Math.round(v), 1, D.MAX_SIDE * 4);
        if (l.lockRatio) l.w = Math.max(1, Math.round((l.w * h) / l.h));
        l.h = h;
      });
    } else {
      const h = $('ds-p-h');
      h.value = l.h;
      h.readOnly = true;
      h.title = 'The height follows the text';
    }
    $('ds-p-centre').addEventListener('click', () => {
      D.checkpoint();
      l.x = Math.round((S.doc.width - l.w) / 2);
      l.y = Math.round((S.doc.height - l.h) / 2);
      after();
    });
    const op = $('ds-p-opacity');
    const out = $('ds-p-opacity-out');
    op.value = Math.round(l.opacity * 100);
    out.textContent = `${op.value}%`;
    op.addEventListener('input', () => {
      D.checkpoint(`opacity${S.sel}`);
      l.opacity = Number(op.value) / 100;
      out.textContent = `${op.value}%`;
      after();
    });
    $('ds-p-locked').hidden = !l.locked;
  }

  function wireImage(l) {
    const im = D.images.get(l.src);
    $('ds-p-name').textContent = l.name;
    $('ds-p-natural').textContent = im ? `Original ${im.width} × ${im.height} px` : '';
    wireGeometry(l);
    const ratio = $('ds-p-ratio');
    ratio.checked = l.lockRatio;
    ratio.addEventListener('change', () => {
      D.checkpoint();
      l.lockRatio = ratio.checked;
      D.updateUndo();
    });
    const place = (mode) => {
      if (!im) return;
      D.checkpoint();
      const doc = S.doc;
      const k = mode === 'original' ? 1 : (mode === 'fit' ? Math.min : Math.max)(doc.width / im.width, doc.height / im.height);
      l.w = Math.max(1, Math.round(im.width * k));
      l.h = Math.max(1, Math.round(im.height * k));
      l.x = Math.round((doc.width - l.w) / 2);
      l.y = Math.round((doc.height - l.h) / 2);
      after();
    };
    $('ds-p-fit').addEventListener('click', () => place('fit'));
    $('ds-p-fill').addEventListener('click', () => place('fill'));
    $('ds-p-original').addEventListener('click', () => place('original'));
  }

  /** Redraw once the layer's font face has loaded (until then the canvas would use a fallback). */
  function whenFontReady(l) {
    document.fonts.load(D.fontString(l), l.text || 'A').then(after, after);
  }

  function wireEffect(l, key, defaults, fields) {
    const on = $(`ds-p-${key}-on`);
    const row = $(`ds-p-${key}-row`);
    on.checked = !!l[key];
    row.hidden = !l[key];
    for (const [id, prop] of fields) {
      const el = $(id);
      el.value = (l[key] || defaults)[prop];
      el.addEventListener('input', () => {
        if (!l[key]) return;
        const v = el.type === 'color' ? el.value : parseFloat(el.value);
        if (el.type !== 'color' && !Number.isFinite(v)) return;
        D.checkpoint(id + S.sel);
        l[key][prop] = el.type === 'color' ? v : clamp(v, Number(el.min), Number(el.max));
        after();
      });
    }
    on.addEventListener('change', () => {
      D.checkpoint();
      if (on.checked) {
        l[key] = { ...defaults };
        for (const [id, prop] of fields) {
          const el = $(id);
          const v = el.type === 'color' ? el.value : parseFloat(el.value);
          if (el.type === 'color' || Number.isFinite(v)) l[key][prop] = el.type === 'color' ? v : clamp(v, Number(el.min), Number(el.max));
        }
      } else {
        l[key] = null;
      }
      row.hidden = !on.checked;
      after();
    });
  }

  function wireText(l) {
    const ta = $('ds-p-text');
    ta.value = l.text;
    ta.addEventListener('input', () => {
      D.checkpoint(`text${l.id}`);
      l.text = ta.value;
      whenFontReady(l);
      after();
    });
    const font = $('ds-p-font');
    for (const f of D.FONTS) {
      const o = document.createElement('option');
      o.value = f.family;
      o.textContent = f.family;
      font.append(o);
    }
    font.value = l.font;
    font.addEventListener('change', () => {
      D.checkpoint();
      l.font = font.value;
      whenFontReady(l);
      after();
    });
    bindNumber('ds-p-size', () => l.size, (v) => { l.size = clamp(Math.round(v), 4, 2000); });
    bindColour('ds-p-color', () => l.color, (v) => { l.color = v; });
    bindToggle('ds-p-bold', () => l.bold, (v) => { l.bold = v; whenFontReady(l); });
    bindToggle('ds-p-italic', () => l.italic, (v) => { l.italic = v; whenFontReady(l); });
    const aligns = document.querySelectorAll('#ds-layer-props [data-align]');
    const markAlign = () => aligns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.align === l.align)));
    markAlign();
    aligns.forEach((b) => b.addEventListener('click', () => {
      D.checkpoint();
      l.align = b.dataset.align;
      markAlign();
      after();
    }));
    bindNumber('ds-p-line', () => l.lineHeight, (v) => { l.lineHeight = clamp(v, 0.5, 3); });
    bindNumber('ds-p-spacing', () => l.letterSpacing, (v) => { l.letterSpacing = clamp(v, -50, 200); });
    if (!D.HAS_LETTER_SPACING) {
      $('ds-p-spacing').disabled = true;
      $('ds-p-spacing').title = 'Letter spacing needs a newer system web view.';
    }
    wireEffect(l, 'stroke', { color: '#000000', width: 4 }, [['ds-p-stroke-color', 'color'], ['ds-p-stroke-width', 'width']]);
    wireEffect(l, 'shadow', { color: '#000000', blur: 16 }, [['ds-p-shadow-color', 'color'], ['ds-p-shadow-blur', 'blur']]);
    wireGeometry(l);
  }

  /** Show the design's settings, or the selected layer's properties. */
  D.renderProps = () => {
    const l = D.selected();
    const box = $('ds-layer-props');
    $('ds-doc-props').hidden = !!l;
    box.hidden = !l;
    if (!l) {
      $('ds-props-title').textContent = 'Design';
      box.replaceChildren();
      return;
    }
    if (l.type === 'image') {
      $('ds-props-title').textContent = 'Image layer';
      box.innerHTML = TPL_IMAGE; // static markup; values are set below through value / textContent
      wireImage(l);
    } else {
      $('ds-props-title').textContent = 'Text layer';
      box.innerHTML = TPL_TEXT;
      wireText(l);
    }
  };

  D.wireLayers = () => {
    $('ds-layer-up').addEventListener('click', () => D.moveLayer(1));
    $('ds-layer-down').addEventListener('click', () => D.moveLayer(-1));
    $('ds-layer-dup').addEventListener('click', D.duplicateLayer);
    $('ds-layer-del').addEventListener('click', D.deleteLayer);
  };
})();
