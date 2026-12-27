function createId(prefix, now, random) {
  const time = typeof now === 'number' ? now : Date.now();
  const rand = typeof random === 'string' ? random : Math.random().toString(36).slice(2, 10);
  return (prefix || 'id') + '-' + time + '-' + rand;
}

function createIdempotencyKey(now, random) {
  return createId('wb', now, random);
}

module.exports = {
  createId,
  createIdempotencyKey
};
