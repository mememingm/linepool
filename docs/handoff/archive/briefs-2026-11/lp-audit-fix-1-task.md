# 任务单：审计修复第 1 单（后端·上线前必须）

**下达：** 2026-11-11，指挥会话
**分支：** `feature/lp-unified-shop`；基线 `99929d4`
**依据：** 审计报告 `D:/llinepool-audit-20261111/final/`，主要是 06 和 07
**开工前读：** 根目录 `AGENTS.md`、`docs/handoff/CURRENT.md`、审计 06 中的 P1-1 至 P1-4、P2-5、P2-6、P2-19、P2-20、P2-22

## 用户已定（2026-11-11）

1. **第一期只上 LP。** ONCE 相关的审计项都推到第二期。
2. 短信被判为"未识别 / 没有买家"后，第一期**不做自动重新判定**，只做到可见、有提醒、由人工处理。这部分在第 2 单里做，本单不涉及。
3. 已有迁移、052/053 的"不可变事实"模型保持不变。

## 授权范围

| 允许 | 不允许 |
|---|---|
| 修改 `services/core/src/**`、`services/core/scripts/itest/**`、`packages/contracts/**`；前端只允许改 `apps/linepool-web/src/linepool/admin/PcConnections.tsx` 和 i18n | 修改 `administration.ts`、`AdminShell.tsx`、`ShopDeliveries.tsx`、`admin/primitives.tsx`（这几个文件归第 2 单） |
| `deploy/backend.env.example`、`deploy/README.md`：**只能新增行**，或在原有行的值后面加注释；见第 5 节 | 删除 `deploy/` 里的任何内容；改动 ONCE 的运行行为（例外见第 4 节） |
| 运行 `npm run test:integration`、`build:all`、`typecheck:all`，以及两项 upstream 校验 | 运行其他测试、push、新建迁移（**本单原则上不需要迁移**；如果确实需要，先停下来汇报） |
| 重启 LP API 和 LP Worker 各一次，用来看启动日志 | 修改本地 env 文件中已有的值 |
| 完成后分 3 个提交（见第 8 节） | 删除已跟踪的文件 |

遇到冲突、超出范围，或者发现审计结论有误，先停下来汇报。

---

## 1. 正式环境的启动校验（P1-1、P1-2、P1-3 的配置部分、P2-20）

**问题：** 正式环境少配一个变量时，系统只打一条警告，然后整条链路静默停摆，表现就是"收不到码"。

**做法：**
- 在 `environment.ts` 中抽出一个**纯函数**，例如 `validateDeployment(values, rawEnv)`，返回错误列表；`Environment` 的构造函数里调用它，有错误就直接抛出。
- 这些规则**只在 `NODE_ENV==='production'` 且 `SITE_ID==='linepool'` 时生效**。
  - sandbox 现在以 `NODE_ENV=development` 加 `PC_MODE=real` 运行，因此不受影响。
  - ONCE 的行为不变。

| # | 适用进程 | 规则 | 不满足时 |
|---|---|---|---|
| V1 | API、Worker | `PC_MODE` 必须是 `real` | 拒绝启动 |
| V2 | Worker | `PC_WORKER_SCOPE` 必须**显式**写在环境变量里，不能靠默认值。判断用 `rawEnv`，不能用 zod 解析之后的值 | 拒绝启动 |
| V3 | Worker | 取值为 `list` 时，`PC_WORKER_CONNECTION_IDS` 不能为空 | 拒绝启动 |
| V4 | Worker | 必须配置 `SHOP_DELIVERY_SWEEP_SINCE` | 拒绝启动 |
| V5 | API、Worker | `LOCAL_SANDBOX` 必须为 `false`。先确认现有代码是否已经保证这一点；如果已经保证，就只补测试 | 拒绝启动 |

- 错误信息要列出**变量名**和**原因**，不能打印变量的值。
- 无论在哪个环境，Worker 启动时都输出一行配置摘要，只包含非敏感信息，例如：

  ```
  site=linepool role=worker mode=real scope=agents exclude=1 sweep=on(2026-11-10T04:07:23.515Z)
  ```

  这一行替代现在零散的几条日志。
- 原来"空名单就打警告"的逻辑保留，开发环境下仍然只警告。

