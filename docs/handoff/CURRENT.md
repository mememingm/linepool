# 今日现场（新会话第一份读物）

> **更新：** 2026-11-11 · 前端会话（打磨第 1 轮：号码选择器 / 焦点样式 / 搜索面板）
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

## 4. 当前状态（截至 2026-11-11）

### 4.1 Git

- 分支 `feature/lp-unified-shop`，未推送本轮提交。
- 本轮提交：`724ebf7 feat(lp): auto-onboard agent PC connections with admin pause`、`e16aac8 feat(lp): show polling pause in admin and agent console`，文档随本提交。
- 之前提交：`b54c4ff`（售后接口）、`656d5c9`（新工作台 + 删旧页）、`1fc6041`（短信结果 + 收码异常）、`bf63f03`（每日订单数）、`99c015b` + `4deb382` + `95070d8`（B2/B4/B7 后端字段、时区、商品销量）、`0e87055`（注释）。
- 回退点：tag `pre-maintenance-m1-20261110`（`13fa80d`）。备份 `D:/llinepool-backup/pre-m1-20261110`（含凭据，不得打印/上传/入库）。
- 工作区有**前端会话未提交**的改动，不要回滚，等用户授权提交（`3599a50` 之后）：
  - B2/B3/B4/B7（RUN-claude-01）：`pages/Overview.tsx`、`pages/Inventory.tsx`、`pages/Shop.tsx`、`console.css`；其中 i18n 部分已被 `e16aac8` 一并提交。
  - 打磨第 1 轮（RUN-claude-02）：新增 `agent/console/Picker.tsx`、`agent/console/NumberPicker.tsx`；改 `ConsoleShell.tsx`、`pages/Messages.tsx`、`pages/Sales.tsx`、`pages/Shop.tsx`、`console.css`、`i18n/pc-console-messages.ts`。
- `functions.ask` 永远不进提交。

### 4.2 已完成（本轮）

| 模块 | 状态 | 记录 |
|---|---|---|
| 迁移 054 暂停字段 | 已应用（仅 054） | RUN-33776-07 |
| `PC_WORKER_SCOPE=list\|agents`、排除名单 | 已提交；**尚未切换**，当前仍是 `list` | RUN-33776-07 |
| Worker 共用范围谓词（4 条维护 + 刷新候选 + 拉取候选 + 快照恢复） | 已提交 | RUN-33776-07 |
| 暂停只停拉取、刷新照跑 | 已提交，W4 覆盖 | RUN-33776-07 |
| 管理端 pause/resume + 审计 | 已提交，W6 覆盖 | RUN-33776-07 |
| 管理页暂停/恢复 + 原因弹窗；代理页暂停提示；`POLLING_PAUSED` 告警 | 已提交 | RUN-33776-07 |
| 集成测试 W1–W6 | 17/17 通过 | RUN-33776-07 |
| 校验 | typecheck/build 过；upstream 117 / catalog 13 未变 | RUN-33776-07 |
| B2/B3/B4/B7 前端 | 完成，**未提交** | RUN-claude-01 |
| 打磨第 1 轮：可搜索号码选择器（桌面 Popover / 手机底部 Sheet，最多 50 行）、平台选择器、焦点样式统一、Ctrl K 面板 | 完成，**未提交**；1000 号码/60 平台假数据验收通过；报告 `output/reports/lp-console-polish-1-20261111.md` | RUN-claude-02 |

### 4.3 运行现场（sandbox，real 模式）

- LP API 3010、Worker、前端 5178 由用户启动；本单已按授权各重启 Worker 与 API 一次（14:23），前端未动。
- **Worker 已是 `agents` 模式**（2026-11-11 14:23 重启）：日志 `Shop delivery sweep started since 2026-11-10T04:07:23.515Z` + `PC worker scope: agents; excluding 1 connection(s)`。
- 两条旧 mock AGENT 连接（`61cbcfad`、`88c3433c`）已按用户指示删除：连同 4 条事件/4 条收据/4 个号码/2 个项目/2 条连接，单事务完成。
- 现存连接 4 条：oncetest/ext 30（3 个号码）、xin/ext 5（**630 个号码**）、xiaoming/ext 8（120 个号码）、admin/ext 1（已排除，`last_synced_at` 停在 10:56:41）。
- 切换后首轮同步：oncetest 14:23:47、xin 14:24:00、xiaoming 14:24:19（同一轮按 id 顺序串行；xin 的 630 个号码此前已同步，本轮是增量短信轮询，无快照任务行可计时）。
- 投递 0、尝试 0，补投无回放。
- 053 补投已开启，起点固定 `2026-11-10T04:07:23.515Z`（写在 `services/core/.local/pc-real-20261107-29068/lp-app.env`）。
- 平台规则 3 条：Telegram `85474`、WhatsApp `29283`、Google `22000`。

