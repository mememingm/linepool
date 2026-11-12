import type { AgentContext } from '../api/contracts';

/** Historical distribution page types; current PC routes are defined below. */
const agentPages = ['dashboard', 'agents', 'customers', 'inventory', 'products', 'orders', 'finance', 'reports', 'settings'] as const;
type AgentPage = (typeof agentPages)[number];

export const pcAgentPages = [
  { id: 'overview', path: '/agent', group: '经营', title: '总览', description: '今天的生意、待处理问题和最近动态。' },
  { id: 'sales', path: '/agent/sales', group: '经营', title: '订单与售后', description: '查看已售服务、买家反馈和售后诊断。' },
  { id: 'deliveries', path: '/agent/deliveries', group: '经营', title: '投递记录', description: '查看每条短信最终去了哪里。' },
  { id: 'inventory', path: '/agent/inventory', group: '资源', title: '号码库存', description: '管理自己 PC 连接中的号码，查看资源状态并进入取码。' },
  { id: 'pricing', path: '/agent/products', group: '资源', title: '店铺商品', description: '管理自己店铺在前台出售的商品和积分价格。' },
  { id: 'messages', path: '/agent/messages', group: '工具', title: '短信取码', description: '查看自己号码收到的短信，等待并复制验证码。' },
  { id: 'connection', path: '/agent/connection', group: '工具', title: 'PC 连接', description: '管理 PC 授权、连接能力与同步状态。' },
  { id: 'settings', path: '/agent/settings', group: '设置', title: '代理设置', description: '查看代理身份，调整界面显示偏好。' },
] as const;
export type PcAgentPage = typeof pcAgentPages[number]['id'];
/** OwnLine does not sell per-platform shop products; these LinePool pages stay unreachable. '/agent' opens the first visible page. */
export const ownlineHiddenAgentPages: ReadonlySet<PcAgentPage> = new Set<PcAgentPage>(['overview', 'sales', 'deliveries', 'pricing']);
export const visibleAgentPages = pcAgentPages.filter(page => !ownlineHiddenAgentPages.has(page.id));

/** PARTNER = 合作伙伴代理（一级，平台直签）; SUBAGENT = 下级代理（二级）. */
export type AgentTier = 'PARTNER' | 'SUBAGENT';

export function agentTier(context: AgentContext): AgentTier {
  return context.agent.level === 1 ? 'PARTNER' : 'SUBAGENT';
}

export function isAgentPath(path: string) {
  // OwnLine's agent console owns every /agent route.
  return path === '/agent' || path.startsWith('/agent/');
}

export function agentHref(page: AgentPage = 'dashboard', filters: Record<string, string> = {}) {
  const query = new URLSearchParams(filters).toString();
  return `${page === 'dashboard' ? '/agent' : `/agent/${page}`}${query ? `?${query}` : ''}`;
}
