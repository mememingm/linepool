/**
 * OwnLine front-end Mock API (O3). Loaded only when VITE_OWNLINE_MOCK=1; production builds never include this file.
 * Implements @linepool/contracts/ownline plus the shared auth/account/pc routes the pages call, against an in-memory
 * store persisted to localStorage. Scenarios: ?mock=taken,lockshort,nopoints,quotaout,stockfail,empty,slow,down (?mock= clears).
 */
import { mountMockPanel } from './panel';

type Kind = 'RENT' | 'RENEW' | 'SMS_PACK';
type User = { id: string; email: string; displayName: string; role: 'USER' | 'ADMIN'; authKind: 'LOCAL' | 'PINCLODE'; publicNo: number; agentId: string | null; createdAt: string; status: string };
type Agent = { id: string; name: string; userId: string; connectionId: string };
type Shop = { id: string; kind: 'OFFICIAL' | 'AGENT'; agentId: string; status: 'ACTIVE' | 'SUSPENDED'; slug: string | null; profile: { name: string; intro: string; contact: string; footer: string; theme: 'teal' | 'ink' | 'amber' | 'rose' | 'violet' | 'slate' } | null; createdAt: string };
type Num = { id: string; number: string; agentId: string; pcExpiresAt: string | null; createdAt: string };
type Lock = { id: string; numberId: string; userId: string; createdAt: string; expiresAt: string };
type Lease = { id: string; userId: string; numberId: string; shopId: string; status: 'ACTIVE' | 'HELD' | 'RELEASED'; startedAt: string; expiresAt: string; holdUntil: string; releasedAt: string | null };
type Period = { leaseId: string; numberId: string; userId: string; orderId: string; orderNo: string; days: 7 | 30; startsAt: string; endsAt: string };
type Release = { numberId: string; leaseId: string; releasedAt: string; relistAvailableAt: string; relistedAt: string | null };
type Order = { id: string; orderNo: string; userId: string; kind: Kind; numberId: string; number: string; leaseId: string | null; planDays: 7 | 30 | null; packSize: 100 | 300 | 500 | null; points: number; status: 'COMPLETED' | 'PENDING' | 'FAILED'; createdAt: string; expiresAt: string | null; failureReason: string | null; idem: string };
type Ledger = { id: string; userId: string; kind: 'GRANT' | 'SPEND' | 'REFUND' | 'OTHER'; points: number; balanceAfter: number; description: string; orderNo: string | null; createdAt: string };
type Message = { id: string; numberId: string; sender: string; body: string; code: string | null; receivedAt: string };
type Pack = { id: string; orderId: string; orderNo: string; leaseId: string; numberId: string; userId: string; size: 100 | 300 | 500; status: 'PENDING' | 'APPLIED' | 'FAILED'; createdAt: string; readyAt: string };
type Stock = { id: string; agentId: string; areaCode: string | null; quantity: number; status: 'SUBMITTED' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED'; delivered: number; failureReason: string | null; createdAt: string; updatedAt: string; fail: boolean; idem: string };
type Delivery = { id: string; numberId: string; outcome: 'DELIVERED' | 'NO_LEASE' | 'RETRYING' | 'FAILED'; buyer: string | null; occurredAt: string; attempts: number };
type State = {
  version: 3; users: User[]; balances: Record<string, number>; sessionUserId: string | null; mockAgentId: string;
  agents: Agent[]; shops: Shop[]; numbers: Num[]; locks: Lock[]; leases: Lease[]; periods: Period[]; releases: Release[];
  orders: Order[]; ledger: Ledger[]; messages: Message[]; reads: Record<string, true>; packs: Pack[]; quota: Record<string, { total: number; used: number }>;
  stock: Stock[]; deliveries: Delivery[]; plans: Record<'7' | '30', { points: number; version: number }>; packPrices: Record<'100' | '300' | '500', number>;
  counters: Record<string, number>; nextPublicNo: number;
};

const KEY = 'ownline-mock-db';
const SCENARIO_KEY = 'ownline-mock-scenarios';
const DAY = 86400000;
const AREAS: Record<string, { state: string; city: string }> = {
  '213': { state: 'CA', city: 'Los Angeles' }, '415': { state: 'CA', city: 'San Francisco' }, '646': { state: 'NY', city: 'New York' },
  '305': { state: 'FL', city: 'Miami' }, '512': { state: 'TX', city: 'Austin' }, '702': { state: 'NV', city: 'Las Vegas' },
};
const id = (): string => crypto.randomUUID();
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const t = (value: string) => new Date(value).getTime();

function seed(): State {
  const now = Date.now();
  const admin: User = { id: id(), email: 'admin', displayName: '管理员', role: 'ADMIN', authKind: 'LOCAL', publicNo: 100001, agentId: null, createdAt: iso(now - 40 * DAY), status: 'ACTIVE' };
  const buyer: User = { id: id(), email: 'buyer@example.com', displayName: '示例买家', role: 'USER', authKind: 'LOCAL', publicNo: 100002, agentId: null, createdAt: iso(now - 20 * DAY), status: 'ACTIVE' };
  const prev: User = { id: id(), email: 'previous@example.com', displayName: '上一任号主', role: 'USER', authKind: 'LOCAL', publicNo: 100003, agentId: null, createdAt: iso(now - 60 * DAY), status: 'ACTIVE' };
  const agentA = { id: id(), userId: id(), connectionId: id(), name: '官方店铺代理' };
  const agentB = { id: id(), userId: id(), connectionId: id(), name: '林记号码' };
  const agentUsers: User[] = [agentA, agentB].map((agent, index) => ({ id: agent.userId, email: `agent${index + 1}@pinclode.local`, displayName: agent.name, role: 'USER', authKind: 'PINCLODE', publicNo: 0, agentId: agent.id, createdAt: iso(now - 30 * DAY), status: 'ACTIVE' }));
  const official: Shop = { id: id(), kind: 'OFFICIAL', agentId: agentA.id, status: 'ACTIVE', slug: null, profile: null, createdAt: iso(now - 30 * DAY) };
  const linShop: Shop = { id: id(), kind: 'AGENT', agentId: agentB.id, status: 'ACTIVE', slug: 'lin-shop', createdAt: iso(now - 10 * DAY),
    profile: { name: '林记号码', intro: '美国本地号码，整号独占，适合长期收码。', contact: 'Telegram: @lin_numbers\n微信：lin-numbers（工作日 10:00–22:00）', footer: '林记号码 · 诚信经营', theme: 'amber' } };
  const numbers: Num[] = [];
  const add = (agent: Agent, area: string, count: number, start: number) => { for (let i = 0; i < count; i++) numbers.push({ id: id(), number: `+1${area}555${String(start + i).padStart(4, '0')}`, agentId: agent.id, pcExpiresAt: i === 2 ? iso(now + 12 * DAY) : null, createdAt: iso(now - 20 * DAY) }); };
  add(agentA, '213', 8, 100); add(agentA, '415', 6, 120); add(agentA, '646', 7, 140); add(agentA, '305', 5, 160); add(agentA, '512', 6, 180);
  add(agentB, '213', 4, 300); add(agentB, '702', 5, 320);
  const state: State = {
    version: 3, users: [admin, buyer, prev, ...agentUsers], balances: { [buyer.id]: 1000, [prev.id]: 0 }, sessionUserId: null, mockAgentId: agentA.id,
    agents: [agentA, agentB], shops: [official, linShop], numbers, locks: [], leases: [], periods: [], releases: [], orders: [], ledger: [], messages: [], reads: {},
    packs: [], quota: {}, stock: [], deliveries: [], plans: { '7': { points: 70, version: 1 }, '30': { points: 200, version: 1 } },
    packPrices: { '100': 50, '300': 120, '500': 180 }, counters: {}, nextPublicNo: 100004,
  };
  state.ledger.push({ id: id(), userId: buyer.id, kind: 'GRANT', points: 1000, balanceAfter: 1000, description: '官方发放积分', orderNo: null, createdAt: iso(now - 19 * DAY) });
  // Buyer: one active lease (with a previous owner's message before it, which must stay hidden), one held lease.
  const n1 = numbers[0]!, n2 = numbers[8]!, n3 = numbers[15]!;
  state.messages.push({ id: id(), numberId: n1.id, sender: '22000', body: '上一任号主的验证码 111111，不应该出现在新号主页面', code: '111111', receivedAt: iso(now - 9 * DAY) });
  const l1 = lease(state, buyer, n1, official, 30, now - 6 * DAY);
  state.messages.push({ id: id(), numberId: n1.id, sender: 'Telegram', body: 'Telegram code: 48291. Do not give this code to anyone.', code: '48291', receivedAt: iso(now - 5 * DAY) },
    { id: id(), numberId: n1.id, sender: '+18885551234', body: 'Your Uber code is 7391. Never share this code.', code: '7391', receivedAt: iso(now - 2 * 3600000) });
  const l2 = lease(state, buyer, n2, official, 7, now - 9 * DAY);
  l2.status = 'HELD';
  state.messages.push({ id: id(), numberId: n2.id, sender: 'Google', body: 'G-604218 is your Google verification code.', code: '604218', receivedAt: iso(now - 8 * DAY) });
  // A number released two days ago is PENDING (relist blocked by the 30-day cooldown).
  const l3 = lease(state, prev, n3, official, 7, now - 18 * DAY);
  l3.status = 'RELEASED'; l3.releasedAt = iso(now - 2 * DAY);
  state.releases.push({ numberId: n3.id, leaseId: l3.id, releasedAt: l3.releasedAt, relistAvailableAt: iso(now + 28 * DAY), relistedAt: null });
  state.quota[n1.id] = { total: 100, used: 37 }; state.quota[n2.id] = { total: 100, used: 100 };
  state.deliveries.push({ id: id(), numberId: n1.id, outcome: 'DELIVERED', buyer: `U${buyer.publicNo} ${buyer.displayName}`, occurredAt: iso(now - 2 * 3600000), attempts: 1 },
    { id: id(), numberId: numbers[3]!.id, outcome: 'NO_LEASE', buyer: null, occurredAt: iso(now - 26 * 3600000), attempts: 1 },
    { id: id(), numberId: n1.id, outcome: 'FAILED', buyer: null, occurredAt: iso(now - 3 * 3600000), attempts: 5 });
  state.stock.push({ id: id(), agentId: agentA.id, areaCode: '213', quantity: 3, status: 'SUCCEEDED', delivered: 3, failureReason: null, createdAt: iso(now - 15 * DAY), updatedAt: iso(now - 15 * DAY), fail: false, idem: id() });
  return state;
}

function orderNo(state: State, at = Date.now()) {
  const d = new Date(at + 8 * 3600000); // Asia/Shanghai calendar day
  const day = `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  state.counters[day] = (state.counters[day] ?? 0) + 1;
  return `OL${day}${String(state.counters[day]).padStart(4, '0')}`;
}

function lease(state: State, user: User, number: Num, shop: Shop, days: 7 | 30, startMs: number) {
  const order = addOrder(state, user, 'RENT', number, days, null, state.plans[String(days) as '7' | '30'].points, startMs);
  const l: Lease = { id: id(), userId: user.id, numberId: number.id, shopId: shop.id, status: 'ACTIVE', startedAt: iso(startMs), expiresAt: iso(startMs + days * DAY), holdUntil: iso(startMs + (days + 7) * DAY), releasedAt: null };
  state.leases.push(l); order.leaseId = l.id; order.expiresAt = l.expiresAt;
  state.periods.push({ leaseId: l.id, numberId: number.id, userId: user.id, orderId: order.id, orderNo: order.orderNo, days, startsAt: l.startedAt, endsAt: l.expiresAt });
  return l;
}

function addOrder(state: State, user: User, kind: Kind, number: Num, days: 7 | 30 | null, size: 100 | 300 | 500 | null, points: number, at = Date.now(), idem = id()) {
  const order: Order = { id: id(), orderNo: orderNo(state, at), userId: user.id, kind, numberId: number.id, number: number.number, leaseId: null, planDays: days, packSize: size, points, status: 'COMPLETED', createdAt: iso(at), expiresAt: null, failureReason: null, idem };
  state.orders.push(order);
  const balance = (state.balances[user.id] ?? 0) - points;
  state.balances[user.id] = balance;
  state.ledger.push({ id: id(), userId: user.id, kind: 'SPEND', points: -points, balanceAfter: balance, description: kind === 'RENT' ? '租号' : kind === 'RENEW' ? '续费' : `叠加包 ${size} 条`, orderNo: order.orderNo, createdAt: iso(at) });
  return order;
}

let state: State = load();
function load(): State {
  try { const raw = localStorage.getItem(KEY); if (raw) { const parsed = JSON.parse(raw) as State; if (parsed.version === 3) return parsed; } } catch { /* reseed */ }
  return seed();
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* memory only */ } }
export function resetMock() { state = seed(); save(); }
export function scenarios(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(SCENARIO_KEY) ?? '[]') as string[]); } catch { return new Set(); }
}
export function setScenarios(list: string[]) { try { localStorage.setItem(SCENARIO_KEY, JSON.stringify(list)); } catch { /* ignore */ } }
const on = (name: string) => scenarios().has(name);

// ---------------------------------------------------------------- lifecycle (what the server's maintenance job does)
function tick() {
  const now = Date.now();
  state.locks = state.locks.filter(lock => t(lock.expiresAt) > now);
  for (const l of state.leases) {
    if (l.status === 'ACTIVE' && t(l.expiresAt) <= now) l.status = 'HELD';
    if (l.status === 'HELD' && t(l.holdUntil) <= now) {
      l.status = 'RELEASED'; l.releasedAt = iso(now);
      state.releases.push({ numberId: l.numberId, leaseId: l.id, releasedAt: l.releasedAt, relistAvailableAt: iso(now + 30 * DAY), relistedAt: null });
    }
  }
  for (const pack of state.packs) if (pack.status === 'PENDING' && t(pack.readyAt) <= now) {
    pack.status = 'APPLIED';
    const quota = state.quota[pack.numberId] ?? { total: 100, used: 0 };
    state.quota[pack.numberId] = { total: quota.total + pack.size, used: quota.used };
    const order = state.orders.find(o => o.id === pack.orderId); if (order) order.status = 'COMPLETED';
  }
  for (const s of state.stock) {
    const age = now - t(s.createdAt);
    if (s.status === 'SUBMITTED' && age > 2000) { s.status = 'PROCESSING'; s.updatedAt = iso(); }
    if (s.status === 'PROCESSING' && age > 9000) {
      s.updatedAt = iso();
      if (s.fail) { s.status = 'FAILED'; s.failureReason = 'PC 号源不足，未扣费'; continue; }
      s.status = 'SUCCEEDED'; s.delivered = s.quantity;
      const areas = Object.keys(AREAS);
      for (let i = 0; i < s.quantity; i++) {
        const area = s.areaCode ?? areas[i % areas.length]!;
        let suffix = 500 + state.numbers.length + i;
        while (state.numbers.some(n => n.number === `+1${area}555${String(suffix).padStart(4, '0')}`)) suffix++;
        state.numbers.push({ id: id(), number: `+1${area}555${String(suffix).padStart(4, '0')}`, agentId: s.agentId, pcExpiresAt: null, createdAt: iso() });
      }
    }
  }
}

// ---------------------------------------------------------------- views
const me = () => state.users.find(user => user.id === state.sessionUserId) ?? null;
const userView = (user: User) => ({ id: user.id, email: user.email, displayName: user.displayName, isDemo: true, pointsBalance: Math.max(0, state.balances[user.id] ?? 0), createdAt: user.createdAt, role: user.role, authKind: user.authKind, ...(user.authKind === 'LOCAL' ? { publicNo: user.publicNo } : {}), agentId: user.agentId });
const officialShop = () => state.shops.find(shop => shop.kind === 'OFFICIAL' && shop.status === 'ACTIVE') ?? null;
const areaOf = (number: string) => number.slice(2, 5);
const holderLease = (numberId: string) => state.leases.find(l => l.numberId === numberId && l.status !== 'RELEASED') ?? null;
const pending = (numberId: string) => state.releases.find(r => r.numberId === numberId && !r.relistedAt) ?? null;
const activeLock = (numberId: string) => state.locks.find(lock => lock.numberId === numberId && t(lock.expiresAt) > Date.now()) ?? null;
function planDaysFor(number: Num) {
  return ([7, 30] as const).filter(days => !number.pcExpiresAt || t(number.pcExpiresAt) >= Date.now() + days * DAY);
}
function numberStatus(number: Num): 'AVAILABLE' | 'LOCKED' | 'LEASED' | 'HELD' | 'PENDING' | 'UNAVAILABLE' {
  const held = holderLease(number.id);
  if (held) return held.status === 'HELD' ? 'HELD' : 'LEASED';
  if (pending(number.id)) return 'PENDING';
  if (activeLock(number.id)) return 'LOCKED';
  return planDaysFor(number).length ? 'AVAILABLE' : 'UNAVAILABLE';
}
/** Official storefront stock (P12/P13): only the OFFICIAL shop's agent numbers. */
function forSale(exceptUser?: string) {
  if (on('empty')) return [];
  const shop = officialShop(); if (!shop) return [];
  return state.numbers.filter(n => n.agentId === shop.agentId && !holderLease(n.id) && !pending(n.id) && planDaysFor(n).length
    && !state.locks.some(lock => lock.numberId === n.id && t(lock.expiresAt) > Date.now() && lock.userId !== exceptUser))
    .sort((a, b) => a.number.localeCompare(b.number));
}
const publicNumber = (n: Num) => ({ id: n.id, number: n.number, area: areaOf(n.number), planDays: planDaysFor(n) });
function plans(number?: Num) {
  return ([7, 30] as const).filter(days => !number || planDaysFor(number).includes(days)).map(days => ({ days, points: state.plans[String(days) as '7' | '30'].points, quoteVersion: state.plans[String(days) as '7' | '30'].version }));
}
function quota(numberId: string) {
  if (on('quotaout')) return { state: 'EXHAUSTED' as const, total: 100, remaining: 0, updatedAt: iso(), source: 'mock' as const };
  const q = state.quota[numberId] ?? { total: 100, used: 0 };
  const remaining = Math.max(0, q.total - q.used);
  return { state: remaining === 0 ? 'EXHAUSTED' as const : 'OK' as const, total: q.total, remaining, updatedAt: iso(), source: 'mock' as const };
}
function visible(userId: string, numberId: string, receivedAt: string) {
  return state.periods.some(p => p.userId === userId && p.numberId === numberId && t(p.startsAt) <= t(receivedAt) && t(receivedAt) < t(p.endsAt));
}
function leaseView(l: Lease) {
  const number = state.numbers.find(n => n.id === l.numberId)!;
  const unread = state.messages.filter(m => m.numberId === l.numberId && visible(l.userId, l.numberId, m.receivedAt) && !state.reads[`${m.id}:${l.userId}`]).length;
  return { id: l.id, number: number.number, area: areaOf(number.number), status: l.status, startedAt: l.startedAt, expiresAt: l.expiresAt, holdUntil: l.holdUntil,
    renewable: l.status !== 'RELEASED', quota: quota(l.numberId), unread };
}
const orderView = (o: Order) => ({ id: o.id, orderNo: o.orderNo, kind: o.kind, status: o.status, number: o.number, leaseId: o.leaseId, planDays: o.planDays, packSize: o.packSize, points: o.points, createdAt: o.createdAt, expiresAt: o.expiresAt, failureReason: o.failureReason });
const buyerName = (userId: string) => { const user = state.users.find(u => u.id === userId); return user ? `U${user.publicNo} ${user.displayName}` : '—'; };

// ---------------------------------------------------------------- HTTP plumbing
class Fail extends Error { constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) { super(message); } }
const fail = (status: number, code: string, message = code, details?: unknown): never => { throw new Fail(status, code, message, details); };
const ok = (data: unknown) => ({ status: 200, body: { data } });
function requireUser() { const user = me(); if (!user) fail(401, 'UNAUTHENTICATED', 'Sign in required'); return user!; }
function requireBuyer() { const user = requireUser(); if (user.authKind !== 'LOCAL' || user.role === 'ADMIN') fail(403, 'SELF_SERVICE_ACCOUNT_REQUIRED'); return user; }
function requireAgent() { const user = requireUser(); if (user.authKind !== 'PINCLODE' || !user.agentId) fail(403, 'AGENT_REQUIRED'); return state.agents.find(a => a.id === user.agentId)!; }
function requireAdmin() { const user = requireUser(); if (user.role !== 'ADMIN') fail(403, 'FORBIDDEN'); return user; }
function page<T>(items: T[], cursor: string | null, limit = 30) {
  const start = cursor ? Number(cursor) : 0;
  const slice = items.slice(start, start + limit);
  return { items: slice, nextCursor: start + limit < items.length ? String(start + limit) : null };
}
function spend(user: User, points: number) { if (on('nopoints') || (state.balances[user.id] ?? 0) < points) fail(409, 'INSUFFICIENT_POINTS', 'Not enough points'); }
function alternatives(number: Num, userId: string) {
  return forSale(userId).filter(n => n.id !== number.id && areaOf(n.number) === areaOf(number.number)).slice(0, 5).map(n => ({ id: n.id, number: n.number }));
}

type Req = { method: string; path: string; query: URLSearchParams; body: Record<string, unknown>; idem: string | null };
function route(req: Req): { status: number; body: unknown } {
  tick();
  const { method, path, query, body } = req;
  const m = (pattern: RegExp) => pattern.exec(path);
  let match: RegExpExecArray | null;
  if (on('down') && path.startsWith('/ownline/')) fail(503, 'SERVICE_UNAVAILABLE', 'Service unavailable');

  // auth & account
  if (method === 'GET' && path === '/auth/me') return ok(userView(requireUser()));
  if (method === 'POST' && path === '/auth/login') {
    const email = String(body.email ?? '').trim().toLowerCase();
    const user = state.users.find(u => u.email === email && u.authKind === 'LOCAL');
    if (!user || String(body.password ?? '').length < 8) fail(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    state.sessionUserId = user!.id; return ok(userView(user!));
  }
  if (method === 'POST' && path === '/auth/register') {
    const email = String(body.email ?? '').trim().toLowerCase();
    if (state.users.some(u => u.email === email)) fail(409, 'EMAIL_TAKEN', 'Email is already registered');
    const user: User = { id: id(), email, displayName: String(body.displayName ?? email.split('@')[0]), role: 'USER', authKind: 'LOCAL', publicNo: state.nextPublicNo++, agentId: null, createdAt: iso(), status: 'ACTIVE' };
    state.users.push(user); state.balances[user.id] = 0; state.sessionUserId = user.id; return ok(userView(user));
  }
  if (method === 'POST' && path === '/auth/logout') { state.sessionUserId = null; return ok({ loggedOut: true }); }
  if (method === 'PATCH' && path === '/account/profile') { const user = requireUser(); user.displayName = String(body.displayName ?? user.displayName).slice(0, 80); return ok(userView(user)); }
  if (method === 'GET' && path === '/admin/session') { const user = requireAdmin(); return ok({ id: user.id }); }
  if (method === 'POST' && path === '/pc/auth/start') {
    const agent = state.agents.find(a => a.id === state.mockAgentId) ?? state.agents[0]!;
    state.sessionUserId = agent.userId; return ok({ authorizeUrl: `${window.location.origin}/agent` });
  }

  // public catalog
  if (method === 'GET' && path === '/ownline/catalog/summary') {
    const count = forSale().length;
    return ok({ countries: [{ id: 'us', name: '美国', available: count }], plans: plans().map(({ days, points }) => ({ days, points })), minPoints: count ? Math.min(...plans().map(p => p.points)) : null });
  }
  if (method === 'GET' && path === '/ownline/catalog/areas') {
    const counts = new Map<string, number>();
    for (const n of forSale()) counts.set(areaOf(n.number), (counts.get(areaOf(n.number)) ?? 0) + 1);
    return ok({ country: 'us', areas: [...counts].sort().map(([code, available]) => ({ code, ...(AREAS[code] ?? { state: '—', city: '—' }), available })) });
  }
  if (method === 'GET' && path === '/ownline/catalog/numbers') {
    const area = query.get('area') ?? ''; if (!/^[2-9]\d{2}$/.test(area)) fail(400, 'VALIDATION_ERROR');
    const list = forSale(me()?.id).filter(n => areaOf(n.number) === area).map(publicNumber);
    return ok(page(list, query.get('cursor'), Number(query.get('limit') ?? 24)));
  }
  if (method === 'GET' && (match = m(/^\/ownline\/catalog\/numbers\/([\w-]+)$/))) {
    const user = me();
    const n = forSale(user?.id).find(x => x.id === match![1]);
    if (!n) fail(404, 'NUMBER_NOT_FOUND', 'Number not found');
    return ok({ number: publicNumber(n!), plans: plans(n!), quota: quota(n!.id) });
  }

  // holds
  if (method === 'POST' && path === '/ownline/holds') {
    const user = requireBuyer();
    const n = state.numbers.find(x => x.id === body.numberId); if (!n) fail(404, 'NUMBER_NOT_FOUND');
    const mine = state.locks.find(lock => lock.userId === user.id && lock.numberId === n!.id && t(lock.expiresAt) > Date.now());
    if (!mine && (on('taken') || !forSale(user.id).some(x => x.id === n!.id))) fail(409, 'NUMBER_TAKEN', 'Number was taken', { alternatives: alternatives(n!, user.id) });
    state.locks = state.locks.filter(lock => lock.userId !== user.id || lock === mine);
    const lock = mine ?? { id: id(), numberId: n!.id, userId: user.id, createdAt: iso(), expiresAt: iso(Date.now() + (on('lockshort') ? 20000 : 10 * 60000)) };
    if (!mine) state.locks.push(lock);
    return ok({ id: lock.id, numberId: n!.id, number: n!.number, area: areaOf(n!.number), expiresAt: lock.expiresAt, plans: plans(n!), quota: quota(n!.id) });
  }
  if (method === 'GET' && path === '/ownline/holds/current') {
    const user = requireBuyer(); const lock = state.locks.find(l => l.userId === user.id);
    if (!lock) return ok(null);
    const n = state.numbers.find(x => x.id === lock.numberId)!;
    return ok({ id: lock.id, numberId: n.id, number: n.number, area: areaOf(n.number), expiresAt: lock.expiresAt, plans: plans(n), quota: quota(n.id) });
  }
  if (method === 'DELETE' && (match = m(/^\/ownline\/holds\/([\w-]+)$/))) {
    const user = requireUser(); const before = state.locks.length;
    state.locks = state.locks.filter(lock => !(lock.id === match![1] && lock.userId === user.id));
    return ok({ released: state.locks.length < before });
  }

  // orders
  if (method === 'POST' && path === '/ownline/orders') {
    const user = requireBuyer();
    const replay = state.orders.find(o => o.userId === user.id && o.idem === req.idem); if (replay) return ok(orderView(replay));
    const lock = state.locks.find(l => l.id === body.holdId && l.userId === user.id);
    if (!lock) fail(409, 'HOLD_EXPIRED', 'The lock expired');
    const n = state.numbers.find(x => x.id === lock!.numberId)!;
    if (on('taken')) fail(409, 'NUMBER_TAKEN', 'Number was taken', { alternatives: alternatives(n, user.id) });
    const days = Number(body.planDays) as 7 | 30;
    const plan = state.plans[String(days) as '7' | '30'];
    if (!plan || !planDaysFor(n).includes(days)) fail(409, 'PLAN_UNAVAILABLE');
    if (plan.version !== body.quoteVersion) fail(409, 'PRICE_CHANGED', 'Price changed');
    spend(user, plan.points);
    const l = lease(state, user, n, officialShop()!, days, Date.now());
    const order = state.orders.find(o => o.leaseId === l.id)!; order.idem = req.idem ?? id();
    state.locks = state.locks.filter(x => x !== lock);
    state.quota[n.id] ??= { total: 100, used: 0 };
    // A welcome SMS arrives a few seconds later so the inbox has something to show.
    state.messages.push({ id: id(), numberId: n.id, sender: 'Telegram', body: `Telegram code: ${String(Math.floor(10000 + Math.random() * 89999))}. Do not give this code to anyone.`, code: null, receivedAt: iso(Date.now() + 4000) });
    const last = state.messages[state.messages.length - 1]!; last.code = /\d{5}/.exec(last.body)?.[0] ?? null;
    return ok(orderView(order));
  }
  if (method === 'GET' && path === '/ownline/orders') { const user = requireUser(); return ok(page(state.orders.filter(o => o.userId === user.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(orderView), query.get('cursor'))); }
  if (method === 'GET' && (match = m(/^\/ownline\/orders\/([\w-]+)$/))) { const user = requireUser(); const o = state.orders.find(x => x.id === match![1] && x.userId === user.id); if (!o) fail(404, 'NOT_FOUND'); return ok(orderView(o!)); }

  // leases
  if (method === 'GET' && path === '/ownline/leases') { const user = requireUser(); return ok({ items: state.leases.filter(l => l.userId === user.id).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map(leaseView) }); }
  const leaseFor = (leaseId: string) => { const user = requireUser(); const l = state.leases.find(x => x.id === leaseId && x.userId === user.id); if (!l) fail(404, 'LEASE_NOT_FOUND'); return { user, l: l! }; };
  if (method === 'GET' && (match = m(/^\/ownline\/leases\/([\w-]+)$/))) {
    const { l } = leaseFor(match[1]!);
    return ok({ lease: leaseView(l), periods: state.periods.filter(p => p.leaseId === l.id).map(p => ({ orderNo: p.orderNo, days: p.days, startsAt: p.startsAt, endsAt: p.endsAt })),
      packs: state.packs.filter(p => p.leaseId === l.id).map(p => ({ id: p.id, orderNo: p.orderNo, size: p.size, status: p.status, createdAt: p.createdAt })) });
  }
  if (method === 'GET' && (match = m(/^\/ownline\/leases\/([\w-]+)\/messages$/))) {
    const { user, l } = leaseFor(match[1]!);
    const list = state.messages.filter(msg => msg.numberId === l.numberId && t(msg.receivedAt) <= Date.now() && visible(user.id, l.numberId, msg.receivedAt))
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)).map(msg => ({ id: msg.id, sender: msg.sender, body: msg.body, code: msg.code, receivedAt: msg.receivedAt, readAt: state.reads[`${msg.id}:${user.id}`] ? msg.receivedAt : null }));
    return ok(page(list, query.get('cursor'), 20));
  }
  if (method === 'POST' && (match = m(/^\/ownline\/leases\/([\w-]+)\/messages\/read$/))) {
    const { user, l } = leaseFor(match[1]!); let updated = 0;
    for (const msg of state.messages) if (msg.numberId === l.numberId && visible(user.id, l.numberId, msg.receivedAt) && (!Array.isArray(body.ids) || (body.ids as string[]).includes(msg.id)) && !state.reads[`${msg.id}:${user.id}`]) { state.reads[`${msg.id}:${user.id}`] = true; updated++; }
    return ok({ updated });
  }
  if (method === 'GET' && (match = m(/^\/ownline\/leases\/([\w-]+)\/renewal-options$/))) {
    const { l } = leaseFor(match[1]!); const n = state.numbers.find(x => x.id === l.numberId)!;
    const base = Math.max(Date.now(), t(l.expiresAt));
    return ok({ renewable: l.status !== 'RELEASED', options: l.status === 'RELEASED' ? [] : plans(n).map(p => ({ ...p, newExpiresAt: iso(base + p.days * DAY) })) });
  }
  if (method === 'POST' && (match = m(/^\/ownline\/leases\/([\w-]+)\/renewals$/))) {
    const { user, l } = leaseFor(match[1]!);
    const replay = state.orders.find(o => o.userId === user.id && o.idem === req.idem); if (replay) return ok(orderView(replay));
    if (l.status === 'RELEASED') fail(409, 'LEASE_NOT_RENEWABLE');
    const days = Number(body.planDays) as 7 | 30; const plan = state.plans[String(days) as '7' | '30'];
    if (!plan) fail(409, 'PLAN_UNAVAILABLE');
    if (plan.version !== body.quoteVersion) fail(409, 'PRICE_CHANGED');
    spend(user, plan.points);
    const n = state.numbers.find(x => x.id === l.numberId)!;
    const start = Math.max(Date.now(), t(l.expiresAt));
    const order = addOrder(state, user, 'RENEW', n, days, null, plan.points, Date.now(), req.idem ?? id());
    order.leaseId = l.id; l.expiresAt = iso(start + days * DAY); l.holdUntil = iso(start + (days + 7) * DAY); l.status = 'ACTIVE'; order.expiresAt = l.expiresAt;
    state.periods.push({ leaseId: l.id, numberId: n.id, userId: user.id, orderId: order.id, orderNo: order.orderNo, days, startsAt: iso(start), endsAt: l.expiresAt });
    return ok(orderView(order));
  }
  if (method === 'GET' && path === '/ownline/sms-packs') return ok({ packs: ([100, 300, 500] as const).map(size => ({ size, points: state.packPrices[String(size) as '100'] ?? null })) });
  if (method === 'POST' && (match = m(/^\/ownline\/leases\/([\w-]+)\/sms-packs$/))) {
    const { user, l } = leaseFor(match[1]!);
    const replay = state.orders.find(o => o.userId === user.id && o.idem === req.idem); if (replay) return ok(orderView(replay));
    if (l.status === 'RELEASED') fail(409, 'LEASE_NOT_FOUND');
    const size = Number(body.size) as 100 | 300 | 500; const points = state.packPrices[String(size) as '100'];
    if (!points) fail(409, 'PACK_UNAVAILABLE');
    spend(user, points);
    const n = state.numbers.find(x => x.id === l.numberId)!;
    const order = addOrder(state, user, 'SMS_PACK', n, null, size, points, Date.now(), req.idem ?? id());
    order.leaseId = l.id; order.status = 'PENDING';
    state.packs.push({ id: id(), orderId: order.id, orderNo: order.orderNo, leaseId: l.id, numberId: n.id, userId: user.id, size, status: 'PENDING', createdAt: iso(), readyAt: iso(Date.now() + 6000) });
    return ok(orderView(order));
  }
  if (method === 'GET' && path === '/ownline/points') {
    const user = requireUser();
    const items = state.ledger.filter(l => l.userId === user.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return ok({ balance: Math.max(0, state.balances[user.id] ?? 0), ...page(items.map(({ userId: _u, ...rest }) => rest), query.get('cursor'), 50) });
  }

  // agent
  if (method === 'GET' && path === '/pc/session') {
    const agent = requireAgent();
    const numbers = state.numbers.filter(n => n.agentId === agent.id);
    return ok({ connection: { id: agent.connectionId, ownerKind: 'AGENT', agentId: agent.id, externalAccountId: `mock:${agent.name}`, siteId: 'ownline', status: 'ACTIVE', capabilities: ['NUMBER_LEASE'], enabledCapabilities: ['NUMBER_LEASE'],
      accessExpiresAt: iso(Date.now() + 3600000), refreshExpiresAt: iso(Date.now() + 30 * DAY), lastSyncedAt: iso(Date.now() - 45000), nextPollAt: iso(Date.now() + 15000), problem: null, pollingPausedAt: null },
      numbers: numbers.map(n => ({ id: n.id, phoneNumber: n.number, regionId: 'us', resourceExpiresAt: n.pcExpiresAt, sourceMissing: false, capabilities: ['NUMBER_LEASE'], platforms: [] })), plans: [], officialShop: officialShop()?.agentId === agent.id });
  }
  if (method === 'GET' && path === '/pc/messages') {
    const agent = requireAgent(); const numberId = query.get('numberId');
    const ids = new Set(state.numbers.filter(n => n.agentId === agent.id && (!numberId || n.id === numberId)).map(n => n.id));
    const items = state.messages.filter(msg => ids.has(msg.numberId) && t(msg.receivedAt) <= Date.now()).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .map(msg => ({ id: msg.id, numberId: msg.numberId, phoneNumber: state.numbers.find(n => n.id === msg.numberId)!.number, sender: msg.sender, body: msg.body, verificationCode: msg.code, receivedAt: msg.receivedAt, isRead: true, deliveryOutcome: null }));
    return { status: 200, body: { data: items, pagination: { page: 1, pageSize: 50, totalItems: items.length, totalPages: 1 } } };
  }
  if (method === 'GET' && path === '/ownline/agent/numbers') {
    const agent = requireAgent();
    return ok({ items: state.numbers.filter(n => n.agentId === agent.id).sort((a, b) => a.number.localeCompare(b.number)).map(n => {
      const l = holderLease(n.id); return { id: n.id, number: n.number, area: areaOf(n.number), status: numberStatus(n), leaseExpiresAt: l?.expiresAt ?? null }; }) });
  }
  const stockView = (s: Stock) => ({ id: s.id, country: 'us' as const, areaCode: s.areaCode, quantity: s.quantity, status: s.status, delivered: s.delivered, failureReason: s.failureReason, createdAt: s.createdAt, updatedAt: s.updatedAt });
  if (method === 'GET' && path === '/ownline/agent/stock-orders') { const agent = requireAgent(); return ok({ items: state.stock.filter(s => s.agentId === agent.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(stockView) }); }
  if (method === 'POST' && path === '/ownline/agent/stock-orders') {
    const agent = requireAgent();
    const replay = state.stock.find(s => s.agentId === agent.id && s.idem === req.idem); if (replay) return ok(stockView(replay));
    const quantity = Number(body.quantity); const areaCode = body.areaCode ? String(body.areaCode) : null;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20 || (areaCode && !/^[2-9]\d{2}$/.test(areaCode))) fail(400, 'VALIDATION_ERROR');
    const s: Stock = { id: id(), agentId: agent.id, areaCode, quantity, status: 'SUBMITTED', delivered: 0, failureReason: null, createdAt: iso(), updatedAt: iso(), fail: on('stockfail'), idem: req.idem ?? id() };
    state.stock.push(s); return ok(stockView(s));
  }
  if (path === '/ownline/agent/shop') {
    const agent = requireAgent(); const shop = state.shops.find(s => s.agentId === agent.id && s.kind === 'AGENT');
    if (!shop) return ok(null);
    if (method === 'PATCH') shop.profile = { name: String(body.name), intro: String(body.intro ?? ''), contact: String(body.contact ?? ''), footer: String(body.footer ?? ''), theme: (body.theme ?? 'teal') as 'teal' };
    return ok({ slug: shop.slug!, status: shop.status, profile: shop.profile! });
  }

  // shop showcase (public, white label)
  if (method === 'GET' && (match = m(/^\/ownline\/shops\/([a-z0-9-]+)$/))) {
    const shop = state.shops.find(s => s.slug === match![1] && s.status === 'ACTIVE' && s.kind === 'AGENT');
    if (!shop?.profile) fail(404, 'SHOP_NOT_FOUND', 'Not found');
    const counts = new Map<string, number>();
    for (const n of state.numbers.filter(n => n.agentId === shop!.agentId && numberStatus(n) === 'AVAILABLE')) counts.set(areaOf(n.number), (counts.get(areaOf(n.number)) ?? 0) + 1);
    const areas = [...counts].sort().map(([code, available]) => ({ code, ...(AREAS[code] ?? { state: '—', city: '—' }), available }));
    return ok({ ...shop!.profile!, areas, totalAvailable: areas.reduce((sum, a) => sum + a.available, 0) });
  }

  // admin
  if (path.startsWith('/ownline/admin/') || path === '/admin/pc/connections') requireAdmin();
  if (method === 'GET' && path === '/ownline/admin/overview') {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const todays = state.orders.filter(o => t(o.createdAt) >= today.getTime());
    const counts: Record<string, number> = { AVAILABLE: 0, LOCKED: 0, LEASED: 0, HELD: 0, PENDING: 0, UNAVAILABLE: 0 };
    for (const n of state.numbers) counts[numberStatus(n)]!++;
    return ok({ today: { rentals: todays.filter(o => o.kind === 'RENT').length, renewals: todays.filter(o => o.kind === 'RENEW').length, packs: todays.filter(o => o.kind === 'SMS_PACK').length, points: todays.reduce((s, o) => s + o.points, 0) },
      numbers: counts, expiringSoon: state.leases.filter(l => l.status === 'ACTIVE' && t(l.expiresAt) < Date.now() + 3 * DAY).length,
      stockProcessing: state.stock.filter(s => s.status === 'SUBMITTED' || s.status === 'PROCESSING').length, deliveryFailed: state.deliveries.filter(d => d.outcome === 'FAILED').length,
      recentOrders: state.orders.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6).map(o => ({ ...orderView(o), buyer: buyerName(o.userId) })) });
  }
  if (method === 'GET' && path === '/ownline/admin/numbers') {
    const status = query.get('status'); const search = (query.get('search') ?? '').replace(/\D/g, '');
    const list = state.numbers.filter(n => (!status || numberStatus(n) === status) && (!search || n.number.includes(search))).sort((a, b) => a.number.localeCompare(b.number)).map(n => {
      const l = holderLease(n.id); const owner = l ? state.users.find(u => u.id === l.userId) : null; const r = pending(n.id);
      const shop = state.shops.find(s => s.agentId === n.agentId && s.status === 'ACTIVE');
      return { id: n.id, number: n.number, area: areaOf(n.number), status: numberStatus(n), shop: shop ? (shop.profile?.name ?? '官方店铺') : null, owner: owner ? { publicNo: `U${owner.publicNo}`, displayName: owner.displayName } : null,
        leaseExpiresAt: l?.expiresAt ?? null, releasedAt: r?.releasedAt ?? null, relistAvailableAt: r?.relistAvailableAt ?? null };
    });
    return ok(page(list, query.get('cursor'), 100));
  }
  if (method === 'POST' && (match = m(/^\/ownline\/admin\/numbers\/([\w-]+)\/relist$/))) {
    const r = state.releases.find(x => x.numberId === match![1] && !x.relistedAt);
    if (!r) fail(409, 'NUMBER_NOT_PENDING');
    if (t(r!.relistAvailableAt) > Date.now()) fail(409, 'RELIST_TOO_EARLY', 'Cooldown has not ended');
    if (String(body.reason ?? '').trim().length < 3) fail(400, 'REASON_REQUIRED');
    r!.relistedAt = iso();
    const n = state.numbers.find(x => x.id === r!.numberId)!;
    return ok({ id: n.id, number: n.number, area: areaOf(n.number), status: numberStatus(n), shop: null, owner: null, leaseExpiresAt: null, releasedAt: r!.releasedAt, relistAvailableAt: null });
  }
  if (method === 'GET' && path === '/ownline/admin/orders') {
    const search = (query.get('search') ?? '').toUpperCase();
    return ok(page(state.orders.filter(o => !search || o.orderNo.includes(search) || o.number.includes(search.replace(/\D/g, '') || '~')).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(o => ({ ...orderView(o), buyer: buyerName(o.userId) })), query.get('cursor'), 50));
  }
  if (method === 'GET' && path === '/ownline/admin/stock-orders') return ok({ items: state.stock.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(s => ({ ...stockView(s), agent: state.agents.find(a => a.id === s.agentId)?.name ?? '—' })) });
  if (method === 'GET' && path === '/ownline/admin/users') {
    const search = (query.get('search') ?? '').toLowerCase();
    return ok(page(state.users.filter(u => u.authKind === 'LOCAL' && (!search || u.email.includes(search) || u.displayName.toLowerCase().includes(search) || `u${u.publicNo}` === search)).map(u => ({
      id: u.id, publicNo: `U${u.publicNo}`, email: u.email, displayName: u.displayName, status: u.status, balance: Math.max(0, state.balances[u.id] ?? 0), leases: state.leases.filter(l => l.userId === u.id && l.status !== 'RELEASED').length, createdAt: u.createdAt })), query.get('cursor'), 50));
  }
  if (method === 'POST' && (match = m(/^\/ownline\/admin\/users\/([\w-]+)\/points-grant$/))) {
    const user = state.users.find(u => u.id === match![1] && u.authKind === 'LOCAL'); if (!user) fail(404, 'NOT_FOUND');
    const points = Number(body.points); if (!Number.isInteger(points) || points < 1) fail(400, 'VALIDATION_ERROR');
    if (String(body.reason ?? '').trim().length < 3) fail(400, 'REASON_REQUIRED');
    const balance = (state.balances[user!.id] ?? 0) + points; state.balances[user!.id] = balance;
    state.ledger.push({ id: id(), userId: user!.id, kind: 'GRANT', points, balanceAfter: balance, description: '官方发放积分', orderNo: null, createdAt: iso() });
    return ok({ balance, points });
  }
  const shopView = (s: Shop) => ({ id: s.id, slug: s.slug, kind: s.kind, status: s.status, agent: state.agents.find(a => a.id === s.agentId)?.name ?? '—', name: s.profile?.name ?? null,
    available: state.numbers.filter(n => n.agentId === s.agentId && numberStatus(n) === 'AVAILABLE').length, createdAt: s.createdAt });
  if (method === 'GET' && path === '/ownline/admin/shops') return ok({ items: state.shops.map(shopView), agents: state.agents.map(a => ({ id: a.id, name: a.name, hasShop: state.shops.some(s => s.agentId === a.id && s.status === 'ACTIVE') })) });
  if (method === 'POST' && path === '/ownline/admin/shops') {
    if (state.shops.some(s => s.agentId === body.agentId && s.status === 'ACTIVE')) fail(409, 'SHOP_ALREADY_OPEN');
    if (body.kind === 'OFFICIAL' && officialShop()) fail(409, 'SHOP_ALREADY_OPEN', 'An official shop is already open');
    if (body.slug && state.shops.some(s => s.slug === body.slug)) fail(409, 'SHOP_SLUG_TAKEN');
    const profile = body.profile as Shop['profile'];
    const shop: Shop = { id: id(), kind: body.kind as Shop['kind'], agentId: String(body.agentId), status: 'ACTIVE', slug: body.kind === 'AGENT' ? String(body.slug) : null, profile: body.kind === 'AGENT' ? profile : null, createdAt: iso() };
    state.shops.push(shop); return ok(shopView(shop));
  }
  if (method === 'POST' && (match = m(/^\/ownline\/admin\/shops\/([\w-]+)\/suspend$/))) {
    const shop = state.shops.find(s => s.id === match![1]); if (!shop) fail(404, 'SHOP_NOT_FOUND');
    if (String(body.reason ?? '').trim().length < 3) fail(400, 'REASON_REQUIRED');
    shop!.status = 'SUSPENDED'; return ok(shopView(shop!));
  }
  if (method === 'GET' && path === '/admin/pc/connections') return ok(state.agents.map(a => ({ id: a.connectionId, ownerKind: 'AGENT', agentId: a.id, externalAccountId: `mock:${a.name}`, siteId: 'ownline', status: 'ACTIVE', capabilities: ['NUMBER_LEASE'], enabledCapabilities: ['NUMBER_LEASE'],
    accessExpiresAt: iso(Date.now() + 3600000), refreshExpiresAt: iso(Date.now() + 30 * DAY), lastSyncedAt: iso(Date.now() - 50000), nextPollAt: iso(Date.now() + 10000), problem: null, pollingPausedAt: null, pollingPauseReason: null, agentName: a.name })));
  if (method === 'GET' && path === '/ownline/admin/deliveries') {
    const outcome = query.get('outcome');
    return ok(page(state.deliveries.filter(d => !outcome || d.outcome === outcome).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).map(d => ({ provider: 'pingcode-mock', externalMessageId: d.id,
      number: state.numbers.find(n => n.id === d.numberId)!.number, outcome: d.outcome, buyer: d.buyer, occurredAt: d.occurredAt, attempts: d.attempts, lastError: d.outcome === 'FAILED' ? 'DELIVERY_WRITE_FAILED' : null })), query.get('cursor'), 50));
  }
  if (method === 'POST' && (match = m(/^\/ownline\/admin\/deliveries\/[^/]+\/([\w-]+)\/retry$/))) {
    const d = state.deliveries.find(x => x.id === match![1]); if (!d || d.outcome !== 'FAILED') fail(409, 'DELIVERY_NOT_RETRYABLE');
    d!.outcome = 'DELIVERED'; d!.attempts++; d!.buyer = '已投给当时的号主'; return ok({ retried: true });
  }
  return fail(404, 'NOT_FOUND', `Mock has no route for ${method} ${path}`);
}

/** Mock helpers used by the dev panel. */
export const mockActions = {
  state: () => state,
  receiveSms() {
    const now = Date.now();
    for (const l of state.leases.filter(x => x.status === 'ACTIVE')) {
      const code = String(Math.floor(100000 + Math.random() * 899999));
      state.messages.push({ id: id(), numberId: l.numberId, sender: 'Google', body: `G-${code} is your Google verification code.`, code, receivedAt: iso(now) });
      const q = state.quota[l.numberId] ?? { total: 100, used: 0 }; state.quota[l.numberId] = { total: q.total, used: Math.min(q.total, q.used + 1) };
    }
    save();
  },
  expireMine() { const user = me(); for (const l of state.leases.filter(x => x.userId === user?.id && x.status === 'ACTIVE')) { const shift = t(l.expiresAt) - Date.now() + 1000; l.expiresAt = iso(Date.now() - 1000); l.holdUntil = iso(t(l.holdUntil) - shift); for (const p of state.periods.filter(x => x.leaseId === l.id)) { p.endsAt = iso(Math.min(t(p.endsAt), Date.now() - 1000)); } } tick(); save(); },
  releaseMine() { const user = me(); for (const l of state.leases.filter(x => x.userId === user?.id && x.status === 'HELD')) l.holdUntil = iso(Date.now() - 1000); tick(); save(); },
  switchAgent() { const index = state.agents.findIndex(a => a.id === state.mockAgentId); state.mockAgentId = state.agents[(index + 1) % state.agents.length]!.id; save(); return state.agents.find(a => a.id === state.mockAgentId)!.name; },
};

export function installMock() {
  const params = new URLSearchParams(window.location.search);
  if (params.has('mock')) setScenarios((params.get('mock') ?? '').split(',').map(s => s.trim()).filter(Boolean));
  if (params.has('mockReset')) resetMock();
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.origin);
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) return original(input, init);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    let body: Record<string, unknown> = {};
    try { body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}; } catch { body = {}; }
    if (on('slow')) await new Promise(resolve => setTimeout(resolve, 900));
    let result: { status: number; body: unknown };
    try { result = route({ method, path: url.pathname.slice(4), query: url.searchParams, body, idem: headers.get('Idempotency-Key') }); }
    catch (error) {
      if (error instanceof Fail) result = { status: error.status, body: { error: { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) } } };
      else { console.error('OwnLine mock failure', error); result = { status: 500, body: { error: { code: 'INTERNAL_ERROR', message: 'Mock failure' } } }; }
    }
    save();
    return new Response(JSON.stringify(result.body), { status: result.status, headers: { 'Content-Type': 'application/json' } });
  };
  mountMockPanel();
  console.info('OwnLine Mock API active', [...scenarios()]);
}
