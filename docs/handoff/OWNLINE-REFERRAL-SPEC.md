# OwnLine 邀请返利：接口约定（前端已就绪，等待后端）

状态：前端页面 `/app/invite` 已完成。后端未实现前，接口返回 404，页面显示"即将开放"，不展示任何假数据。
规则选型（用户 2026-11-13 确认）：**按好友消费比例返积分**。

## 1. 业务规则

| 项 | 约定 | 建议默认值（配置项） |
| --- | --- | --- |
| 返利比例 | 好友每笔**成功**订单（租号 / 续费 / 叠加包）的积分 × 比例，向下取整 | `OWNLINE_REFERRAL_RATE_PERCENT=10` |
| 返利有效期 | 好友注册后 N 天内的订单才计返利；`null` 表示不限 | `OWNLINE_REFERRAL_REWARD_DAYS=365` |
| 单个好友上限 | 每位好友累计返利上限；`null` 表示不限 | `OWNLINE_REFERRAL_CAP_PER_FRIEND=null` |
| 到账延迟 | 订单完成 N 天后由 worker 发放（期间如退回则撤销）；0 表示立即 | `OWNLINE_REFERRAL_SETTLE_DAYS=7` |
| 开关 | 关闭时 `enabled=false`，页面显示"即将开放" | `OWNLINE_REFERRAL_ENABLED=false` |

- 只有本站账号（`authKind=LOCAL`）参与，代理和 PinClode 账号不参与。
- 不能邀请自己；同一邀请人在同一 IP 或设备指纹短时间内的多次注册只算一次（具体防刷策略由后端定）。
- 订单失败或退回积分时，对应返利记录改为 `REVOKED`；已到账的需要扣回（余额不足时记负数或冲抵后续返利，由后端定）。
- 返利只发积分，不能提现。积分流水新增类型 `REFERRAL`（需要改 `ownlinePointEntrySchema.kind`；前端积分页的 `POINT_KIND` 会同步补上），说明文字为"邀请返利 · 好友 张**"。
- 页面不能出现"平台"二字。

## 2. 注册绑定

- 邀请链接格式：`https://<站点>/?invite=CODE`，`CODE` 匹配 `^[A-Z0-9]{4,16}$`。
- 前端（`src/ownline/invite.ts`）在任意 OwnLine 页面读取 `?invite=`，写入第一方 Cookie `ol_invite=CODE`（有效 30 天，`Path=/; SameSite=Lax`，HTTPS 下带 `Secure`）。**注册表单不改**。
- 后端在 `POST /api/auth/register` 成功创建本站账号时读取 `ol_invite`。如果对应邀请人存在、且不是本人，就写入绑定关系；成功后清掉这个 Cookie。一个账号只能绑定一次，之后不可修改。

## 3. 接口（均需本站账号登录态；响应外层统一 `{ data: ... }`）

### GET `/api/ownline/referral`
```ts
{
  enabled: boolean,
  code: string | null,              // 首次访问时懒生成，例如 8 位大写字母和数字
  rule: { ratePercent: number, rewardDays: number | null, capPerFriend: number | null, settleDays: number },
  stats: { invited: number, ordered: number, earned: number, pending: number }  // earned=已到账积分，pending=待到账积分
}
```
功能未上线时，可以返回 404，或返回错误码 `REFERRAL_DISABLED`。前端遇到这两种情况都显示"即将开放"。

### GET `/api/ownline/referral/friends?cursor=`
```ts
{ items: Array<{
    id: string, name: string,            // 脱敏后的昵称，例如 "张**"，不返回邮箱
    joinedAt: string, firstOrderAt: string | null,
    spentPoints: number,                  // 返利有效期内好友成功消费的积分
    earnedPoints: number,                 // 这位好友已经为你带来的返利（包含待到账）
    rewardUntil: string | null            // 返利有效期截止时间
  }>, nextCursor: string | null }
```

### GET `/api/ownline/referral/rewards?cursor=`
```ts
{ items: Array<{
    id: string, friend: string, orderNo: string, orderPoints: number, points: number,
    status: 'PENDING' | 'GRANTED' | 'REVOKED', createdAt: string, grantedAt: string | null
  }>, nextCursor: string | null }
```

时间统一用 ISO 8601 字符串。前端用 zod 校验（`apps/ownline-web/src/ownline/api.ts` 里的 `referralSchema` 等），字段名必须一致。正式落地时建议把这些 schema 移到 `packages/contracts/src/ownline.ts`。

## 4. 数据与任务（建议，由后端会话确定）

- 新增表：`ownline_referral_codes(user_id, code)`、`ownline_referrals(invitee_id 唯一, inviter_id, bound_at, reward_until)`、`ownline_referral_rewards(order_id 唯一, inviter_id, invitee_id, order_points, points, status, settle_at, granted_at)`。
- 迁移编号：先检查主仓和各 worktree 里的当前最大编号，再顺延；不改已有迁移，也不填补 027 的空缺。
- 订单完成后写入一条 `PENDING` 返利；worker 到 `settle_at` 时发放积分，并写一条 `REFERRAL` 积分流水，状态改为 `GRANTED`。订单退回时改为 `REVOKED`。
- 管理端后续可以加"邀请返利"统计和手动撤销功能（前端另做）。

## 5. 前端位置

- 页面：`apps/ownline-web/src/ownline/buyer/Invite.tsx`（侧栏"推广 → 邀请好友"）
- 接口客户端：`apps/ownline-web/src/ownline/api.ts`（`api.referral`、`api.referralFriends`、`api.referralRewards`）
- 邀请码捕获：`apps/ownline-web/src/ownline/invite.ts`
