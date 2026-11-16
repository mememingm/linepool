# 新站总方案：Duplex（工作代号，收发双向的美国专属号）

日期：2026-11-16。状态：**已授权开工（2026-11-16）**：worktree `D:\duplex`、分支 `feature/duplex`（基于 `feature/ownline` 的 54549e9）已建；根 `AGENTS.md` 已在本分支加上 Duplex 说明和守卫规则（未提交）。
用户已定：ONCE 不再继续，重新做一个独立站；功能 = OwnLine 全部能力 + 发短信、发彩信；前端要非常特别、高级、风格独一无二；其余由 Claude 决定。

## 1. 产品

**一句话**：在浏览器里拥有一个真正能用的美国手机号，能收验证码，也能和人来回发短信、彩信。

| 能力 | 来源 |
| --- | --- |
| **收短信、收验证码**（含验证码识别、一键复制、投递到买家付费时段、额度显示） | 复用 OwnLine 的收码链路，并入会话视图 |
| 选号、锁号、租期、续租、保号、长周期套餐、积分、充值、邀请、自助开店与白标域名、验证码转发 | 复用 OwnLine |
| 会话式收发短信（按联系人合成对话）、发送状态、通讯录 | 新做 |
| 发彩信、收彩信（图文、语音、视频） | 新做，**等 PC 的应用接口补齐**（见第 3 节） |

- **号码池**：每个代理的号码属于他自己的 PC 账号，新站使用独立的 PC 应用（`duplex`），与 OwnLine 的 `ownline` 应用不共用（同 P12）。号码怎么分配、怎么避免串用，由 PC 和代理处理。
- **计费**：租期套餐用积分。发送条数读 PC 号码的 `usage.totalUsages`（`MESSAGE` 的 `remaining`），发送是否成功以 PC 为准；不做按条扣积分。额度为 0 或查不到时，页面如实显示，发送按钮给出提示，最终由 PC 决定是否受理。
- **合规、风控、号码健康**：属于 PC。我们只调用接口，并把 PC 的错误码翻译成用户能看懂的话。
- **买家可见范围**：与 OwnLine 相同，只看自己付费时段内的收发记录。上一任号主的对话不可见。

## 2. 架构决定

**后端共用一套 OwnLine 业务模块，新站点有独立的数据库；前端全新做。**

- 现在 OwnLine 的 TS 代码里大约有 107 处写死了 `'ownline'`。057、058、059 和后续迁移都用 `site_id IS DISTINCT FROM 'ownline'` 判断要不要执行，而且已有迁移不能改。
- 做法：
  1. 新增 `SiteId='duplex'`，引入"专属号家族"判断 `isLeaseFamily(siteId)`，把 OwnLine 模块里按站点的判断改成按家族判断。表名继续叫 `ownline_*`（每个站一个库，表名只是内部名字）。
  2. 新增一条**追平迁移**：只在 `site_id='duplex'` 时执行，在 duplex 库里建出与 OwnLine 当前一致的表结构。共享约束（`orders_product_shape`、各个 `guard_*`）在 duplex 库中加上 duplex 分支。
  3. 以后家族迁移统一写成 `site_id IN ('ownline','duplex')`。根 `AGENTS.md` 的守卫规则要加上"同时保留 duplex 分支"（要改这份文件，需用户同意）。
  4. 发送模块（`src/duplex/messaging-*`）只在 duplex 上注册。OwnLine 的"只收不发"三层防线不变：OwnLine 上没有这个模块、没有发送表，也没有路由。
- 不整份复制后端，原因是 OwnLine 的修复（比如"续租覆盖保号"）只需修一次，两站自动同步。代价是改共享模块时要同时跑两站的集成测试。
- 前端：新建 `apps/duplex-web`，不复制 ONCE，也不复制 OwnLine 的界面。接口客户端和 zod schema 尽量从 `packages/contracts` 共享。
- 端口：前端 **5228**、API **3060**（已检查当前没有被占用）。数据库：本地 `duplex_sandbox`（建库需授权）。

## 3. PC 接口对照（依据 `API Reference · PinClode.html`、`应用接入文档 · PinClode.html`）

| 需要 | 应用接口 `/api/app/v1`（SSO 令牌） | 状态 |
| --- | --- | --- |
| 登录、令牌续期、开通状态 | `application-sso/exchange`、`refresh`、`status` | 已有（OwnLine 已接通） |
| 号码列表、详情、用量 | `GET /numbers`、`/numbers/{id}`、`/numbers/by-phone`（含 `usage`） | 已有 |
| 发短信 | `POST /sms/send`（需 `Idempotency-Key`，返回 202 和 `OUT-…`） | **已有** |
| 发送结果 | `GET /sms/outbound/{id}`；状态 QUEUED/SENDING/SENT/DELIVERED/UNDELIVERABLE/FAILED/UNCERTAIN | **已有**（只能轮询） |
| 收发列表 | `GET /sms?direction=&phoneNumber=&createdAfter=`（只保留近 30 天） | 已有 |
| 发彩信、彩信状态、附件 | 只有开放接口 `/api/open/v1/mms/*`（个人 API Key） | **应用接口缺失，要请 PC 补** |
| 发送状态回调 | 只有开放接口的账号级"发送 Webhook" | **应用接口缺失**，先用轮询 |
| 收彩信 | 开放接口的接收 Webhook 里有 `mms.received` | **应用接口缺失** |

