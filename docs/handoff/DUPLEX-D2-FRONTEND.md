# Duplex D2 任务单：前端骨架与"信号几何"设计规范

日期：2026-11-16。下发人：Claude（指挥）。执行位置：worktree `D:\duplex`，分支 `feature/duplex`。
先读：根 `AGENTS.md`（本分支版本）→ `docs/handoff/DUPLEX-SITE-PLAN.md` → 本文。
视觉依据（用户已选定 C · 信号几何）：`output/design/duplex-concepts/C-home.html`、`C-thread.html`。画面以这两张为准，本文的规范优先于画面里的个别像素。

## 0. 目标

新建 `apps/duplex-web`：一个全新的 React 前端，做出"信号几何"风格的组件库和买家主流程页面。**收短信、收验证码是核心功能**，发送界面先做好，但在 D3 之前发送按钮显示"即将开放"。

## 1. 边界

- 只新建：`apps/duplex-web/**`；根 `package.json` 的 workspaces 加 `apps/duplex-web`，并新增 `duplex:web:dev|typecheck|build` 三条脚本。
- **不复制** `apps/ownline-web` 或 `apps/once-web` 的界面代码、样式、vendor 和上游锁文件。可以参考 `apps/ownline-web/src/ownline/api.ts`、`session.ts`、`i18n.ts` 的**接口调用方式**，在新应用里重新写。
- 依赖：只用根 `package-lock.json` 里已有的版本（react 19、vite 7、@vitejs/plugin-react、typescript ~5.9、@tanstack/react-query 5、zod 4、motion、clsx）。**唯一允许新增的依赖**是字体包 `@fontsource-variable/archivo`（选当前最新稳定版，锁定精确版本）。不用 Tailwind、不用 Radix，也不用任何 UI 组件库：组件全部自己写。
- 不加前端 mock 数据层（OwnLine 已有决定：不展示假数据）。只有开发环境的 `/_design` 组件陈列页可以使用写死的示例数据。
- 不改 `services/**`、`packages/**`（契约如需新增，先报告，由 D1/D3 负责）。
- 不提交、不推送，不启停其他会话的服务。

## 2. 工程

| 项 | 约定 |
| --- | --- |
| 包名 | `@duplex/web` |
| 开发端口 | `5228`（`vite --host 127.0.0.1 --port 5228 --strictPort`） |
| API 代理 | `/api` 代理到 `process.env.DUPLEX_API_TARGET ?? 'http://127.0.0.1:3060'` |
| 目录 | `src/design/`（令牌、字体、基础组件）、`src/features/`（按页面分：public、buy、auth、console、thread、codes、points）、`src/lib/`（api、session、i18n、format） |
| 样式 | CSS 变量 + CSS Modules（或者每个组件一个普通 `.css`），不用 CSS-in-JS |
| 契约 | 接口类型和 zod schema 从 `@linepool/contracts` 的 ownline 部分导入 |
| 字体 | Archivo 用 `@fontsource-variable/archivo` 本地打包；**不从 Google Fonts 加载**（国内用户访问不稳定）。正文用 Inter（`@fontsource/inter`，已在锁文件里）。中文回退到系统字体：`"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif` |

## 3. 设计规范：信号几何

### 3.1 原则

1. **号码是主角。** 号码、末四位、验证码一律用超宽、超粗的 Archivo 大字。
2. **结构靠线，不靠卡片。** 用 1.5px 墨线分区。圆角为 0，不用阴影、渐变和毛玻璃。
3. **一种电光蓝。** 蓝色只用于"发出、选中、主要操作"这三类东西，其余全部是墨黑和纸色。
4. **状态用几何表示。** 不用表情符号，不用彩色徽章。

### 3.2 令牌（`src/design/tokens.css`，变量名照写）

