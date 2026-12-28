"use strict";
function label(channel, businessDate, n) {
  if (!["hot_food","convenience"].includes(channel) || !Number.isSafeInteger(n) || n < 0)
    throw Error("INVALID_DISPLAY_SEQUENCE");
  // Never wrap. After four digits callers show the original immutable number.
  const value = Math.floor(n / 500) * 1000 + (channel === "hot_food" ? 500 : 0) + n % 500;
  return {businessDate, displayOrderNo:n >= 5000 ? null : String(value).padStart(3,"0")};
}
function memory(counters, channel, now = Date.now()) {
  const date = new Date(now + 8 * 3600000).toISOString().slice(0,10);
  const key = date + channel;
  const n = counters.get(key) || 0;
  const result = label(channel,date,n);
  counters.set(key,n+1);
  return result;
}
function fields(order) {
  return {businessDate:order?.businessDate ?? null, displayOrderNo:order?.displayOrderNo ?? null};
}
module.exports = {label,memory,fields};
