# 任务单：LP 代理工作台改版接入（前端）

**日期：** 2026-11-10 | **写给：** LP 前端执行 agent | **仓库：** `D:/llinepool`
**目标：** 把已确认的设计原型接入 `apps/linepool-web`，替换现在的 `/agent` 代理工作台。用户已确认风格，并要求“高级、丝滑”。

> 开始前先读：
> 1. 根目录 `AGENTS.md`，以及 `apps/linepool-web/AGENTS.md`；
> 2. `docs/handoff/lp-once-v41-master-plan.md` 第 9 节和 10.3 的 `RUN-20261110-llinepool-cc-12`；
> 3. 后端需求单 `docs/handoff/lp-agent-aftersales-backend-brief.md`，**含第 10 节补充**；
> 4. 设计原型 `docs/design/lp-agent-console-prototype.html`（用浏览器直接打开，全部是假数据）。参考截图在 `docs/design/lp-agent-console-shots/`。

---

## 0. 开工前确认（缺一项就停下汇报）

- [ ] 后端四个接口已经实现、能构建：`GET /pc/shop/overview`、`/pc/shop/sales`、`/pc/shop/sales/:allocationId`、`/pc/shop/deliveries`。契约在 `packages/contracts/src/pc.ts`（`agentShopOverviewSchema`、`agentSaleSchema`、`agentSaleDetailSchema`、`agentDeliverySchema` 等）。**以契约的实际字段为准**；本单和契约不一致时，按契约做，并在汇报里列出差异。
- [ ] 用户已授权分支。建议从当前分支拉 `feature/lp-agent-console`。没有授权就不建分支、不提交。
- [ ] 工作区里有上一轮未提交的前端修改（`auth/**`、`agent/pc-components.tsx`、`agent/*.css`、`agent/pc/*.tsx`、`i18n/pc-agent-messages.ts`），也有后端正在进行的修改。不要回滚、覆盖或格式化这些文件，只在它们的基础上叠加。

## 1. 硬性约束

- **改动范围：** 只改 `apps/linepool-web/src/linepool/**`。`src/app/**` 不用改：`isAgentPath` 由 `agent/navigation.ts` 的 `pcAgentPages` 驱动，新增路由只改那里即可。
- 不改 `src/vendor/**`、`public/**`、`upstream-lock.json`、`catalog-upstream-lock.json`；不重新生成锁文件。
- **组件：** 优先组合 `src/linepool/ui/*` 已有的组件。抽屉用 `ui/sheet`，搜索面板用 `ui/command` 配 `ui/dialog`，商品编辑用 `ui/dialog`，加载占位用 `ui/skeleton`，提示用现有的 `sonner`，提示气泡用 `ui/tooltip`。
  - 样式通过 `className` 加我们自己的类名实现，**不得全局覆盖这些组件原有的选择器**。
  - Sheet、Dialog 会渲染到 portal，必须把主题类显式传进去，参照 `admin.css` 里“Portals receive the same theme class explicitly”的做法。
- **侧栏：** 继续用 `ui/sidebar` 的 `Sidebar`、`SidebarMenu`、`SidebarMenuButton`、`SidebarProvider`，换上新外观。**不得照抄或重写 vendor 里的 `SidebarNav`**（图标授权未解决，见 UI AGENTS）。
- 不新增依赖，不加载外部字体或 CDN。原型里的字体栈直接沿用，与 `home/home.css` 的 `--mono`、`--serif` 一致。
- **主题：** 用 `useDisplayPreferences()` 的 `p.theme` 和 `p.toggleTheme`，不要用原型里的 `localStorage`。
- **文案：** 一律走 `p.t()`。新增中文键时，同时在 `i18n/pc-agent-messages.ts` 补英文。
- **数据请求：** 现有查询的 key 和调用不变（`pc-session`、`pc-messages`、`pc-shop`）。新查询用第 4 节规定的 key。
- 不改接口、不改业务含义：积分、价格、到期、库存的计算口径保持不变。不新增任何写操作，只沿用已有的保存商品、等待验证码、标记已读、能力开关。
- **不删除文件。** 旧页面不再挂载后，把文件列成清单交用户授权删除（见第 8 节）。
- 测试只允许 `npm run test:integration`。允许的检查：`npm run build:all`、`npm run typecheck:all`、`npm run verify:upstream --workspace @linepool/ui-react`、`npm run verify:catalog-upstream --workspace @linepool/ui-react`。

