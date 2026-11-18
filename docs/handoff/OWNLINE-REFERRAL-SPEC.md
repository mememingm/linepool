# OwnLine 美元钱包与邀请返利（2026-11-18 已实现，待 sandbox 迁移）

状态：后端（迁移 067、钱包拆分、返利服务、Worker 结算）和前端（`$` 显示、`/app/invite`）都已完成。一次性库集成测试 OwnLine 83/83、LP 44/44 通过。sandbox 库还没有执行 067，需要用户按具体目标授权后才能执行。
规则来源：用户 2026-11-18 确认，取代 11-13 的"按消费比例返积分（10%）"。

## 1. 钱包规则

| 项 | 规则 |
| --- | --- |
| 计价单位 | 美元。钱包整数单位 = 1 美分；接口字段仍叫 `points` / `balance` / `pointsBalance`，前端统一用 `src/ownline/money.ts` 的 `usd()` 显示成 `$6.99`，页面不再出现"积分" |
| 充值 | USDT/USD 按 1:1 计入，`recharge_settings` 的兑换规则固定 100 美分 = 100 单位（067 迁移改写；`usableRules` 只接受 1:1） |
| 现金余额 | 用户自己充的钱，长期保留、不过期、不能提现（余额退现暂不做） |
| 赠送金 | `ownline_bonus_balances.bonus_points`，是 `available_points` 里的一部分；来源：邀请返利、管理员"发放赠送金"。只能消费，不能提现，不过期 |
| 扣款顺序 | 先扣赠送金，再扣现金；每笔订单写入 `ownline_order_funding(bonus_points, cash_points)` |
| 退回 | 订单释放（叠加包失败）时，现金部分回到余额，赠送金部分回到赠送金 |
| 其他扣减 | 代理对本店买家的负向调整等直接扣减，由触发器把赠送金压到不超过余额 |
| 暂不做 | 补偿、充值赠送活动、余额退现、返利提现 |

记账口径：收入 = 订单的 `cash_points`；营销成本 = `bonus_points`；欠用户的钱 = 现金余额合计（余额 − 赠送金）。

## 2. 返利规则

| 项 | 规则 | 配置项（默认） |
| --- | --- | --- |
| 比例 | 好友每笔成功订单的现金支付部分 × 6%，向下取整到美分；用赠送金付的部分不返 | `OWNLINE_REFERRAL_RATE_PERCENT=6` |
| 层级 | 只返一级 | — |
| 有效期 | 好友注册（绑定）后 365 天内的订单 | `OWNLINE_REFERRAL_REWARD_DAYS=365`（0 = 不限） |
| 到账 | 2026-11-18 起默认即时：好友订单完成时在同一事务内发放（失败则保留 PENDING 由 Worker 补发）；若设置 N>0 天则 N 天后由 Worker 发放，到期时订单不是 COMPLETED 或已释放则 `REVOKED` | `OWNLINE_REFERRAL_SETTLE_DAYS=0`（默认） |
| 发放形式 | 赠送金，流水类型 `ADJUSTMENT`，business_id 前缀 `ownline-referral:`，前端显示为"邀请返利" | — |
| 范围 | 只限官方店本站买家（`auth_kind=LOCAL`、`role=USER`、`shop_id IS NULL`），代理店买家、代理和管理员都不参与 | — |
| 开关 | 关闭时接口返回 404 `REFERRAL_DISABLED`，页面显示"即将开放" | `OWNLINE_REFERRAL_ENABLED=true` |

## 3. 注册绑定

- 前端在任意页面读取 `?invite=CODE`，写入 Cookie `ol_invite`（30 天）。注册表单不改。
- `OwnlineReferralRegisterInterceptor`（只在 OwnLine API 注册的全局拦截器）在 `POST /api/auth/register` 成功后读取 Cookie，调用 `OwnlineReferrals.bind`，然后清掉 Cookie。共享的 Authentication 代码没有改。绑定失败不影响注册。
- 能绑定的条件：邀请码存在；邀请人和被邀请人都是官方本站买家、不是同一人；邀请人状态正常；被邀请人还没有任何订单。一个账号只能绑定一次（`ownline_referrals` 不可修改）。
- 尚未实现：按 IP 或设备防刷。

## 4. 接口（需要登录；只在官方域名可用，代理店域名返回 404）

- `GET /api/ownline/referral` → `{ enabled, code, rule: { ratePercent, rewardDays, capPerFriend: null, settleDays }, stats: { invited, ordered, earned, pending } }`。邀请码第一次访问时生成，8 位，不含易混字符。
- `GET /api/ownline/referral/friends?cursor=` → `{ items: [{ id, name: "张**", joinedAt, firstOrderAt, spentPoints, earnedPoints, rewardUntil }], nextCursor }`
- `GET /api/ownline/referral/rewards?cursor=` → `{ items: [{ id, friend, orderNo, orderPoints, points, status, createdAt, grantedAt }], nextCursor }`
- `GET /api/ownline/points` 新增 `bonus` 字段，流水类型新增 `REFERRAL`。

金额字段都是美分。

## 5. 数据（迁移 067，只在 OwnLine/Duplex 执行，LP 结构不变）

- `ownline_bonus_balances`、`ownline_order_funding`、`ownline_referral_codes`、`ownline_referrals`、`ownline_referral_rewards`；触发器 `ownline_bonus_balance_clamp`（挂在 `point_accounts` 上）。
- 官方店新价格（美分）：租用 30 天 699、90 天 1899、180 天 3599、365 天 6599；保号 30 天 499、90 天 1399。版本号 +1，未付款的结账需要重新报价。代理店价格不改。新开的 OwnLine 店铺使用新默认值；Duplex 保持 062 的默认值。
- 短信叠加包价格（50/120/180）没有调整：成本还不清楚，需要另行决定。

## 6. 代码位置

- 后端：`services/core/src/ownline/funding.ts`、`referral.ts`、`referral-controller.ts`；`ordering.ts`、`quota.ts`、`admin.ts`、`recharge.ts` 接入钱包拆分。
- 前端：`apps/ownline-web/src/ownline/money.ts`；`console/kit.tsx`（`Kpi` 新增 `money` 属性，`Bars` 新增 `format` 属性）；19 个页面文案改成余额和美元。
- 测试：`services/core/scripts/itest/ownline-referral-cases.ts`（OWR1–OWR5）。
