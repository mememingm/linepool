# 任务单：第一期收尾整理（删死代码、归档文档、整理上线清单）

**下达：** 2026-11-12，指挥会话
**分支：** `feature/lp-unified-shop`
**基线：** `58bd064`（审计修复第 2 单之后）
**开工前读：** 根目录 `AGENTS.md`、`apps/linepool-web/AGENTS.md`、`docs/handoff/CURRENT.md`，以及审计报告 `D:/llinepool-audit-20261111/final/06-refactoring-priorities.md` 末尾的"可以安全删除的候选"一节

## 用户已定

1. 第一期只上 LP。ONCE 的清理放到第二期，本单**不动 ONCE**。
2. mock、sandbox、seed 以及集成测试**全部保留**。
3. 管理后台暂时搁置，本单**不做任何界面改动**。
4. 本单**不改业务行为**：只删除确认没有引用的代码、整理文档。

## 授权范围

| 允许 | 不允许 |
|---|---|
| **删除第 1 节清单里的已跟踪文件**（用户派发本单即视为授权）。清单以外的文件一个都不删 | 删除清单以外的文件，包括 Knip 报出、但不在清单里的 |
| 用 `git mv` 把第 2 节列出的旧交接文档移到 `docs/handoff/archive/` | 改 `src/vendor/**`、`public/**`、两个 lock 文件、`package.json`；增删依赖 |
| 把 D 盘根目录下的任务单**复制**进仓库归档（原文件不动，由用户自己删除） | 动 `apps/once-web/**`、`services/once-api-legacy/**`、`output/`、`tmp/`、`deploy/` 已有的内容 |
| 运行 `typecheck:all`、`build:all`、两项 upstream 校验、`npm run test:integration` | 运行其他测试、push、执行迁移、重启服务 |
| 完成后分 3 个提交（见第 5 节） | 修改 `functions.ask` |

遇到冲突或超出范围的情况，先停下来汇报。

---

## 1. 删除死代码（只删这些）

每一项都要在动手前重新 grep 一遍，包括 `lazy(`、`import.meta.glob`、路由表和字符串路径。**只要还有任何引用，就跳过这一项并在报告里说明。**

| # | 对象 | 说明 |
|---|---|---|
| D1 | `apps/linepool-web/src/linepool/workspace-reference/NumberServices.tsx` 和同名 `.css` | 审计 Knip 报为无引用。续费和用量弹窗不在第一期范围内 |
| D2 | `apps/linepool-web/src/linepool/agent/navigation.ts` 里的未用导出：`agentMenu`、`agentAllowedPages`、`parseAgentPath`、`canonicalAgentPath`、`subagentHref`，以及只被它们使用的类型和常量 | **保留** `isAgentPath`、`agentHref`、`pcAgentPages`、`pcAgentMenu` 等仍在使用的导出。删完后，这个文件里不能再留下未使用的导出 |
| D3 | 第 2 轮打磨和短编号之后**新出现的**未引用文件 | 在审计目录以外的临时目录里，按审计时的配置（`D:/llinepool-audit-20261111/knip.audit.json`）重跑一次 Knip，范围只限 `apps/linepool-web/src/linepool/**` 和 `services/core/src/**`。**只列出结果，不删除**，写进报告，由指挥决定 |

**明确保留，不要删：**
- `welcome/WelcomePage.tsx`、`workspace-reference/WorkspaceAccess.tsx`：`docs/login-replacement-handoff.md:104-105` 写明要保留；
- `welcome/reference/authkit-home-motion.ts`：随 WelcomePage 一起保留；
- `workspace/upstream/slide-arrow-button.tsx`：上游组件，带 `SOURCE.md` 和 `LICENSE.md`，按规定保留；
- `ascii-sharks/**`：路由里还在使用；
- 所有 `mock-*`、`sandbox*`、`seed*`、`SandboxTools.tsx`、`scripts/itest/**`；
- 冻结的旧功能：`agent-inventory*.ts`、`holding-batch*`、`AgentAdminShell.tsx`、`SettlementOrderDrawer.tsx`、`legacy-shared.tsx`、`subagent-shared.tsx`。

## 2. 文档归档

### 2.1 仓库内的旧交接文档

- 把下面几个文件用 `git mv` 移到 `docs/handoff/archive/`：
  - `docs/handoff/next-session-handoff.md`
  - `docs/handoff/v42-market-research-prompt-20261107.md`
  - `docs/handoff/v42-next-agent-handoff-20261107.md`
  - `docs/handoff/v42-r5-summary-and-handoff.md`
  - `docs/handoff/v42-status-summary-20261107.md`