## 2. 设计规范（从原型提取）

**设计令牌：** 写在新文件 `agent/console/console.css` 中，作用域限定在 `.lp-console` 根类及其 portal 类下。

- 颜色：
  - 底色：纸色 `#efebe3`，卡片 `#f8f5ef`；
  - 文字：墨色 `#151412`；
  - 强调：信号橙 `#e8461e`；
  - 侧栏和取码台：看板黑 `#161513`；
  - 状态色：ok、info、warn、bad、mute 各有一深一浅两档。
  
  深色主题的值与原型 `:root[data-theme="dark"]` 一致。
- 圆角：卡片 16px，控件 10px，小控件 8px。
- 阴影：只用 `--shadow-1`、`--shadow-2`、`--shadow-3` 三档。
- 字体：
  - 页面标题 28px/800，问候里的名字用衬线斜体加信号橙；
  - KPI 数字 34px/700，使用 tabular-nums；
  - 号码、订单号、验证码一律用等宽字体。
- 动效：
  - 缓动统一用 `--ease: cubic-bezier(.2,.8,.2,1)` 和 `--ease-out: cubic-bezier(.16,1,.3,1)`；
  - 页面进入：子块依次上浮淡入，各延迟 40ms；
  - KPI 数字：首次加载从 0 递增，900ms；
  - 图表：柱子从底部长出，堆叠条从左展开；
  - 抽屉：右侧滑入 450ms，手机端改为从底部升起；
  - 提示：从下方弹入；
  - `prefers-reduced-motion` 下关闭全部动画，原型已有示例。
- 断点：
  - ≤1240px：12 栅格的卡片全部改为通栏；
  - ≤860px：隐藏侧栏，改用底部标签栏（总览、订单、投递、店铺、短信），抽屉改为底部弹层。

**以原型的交互为准；数据以第 4 节的映射为准。** 原型里有几处效果没有接口支撑，第 5 节逐条说明了怎么处理。

## 3. 路由与文件结构

`agent/navigation.ts` 的 `pcAgentPages` 改为下面的配置。已有路径保持不变，旧链接继续可用：

| id | 路径 | 分组 | 标题 |
|---|---|---|---|
| overview | `/agent` | 经营 | 总览 |
| sales | `/agent/sales` | 经营 | 订单与售后（新） |
| deliveries | `/agent/deliveries` | 经营 | 投递记录（新） |
| inventory | `/agent/inventory` | 资源 | 号码库存 |
| pricing | `/agent/products` | 资源 | 店铺商品 |
| messages | `/agent/messages` | 工具 | 短信取码 |
| connection | `/agent/connection` | 工具 | PC 连接 |
| settings | `/agent/settings` | 不进侧栏，从账户菜单进入 | 代理设置 |

`sales` 支持 `?id=<allocationId>`，直接打开对应订单的抽屉，便于分享和刷新后恢复。

建议的目录结构：

```
agent/console/
  ConsoleShell.tsx        外壳：侧栏、顶栏、底部标签栏、搜索面板挂载点
  ConsoleSidebar.tsx      基于 ui/sidebar，带分组和角标
  ConsoleTopbar.tsx       面包屑、搜索按钮（Ctrl K 或 /）、待处理铃铛、主题切换、账户菜单（保留现有 AdminAccountMenu 的退出和切换账号）
  CommandPalette.tsx      ui/command：订单号或号码查询，以及页面跳转
  SaleSheet.tsx           ui/sheet：订单详情、诊断结论、建议回复、时间线
  primitives.tsx          Kpi、Pill、CodePill（复制）、Ring、Sparkline、Bars、StackBar、Timeline、Empty、PeriodBar
  diagnosis.ts            诊断码和告警种类到文案、色调、图标、跳转目标的映射（第 6 节）
  console.css
  pages/Overview.tsx  Sales.tsx  Deliveries.tsx  Inventory.tsx  Shop.tsx  Messages.tsx  Connection.tsx  Settings.tsx
```

**外壳接入：** `AgentAdminShell.tsx` 的身份分流保持不变，包括上一轮做的 `PcAgentGate` 未登录、检查中、错误账号画面，以及无 PC 连接时的授权卡片。只有已登录的 PinClode 代理分支改为渲染 `ConsoleShell`。登出、刷新、标题设置的逻辑照旧迁移过去。

## 4. 数据接入

在 `api/client.ts` 增加以下方法，写法参照现有的 `pcShop` 和 `pcMessages`，用契约 schema 校验返回：

