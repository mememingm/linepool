# REVIEW.md — OwnLine (`feat/stripe-recharge`)

Code owner review contract for AI & human reviewers on the OwnLine production baseline (`ownline-stripe`). Keep this file concise (≤ 100 lines); prune obsolete bullets when adding new ones.

## 1. What Counts as Project Failure (Block Release / Commit)
1. **资金、支付与账本安全**：Stripe / Payssion / Epusdt 回调必须基于原始请求体校验签名；充值入账、扣费、退款、积分发放必须幂等且具原子事务/行锁，杜绝重复入账或双花；金额与商品定价不得轻信客户端入参。
2. **站点只收不发隔离**：OwnLine 始终只收不发，前端与后端注册路由均不得泄露任何发短信、发彩信、SIP 语音或 AI 副驾入口。
3. **只读基线保护**：严禁修改 `apps/ownline-web/src/vendor/**`、`public/**`、`catalog/**`、`upstream-lock.json`、`catalog-upstream-lock.json`；品牌素材须放 `src/ownline/brand/` 以 import 使用，不进 `public/`；不得 fork 或全局覆写上游 UI 组件 CSS。
4. **上游错误误伤登录态 & 客户端状态错位**：第三方/上游返回 `401` 不得原样透传清空有效买家登录；Flutter (`apps/ownline_app`) 异步回调必须校验 `mounted` 与目标 ID/租约一致，OTA 更新流程不得阻塞启动或接受非法下载地址，新包未验证前不直接抬高 `minVersionCode`。
5. **合规与视觉红线**：严禁用户可见处出现「端到端加密 / E2EE」「OTP 零泄露」「AI 无限次」；Stripe 商品名保持中性；OwnLine Web 后台保留既有回执视觉，严禁擅自冷石板换肤。
6. **数据库迁移与共享守卫红线**：严禁修改已有迁移；新建迁移须全盘最大编号 +1（禁填 `027`）且满足 **Expand-Contract 向后兼容**（保证线上旧版可回滚）；修改 `guard_pc_connection`、`guard_resource_binding`、`guard_provider_scope`、`guard_once_order` 或 `shops`/`orders_product_shape` 必须同时保留 `ownline` 与 `duplex` 分支。
7. **分页与管理台数据真实性**：管理后台对账/订单/充值筛选不得仅作用于前端当前分页导致漏单或漏拒付；SEO 预渲染脚本 (`seo-prerender.mjs`) 产出与路由变更须一致。
8. **文档/隐私与代码一致**：代码行为变动若令隐私政策、计费文案或 `AGENTS.md`/`REVIEW.md` 过时，必须同步标记或更新。

## 2. Hard Constraints for the Reviewer
- **禁止吹毛求疵（No Nitpicking）**：不报纯格式、空格、个人命名偏好、无关重构建议。
- **严禁测试与破坏性操作**：禁止运行 `npm test` / `flutter test` / `test:points` / `test:integrations`；禁止运行破坏性 git 命令或读取 `.env*` 真密钥；默认使用 Mock，严禁直连真实 PinClode / Stripe。
- **强制证据引用**：每条发现必须引用真实核对过的 `文件路径:行号`（严禁猜测文件名或编造行号）。
- **区分历史债**：非本次 diff 引入的原有缺陷标为 `[Pre-existing]`，不阻断当前变更。
- **忽略路径**：`dist/`、`web-dist/`、`build/`、`.dart_tool/`、`node_modules/`、`*.lock`、`apps/*/src/vendor/**`、`apps/*/public/**`、`apps/*/catalog/**`、`apps/ownline_app/android/app/src/main/java/org/pjsip/pjsua2/**`、`output/`、`tmp/`、`deploy/`。

## 3. Risk Tier & Required Review Depth
- **HIGH**（双审：深度功能 + 独立安全资损审 + 人工精读 + 1 分钟回滚方案）：`services/core/src/payment/**`、`pc/**`、`providers/**`、`db/migrations/**`、`points-wallet.ts`、`recharge.ts`、`ownline/shop-payments.ts`、`ownline/funding.ts`、`ownline/term-pricing.ts`、鉴权/密码找回/Turnstile/管理台、`apps/ownline_app/lib/core/api.dart`、`update_sheet.dart`、`android/**`、隐私/协议页。
- **MEDIUM**（标准功能审 + 人工核验运行证据）：`packages/contracts/**`、其余 `services/core/src/**`、`apps/ownline-web/src/ownline/**`、`apps/ownline_app/lib/**`、`apps/ownline-mobile/src/**`。
- **LOW**（快速功能审 + 静态检查全绿）：纯文档、非合规敏感文案、纯样式/Shader 调整。

## 4. Required Output Format & Convergence
- **顶层摘要必填**：第一行给出 `Important: X | Nit: Y | Pre-existing: Z`（无问题明确写 `NO ISSUES FOUND`）。
- **按类合并**：同一根因在多处出现合并为一条，列出全部 `file:line`。
- **收敛上限**：最多 3 轮修-审循环；第 2 轮起只审新增增量 diff；第 3 轮仍有 `Important` 则停下重新评估方案。
