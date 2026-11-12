# 任务单：短编号 + 代理菜单去掉“切换本站账号”

**下达：** 2026-11-11，指挥会话
**分支：** `feature/lp-unified-shop`
**开工时机：** 等**代理工作台第 2 轮打磨提交完成**后再开工。开工时用 `git log` 确认第 2 轮的提交已经存在，避免改同一批文件时冲突。
**开工前读：** 根目录 `AGENTS.md`、`apps/linepool-web/AGENTS.md`、`docs/handoff/CURRENT.md`

## 用户已定（2026-11-11）

1. **代理不需要买号。** 代理菜单里去掉“切换本站账号进入工作台”，不做账号绑定，也不给代理做用户工作台。
2. **界面上不再显示 UUID**，改用短编号。数据库内部主键仍然用 UUID，**不改**。

| 对象 | 新的显示方式 | 示例 |
|---|---|---|
| 订单号 | `LP` + 年月日（YYMMDD）+ 当天 4 位流水号，**只用于新订单**；老订单保留原号 | `LP2611110042` |
| 用户 | `U` + 自增编号，从 100001 开始 | `U100023` |
| 代理 | PinClode 用户名 + `代理 #` + PC 账号编号 | `oncetest · 代理 #30` |
| 代理端看到的买家 | 保持现有的 8 位短码，不改 | `#160a5b` |

## 授权范围

| 允许 | 不允许 |
|---|---|
| 改 `services/core/**`、`packages/contracts/**`、`apps/linepool-web/src/linepool/**` | 改已有迁移；改 UUID 主键或外键 |
| 新建迁移 **055**。编号执行前用 `git worktree list` 核对主目录和全部 worktree 的最大号，当前是 054。只在 `127.0.0.1:5433/linepool_v42_sandbox` 上用 `lp_v42_owner` 执行 | 改写老订单的 `order_number` |
| 重启 LP API 和 LP Worker 各一次 | 动 ONCE 的行为。核心代码两站共用，所有改动都要**只在 `siteId==='linepool'` 时生效**，或者对 ONCE 没有影响 |
| 跑 `npm run test:integration`、`build:all`、`typecheck:all`、两项 upstream 校验 | 跑其他测试；push |
| 完成后分 3 个提交（见第 5 节） | 删除已跟踪的文件 |

遇到冲突或超出范围的情况，先停下来汇报。

---

## 1. 代理菜单（纯前端）

- 在 `agent/console/ConsoleShell.tsx:134` 删掉“切换本站账号进入工作台”，换成“**在前台查看店铺**”，链接到 LP 前台首页，在新标签页打开。
- 菜单头部现在显示的是占位邮箱 `<uuid>@pinclode.invalid`。改成两行：
  - 第一行：用户名；
  - 第二行：`PinClode 代理 #<externalAccountId>`。
- 全站搜一遍 `pinclode.invalid` 和 `user.email` 在页面上的显示位置，**占位邮箱任何地方都不要显示给人看**：
  - 管理后台用户列表里，这类用户的邮箱列显示“PinClode 代理”；
  - 判断条件用 `authSource==='PINCLODE'` 或类似的现有字段，不要靠字符串后缀判断。
- `admin/AdminShell.tsx:617` 和 `:640` 是给 PinClode 管理员用的切换入口，**保留不动**。
- 文案要补齐 i18n。

## 2. 订单短号

### 2.1 迁移 055（与第 3 节合在一个迁移文件里）

```sql
CREATE TABLE order_number_counters (
  site_id text NOT NULL,
  day date NOT NULL,
  last_value integer NOT NULL CHECK (last_value >= 0),
  PRIMARY KEY (site_id, day)
);
```

### 2.2 生成规则

- 位置：`services/core/src/ordering.ts:71`。现在的写法是 `` `LP-${orderId.toUpperCase()}` ``。**只在 LP 站点**改为新格式；ONCE 保持原样。
- 在插入订单的**同一个事务**里取号：

  ```sql
  INSERT INTO order_number_counters(site_id, day, last_value) VALUES ($1, $2, 1)
  ON CONFLICT (site_id, day) DO UPDATE SET last_value = order_number_counters.last_value + 1
  RETURNING last_value
  ```

  靠行锁保证并发时不会重号。订单失败回滚时流水号一起回滚，因此**允许出现空号**，报告里要写明这一点。
- `day` 按 **Asia/Shanghai** 时区计算，和提交 `fce5f82` 统一的店铺切日时区保持一致。复用那次的实现，不要另写一套。
- 格式：`LP` + `YYMMDD` + 至少 4 位流水号，不足 4 位左边补 0。当天超过 9999 单时自然变成 5 位，不要截断。
- `order_number` 原有的 `UNIQUE` 约束保留。新旧两种格式不会撞号，因为老订单号都含 `-`。
- **其他生成订单号的地方不改**：`agent-inventory.ts`、`holding-batch.ts` 是冻结的旧代码；充值单号见 `recharge.ts`。在报告里列出这些地方，留待以后决定。

