# 需求单：LP 代理“销售与售后”只读接口（后端）

**日期：** 2026-11-10 | **写给：** LP 后端执行 agent | **仓库：** `D:/llinepool`
**范围：** 仅 `services/core`（LP 实例）和 `packages/contracts`。不改前端，不改 ONCE，不改投递/识别/补投逻辑。

> 开始前先读：根目录 `AGENTS.md`、`docs/handoff/lp-once-v41-master-plan.md` 第 9 节与 10.3 最新记录（M1、补投、RUN-…-cc-12）。

---

## 1. 背景：为什么要做

LP 的店铺买家收码已经是自动的：买家用站点积分在代理店铺下单 → 系统从代理号码中分配“号码 × 平台”给买家（HOSTED）→ 号码收到短信后，按发信方识别平台，自动投递给该买家（`src/pc/shop-delivery.ts`，事实表 052 `shop_message_deliveries`，失败重试表 053 `shop_delivery_attempts`）。

所以**代理不需要手动分发验证码**。代理真正缺的是“卖出去之后”的视图。现在 `PcController`（`/pc/*`）只有 `shop`、`session`、`messages`、`wait` 等接口，代理看不到：

- 自己的号码卖给了哪笔订单、哪个平台、服务到哪天；
- 某条短信有没有投递给买家，没投递的原因是什么；
- 买家报订单号来问“没收到码”时，问题出在哪一环；
- 哪些已售服务存在风险，例如号码在服务期内会先到期、上游已下线、投递失败。

这些数据目前只有管理端“店铺投递”能看到。本需求为代理提供**只读**的销售、投递、售后诊断和风险提醒接口。前端另起任务。

## 2. 硬性约束

- **只读。** 本期不新增任何写接口：不补投、不退分、不改订单、不改分配。
- **不改业务逻辑。** `shop-delivery.ts`、`shop-delivery-sweep.ts`、`shop-ordering.ts`、识别规则、052/053 结构一律不动。
- **不改已有迁移。** 原则上本期不需要新迁移。确实需要索引时，新建 `054_…sql`（当前主工作区与各 worktree 的最高编号是 053，开工时重新核对）。只写文件，**不在任何库执行**；执行需要用户针对具体目标库单独授权。
- **数据隔离是第一验收项。** 代理只能看到 `shops.agent_id = 当前 user.agentId` 的店铺的订单，以及这些店铺 `connection_id` 下的号码和短信。不能通过任何参数看到别的代理的数据。
- 接口挂在现有 `PcController`（`src/pc/controllers.ts`）下，复用 `SessionGuard`。`src/self-service-guard.ts` 已放行 `PcController`，不要改放行名单。非 PinClode 或无 `agentId` 的会话返回 403 `PC_AGENT_REQUIRED`（与 `ShopProducts.own` 一致）。
- 契约写在 `packages/contracts`：店铺相关 schema 现在位于 `src/admin.ts`（`shopProductSchema`、`agentShopSchema`）。新 schema 放在同一处或 `src/pc.ts`，二选一并在汇报中说明。
- 不连真实 PC/SIP/支付，不打印密钥。不新增依赖。不提交、不建分支、不 push，除非用户另行授权。
- 测试：只允许 `npm run test:integration`（只能连 127.0.0.1 上名称以 `_itest` 结尾的临时库，跑完即删）。其他测试脚本禁止。

## 3. 数据来源（已核对）

| 概念 | 表 / 字段 |
|---|---|
| 代理的店铺 | `shops`（`agent_id`、`connection_id`、`kind` OFFICIAL/AGENT、`status` ACTIVE/SUSPENDED）。一个代理同时最多一个 ACTIVE 店铺，历史上可能有 SUSPENDED 的旧店铺 |
| 店铺订单 | `orders`：`shop_id`、`shop_product_id`、`order_number`、`user_id`、`service`（平台）、`region_id`、`duration_days`、`unit_points`、`quantity`、`total_points`、`fulfillment_status`、`created_at`、`completed_at`、`product_snapshot` |
| 已售服务 | `number_allocations`：`order_id`、`number_id`、`platform_id`、`user_id`、`assigned_at`、`expires_at`、`released_at`、`release_reason`、`allocation_type`（店铺单为 `PLATFORM`）、`receiving_mode`（店铺单为 `HOSTED`） |
| 号码资源 | `phone_numbers`：`phone_number`、`upstream_account_id`、`resource_status`、`resource_expires_at`（NULL 表示上游未给期限；050 规定这类号码按不限期出售）、`source_missing`、`pc_capabilities` |
| 投递事实（不可变） | `shop_message_deliveries`：`outcome` DELIVERED / UNMATCHED / AMBIGUOUS / NO_BUYER，`platform_id`、`allocation_id`、`sms_message_id`、`occurred_at`、`number_id`、`shop_id` |
| 投递重试（可变） | `shop_delivery_attempts`：`status` RETRYING / FAILED，`attempts`、`next_attempt_at`、`last_error` |
| 代理短信 | 现有 `/pc/messages` 的数据源。代理本来就能看到自己号码上的全部短信和验证码 |

