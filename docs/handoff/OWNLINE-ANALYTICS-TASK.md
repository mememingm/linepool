# 任务单：OwnLine 网页埋点（自建）· 第一期

> 下发：2026-11-24 · 执行方：另一个 agent · 验收：Claude（指挥）
> 需求依据（必读）：`D:/工作文档/ownline/埋点/2026-11-24-OwnLine网页埋点事件清单.html`（22 个事件，字段与报表以它为准）
> 开工前先读：根目录 `AGENTS.md`、`apps/ownline-web/AGENTS.md`、`docs/handoff/OWNLINE-CURRENT.md`

## 0. 范围与边界（必须遵守）

**做：**
- 只做 OwnLine **官方店买家网页**（`apps/ownline-web` 的公开页 `/`、`/buy*` 和买家后台 `/app*`）以及对应的后端，外加管理后台新增一个「数据」页。
- 在 worktree `D:\ownline`、分支 `feature/ownline` 上工作。

**不做：**
- 代理工作台、管理后台其他页面、Flutter App（`apps/ownline_app`）、Expo（`apps/ownline-mobile`）、v2（`D:\ownline-app2`）一律不改。
- 不接任何第三方统计（GA / Umami / PostHog 等），不加新 npm 依赖。
- 不做全量点击采集、录屏、热力图。
- 不记录：手机号、短信 / 验证码内容、邮箱、密码、钱包地址、完整 IP、PinClode 令牌。

**禁止：**
- 不得部署到腾讯云，不得 SSH 到 `43.153.7.111`，不得连接 `ownline_sandbox` 或任何远程库。
- 不得执行迁移（只写迁移文件）；只能通过 `npm run test:integration` 在本机一次性 `_itest` 库上跑。
- 不得提交、推送或建分支（由用户另行授权）。
- 不得修改已有迁移；不得改 `src/vendor/**`、`public/**`、upstream lock 文件。
- 不得重构无关代码、升级依赖、改格式化配置。
- 工作区里有其他会话未提交的改动（`apps/ownline_app/**`、`apps/ownline-mobile/`、`docs/handoff/OWNLINE-CURRENT.md` 里的 App v2 段落），不要动，也不要 `git stash` / `git checkout` 它们。

遇到以下情况，**停下来报告，不要自行决定**：需要改上述范围以外的文件；需要改变现有业务逻辑（下单、充值、计费、收信）的行为；构建或类型检查修不过来。

## 1. 数据库：新迁移 `074_ownline_analytics_events.sql`

- 编号 074（2026-11-24 已核对：主工作区、duplex、ownline-app2、llinepool 及各 worktree 的最大编号为 073）。写之前再核对一次，若已被占用则顺延并在报告中说明。
- 必须是 OwnLine 条件迁移，参照 `073_ownline_campaigns.sql` 的写法：`DO $ownline$ … IF COALESCE(current_setting('app.site_id', true),'') <> 'ownline' THEN RETURN; END IF; …`。
- 表 `ownline_analytics_events`，建议字段：
  - `id bigserial PK`
  - `event varchar(40) NOT NULL`：用 CHECK 限定为清单里的 22 个事件名
  - `source_kind varchar(10) NOT NULL CHECK IN ('WEB','SERVER')`
  - `visitor_id uuid NULL`、`session_id uuid NULL`、`user_id uuid NULL REFERENCES users(id)`
  - `page varchar(200) NULL`、`referrer_host varchar(200) NULL`
  - `first_source jsonb NULL`：utm 三项、邀请码、代理店 host
  - `device varchar(20) NULL`、`lang varchar(8) NULL`、`country char(2) NULL`
  - `props jsonb NOT NULL DEFAULT '{}'`
  - `created_at timestamptz NOT NULL DEFAULT now()`
- 索引：`(event, created_at)`、`(user_id, created_at)`、`(visitor_id, created_at)`、`(created_at)`。
- 迁移中不建汇总表；报表直接查明细（第一期数据量小）。

## 2. 后端（`services/core/src/ownline/`）

1. **新模块 `analytics.ts` + `analytics-controller.ts`**，在 `module.ts` 注册（只在 `SITE_ID=ownline` 时加载，和现有模块一样）。
2. **网页上报接口** `POST /api/ownline/events`：
   - 不要求登录；有会话时由服务端填 `user_id`，**不信任**请求体里传来的 user_id。
   - 请求体用 Zod 严格校验（契约写在 `packages/contracts/src/ownline.ts`）。只接受清单中标为「网页」的 8 个事件：`page_view`、`cta_click`、`area_select`、`number_view`、`auth_fail`、`checkout_view`、`invite_share`、`code_copy`。其余 14 个服务端事件不能通过该接口上报。
   - `props` 按事件白名单逐字段校验，丢弃未知字段；字符串限长；页面路径去掉查询串，只保留白名单参数（utm_*、invite）。
   - 允许批量（一次最多 20 条），用 `@Throttle` 限流（参照 `pc-webhook-controller.ts`）。
   - 失败时不影响用户：接口出错时前端静默。
   - `country` 由服务端根据 IP 粗略判断；如果现有代码里没有现成的 IP 到国家映射，第一期留空，**不要新增依赖**。IP 原文不入库。
   - CORS / 站点隔离沿用 `http-configuration.ts` 现有规则：只有官方店域名能上报，`scope.kind` 不对就拒绝。
