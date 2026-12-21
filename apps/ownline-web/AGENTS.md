# OwnLine & NoonPing Web Boundaries (`duplex` Worktree)

双站共享 React 前端，在本工作区（`feature/duplex`）默认以 `VITE_SITE=duplex` 构建 NoonPing 官网、`/get`、`/agent` 与 `/admin`。仓库总规则见根目录 `AGENTS.md`，当前态见 `docs/STATE.md`（不读取已退役的 `docs/handoff/`）。

- 端口与代理：前端 5198；NoonPing 本地 API 默认 3060，OwnLine 为 3030，可用 `OWNLINE_API_TARGET` 覆盖。
- 业务目录：`src/linepool/**`（历史复用目录）与 `src/ownline/**`（共享与 NoonPing 业务代码）；品牌素材放 `src/ownline/brand/` 以 import 使用，不放进 `public/`。
- 只读上游基线：`src/vendor/**`、`public/**`、`catalog/**`、`upstream-lock.json`、`catalog-upstream-lock.json`。不修改、不重生成 lock；改动后运行 `npm run verify:catalog-upstream --workspace @ownline/ui-react`、`npm run ownline:web:typecheck` 与 `$env:VITE_SITE='duplex'; npm run ownline:web:build`。
- 界面原则：沿用 Beautiful UI / Magic UI 上游组件，通过组合与已有 props 实现业务，不 fork 上游组件，不全局覆写组件 CSS；保留原许可证，不使用 SidebarNav；管理台保留既有回执视觉。
- 站点隔离：所有发短信、彩信、SIP 语音、AI 副驾与 `/agent` 入口必须严格门控在 `VITE_SITE=duplex` 下，不得泄露到 `VITE_SITE=ownline`（OwnLine 始终只收不发）；`/agent` 仅自营排障不做白标。