> 注意：LP 的同一个号码可以按平台分别卖给不同买家，“已售服务”的粒度是 **号码 × 平台 × 订单**，即一条 allocation，不是号码。

## 4. 接口

除特别说明外，分页参数统一为 `page`（从 1 开始）和 `pageSize`（默认 20，最大 100），返回 `{ data, pagination: { page, pageSize, totalItems, totalPages } }`，与现有 `/pc/messages` 一致。时间一律返回 ISO 字符串。

### 4.1 `GET /pc/shop/overview`：总览与风险提醒

给代理工作台首页用，一次返回：

```ts
{
  shop: { id, kind: 'OFFICIAL' | 'AGENT', status } | null,   // null 时其余计数为 0、列表为空
  sales: {
    ordersToday: number,          // 本店 COMPLETED 订单，按 completed_at，服务器时区当天
    orders7d: number,
    activeServices: number,       // 未释放且 expires_at > now() 的店铺 allocation
  },
  delivery7d: {                   // 近 7 天 shop_message_deliveries + attempts
    delivered: number, unmatched: number, ambiguous: number, noBuyer: number,
    retrying: number, failed: number,
  },
  alerts: Array<{
    kind: AlertKind, count: number,
    samples: Array<{ allocationId?: string, orderNumber?: string, phoneNumber?: string, platformId?: string, at?: string }> // 最多 5 条
  }>,
}
```

`AlertKind` 与判定规则（只对本代理店铺生效）：

| kind | 规则 | 说明 |
|---|---|---|
| `RESOURCE_EXPIRES_BEFORE_SERVICE` | 活跃 allocation，且号码 `resource_expires_at IS NOT NULL AND resource_expires_at < allocation.expires_at` | **最重要的一条。** 资源先到期，买家后面就收不到码，要提醒代理去 PC 续期。`resource_expires_at` 为 NULL 时不报（050 规则） |
| `RESOURCE_UNAVAILABLE` | 活跃 allocation，且号码 `source_missing` 或 `resource_status NOT IN ('LOCAL','ONLINE')` | 上游下线或缺失 |
| `DELIVERY_FAILED` | 本代理号码的 `shop_delivery_attempts.status='FAILED'`（不限时间，直到被管理员重试成功） | |
| `DELIVERY_RETRYING` | `status='RETRYING'` | 信息级 |
| `UNMATCHED_RECENT` | 近 7 天 outcome 为 `UNMATCHED` 或 `AMBIGUOUS` | 平台没识别出来，可能需要补关键词规则（由平台处理） |
| `LOW_STOCK` | 本店 `is_active AND NOT admin_hold` 的商品，可售数量 ≤ 阈值（见 D3） | 可售数量沿用 `shopProductView` 现有的 `availableCount` 口径，不要另起口径 |
| `PRODUCT_HELD` | 本店 `admin_hold` 的商品 | 附 `admin_hold_reason` |
| `CONNECTION_ATTENTION` | 本代理连接状态不是 ACTIVE | 复用现有连接状态 |

没有命中的 kind 不返回。返回顺序固定为上表顺序。

### 4.2 `GET /pc/shop/sales`：已售服务列表

查询参数：`status`（`ACTIVE` | `EXPIRED` | `RELEASED` | 空=全部），`platformId`，`q`（订单号精确匹配，或号码去掉空格、`+` 后做包含匹配），`risk`（任一 AlertKind，只取与 allocation 相关的前两种），分页参数。默认按 `assigned_at DESC`。

每行：

```ts
{
  allocationId, orderNumber, orderedAt, completedAt,
  productName,            // 优先 product_snapshot 中的名称，缺失时用 orders.plan_name
  platformId, platformName, regionId, durationDays, unitPoints,
  numberId, phoneNumber,
  serviceStartsAt,        // assigned_at
  serviceExpiresAt,       // expires_at
  releasedAt, releaseReason,
  serviceStatus,          // 'ACTIVE' | 'EXPIRED' | 'RELEASED'：released_at 非空=RELEASED；否则 expires_at<=now()=EXPIRED；否则 ACTIVE
  resourceExpiresAt, resourceStatus, sourceMissing,
  delivered: number,      // 该 allocation 的 DELIVERED 条数
  lastDeliveredAt: string | null,
  risks: AlertKind[],     // 仅 RESOURCE_EXPIRES_BEFORE_SERVICE / RESOURCE_UNAVAILABLE
  buyer: BuyerRef,        // 见 D1
}
```

