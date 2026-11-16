# Duplex D1 任务单：后端"专属号家族"改造与 duplex 追平迁移

日期：2026-11-16。下发人：Claude（指挥）。执行位置：worktree `D:\duplex`，分支 `feature/duplex`。
先读：根 `AGENTS.md`（本分支版本）→ `docs/handoff/DUPLEX-SITE-PLAN.md` → 本文。

## 0. 目标

让 `services/core` 里的 OwnLine 业务模块可以同时服务两个站点：`ownline`（只收不发）和 `duplex`（以后再加发送）。**本阶段不做任何发送功能**，只做等价改造，加上一条能让 duplex 库具备 OwnLine 现有表结构的迁移。

验收的核心：**OwnLine 的行为和库结构一字不变**；duplex 能用同一套用例跑通。

## 1. 边界

- 只改：`services/core/src/**`、`services/core/scripts/itest/**`（只新增站点参数化，不删减、不弱化用例）、`services/core/scripts/run-runtime.mjs`、`services/core/scripts/migrate.ts`（只扩站点枚举）、`packages/contracts/src/**`（只在需要站点枚举时）、新增迁移 `060`、根 `package.json` 的 duplex 脚本（照抄 ownline 那几条，改站点和端口）、`deploy/duplex.env.example`（新建）。
- 不改：已有迁移 001–059；`apps/**`；LP 与 ONCE 专属模块的行为；依赖版本。
- 不连真实 PC、支付；不建 sandbox 库，不对任何非 `_itest` 库执行迁移。
- 不提交、不推送；完成后报告给用户。
- 遇到"等价改造做不到、必须改 OwnLine 行为"的地方，停下报告，不要自己决定。

## 2. 迁移编号（已协调）

| 编号 | 归属 | 说明 |
| --- | --- | --- |
| 060 | **duplex 追平**（本任务） | 只在 `site_id='duplex'` 时执行 |
| 061 | OwnLine 验证码转发 | 改成家族条件 `IN ('ownline','duplex')`（OwnLine 任务单同步改号） |
| 062 | OwnLine 保号与长周期 | 同上 |

开工前再统计一次各 worktree 的最大编号（`D:/ownline`、`D:/llinepool`、`D:/ownline-prelive`、rove worktrees）。如果 060 已被占用，停下报告。

## 3. 代码改造

### 3.1 站点与家族

- `environment.ts`：`SiteId` 加 `'duplex'`；站点表加 `duplex: { product: 'NUMBER_LEASE', apiPort: 3060, webPort: 5228, cookie: 'duplex_session', name: 'DUPLEX' }`；`SITE_ID` 的 zod 枚举加 `duplex`；`DUPLEX_PINGCODE_EXTERNAL_ACCOUNT_ID`（默认 `mock-duplex`）；itest 库名白名单加 `^/duplex_itest_[a-f0-9]{16}_itest$`；生产部署校验对 duplex 走与 ownline 相同的校验函数。
- 新增 `src/lease-family.ts`：`export const LEASE_FAMILY = ['ownline','duplex'] as const; export function isLeaseFamily(site): boolean`；另外导出每站常量：订单号前缀（ownline `OL`，duplex `DX`）、`sales_storefront_id`（等于站点 ID）。
- `application.ts`：`const ownline = environment.siteId === 'ownline' && ...` 改成 `isLeaseFamily(environment.siteId) && ...`。变量重命名为 `leaseFamily`，仅限这一处。

### 3.2 逐处处理 `'ownline'` 字面量（当前约 107 处）

每一处归入下面四类之一，并在报告里列出每个文件各类的数量：

| 类别 | 处理 | 例子 |
| --- | --- | --- |
| A 站点开关 | 改为 `isLeaseFamily(siteId)` | `siteId !== 'ownline'` 时提前返回 |
| B 写进数据库或用于查询的站点值 | 改为 `environment.siteId` 参数（SQL 用 `$n`，不要拼字符串） | `sales_storefront_id='ownline'`、`site_id='ownline'`、`reserveOrderNumber(client,'ownline',…,'OL')` |
| C 产品类型 | **保持不变**：duplex 库里订单的 `product_type` 也叫 `'OWNLINE'` | `product_type='OWNLINE'` |
| D 只属于 OwnLine 的东西 | 保持不变，并加注释说明原因 | 只有 OwnLine 有的配置名、前端文案 |

