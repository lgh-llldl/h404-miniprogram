function money(n) {
  return Number(n || 0).toFixed(2);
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

module.exports = { money, maskPhone, fmtTime };
