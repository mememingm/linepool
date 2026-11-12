# OwnLine 今日现场（OwnLine 会话的第一份读物）

> **更新：** 2026-11-12 · 开工调研已完成（只读），worktree 已建好；**还没写任何业务代码**。下一步：指挥审阅报告、回答待定问题，然后下发 O1、O2 任务单。
> **用途：** 新会话在 5 分钟内搞清楚 OwnLine 现在做到哪、下一步做什么、哪些东西不能碰。
> **维护规则：** 本文只保存**当前快照**，每次结束会话时**覆盖改写**。历史、证据和授权记录写进本 worktree 总文档 `lp-once-v41-master-plan.md` 的 10.3 节。LP 的现场看 `CURRENT.md`，那是 LP 冻结时的版本，OwnLine 会话不要改它。

---

## 1. 开工顺序

1. 读根目录 `AGENTS.md`（硬性规则）。涉及前端时再读 `apps/linepool-web/AGENTS.md`，以后改读 `apps/ownline-web/AGENTS.md`。
2. 读本文件。
3. 读调研报告 `output/reports/ownline-survey-20261112.md`，重点是第 1 节、C 节、D 节、E 节和 H 节。
4. 需要了解 LP 背景时，读 `D:/lp-per-platform-restart.md`（LP 冻结说明）和 `D:/lp-agent-shop-domains-v0.3.md`（店铺方案）。
5. 按用户本轮的指令确认角色，从第 5 节"下一步"接着做。
6. 结束前：在总文档 10.3 节追加 RUN 记录，然后**覆盖改写本文件**。

## 2. 角色分工

| 角色 | 谁 | 做什么 |
|---|---|---|
| 指挥 | Claude 指挥会话 | 规划、写任务单、复核报告、回答或转达产品问题 |
| 执行 | `llinepool-<编号>` 会话 | 按任务单在 `D:/ownline` 里实施，报告写到 `output/reports/`，记录写进总文档 10.3 节 |

## 3. 是什么（一句话）

**OwnLine（中文"专属号"）** 是从 LP 复制出来的独立站点，和 LP 共用一套代码，但有自己的域名、买家账号、积分和数据库。它把**整个美国号码**独占卖给一个买家：只收码、不发短信、不分平台。买家只能看到购买之后收到的短信，按 7 天或 30 天付积分，可以续费，可以买 100、300、500 条的叠加包。代理工作台有"进货"按钮（由 PC 买卡和写卡）。自营店铺和代理店铺本期只做前端，代理店铺只展示、不下单。

**内部配置：** 站点标识 `ownline`，前端 `apps/ownline-web`（端口 5198），API 端口 3030，本地库 `ownline_sandbox`，订单号前缀 `OL`。

## 4. 当前状态（2026-11-12）

### 4.1 Git

- worktree：`D:/ownline`，分支 `feature/ownline`，从 LP 冻结点 `c407228` 开出；没有新提交，没有推送。
- LP 主工作区 `D:/llinepool`（`feature/lp-unified-shop`）**已冻结，不要改**。
- 未跟踪文件：`ownline-survey-task.md`（任务单），以及本单写的 `docs/handoff/OWNLINE-CURRENT.md` 和总文档 10.3 节的改动（都没有提交）。

### 4.2 已完成

| 事项 | 状态 | 说明 |
|---|---|---|
| 建 worktree | 已完成 | 见 RUN-20261112-llinepool-claude-03 |
| 开工调研 | 已完成 | `output/reports/ownline-survey-20261112.md` |
| 业务代码、迁移、建库 | **都还没开始** | — |

### 4.3 调研得出的关键事实

1. **ONCE 的整号租约不能直接套用。** `leases`、整号的 `number_allocations`、`whole_number_reservations` 的触发器写死了 `'once'` 和自营连接，而 OwnLine 卖的是官方店铺代理连接（`AGENT`）上的号码。所以要新建 `ownline_*` 表。
2. **可以复用的部分：** 用户和会话、积分钱包（`point_*`）、`orders`（新的 `product_type='OWNLINE'`）、PC 授权和连接、Worker 拉取、`provider_message_receipts`、`shops`、代理看码页面。
3. **迁移从 056 开始**（目前最大 055）。建议写成只在 `app.site_id='ownline'` 的库里生效的条件块，这样 LP 和 ONCE 的库结构不变。
4. **只收不发要显式处理。** `pc/http-provider.ts:26` 和 `pc/mock-provider.ts:31` 默认"不是 LP 就带 SEND_SMS"，OwnLine 必须加分支；库里的 `guard_pc_connection` 也要限制 ownline 只能有 `NUMBER_LEASE`。
5. **共享代码改动只加 `ownline` 分支**，不改 LP 和 ONCE 的分支。改动清单见报告的 D 节和附录。

