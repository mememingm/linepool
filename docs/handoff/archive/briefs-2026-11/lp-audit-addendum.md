## 项目补充约束（指挥会话 2026-11-11 追加；与上文冲突时以本节为准）

### 1. 报告位置
- 上文"audit-reports 目录"统一指 **`D:/llinepool-audit-20261111/`**（项目外部）。其下按上文结构建 `jscpd/ knip/ dependencies/ lizard/ codecharta/ final/`。
- `D:/llinepool-audit/` 是上一次审计的结果，**只读、不覆盖**；可以拿来对比，在最终报告里写"上次已有 / 本次新增 / 已修复"。
- 工具的配置文件（knip、dependency-cruiser 规则等）也放在审计目录里，用 `--config` 指过去，不在项目里建任何文件。jscpd 的 `--output` 同样指向审计目录。

### 2. 基线
- 仓库 `D:/llinepool`，分支 `feature/lp-unified-shop`，基线提交 `99929d4`。开始时用 `git rev-parse HEAD` 核对；不一致就在报告开头写明实际审计的提交。
- 未跟踪的 `functions.ask` 是用户的文件，不读、不动。

### 3. 工具安装
- Lizard：在审计目录里建 Python venv 再安装，不装到全局 Python。
- CodeCharta：**跳过**，报告里写"按指挥决定跳过"。原因是它需要全局 npm 安装，而且收益低。规模和热点用 Lizard 和 `git log` 统计代替。
- jscpd、Knip、dependency-cruiser 用 `npx --yes` 临时运行，不写入项目的 `package.json` 和 lock 文件。

### 4. 扫描范围
**审计对象：**
- `apps/linepool-web/src/linepool/**`：LP 前端业务代码
- `apps/once-web/src/**`：ONCE 前端
- `services/core/src/**`、`services/core/scripts/**`：共用后端
- `packages/contracts/**`：共用契约
- `services/core/db/migrations/*.sql`：只读，用来做数据库设计审查

**必须排除**（这些不算项目的代码问题）：
- `apps/linepool-web/src/vendor/**`、`public/**`、两个 lock 文件：按规定原样保留的上游组件
- `apps/linepool-web/docs/code-reading/**`：带注释的代码副本，会让重复率虚高
- `services/once-api-legacy/**`：旧版 ONCE 后端，独立安装
- `node_modules`、`dist`、`build`、`output/`、`tmp/`、`ccam/`、`webhook-lab/`、`oneoff-sms/`、`linepool-ui/`、`deploy/`

**Knip 的入口：** 这是 npm workspaces 单仓。要按 `apps/linepool-web`、`apps/once-web`、`services/core`、`packages/contracts` 分别配置入口；NestJS 的控制器和模块由装饰器注册，不要误判为"未使用"。

### 5. 有意为之、不要当问题报的
如果确实发现了相关的风险，可以写，但不能仅凭"代码存在"就判成坏味道：
- **mock 和 sandbox 代码**（`mock-*.ts`、`sandbox.ts`、`seed*.ts`、`SandboxTools.tsx`）：真实的 PC 和支付还没接，这些是故意保留的替身。**要查的是**：它们在正式环境能不能被误开启（由哪个环境变量控制、默认值是什么）。
- **冻结的旧代码和历史表**（批发、库存分发、结算、代理客户账户，例如 `agent-inventory.ts`、`holding-batch.ts`）：按决定停用但保留。可以报"仍然能被调用"这类风险，但不要建议直接删除。
- **LP 和 ONCE 共用核心代码、靠 `siteId` 区分**：这是既定架构，不要建议拆成两个仓库。**要查的是**站点之间的数据有没有串。
- **已有迁移不能修改**：数据库方面的建议一律写成"新增迁移 0xx"，不能写成改旧迁移。当前最大编号是 055。

### 6. 安全红线
- **不连接任何数据库**，包括 sandbox。数据库结构从迁移 SQL 里读取。
- **不运行任何测试和构建**，包括 `test:integration`。不启动、不重启服务，也不调用本地 API。
- **不读取** `.env*`、任何凭据文件、`~/Downloads/oncetest.txt`、`D:/llinepool-backup/**`。报告里不得出现密钥、token、密码或真实手机号。
- **不访问** PinClode/PC 的任何真实地址。

### 7. 第五阶段补充：本项目重点
在上文业务专项检查的基础上，**以下几项优先**：

1. **身份与隔离**
   - 代理只能看到自己连接的号码和短信；
   - 买家只能看到自己订单对应平台的验证码（同一个号码会按平台卖给多个买家）；
   - 管理端接口都有管理员鉴权；
   - PinClode 登录的信任链。
2. **投递链路**
   - 收信 → 平台识别 → 投递（052）→ 失败重试（053）→ 补投扫描，这条链路是否幂等；
   - Worker 重启或并发时，会不会重复投递或漏投；
   - Worker 拉取范围（`PC_WORKER_SCOPE`）和暂停（054）是否会误拉到管理员连接。
3. **积分**
   - 扣积分、退积分、订单状态是否在同一个事务里；
   - 并发下单会不会扣成负数，或者重复扣。
4. **订单短号**（055）：并发取号、跨日。
5. **上线准备**
   - 正式环境必须配置的环境变量里，有没有缺失时会静默降级的（例如补投起点没配就整段关闭）；
   - mock 是否会被误开启；
   - 日志里有没有打印敏感信息。

### 8. 报告补充要求
- 全部用中文写。
- `06-refactoring-priorities.md` 里，每一条除了 P0–P3 分级，还要打一个标签：
  - **【上线前必须】**：不修就不能上第一期；
  - **【第二期前】**：会拖累第二期开发（一次性接码、ONCE、更多平台）；
  - **【以后再说】**。
- 另外单独列一节"**可以安全删除的候选**"。每一条都要附上"无引用"的证据，包括 Knip 的结果和人工 grep 动态引用的结果。只列候选，不删。
