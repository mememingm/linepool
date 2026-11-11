# 今日现场（新会话第一份读物）

> **更新：** 2026-11-11 · 审计修复第 1 单（后端·上线前必须）完成并提交；LP API/Worker 已重启为单一实例。
> **用途：** 新会话 5 分钟内知道“现在在哪、下一步做什么、什么不能碰”，然后直接开工。
> **维护规则：** 本文件只保存**当前快照**，每次结束会话时**覆盖改写**，不追加历史。历史、证据和授权记录写进总执行文档 `lp-once-v41-master-plan.md` 的 10.3 节。本文与总文档冲突时，以总文档最新的 RUN 记录为准，并顺手修正本文。

---

## 1. 开工顺序

1. 读根目录 `AGENTS.md`（硬性规则）。涉及 LP 前端时再读 `apps/linepool-web/AGENTS.md`。
2. 读本文件。
3. 只在需要细节时，读总文档第 1–2 节（决定与边界）和 10.3 节中本文引用的 RUN。**不要从总文档第 11 节开工**。
4. 根据用户本轮指令确认角色，然后从第 5 节“下一步”接着做。
5. 结束前：在总文档 10.3 追加 RUN、更新第 9 节，**覆盖改写本文件**。

## 2. 角色分工

| 角色 | 谁 | 做什么 |
|---|---|---|
| 指挥 | Claude 指挥会话 | 只做规划、写任务单、复核报告 |
| 执行 | `llinepool-<编号>` 会话 | 按任务单实施，报告写 `output/reports/`，记录写进总文档 10.3 |
| 页面 | `cc-<编号>` / 其他前端会话 | 代理工作台视觉与前端接入 |

- 任务单放在 `D:/lp-*.md`（仓库外）或 `docs/handoff/*.md`。
- 报告放在 `output/reports/*.md`（被 Git 忽略）。

## 3. 架构一句话

- 一套代码（`services/core` NestJS + `packages/contracts`），LP 与 ONCE 两站独立部署、独立数据库。
- **LP：** 前端 5178，API 3010，库 `127.0.0.1:5433/linepool_v42_sandbox`。同一号码可按平台卖给多个买家。
- **ONCE：** 前端 5174，API 3011，无 Worker；整号独占；当前不在开发范围。
- **统一代理模型：** 每个 PC 账号都是一个代理，用自己的 PC 连接拉取自己的号码和短信；官方店铺是 oncetest。
- **收码路径：** PC → Worker 用该代理凭证拉取（受 Worker 范围控制）→ `provider_message_receipts` → 连接属于启用店铺时识别平台 → 投给托管期内买家（052）→ 失败写 053，Worker 每 60 秒补投。

## 4. 当前状态（截至 2026-11-11 审计修复第 1 单之后）

### 4.1 Git

- 分支 `feature/lp-unified-shop`，未推送。
- 本轮提交：`7470d95`（后端/契约/F1–F8）、`2e17f21`（PcConnections + i18n）、文档提交（本文件、总文档 10.3、deploy）。
- 工作区仅 `functions.ask` 未跟踪，永远不进提交；源码与文档无未提交改动（文档提交完成后）。

### 4.2 本轮已完成

| 模块 | 状态 | 记录 |
|---|---|---|
| 正式环境启动校验 V1–V5 | 已上线 | `environment.ts` 纯函数 `validateDeployment`；生产 + linepool 缺配置直接拒绝启动 |
| Worker 启动摘要 | 已上线 | 单行 `site/role/mode/scope/exclude/sweep`，替代原零散日志 |
| 消息 checkpoint 自愈 | 已上线 | 重复游标/损坏 checkpoint 清 `scan`，缺 `upstreamCreatedAt` 继续投递并写 problem |
| 管理端重置消息进度 | 已上线 | `POST /admin/pc/connections/:id/reset-message-checkpoint` + `PcConnections` 更多菜单 + 审计 |
| 暂停立即生效 | 已上线 | pause 清 poll claim 并 bump version；被取代的同步任务退回 PENDING |
| `/agent-inventory` 仅 LP | 已上线 | ONCE 注册列表不含该 controller；F8 覆盖 |
| 集成测试 | 30/30 | `test:integration`，F1–F8 新增；`_itest` 已删 |
| 构建/校验 | 通过 | `typecheck:all`、`build:all`、upstream 117 / catalog 13 |

### 4.3 运行现场（sandbox，real 模式）

- 私有 PostgreSQL `lp-pg`：`127.0.0.1:5433`。
- LP API `lp-api5`：3010，health `ok/database ok/mode real`。
- LP Worker `lp-worker4`：单实例，`site=linepool role=worker mode=real scope=agents exclude=1 sweep=on(2026-11-10T04:07:23.515Z)`。原 `lp-worker2`、`lp-worker3` 同时运行，本轮已停止。
- 前端 5178 保持运行。
- 迁移台账最高 **055**；连接 4 条：oncetest/ext 30、xin/ext 5、xiaoming/ext 8、admin/ext 1（已排除）；均为 `AGENT/pingcode`，**没有 SELF_SERVICE 连接**。
- subject 8/30/5 的 `last_synced_at` 在 2026-11-11T11:10Z 后继续更新；8/5 仍有既有 `SOURCE_RESOURCE_ISSUE`，不扩大处理。

