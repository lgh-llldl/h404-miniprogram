const taste = require("./taste");

const PRESETS = [
  taste.delivery,
  "到了敲门，我下来拿",
  "进不了楼找楼长",
  "少打电话，发消息",
  "不要辣",
  "多拿酱",
  taste.pack
];

function readNoteQuery(raw) {
  if (raw == null || raw === "") return "";
  const text = String(raw);
  try {
    return decodeURIComponent(text);
  } catch (e) {
    return text;
  }
}

function partsOf(note) {
  return String(note || "")
    .split("；")
    .map((s) => s.trim())
    .filter(Boolean);
}

function presetOn(note, preset) {
  return partsOf(note).indexOf(String(preset || "").trim()) >= 0;
}

function applyPreset(note, preset, max) {
  const cap = max || 50;
  const base = partsOf(note).join("；");
  const bit = String(preset || "").trim();
  if (!bit) return { note: base.slice(0, cap), added: false, full: false };
  const parts = partsOf(base);
  const idx = parts.indexOf(bit);
  if (idx >= 0) {
    parts.splice(idx, 1);
    return { note: parts.join("；"), added: false, full: false };
  }
  const next = parts.concat([bit]).join("；");
  if (next.length > cap) return { note: base, added: false, full: true };
  return { note: next, added: true, full: false };
}

function decoratePresets(note) {
  return PRESETS.map((text) => ({ text: text, on: presetOn(note, text) }));
}

module.exports = { PRESETS, readNoteQuery, presetOn, applyPreset, decoratePresets };