要请同事补的应用接口（按优先级）：
1. `POST /api/app/v1/mms/send`、`GET /api/app/v1/mms/outbound/{id}`、`GET /api/app/v1/mms/{id}/media/{mediaId}`
2. 应用级发送状态回调（或允许 `/sms?direction=OUTBOUND` 按 `updatedAfter` 增量拉取）
3. `/sms` 列表里包含彩信（收到的彩信带附件信息）

在这之前，第一版只做短信；彩信界面先做好，显示"即将开放"。不能先按开放接口猜着实现。

发送实现要点：幂等键按"本站消息 ID"生成，重试时保持不变；202 只算"已排队"；状态由 Worker 轮询，按 2s → 5s → 15s → 60s 退避，超过 24 小时仍未到终态记为 `UNCERTAIN`；`NUMBER_NOT_READY_FOR_SMS` 提示"号码暂时离线，稍后自动重试"，不说是用户的错。

## 4. 前端：要"非常特别"

方向：**把"号码"本身做成主角。** 不做常见的 SaaS 卡片和后台模板。**用户已选定 C · 信号几何（2026-11-16）**；A 仅作记录。规范见 `DUPLEX-D2-FRONTEND.md` 第 3 节（画面：https://claude.ai/artifact/EYj6Akm81UtfqLDKcDkyoj ，每套一张首页、一张对话页）：

| 方向 | 气质 | 关键画面 |
| --- | --- | --- |
| A. 夜间交换机 | 深色、琥珀色荧光、机械感；Big Shoulders Display + IBM Plex Mono | 首页是一面交换台，区号是插孔，接线代表选号；底部是实时线路纸带；对话里收到的是纸带条、发出的是琥珀色描边，状态用指示灯表示 |
| C. 信号几何 | 浅底、墨黑加一种电光蓝、超大宽体数字；Archivo（可变宽度）+ Inter | 号码的 10 位数字横跨整屏；一根竖线代表一条短信；对话列表用号码末四位做大字；状态用几何符号表示（空心圆 = 排队、半圆 = 发送中、实心圆 = 送达、叉 = 未送达） |

共同要求：
- 对话页必须好用：输入框、发送状态、失败重发和手机端体验，优先级高于装饰。
- 动效要克制、性能要好：首屏动效不阻塞操作，用户设置了"减少动态效果"时关闭动效。
- 中英双语，深浅两套配色，手机宽度可用。
- 页面不出现"平台"二字，不露出 SC/PC/PinClode；代理店完全白标，品牌由代理自定义（主题跟随店铺配色）。

## 5. 阶段

| 阶段 | 内容 | 依赖 |
| --- | --- | --- |
| D0 | 建 worktree 和分支；视觉方向选定 | **已完成**：信号几何 |
| D1 | 【任务单 `DUPLEX-D1-BACKEND-FAMILY.md`】后端家族化与 060 追平 | **代码已集成／全仓验收受阻**：LP 44/44、OwnLine 60/60、Duplex 61/61，schema 等价通过；API/前端类型检查与构建通过；全仓命令被 LinePool 19 项上游完整性错误阻塞（报告 `output/reports/duplex-d1-backend-family-20261116.md`） |
| D2 | 【任务单 `DUPLEX-D2-FRONTEND.md`】新前端骨架与设计规范：选号、购买、我的号码、积分（接现有接口） | **已完成，除联调**（2026-11-16，报告 `output/reports/duplex-d2-frontend-20261116.md`） |
| D3 | 短信发送模块：发送、轮询状态、会话视图、通讯录、额度显示（先用 mock PC） | D1 |
| D4 | 用真实 PC 的 `duplex` 应用联调（需新建 PC 应用和配置，单独授权） | PC 建应用 |
| D5 | 彩信 | PC 补应用接口 |
| D6 | 代理工作台和白标、管理后台（复用 OwnLine 接口，换新界面） | D2 |

## 6. 边界

- ONCE：不再开发，`apps/once-web`、`services/once-api-legacy` 和 `D:/once` 全部保留，不删除、不迁移；旧 API 的 3000 端口照旧。
- 不改 OwnLine 的产品行为；家族化重构只能是等价改动。
- 不接真实 PC、支付和外部推送，除非用户对具体目标单独授权。
- 不运行禁止的测试；迁移编号开工前重新统计各 worktree 的最大值。