```ts
pcShopOverview(options?)                         // GET /pc/shop/overview      → dataResponseSchema(agentShopOverviewSchema)
pcShopSales(query, options?)                     // GET /pc/shop/sales         → 分页 + agentSaleSchema
pcShopSale(allocationId, options?)               // GET /pc/shop/sales/:id     → dataResponseSchema(agentSaleDetailSchema)
pcShopDeliveries(query, options?)                // GET /pc/shop/deliveries    → 分页 + agentDeliverySchema
```

查询 key 与刷新频率：

| key | 页面 | 轮询 |
|---|---|---|
| `['pc-shop-overview', userId]` | 总览、侧栏角标、铃铛 | 30 秒（后端补充第 10 节的建议） |
| `['pc-shop-sales', userId, query]` | 订单与售后、总览“最近订单”、号码详情 | 不轮询，切换筛选时请求；`placeholderData` 保留上一页，避免闪烁 |
| `['pc-shop-sale', userId, id]` | 订单抽屉 | 打开时请求，打开期间每 30 秒刷新 |
| `['pc-shop-deliveries', userId, query]` | 投递记录 | 60 秒 |
| 现有 `pc-session`、`pc-messages`、`pc-shop` | 号码、短信、商品 | 不变 |

各页面与数据的映射：

- **总览**
  - **KPI：**
    - “今日订单”取 `sales.ordersToday`，副文案用 `orders7d`；
    - “服务中的订单”取 `sales.activeServices`；
    - “投递成功率·7 天”= `delivered / (delivered + unmatched + ambiguous + failed)`，**`noBuyer` 不计入**，分母为 0 时显示“—”，旁边注明“X 条已送达买家”；
    - “待处理问题”= `alerts` 的 count 之和，其中影响收码的（第 6 节标为 bad 的种类）单独标红。
  - **待处理列表：** `alerts` 按后端给的顺序展示，标题、说明、色调、跳转按第 6 节映射。`samples` 可以作为悬停预览，可选。
  - **投递结果：** 来自 `delivery7d`。“未识别”= unmatched + ambiguous。
  - **订单趋势：** 见第 5 节 B1。
  - **号码库存：** 来自 `pc-session` 的 `numbers`，沿用现有的 `numberState()`。
  - **店铺货架：** 来自 `pc-shop`。
  - **最近订单：** `pcShopSales({ pageSize: 6 })`。
- **订单与售后：** `pcShopSales`。
  - 状态标签对应 `status`；“号码先到期”对应 `risk=RESOURCE_EXPIRES_BEFORE_SERVICE`；“号码下线”对应 `risk=RESOURCE_UNAVAILABLE`。
  - 平台筛选对应 `platformId`；搜索框对应 `q`，输入防抖 200ms。
  - 每行状态标签只依据 `risks` 和 `serviceStatus`：有 `RESOURCE_UNAVAILABLE` 时为 bad，有 `RESOURCE_EXPIRES_BEFORE_SERVICE` 时为 warn，否则显示服务状态。
  - 服务期进度条用 `serviceStartsAt`、`serviceExpiresAt` 计算；`resourceExpiresAt` 早于服务结束时，在进度条上画红色刻度。
  - 买家列显示 `#${buyer.ref.slice(0,6)}`，提示“同一编号表示同一个买家”。
- **订单抽屉：** `pcShopSale(id)`。
  - 主结论：取 `diagnosis` 里按第 6 节优先级排第一的码；其余的码作为小标签列出。
  - **建议回复：** 前端模板，见第 6 节，可一键复制。
  - 时间线直接渲染 `timeline`：`MESSAGE` 条目显示发信方、内容、验证码（可复制）和 outcome 标签；`deliveredToThisOrder` 为真时，标题写“验证码已投递给买家”；有 `attempt` 时显示“第 N 次 · X 分钟后重试”或“已尝试 N 次”。
  - 底部按钮：“复制订单信息”，以及“查看号码”（跳到号码库存并选中该号码）。
- **投递记录：** `pcShopDeliveries`。
  - 结果筛选对应 `outcome`；“未识别”要同时查 UNMATCHED 和 AMBIGUOUS。后端只接受单个值时，前端发两次请求合并，或只查 UNMATCHED，并在汇报中说明。
  - 默认时间范围近 7 天，提供 7 天和 30 天两档切换（后端单次跨度最多 31 天）。
  - `allocationId` 不为空时，整行可点击，打开订单抽屉。
