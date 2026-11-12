/** Buyer launch fixes (2026-11-12): buyer copy, catalog-driven home, support placeholder and beta point grants. */
export const launchMessages: Readonly<Record<string, string>> = {
  // Support placeholder
  '联系客服': 'Contact support', '收不到验证码？联系客服': 'No code? Contact support',
  '客服渠道即将开通。遇到问题时请先复制订单号保存好': 'Support is opening soon. If something goes wrong, copy your order number and keep it.',
  // Buyer wording
  '按天服务': 'Day-based number', '{days} 天号码': '{days}-day number', '区号': 'Area code', '区号 {code}': 'Area code {code}',
  '从拿到号码起计时，期间这个平台发来的验证码都会收到。到期后号码停用，不能续费。': 'The term starts when you get the number. Every code this platform sends during the term arrives here. When it ends, the number stops working and cannot be renewed.',
  '按天计时，到期后号码停用，不能续费': 'Counted in days; the number stops at the end and cannot be renewed',
  '正在等待验证码，一般 1 分钟内到达。等待截止：': 'Waiting for your code. It usually arrives within a minute. Waiting until ',
  '暂时无法开始等待，验证码到达后仍会自动显示在这里': 'Waiting can’t start right now. Codes will still appear here automatically when they arrive.',
  '平台发放积分': 'Points granted by platform', '用户编号': 'User number', '管理账户资料、登录密码与本机偏好。': 'Manage your profile, sign-in password and device preferences.',
  '内测期间积分由平台发放，开通在线充值后会另行通知。': 'During the beta, points are granted by the platform. We will let you know when online top-up opens.',
  // Admin beta point grant
  '加积分': 'Add points', '内测期间使用，正式开通支付后关闭': 'Beta only; turned off once payment opens', '积分数': 'Points',
  '1–10000 的整数': 'A whole number from 1 to 10,000', '积分数需为 1～10000 的整数': 'Points must be a whole number from 1 to 10,000.',
  '原因': 'Reason', '2–200 字，仅后台可见': '2–200 characters, visible to admins only',
  '买家在积分明细中只会看到“平台发放积分”。': 'The buyer only sees “Points granted by platform” in their points history.',
  '将给 {user} 加 {points} 积分': 'Add {points} points to {user}', '下一步': 'Next', '返回修改': 'Back to edit', '确认加积分': 'Confirm and add points',
  '手动加积分': 'Manual points grant',
  // Catalog-driven home page
  '短期号码 · 仅接收短信': 'Short-term numbers · Receive-only SMS',
  '选一个平台，拿到一个短期号码。这个平台发来的验证码，都落进同一个短信中心。': 'Pick a platform to get a short-term number. Codes from that platform all land in one SMS inbox.',
  '暂未开售': 'Not on sale yet', '目前仅支持美国号码': 'US numbers only for now', '可选地区：{regions}': 'Regions: {regions}',
  '最低 {points} 积分起': 'from {points} points', '起步价': 'From', ' 积分起': ' points',
  '选平台': 'Pick a platform', '可选平台：{platforms}。{regions}': 'Platforms: {platforms}. {regions}',
  '{days} 天，一次 1–10 个号码，用账户积分结算，{price}。': '{days} days, 1–10 numbers per order, paid with account points, {price}.',
  '目前可选平台：{platforms}。{regions}。实时库存登录后在购买页查看。': 'Platforms on sale: {platforms}. {regions}. Sign in to see live stock on the purchase page.',
  '暂未开售。开售后这里会列出可选平台。': 'Not on sale yet. Platforms will be listed here once sales open.',
  '使用账户积分结算。内测期间积分由平台发放，开通在线充值后会另行通知。': 'Orders are paid with account points. During the beta, points are granted by the platform; we will let you know when online top-up opens.',
  '在售地区，': 'On sale in', '目前仅美国': 'the US only for now', '在售期限，': 'Terms on sale,',
  '价格以积分计，{price}。': 'Prices are in points, {price}.', '价格以积分计，开售后登录查看。': 'Prices are in points; sign in to see them once sales open.',
};
