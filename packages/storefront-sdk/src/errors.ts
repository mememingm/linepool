export class StorefrontApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'StorefrontApiError';
  }
}

export function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
}

export function isUnauthenticated(error: unknown): boolean {
  return error instanceof StorefrontApiError && error.status === 401;
}

export function isFeatureNotOpen(error: unknown): boolean {
  return (
    error instanceof StorefrontApiError &&
    (error.status === 404 || /_(DISABLED|NOT_CONFIGURED)$/.test(error.code) || error.code === 'NOT_FOUND')
  );
}

export interface TakenAlternative {
  id: string;
  number: string;
}

export function getTakenAlternatives(error: unknown): TakenAlternative[] {
  if (!(error instanceof StorefrontApiError) || error.code !== 'NUMBER_TAKEN') return [];
  const details = error.details;
  if (!details || typeof details !== 'object' || !('alternatives' in details)) return [];
  const raw = (details as { alternatives?: unknown }).alternatives;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is TakenAlternative =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as { id?: unknown }).id === 'string' &&
        typeof (item as { number?: unknown }).number === 'string',
    )
    .slice(0, 5);
}

const ERROR_MESSAGES: Record<string, readonly [zh: string, en: string]> = {
  NETWORK: ['网络连接失败，请稍后重试', 'Network error, please try again'],
  SERVICE_UNAVAILABLE: ['服务暂不可用，请稍后重试', 'Service unavailable, please try again later'],
  UNAUTHENTICATED: ['请先登录', 'Please sign in first'],
  AUTH_REQUIRED: ['请先登录', 'Please sign in first'],
  INVALID_CREDENTIALS: ['邮箱或密码不对', 'Wrong email or password'],
  EMAIL_EXISTS: ['这个邮箱已经注册过了', 'This email is already registered'],
  EMAIL_INVALID: ['邮箱格式不正确', 'Invalid email address'],
  EMAIL_DISPOSABLE_BLOCKED: ['暂不支持临时邮箱，请换常用邮箱', 'Disposable emails are not supported; please use a standard email'],
  EMAIL_CODE_REQUIRED: ['请先获取并填写 6 位邮箱验证码', 'Please enter the 6-digit email verification code'],
  EMAIL_CODE_INVALID: ['邮箱验证码不正确，请重新核对', 'Incorrect email verification code'],
  EMAIL_CODE_EXPIRED: ['邮箱验证码已过期，请重新发送', 'Email verification code expired; please request a new one'],
  EMAIL_CODE_TOO_SOON: ['发送过于频繁，请稍后再试', 'Please wait a moment before requesting another code'],
  EMAIL_CODE_LIMIT: ['今天发送次数已达上限，请稍后再试', 'Daily verification code limit reached; try again later'],
  EMAIL_DELIVERY_FAILED: ['验证邮件发送失败，请稍后重试', 'Could not send verification email; please try again'],
  TURNSTILE_REQUIRED: ['请先完成人机验证', 'Please complete the human verification'],
  TURNSTILE_FAILED: ['人机验证未通过，请重试', 'Human verification failed; please try again'],
  TURNSTILE_UNAVAILABLE: ['人机验证服务暂不可用，请稍后再试', 'Verification service is temporarily unavailable'],
  TEAM_MANAGED_ACCOUNT: ['该账号由团队管理员托管，请联系团队负责人', 'This account is managed by your team administrator'],
  NUMBER_UPSTREAM_UNAVAILABLE: ['该号码当前上游线路离线，暂时无法操作', 'This number is currently offline upstream and temporarily unavailable'],
  RATE_LIMITED: ['操作太频繁了，请稍等一会儿', 'Too many attempts, please wait a moment'],
  HOLD_LIMIT: ['当前网络同时锁定号码过多，请稍后再试', 'Too many numbers are held from this network; try again shortly'],
  NUMBER_TAKEN: ['这个号码刚刚被别人租走了', 'Someone just took this number'],
  NUMBER_NOT_FOUND: ['这个号码已经下架', 'This number is no longer available'],
  PLAN_UNAVAILABLE: ['这个号码暂时不能选这个时长', 'This duration is not available for this number'],
  CAPABILITY_UNAVAILABLE: ['该功能档位暂不可用，请重新选择', 'This capability tier is not available; please choose another'],
  PRICE_CHANGED: ['价格刚刚更新了，请确认新价格', 'The price just changed, please confirm it'],
  HOLD_EXPIRED: ['锁定超时，号码已经放回去了', 'Your hold expired and the number was released'],
  HOLD_NOT_FOUND: ['锁定已失效，请重新选号', 'Your hold is no longer valid, please pick again'],
  INSUFFICIENT_POINTS: ['余额不足', 'Not enough balance'],
  LEASE_NOT_RENEWABLE: ['这个号码已过保留期，不能再续租', 'This number is past its hold period'],
  LEASE_NOT_FOUND: ['找不到这个号码', 'Number not found'],
  LEASE_NOT_ACTIVE: ['这个号码不在使用中', 'This number is not active'],
  OFFICIAL_SHOP_NOT_CONFIGURED: ['暂未开售', 'Not on sale yet'],
  SELF_SERVICE_ACCOUNT_REQUIRED: ['请用本站账号购买', 'Please use a site account to buy'],
  SELF_SERVICE_REQUIRED: ['请用本站账号操作', 'Please use a site account'],
  PINCLODE_LOGIN_REQUIRED: ['请用本站账号操作', 'Please use a site account'],
  VALIDATION_ERROR: ['填写的内容不完整或格式不对', 'Some fields are missing or invalid'],
  IDEMPOTENCY_CONFLICT: ['请求重复了，请刷新后再试', 'Duplicate request, please refresh and retry'],
  IDEMPOTENCY_KEY_REQUIRED: ['请求不完整，请刷新后再试', 'Incomplete request, please refresh and retry'],
  RECHARGE_DISABLED: ['充值暂未开放', 'Top-up is not open yet'],
  RECHARGE_NOT_CONFIGURED: ['充值暂未开放', 'Top-up is not open yet'],
  RECHARGE_AMOUNT_INVALID: ['充值金额不在可选范围内', 'That top-up amount is not allowed'],
  RECHARGE_ORDER_NOT_FOUND: ['找不到这笔充值', 'Top-up not found'],
  OWNLINE_RECHARGE_UNAVAILABLE: ['充值暂时不可用，请稍后再试', 'Top-up is unavailable right now'],
  PAYMENT_NOT_CONFIGURED: ['支付暂未开放', 'Payment is not open yet'],
  PAYMENT_PROVIDER_UNAVAILABLE: ['支付通道暂时不可用，请稍后再试', 'Payment is unavailable right now'],
  PAYMENT_PROVIDER_REJECTED: ['支付没有成功，请换一种方式再试', 'The payment was declined, please try another way'],
  POINT_BALANCE_LIMIT: ['余额已达上限', 'Your balance is at its limit'],
  PACK_UNAVAILABLE: ['短信包暂时不能购买', 'Message packs are not available right now'],
  ACCOUNT_DISABLED: ['账号已停用，请联系客服', 'This account is disabled, please contact support'],
  ACCOUNT_RESTRICTED: ['账号暂时受限，请联系客服', 'This account is restricted, please contact support'],
  BUYER_INACTIVE: ['账号暂时不能下单，请联系客服', 'This account cannot place orders right now'],
  INVALID_RESET_TOKEN: ['重置链接已失效，请重新申请', 'This reset link has expired, please request a new one'],
  INVALID_CURRENT_PASSWORD: ['当前密码不对', 'Current password is incorrect'],
  PASSWORD_RECOVERY_UNAVAILABLE: ['找回密码暂时不可用，请稍后再试', 'Password recovery is unavailable right now'],
  ORDER_NOT_FOUND: ['找不到这笔订单', 'Order not found'],
  LEASE_NOT_HOLDABLE: ['这个号码现在不能保号', 'This number cannot be kept right now'],
  HOLD_LIMIT_EXCEEDED: ['超过可保留的最长天数', 'This would exceed the maximum retention period'],
  FORWARD_DISABLED: ['验证码转发暂未开放', 'Code forwarding is not open yet'],
  FORWARD_TARGET_LIMIT: ['最多添加 5 个转发目标', 'You can add up to 5 destinations'],
  FORWARD_NOT_VERIFIED: ['请先验证这个转发目标', 'Verify this destination first'],
  FORWARD_DESTINATION_REJECTED: ['这个地址不受支持，请检查后重试', 'This destination is not supported'],
  FORWARD_VERIFY_EXPIRED: ['验证已过期，请重新发送', 'Verification expired; send it again'],
  FORWARD_VERIFY_INVALID: ['验证码不正确，请重试', 'That code is incorrect; try again'],
  FORWARD_TARGET_SCOPE_INVALID: ['这个号码目前不能用于转发', 'This number cannot be used for forwarding right now'],
  FORWARD_DELIVERY_FAILED: ['投递没有完成，请检查目标地址后重试', 'Delivery did not complete; check the destination'],
  PC_APPLICATION_NOT_ENABLED: ['这个号码服务账号尚未开通本应用，请先开通后重试', 'Enable this application in your number service account, then try again'],
  PC_STATE_INVALID: ['授权已过期或不属于当前浏览器，请重新登录', 'Authorization expired or belongs to another browser. Please sign in again'],
  PC_SESSION_CHANGED: ['登录状态已变化，请重新发起授权', 'Your session changed. Please start authorization again'],
  PC_AGENT_NOT_ACTIVE: ['这个号码提供方账号已停用，请联系管理员', 'This number provider account is disabled. Please contact the administrator'],
  PC_IDENTITY_MISMATCH: ['授权账号与原连接不一致，请使用原账号重试', 'This account differs from the original connection. Please use the original account'],
  PC_REAL_UNAVAILABLE: ['授权登录暂不可用，请稍后重试', 'Authorization is unavailable. Please try again later'],
  PC_AUTH_FAILED: ['授权未完成，请重新登录', 'Authorization did not complete. Please sign in again'],
  PC_TRANSPORT_UNKNOWN: ['授权服务暂时无法连接，请重新登录', 'The authorization service could not be reached. Please sign in again'],
};

export function formatStorefrontError(error: unknown, locale: 'zh' | 'en' = 'zh'): string {
  const index = locale === 'en' ? 1 : 0;
  if (!(error instanceof StorefrontApiError)) {
    return index ? 'That did not go through, please try again' : '操作没有完成，请稍后重试';
  }
  const known = ERROR_MESSAGES[error.code];
  if (known) return known[index];
  if (error.status >= 500) return ERROR_MESSAGES.SERVICE_UNAVAILABLE![index];
  return index
    ? `That did not go through, please try again (${error.status})`
    : `操作没有完成，请稍后重试（${error.status}）`;
}
