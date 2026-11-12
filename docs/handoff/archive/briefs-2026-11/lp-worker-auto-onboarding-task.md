# 任务单：代理连接自动接入、恢复补投、补 Telegram 关键词

**下达：** 2026-11-11，指挥会话
**分支：** `feature/lp-unified-shop`
**执行人：** 用户指定的 `llinepool-<编号>`
**开工前先读：** 根目录 `AGENTS.md`、`docs/handoff/CURRENT.md`

## 用户已定的决定（2026-11-11）

- 新代理**自动接入**：PinClode 代理登录并建立连接后，Worker 自动开始拉取，不再手动登记白名单。
- 管理员**可以手动暂停**某个代理的拉取。为此需要新建迁移 054，用户已授权。
- 平台先只做 Telegram、WhatsApp、Google 三个，做好之后再加其他平台。
- 真实短信的全链路测试放到正式上线时做；本单不连正式 PC，也不需要真实新短信。

## 授权范围

| 允许 | 不允许 |
|---|---|
| 修改 `services/core/**`、`packages/contracts/**`；在 `apps/linepool-web/src/linepool/admin/PcConnections.tsx` 和代理连接页加暂停状态的展示 | 修改已有迁移，修改 052 和 053 |
| 新建迁移 054；**只在** `127.0.0.1:5433/linepool_v42_sandbox` 上用 `lp_v42_owner` 执行 | 在其他库执行迁移 |
| 修改 Worker 的本地配置文件（被 Git 忽略），**重启 LP Worker 和 LP API 各一次**，前端不动 | 打印凭据或 token；连接正式 PC；动 ONCE |
| 运行 `npm run test:integration`、`build:all`、`typecheck:all`、两项 upstream 校验 | 运行其他测试；push |
| 代码完成并通过检查后，**分 3 个提交**（见第 5 节），不包括 `functions.ask` | 删除已跟踪的文件 |

遇到冲突或超出范围的情况，先停下来汇报。

---

## 1. 现状（指挥已核对）

`services/core/src/pc/worker.ts` 的 `cycle()` 依靠环境变量 `PC_WORKER_CONNECTION_IDS`（定义在 `environment.ts:64`）筛选连接，规则是：

```
cardinality($ids)=0 OR id = ANY($ids)
```

这条规则用在 4 条维护 UPDATE、刷新候选和拉取候选上。因此：

- 白名单为空时会拉取**全部**连接，包括平台管理员 admin/ext1 的连接。漏配就会误拉，这个隐患要一并消除。
- 新代理必须手动加进白名单并重启 Worker 才会被拉取。

连接表 `upstream_accounts` 已有 `owner_kind`，取值为 `SELF_SERVICE` 或 `AGENT`（迁移 041）。代理连接都是 `AGENT`，平台自营连接是 `SELF_SERVICE`，每个站点最多一个。

## 2. 自动接入

### 2.1 迁移 054 `lp_pc_polling_pause`

编号执行前，先用 `git worktree list` 核对主目录和所有 worktree 里的最大编号。预计是 054。

```sql
ALTER TABLE upstream_accounts
  ADD COLUMN polling_paused_at timestamptz,
  ADD COLUMN polling_paused_by uuid REFERENCES users(id),
  ADD COLUMN polling_pause_reason text CHECK (char_length(polling_pause_reason) BETWEEN 1 AND 200),
  ADD CONSTRAINT pc_polling_pause_shape CHECK (
    (polling_paused_at IS NULL AND polling_paused_by IS NULL AND polling_pause_reason IS NULL)
    OR (polling_paused_at IS NOT NULL AND polling_paused_by IS NOT NULL AND polling_pause_reason IS NOT NULL));
```

注意以下两点，有冲突就停下来汇报：

1. `users(id)` 是否就是管理员用户的表，请对照现有审计字段的写法；
2. 041 的触发器是否限制了 `upstream_accounts` 的 UPDATE，以免暂停写入被拒绝。

### 2.2 拉取范围：新增环境变量 `PC_WORKER_SCOPE`

