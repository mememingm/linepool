# 任务单：审计修复第 2 单（管理后台：短号显示、刷新、漏投提醒、切日时区）

**下达：** 2026-11-11，指挥会话
**分支：** `feature/lp-unified-shop`
**开工时机：** 等**第 1 单**（`D:\lp-audit-fix-1-task.md`）的 3 个提交完成后再开工。开工时先用 `git log` 确认这 3 个提交已经存在。两单都会改 `packages/contracts`，而且在同一个工作目录里，所以不要同时动手。
**依据：** 审计报告 `D:/llinepool-audit-20261111/final/06-refactoring-priorities.md` 中的 P2-1、P2-4、P2-14
**开工前读：** 根目录 `AGENTS.md`、`apps/linepool-web/AGENTS.md`、`docs/handoff/CURRENT.md`

## 用户已定（2026-11-11）

1. 第一期只上 LP。ONCE 的审计项（P2-2、P2-3）**本单不做**。
2. 短信判为"未识别 / 没有买家"后，第一期**不做自动重新判定**，只做到三件事：
   - 后台**看得见**；
   - **有提醒**；
   - 告诉运营者**怎么人工处理**。
   052 表里已经写下的结果不改，也不新增重新判定队列。

## 授权范围

| 允许 | 不允许 |
|---|---|
| 修改 `apps/linepool-web/src/linepool/admin/**`（主要是 `primitives.tsx`、`AdminShell.tsx`、`ShopDeliveries.tsx`、平台规则表单所在文件）和 i18n | 修改 `admin/PcConnections.tsx`（归第 1 单）、`src/vendor/**`、`public/**`、两个 lock 文件 |
| 修改 `services/core/src/administration.ts`、`services/core/src/recharge.ts` 中的切日写法，以及 `packages/contracts/src/admin.ts` | 修改投递逻辑（`pc/shop-delivery*.ts`）、新建迁移、改变 ONCE 的行为 |
| 运行 `npm run test:integration`、`build:all`、`typecheck:all`，以及两项 upstream 校验 | 运行其他测试、push |
| 重启 LP API 一次 | 在 sandbox 上执行任何写操作 |
| 完成后分 3 个提交（见第 7 节） | 删除已跟踪的文件 |

遇到冲突或超出范围的情况，先停下来汇报。

---

## 1. 后台订单短号显示被截断（P2-1）

**问题：** `admin/primitives.tsx:55` 的 `ShortId` 用正则只保留前 8 位，所以新格式的订单号 `LP2611110042` 会显示成 `LP261111`，同一天的订单看起来全都一样。

**做法：**
- 把缩短规则抽成一个纯函数，例如 `shortDisplayId(value)`，`ShortId` 改为调用它。规则如下：

| 输入 | 输出 |
|---|---|
| 不含 `-`，且长度 ≤ 16，例如新订单号 `LP2611110042`、用户编号 `U100023` | **原样显示** |
| 旧的长订单号 `LP-3F9A0C21-6B1E-…` | 保持现有的缩短方式：前缀加 8 位，悬停时显示完整值 |
| 纯 UUID，例如审计记录里的对象 ID | 保持现有方式 |

- 用 grep 找出所有调用 `ShortId` 的地方，目前已知的有：
  - `AdminShell.tsx:207`：订单
  - `:407`：充值
  - `:634`：历史交易
  - `:678`：审计

  逐个确认显示正确，充值单号和历史交易单号的格式也要看。
- 全局搜索（Ctrl K）和订单详情里显示的订单号，也按同样的规则检查。

## 2. "刷新数据"对店铺投递页无效，失败数被重复请求（P2-4）

**问题：**
- 页头的"刷新数据"（`AdminShell.tsx:747`，`refresh` 函数）是通过递增 `revision` 来刷新数据的；
- 但 `ShopDeliveries.tsx` 用的是 TanStack Query，**没有接收 `revision`**，所以点了刷新，这一页不会更新；
- 另外，"投递失败"的数量被请求了两次：`AdminShell.tsx:552` 的 `useResource('receipts-failed-count')` 一次，`ShopDeliveries.tsx:56` 的 `failedCount` 又一次。

