export const adminPages = ['dashboard', 'users', 'numbers', 'platforms', 'products', 'orders', 'recharges', 'projects', 'receipts', 'agents', 'inventory', 'connections', 'api-docs', 'webhooks'] as const;
export type AdminPage = (typeof adminPages)[number];
export const adminTitles: Record<AdminPage, string> = {
  dashboard: '管理概览', users: '用户管理', numbers: '号码管理', platforms: '平台与识别规则', products: '店铺商品', orders: '订单管理', recharges: '充值管理', projects: '平台项目', receipts: '收信与投递',
  agents: '历史代理与客户', inventory: '历史分销记录', connections: 'PC 连接', 'api-docs': 'API 文档', webhooks: 'Webhook 管理',
};
/** One plain-language line under each page title, written for non-technical operators. */
export const adminDescriptions: Record<AdminPage, string> = {
  dashboard: '今天的经营情况和需要你处理的事情。',
  users: '查看注册用户、积分余额，必要时重置密码或禁用账号。',
  numbers: '卖给普通用户的号码：用户用积分下单后自动分配，也可以在这里手动分配、回收或下架。',
  platforms: '用户在前台可选的平台（如 Telegram），以及每个平台的验证码识别规则。',
  products: '各店铺在前台出售的商品。价格由店铺自己设置，管理员可在需要时下架。',
  orders: '用户用积分购买号码产生的订单。',
  recharges: '设置充值金额与积分的兑换规则，查看用户充值记录。',
  projects: '号码对应的平台项目，包括按平台管理自动生成的本地项目。',
  receipts: '代理号码收到的短信、是否识别出平台、是否已送到买家；投递失败的在这里重试。',
  agents: '受保护的历史代理与客户资料。当前代理通过 PinClode 登录自己的连接。',
  inventory: '只读查看历史库存、持有、余额、价格与交易，保留原始记录。',
  connections: '每个代理的 PC 连接：谁在正常同步、谁出了问题，必要时暂停同步。',
  'api-docs': '技术人员对接上游号码平台时参考的接口说明。',
  webhooks: '上游平台推送短信的接收地址和处理情况。',
};
/**
 * Sidebar grouping in the order an operator works through the day; history and technical pages are collapsed by default.
 * The Webhook page stays reachable by URL but is not listed: it only reports that upstream push is unavailable.
 */
export const adminNavGroups: { label: string; pages: AdminPage[]; advanced?: boolean }[] = [
  { label: '日常运营', pages: ['dashboard', 'orders', 'users', 'receipts', 'numbers'] },
  { label: '积分', pages: ['recharges'] },
  { label: '代理与连接', pages: ['connections'] },
];
/** OwnLine has no per-platform products, platform rules, local projects, distribution history or upstream push pages. */
export const ownlineHiddenAdminPages: ReadonlySet<AdminPage> = new Set<AdminPage>(['platforms', 'products', 'projects', 'agents', 'inventory', 'api-docs', 'webhooks']);
export function isAdminPath(path: string) {
  return path === '/admin' || adminPages.slice(1).some(page => !ownlineHiddenAdminPages.has(page) && path === `/admin/${page}`);
}
export function adminHref(page: AdminPage, filters: Record<string, string> = {}) {
  const query = new URLSearchParams(filters).toString();
  return `${page === 'dashboard' ? '/admin' : `/admin/${page}`}${query ? `?${query}` : ''}`;
}