重点文件：`ownline/shops.ts`(25)、`ownline/recharge.ts`(15)、`ownline/admin.ts`(10)、`ownline/quota.ts`、`ownline/pc-mock.ts`、`ownline/stock.ts`、`ownline/ordering.ts`、`ownline/delivery.ts`、`password-recovery.ts`、`main.ts`、`admin-points-grant.ts`、`pc/*`、`providers/webhook-inbox.ts`。

- `ownline_*` 表名**不改**（duplex 库里也叫这些名字）。
- PC 应用：duplex 使用 `PC_APPLICATION_ID=duplex`（配置项，不写死）。`pc/site.ts` 等处如按站点选应用或外部账号，duplex 走自己的值。
- 维护任务、Worker 守卫：`siteId !== 'ownline'` 一律改为家族判断。

### 3.3 运行脚本

- `scripts/run-runtime.mjs`：站点白名单加 `duplex`，默认环境文件 `.env.duplex`。
- 根 `package.json`：新增 `duplex:api:dev|start`、`duplex:worker:dev|start`（对应 `services/core` 的 `dev:duplex`、`start:duplex` 等脚本，照 ownline 的写法新增）。前端脚本由 D2 任务加，本任务不加。
- `deploy/duplex.env.example`：照 `ownline.env.example`，改站点、端口、Cookie、PC 应用 ID，所有密钥留空，`PAYMENT_MODE=mock`。

## 4. 迁移 060：duplex 追平

文件：`services/core/db/migrations/060_duplex_lease_family_base.sql`。

- 整个文件包在 `DO $duplex$ BEGIN IF current_setting('app.site_id', true) IS DISTINCT FROM 'duplex' THEN RETURN; END IF; … END $duplex$;`。
- 内容 = 056、057、058、059 在 OwnLine 库里做的全部事情，按顺序原样搬过来；其中**站点值**（B 类）从 `'ownline'` 改成 `'duplex'`，产品类型 `'OWNLINE'` 不变。
- 共享约束与守卫（`orders_product_shape`、`guard_pc_connection`、`guard_resource_binding`、`guard_provider_scope`、`guard_once_order`、`shops` 的站点约束等）：在 duplex 库里替换成"LP、ONCE 分支原样保留 + duplex 分支"的版本。
- 种子数据（套餐时长、默认价格等）照 056/057 的写法写一份 duplex 的。积分价格保持与 OwnLine 相同的默认值，以后再定价。
- **验证方法**：对同一套用例，OwnLine 库（001–059 + 060 空跑）和 duplex 库（001–055 + 060）的 `ownline_*` 表结构、约束和触发器必须一致。用 `scripts/itest/schema-snapshot.ts` 现有能力导出两份快照做对比，差异只允许出现在站点值上。报告里附上差异清单。

## 5. 集成测试

- `scripts/itest/run.ts`：`ITEST_SITE` 允许 `linepool | ownline | duplex`。`duplex` 复用全部 `ownline-*-cases.ts`，只把站点、订单前缀、存储 ID、Cookie 名等参数化，**不删减任何用例**。
- 新增一条用例：duplex 实例上 OwnLine 的"只收不发"约束对 duplex 同样成立（本阶段 duplex 也没有发送路由）。下阶段加发送时，再把这条改成只对 ownline 断言。

## 6. 验收（全部做到才算完成）

在根目录执行，并保存日志到 `services/core/.local/duplex-d1-*.log`：

1. `npm run typecheck:all`、`npm run build:all`：退出 0。
2. `npm run test:integration`（LP）：**44/44**，schema 对比 `unchanged`。
3. `ITEST_SITE=ownline npm run test:integration`：**全部通过**，通过数不少于改造前（开工前先在本分支 HEAD 跑一次，记下基线）。
4. `ITEST_SITE=duplex npm run test:integration`：全部通过，通过数与 ownline 相同（加上第 5 节新增的那条）。
5. 第 4 节的两份 schema 快照对比报告。
6. 所有 `_itest` 库最后都已删除。

## 7. 交付

- 报告写到 `output/reports/duplex-d1-backend-family-YYYYMMDD.md`：改了哪些文件、第 3.2 节的分类清单、四项测试结果、schema 差异、遗留问题。
- 覆盖 `docs/handoff/DUPLEX-SITE-PLAN.md` 第 5 节 D1 的状态；新建 `docs/handoff/DUPLEX-CURRENT.md` 记录现场（进度、下一步、禁区）。
- 不提交，等用户审阅。
