const { request } = require('./request');

/**
 * 管理员全量订单：GET /api/v1/admin/orders
 * 注意：现有内存 Mock 返回项不含 createdAt，管理员首页“今日订单”等指标不能凭空计算。
 */
function getOrders() {
  return request({
    method: 'GET',
    url: '/admin/orders'
  });
}

module.exports = {
  getOrders: getOrders
};
