/** Plain packaging lines shared by the explain page and help. */

const PACK_ITEMS = [
  { t: "当面交 · 不进柜", d: "核对床位后亲手交。进不了楼就叫楼长。不要挂门把手。" },
  { t: "酱料分装", d: "酱单独装袋，少渗到鸡上。" },
  { t: "薯条分装保脆", d: "薯条和热鸡分开，到床还脆。" },
  { t: "盒盖封口贴", d: "贴在盒盖上，方便再点一单。" },
  { t: "冷热分袋", d: "饮料和炸物分开，少沾水。" }
];

function packBlurb(title) {
  const row = PACK_ITEMS.find((item) => item.t === title);
  return row ? row.d : "";
}

module.exports = { PACK_ITEMS, packBlurb };