## 5. 下一步

1. **用户暂停/恢复实测**：后台暂停 xin → `last_synced_at` 停止前进、令牌仍刷新、代理端显示“平台已暂停同步”→ 恢复后 1 分钟内重新同步。
2. **Telegram 关键词**：用户在管理后台把 `Telegram login code` 加进 Telegram 规则（发送方 85474、长度 5 不变）；之后只读核对规则行与审计，并用回放脚本验证 `Telegram login code: 12345` 识别为 Telegram。
3. **前端改动待确认与提交**：B2/B3/B4/B7 与打磨第 1 轮均已完成未提交。用户刷新 `/agent/messages`（号码选择器）、`/agent/sales`（平台选择器）、`/agent/products` 新增商品弹窗、Ctrl K 面板确认后授权提交。
   - 已知遗留（不在打磨第 1 轮范围）：短信列表某条带“已投递”标签时，“标为已读”按钮会掉到下一行（`.lp-console-msg` 列数不够），已并入打磨第 2 轮 C 批 D25。
4. **打磨第 2 轮任务单已写好**：`D:/lp-console-polish-2-task.md`，依据仅为 `output/reports/lp-console-dogfood-20261111-b.md`；按 A/B/C 三次交付，执行前等用户指定会话。
5. 总文档 10.3 追加后续 RUN；会话结束前覆盖改写本文件。

## 6. 上线前清单（还没做）

- 正式环境真实 PC → LP 新短信端到端测试（单独方案与授权）。
- 买家界面从未展示真实投递记录。
- Google `22000` 无真实样本；Telegram 规则还差 `Telegram login code`。
- 正式环境 Worker 白名单/范围策略：`agents` 是否需要生产级排除名单。
- `provider_message_receipts (connection_id, ingested_at)` 索引，数据量大了再评估。
- 确认 GitHub 仓库私有。

## 7. 已定决定（不要重新讨论）

- **Worker 范围：** 新代理自动接入（`agents` 模式，只拉 `AGENT`，永不拉 `SELF_SERVICE`）；管理员可手动暂停；暂停只停拉取不停刷新。
- **平台先做** Telegram、WhatsApp、Google 三个。
- **053 补投起点固定 `2026-11-10T04:07:23.515Z`**（052 应用时间），禁止改成滚动值。
- **投递「未识别」= `UNRECOGNIZED`**（同时匹配 UNMATCHED/AMBIGUOUS），前端只有一个 chip。
- **轮询：** 总览/订单 30 秒，投递记录 60 秒。
- **收码规则：** 识别不到平台不投递记 UNMATCHED；代理看自己连接全部短信，买家互相隔离；第一期只做托管接码；规则由管理员配置；提取不到验证码也照样投递。
- **售后 D1–D6：** 买家只显示 8 位加盐哈希；不显示销售额合计；库存 ≤3 告警；只读、不做手动补投；已停用店铺仍可见。
- **旧代理工作台已永久退役**，不要恢复。
- **号码到期（方案 B）：** PC 没返回到期时间的号码按长期有效处理，统一显示「长期（PC 未设到期）」；不再单列「期限待确认」，不当风险。取码台与号码库存共用同一套状态与计数。
- **「在售平台」口径：** 只显示本店已上架（`isActive && !adminHold`）的平台；PC 可卖但本店未上架的平台只在悬停提示里灰着列出。

## 8. 最容易踩的坑

- 不跑测试；只有 `npm run test:integration` 例外，且只能连 `_itest` 库。运行前必须 `unset NODE_ENV SITE_ID PRODUCT DATABASE_URL` 并显式提供 `TEST_DATABASE_ADMIN_URL`（127.0.0.1:5433 的 `/postgres`）；凭据在 `services/core/.local/pg-credentials.json`，不得写进文档或输出。
- 迁移只能用 `lp_v42_owner` 在 sandbox 执行：`node --env-file=.local/r5-20261106-16872/lp-owner.env dist/core/scripts/migrate.js`。注意 `--env-file` 不覆盖已导出变量，先 `unset DATABASE_URL`。
- **不改已有迁移。** 当前最大编号 054；新建前核对主目录与所有 worktree。
- `PC_WORKER_SCOPE=list` 且名单为空时**一条都不拉**（新行为），日志会警告；不要再假设“空名单=全部”。
- 暂停字段、范围与白名单都不要用 SQL 手工改生产数据；走管理端接口以便写审计。
- 不连正式 PC，不打印凭据。oncetest 的密码绝不能使用或输出。
- 不 commit、不 push、不建分支、不删已跟踪文件，除非用户明确授权。
- `src/vendor/**`、`public/**` 以及两个 lock 文件，一个字节都不能改。
