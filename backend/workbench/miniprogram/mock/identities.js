/**
 * 仅用于开发环境的 Mock 身份清单与缺失数据夹具说明。
 *
 * 注意：
 * - 这里只有测试夹具元数据，不包含任何登录放行逻辑。
 * - 是否可登录、返回什么角色与令牌，完全以服务端 POST /api/v1/auth/workbench 响应为准。
 * - 正式环境不加载、不展示这些身份选项。
 */

const PLACEHOLDER_TEXT = '测试占位';
const WAITING_A_TEXT = '待 A 组联调';

const DEV_IDENTITIES = [
  { group: 'merchant', id: 'mer_conv', role: 'merchant', roleLabel: '商家', actorId: 'mer_conv', name: '小卖部', desc: '独立拣货与冲泡测试', expected: 'allowed', negative: false },
  {
    group: 'merchant',
    id: 'mer_hot_a',
    role: 'merchant',
    roleLabel: '商家',
    actorId: 'mer_hot_a',
    name: '热食档口 A',
    desc: '商家演示账号，只能查看本店订单与设置。',
    expected: 'allowed',
    negative: false
  },
  {
    group: 'merchant',
    id: 'mer_hot_b',
    role: 'merchant',
    roleLabel: '商家',
    actorId: 'mer_hot_b',
    name: '热食档口 B',
    desc: '用于验证与商家 A 的数据隔离。',
    expected: 'allowed',
    negative: false
  },
  {
    group: 'runner',
    id: 'run_demo_001',
    role: 'runner',
    roleLabel: '跑腿员',
    actorId: 'run_demo_001',
    name: '跑腿演示 001',
    desc: '可读取公开可领取任务列表。',
    expected: 'allowed',
    negative: false
  },
  {
    group: 'runner',
    id: 'run_demo_002',
    role: 'runner',
    roleLabel: '跑腿员',
    actorId: 'run_demo_002',
    name: '跑腿演示 002',
    desc: '第二名跑腿员，用于权限与隔离测试。',
    expected: 'allowed',
    negative: false
  },
  {
    group: 'admin',
    id: 'adm_demo',
    role: 'admin',
    roleLabel: '管理员',
    actorId: 'adm_demo',
    name: '管理员演示账号',
    desc: '可读取全量运营订单。',
    expected: 'allowed',
    negative: false
  },
  {
    group: 'negative',
    id: 'usr_customer_demo',
    role: 'customer',
    roleLabel: '普通顾客',
    actorId: 'usr_customer_demo',
    name: '顾客账号（负向校验）',
    desc: '工作台服务契约角色枚举不含 customer，预期由服务端返回 403。',
    expected: 'denied',
    negative: true
  }
];

/**
 * GET /api/v1/merchant/settings 不返回门店名称。
 * 这里的名称仅作为隔离测试夹具标签展示，并在界面上明确标记“测试占位”。
 */
const STORE_NAME_FIXTURES = {
  mer_hot_a: '热食档口 A（测试）',
  mer_hot_b: '热食档口 B（测试）',
  mer_conv: '小卖部（测试）'
};

const BENCHMARK_META = {
  identitySource: 'POST /api/v1/auth/workbench',
  storeNameSource: 'Mock 夹具名称（catalog.js），接口未返回，页面标记测试占位',
  placeholderNote: '缺失真实接口/字段的数据统一显示“测试占位”，不伪装成真实运营数据。'
};

function listDevIdentities() {
  return DEV_IDENTITIES.map(function (item) {
    return Object.assign({}, item);
  });
}

function findDevIdentity(id) {
  const found = DEV_IDENTITIES.find(function (item) {
    return item.id === id;
  });
  return found ? Object.assign({}, found) : null;
}

module.exports = {
  PLACEHOLDER_TEXT,
  WAITING_A_TEXT,
  DEV_IDENTITIES,
  STORE_NAME_FIXTURES,
  BENCHMARK_META,
  listDevIdentities,
  findDevIdentity
};
