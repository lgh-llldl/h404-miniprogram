// Pure slide-to-confirm geometry, shared by the component and node tests.
const THRESHOLD = 0.85;

function clamp(x, max) {
  const limit = Number.isFinite(max) && max > 0 ? max : 0;
  if (!Number.isFinite(x) || x < 0) return 0;
  return x > limit ? limit : x;
}

function maxTravel(track, thumb) {
  if (!track || !thumb || !(track.width > 0) || !(thumb.width > 0)) return 0;
  const inset = Number.isFinite(thumb.left) && Number.isFinite(track.left)
    ? Math.max(0, thumb.left - track.left) : 0;
  return Math.max(0, track.width - thumb.width - inset * 2);
}

function reached(x, max, threshold = THRESHOLD) {
  return max > 0 && x >= max * threshold;
}

module.exports = { THRESHOLD, clamp, maxTravel, reached };
