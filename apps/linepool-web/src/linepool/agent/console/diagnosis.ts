import type { AgentDelivery, AgentDiagnosisCode, AgentShopAlertKind, AgentTimelineEntry } from '../../api/contracts';

export type Tone = 'ok' | 'info' | 'warn' | 'bad' | 'mute';
export type AlertMeta = { tone: Tone; title: string; description: string; href: string };
export type DiagnosisMeta = { tone: Tone; title: string; description: string; reply?: string };

export const badAlertKinds: AgentShopAlertKind[] = [
  'SHOP_SUSPENDED_WITH_ACTIVE_SERVICES', 'CONNECTION_STALE', 'RESOURCE_EXPIRES_BEFORE_SERVICE',
  'RESOURCE_UNAVAILABLE', 'DELIVERY_FAILED',
];

const sales = (query: string) => `/agent/sales?${query}`;
export const alertMeta: Record<AgentShopAlertKind, AlertMeta> = {
  SHOP_SUSPENDED_WITH_ACTIVE_SERVICES: { tone: 'bad', title: '店铺已停用，仍有服务中的订单', description: '这些买家收不到码，请联系平台', href: sales('status=ACTIVE') },
  CONNECTION_STALE: { tone: 'bad', title: 'PC 连接没有在同步', description: '新短信进不来，请检查连接', href: '/agent/connection' },
  POLLING_PAUSED: { tone: 'warn', title: '已被平台暂停同步', description: '平台暂停了这条连接的同步，如有疑问请联系平台', href: '/agent/connection' },
  RESOURCE_EXPIRES_BEFORE_SERVICE: { tone: 'bad', title: '号码会比服务先到期', description: '到期后买家收不到码，请去 PC 续期', href: sales('risk=RESOURCE_EXPIRES_BEFORE_SERVICE') },
  RESOURCE_UNAVAILABLE: { tone: 'bad', title: '已售号码已从 PC 消失', description: '买家当前收不到新验证码', href: sales('risk=RESOURCE_UNAVAILABLE') },
  DELIVERY_FAILED: { tone: 'bad', title: '验证码投递失败', description: '已停止自动重试，等待平台管理员处理', href: '/agent/deliveries?outcome=FAILED' },
  DELIVERY_RETRYING: { tone: 'info', title: '正在重试投递', description: '一般几分钟内完成', href: '/agent/deliveries?outcome=RETRYING' },
  UNMATCHED_RECENT: { tone: 'warn', title: '短信没识别出平台', description: '近 7 天；把发送方和短信内容发给平台补充规则', href: '/agent/deliveries?outcome=UNRECOGNIZED' },
  LOW_STOCK: { tone: 'warn', title: '商品库存偏低', description: '可售号码 ≤ 3，卖完后买家无法下单', href: '/agent/products' },
  PRODUCT_HELD: { tone: 'warn', title: '商品被平台下架', description: '查看下架原因', href: '/agent/products' },
  CONNECTION_ATTENTION: { tone: 'warn', title: 'PC 连接需要处理', description: '授权异常或需要重新授权', href: '/agent/connection' },
};
/** What the alert counts, so the number on the card and in the list reads the same. */
export const alertUnits: Record<AgentShopAlertKind, string> = {
  SHOP_SUSPENDED_WITH_ACTIVE_SERVICES: '笔订单', CONNECTION_STALE: '个连接', POLLING_PAUSED: '个连接',
  RESOURCE_EXPIRES_BEFORE_SERVICE: '笔订单', RESOURCE_UNAVAILABLE: '笔订单', DELIVERY_FAILED: '条记录',
  DELIVERY_RETRYING: '条记录', UNMATCHED_RECENT: '条记录', LOW_STOCK: '个商品', PRODUCT_HELD: '个商品',
  CONNECTION_ATTENTION: '个连接',
};

export const diagnosisPriority: AgentDiagnosisCode[] = [
  'SHOP_SUSPENDED_WITH_ACTIVE_SERVICES', 'CONNECTION_STALE', 'DELIVERY_FAILING', 'RESOURCE_UNAVAILABLE',
  'MESSAGE_UNRECOGNIZED', 'NO_MESSAGE_RECEIVED', 'RESOURCE_EXPIRES_BEFORE_SERVICE', 'MESSAGE_FOR_OTHER_PLATFORM',
  'SERVICE_ENDED', 'DELIVERED_OK',
];