### 4.4 已定（用户 2026-11-12 答复，详见报告 H4、H5）

- **Q1** 站点产品值用 `NUMBER_LEASE`：`storefronts('ownline','OwnLine','NUMBER_LEASE')`。
- **Q2** OwnLine 官方店铺**不和** LP 共用 PC 账号。OwnLine 用单独的 PC 账号（按 D15 也应该用单独的 PC 应用，待和 PC 确认）；sandbox 需要一个单独的测试 PC 账号。
- **Q4** 到期和回收采用报告 H5 的方案：租期 → 宽限期（默认 3 天，只能原号主接续续费）→ 释放 → 冷却期（默认 7 天，不上架，短信谁都看不到）→ 重新可售。短信按号码存储，买家只能看到落在自己已付费时间段内的短信；额度跟着卡走。**宽限期 3 天、冷却期 7 天这两个默认值还要用户确认。**
- **Q8** 前端业务目录用 `src/ownline/**`（复制时把 `src/linepool/` 改名，CSS 前缀 `lp-` 不改）。

### 4.5 还没定的

- **Q3** 公开号码列表是否打码、是否显示数量。
- Q5、Q6、Q12 已经由 H5 给出默认做法；Q7、Q9、Q10、Q11 还没定（报告 H2）。
- 价格：套餐积分价、叠加包价格（任务单写的是"以后再定"）。
- PC 接口：进货、额度、充值、续期都还没有（报告 H3 列了补充问题，并新增一条：OwnLine 是否使用单独的 PC 应用）。

## 5. 下一步

1. Q1、Q2、Q4、Q8 已经答复。**还需要用户确认宽限期 3 天、冷却期 7 天**；Q3 可以在 O3 做页面时再定。
2. 按报告 H1 下发任务单：
   - **O1 前端骨架：** 复制 `apps/ownline-web`（vendor、public 和两个 lock 按字节复制，跑 verify），改包名、端口、品牌，删除按平台的路由，加入根 workspaces。需要授权 `npm install` 来更新根 lock。
   - **O2 后端站点接入：** `environment.ts` 改成按站点查表，修改 `run-runtime.mjs`，在 `application.ts` 加 ownline 分支，处理能力分支，新增契约 `ownline.ts`，迁移 056 **只写不执行**。
   - **O3 前端 mock 走通**（可以和 O2 同时进行）：用前端 mock 把公开选号、结账登录回跳、我的号码、号码详情、订单、积分、代理进货、店铺页、后台页面做到能点通。
3. 后续批次：O4 建库和迁移（需要授权）→ O5 目录、锁号、下单、续费 → O6 收码和额度 → O7 进货和代理端 → O8 店铺展示 → O9 接真实 PC 和支付（以后）。

## 6. 不能碰的东西

- **不改 `D:/llinepool`**（LP 已冻结）。不改 `apps/linepool-web/**`、`apps/once-web/**`、`services/once-api-legacy/**`。
- 共享代码（`services/core`、`packages/contracts`）**只加 `ownline` 分支**，不改 LP 和 ONCE 现有分支的行为。
- 不改已有迁移 001–055。新迁移编号前，先核对主目录和所有 worktree 的最大编号。
- 按字节保留 vendor、public 和两个 lock 文件。复制到 `apps/ownline-web` 时也要按字节复制，并用 verify 核对。
- 不跑测试（`npm run test:integration` 例外，而且只能连 `_itest` 库）；不 commit、不 push、不建分支，除非用户授权。
- 不连真实 PC 或支付；不读取、不打印凭据（`.local/`、`.env*`、`functions.ask`）。
- OwnLine 站点上**不能出现任何发送短信的入口**（不注册 `OnceOutbound`、`PcSmsSender`、`MockSmsSender`，契约里不导出 send 相关的 schema）。

## 7. 最容易踩的坑

- `D:/ownline` 是 LP 仓库的 worktree，git stash 和所有 worktree 共用。不要用不带参数的 `git stash` 或 `git stash pop`。
- `environment.ts` 里很多三元表达式默认"不是 once 就是 LP"。只加枚举值、不改这些默认值的话，OwnLine 会用上 LP 的端口和 Cookie 名。
- `webhook-inbox.ts:359` 是 LP 的收码主链路。OwnLine 的投递要加在**它旁边**，不能改它本身。
- 以后 LP 或 ONCE 的迁移如果重写 `guard_pc_connection`、`guard_resource_binding`、`guard_provider_scope`、`guard_once_order`，会把 OwnLine 的分支覆盖掉。需要配一条 OwnLine 的补丁迁移。
- `/api/points` 在 LP 的 `WorkspaceController` 里，而 OwnLine 不注册这个控制器，所以积分接口要另外提供。
- 选号和结账页面必须是公开路由（`/buy/*`），不能放在 `/app` 下，否则 Vite 中间件会先把用户跳去登录。
