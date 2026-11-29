'use strict';
// Design mode: drawing a design onto a canvas. The same code draws the screen
// and (from phase 4) the full-size export, so what you see is what is saved.

(() => {
  const D = (window.ImaginifyDesign = window.ImaginifyDesign || {});

  // The on-screen canvas is capped so a large design at 200% stays drawable.
  const VIEW_MAX_SIDE = 12000;
  const VIEW_MAX_PIXELS = 50e6;

  const measure = document.createElement('canvas').getContext('2d');
  D.HAS_LETTER_SPACING = 'letterSpacing' in measure;

  /** Canvas pixels per design pixel for the on-screen view. */
  D.viewResolution = (doc, scale, dpr) => {
    let px = scale * (dpr || 1);
    px = Math.min(px, VIEW_MAX_SIDE / doc.width, VIEW_MAX_SIDE / doc.height);
    const area = doc.width * doc.height * px * px;
    if (area > VIEW_MAX_PIXELS) px *= Math.sqrt(VIEW_MAX_PIXELS / area);
    return px;
  };

  /** CSS font for a text layer. */
  D.fontString = (l) => {
    const f = D.FONTS.find((x) => x.family === l.font);
    return `${l.italic ? 'italic ' : ''}${l.bold ? 700 : 400} ${l.size}px "${l.font}", ${f ? f.fallback : 'sans-serif'}`;
  };

  function setSpacing(ctx, px) {
    if (D.HAS_LETTER_SPACING) ctx.letterSpacing = `${px}px`;
  }

  /** Wrap a text layer inside its box width. Sets the box height, which follows the text. */
  D.layoutText = (l) => {
    measure.font = D.fontString(l);
    setSpacing(measure, l.letterSpacing);
    const lines = [];
    for (const para of l.text.split('\n')) {
      let line = '';
      for (const word of para.split(' ')) {
        const test = line ? `${line} ${word}` : word;
        if (line && measure.measureText(test).width > l.w) {
          lines.push(line);
          line = word;
        } else {
          line = test;
        }
      }
      lines.push(line);
    }
    const lh = l.size * l.lineHeight;
    l.h = Math.max(1, Math.round(lines.length * lh));
    return { lines, lh };
  };

  /** Shadow colour: the chosen colour at 65% opacity. */
  function shadowColour(hex) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, 0.65)`;
  }

  function drawText(ctx, l, s) {
    const { lines, lh } = D.layoutText(l);
    ctx.font = D.fontString(l);
    setSpacing(ctx, l.letterSpacing);
    ctx.textAlign = l.align;
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const x = l.align === 'left' ? l.x : l.align === 'right' ? l.x + l.w : l.x + l.w / 2;
    const each = (fn) => lines.forEach((t, i) => fn(t, x, l.y + i * lh + lh / 2));
    // Shadow blur and offset are in canvas pixels, not design pixels, so they follow the scale by hand.
    const shadowOn = () => {
      if (!l.shadow) return;
      ctx.shadowColor = shadowColour(l.shadow.color);
      ctx.shadowBlur = l.shadow.blur * s;
      ctx.shadowOffsetY = Math.max(1, l.size * 0.04) * s;
    };
    const shadowOff = () => {
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
    };
    shadowOn();
    if (l.stroke) {
      ctx.strokeStyle = l.stroke.color;
      ctx.lineWidth = l.stroke.width * 2;
      each((t, px, py) => ctx.strokeText(t, px, py));
      shadowOff();
    }
    ctx.fillStyle = l.color;
    each((t, px, py) => ctx.fillText(t, px, py));
    shadowOff();
    setSpacing(ctx, 0);
  }

  /**
   * Draw `doc` onto `ctx`, `s` canvas pixels per design pixel. `sharper` maps
   * image keys to higher-resolution bitmaps fetched for an export.
   */
  D.drawDoc = (ctx, doc, s, sharper) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(s, 0, 0, s, 0, 0);
    if (doc.background) {
      ctx.fillStyle = doc.background;
      ctx.fillRect(0, 0, doc.width, doc.height);
    }
    for (const l of doc.layers) {
      if (l.hidden) continue;
      ctx.save();
      ctx.globalAlpha = l.opacity;
      if (l.type === 'image') {
        const im = D.images.get(l.src);
        const bitmap = (sharper && sharper.get(l.src)) || (im && im.bitmap);
        if (bitmap) {
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(bitmap, l.x, l.y, l.w, l.h);
        }
      } else {
        drawText(ctx, l, s);
      }
      ctx.restore();
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  };
})();