3. **服务端事件**：在现有业务**成功提交之后**写入，写失败只记日志，**绝不能让业务失败或回滚**。用独立的 `analytics.record(...)`，在事务提交后调用，或者用 `try/catch` 包住单独的 INSERT。对应点：
   - `number_hold`：`holds.ts`
   - `signup` / `login`：注册、登录成功处（`authentication.ts` 或 OwnLine 账号模块，先 grep 定位）
   - `recharge_create` / `recharge_paid` / `recharge_cancel`：`recharge.ts`（含 Epusdt 回调到账和超时）
   - `rent_success` / `rent_fail`：`ordering.ts`
   - `trial_claim`、`gift_redeem`：`campaigns.ts`
   - `first_sms`：收信入库处（同一 lease 第一次有短信时；props 记从 lease 开始到收到的秒数）
   - `renew`、`pack_buy`、`forward_setup`：对应模块
   - 只在 storefront 为 `ownline` 的官方店（买家侧）记录；代理店买家暂不区分时，props 里带上 `shop_id`。
4. **visitor 关联**：登录 / 注册成功时，如果请求带了 `visitor_id`（请求头 `X-Visitor-Id`，或上报体字段二选一，自定），把该 visitor 之前 `user_id IS NULL` 的事件补上 user_id，限最近 30 天，一次最多 500 行。
5. **保留**：原始事件保留 180 天。在 Worker 里加一个每日清理（参照 `sms-retention.ts` 的写法，分批删除，带 advisory lock），只在 Worker 进程运行。
6. **管理后台数据接口** `GET /api/ownline/admin/analytics?from&to&source`（`SessionGuard + AdminGuard`）返回：
   - 漏斗各步的去重人数（以 visitor 和 user 合并后的「人」计）
   - 按 `first_source` 分组的到访、注册、首单、充值金额
   - 体验号领取数和其中后来付费的人数；兑换码按批次的兑换数和后续消费
   - `first_sms` 时长分布：P50 / P90，以及小于 1 分钟、1–10 分钟、大于 10 分钟三档
   - `rent_fail` / `number_hold` 的失败原因排行
   - 时间范围最长 90 天，带参数校验。

## 3. 前端（`apps/ownline-web/src/ownline/`）

1. 新文件 `analytics.ts`：
   - `visitor_id` 存 localStorage；`session_id` 存 sessionStorage，30 分钟无活动重建。
   - 首次到访时解析 utm / invite / host 作为 `first_source` 保存，之后不覆盖。
   - `track(event, props)` 入队，2 秒或满 10 条批量发送；页面隐藏时用 `navigator.sendBeacon` 补发。
   - 任何异常都吞掉，不弹错、不阻塞页面。
   - 开发环境（`import.meta.env.DEV`）默认只在控制台打印，不发送。
2. 埋点位置按清单表格加，只加调用，**不改页面结构和样式**：
   - `page_view`：在路由切换处统一记一次（`routes.tsx` / `site.tsx`）
   - `cta_click`：首页和导航的主按钮
   - `area_select`、`number_view`：选号流程
   - `checkout_view`：`/buy/checkout`
   - `auth_fail`：登录、注册、邮件验证码失败
   - `invite_share`：`buyer/Invite.tsx` 的复制按钮
   - `code_copy`：复制验证码或号码处（`buyer/parts.tsx`、`ui.tsx` 的复制组件），props 只记 `{ kind: 'code' | 'number' }`
3. 管理后台「数据」页：在 `admin/` 新建 `AdminAnalytics.tsx`，挂到 `AdminShell.tsx` 导航，使用现有 `console/kit` 组件（Panel、表格、Pill），**不引入图表库**；漏斗用横向条形（CSS 宽度）表示即可。中英文都用 `L(zh, en)`。
4. API 调用加到 `api.ts`，响应 schema 加到契约。

## 4. 验证（全部在本机完成）

按顺序运行，全部通过才算完成：

```
npm run ownline:web:typecheck
npm run api:typecheck
npm run api:build
npm run build:web --workspace @ownline/ui-react
npm run verify:upstream --workspace @ownline/ui-react
```

集成测试：在 `services/core/scripts/itest/` 新增 `ownline-analytics-cases.ts`，参照 `ownline-commerce-cases.ts` 的结构注册进 runner。用 `ITEST_SITE=ownline npm run test:integration` 运行（只连本机 `_itest` 库），至少覆盖：
1. 网页上报：合法事件入库；未知事件、超长字段、未知 props 被拒绝或丢弃；伪造 user_id 无效。
2. 登录后 visitor 关联补上 user_id。
3. 下单成功写 `rent_success`；模拟埋点写入失败时，下单仍然成功。
4. 管理员接口返回漏斗，非管理员 403。
5. 保留清理只删 180 天前的事件。
6. 迁移在 LP 站点不生效（沿用现有条件迁移检查）。

除 `test:integration` 外，不运行任何其他测试脚本。

## 5. 交付与报告

- 不提交。把改动留在工作区，报告里列出改动文件清单（`git status --short` 中属于本任务的部分）。
- 在 `docs/handoff/OWNLINE-CURRENT.md` 顶部追加一段（不要改其他段落）：做了什么、验证结果、未完成项、下一步。
- 报告回传给 Claude，内容包括：
  - 第 4 节每条命令的结果
  - 集成测试通过数 / 总数，以及失败项原文
  - 每个事件实际埋在哪个文件的哪个函数
  - 偏离本任务单的地方及原因

## 6. 验收标准（Claude 会逐条检查）

- [ ] 22 个事件全部有，名字、来源、props 与清单一致
- [ ] 任何埋点失败都不影响业务，有测试证明
- [ ] 库里没有手机号、短信或验证码内容、邮箱、IP 原文（检查表结构和写入代码）
- [ ] 迁移是 074、为 OwnLine 条件迁移、未被执行到任何非 `_itest` 库
- [ ] 没有新依赖，没有改动范围外文件，没有提交或推送
- [ ] 第 4 节命令全部通过