| 变量 | 浅色 | 深色 | 用途 |
| --- | --- | --- | --- |
| `--dx-ground` | `#EDEDE6` | `#0B0B0C` | 页面底色 |
| `--dx-paper` | `#F7F7F2` | `#151517` | 输入框、收到的消息 |
| `--dx-ink` | `#0B0B0C` | `#EDEDE6` | 正文、分隔线 |
| `--dx-ink-2` | `#33333A` | `#C4C4CC` | 次要正文 |
| `--dx-muted` | `#4A4A52` | `#A3A3AD` | 标签、时间 |
| `--dx-off` | `#C9C9C1` | `#2C2C31` | 未点亮的刻度 |
| `--dx-signal` | `#2B2BFF` | `#7373FF` | 电光蓝 |
| `--dx-signal-press` | `#1515B8` | `#9A9AFF` | 按下、悬停 |
| `--dx-on-signal` | `#FFFFFF` | `#0B0B0C` | 蓝底上的文字（深色模式用黑字以保证对比度） |
| `--dx-rule` | `1.5px` | 同 | 分隔线粗细 |

- 深色模式：跟随 `prefers-color-scheme`，并允许 `html[data-theme]` 手动覆盖。
- 白标：代理店只覆盖 `--dx-signal` 和 `--dx-signal-press`（由店铺主色生成）。生成后必须检查文字对比度 ≥ 4.5:1，不达标时自动加深或减淡。

### 3.3 字体层级

| 名称 | 字体 | 设置 | 用途 |
| --- | --- | --- | --- |
| `numeral-xl` | Archivo | `font-stretch:125%; font-weight:900; letter-spacing:-0.03em; font-size: clamp(72px, 13.6vw, 196px); line-height:.92` | 首页整屏号码 |
| `numeral-thin` | Archivo | 同上但 `font-weight:300` | 号码末段的对比 |
| `numeral-l` | Archivo | `125% / 900 / clamp(40px,5vw,72px)` | 对方号码末四位 |
| `numeral-m` | Archivo | `110% / 800 / 34–44px; letter-spacing:.08em` | 验证码、列表末四位 |
| `label` | Archivo | `font-stretch:80%; 12–13px; letter-spacing:3px` | 区块标签（中英都可） |
| `h1` | 系统中文字体 | `font-weight:900; clamp(36px,4.2vw,60px); line-height:1.1` | 中文大标题 |
| `body` | Inter + 中文回退 | `16–18px; line-height:1.6–1.75` | 正文 |

### 3.4 组件（`src/design/`，每个都要进 `/_design` 陈列页）

| 组件 | 要点 |
| --- | --- |
| `NumberDisplay` | 把 `+1XXXXXXXXXX` 拆成 3-3-4 三段；可指定哪一段高亮成蓝色、哪一段用细体。切换号码时每一位数字"翻滚重组"（逐位错开 30ms，总时长 ≤ 400ms） |
| `SignalBars` | 一根竖线一条短信：收到为墨黑，发出为蓝色；高度表示正文长度；新消息到达时右端长出一根新竖线 |
| `StatusGlyph` | 四种状态，SVG 绘制：空心圆 = 排队中（QUEUED）；半实心圆 = 发送中（SENDING、SENT）；实心圆 = 已送达（DELIVERED）；叉 = 未送达（UNDELIVERABLE、FAILED）；虚线圆 = 结果未知（UNCERTAIN）。每个符号都配文字，不能只靠图形 |
| `AreaCodeGrid` | 区号按钮网格，选中项为蓝底，使用 `aria-pressed`；无可选号码的区号置灰并写明"暂无" |
| `QuotaTicks` | 剩余短信刻度条（50 格），右侧写数字；额度查不到时显示"暂时查不到"，不显示 0 |
| `ThreadList` / `ThreadRow` | 末四位大字 + 对方号码 + 时间 + 末条摘要；选中行整行蓝底；未读用实心小方块标记 |
| `Bubble` | 收到：纸色底加墨线框；发出：蓝底；排队中：蓝色虚线框；失败：墨线框，旁边给出"重发"按钮 |
| `CodeCard` | 墨黑底，显示最新验证码大字和来源短号，提供"复制"按钮；复制后按钮文字变成"已复制"，持续 2 秒 |
| `Composer` | 多行输入框，带 `<label>`；显示字数和"按几条计费"（GSM-7 每条 160 字、UCS-2 每条 70 字，含中文时按 70 计）；Enter 发送、Shift+Enter 换行；彩信按钮置灰，提示"彩信即将开放" |
| `Rule`、`Label`、`Button`（primary 蓝 / ink 黑 / outline 线框）、`Field`、`Select` | 按钮高度 ≥ 44px；焦点环用 2px 蓝色外框，偏移 2px |

