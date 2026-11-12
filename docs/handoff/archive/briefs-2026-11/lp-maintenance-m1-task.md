# 任务单：代码维护 M1（清理 + 安全网 + 最小集成测试）

**下达：** 2026-11-10，指挥会话｜**依据：** `D:/llinepool-audit/audit-reports/final/07-final-audit-report.md`
**基线：** `feature/lp-unified-shop` @ `13fa80d`（工作区仅剩未跟踪的 `functions.ask`）
**远程备份：** `origin/feature/lp-unified-shop` @ `b1a9b5c`（执行后）；基线 tag `pre-maintenance-m1-20261110` @ `13fa80d`。
**执行状态：** 2026-11-10 已执行完成；执行后 HEAD `b1a9b5c`；结果见 `output/reports/lp-maintenance-m1-20261110.md` 与总执行文档 RUN-20261110-llinepool-48480-02。不要重复执行。

用户已授权：(1) 删除旧代理工作台等死代码（已跟踪文件）；(2) 为最小集成测试在 `AGENTS.md` 增加例外；(3) 将本分支推送到 `origin` 作为异地备份。
**未授权**（除非用户另行明确）：改迁移、改业务规则、动 ONCE 页面视觉、force push、改写已有提交。

---

## 0. 安全网（第一步，未完成不得进行后续任何步骤）

### 0.1 代码

```powershell
cd D:\llinepool
git status --short            # 只应为 ?? functions.ask
git tag pre-maintenance-m1-20261110 13fa80d
```

- 本任务每一步单独一个提交，便于 `git revert` 单独撤销。
- 用户已授权 push；`origin/feature/lp-unified-shop` 已存在。执行人创建备份 tag 后推送：`git push origin pre-maintenance-m1-20261110`。不得 force push、改写已有提交或推送其他分支。

### 0.2 未进 Git 的重要文件

`.local/`、`services/core/.local/`、`output/`、`functions.ask` 都被忽略，Git 无法恢复。另外 `D:/lp-*.md` 方案文档在仓库外。复制一份到仓库外：

```powershell
$dst = "D:\llinepool-backup\pre-m1-20261110"
New-Item -ItemType Directory -Force $dst | Out-Null
robocopy D:\llinepool\.local "$dst\root-local" /E /NFL /NDL
robocopy D:\llinepool\services\core\.local "$dst\core-local" /E /NFL /NDL
robocopy D:\llinepool\output "$dst\output" /E /NFL /NDL
Copy-Item D:\llinepool\functions.ask, D:\lp-*.md $dst
```

备份目录含凭据：**不得打印内容，不得加入 Git，不得上传**。

### 0.3 sandbox 数据库

`pg_dump` 只读取数据，不写库：

```powershell
pg_dump -h 127.0.0.1 -p 5433 -U lp_v42_owner -Fc -f "$dst\linepool_v42_sandbox.dump" linepool_v42_sandbox
pg_restore --list "$dst\linepool_v42_sandbox.dump" | Select-Object -First 5   # 确认可读
```

口令从现有 owner env 文件读取，不得打印。

## 1. 删除死代码（每类一个提交）

删除前对每个文件重新核对：`grep` 全仓无引用，且不在 `lazy()` 或路由字符串中出现。若有引用，停下汇报。

| 提交 | 删除 |
|---|---|
| 1a | LP 旧代理工作台：`agent/pages.tsx`、`agent/pages/**`、`agent/dashboard/**`、`agent/{SettlementMetrics,SettlementPreview,SettlementPriceEditor,SubagentActions,SubagentDetail,SubagentsPage,AgentPermissionGuard,HoldingDurationField}.tsx`；`admin/{AdminHoldingBatchModal,SettlementModals}.tsx`；以及删除后变成孤立的 CSS / i18n 键（只删确认无引用的） |
| 1b | 后端禁用桩：`services/core/src/agent-inventory-expiry.ts`、`services/core/src/providers/mock-whole-inventory-provider.ts` |

**不删**，只在汇报中列出：
- `agent/pc/PricingPage.tsx`（保留备用）；
- `workspace/upstream/**`、`welcome/reference/**`（上游来源）；
- `welcome/WelcomePage.tsx`、`workspace-reference/{NumberServices,WorkspaceAccess}.tsx`；
- ONCE 的 `alert.tsx` 与 `assets/ux/*.js`（留给页面美化会话判断）；
- `docs/code-reading/**`；
- 未使用依赖（改 lockfile，另议）。

