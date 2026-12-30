function pad2(value) {
  return value < 10 ? '0' + value : String(value);
}

function formatDateTime(timestamp) {
  if (typeof timestamp !== 'number' || !isFinite(timestamp)) return '—';
  const date = new Date(timestamp);
  if (isNaN(date.getTime())) return '—';
  return (
    date.getFullYear() +
    '-' +
    pad2(date.getMonth() + 1) +
    '-' +
    pad2(date.getDate()) +
    ' ' +
    pad2(date.getHours()) +
    ':' +
    pad2(date.getMinutes())
  );
}

function formatFen(fen) {
  if (typeof fen !== 'number' || !isFinite(fen)) return '—';
  return (fen / 100).toFixed(2);
}

function formatCurrencyFen(fen) {
  const value = formatFen(fen);
  return value === '—' ? value : '¥' + value;
}

function kitchenStatusLabel(status) {
  const map = {
    pending: '待接单',
    accepted: '已接单',
    preparing: '制作中',
    ready: '待取餐',
    completed: '已完成',
    rejected: '已拒单'
  };
  return map[status] || status || '未知状态';
}

function businessStatusLabel(status) {
  const map = {
    open: '营业中',
    closed: '休息中',
    paused: '暂停营业'
  };
  return map[status] || status || '未知状态';
}

function acceptModeLabel(mode) {
  const map = {
    auto: '自动接单',
    manual: '手动接单'
  };
  return map[mode] || mode || '未知模式';
}

function channelLabel(channel) {
  const map = {
    hot_food: '热食',
    convenience: '小卖部',
    noodle: '面食'
  };
  return map[channel] || channel || '未知渠道';
}

function roleLabel(role) {
  const map = {
    merchant: '商家',
    runner: '跑腿员',
    admin: '管理员'
  };
  return map[role] || '未授权角色';
}

function expirySourceNote(source) {
  if (source === 'server_session_expires_at') {
    return '有效期来自服务端 sessionExpiresAt 字段';
  }
  if (source === 'server_expires_in') {
    return '有效期来自服务端 expiresIn 字段';
  }
  return '服务端未返回会话有效期，前端按 8 小时本地回退计时（服务端会话校验待 A 组联调）';
}

module.exports = {
  formatDateTime,
  formatFen,
  formatCurrencyFen,
  kitchenStatusLabel,
  businessStatusLabel,
  acceptModeLabel,
  channelLabel,
  roleLabel,
  expirySourceNote
};
