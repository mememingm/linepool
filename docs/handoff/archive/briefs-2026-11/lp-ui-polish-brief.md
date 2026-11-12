# 交接说明：LP 代理工作台与 PinClode 登录入口页面美化

**日期：** 2026-11-10｜**写给：** 新开的 Claude 页面美化会话
**仓库：** `D:/llinepool`（npm workspaces monorepo，LP 前端在 `apps/linepool-web`）
**范围：** 仅限 ① LP 代理工作台；② 从 LP 跳转到 PinClode 登录前后的 LP 页面。ONCE、普通用户工作台、管理后台都**不在本次范围**。

> 开始前先读：`AGENTS.md`、`apps/linepool-web/AGENTS.md`、`docs/handoff/lp-once-v41-master-plan.md` 最新 10.3 记录。

---

## 1. 开工时机与分支

- **等维护任务 M1 完成并提交后再开始。** M1 会删除 `agent/` 目录下的旧代理工作台文件（`pages.tsx`、`pages/**`、`dashboard/**`、`Subagent*`、`Settlement*` 等），先后进行可避免冲突。开始时用 `git log` 确认 M1 的提交已经存在。
- 在新分支上工作：从 M1 之后的 `feature/lp-unified-shop` 拉出 `feature/ui-agent-polish`。创建分支、提交都须用户授权；不 push、不合并。
- 只改前端。需要后端或契约（`services/core`、`packages/contracts`）改动时，停下来列出需求，交给用户。

## 2. 硬性约束

- `src/vendor/**`、`public/**`、`upstream-lock.json`、`catalog-upstream-lock.json` 的字节不得改，也不得重新生成。
- 改动只能在 `apps/linepool-web/src/linepool/**` 内，通过组合与上游已有的 props 实现。
  - 不得 fork 或重写上游视觉组件，不得全局覆盖它们的 CSS 选择器；
  - 技术栈为 Beautiful UI / Magic UI；
  - `SidebarNav` 因图标授权未解决被排除，不得用重写的方式绕过；
  - 保留许可证声明与静态资源。
- 不跑测试。允许：
  - `npm run build:all`
  - typecheck
  - `npm run verify:upstream`
  - `npm run verify:catalog-upstream --workspace @linepool/ui-react`
- 不改 PC 配置，不打印凭据或 token，不新增依赖（确有需要先问用户）。
- 不改业务含义：积分、价格、到期时间、库存数字的计算与文案含义保持不变。
- 文案走现有 i18n：`i18n/pc-agent-messages.ts` 等。新增文案要同时补齐翻译键。

## 3. 本地环境

| 组件 | 地址 |
|---|---|
| LP 前端 | http://127.0.0.1:5178 |
| LP API | 127.0.0.1:3010 |

- 服务由用户启动，需要重启时先问。
- 代理登录要走真实的 120 PinClode（`120.55.75.51`）。自动化浏览器曾被拦截（`ERR_BLOCKED_BY_CLIENT`），**登录这一步请用户在自己的浏览器里完成**。登录之后的页面可以截图核对。
- 测试账号由用户提供，不要自己创建。代理账号示例：oncetest（官方店铺）。

## 4. 范围 A：代理工作台（`/agent/*`）

| 文件 | 作用 |
|---|---|
| `agent/AgentAdminShell.tsx` | 外壳、路由、未登录时的入口 |
| `agent/AgentSidebar.tsx`、`agent/navigation.ts` | 侧栏与菜单分组（“代理中心”等） |
| `agent/AgentTopbar.tsx` | 顶栏、身份（“PinClode 代理”）、账户菜单、退出 |
| `agent/pc/OverviewPage.tsx` | 代理概览：库存、套餐、接码动态 |
| `agent/pc/InventoryPage.tsx` | 号码库存 |
| `agent/pc/ShopProductsPage.tsx` | 店铺商品：定价、上下架，含“平台已下架”与下架原因 |
| `agent/pc/MessagesPage.tsx` | 短信：代理能看到自己号码上的全部短信 |
| `agent/pc/ConnectionPage.tsx` | PC 连接状态、重新授权 |
| `agent/pc/SettingsPage.tsx` | 设置 |
| `agent/pc/shared.tsx`、`agent/pc-components.tsx` | 共用片段，含 `PcLoginButton`、`PcAuthError` |
| `agent/agent-center.css`、`agent/AgentShell.css`、`agent/pc.css` | 样式 |

`agent/pc/PricingPage.tsx` 未挂载，不要改。

**关注点：**
- 信息层级：概览先给出最重要的数字；
- 表格密度与对齐；
- 空状态：没有号码、没有商品、没有短信时怎么显示；
- 加载态与错误态（包括 PC 授权失效、`RATE_LIMITED`）；
- 移动端；
- 侧栏与顶栏的一致性；
- 店铺商品表单的易用性。

## 5. 范围 B：LP → PinClode 登录入口

登录流程：
1. 代理访问 `/agent`，未登录；
2. 进入 LP 登录页 `/login?redirect=/agent`，进入代理模式；
3. 点“使用 PinClode 登录”，跳转到 PinClode；
4. PinClode 回调 LP API `/pc/auth/callback`；
5. 回到 `/agent`。失败时显示“PinClode 授权未完成：……”。

| 文件 | 可改部分 |
|---|---|
| `auth/AuthPage.tsx` + `auth/auth.css` | **只改代理模式分支**（`agentLogin` 为真时的标题、说明、PinClode 按钮区）。普通用户登录、注册的外观不变；若共用样式不得不动，先给用户看前后对比 |
| `agent/pc-components.tsx` | `PcLoginButton`：按钮、加载中、跳转中状态；`PcAuthError`：失败提示的可读性 |
| `agent/AgentAdminShell.tsx` | 未登录或登录中时的过渡画面 |
| `welcome/WelcomeLogin.tsx` | 只改“使用 PinClode 登录代理中心”入口链接的呈现 |

**明确说明：PinClode 自己的登录页由 PC 服务器（120.55.75.51）提供，不是本仓库的代码，无法修改。** 本次只美化跳转前、回来后的 LP 页面。如果用户希望 PC 登录页本身变化，需要写成需求交给 PC 方。

**关注点：**
- 让代理一眼看懂“这是代理入口、会跳到 PinClode”；
- 点击后的等待反馈，防止重复点击；
- 失败提示要说明下一步怎么做。常见错误码有 `PC_IDENTITY_MISMATCH`、`RATE_LIMITED`、授权被拒，文案通过 `apiFailureMessage` 生成，只改展示方式，不改错误码。

## 6. 工作方式

1. **先看再改。** 逐页截图，列出问题清单（层级、间距、空状态、加载与错误态、移动端、文案），按页面排序交给用户。**用户选定范围后再动手。**
2. 大范围视觉改动前，先做一个页面的小样请用户确认。
3. 每完成一组页面：构建并跑两项 upstream 校验，给出前后截图，然后单独提交（须用户授权）。
4. 结束前更新总执行文档的进度表与 10.3 记录：改了哪些页面、截图位置、未完成项。

## 7. 不要做

- 不改 ONCE、普通用户工作台、管理后台；
- 不改接口、数据流、查询逻辑（`useQuery` 的 key 与调用保持不变）；
- 不删文件（如有需要，列出来请用户授权）；
- 不碰 `functions.ask`。
