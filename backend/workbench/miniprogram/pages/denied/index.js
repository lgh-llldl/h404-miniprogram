const config = require('../../config/index');
const format = require('../../utils/format');
const sessionStore = require('../../session/session');
const manager = require('../../session/manager');
const guard = require('../../session/guard');

function safeDecode(value) {
  if (value === undefined || value === null) return '';
  const text = String(value);
  try {
    return decodeURIComponent(text);
  } catch (error) {
    return text;
  }
}

function clip(value, max) {
  const text = safeDecode(value);
  return text.length > max ? text.slice(0, max) + '…' : text;
}

function buildContent(reason, options) {
  const role = clip(options.role, 40);
  const actorId = clip(options.actorId, 80);
  const serverMessage = clip(options.message, 160);
  const code = clip(options.code, 60);
  const identityText = role || actorId ? (role || '未提供角色') + ' / ' + (actorId || '未提供 actorId') : '';

  if (reason === 'disabled') {
    return {
      tagText: '账号停用',
      tagType: 'danger',
      title: '账号已停用，无法进入工作台',
      desc: '服务端返回账号停用信号，本地会话与业务缓存已清除。',
      note: '停用判定、细分错误码与工作台登录契约待 A 组联调；本地 Mock 未实现独立停用状态。',
      identityText: identityText
    };
  }
  if (reason === 'customer') {
    return {
      tagText: '顾客身份',
      tagType: 'danger',
      title: '顾客账号不能进入工作台',
      desc: '工作台仅面向商家、跑腿员、管理员三类角色；顾客请返回顾客端小程序。',
      note: '服务端应拒绝非工作台角色，前端仅做体验层提示。',
      identityText: identityText
    };
  }
  if (reason === 'forbidden') {
    return {
      tagText: '403 拒绝',
      tagType: 'danger',
      title: '服务端拒绝该身份进入工作台',
      desc: actorId
        ? '服务端拒绝了身份 ' + actorId + ' 的工作台认证请求，未建立任何本地会话或业务缓存。'
        : '服务端拒绝了当前工作台请求，本地会话与业务缓存已清除。',
      note: '拒绝原因以服务端响应为准；停用/禁用细分语义待 A 组联调。',
      identityText: identityText
    };
  }
  return {
    tagText: '无权限',
    tagType: 'danger',
    title: '无权限访问工作台',
    desc: '当前请求未通过工作台权限校验，本地会话与业务缓存已清除。',
    note: '如需进入工作台，请返回登录页重新认证；权限边界以后端校验为准。',
    identityText: identityText
  };
}

Page({
  data: {
    envLabel: '开发环境',
    reason: '',
    tagText: '无权限',
    tagType: 'danger',
    title: '无权限访问工作台',
    desc: '',
    note: '',
    identityText: '',
    serverMessage: '',
    code: '',
    localCleared: false
  },

  onLoad: function (options) {
    const opts = options || {};
    const reason = safeDecode(opts.reason) || 'forbidden';
    const content = buildContent(reason, opts);
    const runtime = config.getConfig(undefined, typeof wx !== 'undefined' ? wx : null);

    // 进入拒绝页即清空本地会话与业务缓存，避免未授权或旧账号数据残留在内存/页面中。
    const cleared = manager.clearLocalSession();
    if (typeof wx !== 'undefined' && typeof wx.setNavigationBarTitle === 'function') {
      wx.setNavigationBarTitle({ title: '无权限访问' });
    }

    this.setData({
      envLabel: runtime.envLabel,
      reason: reason,
      tagText: content.tagText,
      tagType: content.tagType,
      title: content.title,
      desc: content.desc,
      note: content.note,
      identityText: content.identityText,
      serverMessage: clip(opts.message, 160),
      code: clip(opts.code, 60) || 'FORBIDDEN',
      localCleared: cleared.localCleared === true
    });
  },

  onShow: function () {
    // 拒绝页不保留任何工作台会话；若运行环境仍存在会话则再次强制清理。
    if (sessionStore.getSession()) {
      manager.clearLocalSession();
    }
  },

  goEntry: function () {
    guard.redirectToEntry('denied', typeof wx !== 'undefined' ? wx : null);
  }
});
