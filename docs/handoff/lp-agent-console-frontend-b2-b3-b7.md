# 任务单：LP 代理工作台展示增补（前端）

> 交接对象：前端执行者。后端字段已就绪并提交（`99c015b`、`4deb382`），本单只做界面。
> 分支：`feature/lp-unified-shop`。开工前先读根 `AGENTS.md` 与 `apps/linepool-web/AGENTS.md`。

## 0. 范围与红线

- 只改 `apps/linepool-web/src/linepool/**`。禁止改 `src/vendor/**`、`public/**`、`upstream-lock.json`、`catalog-upstream-lock.json`。
- 禁止改后端、契约、迁移；本单需要的字段已经存在。
- 不新增依赖、不改路由结构、不改轮询间隔（总览/订单 30s，投递 60s）。
- 所有新增中文文案必须同时进 `apps/linepool-web/src/linepool/i18n/pc-console-messages.ts`（键是中文，值是英文）。
- 复用 `agent/console/primitives.tsx` 的 `Card` / `Chip` / `Pill` / `Empty` / `SkeletonRows`，以及 `agent/console/console.css` 既有类名，不写内联大段样式。
- 不跑测试；允许 `npm run typecheck --workspace @linepool/ui-react`、`npm run build:all`、两项 upstream 校验。提交需用户单独授权。

## 1. B3 总览「较昨日 ±N」（纯前端，最简单）

**文件**：`agent/console/pages/Overview.tsx`

**数据**：`overview.data.ordersByDay`，30 项，按日期升序，最后一项是今天：

```ts
{ date: '2026-11-11', orders: 4 }
```

**做法**：
1. 取末两项：`today = ordersByDay.at(-1)`、`yesterday = ordersByDay.at(-2)`。
2. `diff = today.orders - yesterday.orders`。
3. 显示在「今日订单」KPI 的 `foot` 区域（与「近 7 天 N 单」同行或下一行）：
   - `diff > 0`：`较昨日 +N`，tone `ok`
   - `diff < 0`：`较昨日 -N`，tone `mute`
   - `diff === 0`：`与昨日持平`，tone `mute`
4. 少于两项数据时不渲染这段。

**i18n 键**：`较昨日 +{count}`、`较昨日 -{count}`、`与昨日持平`。

**验收**：昨天有 2 单、今天 4 单时显示 `较昨日 +2`；两天都是 0 时显示 `与昨日持平`；无数据时不显示。

## 2. B7 总览「3 天内结束」（纯前端）

**文件**：`agent/console/pages/Overview.tsx`

**数据**：`overview.data.endingSoon: number`（已提交）。

**做法**：
1. `endingSoon > 0` 时，在「待处理」区加一行，或在 KPI 区加一张小卡：
   `{count} 个服务 3 天内结束`，tone `warn`，说明文案：`到期后买家收不到新验证码`。
2. 整行可点击，跳 `/agent/sales?status=ACTIVE`（与告警跳转用同一套导航方式）。
   - 这个链接打开的是**全部服务中的订单**，不只是 3 天内结束的那几单。所以链接文案要写 `查看服务中订单`，不要暗示列表里只有这几单。
   - 以后后端在销售列表的 `risk` 筛选里加上 `ENDING_SOON`，再把链接改过去。这不在本单范围内。
3. `endingSoon === 0` 时不渲染（不要显示 0）。

**i18n 键**：`{count} 个服务 3 天内结束`、`到期后买家收不到新验证码`、`查看服务中订单`。

**验收**：假数据 `endingSoon: 2` 时出现该行且可跳转；为 0 时不出现。

## 3. B2 号码库存「在售平台」列（纯前端）

**文件**：`agent/console/pages/Inventory.tsx`

**数据**：`session.numbers[].platforms`，已提交：

```ts
platforms: Array<{ id: string; name: string }>   // 可能为空数组
```

- `id` 在契约里是 `serviceSchema`，类型是任意字符串。平台由管理员配置，现在有 Telegram、WhatsApp、Google 三个，以后会扩展到 50 个以上。
  - **不要写死平台列表**，也不要按这三个值分支。
  - `PlatformLogo` 遇到不认识的 `id`，要退回显示 `name`。
- 含义：这里列的是号码“挂在哪些平台上可售”，数据来自 `number_platforms`，**不是“已售出”或“服务中”**。文案不要写成“服务中平台”。

**做法**：
1. 号码表格加一列「在售平台」，位置建议放在号码与状态之间。
2. `platforms` 为空 → 显示 `—`（用 `lp-console-faint`）。
3. 一个平台 → 平台名；多个 → 现有 `PlatformLogo` 或顿号分隔，不要换行撑高行。
4. 该列在手机端隐藏，沿用现有次要列类名 `lp-console-hide-m`。
5. 记得同步 `colSpan`（如果有空状态跨列）。

**i18n 键**：`在售平台`。

**验收**：
- 有 Telegram 的号码显示 `Telegram`；
- 没有平台的号码显示 `—`；
- 用假数据造一个不认识的平台 id（例如 `Foo`、名称“Foo 平台”），能正常显示名称，页面不报错；
- 390px 宽度下该列隐藏，并且没有横向滚动。

## 4. B4 商品卡「近 30 天售出」（纯前端，后端已就绪）

**后端已完成**（`4deb382` / `95070d8`）：`shop.products[].sales30d: number`。

口径：该商品近 30 天 **已完成** 的订单数，按 `orders.shop_product_id` 精确归因（051 已加该列与外键），不是估算；051 之前的全站订单没有商品归属，不计入。**不需要新迁移。**

**文件**：`agent/console/pages/Shop.tsx`（店铺商品页）

**做法**：
1. 商品卡/行增加一格 `近 30 天售出 {count}`；为 0 时也显示（便于识别滞销）。
2. 与现有「价格 / 可售」同层级，不新增卡片；数字用 `p.n()`。

**i18n 键**：`近 30 天售出`。

**验收**：某商品有 6 笔近 30 天完成订单时显示 `近 30 天售出 6`；新品显示 0。

## 4.1 时区问题：已查清并修好（前端无需处理）

- 取证：sandbox `SHOW timezone` = `Asia/Shanghai`，所以之前的切日恰好正确，但依赖库的会话默认值。
- 处理（`95070d8`）：`ordersToday` 与 `ordersByDay` 改为显式 `Asia/Shanghai` 切日，`generate_series` 直接生成 30 天，未来部署到 UTC 库也不会偏。
- 影响：B3「较昨日」直接读 `ordersByDay` 即可，前端不用做时区换算；`date` 字段已经是店铺时区的 `YYYY-MM-DD`。

## 5. 完成标准

依次执行并贴结果：

```bash
npm run typecheck --workspace @linepool/ui-react
npm run build:all
```

- `Upstream integrity: 117 files unchanged`
- `Catalog upstream integrity: 13 files unchanged`
- 截图：浅色 1440、深色 1440、手机 390 各一张，页面为总览和号码库存。
  - 号码库存上有真实号码，**必须打码，或者改用假数据拦截渲染**。参考 RUN-cc-12 第五轮的做法：用 CDP 拦截 `/api/*`，返回本地假数据。
  - 截图不进仓库。
- 报告中写出 4.1 节 `SHOW timezone` 的结果；
- 报告放 `output/reports/`（该目录被 Git 忽略），写清改动文件、验收证据、未做项；
- 提交前找我或用户确认授权。
