# Repository boundaries

## Memory & Handoff (Token-Minimal 4-Layer Harness)

- **按需启动读取**：仅当延续项目开发、排障或发版时，读 `docs/STATE.md`（≤ 60 行且 ≤ 3.5 KB）并用 `git status --short` + `git log -n 5 --oneline` 核对当前态；闲聊或纯问答不读。
- **不扫描历史归档**：除非用户明确点名具体文件或日期，不读取 `docs/daily/`、`docs/archive/`、`docs/handoff/`（旧交接已退役）及 `C:\Users\27792\Documents\ping`，以免陈旧结论污染上下文。
- **短命大任务单**：跨多会话任务单在 `D:\工作文档\指挥官任务单\` 或 `docs/tasks/<slug>.md`，仅执行对应任务时按需读取，完成后归档。
- **轻量收尾与防并发覆盖**：完成关键代码或发版后，① 先重读最新版 `docs/STATE.md` 再合并刷新（一行一条、加新删旧，保持 ≤ 60 行 / ≤ 3.5 KB）；② 向 `docs/daily/YYYY-MM-DD.md` 追加 3–5 行摘要。纯排查或并发子窗口只写 `docs/daily/`，不覆盖 `STATE.md`。
- **长期跨项目记忆**：若当前会话已挂载 `magpie-memory` MCP 则按语义按需检索，不在仓库文档里重复抄写。

## Workspace Map (`duplex` / NoonPing Authoritative)

本目录为 **NoonPing（原 Duplex）唯一权威工作区**（`D:\Projects\worktrees\ownline\duplex`，分支 `feature/duplex`）。其他活跃工作区：`ownline-stripe`（OwnLine 线上基线）、`platform-main`（双站统一收敛主线）；`D:\ownline` 已落后。

- **站点边界**：NoonPing（`https://noonping.com/`，底层 `SITE_ID=duplex`，API 3060）为美国实体号双向短信/彩信/SIP 语音/AI 副驾产品；发送、语音与 AI 副驾仅在 `duplex` 注册（OwnLine 始终只收不发）。`/agent` 仅自营排障不做白标。
- **前端与端侧构建**：`apps/ownline-web/` 需带 `VITE_SITE=duplex` 构建 NoonPing 官网、`/get`、`/agent` 与 `/admin`；`apps/ownline_app/` 用 `DUPLEX_APP=1 -t lib/main_duplex.dart`（`com.noonping.app`）。每站独立 API + 单一 Worker；安装、build 与 typecheck 均在根目录执行。
- **冻结站点**：`apps/linepool-web/`、`apps/once-web/`、`services/once-api-legacy/` 非本工作区主线，无明确要求不改动。

## Verification Commands & Autonomous Loop

- **统一检查入口**：`powershell -ExecutionPolicy Bypass -File scripts/check.ps1 -RunChecks`（快检加 `-Fast`；Antigravity / Claude Code 的 `Stop` 钩子在改动代码后会自动运行 `-Fast` 并在失败时自动修复，最多 3 轮熔断）。
- **常用分项命令**：`npm run contracts:build` / `contracts:typecheck`、`npm run api:typecheck` / `api:build`、`npm run verify:catalog-upstream --workspace @ownline/ui-react`、`npm run ownline:web:typecheck`、`$env:VITE_SITE='duplex'; npm run ownline:web:build`、`npm run duplex:web:typecheck` / `duplex:web:build`、`apps/ownline_app` 下 `flutter analyze`。
- **端到端验证**：产品流改动按 `.agents/skills/verify/SKILL.md` 用 Mock 环境跑通 1 条主路径 + 1 条异常路径并附实证。

## Hard Boundaries (Enforced by Hooks/Deny; Kept Here for Auto-Mode Context)

- **测试边界**：不运行 `npm test`、`flutter test`、`test:points`、`test:integrations`（历史测试脚本或环境依赖易误触外部状态）；只使用上述确定性静态检查与构建。唯一例外：`npm run test:integration` 仅在获明确授权时连本机 `127.0.0.1` 一次性 `*_itest` 库并跑完即删。
- **Git 与不可逆操作**：不执行 `git checkout` / `restore` / `reset` / `stash` / `clean` / `push --force`；`commit` / `push` / 建分支 / 改 Git 配置 / 删已跟踪文件 / 修改 `deploy/` 与护栏脚本需显式授权。
- **凭据与隔离目录**：默认用 Mock，未授权不连真 PinClode / SIP / 支付或写真密钥；不读取或打印真实 `.env*`、`services/core/.local/**`、`*.jks`、`*key.properties`。不修改只读上游基线（`apps/*/src/vendor/**`、`public/**`、`catalog/**`、`*upstream-lock.json`）与隔离目录（`D:/once`、`oneoff-sms/`、`webhook-lab/`、`ccam/`、`output/`、`tmp/`）。
- **合规与视觉**：用户可见界面/官网/协议不出现「端到端加密 / E2EE」「OTP 零泄露」「AI 无限次」；Stripe 商品名统一为 `'NoonPing one-time service order'`。Web 后台保留原视觉不做换肤；`/agent` 仅自营排障不做白标。
- **数据库迁移**：不修改已有迁移；新建迁移前扫描全盘工作区取最大编号 +1（不填 `027` 空号）并保证 Expand-Contract 向后兼容，建库/执行迁移/写库须逐次获具体目标授权。修改共享守卫函数（`guard_pc_connection`、`guard_resource_binding`、`guard_provider_scope`、`guard_once_order`）或 `shops`/`orders_product_shape` 时同时保留 `ownline` 与 `duplex` 分支；专属号家族新迁移统一写 `site_id IN ('ownline','duplex')`。
- **自主执行范围**：任务内的局部实现、小决策、联动类型修正与编译自愈直接完成；仅当需要改动无关/冻结模块、改变既定业务语义、删除跟踪文件或遇到外部阻塞时停止并汇报。
