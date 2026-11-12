# OwnLine 今日现场（OwnLine 会话的第一份读物）

> **更新：** 2026-11-12 · O1–O4 已验收；O5–O8 在 ovnfs 隔离副本并行实施，O9 尚未开始。
> **维护规则：** 每阶段覆盖改写本文；证据与授权追加在本 worktree 总文档 `lp-once-v41-master-plan.md` 第 10.3 节。LP `CURRENT.md` 是冻结快照，不改。

## 1. 依据与本轮责任

根 `AGENTS.md` → 本文 → `D:/ownline-master-task.md`。总任务单 P1–P16 优先于调研报告历史 H5。用户本轮要求 ownline-46724 完成第 4 节后续 O4–O9、写报告，并明确使用 ovnfs 多 agent 并行，替代旧“同一时间只派一个”限制。

前端有独立 agent 在实施。不得改写、提交其 `apps/ownline-web` WIP，也不得启停其 5198 服务或操纵其浏览器状态。父会话负责数据库、集成、检查与报告；子任务仅在各自副本实现分配的后端文件。

## 2. 阶段状态

| 阶段 | 状态 | 证据 |
| --- | --- | --- |
| O1 前端骨架 | 已验收 | 原 O1 报告与提交保留 |
| O2 站点与契约 | 已验收 | 原 O2 报告与提交保留 |
| O3 前端 mock | 已验收 | 原 O3 报告与提交保留；视觉优化另由前端 agent 负责 |
| O4 建库迁移 | 已验收 | `output/reports/ownline-o4-database-20261112.md`；RUN-20261112-ownline-46724-O4 |
| O5 交易/租约 | 隔离副本实施中 | `O:/ownline-o5-commerce`，OwnlineCommerce |
| O6 收码/额度 | 隔离副本实施中 | `O:/ownline-o6-messages`，OwnlineMessaging |
| O7 进货/代理 | 隔离副本实施中 | `O:/ownline-o7-stock`，OwnlineProcurement |
| O8 店铺 | 隔离副本实施中 | `O:/ownline-o8-shops`，OwnlineShops |
| O9 联调总验收 | 待后端集成 | 切实际 API 的页面联调不得覆盖前端 agent 现场 |

## 3. O4 实际现场

- PostgreSQL 原集群已启动；目标 `127.0.0.1:5433/ownline_sandbox`，库 owner `ownline_owner`，运行角色 `ownline_app`，持久设置 `app.site_id=ownline`。不初始化集群、不连接其他业务库。
- 51 个有效迁移文件至 056（历史编号有缺口）；未改任何已有迁移。种子官方五区号各 6 个，代理两区号各 6 个，共 42 个 mock 号码；独立 AGENT 连接、官方/代理店铺、7/30 天套餐与短信包价格已建。
- 本会话 API `ownline-api-o4-46724`（3030）和单 Worker `ownline-worker-o4-46724` 已正常启动；API `/api/health` status/database ok、mode mock。OwnLine 业务模块仍待集成，不能将健康检查当全流程完成。
- 凭据仅在忽略目录 `services/core/.local/ownline-credentials.json`；运行配置 `.local/ownline-app.env`；owner 配置 `.local/ownline-owner.env`。不打印、摘录、提交这些内容。
- 启动：在 `services/core`，清理冲突的 NODE_ENV/SITE_ID/PRODUCT/DATABASE_URL 后，用 `CORE_ENV_FILE=.local/ownline-app.env node scripts/run-runtime.mjs api ownline`，Worker 换 `worker`。已有实例不得重复启动。
- `typecheck:all`、`build:all` 已通过；LP 集成 44/44，OwnLine 6/6；LP 从 055 到 OwnLine 条件迁移后真实 catalog 结构 unchanged；runner 输出两个一次性库均删除。

## 4. 不变的产品与边界

- `SITE_ID=ownline`，`PRODUCT=NUMBER_LEASE`，订单 `product_type=OWNLINE`，`orders.shop_id` / `orders.lease_id` 必须 NULL，Cookie ownline_session，订单号 OL+YYMMDD+4 位流水。
- 锁号 10 分钟，每买家一把；保留 7 天；续费 `max(now,expiresAt)+days`；过保留期释放后待处理，30 天后管理员手动重新上架，绝不自动再卖。
- 短信按号码存，买家仅看自己已付款时间段，断档与上一任号主短信不可见；只收不发，能力/数据库/模块三层防线。
- 后端新代码在 `services/core/src/ownline`；契约 `packages/contracts/src/ownline.ts` 是唯一接口依据。LP/ONCE 专属模块不改，已有迁移不改，只新增 ownline 条件迁移。
- 不改 `D:/llinepool` 源码、不启停 LP/ONCE、不连接真实 PC/支付、不动 vendor/public/catalog/锁字节、不 push、不提交前端 agent 的代码。

## 5. 下一步

接收四个 ovnfs 副本，只集成各自新增后端文件；父会话补模块装配、webhook ownline 分支、后台聚合接口及 itest 注册。按 O5→O8 阶段验收与报告，再做 O9。每个阶段更新总文档 10.3、本文与报告，提交仅包含本会话负责文件。