范围：`orders.shop_id IN (该代理的全部店铺，含 SUSPENDED 的历史店铺)`，`fulfillment_status='COMPLETED'`。见 D5。

### 4.3 `GET /pc/shop/sales/:allocationId`：售后诊断

不属于本代理的 allocation 一律返回 404 `NOT_FOUND`，不能用 403 暴露存在性。返回 4.2 的整行，外加：

```ts
{
  timeline: Array<{                 // 按时间正序，覆盖 [assigned_at - 1h, min(now, expires_at/released_at) + 1h]
    at, kind: 'ORDER_COMPLETED' | 'ALLOCATED' | 'MESSAGE' | 'SERVICE_EXPIRED' | 'RELEASED',
    // kind=MESSAGE 时：
    phoneNumber?, sender?, body?, verificationCode?,
    outcome?: 'DELIVERED' | 'UNMATCHED' | 'AMBIGUOUS' | 'NO_BUYER' | 'PENDING',
    deliveredToThisOrder?: boolean,        // 是否投递给了本 allocation
    attempt?: { status: 'RETRYING' | 'FAILED', attempts, nextAttemptAt },   // 不返回 last_error
  }>,
  diagnosis: Array<DiagnosisCode>,        // 见下
}
```

`MESSAGE` 取该号码在时间窗内收到的全部短信，因为代理本来就能看到自己号码的全部短信。每条短信标出它的投递结果，以及是否投给了本订单。还没有投递事实也没有重试记录的，标为 `PENDING`。

`DiagnosisCode`：按规则顺序给出，代理据此回复买家。

| code | 规则 |
|---|---|
| `DELIVERED_OK` | 服务期内至少 1 条投递给了本 allocation |
| `NO_MESSAGE_RECEIVED` | 服务期内该号码一条短信都没有。提示：买家可能还没让平台发码，或上游没收到 |
| `MESSAGE_UNRECOGNIZED` | 服务期内有短信，但对应 outcome 是 UNMATCHED 或 AMBIGUOUS |
| `MESSAGE_FOR_OTHER_PLATFORM` | 服务期内有 DELIVERED 或 NO_BUYER 的短信，但识别出的平台不是本单平台 |
| `DELIVERY_FAILING` | 有本号码的 RETRYING 或 FAILED 记录落在服务期内 |
| `RESOURCE_EXPIRES_BEFORE_SERVICE` / `RESOURCE_UNAVAILABLE` | 同 4.1 |
| `SERVICE_ENDED` | serviceStatus 不是 ACTIVE |

### 4.4 `GET /pc/shop/deliveries`：投递记录

查询参数：`outcome`（DELIVERED / UNMATCHED / AMBIGUOUS / NO_BUYER / RETRYING / FAILED，空=全部），`numberId`，`from` 和 `to`（默认近 7 天，跨度最多 31 天），分页参数。按 `occurred_at DESC`。

每行：`occurredAt, phoneNumber, numberId, sender, body, verificationCode, outcome, platformId, platformName, orderNumber?（仅 DELIVERED）, allocationId?（仅 DELIVERED）, attempt?`。

数据范围：本代理店铺 `shop_id` 的 052 记录，加上本代理连接 `connection_id` 下的 053 记录（053 没有 `shop_id`）。同一条消息既有 052 又有 053 时，以 052 为准（053 的触发器保证这种情况下不会再处于 RETRYING）。

## 5. 待用户决定的事项（执行时先按默认值做，汇报中列出）

| 编号 | 问题 | 默认值 |
|---|---|---|
| D1 | 代理能看到多少买家信息？ | **只返回订单号，不返回买家账号、邮箱或昵称。** `BuyerRef = { ref: string }`，`ref` 为 `orders.user_id` 加盐哈希后的前 8 位，只用来区分“是不是同一个买家”。盐取现有服务端密钥配置，不得新增明文。若用户改为“打码邮箱”，只改这一个字段 |
| D2 | 是否显示积分销售额合计？ | **不显示合计。** 平台不经手代理的销售款，合计金额容易被误读为“收入”。单笔订单的 `unitPoints` 照常返回（这是代理自己定的价） |
| D3 | `LOW_STOCK` 阈值 | 可售数量 ≤ 3 |
| D4 | 代理能否手动补投、要求重试？ | **本期不做**，只读。FAILED 仍由管理员在后台重试 |
| D5 | 已停用（SUSPENDED）店铺的历史订单是否可见？ | 可见，只读 |
| D6 | 售后联系渠道（买家找代理还是找平台） | 不在本期后端范围。前端会在订单详情显示订单号，供买家报给客服 |

## 6. 性能与安全

