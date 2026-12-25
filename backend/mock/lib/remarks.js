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

function merchantRemark(value, address, buildingName) {
  if (typeof value !== "string") return null;
  const fields = ["roomNo", "bedLabel", "contactName", "contactPhone", "buildingId", "buildingName", "buildingHint"];
  const secrets = [...fields.map(key => address?.[key]), buildingName]
    .filter(Boolean).map(String);
  // Match against the original text so overlapping fields cannot hide each other.
  const spans = Array.from(value.matchAll(/\d(?:[\s-]*\d){6,}/g),
    match => [match.index, match.index + match[0].length]);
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
  for (const secret of secrets) {
    for (let i = value.indexOf(secret); i >= 0; i = value.indexOf(secret, i + 1)) {
      if ([...secret].length === 1) {
        const before = value.slice(0, i);
        const after = value.slice(i + secret.length);
        const embedded = /[\p{L}\p{N}]$/u.test(before) || /^[\p{L}\p{N}]/u.test(after);
        if (embedded && !singleContext.test(before) && !/^[床铺号栋室楼]/u.test(after)) continue;
      }
      spans.push([i, i + secret.length]);
    }
  }
  let text = "", cursor = 0;
  for (const [start, end] of spans.sort((a, b) => a[0] - b[0])) {
    if (start >= cursor) text += value.slice(cursor, start) + "***";
    cursor = Math.max(cursor, end);
  }
  return text + value.slice(cursor);
}

module.exports = { validateRemark, merchantRemark };
