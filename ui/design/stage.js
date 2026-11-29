'use strict';
// Design mode: the canvas stage. Selecting, moving and resizing layers with
// snap guides, the selection box, and the keyboard shortcuts.

(() => {
  const D = (window.ImaginifyDesign = window.ImaginifyDesign || {});
  const $ = (id) => document.getElementById(id);
  const S = D.state;

  /** Snapping distance in screen pixels. */
  const SNAP_PX = 6;
  /** Movement in screen pixels before a press becomes a drag. */
  const DRAG_PX = 2;
  const MIN_IMAGE = 8;
  const MIN_TEXT_WIDTH = 40;

  /** The drag in progress: { mode, handle, id, start, orig, before, moved }. */
  let drag = null;

  /** Place the selection box over the selected layer (hidden when none). */
  D.positionSel = () => {
    const box = $('ds-sel');
    const l = D.selected();
    if (!l || l.hidden) {
      box.hidden = true;
      return;
    }
    if (l.type === 'text') D.layoutText(l);
    box.hidden = false;
    box.classList.toggle('locked', l.locked);
    box.style.left = `${l.x * S.scale}px`;
    box.style.top = `${l.y * S.scale}px`;
    box.style.width = `${l.w * S.scale}px`;
    box.style.height = `${l.h * S.scale}px`;
  };

  function showGuides(gx, gy) {
    const v = $('ds-guide-v');
    const h = $('ds-guide-h');
    v.hidden = gx == null;
    h.hidden = gy == null;
    if (gx != null) v.style.left = `${gx * S.scale}px`;
    if (gy != null) h.style.top = `${gy * S.scale}px`;
  }

  function toDoc(e) {
    const r = $('ds-overlay').getBoundingClientRect();
    return { x: (e.clientX - r.left) / S.scale, y: (e.clientY - r.top) / S.scale };
  }

  /** Topmost visible, unlocked layer under a point. */
  function hitTest(p) {
    const layers = S.doc.layers;
    for (let i = layers.length - 1; i >= 0; i--) {
      const l = layers[i];
      if (l.hidden || l.locked) continue;
      if (l.type === 'text') D.layoutText(l);
      if (p.x >= l.x && p.x <= l.x + l.w && p.y >= l.y && p.y <= l.y + l.h) return l;
    }
    return null;
  }

  /** Snap a moving layer's edges and centre to the canvas and to other layers. */
  function snap(l, nx, ny) {
    const doc = S.doc;
    const th = SNAP_PX / S.scale;
    const xs = [0, doc.width / 2, doc.width];
    const ys = [0, doc.height / 2, doc.height];
    for (const o of doc.layers) {
      if (o === l || o.hidden) continue;
      if (o.type === 'text') D.layoutText(o);
      xs.push(o.x, o.x + o.w / 2, o.x + o.w);
      ys.push(o.y, o.y + o.h / 2, o.y + o.h);
    }
    const pick = (pos, size, targets) => {
      let best = th;
      let out = pos;
      let guide = null;
      for (const edge of [0, size / 2, size]) {
        for (const t of targets) {
          const d = Math.abs(pos + edge - t);
          if (d < best) {
            best = d;
            out = t - edge;
            guide = t;
          }
        }
      }
      return [out, guide];
    };
    const [x, gx] = pick(nx, l.w, xs);
    const [y, gy] = pick(ny, l.h, ys);
    return { x, y, gx, gy };
  }

  function resize(l, p, free) {
    const o = drag.orig;
    const west = drag.handle.includes('w');
    const north = drag.handle.includes('n');
    const ax = west ? o.x + o.w : o.x;
    const ay = north ? o.y + o.h : o.y;
    let w = west ? ax - p.x : p.x - ax;
    if (l.type === 'text') {
      // Text boxes change width; the height follows the wrapped text.
      w = Math.max(MIN_TEXT_WIDTH, w);
      l.w = Math.round(w);
      l.x = Math.round(west ? ax - w : ax);
      return;
    }
    w = Math.max(MIN_IMAGE, w);
    let h = Math.max(MIN_IMAGE, north ? ay - p.y : p.y - ay);
    if (!free && l.lockRatio) {
      const k = Math.max(w / o.w, h / o.h);
      w = o.w * k;
      h = o.h * k;
    }
    l.w = Math.round(w);
    l.h = Math.round(h);
    l.x = Math.round(west ? ax - w : ax);
    l.y = Math.round(north ? ay - h : ay);
  }

  function onPointerDown(e) {
    if (e.button !== 0) return;
    const p = toDoc(e);
    const handle = e.target.dataset ? e.target.dataset.h : undefined;
    const l = handle ? D.selected() : hitTest(p);
    if (!l) {
      D.select(null);
      return;
    }
    if (l.id !== S.sel) D.select(l.id);
    $('ds-overlay').setPointerCapture(e.pointerId);
    drag = {
      mode: handle ? 'resize' : 'move',
      handle,
      id: l.id,
      start: p,
      orig: { x: l.x, y: l.y, w: l.w, h: l.h },
      before: D.snapshot(),
      moved: false,
    };
    e.preventDefault();
  }

  function onPointerMove(e) {
    const ov = $('ds-overlay');
    if (!drag) {
      ov.style.cursor = hitTest(toDoc(e)) ? 'move' : 'default';
      return;
    }
    const l = S.doc.layers.find((x) => x.id === drag.id);
    if (!l) return;
    const p = toDoc(e);
    const dx = p.x - drag.start.x;
    const dy = p.y - drag.start.y;
    if (!drag.moved && Math.hypot(dx, dy) * S.scale < DRAG_PX) return;
    drag.moved = true;
    if (drag.mode === 'move') {
      const s = e.altKey
        ? { x: drag.orig.x + dx, y: drag.orig.y + dy, gx: null, gy: null }
        : snap(l, drag.orig.x + dx, drag.orig.y + dy);
      l.x = Math.round(s.x);
      l.y = Math.round(s.y);
      showGuides(s.gx, s.gy);
    } else {
      resize(l, p, e.shiftKey);
    }
    D.render();
    D.syncGeom();
  }

  function onPointerEnd() {
    if (!drag) return;
    if (drag.moved) D.pushUndo(drag.before);
    drag = null;
    showGuides(null, null);
    D.renderLayers();
    D.updateUndo();
  }

  /** End a drag now, recording it, before another edit (an image that finished loading) is recorded. */
  D.finishDrag = onPointerEnd;

  /** Drop a drag without recording it (undo or redo replaced the design under it). */
  D.cancelDrag = () => {
    drag = null;
    showGuides(null, null);
  };

  function onDoubleClick(e) {
    const l = hitTest(toDoc(e));
    if (l && l.type === 'text') {
      D.select(l.id);
      const ta = $('ds-p-text');
      if (ta) {
        ta.focus();
        ta.select();
      }
    }
  }

  function onKeyDown(e) {
    if (!D.isActive() || document.querySelector('dialog[open]')) return;
    const t = e.target;
    const typing = t.matches && t.matches('input, textarea, select');
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    if (mod && (k === 'z' || k === 'y')) {
      // Text fields keep their own undo.
      if (typing && t.matches('textarea, input[type="text"]')) return;
      e.preventDefault();
      if (k === 'y' || e.shiftKey) D.redo();
      else D.undo();
      return;
    }
    if (typing) return;
    if (e.key === 'Escape') {
      D.select(null);
      return;
    }
    const l = D.selected();
    if (!l) return;
    if (mod && k === 'd') {
      e.preventDefault();
      D.duplicateLayer();
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      D.deleteLayer();
      return;
    }
    const step = e.shiftKey ? 10 : 1;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key] && !l.locked) {
      e.preventDefault();
      D.checkpoint(`nudge${l.id}`);
      l.x += moves[e.key][0];
      l.y += moves[e.key][1];
      D.render();
      D.syncGeom();
      D.updateUndo();
    }
  }

  /** Highlight the canvas while files are dragged over the Design screen. */
  D.showDropTarget = (on) => $('ds-overlay').classList.toggle('drop', on);

  D.wireStage = () => {
    const ov = $('ds-overlay');
    ov.addEventListener('pointerdown', onPointerDown);
    ov.addEventListener('pointermove', onPointerMove);
    ov.addEventListener('pointerup', onPointerEnd);
    ov.addEventListener('pointercancel', onPointerEnd);
    ov.addEventListener('dblclick', onDoubleClick);
    document.addEventListener('keydown', onKeyDown);
  };
})();
