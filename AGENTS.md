# Repository boundaries

## Memory & Handoff Rules (Token-Minimal 4-Layer Harness)

- **按需启动读取**：仅当本次任务需要延续项目开发、排障或发版时，读取 `docs/STATE.md`（≤ 60 行且 ≤ 3.5 KB）并用 `git status --short` + `git log -n 5 --oneline` 核对当前代码态；闲聊、纯问答或独立文案任务不读。
- **严禁主动扫描历史**：禁止主动读取 `docs/daily/`、`docs/archive/`、`docs/handoff/`（旧长交接文档已退役）以及人类冷归档知识库 `C:\Users\27792\Documents\ping`，除非用户在当次对话中明确点名特定文件或日期。
- **短命大任务单**：跨多会话任务单在 `D:\工作文档\指挥官任务单\` 或 `docs/tasks/<slug>.md`，仅执行对应任务时按需读，完成后归档。
- **轻量收尾与防并发覆盖**：完成关键代码/发版后，① **先重读最新版 `docs/STATE.md` 再合并刷新**（一条一行短句、加新删旧，严守 ≤ 60 行且 ≤ 3.5 KB）；② 向 `docs/daily/YYYY-MM-DD.md` 追加 3–5 行摘要。纯排查或并发子窗口**只写 `docs/daily/`，不覆盖 `STATE.md`**。
- **长期跨项目规则**：通过 `magpie-memory` 按语义按需检索，不在文档里重复抄写。

## Workspace Map (`platform-main` — Unified OwnLine & NoonPing)

本目录为 **GetOwnLine + NoonPing（原 Duplex）统一收敛主线工作区**（`D:\Projects\worktrees\ownline\platform-main`，分支 `refactor/unified-main`）；仅执行用户授权范围。

- **GetOwnLine（`SITE_ID=ownline`）**：美国实体 SIM 卡长期专属号码租赁（始终只收不发），官网 `https://getownline.com/`，本地前端 5198，API 端口 3030；Android 客户端 `net.ownline.app`。
- **NoonPing（原 Duplex，`SITE_ID=duplex`）**：美国专属实体号双向短信/彩信/SIP 语音/AI 副驾与 B2B 团队工作区，官网 `https://noonping.com/`，API 端口 3060；发送、语音、AI 副驾与 B2B 模块仅在 `duplex` 注册（OwnLine 始终只收不发）。
- `apps/ownline-web/`：双站共享 React 前端（`VITE_SITE=ownline` 或 `VITE_SITE=duplex`）；NoonPing 包含官网、`/get`、`/agent` 自营供号排障台与 `/admin` 管理台。
- `apps/ownline_app/`：双端共享 Flutter Android 客户端（OwnLine 默认入口 `net.ownline.app`；NoonPing `DUPLEX_APP=1 -t lib/main_duplex.dart` → `com.noonping.app`）。
- `services/core/` & `packages/contracts/`：共享 NestJS 后端与 Zod 契约；每站独立 API + **单一** Worker。
- `apps/linepool-web/`、`apps/once-web/`、`services/once-api-legacy/`：冻结/历史站点，非本 worktree 主线勿擅动（LinePool UI 规则见 `apps/linepool-web/AGENTS.md`）。
- 根目录 `package.json`：安装、build 与 typecheck 均在仓库根目录执行。

## Global Rules

- **测试禁令**：禁止运行 `npm test`、`flutter test`、`test:points`、`test:integrations` 等测试脚本（允许 build、typecheck、`verify:upstream`、`verify:catalog-upstream`）。唯一例外：`npm run test:integration`（仅可连 `127.0.0.1` 一次性 `*_itest` 库，用完即删，禁止连 sandbox 或远程库）。
- **Git 与工作区红线**：绝对禁止 `git checkout`、`git restore`、`git reset`、`git stash`、`git clean`；未经明确授权严禁 commit、push、建分支、改 Git 配置或删除已跟踪文件。
- **合规与视觉红线**：任何用户可见界面/官网/协议严禁出现「端到端加密 / E2EE」「OTP 零泄露」「AI 无限次」；Stripe 商品名保持中性（NoonPing 统一为 `'NoonPing one-time service order'`）。OwnLine / NoonPing Web 后台均保留既有回执视觉，严禁擅自冷石板换肤；NoonPing `/agent` 仅自营排障不做白标。
- **凭证与隔离目录**：默认使用 Mock，未授权不得直连真实 PinClode/SIP/支付或写入真密钥；保持 `.env*` 忽略且绝不打印密钥。严禁触碰 `src/vendor/**`、`public/**`、`*upstream-lock.json`，严禁删改 `D:/once`、`oneoff-sms/`、`webhook-lab/`、`ccam/`、`output/`、`tmp/`、`deploy/`。
- **数据库迁移**：严禁修改已有迁移；新建前必须扫描全盘工作区取当前最大编号 +1，不填 `027` 空号。建库/执行迁移/写库操作须逐次获具体目标授权，严禁无授权操作远程库。若 `CREATE OR REPLACE` 共享守卫函数（`guard_pc_connection`、`guard_resource_binding`、`guard_provider_scope`、`guard_once_order`）或改 `shops`/`orders_product_shape`，必须保留 `ownline` 与 `duplex` 分支；专属号家族新迁移统一写 `site_id IN ('ownline','duplex')`。
- **范围与止损**：不重构无关代码、不升级依赖、不改格式化配置；若任务越界、冲突、需删跟踪文件或修复类型会改业务逻辑，立刻停止并回报。
