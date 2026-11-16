# Repository boundaries

**新会话先读 `docs/handoff/CURRENT.md`（今日现场：进度、下一步、禁区），再按其中指引开工；结束会话时覆盖改写它。**

This is a multi-application workspace. Read `docs/handoff/lp-once-v41-master-plan.md` as the current v4.2 execution authority (the filename is retained), including its progress table and latest execution records; execute only the user-authorized scope. The old S1–S8 plan is historical. LinePool UI rules are in `apps/linepool-web/AGENTS.md`.

- `apps/linepool-web/`: LinePool React frontend; port 5178.
- `apps/once-web/`: ONCE React frontend; port 5174; keep the legacy API on port 3000 until an authorized cutover. 2026-11-16 起 ONCE 停止开发（不删除、不迁移），由 Duplex 取代。
- `apps/duplex-web/`（待建）：Duplex（收发双向专属号）React 前端，端口 5228；API 端口 3060；`SITE_ID=duplex`，PC 应用 `duplex`。工作在 worktree `D:\duplex`、分支 `feature/duplex`，总方案 `docs/handoff/DUPLEX-SITE-PLAN.md`。后端复用 OwnLine 模块（专属号家族），发送模块只在 duplex 注册；OwnLine 始终只收不发。
- `apps/ownline-web/`: OwnLine（专属号）React 前端，端口 5198；API 端口 3030（尚未实现）。OwnLine 工作在 worktree `D:\ownline`、分支 `feature/ownline`，现场文件是 `docs/handoff/OWNLINE-CURRENT.md`。
- `services/core/`: shared NestJS source, originally the LinePool backend; target separate LP/ONCE instances and logical databases, with API and worker in separate processes per site. LP currently uses port 3010; record the ONCE instance port when implemented.
- `packages/contracts/`: shared TypeScript and Zod contracts.
- `services/once-api-legacy/`: copied ONCE backend; independent installation and lockfile, outside the root workspaces.
- Root `package.json` and `package-lock.json`: workspace installation and coordinating scripts. Run installation, build and typecheck from the repository root.
- Before ending an execution session, update the master plan's acceptance/progress tables and append an actual result record under section 10.3, including evidence, blockers and the next action. A chat-only report is not a completed handoff.

## Global rules

- Do not run tests, including `npm test`, `test:points`, `test:integrations`, or test scripts. Build, typecheck, `verify:upstream` and `verify:catalog-upstream` are allowed; follow the stage's explicitly required installation and generation commands.
  例外（2026-11-10 用户授权）：允许运行 `npm run test:integration`。它只能连接名称以 `_itest` 结尾、位于 127.0.0.1 的一次性数据库，运行结束即删除；不得连接 sandbox 或任何远程库；其余测试脚本仍然禁止。
- Do not commit, push, create branches or change Git configuration without explicit user authorization.
- Preserve the bytes of LinePool `src/vendor/**`, `public/**`, `upstream-lock.json` and `catalog-upstream-lock.json`. Do not regenerate upstream locks. S1 may move these directories intact.
- Do not connect real PingCode/PC, SIP or payment providers, or add real keys. Use Mock implementations. Keep local `.env*` and credentials ignored; never force-add them or print secrets.
- Do not delete content from `D:/once`, `oneoff-sms/`, `webhook-lab/`, `ccam/`, `output/`, `tmp/` or `deploy/`. `D:/once` is a read-only copy source. `oneoff-sms/` is an unrelated experiment; do not modify it.
- Preserve ONCE's existing visual style and LinePool's upstream visual components. LinePool business changes belong only in `apps/linepool-web/src/linepool/**`, using composition and existing upstream props. Preserve licenses and static resources.
- Do not refactor unrelated code, upgrade dependency versions, change formatting configuration or rename unrelated files.
- Never edit existing database migrations. Allocate new numbers after checking the current maximum across the main workspace and relevant worktrees; do not fill the historical gap at 027. Creating databases, executing migrations or imports, seeding and write-producing demonstrations require explicit authorization for the concrete local target; never run migrations on a remote database or reuse old S3 approval for a new target.
- 以后任何迁移如果 `CREATE OR REPLACE` 了 `guard_pc_connection`、`guard_resource_binding`、`guard_provider_scope`、`guard_once_order`，或者改了 `shops` 的站点约束、`orders_product_shape`，必须保留 `ownline` 和 `duplex` 分支，或者紧接着追加一条对应站点的条件迁移把分支补回来。专属号家族的新迁移统一写成 `site_id IN ('ownline','duplex')`，除非明确只属于其中一个站。
- Stop and report if work requires files outside the authorized stage, conflicts with the current decisions, needs deletion of tracked files, or a build/typecheck fix would change business logic. Respect explicit exceptions authorized in the conversation.
- The target is shared code with independently deployed LP/ONCE sites, databases, users and funds. Self-service customers use site points; agents sign in through PinClode with a trusted subject, use their own connection and may view its verification codes. The platform does not handle agent sales proceeds; wholesale purchasing, stock distribution, settlement and agent-customer site accounts are disabled/deferred, with historical tables preserved. Follow R0–R5 in the master plan; do not infer real-provider or database-operation authorization from the architecture update.
