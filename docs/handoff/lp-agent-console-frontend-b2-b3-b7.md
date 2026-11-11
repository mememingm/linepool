# 任务单：LP 代理工作台展示增补（前端）

> 交接对象：前端执行者。后端字段已就绪并提交（`99c015b`），本单只做界面。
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
3. `endingSoon === 0` 时不渲染（不要显示 0）。

**i18n 键**：`{count} 个服务 3 天内结束`、`到期后买家收不到新验证码`。

**验收**：假数据 `endingSoon: 2` 时出现该行且可跳转；为 0 时不出现。

## 3. B2 号码库存「在售平台」列（纯前端）

**文件**：`agent/console/pages/Inventory.tsx`

**数据**：`session.numbers[].platforms`，已提交：

```ts
platforms: Array<{ id: 'Telegram' | 'WhatsApp' | 'Google'; name: string }>   // 可能为空数组
```

**做法**：
1. 号码表格加一列「在售平台」，位置建议放在号码与状态之间。
2. `platforms` 为空 → 显示 `—`（用 `lp-console-faint`）。
3. 一个平台 → 平台名；多个 → 现有 `PlatformLogo` 或顿号分隔，不要换行撑高行。
4. 该列在手机端隐藏，沿用现有次要列类名 `lp-console-hide-m`。
5. 记得同步 `colSpan`（如果有空状态跨列）。

**i18n 键**：`在售平台`。

**验收**：有 Telegram 的号码显示 `Telegram`；无平台的显示 `—`；390px 下该列隐藏且无横向滚动。

## 4. B4「商品近 30 天售出」——暂不派单

原因：现有数据模型里订单只记录地区 / 平台 / 时长，不引用 `shop_products.id`，无法唯一归因到某个商品（同平台不同时长的商品会重叠）。需要先定口径，二选一：

- 按平台统计近 30 天成功投递数（近似，不用迁移）；
- 订单增加商品引用（需要新迁移，按仓库规则需单独授权）。

口径定了再补任务单。

## 5. 完成标准

依次执行并贴结果：

```bash
npm run typecheck --workspace @linepool/ui-react
npm run build:all
```

- `Upstream integrity: 117 files unchanged`
- `Catalog upstream integrity: 13 files unchanged`
- 截图：浅色 1440、深色 1440、手机 390 各一张（总览 + 号码库存）；
- 报告放 `output/reports/`（该目录被 Git 忽略），写清改动文件、验收证据、未做项；
- 提交前找我或用户确认授权。
