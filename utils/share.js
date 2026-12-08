const taste = require("./taste");

const FALLBACK = {
  title: "H404 " + taste.hook + " · 当面交到床",
  path: "/pages/index/index"
};

function oneLine(s) {
  return String(s || "").replace(/\s+/g, " ").trim();
}

function shareCard(scene, extra) {
  const x = extra || {};
  const scenes = {
    home: { title: "H404 " + taste.hook + " · " + taste.line, path: "/pages/index/index" },
    help: { title: "H404 宿舍专送常见问题", path: "/pages/help/help" },
    packaging: { title: "H404 " + taste.line, path: "/pages/packaging/packaging" },
    captain: { title: "招募宿舍楼长 · H404 当面交", path: "/pages/captain/captain" },
    play: { title: "H404 " + taste.hook + " · 当面交到床", path: "/pages/play/play" },
    bed: {
      title: x.place ? "H404 床位核对 · " + x.place : "H404 床位码 · 当面交核对",
      path: "/pages/member/member"
    },
    goods: {
      title: x.name ? "H404 " + x.name + " · 当面交到床" : FALLBACK.title,
      path: x.id ? "/pages/goods/goods?id=" + encodeURIComponent(x.id) : "/pages/menu/menu"
    }
  };
  const picked = scenes[scene] || {};
  const title = oneLine(picked.title || x.title || FALLBACK.title).slice(0, 40) || FALLBACK.title;
  let path = String(picked.path || x.path || FALLBACK.path);
  if (path.charAt(0) !== "/") path = "/" + path;
  return { title: title, path: path };
}

module.exports = { shareCard, FALLBACK };