**需要你调查后在报告里回答：**
- LP 第一期有没有需要轮询的 `SELF_SERVICE` 连接，也就是平台自营的号码？
  - `agents` 模式下，这类连接一律不会被拉取。
  - 如果自营号码需要接码，就和本单冲突，**先停下来汇报**。

## 2. 消息拉取进度卡死后自动恢复（P1-4）

**问题：** `pc/worker.ts:255` 和 `:260` 在保存拉取进度之前就抛出错误；下一轮又从同一个位置开始，又抛错，这个连接的消息就会永远停住。

**做法：**
- **游标重复（`PC_CURSOR_REPEATED`）：** 不再抛错。
  - 把 `scan` 置空，`completedThrough` **保持不变**，持久化后结束本轮；
  - 给连接写上一个 `problem` 值，例如 `MESSAGE_CURSOR_RESET`，让后台能看到。
  - 下一轮会从最新的消息重新扫描。重复的消息由收信表的唯一约束和 052 的主键去重。
- **缺少 `upstreamCreatedAt`：** 这条消息**照常投递**，但不参与 `headCreatedAt` 的计算；这一页处理完后继续往下走。同时累计一个计数，写进日志（不要记录消息正文），并设置 `problem`。
  - 先确认 `routeMessage` 和收信入库是否依赖 `upstreamCreatedAt`。如果依赖，就改为把这条消息单独隔离，复用现有的 `QUARANTINED` 机制；**不能静默丢弃**。
- **进度数据损坏：** `checkpointSchema.parse` 失败时，同样按游标重复的方式处理，并把 `completedThrough` 一并置空。
- `problem` 字段：先查迁移里有没有对它的取值约束（CHECK）。如果有，新值写不进去，就停下来汇报，不要自己新建迁移。

**管理端手动重置：**
- 新增接口 `POST /admin/pc/connections/:id/reset-message-checkpoint`，放在现有的 `admin/pc/connections` 控制器里，鉴权方式和 `:id/pause` 相同。
  - 请求体：`{ reason }`，长度 1 到 200；
  - 只清空 `scan`，保留 `completedThrough`；同时把 `next_poll_at` 设为 `now()`；
  - 写审计 `PC_MESSAGE_CHECKPOINT_RESET`；
  - `AGENT` 和 `SELF_SERVICE` 两类连接都可以重置。
- `admin/PcConnections.tsx`：在每行的更多菜单里加一项"重置消息同步进度"。
  - 点击后弹出对话框，要求填写原因，并说明"会从最新的消息重新扫描，不会重复投递"；
  - 只有当连接带有上面这几种 `problem` 时，才高亮显示这一项。

**必须核实，并写进报告：**
- 重新扫描时，**旧消息不会被投递给当前的买家**。投递时用 `occurred_at` 和服务期窗口比对，请指出代码中具体是哪几行在把关。
- 已经投递过的消息不会被投递第二次。

## 3. 暂停立即生效（P2-5）

**问题：** 管理员点了暂停之后，这一轮正在进行的拉取仍会继续，最多持续几分钟。

**做法：**
- 在 `connections.ts` 的 `pause()` 事务中，同时执行：

  ```
  poll_claim_id=NULL, poll_claim_deadline=NULL, poll_version=poll_version+1
  ```

  这样正在进行的拉取在下一次 `extendClaim`、`liveClaim` 或保存进度时会失去占用，从而停止。
- **必须核实：**
  - 失去占用之后，`poll()` 的 catch 分支会调用 `failSnapshotTasks`。确认它**不会把同步任务错误地标成永久失败**。如果会，就让这类任务退回 `PENDING`，或者交给现有的 `recoverSnapshotTasks` 处理。
  - 刷新令牌的那一路**不受影响**，因为它用的是 `refresh_claim_id`，与拉取占用分开。
- `resume()` 不变。

## 4. `/agent-inventory` 只在 LP 注册（P2-19）

- `application.ts:110`：把 `AgentInventoryController` 移到只有 `linepool` 时才注册的那个列表里。
- 前端只有 LP 的 `api/client.ts` 会调用它，已核对。ONCE 前端没有调用，所以这一条虽然改到了 ONCE，但不影响 ONCE 的任何功能。这是本单唯一允许的 ONCE 侧变化。

## 5. 部署模板与应急预案（P2-6、P2-22）