### 2.3 搜索

在代理端 `pc/shop/sales?q=`、Ctrl K、管理后台的订单搜索中：

- 新格式：不区分大小写，支持**完整匹配和前缀匹配**，至少输入 6 个字符，例如 `LP2611`。
- 老格式：保持第 2 轮打磨后的行为，不要退化。
- 如果第 2 轮已经实现了前缀搜索，直接复用；不要重复实现，也不要与它冲突。

## 3. 用户编号

### 3.1 迁移 055（续）

```sql
CREATE SEQUENCE users_public_no_seq START 100001;
ALTER TABLE users ADD COLUMN public_no bigint UNIQUE;
-- 回填：按 created_at, id 的顺序给现有用户依次发号
UPDATE users u SET public_no = s.no FROM (
  SELECT id, nextval('users_public_no_seq') AS no FROM (SELECT id FROM users ORDER BY created_at, id) t
) s WHERE u.id = s.id;
ALTER TABLE users ALTER COLUMN public_no SET DEFAULT nextval('users_public_no_seq'),
  ALTER COLUMN public_no SET NOT NULL;
```

注意事项：

- 回填依赖 `ORDER BY` 时，`nextval` 的调用顺序要可靠。执行前先在只读事务中验证，或者改用 `row_number()` 加 `setval` 的写法，保证编号按创建时间排序、并且是连续的。
- 先查清 `users` 上的触发器，以及应用角色 `lp_v42_app` 对这个序列需不需要 `USAGE` 权限。参照现有迁移给 app 角色授权的写法补齐。
- 有冲突就停下来汇报。

### 3.2 显示与搜索

- 契约里的用户视图增加 `publicNo: number`，前端统一显示成 `U100023`，写一个公共格式化函数。
- **只在管理端使用：** 后台用户列表、用户详情、订单详情的“用户”字段都改为显示 `U` 编号，UUID 放进“复制完整 ID”或折叠的详情里。
- 后台用户搜索支持输入 `U100023` 或 `100023`。
- 代理端看到的买家**仍然用 8 位短码**。代理不能看到买家的 `U` 编号，因为这个编号是可以枚举的。

## 4. 验收

### 4.1 集成测试

在 `scripts/itest/cases.ts` 中新增：

| # | 用例 | 预期 |
|---|---|---|
| N1 | 同一天连续下 3 单 | 订单号分别是 `LP<今天>0001`、`0002`、`0003` |
| N2 | 并发下 10 单 | 订单号全部不同；失败的单不占号，或者只留下空号，但绝不重号 |
| N3 | 跨日 | 用可注入的时钟，或者直接在 SQL 里传入日期参数，验证新的一天从 0001 开始 |
| N4 | 回填后的 `public_no` | 按 `created_at` 排序，从 100001 开始，没有重复 |
| N5 | 新建用户 | 自动获得下一个编号 |
| N6 | 订单前缀搜索 | `LP2611` 能找到当天的订单；老的长订单号仍能搜到 |
| N7 | 代理端接口 | 不返回 `publicNo` 和占位邮箱 |

### 4.2 sandbox

- 执行 055，执行输出中只应出现 055。之后只读核对：
  - 用户数、最小和最大编号；
  - 没有 `public_no` 为空的用户；
  - 订单数与执行前一致，**老订单号一条没变**（抽查 5 条）。
- 不下真实订单。新订单号的格式由集成测试证明。

### 4.3 页面

用户用 oncetest 登录后：

- 代理菜单里看不到占位邮箱，也没有“切换本站账号”；
- “在前台查看店铺”能打开前台；
- 管理后台用户列表显示 `U` 编号。

截图中如有真实号码要打码，截图不进仓库。

### 4.4 构建

`typecheck:all`、`build:all` 通过；upstream 117 / catalog 13 不变。

## 5. 提交

1. `feat(lp): short order numbers and user public numbers`：迁移 055、后端、契约、测试；
2. `feat(lp): show short ids and drop agent account switch`：前端；
3. `docs: record short ids`：总文档、`CURRENT.md`。

## 6. 汇报

1. 迁移 055 全文和执行输出；
2. 改动文件清单；
3. 测试、构建和校验的输出；
4. 4.2 的核对数字；
5. 其他未改动的订单号生成位置清单；
6. 提交哈希；
7. 收尾：
   - 在总文档 10.3 追加 RUN 记录；
   - 覆盖改写 `CURRENT.md`，在已定决定中加入本单开头的两条。
