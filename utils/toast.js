/** WeChat success/error/loading toasts only show 7 characters. */

function fitToast(title, icon) {
  const raw = String(title || "").trim();
  if (icon === "success" || icon === "error" || icon === "loading") {
    const compact = raw.replace(/\s+/g, "");
    return (compact || "好了").slice(0, 7);
  }
  return (raw || "请稍后再试").slice(0, 24);
}

module.exports = { fitToast };