**`deploy/backend.env.example`：**
- 现在里面写的是 `PC_MODE=mock`。保留这一行，在它后面加注释：`# 正式 LP 必须改为 real（启动校验会拒绝 mock）`。
- 新增以下变量的示例行和中文注释：`PC_WORKER_SCOPE=agents`、`PC_WORKER_EXCLUDE_CONNECTION_IDS=`、`SHOP_DELIVERY_SWEEP_SINCE=`。
- 只写占位值，**不能写入真实值**。

**`deploy/README.md`：** 追加一节"LP 上线检查与应急"，包括：
- 第 1 节的 V1 到 V5 校验清单；
- 补投起点 `SHOP_DELIVERY_SWEEP_SINCE` 应该怎么取：取正式库应用 052 迁移的时间；
- 某个代理出现异常时：在后台暂停该代理的连接；
- 平台自营连接出现异常时：把它加进 `PC_WORKER_EXCLUDE_CONNECTION_IDS`，然后重启 Worker（第一期只提供这个书面预案）；
- 消息同步卡住时：使用第 2 节的重置功能；
- 055 迁移：正式环境是新库，表都是空的，所以没有锁表窗口的问题；如果以后要在已有大表上重跑，需要另外评估（对应 P2-22，本单只记录、不改）。

## 6. 验收

### 6.1 集成测试

在 `scripts/itest/cases.ts` 中新增：

| # | 用例 | 预期 |
|---|---|---|
| F1 | `validateDeployment`：在 production 加 linepool 下，逐条违反 V1 到 V5 | 每条都返回对应的错误；把配置补齐后无错误；development 或 ONCE 下不报错 |
| F2 | mock PC 返回重复的游标 | 不抛错；`scan` 被置空，`completedThrough` 不变，`problem` 有值；下一轮能正常拉到新消息 |
| F3 | 一页中有一条消息缺少 `upstreamCreatedAt` | 这一页的其他消息全部入库，这一轮正常结束；这条消息按第 2 节的结论被投递或被隔离 |
| F4 | 进度数据损坏 | 同 F2 |
| F5 | 调用重置接口 | 写入审计；`scan` 被清空；重复调用不报错；非管理员调用返回 403 |
| F6 | 拉取占用期间暂停 | 暂停提交之后，这一轮不会再有新消息入库；同步任务没有被永久标为失败；刷新令牌仍然正常 |
| F7 | 重新扫描历史消息 | 已投递过的不会重复投递；服务期以外的旧消息不会投递给当前买家 |
| F8 | ONCE 站点请求 `/agent-inventory/*` | 返回 404 |

如果 mock PC 目前不支持重复游标或缺少字段这类场景，允许在 **mock 和测试代码里**加一个开关，但不能影响正式代码路径。

### 6.2 sandbox

- 分别重启 LP Worker 和 LP API 一次。
- 日志中能看到第 1 节的配置摘要行，sandbox 正常启动（因为是 development 环境，校验规则不会生效）。
- 只用 GET 请求和日志核对：PC8、oncetest、xin 这三个连接的 `last_synced_at` 都在继续更新。
- **不要在 sandbox 上真的执行暂停或重置**；需要的话，由用户在后台自己操作。

### 6.3 构建

`typecheck:all`、`build:all` 通过；upstream 117 / catalog 13 未变；`test:integration` 全部通过，并且没有残留的 `_itest` 库。

## 7. 汇报

1. 改动文件清单；
2. 第 1 节的调查结论：LP 第一期有没有需要轮询的自营连接；
3. 第 2 节的两项核实：旧消息不会投给当前买家、已投递的不会重复，**附代码行号**；
4. 第 3 节的核实：同步任务不会被永久标为失败，刷新令牌不受影响；
5. 测试、构建和校验的输出；
6. 重启后的启动日志摘要行；
7. 提交哈希；
8. 收尾：在总文档 10.3 追加 RUN 记录；覆盖改写 `CURRENT.md`，写明"正式环境的启动校验已上线，部署前必须看 `deploy/README.md` 的 LP 检查清单"。

## 8. 提交

1. `fix(lp): fail fast on unsafe production config and self-heal message checkpoints`：第 1 到第 4 节的后端代码、契约和测试；
2. `feat(lp): admin reset for message checkpoint`：`PcConnections.tsx` 和 i18n；
3. `docs: record audit fix 1 and deployment checklist`：`deploy/`、总文档、`CURRENT.md`。
