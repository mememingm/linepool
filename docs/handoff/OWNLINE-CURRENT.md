# OwnLine 今日现场（OwnLine 会话的第一份读物）

> **更新：** 2026-11-12 · O1–O3 已完成；下一步 O4（建库和迁移）。
> **维护规则：** 本文只保存当前快照，每个阶段结束时覆盖改写。历史、证据和授权写在本 worktree 总文档 `lp-once-v41-master-plan.md` 的 10.3 节（`RUN-20261112-llinepool-claude-03-*`）。LP 的现场看 `CURRENT.md`，那是 LP 冻结时的版本，不要改。

## 1. 开工顺序

1. 根目录 `AGENTS.md` → 本文 → 总任务单 `D:/ownline-master-task.md`（O1–O9、P1–P16、第 3 节共享代码规则、第 6 节停止条件）。
2. 技术依据：调研报告 `output/reports/ownline-survey-20261112.md`，以及各阶段报告 `output/reports/ownline-o*.md`。和总任务单冲突时，以总任务单为准。
3. 每个阶段结束：写阶段报告，追加 RUN 记录，覆盖改写本文，然后提交。

## 2. 当前状态

| 阶段 | 状态 | 提交 |
|---|---|---|
| O1 前端骨架 | **完成** | `9f39060`、`f8a4cfe`、`7136c12`、`2cdb22a` |
| O2 后端站点接入和契约 | **完成** | `c8504de`、`3427383`、`77ca91a`、`7c963f8` |
| O3 前端 mock 走通 | **完成** | `b590853`、`51779e1`、`a7f34e7` 及本文更新 |
| O4 建库和迁移 | 下一步 | — |
| O5–O9 | 未开始 | — |

- **前端** `apps/ownline-web`（`@ownline/ui-react`，端口 5198，API 目标 `OWNLINE_API_TARGET`，默认 3030）。OwnLine 页面全部在 `src/ownline/`：公开选号 `/buy/*`、买家 `/app/*`、代理 `/agent/*`、管理后台 `/admin/*`、白标店铺 `/s/:slug`。登录和注册沿用复制来的 LP 页面（`src/linepool/`）。
- **前端 mock**：在 `apps/ownline-web` 下运行 `VITE_OWNLINE_MOCK=1 npx vite --port 5198`；`?mock=taken,nopoints,...` 切换场景，`?mockReset=1` 重置数据。正式构建里没有 mock 代码。
- **前端调用的接口**全部在 `src/ownline/api.ts`。后端除了契约里的接口，还要提供 `GET /api/admin/session` 和 `GET /api/ownline/points`。
- **后端**：`SITE_ID=ownline` 已能解析并启动（模块集合还是空的）。契约 `packages/contracts/src/ownline.ts`（子路径 `@linepool/contracts/ownline`）是唯一依据。
- **迁移**：056 已写好，只在 `_itest` 库里执行过；sandbox 在 O4 建。集成测试用 `ITEST_SITE=ownline` 跑 OwnLine 套件，默认仍跑 LP 的 44 条。

## 3. 关键决定（总任务单第 1、2 节，摘要）

- 站点 `ownline`，`PRODUCT=NUMBER_LEASE`，订单 `product_type='OWNLINE'`（`orders.shop_id`、`orders.lease_id` 必须是 NULL），Cookie 名 `ownline_session`，库名 `ownline_sandbox`，订单号前缀 `OL`。
- 锁号 10 分钟，每个买家同时只能锁 1 个；保留期 7 天（`OWNLINE_HOLD_DAYS`），保留期内可以续费；保留期结束后进入"待处理"，不会自动再卖；管理员手动重新上架，前提是释放后满 30 天（`OWNLINE_RESALE_COOLDOWN_DAYS`）。
- 短信按号码存储，买家只能看到落在自己租期内的短信。
- 迁移从 056 开始，全部包在 `app.site_id='ownline'` 条件块里。
- 只收不发，三层防线：代码能力分支、数据库触发器、不注册发送模块。

## 4. 不能碰

- `D:/llinepool`；LP 和 ONCE 现有的分支逻辑（共享文件只加 `ownline` 分支）；迁移 001–055。
- `apps/*/src/vendor/**`、`public/**`、`catalog/**`、两个 lock 文件。
- 除 `ownline_sandbox` 和 `_itest` 库以外的任何数据库；真实 PC 和支付；push。

## 5. 坑

- **新 worktree 的换行符**：autocrlf 检出的禁改目录和 lock 的哈希对不上，`verify:upstream` 以及 LP 的 `build:all` 会失败。办法：从 `D:/llinepool` 只读地按字节复制这些文件（见 O1 报告）。
- **页面上不能出现"平台"二字**（总任务单验收）。后端写积分流水说明时用"官方发放积分"。
- 选号和结账必须是公开路由 `/buy/*`，不能放在 `/app` 下（Vite 中间件会先跳去登录）。