export const diagnosisMeta: Record<AgentDiagnosisCode, DiagnosisMeta> = {
  SHOP_SUSPENDED_WITH_ACTIVE_SERVICES: { tone: 'bad', title: '店铺已停用，买家收不到码', description: '店铺停用后不再投递验证码，请联系平台处理仍在服务期内的订单。', reply: '您好，订单 {订单号} 目前无法自动接收验证码，我们已联系平台处理，处理完成后会第一时间通知您。' },
  CONNECTION_STALE: { tone: 'bad', title: 'PC 连接没有在同步', description: '本站最近没有从你的 PC 拉到新数据，所以看不到新短信。请到“PC 连接”检查或重新授权。', reply: '您好，订单 {订单号} 的接码通道正在恢复中，请稍候几分钟再重新获取验证码。' },
  DELIVERY_FAILING: { tone: 'bad', title: '验证码到了，但还没投递成功', description: '号码已经收到这一平台的短信，系统正在自动重试。连续失败会由平台管理员处理。', reply: '您好，订单 {订单号} 的验证码已经到达，系统正在重新发送到您的订单页面，请 2–3 分钟后刷新查看。' },
  RESOURCE_UNAVAILABLE: { tone: 'bad', title: '号码已从 PC 消失', description: '号码在 PC 上缺失或离线，买家目前收不到新验证码。请在 PC 检查号码状态。', reply: '您好，订单 {订单号} 使用的号码暂时无法接收短信，我们正在处理，完成后会第一时间通知您。' },
  MESSAGE_UNRECOGNIZED: { tone: 'warn', title: '收到了短信，但没识别出平台', description: '短信不符合任何平台的识别规则，没有投递给买家。请把发送方和短信内容发给平台补充规则。', reply: '您好，订单 {订单号} 的号码收到了一条短信，但无法确认来自 {平台}。请确认在 {平台} 填写的号码正确，并重新获取一次验证码。' },
  NO_MESSAGE_RECEIVED: { tone: 'warn', title: '服务期内还没有收到任何短信', description: '多数情况是买家还没在平台点“发送验证码”，或填写的号码有误。', reply: '您好，订单 {订单号} 的号码 {号码} 目前还没有收到短信。请在 {平台} 确认填写的是这个号码，然后点击“发送验证码”，验证码会自动显示在订单页面。' },
  RESOURCE_EXPIRES_BEFORE_SERVICE: { tone: 'warn', title: '号码会比服务先到期', description: '号码到期时间早于买家的服务结束，到期后买家收不到码，请尽快在 PC 续期。' },
  MESSAGE_FOR_OTHER_PLATFORM: { tone: 'info', title: '收到的是其他平台的短信', description: '服务期内的短信来自其他平台，不属于这笔订单。', reply: '您好，订单 {订单号} 对应的是 {平台} 验证码服务，请在 {平台} 重新获取验证码，验证码会自动显示在订单页面。' },
  SERVICE_ENDED: { tone: 'info', title: '服务已结束', description: '服务期已经结束，号码不再为该买家接收验证码。', reply: '您好，订单 {订单号} 的服务已于 {时间} 结束，如需继续使用请重新下单。' },
  DELIVERED_OK: { tone: 'ok', title: '验证码已成功投递', description: '验证码已经自动投递到买家的订单页面。', reply: '您好，订单 {订单号} 的验证码已于 {最近投递时间} 发送到您的订单页面，请刷新订单详情查看。' },
};

export const outcomeMeta: Record<NonNullable<AgentTimelineEntry['outcome']>, { tone: Tone; label: string }> = {
  DELIVERED: { tone: 'ok', label: '已投递' }, NO_BUYER: { tone: 'mute', label: '无对应买家' },
  UNMATCHED: { tone: 'warn', label: '未识别平台' }, AMBIGUOUS: { tone: 'warn', label: '无法判定' },
  PENDING: { tone: 'mute', label: '处理中' }, NOT_PROCESSED: { tone: 'mute', label: '未处理' },
};

export type DeliveryOutcome = AgentDelivery['outcome'];
export const deliveryOutcomeMeta: Record<DeliveryOutcome, { tone: Tone; label: string }> = {
  DELIVERED: { tone: 'ok', label: '已投递' }, NO_BUYER: { tone: 'mute', label: '无对应买家' },
  UNMATCHED: { tone: 'warn', label: '未识别平台' }, AMBIGUOUS: { tone: 'warn', label: '无法判定' },
  RETRYING: { tone: 'info', label: '重试中' }, FAILED: { tone: 'bad', label: '投递失败' },
};

export const primaryDiagnosis = (diagnosis: AgentDiagnosisCode[]) =>
  diagnosisPriority.find(code => diagnosis.includes(code)) ?? null;

export const fillTemplate = (template: string, values: Record<string, string>) =>
  template.replace(/\{(订单号|号码|平台|时间|最近投递时间)\}/g, (_, key: string) => values[key] ?? `{${key}}`);
