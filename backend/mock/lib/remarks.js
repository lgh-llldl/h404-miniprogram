"use strict";

function validateRemark(value, fail) {
  if (value !== undefined && (typeof value !== "string" || value.length > 500))
    fail("VALIDATION_ERROR", "备注须为不超过 500 字符的字符串", 400);
}

const labels = /(?<name>联系人|收货人|收件人|姓名|名字|称呼)|(?<phone>联系电话|电话|手机号?)|宿舍|寝室|楼栋|床位|房间|(?<![\p{L}\p{N}])[楼栋]/gu;

function remarkToken(text) {
  const token = /^[\p{L}\p{N}·#_'-]+/u.exec(text)?.[0] || "";
  const stop = token.search(/加|不要|少|多|免|分开|另装|打包|去|放|请|要|不|微辣|辣/u);
  return stop < 0 ? token : token.slice(0, stop);
}

function addressLength(text, label) {
  let end = 0;
  while (end < text.length) {
    const start = end + /^\s*/u.exec(text.slice(end))[0].length;
    const token = remarkToken(text.slice(start));
    const code = /^[A-Za-z]$/.test(token) || (!end && label === "楼栋" && /^[东西南北]$/u.test(token));
    const numbered = /\d/u.test(token) && /^[\p{Script=Han}A-Za-z\d#_-]*[\dA-Za-z#栋幢号室楼床铺层区苑园舍]$/u.test(token);
    const named = /^[\p{Script=Han}A-Za-z]{1,6}(?:号楼|[栋幢号室楼床铺层区苑园舍])$/u.test(token);
    if (!code && !numbered && !named) break;
    end = start + token.length;
  }
  return end;
}

const graphemes = new Intl.Segmenter("zh", { granularity: "grapheme" });

const separatorChar = /[\s\p{P}\p{S}\p{Z}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const phoneRun = new RegExp(String.raw`\d(?:` + separatorChar.source + String.raw`*\d)*`, "gu");
const localPhone = /(?<!\d)\d(?:[\s.·*~、/()-]*\d){6,7}(?!\d)/gu;
const ordinaryNumber = /(?<!\d)(?:[01]?\d|2[0-3]):[0-5]\d(?!\d)|[¥$]\s*\d+(?:\.\d{1,2})?|(?<!\d)\d+(?:\.\d{1,2}(?!\d)|(?=\s*元))/gu;
const amountPrefix = /^(?:(?:\d{1,2}:\d{2}|\d+\.\d{1,2})[,\s¥$]+)+/u;
const amountSuffix = /(?:[,\s¥$]+(?:\d{1,2}:\d{2}|\d+\.\d{1,2}))+$/u;

function collectPhoneSpans(value, phone, secrets, spans) {
  const pattern = /1[3-9]\d{9}|0\d{9,11}/;
  const containsPhone = text => {
    const digits = text.replace(/\D/g, "");
    return pattern.test(digits) || (phone.length >= 7 && digits.includes(phone));
  };
  for (const run of value.matchAll(phoneRun)) {
    let candidate = run[0];
    // Remove a neighbouring quantity only when a complete number remains.
    if (/^[份个杯双袋盒]/u.test(value.slice(run.index + candidate.length))) {
      const withoutQuantity = candidate.replace(/[,、\s]+\d{1,3}$/u, "");
      if (containsPhone(withoutQuantity) || withoutQuantity.match(localPhone))
        candidate = withoutQuantity;
    }
    // Exclude adjacent times and prices only if a full phone remains.
    if (/^(?:\d{1,2}:\d{2}|\d+\.\d{1,2})(?:[,\s¥$]+(?:\d{1,2}:\d{2}|\d+\.\d{1,2}))+$/u.test(candidate)) continue;
    const prefixLength = amountPrefix.exec(candidate)?.[0].length || 0;
    const local = candidate.slice(prefixLength).replace(amountSuffix, "");
    const locals = [...local.matchAll(localPhone)];
    if (locals.length && (!containsPhone(candidate) || locals[0][0] === local)) {
      const offset = run.index + prefixLength;
      for (const match of locals)
        spans.push([offset + match.index, offset + match.index + match[0].length]);
      continue;
    }
    const room = /^\d+\D+/u.exec(candidate)?.[0];
    const prefix = amountPrefix.exec(candidate)?.[0] ||
      (room && secrets.includes(room.replace(/\D/g, "")) ? room : "");
    const start = prefix && containsPhone(candidate.slice(prefix.length)) ? prefix.length : 0;
    candidate = candidate.slice(start);
    const trimmed = candidate.replace(amountSuffix, "");
    if (containsPhone(trimmed)) candidate = trimmed;
    const offsets = [...candidate.matchAll(/\d/g)].map(m => start + m.index);
    const number = candidate.replace(/\D/g, "");
    const phones = [...number.matchAll(new RegExp(pattern, "g"))];
    if (!phones.length && phone.length >= 7 && number.includes(phone)) {
      spans.push([run.index + start, run.index + start + candidate.length]);
      continue;
    }
    if (!phones.length) continue;
    let left = start;
    const right = start + candidate.length;
    for (const phone of phones.slice(1)) {
      const prev = offsets[phone.index - 1] + 1;
      if (prev < offsets[phone.index]) {
        spans.push([run.index + left, run.index + prev]);
        left = offsets[phone.index];
      }
    }
    spans.push([run.index + left, run.index + right]);
  }
}

function merchantRemark(original, address, buildingName) {
  if (typeof original !== "string") return null;
  // Match in normalized UTF-16 coordinates, then redact whole original graphemes.
  let value = "";
  const starts = [], ends = [];
  for (const { segment, index } of graphemes.segment(original)) {
    value += segment.normalize("NFKC");
    while (starts.length < value.length) {
      starts.push(index);
      ends.push(index + segment.length);
    }
  }
  const fields = ["roomNo", "bedLabel", "contactName", "contactPhone", "buildingId", "buildingName", "buildingHint"];
  const secrets = [...fields.map(key => address?.[key]), buildingName]
    .filter(Boolean).map(field => String(field).normalize("NFKC"));
  // Collect all matches before redaction so overlapping fields cannot hide each other.
  const spans = [];
  const digits = [];
  const compactIndices = [];
  let compact = "";
  for (const { 0: char, index } of value.matchAll(/./gsu)) {
    if (/\d/u.test(char)) digits.push({ digit: char, start: index, end: index + 1 });
    if (separatorChar.test(char)) continue;
    compact += char;
    for (let j = 0; j < char.length; j++) compactIndices.push(index + j);
  }
  const phone = String(address?.contactPhone ?? "").normalize("NFKC").replace(/\D/g, "");
  collectPhoneSpans(value, phone, secrets, spans);
  // Known phones may use arbitrary separators outside the free-text heuristic.
  if (phone.length >= 7) {
    const sequence = digits.map(d => d.digit).join("");
    for (let i = sequence.indexOf(phone); i >= 0; i = sequence.indexOf(phone, i + 1))
      spans.push([digits[i].start, digits[i + phone.length - 1].end]);
  }
  // A labelled value may be absent from the snapshot (especially in Mock).
  const singleContext = /(?:联系人|收货人|收件人|姓名|名字|称呼|联系电话|电话|手机号?|宿舍|寝室|楼栋|床位|房间|[床铺号栋室楼])$/u;
  const matches = [...value.matchAll(labels)];
  for (const [index, match] of matches.entries()) {
    const limit = matches[index + 1]?.index;
    const tail = value.slice(match.index + match[0].length, limit);
    const separator = /^\s*[:：]?\s*[(（【\[]?\s*/u.exec(tail)[0];
    const start = match.index + match[0].length + separator.length;
    const rest = tail.slice(separator.length);
    const token = remarkToken(rest);
    let length = 0;
    if (match.groups.name) {
      if (/^(?:\p{Script=Han}{1,4}|\p{Script=Han}+(?:·\p{Script=Han}+)+|\p{Script=Latin}+(?:[-'·]\p{Script=Latin}+)*)$/u.test(token))
        length = token.length;
    } else if (match.groups.phone) {
      length = /^\+?\d(?:[ -]*\d)*/u.exec(rest)?.[0].length || 0;
    } else {
      length = addressLength(rest, match[0]);
    }
    // Explicitly separated fields can also contain a misplaced contact name.
    if (!length && separator && /^[赵钱孙李周吴郑王冯陈刘杨黄张林徐马朱胡郭何高罗梁谢宋唐许]\p{Script=Han}{1,2}$/u.test(token))
      length = token.length;
    if (length) spans.push([start, start + length]);
  }
  const ordinary = [...value.matchAll(ordinaryNumber)].filter(match =>
    !singleContext.test(value.slice(0, match.index).replace(/[\s:]+$/u, "")) &&
    !/^\s*[床铺号栋室楼]/u.test(value.slice(match.index + match[0].length)));
  for (const raw of secrets) {
    const secret = [...raw].filter(c => !separatorChar.test(c)).join("");
    if (!secret) continue;
    for (let i = compact.indexOf(secret); i >= 0; i = compact.indexOf(secret, i + 1)) {
      const left = compactIndices[i], right = compactIndices[i + secret.length - 1] + 1;
      if (/^\d{1,6}$/.test(secret) && ordinary.some(m => m.index <= left && right <= m.index + m[0].length))
        continue;
      if ([...secret].length === 1) {
        const before = value.slice(0, compactIndices[i]);
        const after = value.slice(compactIndices[i] + secret.length);
        const embedded = /[\p{L}\p{N}]$/u.test(before) || /^[\p{L}\p{N}]/u.test(after);
        if (embedded && !singleContext.test(before) && !/^[床铺号栋室楼]/u.test(after)) continue;
      }
      spans.push([left, right]);
    }
  }
  let text = "", cursor = 0;
  for (const [left, right] of spans.sort((a, b) => a[0] - b[0])) {
    const start = starts[left], end = ends[right - 1];
    if (start >= cursor) text += original.slice(cursor, start) + "***";
    cursor = Math.max(cursor, end);
  }
  return text + original.slice(cursor);
}

module.exports = { validateRemark, merchantRemark };