| 取值 | 行为 |
|---|---|
| `list`（默认） | 只拉 `PC_WORKER_CONNECTION_IDS` 里的连接。**名单为空就什么都不拉**，并在启动日志里给出警告。原来“空名单就拉全部”的行为必须去掉 |
| `agents` | 拉取全部 `owner_kind='AGENT'` 的连接，但排除 `PC_WORKER_EXCLUDE_CONNECTION_IDS` 中的连接。`SELF_SERVICE` 连接一律不拉 |

在 `environment.ts` 里加校验：两个列表都必须是 UUID。

**实现要求：**

- 把筛选条件抽成**一个**函数或 SQL 片段，供 `cycle()` 里的 4 条维护 UPDATE 和两个候选查询共用，也供 `recoverSnapshotTasks` 使用。不允许在多处各写一份。
- **暂停只停拉取，不停令牌刷新。** 处于暂停中的连接：
  - 仍然要参与刷新候选，以及刷新超时和过期的维护，否则刷新令牌过期后，代理只能重新授权；
  - 拉取候选要加上 `polling_paused_at IS NULL`。
- 现在每轮最多处理 20 个刷新和 20 个拉取，并按 `next_poll_at` 排队。这套机制保持不变。
- 报告里写出 sandbox 上首次同步 xin（630 个号码）一轮花了多少时间，以及它是否阻塞了其他连接的拉取。**本单不重构排队方式**，只记录事实。

### 2.3 管理端

- `POST /admin/pc/connections/:id/pause`
  - 请求体：`{ reason: string }`，长度 1 到 200；
  - 写入暂停的三个字段，并写审计 `PC_POLLING_PAUSE`；
  - 已经暂停时返回 409。
- `POST /admin/pc/connections/:id/resume`
  - 清空暂停字段，把 `next_poll_at` 设为 `now()`，写审计 `PC_POLLING_RESUME`。
- 暂停和恢复都只对 `owner_kind='AGENT'` 的连接有效，否则返回 400。
- 这两个接口和现有的 `/admin/pc/connections/:id/poll` 放在同一个控制器里，鉴权方式也一样。
- 契约 `pcConnectionSchema` 增加 `pollingPausedAt: string | null`。**`reason` 不返回给代理端**：代理只需要知道“已被平台暂停”，不需要看到原因。管理端的列表可以带上 `reason`。
- 前端：
  - `admin/PcConnections.tsx` 每行加一个暂停或恢复按钮，暂停时弹出输入原因的对话框；
  - 代理连接页在暂停时显示“平台已暂停同步，如有疑问请联系平台”；
  - 文案要补齐 i18n。
- 售后诊断：暂停中的连接会因为同步时间不更新而命中 `CONNECTION_STALE`，这样处理可以接受。**额外要求：** 告警文案在暂停时显示为“已被平台暂停同步”，不要显示“同步延迟”。

### 2.4 自动接入的边界

自动接入**只负责**把代理自己的号码和短信拉进他自己的工作台。

能不能投递给买家，仍然只看这个连接是否属于一个 `ACTIVE` 的店铺，这部分逻辑不改。

新代理首次同步时，会把历史短信一起导入。这些短信不会被投递，原因有两个：

- 投递只在有店铺时发生；
- 补投只处理 `SHOP_DELIVERY_SWEEP_SINCE` 之后、最近 7 天以内的短信。

报告中要说明，你确认过这一点。

## 3. 恢复补投

- 现状：Worker 启动时打印 `SHOP_DELIVERY_SWEEP_SINCE is not set; shop delivery sweep is disabled`。原因是这个变量之前只在启动命令里临时传入，没有写进持久配置。
- 做法：
  1. 找到 LP Worker 实际读取的本地配置文件（被 Git 忽略的 `.local` 或 env 文件）；
  2. 加入 `SHOP_DELIVERY_SWEEP_SINCE=2026-11-10T04:07:23.515Z`；
  3. 同一个文件中加入 `PC_WORKER_SCOPE=agents`，`PC_WORKER_EXCLUDE_CONNECTION_IDS` 填 admin/ext1 的连接 UUID。