- 移动前先 grep 全仓库，看有没有地方引用这些路径，包括 `AGENTS.md`、`CURRENT.md`、总文档和 README。有引用就同步改成新路径。
- 以下文件**留在原位**：`CURRENT.md`、`lp-once-v41-master-plan.md`、`lp-once-unification-plan.md`、`unified-core-database-proposal.md`、`lp-agent-*`。
- 在 `docs/handoff/archive/README.md` 里写一句：这里是历史文档，不作为执行依据。

### 2.2 D 盘根目录的任务单

- 把 `D:\` 根目录下所有 `lp-*.md`（目前约 22 个，以实际为准）**复制**到 `docs/handoff/archive/briefs-2026-11/`，保留原文件名。
- 复制前逐个扫描有没有敏感信息，包括 token、密码、密钥、Cookie、真实手机号和邮箱。**发现敏感信息的文件不要复制**，在报告里列出文件名和原因，不要写出内容。
- 在 `briefs-2026-11/README.md` 里放一张索引表，每行一个任务单，列出：文件名、一句话说明、对应的提交哈希（从 `git log` 里找；找不到就写"未执行或未找到"）。
- D 盘根目录的原文件**不动**，在报告里提醒用户可以自行删除。

### 2.3 总文档

- `docs/handoff/lp-once-v41-master-plan.md` 已有 1400 多行，**本单不重写**，只做两件事：
  1. 在最前面加一节"第一期状态（2026-11-12）"，不超过 30 行，写清楚：
     - 已经完成的事项，每项附提交哈希；
     - 第 3 节的上线前清单；
     - 第二期的范围。
  2. 在第 11 节的标题下加一行："此节为 11-07～11-09 的历史快照，现状以 `CURRENT.md` 为准"。

## 3. 上线前清单（写进 `CURRENT.md` 和总文档，**本单只记录，不执行**）

| # | 事项 | 现状 |
|---|---|---|
| L1 | 正式环境部署方案：服务器、域名、HTTPS、正式 PC 应用 | 未开始，需要用户另行授权 |
| L2 | 正式库按 `deploy/README.md` 的检查清单配置，`SHOP_DELIVERY_SWEEP_SINCE` 取正式库应用 052 的时间 | 清单已有 |
| L3 | 用真实短信走一遍完整流程：代理开店 → 买家下单 → 发送验证码 → 买家页面收到 | 按决定在上线时做 |
| L4 | 收集 Google（22000）真实短信样本，核对识别规则 | 未做 |
| L5 | 补索引：`provider_message_receipts (connection_id, ingested_at)`、052 和 053 按实际过滤列建索引（对应 P3-7）。这一项需要新建迁移，**另开任务单** | 未做 |
| L6 | 买家端界面能看到一条真实投递 | 随 L3 一起验证 |
| L7 | 确认 GitHub 仓库是私有的 | 由用户确认 |

另外，把第二期的范围写成一段：
- 一次性接码、ONCE、更多平台；
- 审计报告中标为【第二期前】的项：投递识别加强、补测试、拆 AdminShell 和 agent-inventory、清理依赖、清理 ONCE 死代码；
- 管理后台改版、买家工作台改版。

## 4. 验收

- `typecheck:all`、`build:all` 通过；upstream 117 / catalog 13 未变；`test:integration` 全部通过，没有残留的 `_itest` 库。
- `git status` 中只有本单涉及的改动，加上原来就有的 `?? functions.ask`。
- 前端打包后**不应**有任何页面变化。抽查 `/app`、`/agent`、`/admin` 这三个入口，确认能正常加载即可，不做写操作。前端由用户启动，不要自己重启服务。

## 5. 提交

1. `chore(lp): remove unreferenced workspace and agent navigation code`：第 1 节；
2. `docs: archive historical handoffs and 2026-11 briefs`：第 2.1 节和第 2.2 节；
3. `docs: phase 1 status and launch checklist`：第 2.3 节、第 3 节，以及 `CURRENT.md` 的覆盖改写。

## 6. 汇报

1. 已删除的文件和导出清单，以及每一项删除前 grep 的结果摘要；
2. D3 新跑出的 Knip 候选清单（只列，不删）；
3. 归档清单：移动了哪些文件、复制了哪些任务单，**因含敏感信息而跳过**的有哪些；
4. 构建、校验和测试的输出；
5. 提交哈希；
6. 收尾：在总文档 10.3 追加 RUN 记录。`CURRENT.md` 要覆盖改写，写明：第一期代码已经收尾，下一步是上线准备（L1～L7），管理后台和买家工作台的改版放到第二期。