**做法：**
- `ShopDeliveries` 改为接收 `revision`。`revision` 变化时，让这一页的查询失效并重新请求，可以把 `revision` 放进 queryKey，也可以调用 `invalidateQueries`。
- 页头刷新按钮的"正在刷新…"状态，要等这一页的请求完成后才结束。
- 失败数量只请求一次：两处共用同一个 TanStack queryKey，或者由上层请求后传下去，二选一。
- 除了 `ShopDeliveries`，再用 grep 检查一遍：**还有没有其他使用 TanStack 的后台子页面**同样没有接 `revision`（例如店铺商品、平台、库存）。有的话一起修，并在报告里列出来。

## 3. 漏投的提醒和人工处理（用户决定 2）

### 3.1 后端：总览新增两个数

在 `administration.ts` 的 `summary()` 里新增两项，契约 `packages/contracts/src/admin.ts` 同步加上可选字段：

| 字段 | 含义 | 统计方式 |
|---|---|---|
| `recentNoBuyer` | 最近 24 小时内"识别出了平台，但当时没有有效买家"的短信数 | `shop_message_deliveries` 中 `outcome='NO_BUYER' AND occurred_at>=now()-interval '24 hours'` |
| `stalledRetries` | 重试已经过了预定时间 10 分钟还没被处理的条数。这个数大于 0，说明**补投循环没在运行** | `shop_delivery_attempts` 中 `status='RETRYING' AND next_attempt_at<now()-interval '10 minutes'` |

- 两个查询都要先用 `EXPLAIN` 确认走的是索引，或者数据量很小；**本单不加索引**。如果发现需要加索引，写进报告，留到以后处理。

### 3.2 前端：总览的提醒卡片

在 `AdminShell.tsx` 总览的提醒列表（现有的 `failedDeliveries`、`todayUnrecognized` 那一组，约 `:658-660`）里加两条：

- **`stalledRetries > 0`**：
  - 用**最高级别的颜色**；
  - 文案：「补投没有在运行，有 N 条短信卡在重试中。请检查 Worker 和补投配置」；
  - 链接到"投递失败"标签，并筛选 `outcome=RETRYING`；
  - 数量为 0 时不显示这一条。
- **`recentNoBuyer > 0`**：
  - 文案：「最近 24 小时有 N 条短信识别出了平台，但当时没有有效买家」；
  - 链接到店铺投递页，并筛选 `outcome=NO_BUYER`。

### 3.3 前端：告诉运营者怎么人工处理

- **店铺投递页**：当筛选为"未识别"或"没有买家"时，在列表上方显示一条固定说明：
  > 这类短信不会自动重新投递，修改识别规则也只影响之后收到的短信。代理在自己的工作台里能看到这条短信。如果确认是买家的验证码，请联系代理，让他转告买家。
- 每一行要能看到：**号码**、**所属代理或店铺**、**收到时间**。现在已有的字段先确认一遍；如果缺少"所属代理或店铺"，在 `shopDeliveries()` 的查询里补上，只取名称，**不要带出短信正文以外的敏感信息**。
- **平台识别规则的编辑表单**：在保存按钮附近加一行提示：
  > 修改只对之后收到的短信生效，已经判为"未识别"的短信不会重新处理。

## 4. "今天"按北京时间切日（P2-14）

**问题：** 后台很多"今天"的统计依赖数据库会话的时区（`date_trunc('day',now())`）。sandbox 的时区恰好是 `Asia/Shanghai`，但正式库不一定。

**做法：** 统一改成显式写法，和 `95070d8` 里 `overview()` 用的一样：

```sql
date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'
```

需要改的位置（以 grep 的结果为准，不要漏）：

