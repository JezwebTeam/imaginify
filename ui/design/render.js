'use strict';
// Design mode: drawing a design onto a canvas. The same code draws the screen
// and (from phase 4) the full-size export, so what you see is what is saved.

(() => {
  const D = (window.ImaginifyDesign = window.ImaginifyDesign || {});

  // The on-screen canvas is capped so a large design at 200% stays drawable.
  const VIEW_MAX_SIDE = 12000;
  const VIEW_MAX_PIXELS = 50e6;

  /** Canvas pixels per design pixel for the on-screen view. */
  D.viewResolution = (doc, scale, dpr) => {
    let px = scale * (dpr || 1);
    px = Math.min(px, VIEW_MAX_SIDE / doc.width, VIEW_MAX_SIDE / doc.height);
    const area = doc.width * doc.height * px * px;
    if (area > VIEW_MAX_PIXELS) px *= Math.sqrt(VIEW_MAX_PIXELS / area);
    return px;
  };

  /** Draw `doc` onto `ctx`, `s` canvas pixels per design pixel. */
  D.drawDoc = (ctx, doc, s) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(s, 0, 0, s, 0, 0);
    if (doc.background) {
      ctx.fillStyle = doc.background;
      ctx.fillRect(0, 0, doc.width, doc.height);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  };
})();
