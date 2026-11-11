# 今日现场（新会话第一份读物）

> **更新：** 2026-11-11 · 管理后台打磨第 1 轮 A/B/C 批完成并提交（`c144151`）；LP API 已重启
> **用途：** 新会话 5 分钟内知道“现在在哪、下一步做什么、什么不能碰”，然后直接开工。
> **维护规则：** 本文件只保存**当前快照**，每次结束会话时**覆盖改写**，不追加历史。历史、证据和授权记录写进总执行文档 `lp-once-v41-master-plan.md` 的 10.3 节。本文与总文档冲突时，以总文档最新的 RUN 记录为准，并顺手修正本文。

---

## 1. 开工顺序

1. 读根目录 `AGENTS.md`（硬性规则）。涉及 LP 前端时再读 `apps/linepool-web/AGENTS.md`。
2. 读本文件。
3. 只在需要细节时，读总文档第 1–2 节（决定与边界）和 10.3 节中本文引用的 RUN。**不要从总文档第 11 节开工**：那一节是 11-07 到 11-09 的旧快照。
4. 根据用户本轮指令确认你的角色，然后从第 5 节“下一步”接着做。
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

## 4. 当前状态（截至 2026-11-11 管理后台 A/B/C 批之后）

### 4.1 Git

- 分支 `feature/lp-unified-shop`，未推送。
- 本轮提交：`c144151`（管理后台打磨 A/B/C 批，23 文件）。最近提交：`90a17f8`（docs）、`ae654b1`、`1dfecf9`（短编号）。回退点 tag `pre-maintenance-m1-20261110`（`13fa80d`）。备份 `D:/llinepool-backup/pre-m1-20261110`（含凭据，不得打印/上传/入库）。
- 工作区仅 `functions.ask` 未跟踪，永远不进提交；源码与文档无未提交改动。

### 4.2 已完成（本轮）

| 模块 | 状态 | 记录 |
|---|---|---|
| 管理后台打磨 A 批 A01–A07（订单一页通、投递失败、PC 连接、概览、店铺商品、旧商品隐藏） | 已提交 | RUN-20261111-commander-01 |
| 顺带：侧栏重组、A11/A13 部分/A14/A15/A16/A17 部分/A19/A25 | 已提交 | 同上 |
| 校验 | typecheck/build 过；upstream 117 / catalog 13；test:integration 24/24；假数据 16/16 | 同上 |
| 报告 | `output/reports/lp-admin-polish-1-a-20261111.md` | 同上 |
| 管理后台打磨 B/C 批（识别规则弹窗、未匹配说明、号码按平台汇总、手机订单卡片、Ctrl K 等） | 已提交 | RUN-20261111-commander-02 |
| B/C 校验 | typecheck/build 过；117/13；test:integration 24/24；假数据 B/C 16/16、A 回归 16/16 | 同上；报告 `lp-admin-polish-1-bc-20261111.md` |

### 4.3 运行现场（sandbox，real 模式）

- 私有 PostgreSQL 作为 OMP 服务 `lp-pg` 运行在 `127.0.0.1:5433`（不是 Windows 5432）。它若停止，集成测试和 API 都会报 `ECONNREFUSED`；先 `npm run db:start`（本会话用 `lp-pg` 服务保持存活）。
- LP API `lp-api4`：3010（`node scripts/run-runtime.mjs api`，`CORE_ENV_FILE=.local/pc-real-20261107-29068/lp-app.env`），health `ok/database ok/mode real`；`/api/admin/number-stats` 已注册。
- LP Worker `lp-worker3`：agents 模式，`Shop delivery sweep started since 2026-11-10T04:07:23.515Z` + `PC worker scope: agents; excluding 1 connection(s)`。
- 前端 5178 保持运行，未重启。
- 迁移台账最高 **055**；users 40（public_no 100001–100040，无空/重复）；orders 56，老订单号未变。
- 现存连接 4 条：oncetest/ext 30、xin/ext 5、xiaoming/ext 8、admin/ext 1（已排除）。
- 平台规则 3 条：Telegram `85474`、WhatsApp `29283`、Google `22000`。

### 4.4 本机工具（ovnfs / OMP）

- ovnfs v0.4.0 安装于 `C:\Users\27792\AppData\Local\Programs\ovnfs\ovnfs.exe`（安装器缺 `Get-FileHash`，改为手动下载并 SHA-256 校验）。
- 守护进程 `ovnfs serve --proto smb`，挂载 `O:`，状态目录 `C:\Users\27792\AppData\Local\ovnfs`。
- Windows 开发者模式已开启（`HKLM\...\AppModelUnlock\AllowDevelopmentWithoutDevLicense=1`），checkout 的私有 Git 目录可创建符号链接；回滚即删除该值。
- OMP 全局配置：`ovnfs.path` 指向上述 exe；`task.isolation.enabled=true`；`task.isolation.apply=false`（不自动合并）；`isolation.backend=auto`。
- 本机 OMP 子 Agent 模型额度 429（至 2026-11-12 11:43 +08），期间不能真正并行派发子 Agent；ovnfs checkout 仍可手动并行。

## 5. 下一步