### 4.4 上线前必读

正式 LP 启动校验只对 `NODE_ENV=production` 且 `SITE_ID=linepool` 生效；缺 V1–V5 会拒绝启动。部署前必须看 `deploy/README.md` 的“LP 上线检查与应急”：
- `PC_MODE=real`；
- `PC_WORKER_SCOPE` 显式配置；`list` 时名单非空；
- `SHOP_DELIVERY_SWEEP_SINCE` 必填，取 052 应用时间；
- `LOCAL_SANDBOX=false`；
- 自营连接异常用 `PC_WORKER_EXCLUDE_CONNECTION_IDS` + 重启 Worker（第一期书面预案）；
- 消息卡住用后台“重置消息同步进度”。

## 5. 下一步

1. 用户在后台实页确认“更多操作 → 重置消息同步进度”弹窗与高亮；**不要**在 sandbox 代替用户执行暂停或重置。
2. 正式环境按 `deploy/README.md` 清单核对变量；正式 PC、迁移、切流仍按专项授权。
3. 第二期：ONCE 相关审计项（响应校验、占位邮箱、ONCE 管理台、055 大表窗口等）另开任务单。
4. 仍待用户实测（沿用）：短编号页面验收、用户暂停/恢复实测、Telegram 关键词 `Telegram login code`。
5. 下一批功能（未做）：识别规则“试一试”、积分流水、测试账号标记（Q6）、管理员只读查看代理工作台（Q4）、批量重试与失败原因统计。

## 6. 上线前清单（还没做）

- 正式环境真实 PC → LP 新短信端到端测试（单独方案与授权）。
- 买家界面从未展示真实投递记录。
- Google `22000` 无真实样本；Telegram 规则还差 `Telegram login code`。
- 生产 Worker 范围策略：`agents` 的排除名单、暂停/恢复演练。
- 055 迁移：正式新库空表无锁窗口；已有大表重跑需另评估。
- 确认 GitHub 仓库私有。

## 7. 已定决定（不要重新讨论）

- **代理不需要买号。** 代理菜单不再提供“切换本站账号进入工作台”，不做账号绑定。
- **界面不再显示 UUID。** 订单新号 `LP` + `YYMMDD` + 当天 4 位流水；用户显示 `U` + 100001 起编号；代理端买家仍用 8 位短码。
- **Worker 范围：** 新代理自动接入（`agents` 模式，只拉 `AGENT`，永不拉 `SELF_SERVICE`）；管理员可手动暂停；暂停只停拉取不停刷新。
- **平台先做** Telegram、WhatsApp、Google 三个。
- **053 补投起点固定 `2026-11-10T04:07:23.515Z`**（052 应用时间），禁止改成滚动值。
- **投递「未识别」= `UNRECOGNIZED`**（同时匹配 UNMATCHED/AMBIGUOUS）。
- **收码规则：** 识别不到平台不投递记 UNMATCHED；代理看自己连接全部短信，买家互相隔离；第一期只做托管接码。
- **旧代理工作台已永久退役**；管理后台侧栏为 日常运营／店铺与商品／代理与连接／历史／技术。
- **号码到期（方案 B）：** PC 未返回到期时间按长期有效；取码台与库存共用状态。
- **在售平台口径：** 只显示本店已上架（`isActive && !adminHold`）。

## 8. 最容易踩的坑

- 不跑测试；只有 `npm run test:integration` 例外，且只能连 `_itest` 库。运行前 `unset NODE_ENV SITE_ID PRODUCT DATABASE_URL` 并显式提供 `TEST_DATABASE_ADMIN_URL`（127.0.0.1:5433 的 `/postgres`）；凭据在 `services/core/.local/pg-credentials.json`，不得写进文档或输出。
- 迁移只能用 `lp_v42_owner` 在 sandbox 执行；`--env-file` 不覆盖已导出变量，先 `unset DATABASE_URL`。
- **不改已有迁移。** 当前最大编号 055；新建前核对主目录与所有 worktree。
- `PC_WORKER_SCOPE=list` 且名单为空时**一条都不拉**；生产启动校验会直接拒绝这种配置。
- 暂停现在会撤销在途 poll claim；不要恢复旧行为。
- 只允许一个 LP Worker；重启前先检查 `proc://` 是否已有重复 worker。
- 正式环境启动校验已上线；本地 sandbox 是 development，不受 V1–V5 影响。
- 不连正式 PC，不打印凭据；oncetest 密码绝不能使用或输出。
- 不 commit、不 push、不建分支、不删已跟踪文件，除非用户明确授权。
- `src/vendor/**`、`public/**` 以及两个 lock 文件，一个字节都不能改。