- 所有查询必须带店铺或连接条件，不允许“先全表查再在应用层过滤”。
- 先用 `EXPLAIN` 检查 4.1–4.4 在 sandbox 数据量下的计划。如果需要索引（例如 `orders(shop_id, completed_at DESC)`、`shop_message_deliveries(shop_id, occurred_at DESC)`），写成 054 迁移文件，汇报中给出 `EXPLAIN` 前后对比，**不要执行**。
- `/pc/shop/overview` 预计会被前端每 15 秒轮询一次，单次查询目标 < 200ms（sandbox）。
- 不在任何返回或日志里输出 `last_error` 原文、密钥、token、买家邮箱。

## 7. 验收

1. `npm run build:all` 和 `npm run typecheck:all` 通过；`npm run verify:upstream --workspace @linepool/ui-react` 结果 117 个文件未变，`npm run verify:catalog-upstream --workspace @linepool/ui-react` 结果 13 个文件未变。
2. 在 `services/core/scripts/itest/cases.ts` 中新增集成测试，并用 `npm run test:integration` 跑通。至少包含：
   - **隔离**：代理 A、B 各有一个店铺和订单，A 调 4.1–4.4 看不到 B 的任何订单、号码或短信；A 请求 B 的 allocationId 返回 404。
   - **非代理**：本站普通账号调用返回 403。
   - **风险判定**：资源到期早于服务到期的 allocation 出现在 `RESOURCE_EXPIRES_BEFORE_SERVICE` 中；`resource_expires_at` 为 NULL 时不出现。
   - **诊断**：分别构造“已投递”“无短信”“短信未识别”三种场景，`diagnosis` 依次为 `DELIVERED_OK`、`NO_MESSAGE_RECEIVED`、`MESSAGE_UNRECOGNIZED`。
   - **买家信息**：返回体中不包含买家邮箱、昵称。
3. 在 sandbox 做**只读**核对（不写入、不迁移）：用 oncetest 的会话调用 4.1 和 4.2，应能看到既有的两笔店铺订单（Google 和 Telegram，见 RUN-20261110-llinepool-24056-06/07）。记录返回的计数，响应里的号码和验证码打码后再写入报告。
4. 不改动 `shop-delivery*.ts`、`shop-ordering.ts`、052/053 迁移。用 `git diff --stat` 证明。

## 8. 汇报与收尾

- 报告写到 `output/reports/lp-agent-aftersales-backend-YYYYMMDD.md`，包含：
  - 新增的接口和契约位置；
  - D1–D6 实际采用的取值；
  - `EXPLAIN` 结果，以及是否需要 054；
  - 测试输出；
  - sandbox 只读核对结果；
  - 未完成项。
- 更新总执行文档的第 9 节进度，并在 10.3 追加一条 RUN 记录（证据、阻塞、下一步）。
- 遇到以下情况先停下汇报，不要自行扩大范围：需要写接口；需要改投递或识别逻辑；需要执行迁移；需要动前端；需要连接真实 PC。

## 9. 后续（不在本单范围）

- 前端：代理工作台新增“销售与售后”页面，总览看板改为以 4.1 为核心（设计稿见本机原型 `agent-console/index.html`，会按本接口改版）。
- 可能的二期：代理手动补投（D4）、售后联系渠道（D6）、买家侧在订单详情展示投递状态。

## 10. 补充（指挥复核，2026-11-10）

1. **隔离：短信必须按连接过滤，不能只按号码过滤。** 4.3 的 timeline 写的是“该号码在时间窗内收到的全部短信”。如果号码后来在 PC 上转给了另一个账号，之后的短信就属于另一个代理了。所有短信查询都必须加 `provider_message_receipts.connection_id IN (本代理全部店铺的 connection_id)`。在隔离测试里加一个用例：同一个 `number_id` 在 B 的连接下有短信，A 的诊断里不能出现这条短信。
2. **补两种告警和诊断：**
   - `SHOP_SUSPENDED_WITH_ACTIVE_SERVICES`：店铺已停用，但还有没到期的 allocation。投递只对启用中的店铺生效，所以这些买家从此收不到码。告警和诊断都要有。
   - `CONNECTION_STALE`：连接的 `last_synced_at` 早于 10 分钟前，或者连接不是 `ACTIVE`。这种情况下“一条短信都没有”不能诊断成 `NO_MESSAGE_RECEIVED`，因为 LP 根本没在拉取。诊断里这一条要排在 `NO_MESSAGE_RECEIVED` 前面。
3. **PENDING 的口径：** 只有入库不到 2 分钟、并且还没有任何投递事实或重试记录的短信，才标 `PENDING`。入库早于 `SHOP_DELIVERY_SWEEP_SINCE` 的历史短信，或者入库时店铺还没启用的短信，标 `NOT_PROCESSED`，不要永远显示“处理中”。

另外，总览接口每 15 秒轮询偏频繁，建议改成 30 秒；由前端决定，后端不受影响。

需求单里写的 `shops.agent_id` 已核对，表里确实有这个字段，可以直接用。
