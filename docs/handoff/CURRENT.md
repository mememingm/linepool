# 今日现场（新会话第一份读物）

> **更新：** 2026-11-11 · 指挥会话
> **用途：** 新会话 5 分钟内知道“现在在哪、下一步做什么、什么不能碰”，然后直接开工。
> **维护规则：** 本文件只保存**当前快照**，每次结束会话时**覆盖改写**，不追加历史。历史、证据和授权记录写进总执行文档 `lp-once-v41-master-plan.md` 的 10.3 节。本文与总文档冲突时，以总文档最新的 RUN 记录为准，并顺手修正本文。

---

## 1. 开工顺序

1. 读根目录 `AGENTS.md`（硬性规则）。涉及 LP 前端时再读 `apps/linepool-web/AGENTS.md`。
2. 读本文件。
3. 只在需要细节时，读总文档第 1–2 节（决定与边界）和 10.3 节中本文引用的 RUN。**不要从总文档第 11 节开工**：那一节是 11-07 到 11-09 的旧快照。
4. 根据用户本轮指令确认你的角色（见第 2 节），然后从第 5 节“下一步”接着做。
5. 结束前：在总文档 10.3 追加 RUN 记录，更新第 9 节进度表，**覆盖改写本文件**。

## 2. 角色分工

| 角色 | 谁 | 做什么 |
|---|---|---|
| 指挥 | Claude 指挥会话 | 只做规划、写任务单、复核报告；除非用户明确要求，不跑命令、不改代码 |
| 执行 | `llinepool-<编号>` 会话（如 24056、48480） | 按任务单实施，报告写在 `output/reports/`，记录写进总文档 10.3 |
| 页面 | `cc-<编号>` 会话 | 代理工作台的视觉与前端接入 |

- 任务单放在 `D:/lp-*.md`（仓库外）或 `docs/handoff/*.md`。
- 报告放在 `output/reports/*.md`（这个目录被 Git 忽略）。

## 3. 架构一句话

- 一套代码（`services/core` NestJS + `packages/contracts`），LP 与 ONCE 两站独立部署、独立数据库。
- **LP：** 前端 5178，API 3010，库 `127.0.0.1:5433/linepool_v42_sandbox`。同一个号码可以按平台卖给多个买家。
- **ONCE：** 前端 5174，API 3011，没有 Worker。按整号独占出租；当前不在开发范围。
- **统一代理模型：** 每个 PC 账号都是一个代理，用自己的 PC 连接拉取自己的号码和短信。官方店铺就是 oncetest。各店给自己的商品定价。
- **收码路径：**
  1. PC 收到短信；
  2. LP Worker 用该代理自己的凭证拉取，前提是连接在白名单 `PC_WORKER_CONNECTION_IDS` 中；
  3. 写入 `provider_message_receipts`；
  4. 如果连接属于启用中的店铺，再识别平台（先看发送方，再看关键词）；
  5. 投给托管期内的买家，结果写入 052 `shop_message_deliveries`；
  6. 投递失败写入 053 `shop_delivery_attempts`，Worker 每 60 秒补投一次。

## 4. 当前状态（截至 2026-11-11）

### 4.1 Git

- 分支 `feature/lp-unified-shop`，已推送到 `origin`。
- 最新提交：`b54c4ff`、`656d5c9`、`1fc6041`、`bf63f03`、`99c015b`、`4deb382`、`95070d8`（售后接口 / 工作台+删旧页 / 短信结果+收码异常 / 每日订单数 / 号码平台与即将结束 / 商品 30 天销量 / 时区固化+销量合并），文档随本提交入库。
- 回退点：tag `pre-maintenance-m1-20261110`（指向 `13fa80d`）。
- 备份目录：`D:/llinepool-backup/pre-m1-20261110`。里面含凭据，不得打印、上传或加入 Git。
- 工作区只剩未跟踪的 `functions.ask`（永不提交）；没有其他未提交改动。
- 本轮校验（2026-11-11）：`typecheck:all`、`build:all` 通过；`verify:upstream` 117 未变、`verify:catalog-upstream` 13 未变；`test:integration` 11/11 通过（`UNRECOGNIZED`、`RECEIVING_EXCEPTION`、短信 outcome、30 天订单序列、商品销量各一条），使用一次性 `_itest` 库并已删除。sandbox `SHOW timezone` = `Asia/Shanghai`，切日已改为 SQL 显式指定该时区。
- 历史说明：RUN-48480-04 曾删除 `AgentSidebar`/`AgentTopbar`/`pc/OverviewPage`，cc-12 第五轮用 `git restore` 恢复它们以修补排版，所以"文件仍在磁盘"是两轮操作叠加，不是记录写错。本轮已随工作台切换把它们连同 `PricingPage` 等 7 个 `pc/*` 页面一并删除。

