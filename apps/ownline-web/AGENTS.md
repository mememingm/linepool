# OwnLine & NoonPing Web Boundaries

双站共享 React 前端（`VITE_SITE=ownline` 构建 GetOwnLine；`VITE_SITE=duplex` 构建 NoonPing 官网、`/get`、`/agent` 与 `/admin`）。仓库总规则见根目录 `AGENTS.md`，当前态见 `docs/STATE.md`。

- 端口：前端 5198（`npm run dev`）；API 目标默认 `http://127.0.0.1:3030`，用环境变量 `OWNLINE_API_TARGET` 覆盖。
- 业务代码目录：统一位于 `src/ownline/**`（含独立认证模块 `src/ownline/auth/**`）。
- 只读上游基线：`src/vendor/**`、`public/**`、`upstream-lock.json`、`catalog-upstream-lock.json`、`catalog/**`。不得修改，不得重生成 lock；用 `npm run verify:upstream` 和 `npm run verify:catalog-upstream` 核对。
- 品牌素材（`src/ownline/brand/`）以 import 方式使用，**不放进 `public/`**。
- 界面规则：使用 Beautiful UI 和 Magic UI，不修改上游组件；通过组合和已有 props 实现业务，不 fork 上游组件，不全局覆盖上游组件的 CSS 选择器。保留原有许可证和静态资源；SidebarNav 因商业图标许可证未提供而不使用。
- OwnLine 只收不发：前端不得出现任何发送短信、语音通话或 AI 副驾入口。
- 不接真实 PC、支付；不跑测试（`npm run test:integration` 例外，只能连 `_itest` 库）。build、typecheck、verify 可以运行。