1. **LP API 已重启**：`lp-api4` 已加载 A/B/C 的新数字和新接口（概览计数、订单短信、连接代理名、审计对象名、`number-stats`、平台店铺在售计数）；重启后只读看一遍即可。
2. **待用户决定**：`apps/linepool-web/vite.config.ts` 页面登录检查相关两项——代理访问 `/admin` 被送登录页（代理 Cookie 只在 `/api` 路径）、API 不通时显示 503 页。属认证范围，需单独授权。
3. **提交**：`c144151`；文件清单见两份报告第 4 节。
4. 仍待用户实测（沿用）：短编号页面验收、用户暂停/恢复实测、Telegram 关键词 `Telegram login code`（现在可在“平台与识别规则 → Telegram → 识别规则”里加）。
5. 下一批功能（未做）：识别规则“试一试”、积分流水、测试账号标记（Q6）、管理员只读查看代理工作台（Q4）、批量重试与失败原因统计、操作记录看改动前后；代理端：批量调价、按买家查看订单、反馈给平台、通知/声音。

## 6. 上线前清单（还没做）

- 正式环境真实 PC → LP 新短信端到端测试（单独方案与授权）。
- 买家界面从未展示真实投递记录。
- Google `22000` 无真实样本；Telegram 规则还差 `Telegram login code`。
- 正式环境 Worker 白名单/范围策略：`agents` 是否需要生产级排除名单。
- `provider_message_receipts (connection_id, ingested_at)` 索引，数据量大了再评估。
- 确认 GitHub 仓库私有。

## 7. 已定决定（不要重新讨论）

- **代理不需要买号。** 代理菜单不再提供“切换本站账号进入工作台”，不做账号绑定，也不给代理做用户工作台；保留后台给 PC 管理员的切换入口。
- **界面不再显示 UUID。** 订单新号 `LP` + `YYMMDD` + 当天 4 位流水（仅新订单，老订单保留原号）；用户显示 `U` + 100001 起的编号；代理显示 `PinClode 用户名 · 代理 #<PC 账号编号>`；代理端买家仍用 8 位短码。数据库主键/外键仍用 UUID。
- **Worker 范围：** 新代理自动接入（`agents` 模式，只拉 `AGENT`，永不拉 `SELF_SERVICE`）；管理员可手动暂停；暂停只停拉取不停刷新。
- **平台先做** Telegram、WhatsApp、Google 三个。
- **053 补投起点固定 `2026-11-10T04:07:23.515Z`**（052 应用时间），禁止改成滚动值。
- **投递「未识别」= `UNRECOGNIZED`**（同时匹配 UNMATCHED/AMBIGUOUS），前端只有一个 chip。
- **轮询：** 总览/订单 30 秒，投递记录 60 秒。
- **收码规则：** 识别不到平台不投递记 UNMATCHED；代理看自己连接全部短信，买家互相隔离；第一期只做托管接码；规则由管理员配置；提取不到验证码也照样投递。
- **售后 D1–D6：** 买家只显示 8 位加盐哈希；不显示销售额合计；库存 ≤3 告警；只读、不做手动补投；已停用店铺仍可见。
- **旧代理工作台已永久退役**，不要恢复。
- **管理后台（2026-11-11 用户确认 Q1–Q6）：** 侧栏为 日常运营（含“收信与投递”）／店铺与商品／代理与连接／历史（折叠）／技术（折叠），Webhook 不进侧栏；投递失败“重试”要先确认、不要求填原因；全站旧商品默认隐藏（`?legacy=1` 可见）；管理员只读查看代理工作台、测试账号标记放到下一批。
- **号码到期（方案 B）：** PC 没返回到期时间的号码按长期有效处理，统一显示「长期（PC 未设到期）」；不再单列「期限待确认」，不当风险。取码台与号码库存共用同一套状态与计数。
- **「在售平台」口径：** 只显示本店已上架（`isActive && !adminHold`）的平台；PC 可卖但本店未上架的平台只在悬停提示里灰着列出。

## 8. 最容易踩的坑

- 不跑测试；只有 `npm run test:integration` 例外，且只能连 `_itest` 库。运行前必须 `unset NODE_ENV SITE_ID PRODUCT DATABASE_URL` 并显式提供 `TEST_DATABASE_ADMIN_URL`（127.0.0.1:5433 的 `/postgres`）；凭据在 `services/core/.local/pg-credentials.json`，不得写进文档或输出。
- 迁移只能用 `lp_v42_owner` 在 sandbox 执行：`node --env-file=.local/r5-20261106-16872/lp-owner.env dist/core/scripts/migrate.js`。注意 `--env-file` 不覆盖已导出变量，先 `unset DATABASE_URL`。
- **不改已有迁移。** 当前最大编号 055；新建前核对主目录与所有 worktree。
- 5433 是私有集群，不是 Windows 5432 服务；`lp-pg` 服务停了就重启。`pg_ctl` 由普通 shell 启动可能随命令结束被回收。
- 旧 `lp-api`/`lp-worker` 是 tsc-watch 进程树；只 kill 服务 PID 会留下子进程占用 3010。重启时先 `taskkill /PID <tsc-watch> /T /F`，再用 `lp-api3`/`lp-worker3` 的方式启动。
- ovnfs checkout 用 `O:\<name>`；`ovnfs new` 必须在源目录执行，不要进入 checkout 再 new。合并前先 `ovnfs diff`/`--dry-run`；不 `rm` 别人的 checkout。
- OMP 已开启 `task.isolation.enabled` 且 `apply=false`：隔离子 Agent 的改动默认不自动进主工作区，需 Commander 审阅后再应用。
- `PC_WORKER_SCOPE=list` 且名单为空时**一条都不拉**（新行为）；不要再假设“空名单=全部”。
- 不连正式 PC，不打印凭据。oncetest 的密码绝不能使用或输出。
- 不 commit、不 push、不建分支、不删已跟踪文件，除非用户明确授权。
- `src/vendor/**`、`public/**` 以及两个 lock 文件，一个字节都不能改。
