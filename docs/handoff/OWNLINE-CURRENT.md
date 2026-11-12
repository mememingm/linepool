# OwnLine 今日现场（OwnLine 会话的第一份读物）

> **更新：** 2026-11-12 · O1、O2 已完成；下一步 O3（前端 mock 走通）。
> **维护规则：** 本文只保存当前快照，每个阶段结束时覆盖改写。历史、证据和授权写在本 worktree 总文档 `lp-once-v41-master-plan.md` 的 10.3 节（`RUN-20261112-llinepool-claude-03-*`）。LP 的现场看 `CURRENT.md`，那是 LP 冻结时的版本，不要改。

## 1. 开工顺序

1. 根目录 `AGENTS.md` → 本文 → 总任务单 `D:/ownline-master-task.md`（O1–O9、P1–P16、第 3 节共享代码规则、第 6 节停止条件）。
2. 技术依据：调研报告 `output/reports/ownline-survey-20261112.md`。和总任务单冲突时，以总任务单为准。
3. 每个阶段结束：写阶段报告 `output/reports/ownline-oN-*.md`，追加 RUN 记录，覆盖改写本文，然后提交。

## 2. 当前状态

| 阶段 | 状态 | 提交 |
|---|---|---|
| O1 前端骨架 | **完成** | `9f39060`、`f8a4cfe`、`7136c12`、记录提交 |
| O2 后端站点接入和契约 | **完成** | `c8504de`、`3427383`、`77ca91a`、记录提交 |
| O3 前端 mock 走通 | 下一步 | — |
| O4–O9 | 未开始 | — |

- 前端：`apps/ownline-web`（`@ownline/ui-react`，端口 5198，API 目标 `OWNLINE_API_TARGET`，默认 3030）。从 LP 复制来的代码在 `src/linepool/**`，新代码放 `src/ownline/**`。
- 按平台的路由已摘掉（买家购买和目录页、后台平台和商品等 7 页、代理端总览、订单、投递、商品 4 页），页面文件还在，O3 处理。
- 后端：`SITE_ID=ownline` 已能解析和启动模块（模块集合还是空的）；契约 `packages/contracts/src/ownline.ts`（子路径 `@linepool/contracts/ownline`）是 O3 mock 和 O5–O8 后端的唯一依据。
- 迁移 056 已写好，只在 `_itest` 库里执行过；sandbox 在 O4 建。
- 集成测试：`ITEST_SITE=ownline` 运行 OwnLine 套件，默认仍跑 LP 的 44 条。

## 3. 关键决定（总任务单第 1、2 节，摘要）

- 站点 `ownline`，`PRODUCT=NUMBER_LEASE`，订单 `product_type='OWNLINE'`，Cookie 名 `ownline_session`，库名 `ownline_sandbox`，订单号前缀 `OL`。
- 保留期 7 天（`OWNLINE_HOLD_DAYS`），可以续费；保留期结束后进入"待处理"，不自动再卖；管理员手动重新上架，前提是释放后满 30 天（`OWNLINE_RESALE_COOLDOWN_DAYS`）。
- 迁移从 056 开始，全部包在 `app.site_id='ownline'` 条件块里。
- 只收不发，三层防线：代码能力分支、数据库触发器、不注册发送模块。
- 前端 mock 开关 `VITE_OWNLINE_MOCK=1`，正式构建里不能包含 mock 代码。

## 4. 不能碰

- `D:/llinepool`；LP 和 ONCE 现有的分支逻辑（共享文件只加 `ownline` 分支）；迁移 001–055。
- `apps/*/src/vendor/**`、`public/**`、`catalog/**`、两个 lock 文件。
- 除 `ownline_sandbox` 和 `_itest` 库以外的任何数据库；真实 PC 和支付；push。

## 5. 坑

- **新 worktree 的换行符：** autocrlf 检出的禁改目录和 lock 的哈希对不上，`verify:upstream` 以及 LP 的 `build:all` 会失败。处理办法：从 `D:/llinepool` 只读地按字节复制禁改目录的文件（见 O1 报告）。
- `showcase/Reference.tsx` 是买家工作台首页的实现，不是演示代码。
- 代理工作台 `ConsoleShell` 会请求 LP 专属的 `pc-shop-overview`，在 OwnLine 上会 404，O3 要处理。
- 选号和结账必须是公开路由 `/buy/*`，不能放在 `/app` 下（Vite 中间件会先跳去登录）。
