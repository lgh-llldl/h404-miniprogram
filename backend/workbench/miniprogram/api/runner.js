const { request } = require('./request');

/**
 * 可领取任务列表：GET /api/v1/deliveries/available
 * 当前 B01-3 只读取列表，不提前实现抢单/取餐/送达完整流程。
 */
function getAvailableTasks(options) {
  const opts = options || {};
  const query = {};
  if (opts.channel) query.channel = opts.channel;
  return request({
    method: 'GET',
    url: '/deliveries/available',
    query: query
  });
}

module.exports = {
  getAvailableTasks: getAvailableTasks
};
