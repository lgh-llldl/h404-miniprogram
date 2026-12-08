function round2(n) {
  const x = Number(n);
  if (!isFinite(x)) return 0;
  return Math.round((x + Number.EPSILON) * 100) / 100;
}

function money(n) {
  return round2(n).toFixed(2);
}

function maskPhone(phone) {
  const p = String(phone || "");
  if (p.length < 7) return p;
  return p.slice(0, 3) + "****" + p.slice(-4);
}

function fmtTime(ts) {
  const d = new Date(ts || Date.now());
  const pad = (x) => (x < 10 ? "0" + x : "" + x);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
}

module.exports = { round2, money, maskPhone, fmtTime };
