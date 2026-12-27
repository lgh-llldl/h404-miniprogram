"use strict";

const { randomUUID } = require("node:crypto");

const ALLOWED_PROOF_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_PROOF_BYTES = 5 * 1024 * 1024;
const PHOTO_ID_RE = /^proof_[a-zA-Z0-9_-]{8,64}$/;
const LOCAL_PROOF_URL_RE = /^(?:https?:\/\/[^/\s<>"]+)?(\/api\/v1\/delivery-proofs\/(proof_[a-zA-Z0-9_-]{8,64}))$/;
const EXTERNAL_PROOF_URL_RE = /^https?:\/\/[^\s<>"]{1,300}\.(?:jpg|jpeg|png|webp)(?:\?[^\s<>"]*)?$/i;

function makePhotoId() {
  return "proof_" + randomUUID().replace(/-/g, "").slice(0, 16);
}

function validateProofUpload(body) {
  if (!body || typeof body !== "object") {
    return { error: "缺少图片上传参数" };
  }
  const rawType = typeof body.contentType === "string" ? body.contentType.trim().toLowerCase() : "";
  let contentType = rawType;
  let rawBase64 = typeof body.dataBase64 === "string" ? body.dataBase64.trim() : "";

  const dataUrlMatch = rawBase64.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/i);
  if (dataUrlMatch) {
    if (!contentType) contentType = dataUrlMatch[1].toLowerCase();
    rawBase64 = dataUrlMatch[2];
  }
  if (contentType === "image/jpg") contentType = "image/jpeg";
  if (!ALLOWED_PROOF_TYPES.has(contentType)) {
    return { error: "仅支持 JPEG/PNG/WebP 图片格式" };
  }
  const cleaned = rawBase64.replace(/\s+/g, "");
  if (!cleaned || !/^[A-Za-z0-9+/=]+$/.test(cleaned)) {
    return { error: "图片 Base64 数据无效" };
  }
  const buf = Buffer.from(cleaned, "base64");
  if (!buf.length || buf.length > MAX_PROOF_BYTES) {
    return { error: "图片大小必须在 1B 至 5MB 之间" };
  }
  return {
    contentType,
    dataBase64: buf.toString("base64"),
    byteSize: buf.length,
    buffer: buf,
  };
}

function extractProofPhotoUrl(body) {
  const raw = body && (body.proofPhotoUrl ?? body.deliveryProofPhoto);
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return null;
  const local = trimmed.match(LOCAL_PROOF_URL_RE);
  if (local) {
    return { url: local[1], photoId: local[2] };
  }
  if (EXTERNAL_PROOF_URL_RE.test(trimmed)) {
    return { url: trimmed, photoId: null };
  }
  return null;
}

module.exports = {
  ALLOWED_PROOF_TYPES,
  MAX_PROOF_BYTES,
  PHOTO_ID_RE,
  makePhotoId,
  validateProofUpload,
  extractProofPhotoUrl,
};