- **号码库存：** 数据仍来自 `pc-session`，照搬原型的标签筛选、表格和右侧详情。
  - 详情里的“订单”用 `pcShopSales({ q: phoneNumber, pageSize: 5 })`；
  - “最近短信”用现有的 `usePcMessages({ numberId })`。
- **店铺商品：** 数据仍来自 `pc-shop` 和 `pcSaveShopProduct`。
  - 卡片上的上下架开关调用现有的保存接口（带全部字段，只翻转 `isActive`），乐观更新，失败时回滚并提示错误；
  - 被平台下架的商品禁用开关；
  - 编辑弹窗右侧显示前台预览，规则沿用现有表单：国家、平台、时长创建后不可改。
- **短信取码：** 现有 `MessagesPage` 的等待、已读逻辑整体保留，**`toggleWait` 和 `requestWait` 的排队与清理逻辑不得改动**，只换外观：上方是深色取码台（最新验证码翻牌、号码选择、倒计时、开始和停止），下方是短信流。
- **PC 连接、代理设置：** 沿用现有逻辑，换新外观。代理设置从顶栏账户菜单进入。

**搜索面板（Ctrl K 或 `/`）：**
- 输入为空时：显示最近 3 单和全部页面；
- 输入内容时：去抖后调用 `pcShopSales({ q, pageSize: 6 })`，同时用本地 `pc-session.numbers` 匹配号码（至少 3 位）；
- 回车打开订单抽屉或号码详情。

## 5. 原型中暂无接口支撑的部分

| 编号 | 原型效果 | 本期做法 | 后续 |
|---|---|---|---|
| B1 | 订单趋势（7/14/30 天柱状图）、今日订单旁的小折线 | 用 `pcShopSales({ pageSize: 100 })` 在前端按天统计；样本不完整时注明“仅统计最近 100 单”，做法参照现有 `OverviewPage` 的 `codeVolume` | 请后端在 overview 增加 `ordersByDay`，单独提需求 |
| B2 | 号码表的“在售平台”列 | 本期不做，删掉该列 | 后端在 sales 支持 `numberId` 过滤，或在 session 号码上附带在服务的平台 |
| B3 | “较昨日 ±N” | 不做，改为显示“近 7 天 N 单” | 随 B1 一起 |
| B4 | 商品卡“近 30 天售出” | 不做，换成“价格 / 可售”两格 | 后端在 shop 产品视图附带销量 |
| B5 | 订单列表“收码异常”快捷筛选 | 不做（诊断只在详情接口里返回） | 视需要再加列表级诊断 |
| B6 | 短信流每条的投递结果标签 | `pc-messages` 不含 outcome，短信页不显示；需要看结果的去投递记录页 | — |
| B7 | “3 天内结束”计数 | 不做 | — |

## 6. 诊断码与告警映射（写进 `diagnosis.ts`，文案全部走 i18n）

**诊断优先级（主结论取排在最前的）：**
1. `SHOP_SUSPENDED_WITH_ACTIVE_SERVICES`
2. `CONNECTION_STALE`
3. `DELIVERY_FAILING`
4. `RESOURCE_UNAVAILABLE`
5. `MESSAGE_UNRECOGNIZED`
6. `NO_MESSAGE_RECEIVED`
7. `RESOURCE_EXPIRES_BEFORE_SERVICE`
8. `MESSAGE_FOR_OTHER_PLATFORM`
9. `SERVICE_ENDED`
10. `DELIVERED_OK`

