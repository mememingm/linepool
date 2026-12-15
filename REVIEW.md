# REVIEW.md — Unified OwnLine & NoonPing (`refactor/unified-main`)

Code owner review contract for AI & human reviewers on the unified GetOwnLine (`SITE_ID=ownline`) + NoonPing (`SITE_ID=duplex`) baseline (`platform-main`). Keep this file concise (≤ 100 lines); prune obsolete bullets when adding new ones.

## 1. What Counts as Project Failure (Block Release / Commit)
1. **资金、支付与账本安全**：Stripe / Payssion / Epusdt 回调必须基于原始请求体校验签名；充值入账、扣费、退款、积分发放必须幂等且具原子事务/行锁，杜绝重复入账或双花；金额与商品定价不得轻信客户端入参。
2. **站点隔离与只读基线保护**：OwnLine 始终只收不发，前端与后端注册路由均不得泄露发短信、发彩信、SIP 语音或 AI 副驾入口；NoonPing `/agent` 仅自营排障不做白标。严禁修改 `apps/ownline-web/src/vendor/**`、`public/**`、`catalog/**`、`*upstream-lock.json`；品牌素材进 `src/ownline/brand/` 以 import 使用，不进 `public/`，不得 fork 或全局覆写上游 UI 组件 CSS。
3. **并发竞态、线路错位与客户端状态**：切换线路/会话、挂断/接听、发短信/彩信时，不得因异步返回乱序或读取全局 `currentLine` 导致从旧号码/错误线路拨出或发出；Flutter (`apps/ownline_app`) 异步回调必须校验 `mounted` 与目标 ID/租约一致；OTA 更新不得阻塞启动或跳过 64 位 SHA-256 校验，新包未实测前不直接抬高 `minVersionCode`。
4. **上游错误误伤登录态 & 凭证回收缺口**：PinClode / SIP / 第三方返回 `401/403` 不得原样透传清空有效买家会话；SIP 密码轮换后不得因 `connect()` 早退继续复用旧凭证；租约到期/降档/封号/释放/重上架前不得静默跳过 SIP 吊销失败。
5. **Webhook 吞错与不可恢复状态**：入站回调查表/外键异常不得吞错后仍确认并写去重键导致消息永久丢失；未知发送结果不得错标为确定失败诱导重复发送；`STOP`/资格检查必须在入队与 Worker 执行前双检；失败 MMS 重试不得误走 SMS 接口。
6. **合规、隐私一致性与视觉红线**：严禁用户可见处出现「端到端加密 / E2EE」「OTP 零泄露」「AI 无限次」；Stripe 商品名保持中性（NoonPing 统一 `'NoonPing one-time service order'`）；隐私页/UI 承诺“用户主动开启/点击”的能力（如 AI 副驾）不得在无偏好时默认外发号码或正文；Web 后台保留既有回执视觉严禁换肤；代码变更令隐私/计费文案或文档过时须同步更新。
7. **数据库迁移与共享守卫红线**：严禁修改已有迁移；新建迁移须全盘最大编号 +1（禁填 `027`）且满足 **Expand-Contract 向后兼容**（保证线上旧版可回滚）；修改 `guard_pc_connection`、`guard_resource_binding`、`guard_provider_scope`、`guard_once_order` 或 `shops`/`orders_product_shape` 必须保留 `ownline` 与 `duplex` 分支（`site_id IN ('ownline','duplex')`）；SQL 复用参数须显式类型转换防 PG `42P08`。
8. **分页、轮询与预渲染真实性**：管理后台对账/订单/充值筛选不得仅作用于当前分页导致漏单/漏拒付；定时刷新不得清空已加载分页或让旧响应覆盖新筛选；SEO 预渲染脚本 (`seo-prerender.mjs` / `noonping-seo.mjs`) 产出与路由变更须一致。

## 2. Hard Constraints for the Reviewer
- **禁止吹毛求疵（No Nitpicking）**：不报纯格式、空格、个人命名偏好、无关重构建议。
- **严禁测试与破坏性操作**：禁止运行 `npm test` / `flutter test` / `test:points` / `test:integrations`；禁止运行破坏性 git 命令或读取 `.env*` 真密钥；默认使用 Mock，严禁直连真实 PinClode / SIP / Stripe。
- **强制证据引用**：每条发现必须引用真实核对过的 `文件路径:行号`（严禁猜测文件名或编造行号）。
- **区分历史债**：非本次 diff 引入的原有缺陷标为 `[Pre-existing]`，不阻断当前变更。
- **忽略路径**：`dist/`、`web-dist/`、`build/`、`.dart_tool/`、`node_modules/`、`*.lock`、`apps/*/src/vendor/**`、`apps/*/public/**`、`apps/*/catalog/**`、`apps/ownline_app/android/app/src/noonping/java/org/pjsip/pjsua2/**`、`output/`、`tmp/`、`deploy/`。

## 3. Risk Tier & Required Review Depth
- **HIGH**（双审：深度功能 + 独立安全资损审 + 人工精读 + 1 分钟回滚方案）：`services/core/src/payment/**`、`pc/**`、`providers/**`、`duplex/outbound.ts`、`duplex/voice.ts`、`duplex/team.ts`、`db/migrations/**`、`points-wallet.ts`、`recharge.ts`、`ownline/shop-payments.ts`、`ownline/funding.ts`、`ownline/term-pricing.ts`、鉴权/密码找回/Turnstile/管理后台、`apps/ownline_app/lib/core/api.dart`、`update_sheet.dart`、`lib/duplex/voice_engine.dart`、`dx_api.dart`、`updater.dart`、`android/**`、隐私/协议页。
- **MEDIUM**（标准功能审 + 人工核验运行证据）：`packages/contracts/**`、其余 `services/core/src/**`、`apps/ownline-web/src/ownline/**`、`apps/ownline_app/lib/**`、`apps/ownline-mobile/src/**`、`apps/duplex-web/src/**`。
- **LOW**（快速功能审 + 静态检查全绿）：纯文档、非合规敏感文案、纯样式/Shader 调整。

## 4. Required Output Format & Convergence
- **顶层摘要必填**：第一行给出 `Important: X | Nit: Y | Pre-existing: Z`（无问题明确写 `NO ISSUES FOUND`）。
- **按类合并**：同一根因在多处出现合并为一条，列出全部 `file:line`。
- **收敛上限**：最多 3 轮修-审循环；第 2 轮起只审新增增量 diff；第 3 轮仍有 `Important` 则停下重新评估方案。