### 4.2 已完成

| 模块 | 状态 | 记录 |
|---|---|---|
| 店铺自定价、下单与分配 | 已在 sandbox 实页验收 | RUN-24056-05~07 |
| 收码第一期（托管接码，052） | 已提交，回放验收通过 | RUN-24056-10~13 |
| 投递失败补投（053，7 天回看） | 已提交 | RUN-48480-01 |
| 维护 M1（清理、默认拒绝、超时、集成测试） | 已提交 | RUN-48480-02 |
| 代理售后只读接口（4 个） | 已提交（`b54c4ff`）；集成测试 7/7 | RUN-48480-03、RUN-33776-02 |
| 新代理工作台 `/agent` | 已提交（`656d5c9`）；8 页全部走 console，旧 7 页已删；**用户尚未在浏览器确认** | RUN-48480-04、cc-12、RUN-33776-02 |
| 投递「未识别」筛选含 `AMBIGUOUS` | 已提交（`UNRECOGNIZED` 过滤 + 集成用例） | RUN-33776-02 |
| B5 订单「收码异常」筛选、B6 短信带投递结果 | 已提交（`1fc6041`）；两条集成用例 | RUN-33776-03 |
| B1 总览订单趋势改后端聚合 | 已提交（`bf63f03`）；overview 返回 30 天填充序列，前端不再抽样最近 100 单 | RUN-33776-04 |
| B2/B4/B7 后端字段 | 已提交（`99c015b`、`4deb382`、`95070d8`）：`numbers[].platforms`、`endingSoon`、`products[].sales30d`；切日显式 `Asia/Shanghai`。前端施工单 `docs/handoff/lp-agent-console-frontend-b2-b3-b7.md` | RUN-33776-05/06 |

### 4.3 运行现场（sandbox，real 模式）

- LP API、Worker、前端由用户启动；需要重启时先问用户。
- Worker 白名单有三个连接（2026-11-11 按库内 ext id 核准）：xiaoming/ext 8 `eecdf69c-0df4-4ded-9973-196334ff1a43`、oncetest/ext 30 `38f0e250-123b-4ed6-817b-b632d3663d53`、xin/ext 5 `494823db-8ea8-483b-8dd7-fa5ed8f075e7`。
  - `PC_WORKER_CONNECTION_IDS` **不在任何 env 文件里**，缺省空数组等于"全部连接"。2026-11-11 未传白名单启动时它多拉了 admin/ext 1 `028ee57c-9536-4fae-9687-49721d883b6c`，与 RUN-37504"不扩大到原 admin 连接"冲突。启动 Worker 必须显式传三个 id。
- 平台规则 3 条：Telegram `85474`、WhatsApp `29283`、Google `22000`。
- 投递记录 0 条，尝试记录 0 条：还没有真实的新短信走完整条链路。
- **053 补投扫描已恢复开启**：`SHOP_DELIVERY_SWEEP_SINCE="2026-11-10T04:07:23.515Z"` 已写入 Worker 持久配置 `services/core/.local/pc-real-20261107-29068/lp-app.env`（该文件被 Git 忽略），Worker 启动日志为 `Shop delivery sweep started since 2026-11-10T04:07:23.515Z`。
  - 起点口径 = **052 的应用时间**，目的是不让 052 之前的历史短信被补投给现在的买家；不要改成"7 天前"这类滚动值，否则新开店铺后可能回放旧短信。
  - 以前这个变量只在启动命令里临时传，重启即丢、补投静默停止；现在它跟着配置文件走。
  - 开启时实测候选 0（MISSED 0、RETRYING 0；oncetest 近 7 天收据 0），未产生任何补投写入。

## 5. 下一步（按优先级）

