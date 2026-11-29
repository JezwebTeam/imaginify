'use strict';
// Design mode: the export bar and exporting. The design is drawn at full size
// by the same drawDoc as the screen, then its pixels go to Rust as raw RGBA
// (export_design), which encodes them and writes the file without replacing
// anything.

(() => {
  const D = (window.ImaginifyDesign = window.ImaginifyDesign || {});
  const $ = (id) => document.getElementById(id);
  const S = D.state;
  const { invoke } = window.__TAURI__.core;
  const { open: openDialog, message } = window.__TAURI__.dialog;

  const LABEL = { png: 'PNG', jpeg: 'JPG', webp: 'WebP' };
  const EXT = { png: 'png', jpeg: 'jpg', webp: 'webp' };
  /** Above this many pixels, saving can take a while (WebP 45 s at 8192 x 8192). */
  const SLOW_PIXELS = 16e6;

  D.exporting = false;

  /** The output folder is the Optimise screen's (one setting for the whole app). */
  const outDirField = () => $('out-dir');

  D.showOutDir = () => {
    const dir = outDirField().value.trim();
    $('ds-out-dir').textContent = dir || 'not chosen yet';
    $('ds-out-dir').title = dir;
  };

  function readForm() {
    return {
      format: $('ds-format').value,
      quality: Number($('ds-quality').value),
      name: $('ds-name').value,
    };
  }

  function syncQuality() {
    const png = $('ds-format').value === 'png';
    $('ds-quality').disabled = png;
    $('ds-quality-out').textContent = png ? 'lossless' : $('ds-quality').value;
  }

  function setBusy(text) {
    const busy = text !== null;
    $('ds-export').disabled = busy;
    $('ds-export').textContent = busy ? 'Exporting…' : 'Export design';
    $('ds-export-status').textContent = busy ? text : '';
  }

  /**
   * Images placed while the design was smaller (or since enlarged on the
   * canvas) are fetched again at the size the export draws them, so they are
   * not exported blurry. Returns key -> bitmap; the caller closes them.
   */
  async function sharperImages(doc, notes, reserve, unreserve) {
    const sharper = new Map();
    const needed = new Map(); // key -> longer side the export needs
    for (const l of doc.layers) {
      const im = l.type === 'image' && !l.hidden ? D.images.get(l.src) : null;
      if (!im) continue;
      const k = Math.max(l.w / im.width, l.h / im.height);
      const side = Math.min(D.MAX_SIDE, Math.max(im.width, im.height), Math.ceil(k * Math.max(im.width, im.height)));
      if (side > Math.max(im.bitmap.width, im.bitmap.height) + 1) needed.set(l.src, Math.max(side, needed.get(l.src) || 0));
    }
    for (const [key, side] of needed) {
      const im = D.images.get(key);
      const scale = side / Math.max(im.width, im.height);
      const px = Math.ceil(im.width * scale) * Math.ceil(im.height * scale);
      // Reserve before loading, so an image placed meanwhile counts this copy too.
      if (!reserve(px)) {
        notes.push(`${im.name} was exported at the resolution it was placed at (not enough memory to reload it larger).`);
        continue;
      }
      try {
        const buf = await invoke('design_image', { path: im.path, maxSide: side });
        const view = new DataView(buf);
        if (view.getUint32(0, true) !== im.width || view.getUint32(4, true) !== im.height) {
          unreserve(px); // nothing kept, so later images can use the room
          notes.push(`${im.name} was exported at the resolution it was placed at (the file has changed since it was placed).`);
          continue;
        }
        const bitmap = await createImageBitmap(new Blob([new Uint8Array(buf, 9)], { type: 'image/png' }));
        sharper.set(key, bitmap);
      } catch (e) {
        unreserve(px);
        notes.push(`${im.name} was exported at the resolution it was placed at (could not reload it: ${e}).`);
      }
    }
    return sharper;
  }

  async function exportDesign() {
    if (D.exporting) return;
    const outDir = outDirField().value.trim();
    if (!outDir) {
      await message('Choose an output folder first (Change… next to Export design).', { title: 'Export design', kind: 'error' });
      return;
    }
    D.finishDrag();
    // Export the design as it is now; edits made while it saves are not part of this file.
    const doc = JSON.parse(JSON.stringify(S.doc));
    const revision = S.revision;
    const form = readForm();
    D.savePrefs(form);
    const notes = [];
    let sharper = new Map();
    let reserved = 0;
    const reserve = (px) => {
      // An export keeps redo, so every image in memory counts (placement may ignore redo-only ones).
      if (D.imagePixelsHeld() + px > D.IMAGE_BUDGET_PIXELS) return false;
      D.reservedPixels += px;
      reserved += px;
      return true;
    };
    const unreserve = (px) => {
      D.reservedPixels -= px;
      reserved -= px;
    };
    D.exporting = true;
    for (const l of doc.layers) if (l.type === 'image') D.pinnedImages.add(l.src);
    setBusy('Preparing…');
    try {
      // Text is drawn only in its own font: wait for every face the design uses.
      await Promise.all(
        doc.layers
          .filter((l) => l.type === 'text' && !l.hidden)
          .map((l) => document.fonts.load(D.fontString(l), l.text || 'A')),
      );
      sharper = await sharperImages(doc, notes, reserve, unreserve);
      const canvas = document.createElement('canvas');
      canvas.width = doc.width;
      canvas.height = doc.height;
      const tooBig = 'This design is too big for the window to draw. Make it smaller and try again.';
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error(tooBig);
      // A canvas the webview cannot back draws nothing and reads back transparent, which would
      // export a blank file: check it holds a pixel before drawing, and the corners after.
      ctx.fillRect(0, 0, 1, 1);
      if (ctx.getImageData(0, 0, 1, 1).data[3] !== 255) throw new Error(tooBig);
      D.drawDoc(ctx, doc, 1, sharper);
      const pixels = ctx.getImageData(0, 0, doc.width, doc.height).data;
      if (doc.background && (pixels[3] !== 255 || pixels[pixels.length - 1] !== 255)) throw new Error(tooBig);
      canvas.width = 0; // free the full-size canvas before the pixels are sent
      canvas.height = 0;
      for (const b of sharper.values()) b.close();
      sharper = new Map();
      D.reservedPixels -= reserved;
      reserved = 0;
      const slow = doc.width * doc.height > SLOW_PIXELS;
      setBusy(`Saving ${LABEL[form.format]}…${slow ? ' A large design can take up to a minute.' : ''}`);
      const meta = { width: doc.width, height: doc.height, format: form.format, quality: form.quality, name: form.name, outDir };
      const saved = await invoke('export_design', new Uint8Array(pixels.buffer), {
        headers: { 'x-meta': encodeURIComponent(JSON.stringify(meta)) },
      });
      // Later edits keep the design marked as not exported; a New design made meanwhile stays clean.
      if (revision > S.exportedRevision) S.exportedRevision = revision;
      if (form.format === 'jpeg' && !doc.background) {
        notes.push('JPG has no transparency, so transparent areas became white.');
      }
      showResult(saved, doc, outDir, notes);
    } catch (e) {
      await message(`The design was not exported.\n\n${e instanceof Error ? e.message : e}`, { title: 'Export design', kind: 'error' });
    } finally {
      for (const b of sharper.values()) b.close();
      D.reservedPixels -= reserved;
      D.pinnedImages.clear();
      D.releaseImages(); // images dropped from the design while it saved can go now
      D.exporting = false;
      setBusy(null);
    }
  }

  function human(n) {
    const units = ['B', 'KB', 'MB', 'GB'];
    let v = n;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return `${v.toFixed(i ? 1 : 0)} ${units[i]}`;
  }

  function showResult(saved, doc, outDir, notes) {
    const name = String(saved.out).split(/[\\/]/).pop();
    $('ds-export-summary').textContent = `${name} · ${doc.width} × ${doc.height} px · ${human(saved.size)}`;
    $('ds-export-notes').textContent = notes.join(' ');
    $('ds-export-notes').hidden = notes.length === 0;
    $('ds-export-open').onclick = () => invoke('open_folder', { path: outDir }).catch((e) => D.toast(String(e)));
    $('ds-export-dialog').showModal();
  }

  D.wireExport = () => {
    const prefs = D.loadPrefs();
    $('ds-format').value = prefs.format;
    $('ds-quality').value = prefs.quality;
    $('ds-name').value = prefs.name;
    syncQuality();
    $('ds-format').addEventListener('change', () => {
      syncQuality();
      D.savePrefs(readForm());
    });
    $('ds-quality').addEventListener('input', syncQuality);
    $('ds-quality').addEventListener('change', () => D.savePrefs(readForm()));
    $('ds-name').addEventListener('change', () => D.savePrefs(readForm()));
    $('ds-name').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') exportDesign();
    });
    $('ds-browse').addEventListener('click', async () => {
      const picked = await openDialog({ directory: true, title: 'Choose output folder', defaultPath: outDirField().value || undefined });
      if (!picked) return;
      outDirField().value = picked;
      outDirField().dispatchEvent(new Event('change')); // main.js saves its settings on change
      D.showOutDir();
    });
    $('ds-export').addEventListener('click', exportDesign);
    $('ds-export-close').addEventListener('click', () => $('ds-export-dialog').close());
    // The folder is filled in by main.js once the default is known.
    outDirField().addEventListener('change', D.showOutDir);
    D.showOutDir();
  };
})();
