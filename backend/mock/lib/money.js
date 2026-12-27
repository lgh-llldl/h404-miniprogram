"use strict";

function yuanToFen(yuan) {
  const text = String(yuan).trim();
  const negative = text.startsWith("-");
  const raw = negative ? text.slice(1) : text;
  const parts = raw.split(".");
  const whole = Number(parts[0] || "0");
  const frac = ((parts[1] || "") + "00").slice(0, 2);
  const fen = whole * 100 + Number(frac);
  if (!Number.isInteger(fen)) {
    throw new Error("invalid yuan amount: " + yuan);
  }
  return negative ? -fen : fen;
}

function assertFen(value, label) {
  if (!Number.isInteger(value)) {
    throw new Error((label || "amount") + " must be integer fen");
  }
  return value;
}

module.exports = { yuanToFen, assertFen };