1. **用户确认新工作台（唯一的人工验收）**：用 oncetest 登录 `/agent`，逐页查看总览、订单与售后、投递记录、号码库存、店铺商品、短信取码、PC 连接、代理设置，桌面与 390px 各看一遍。不满意处写成修改单再改。
2. **提交已完成**：`b54c4ff`（售后后端）、`656d5c9`（工作台前端 + 删除旧页 + 登录入口）、文档三笔在本轮收尾；同分支，未另开分支。校验见 4.1。
3. **旧文件已删除**：`pc/` 下 7 个页面（Overview/Inventory/ShopProducts/Messages/Pricing/Settings/Connection）、`AgentSidebar.tsx`、`AgentTopbar.tsx`、`agent-center.css`，以及 `legacy-shared.tsx` 里失去引用的 `AgentChartPanel`/`Filter`/metric 辅助。保留仍在使用的 `pc/shared.tsx`、`pc-components.tsx`、`pc.css`、`legacy-shared.tsx`（`money`、`exportCsv`）。
4. **工作台后续**：
   - 已完成：投递 `UNRECOGNIZED`、B5、B6、B1、B2/B4/B7 的后端字段；
   - 前端施工单：`docs/handoff/lp-agent-console-frontend-b2-b3-b7.md`（B3 纯前端；B2 读 `numbers[].platforms`；B4 读 `products[].sales30d`；B7 读 `endingSoon`）；
   - 切日已显式 `Asia/Shanghai`，前端不需要时区换算；
   - 轮询定案：总览/订单 30s、投递记录 60s。
5. **待核实（已排查，无产物）**：RUN-48480-04 自述"无头 Chromium + oncetest 会话"验收过 `/agent`。2026-11-11 排查：`output/playwright/` 最新产物是 10-27，`.playwright-cli/` 最新是 10-28，全仓没有任何脚本引用 `/agent/sales`、`/agent/deliveries` 或 `ConsoleShell`；报告自述截图已删。结论：无脚本、无日志、无 profile，**该次检查不可复现**，会话与凭据来源只能由用户说明。新工作台的实际验收仍以用户本轮浏览器为准。

## 6. 上线前清单（还没做，不要当成已完成）

- 真实 PC 到 LP 的新短信端到端测试。在正式环境做，需要单独的方案和授权。
- 买家界面从未展示过真实的投递记录。
- Google `22000` 还没有真实样本验证。
- Telegram 缺少关键词 "Telegram login code"。规则中的前缀没有结尾空格，这一点只影响以后的一次性接码。
- 正式环境的 Worker 白名单怎么管理（新代理自动加入还是人工审批），需要用户决定。
- `provider_message_receipts (connection_id, ingested_at)` 的索引，等数据量大了再评估。
- 确认 GitHub 仓库是私有的。

## 7. 已定决定（不要重新讨论）

- **收码规则：**
  - 识别不到平台的短信不投递，记为 UNMATCHED 供复核；
  - 代理看得到自己连接的全部短信，买家之间互相隔离；
  - 第一期只做托管接码，一次性接码放到以后；
  - 平台规则由管理员配置，发送方白名单只放平台专用号码；
  - 即使提取不到验证码也照样投递（方案 A）；
  - 已有结果的短信，规则补录后不重新识别，这一项另行立项。
- **售后 D1–D6：**
  - D1：买家只显示 8 位加盐哈希；
  - D2：不显示销售额合计；
  - D3：库存 ≤3 时告警；
  - D4：只读，不做手动补投；
  - D5：已停用的店铺仍然可见。
- **旧代理工作台已永久退役**，不要恢复。
- **053 补投起点固定为 `2026-11-10T04:07:23.515Z`**（052 的应用时间），写进持久配置；不要改成滚动的"7 天前"，否则新开店铺时会回放 052 之前的历史短信。
- **投递「未识别」= `UNRECOGNIZED`**：后端同时匹配 `UNMATCHED` 与 `AMBIGUOUS`，前端只有一个 chip。不要用 `outcome=UNMATCHED` 顺带匹配另一种含义。
- **轮询**：总览与订单 30 秒，投递记录 60 秒。

## 8. 最容易踩的坑

- 不跑测试；只有 `npm run test:integration` 例外，而且它只能连 `_itest` 库。运行时必须显式提供 `TEST_DATABASE_ADMIN_URL`（本地 127.0.0.1:5433 的 `/postgres`）；凭据在 `services/core/.local/pg-credentials.json`，禁止把连接串写进文档、提交或输出。
- **不改已有迁移。** 当前最大编号是 053；新建编号前，先核对主目录和所有 worktree（`git worktree list`）。
- 不连正式 PC，不打印凭据。oncetest 的密码绝不能使用或输出。
- 不 commit、不 push、不建分支、不删已跟踪的文件，除非用户在本轮明确授权。
- `src/vendor/**`、`public/**` 以及两个 lock 文件，一个字节都不能改。
