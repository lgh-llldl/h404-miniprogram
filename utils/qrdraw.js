function hash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function paintQr(ctx, text) {
  const n = 21;
  const size = 210;
  const pad = 10;
  const cell = (size - pad * 2) / n;
  let seed = hash(text || "H404");
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed & 1;
  };
  ctx.setFillStyle("#ffffff");
  ctx.fillRect(0, 0, size, size);
  const paintFinder = (x, y) => {
    ctx.setFillStyle("#111111");
    ctx.fillRect(pad + x * cell, pad + y * cell, 7 * cell, 7 * cell);
    ctx.setFillStyle("#ffffff");
    ctx.fillRect(pad + (x + 1) * cell, pad + (y + 1) * cell, 5 * cell, 5 * cell);
    ctx.setFillStyle("#111111");
    ctx.fillRect(pad + (x + 2) * cell, pad + (y + 2) * cell, 3 * cell, 3 * cell);
  };
  paintFinder(0, 0);
  paintFinder(n - 7, 0);
  paintFinder(0, n - 7);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if ((x < 8 && y < 8) || (x >= n - 8 && y < 8) || (x < 8 && y >= n - 8)) continue;
      if (rnd()) {
        ctx.setFillStyle("#111111");
        ctx.fillRect(pad + x * cell, pad + y * cell, cell, cell);
      }
    }
  }
  ctx.setStrokeStyle("#ffd400");
  ctx.setLineWidth(6);
  ctx.strokeRect(3, 3, size - 6, size - 6);
}

function drawBedQr(canvasId, text, component, done) {
  const finish = typeof done === "function" ? done : function () {};
  let ctx;
  try {
    ctx = wx.createCanvasContext(canvasId, component);
  } catch (e) {
    finish("");
    return;
  }
  if (!ctx || typeof ctx.draw !== "function") {
    finish("");
    return;
  }
  paintQr(ctx, text);
  ctx.draw(false, () => {
    if (!wx.canvasToTempFilePath) {
      finish("");
      return;
    }
    wx.canvasToTempFilePath({
      canvasId: canvasId,
      width: 210,
      height: 210,
      destWidth: 420,
      destHeight: 420,
      success(res) { finish((res && res.tempFilePath) || ""); },
      fail() { finish(""); }
    }, component);
  });
}

module.exports = { drawBedQr, hash };
