# OwnLine web boundaries

OwnLine（专属号）前端，从 `apps/linepool-web` 原样复制而来（提交 `f8a4cfe`）。仓库总规则见根目录 `AGENTS.md`，OwnLine 现场见 `docs/handoff/OWNLINE-CURRENT.md`。

- 端口：前端 5198（`npm run dev`）；API 目标默认 `http://127.0.0.1:3030`，用环境变量 `OWNLINE_API_TARGET` 覆盖。
- 业务代码目录：
  - `src/linepool/**`：从 LP 复制来的代码，按需改造，保留目录名；
  - `src/ownline/**`：OwnLine 新写的代码一律放这里。
- 只读基线（字节必须与 `apps/linepool-web` 一致）：`src/vendor/**`、`public/**`、`upstream-lock.json`、`catalog-upstream-lock.json`、`catalog/**`。不得修改，不得重生成 lock；用 `npm run verify:upstream` 和 `npm run verify:catalog-upstream` 核对。
- 品牌素材（`src/ownline/brand/`）以 import 方式使用，**不放进 `public/`**。
- 界面规则沿用 LP：使用 Beautiful UI 和 Magic UI，不修改上游组件；通过组合和已有 props 实现业务，不 fork 上游组件，不全局覆盖上游组件的 CSS 选择器。保留原有许可证和静态资源；SidebarNav 因商业图标许可证未提供而不使用。
- OwnLine 只收不发：前端不得出现任何发送短信的入口。
- 不接真实 PC、支付；不跑测试（`npm run test:integration` 例外，只能连 `_itest` 库）。build、typecheck、verify 可以运行。