- **起点时间必须用上面这个值**，也就是 052 的应用时间，不能换成别的日期。
- 文件里的其他行，以及任何凭据，都不要打印。报告里只写变量名和非敏感的值。
- 切换前做一次只读核对，在报告中列出每个连接的这几项（UUID 只写前 8 位）：
  - `owner_kind`
  - `external_account_id`
  - `status`
  - `auth_status`
  - 是否在原来的白名单中

  预期结果：PC8、oncetest、xin 都是 `AGENT`；ext1 要么是 `SELF_SERVICE`，要么被排除名单挡住。**如果还有其他 `AGENT` 连接，会在切换后被自动拉取。先停下来，把这些连接列给用户确认后再切换。**

## 4. 补 Telegram 关键词

- 目标：Telegram 规则的关键词在原有 `Telegram code` 之外，加上 `Telegram login code`。发送方 `85474` 和验证码长度 5 不变。
- **由用户在管理后台的平台规则表单里完成。** 原因：
  - 这样改动会通过 `PUT /admin/platforms/Telegram/code-rule` 写入审计；
  - 执行人没有管理员登录状态，**不得用 SQL 直接改** `lp_platform_code_rules`。
- 执行人负责的部分：
  1. 写一份给用户的操作说明，最多 3 步；
  2. 用户改完后，只读核对 `lp_platform_code_rules` 里 Telegram 的那一行，以及对应的审计记录；
  3. 用 `replay-shop-delivery.ts` 在回滚事务里回放一条正文为 `Telegram login code: 12345` 的消息，确认识别结果是 Telegram。

## 5. 验收

### 5.1 集成测试

在 `scripts/itest/cases.ts` 中新增以下用例：

| # | 用例 | 预期 |
|---|---|---|
| W1 | 在 `agents` 模式下，一个不在任何名单里的 `AGENT` 连接 | 被选为拉取候选 |
| W2 | 在 `agents` 模式下，一个 `SELF_SERVICE` 连接 | 不被选中 |
| W3 | 在 `agents` 模式下，一个在排除名单里的 `AGENT` 连接 | 不被选中 |
| W4 | 一个暂停中的 `AGENT` 连接 | 不被选为拉取候选，**仍然**被选为刷新候选 |
| W5 | 在 `list` 模式下，名单为空 | 任何连接都不被选中 |
| W6 | 暂停接口对 `SELF_SERVICE` 连接 | 返回 400；重复暂停返回 409；暂停和恢复各写一条审计 |

如果为了能测试需要把候选查询抽成可单独调用的函数，可以这样做，但不改变原有的行为。

### 5.2 sandbox 实测

只用 GET 请求，加上日志观察：

1. 重启 Worker 后，日志里不再出现 sweep disabled；补投循环已启动；scope 为 `agents`；
2. PC8、oncetest、xin 三个连接的 `last_synced_at` 都在更新，ext1 的不变；
3. 用户在后台暂停 xin：
   - xin 的 `last_synced_at` 停止更新，令牌仍在刷新；
   - 代理端能看到“平台已暂停同步”；
   - 恢复后，xin 在 1 分钟内重新开始同步。

   这些操作由用户执行，执行人负责核对。
4. 第 4 节的回放结果。

### 5.3 构建与校验

`typecheck:all`、`build:all` 通过；upstream 117 和 catalog 13 未变；`test:integration` 全部通过，并且没有残留的 `_itest` 库。

### 5.4 提交

按以下顺序分 3 个提交，每个提交前都要通过构建：

1. `feat(lp): auto-onboard agent PC connections with admin pause`：迁移 054、worker、environment、管理端接口、契约、测试；
2. `feat(lp): show polling pause in admin and agent console`：前端改动；
3. `docs: record worker auto-onboarding`：总文档和 `CURRENT.md`。

## 6. 汇报

1. 迁移 054 全文，以及执行输出（只应出现 054）；
2. 改动文件清单；构建、校验和集成测试的输出；
3. 第 3 节的连接核对表，以及切换前后的 Worker 启动日志；
4. 第 5.2 节的实测记录；首次同步耗时；
5. 第 4 节用户操作前后的规则行和回放结果；
6. 提交哈希；
7. 结尾工作：
   - 总文档第 9 节和 10.3 追加 RUN 记录；
   - 覆盖改写 `CURRENT.md`：Worker 现在是 `agents` 模式，补投已经恢复，Telegram 有两个关键词；在已定决定中加上本单开头那 4 条。