- `administration.ts` 中 `summary()` 的 `todayOrders`、`todayRecharges`、`todayRechargePoints`、`todayUnrecognized`；
- `administration.ts` 中 `shopDeliveries()` 的 `view==='today'`（约 `:524`）；
- `recharge.ts:61` 的 `view==='today'`；
- 在 LP 代码里 grep `date_trunc('day',now())`，把其余同类写法也改掉。**ONCE 目录不动**，它已经是显式写法。

**最好**把这个表达式抽成一个共享常量或函数，放在 `services/core/src` 中合适的位置，`95070d8` 的那处也改为引用它。如果这样做会牵动太多文件，就只在本单涉及的地方使用，并在报告里说明。

## 5. 验收

### 5.1 集成测试

在 `scripts/itest/cases.ts` 中新增：

| # | 用例 | 预期 |
|---|---|---|
| G1 | 构造 1 条 25 小时前的 `NO_BUYER`、2 条 1 小时前的 `NO_BUYER` | `recentNoBuyer = 2` |
| G2 | 构造 1 条 `next_attempt_at` 在 30 分钟前的 `RETRYING`、1 条 `next_attempt_at` 在未来的 `RETRYING` | `stalledRetries = 1` |
| G3 | 把测试库的会话时区设为 `UTC`，在北京时间 00:30 左右插入一笔订单（用 SQL 传入固定时间） | 这笔订单计入北京时间的"今天"，不受会话时区影响 |
| G4 | `shopDeliveries` 查询 `NO_BUYER` | 返回所属代理或店铺的名称 |

前端的 `shortDisplayId` 不写测试脚本（规定不允许），改由第 5.2 节的页面检查来覆盖。

### 5.2 页面检查

用户已经登录管理员的浏览器，你在里面**新开标签页**操作。只看页面，不做写操作。

- [ ] 订单列表、全局搜索、订单详情：新订单号显示完整；老订单号缩短显示，悬停能看到完整值。
- [ ] 打开店铺投递页，然后点页头的"刷新数据"：网络面板里能看到这一页重新请求；按钮的转圈在请求完成后才停。
- [ ] "投递失败"的数量在一次页面加载中只请求一次。
- [ ] 总览的两条新提醒：sandbox 上没有数据时不显示。用假数据，也就是在无头浏览器里用 CDP 拦截 `/api/admin/summary`，把两个数改成大于 0，检查文案、颜色和跳转链接是否正确。
- [ ] 店铺投递页筛选"未识别"或"没有买家"时，能看到说明文字；每一行能看到号码、所属代理或店铺、收到时间。
- [ ] 平台规则编辑弹窗里能看到提示。打开之后**点取消**，不要保存。
- [ ] 深浅色模式下各看一遍，再在 390px 宽度下看一遍。

截图里的真实号码要打码，截图不进仓库。

### 5.3 构建

`typecheck:all`、`build:all` 通过；upstream 117 / catalog 13 未变；`test:integration` 全部通过（包括第 1 单新增的用例），并且没有残留的 `_itest` 库。

## 6. 汇报

1. 改动文件清单；
2. `ShortId` 的调用位置，以及每处修改前后的显示对比；
3. 第 2 节中额外发现的、同样没有接 `revision` 的页面；
4. 第 4 节中替换掉的切日写法清单；
5. 第 3.1 节两个查询的 `EXPLAIN` 摘要；
6. 测试、构建和校验的输出；
7. 提交哈希；
8. 收尾：在总文档 10.3 追加 RUN 记录；覆盖改写 `CURRENT.md`，在已定决定中写明：漏投的短信在第一期由人工处理，后台总览有"补投停摆"的提醒。

## 7. 提交

1. `fix(lp): admin summary alerts and Shanghai day boundaries`：`administration.ts`、`recharge.ts`、契约、测试；
2. `fix(lp): admin short ids, refresh and missed-delivery guidance`：前端和 i18n；
3. `docs: record audit fix 2`：总文档、`CURRENT.md`。
