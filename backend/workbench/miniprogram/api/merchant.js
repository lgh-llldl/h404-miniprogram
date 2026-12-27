const { request } = require('./request');
const idUtil = require('../utils/id');

function getSettings() {
  return request({
    method: 'GET',
    url: '/merchant/settings'
  });
}

function getOrders() {
  return request({
    method: 'GET',
    url: '/merchant/orders'
  });
}

/**
 * PATCH /api/v1/merchant/settings/accept-mode
 * 必须携带 Idempotency-Key；商家身份使用服务端令牌中的 merchantId，不在请求体里伪造门店。
 */
function updateAcceptMode(input) {
  const data = input || {};
  if (data.acceptMode !== 'auto' && data.acceptMode !== 'manual') {
    const error = new Error('acceptMode 只能为 auto 或 manual');
    error.code = 'VALIDATION_ERROR';
    return Promise.reject(error);
  }
  const key = typeof data.idempotencyKey === 'string' && data.idempotencyKey.trim() !== ''
    ? data.idempotencyKey
    : idUtil.createIdempotencyKey();
  const body = { acceptMode: data.acceptMode };
  if (typeof data.expectedVersion === 'number' && isFinite(data.expectedVersion)) {
    body.expectedVersion = data.expectedVersion;
  }
  return request({
    method: 'PATCH',
    url: '/merchant/settings/accept-mode',
    data: body,
    headers: {
      'Idempotency-Key': key
    }
  });
}

module.exports = {
  getSettings: getSettings,
  getOrders: getOrders,
  updateAcceptMode: updateAcceptMode
};

module.exports.submitOrder = function (id, action, reason, key) {
  if (!id || !['accept', 'reject', 'ready'].includes(action) ||
      (action === 'reject' && !reason.trim())) {
    return Promise.reject(new Error('无效操作'));
  }
  return request({
    method: 'POST',
    url: '/merchant/orders/' + encodeURIComponent(id) + '/' + action,
    data: action === 'reject' ? { reason: reason.trim() } : {},
    headers: { 'Idempotency-Key': key }
  });
};
