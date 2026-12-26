const { request } = require('./request');

/**
 * 工作台统一登录：POST /api/v1/auth/workbench
 * 请求体严格按 OpenAPI 1.4.1：{ role, actorId }
 * 角色仅允许服务端契约枚举 merchant | runner | admin。
 */
function workbenchLogin(identity) {
  if (!require('../config/index').getConfig().allowMockIdentityPicker) {
    const error = new Error('当前环境未开放测试身份登录');
    error.code = 'TEST_LOGIN_DISABLED';
    return Promise.reject(error);
  }
  const data = identity || {};
  if (typeof data.role !== 'string' || data.role.trim() === '') {
    const error = new Error('登录身份缺少 role');
    error.code = 'VALIDATION_ERROR';
    return Promise.reject(error);
  }
  if (typeof data.actorId !== 'string' || data.actorId.trim() === '') {
    const error = new Error('登录身份缺少 actorId');
    error.code = 'VALIDATION_ERROR';
    return Promise.reject(error);
  }
  return request({
    method: 'POST',
    url: '/auth/workbench',
    data: {
      role: data.role,
      actorId: data.actorId
    },
    auth: false
  });
}

/**
 * 服务端登出：POST /api/v1/auth/logout（PG/持久化分支提供，内存 Mock 返回 404）。
 * 调用方先清本地会话，这里通过显式 token 尽力通知服务端撤销会话。
 */
function logout(token) {
  return request({
    method: 'POST',
    url: '/auth/logout',
    data: {},
    token: token,
    auth: true,
    timeout: 3000
  });
}

module.exports = {
  workbenchLogin: workbenchLogin,
  logout: logout
};