| code | 色调 | 标题 | 说明 | 建议回复买家（{订单号}、{号码}、{平台}、{时间} 为占位符） |
|---|---|---|---|---|
| SHOP_SUSPENDED_WITH_ACTIVE_SERVICES | bad | 店铺已停用，买家收不到码 | 店铺停用后不再投递验证码，请联系平台处理仍在服务期内的订单。 | 您好，订单 {订单号} 目前无法自动接收验证码，我们已联系平台处理，处理完成后会第一时间通知您。 |
| CONNECTION_STALE | bad | PC 连接没有在同步 | 本站最近没有从你的 PC 拉到新数据，所以看不到新短信。请到“PC 连接”检查或重新授权。 | 您好，订单 {订单号} 的接码通道正在恢复中，请稍候几分钟再重新获取验证码。 |
| DELIVERY_FAILING | bad | 验证码到了，但还没投递成功 | 号码已经收到这一平台的短信，系统正在自动重试。连续失败会由平台管理员处理。 | 您好，订单 {订单号} 的验证码已经到达，系统正在重新发送到您的订单页面，请 2–3 分钟后刷新查看。 |
| RESOURCE_UNAVAILABLE | bad | 号码在上游已下线 | 号码在 PC 上缺失或离线，买家目前收不到新验证码。请在 PC 检查号码状态。 | 您好，订单 {订单号} 使用的号码暂时无法接收短信，我们正在处理，完成后会第一时间通知您。 |
| MESSAGE_UNRECOGNIZED | warn | 收到了短信，但没识别出平台 | 短信不符合任何平台的识别规则，没有投递给买家。可以反馈给平台补充规则。 | 您好，订单 {订单号} 的号码收到了一条短信，但无法确认来自 {平台}。请确认在 {平台} 填写的号码正确，并重新获取一次验证码。 |
| NO_MESSAGE_RECEIVED | warn | 服务期内还没有收到任何短信 | 多数情况是买家还没在平台点“发送验证码”，或填写的号码有误。 | 您好，订单 {订单号} 的号码 {号码} 目前还没有收到短信。请在 {平台} 确认填写的是这个号码，然后点击“发送验证码”，验证码会自动显示在订单页面。 |
| RESOURCE_EXPIRES_BEFORE_SERVICE | warn | 号码会比服务先到期 | 号码资源到期早于买家的服务结束，到期后买家收不到码，请尽快在 PC 续期。 | （不提供回复，这是代理自己要处理的事） |
| MESSAGE_FOR_OTHER_PLATFORM | info | 收到的是其他平台的短信 | 服务期内的短信来自其他平台，不属于这笔订单。 | 您好，订单 {订单号} 对应的是 {平台} 验证码服务，请在 {平台} 重新获取验证码，验证码会自动显示在订单页面。 |
| SERVICE_ENDED | info | 服务已结束 | 服务期已经结束，号码不再为该买家接收验证码。 | 您好，订单 {订单号} 的服务已于 {时间} 结束，如需继续使用请重新下单。 |
| DELIVERED_OK | ok | 验证码已成功投递 | 验证码已经自动投递到买家的订单页面。 | 您好，订单 {订单号} 的验证码已于 {最近投递时间} 发送到您的订单页面，请刷新订单详情查看。 |

时间线 outcome 标签：DELIVERED 已投递（ok），NO_BUYER 无对应买家（mute），UNMATCHED 未识别平台（warn），AMBIGUOUS 无法判定（warn），RETRYING 重试中（info），FAILED 投递失败（bad），PENDING 处理中（mute），NOT_PROCESSED 未处理（mute，提示“早于投递功能启用或店铺未启用”）。

**告警种类：** 每种都给出色调、标题、说明和点击后的去向。

| kind | 色调 | 标题 | 说明 | 点击去向 |
|---|---|---|---|---|
| SHOP_SUSPENDED_WITH_ACTIVE_SERVICES | bad | 店铺已停用，仍有服务中的订单 | 这些买家收不到码，请联系平台 | sales，`status=ACTIVE` |
| CONNECTION_STALE | bad | PC 连接没有在同步 | 新短信进不来，请检查连接 | connection |
| RESOURCE_EXPIRES_BEFORE_SERVICE | bad | 号码会比服务先到期 | 到期后买家收不到码，请去 PC 续期 | sales，`risk=…` |
| RESOURCE_UNAVAILABLE | bad | 已售号码在上游下线 | 买家当前收不到新验证码 | sales，`risk=…` |
| DELIVERY_FAILED | bad | 验证码投递失败 | 已停止自动重试，等待平台管理员处理 | deliveries，`outcome=FAILED` |
| DELIVERY_RETRYING | info | 正在重试投递 | 一般几分钟内完成 | deliveries，`outcome=RETRYING` |
| UNMATCHED_RECENT | warn | 短信没识别出平台 | 近 7 天，可反馈平台补充识别规则 | deliveries，`outcome=UNMATCHED` |
| LOW_STOCK | warn | 商品库存偏低 | 可售号码 ≤ 3，卖完后买家无法下单 | pricing |
| PRODUCT_HELD | warn | 商品被平台下架 | 查看下架原因 | pricing |
| CONNECTION_ATTENTION | warn | PC 连接需要处理 | 授权异常或需要重新授权 | connection |