每个提交后跑 `npm run build:all` 与两项 upstream 校验，**通过才进下一步**。

## 2. 低风险修复（一个提交）

1. **`SelfServiceGuard` 改为默认拒绝**：PinClode（代理）会话只能访问明确列入白名单的控制器/处理器（认证、PC 代理接口、目录、账户资料等，由执行人按现有路由盘点，列表写入汇报）。不在白名单的，代理会话一律 403 `SELF_SERVICE_REQUIRED`。本地自助用户行为不变。`LegacyDistributionGuard` 不改。
2. **语句超时按进程区分**：API 保持 10s，Worker 60s（`database.ts`，按 `PROCESS_ROLE` 区分）。
3. **health 返回真实模式**：`mode` 取自当前 PC 配置（`real` / `mock`），不再固定为 `demo`。
4. 修正 `shop-ordering.ts` 中已过期的注释（审计已指出）。

改完后，对代理账号和普通账号各手动访问一个页面做回归，只用 GET。

## 3. 最小集成测试（一个提交）

### 3.1 规则例外（先改文档）

在 `AGENTS.md` 与 `apps/linepool-web/AGENTS.md` 的禁测条款后增加：

> 例外（2026-11-10 用户授权）：允许运行 `npm run test:integration`。它只能连接名称以 `_itest` 结尾、位于 127.0.0.1 的一次性数据库，运行结束即删除；不得连接 sandbox 或任何远程库；其余测试脚本仍然禁止。

### 3.2 实现

- 用 Node 内置 `node:test`，**不新增依赖**。
- `services/core/scripts/itest/run.ts`：
  1. 校验目标库：库名必须以 `_itest` 结尾，主机必须为 `127.0.0.1`，否则立即退出（代码里硬性检查，不能靠环境变量开关跳过）；
  2. `CREATE DATABASE linepool_itest_<随机后缀>_itest`；
  3. 跑全部迁移；
  4. 运行测试；
  5. 无论成功失败都 `DROP DATABASE`。
- 三条测试：
  1. **下单扣分与分配**：余额扣减等于订单价；`ORDER_RESERVE` 与 `ORDER_CAPTURE` 成对出现；冻结积分回到 0；分配唯一。
  2. **分配失败释放**：库存不足时订单失败，预扣释放，余额回到原值。
  3. **投递只投一次**：同一条 `(provider, external_message_id)` 连续调用两次 `deliver`，只有 1 条投递记录、1 条买家消息。
- 根 `package.json` 增加 `"test:integration"`。

### 3.3 验收

连续跑两次，两次都通过；跑完后用 `psql -l` 确认没有残留的 `_itest` 库；sandbox 行数与跑之前一致（抽查 `orders`、`point_ledger`、`sms_messages`）。

## 4. 范围纪律

- 不改迁移、不改业务规则、不改 vendor/public/lock、不改 ONCE 视觉。
- 构建失败但修复需要改业务逻辑时：停下汇报。
- push 已获授权；仅允许推送本分支和备份 tag，不得 force push、改写已有提交或推送其他分支。

## 5. 汇报

1. 标签名、备份目录清单（只列文件名与大小）、dump 校验输出；
2. 每个提交的哈希与文件清单；
3. 每步的构建输出；
4. 代理白名单清单；
5. 两次 `test:integration` 输出、残留库检查、sandbox 行数对照；
6. 未删除的未用文件清单；
7. 总执行文档进度表与 10.3 记录。

## 6. 出事怎么恢复（写给执行人和用户）

| 情况 | 恢复办法 |
|---|---|
| 某个提交改坏了 | `git revert <哈希>`，只撤销该步 |
| 整体回到维护前 | `git reset --hard pre-maintenance-m1-20261110`（须用户确认） |
| 本地仓库整个损坏 | 若已 push：从 GitHub 重新 clone；否则用其他 worktree，或依靠 0.2 的备份 |
| `.local` 或报告丢失 | 从 `D:\llinepool-backup\pre-m1-20261110` 复制回来 |
| sandbox 数据被误改 | 用 `pg_restore` 恢复到新库，核对后再切换（须用户授权） |
| 测试库残留 | `DROP DATABASE` 名称以 `_itest` 结尾的库 |