### 3.5 动效

- 只用 `motion`。使用场景只有三个：数字翻滚、竖线生长、新消息滑入（位移 8px，加淡入）。
- `prefers-reduced-motion: reduce` 时全部改成直接切换，不做过渡。
- 首屏动效不能阻塞点击；首页的号码大字先显示最终结果，翻滚只在用户切换区号时出现。

### 3.6 响应式

- 断点：≥1200 三栏（列表 / 对话 / 详情）；768–1199 两栏（详情收成抽屉）；<768 单栏（列表 → 对话 → 详情逐层推入，顶部有返回按钮）。
- 手机宽度两侧留 16px，页面不能横向滚动；整屏号码用 `clamp` 自动缩放，不换行。

## 4. 页面（本阶段范围）

| 路由 | 页面 | 数据 |
| --- | --- | --- |
| `/` | 首页（照 `C-home.html`） | 区号与价格：`/api/ownline/catalog/*` |
| `/buy`、`/buy/:area` | 选号：区号网格 → 号码列表（每个号码用 `NumberDisplay` 小号显示）→ 确认并锁号 10 分钟（倒计时） | 照 OwnLine 现有接口 |
| `/login`、`/register`、`/forgot` | 本站账号 | 照 OwnLine 现有接口 |
| `/app` | 我的号码：每个号码一行，显示租期、保号状态、剩余短信 | 同上 |
| `/app/n/:leaseId` | **对话页**（照 `C-thread.html`）：左侧会话列表，按对方号码把收到的短信分组；中间对话；右侧对方信息、最新验证码、状态图例 | 收到的短信：OwnLine 现有消息接口；发送：D3 再接 |
| `/app/codes` | 验证码流：只显示识别出验证码的短信，按时间倒序，每条带 `CodeCard` 的复制功能 | 同上 |
| `/app/points` | 积分、充值入口、续租和保号 | 同上 |
| `/_design` | 组件陈列页，只在开发环境注册 | 写死的示例数据 |

- 代理工作台和管理后台不在本阶段（属于 D6）。
- 所有文案中英双语（`zh-CN` 默认，`en` 可切换）。页面不出现"平台"二字，不露出 SC/PC/PinClode。

## 5. 依赖与阻塞

- 页面联调需要 duplex API（3060）和本地 duplex 库，二者分别依赖 D1 完成，以及用户授权创建 `duplex_sandbox`。在这之前：组件、`/_design`、页面布局和接口客户端都可以先做；联调与验收第 6 节的第 4 条留到之后。
- 不要为了联调临时把代理指向 OwnLine 的 3030，两站的 Cookie 和 Origin 都不同。

## 6. 验收

1. 根目录执行 `npm run duplex:web:typecheck`、`npm run duplex:web:build`：退出 0。
2. `/_design` 页面能完整展示第 3.4 节的全部组件，深浅两种模式下都正常；每个组件附一张截图，放到 `output/reports/duplex-d2-screens/`。
3. 首页和对话页在 1440、1024、390 三种宽度下各截一张图，与 `C-home.html`、`C-thread.html` 对照，风格一致、无横向滚动。
4. （D1 和建库授权完成后）用真实本地 API 走一遍：选号 → 锁号 → 付款 → 收到一条 mock 短信 → 对话页显示 → 验证码页可以复制。
5. 无障碍：Tab 能走完主流程；所有图标按钮都有 `aria-label`；正文对比度 ≥ 4.5:1（浅色、深色都要检查）。
6. 首页 JS 体积（gzip）≤ 180KB，字体单独计算。

## 7. 交付

- 报告写到 `output/reports/duplex-d2-frontend-YYYYMMDD.md`：做了哪些组件和页面、截图位置、验收结果，以及与画面不一致的地方和原因。
- 更新 `docs/handoff/DUPLEX-SITE-PLAN.md` 第 5 节 D2 的状态和 `docs/handoff/DUPLEX-CURRENT.md`。
- 不提交，等用户审阅。