侧栏“总览”角标和顶栏铃铛的红点，只统计色调为 bad 的告警。

## 7. 状态与体验清单（每页都要做到）

- **首次加载：** 骨架屏，形状与最终布局一致，避免跳动。后续刷新只更新内容，不再整页闪烁。
- **错误：** 用现有的 `pcError()` 和 `State`。`RATE_LIMITED` 显示“操作太频繁，请稍后再试”，带重试按钮；局部请求失败只影响所在卡片。
- **空状态：** 每张卡片、每个表格都有图标、一句话说明和下一步操作，原型里有示例。没有店铺（`overview.shop === null`）时，总览的经营类卡片换成一张“尚未开店，开店由平台管理员操作”的说明卡。
- **键盘：** Ctrl K 或 `/` 打开搜索；Esc 关闭抽屉或弹窗；抽屉和弹窗要锁定焦点，关闭后焦点回到触发元素（`ui/sheet` 和 `ui/dialog` 自带）。
- **复制：** 验证码、订单信息、建议回复都能一键复制，并提示“已复制”。
- **手机端：** 底部标签栏，未读或告警数量显示为角标；表格的次要列隐藏；抽屉改为底部弹层。
- **深色模式：** 每一页都要截图核对。
- 不出现横向滚动条，宽表格除外，且只允许在卡片内部滚动。

## 8. 分阶段与提交

每个阶段完成后，都要依次：
1. 跑 `build:all`、`typecheck:all` 和两项 upstream 校验；
2. 截图：浅色 1440px、深色 1440px、手机 390px；
3. 提交（须用户授权）。

1. **P1 外壳与总览：** console.css 和 primitives、外壳、侧栏、顶栏、底部标签栏、搜索面板、总览页、订单抽屉。
2. **P2 售后：** 订单与售后页、投递记录页。
3. **P3 资源与工具：** 号码库存、店铺商品（含编辑弹窗）、短信取码、PC 连接、代理设置。
4. **P4 收尾：**
   - 补齐 i18n 英文并检查英文界面；
   - 检查 reduced-motion；
   - 统一走一遍空、错、加载三种状态；
   - 列出待删除文件清单，交用户授权：预计是 `agent/pc/*.tsx` 旧页面、`AgentSidebar.tsx`、`AgentTopbar.tsx`、`agent-center.css` 和 `pc.css` 中不再使用的部分、`legacy-shared.tsx`、`subagent-shared.tsx`、`SettlementOrderDrawer.tsx`。以 `grep` 确认无引用为准。

## 9. 验收

1. 检查全部通过：`npm run build:all`、`npm run typecheck:all`；`npm run verify:upstream --workspace @linepool/ui-react` 结果 117 个文件未变，`npm run verify:catalog-upstream --workspace @linepool/ui-react` 结果 13 个文件未变。
2. `git diff --stat` 只涉及 `apps/linepool-web/src/linepool/**`、`docs/**` 和 `output/**`，不触及 vendor、public、锁文件和 `src/app`。
3. 用户在自己的浏览器里用 oncetest 登录后：
   - 总览能看到真实的告警和计数；
   - 订单与售后能看到既有的两笔店铺订单（Google、Telegram）；
   - 打开订单抽屉能看到诊断和时间线；
   - 搜索订单号能直接打开抽屉。

   PinClode 登录由用户完成，执行者不得自动化登录。
4. **原有功能不回退：**
   - 等待新验证码、停止等待、离开页面自动结束等待；
   - 标记已读；
   - 新增和编辑商品，平台下架的商品不能上架；
   - 能力开关、重新授权、退出登录、切换本站账号；
   - 普通用户访问 `/agent` 仍然显示入口卡片。
5. 截图对照原型：与 `docs/design/lp-agent-console-shots/` 的观感一致，第 5 节列出的差异除外。

## 10. 汇报与收尾

- 报告写到 `output/reports/lp-agent-console-frontend-YYYYMMDD.md`，包含：
  - 各阶段改动；
  - 与契约或本单的差异；
  - B1–B7 的实际处理；
  - 截图路径（截图里的号码和验证码要打码）；
  - 检查输出；
  - 待删除文件清单；
  - 未完成项。
- 更新总执行文档第 9 节（R4 一行），并在 10.3 追加 RUN 记录。
- 遇到以下情况先停下汇报：需要改 `src/app`、vendor 或锁文件；需要新增依赖；需要改后端或契约；需要删除文件；需要改变业务口径。
