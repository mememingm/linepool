# REVIEW.md — NoonPing (`feature/duplex`)

Code owner review contract for AI & human reviewers on the NoonPing authoritative worktree (`SITE_ID=duplex`). Keep this file concise (≤ 100 lines); prune obsolete bullets when adding new ones.

## 1. What Counts as Project Failure (Block Release / Commit)
1. **并发竞态与线路错位**：切换线路/会话、挂断/接听、发短信/彩信时，不得因异步返回乱序或读取全局 `currentLine` 导致从旧号码/错误线路拨出或发出。
2. **上游错误误伤买家登录态**：PinClode / SIP / 第三方返回 `401/403` 不得原样透传给客户端导致拦截器清空有效买家会话。
3. **凭证轮换与回收缺口**：SIP 密码轮换后不得因 `connect()` 早退继续复用旧凭证；租约到期/释放/重上架前不得静默跳过 SIP 吊销失败。
4. **Webhook 吞错与不可恢复状态**：入站回调查表/外键异常不得吞错后仍返回确认并写去重键导致消息永久丢失；未知发送结果不得错标为确定失败诱导重复发送；`STOP`/资格检查必须在入队和 Worker 执行前双检；失败 MMS 重试不得误走 SMS 接口。
5. **文档/隐私页与代码撒谎**：隐私页/UI 承诺“用户主动开启/点击”的能力（如 AI 副驾），代码不得在无偏好时默认向外部模型发送号码或短信正文。
6. **合规与视觉红线**：严禁用户可见处出现「端到端加密 / E2EE」「OTP 零泄露」「AI 无限次」；Stripe 商品名必须为 `'NoonPing one-time service order'`；Web 后台禁换肤，`/agent` 仅自营排障不做白标。
7. **跨站点、数据库与 OTA 红线**：不得破坏 `ownline` 只收不发隔离；严禁改旧迁移；新建迁移须全盘最大编号 +1（禁填 `027`）且满足 **Expand-Contract 向后兼容**（保证旧版代码可回滚）；修改共享守卫函数或 `shops`/`orders_product_shape` 必须保留 `ownline` 与 `duplex` 分支（`site_id IN ('ownline','duplex')`）；Android OTA 新包未实测前不直接抬高 `minVersionCode`。
8. **分页与轮询失真**：不得仅对当前分页做本地筛选导致漏单/漏拒付；定时刷新不得清空已加载分页或让旧翻页响应覆盖新筛选。

## 2. Hard Constraints for the Reviewer
- **禁止吹毛求疵（No Nitpicking）**：不报纯格式、空格、个人命名偏好、无关重构建议；`Nit` 最多报 **5 条**，且自主修复循环仅修已验证的 `Important`，绝不自动修 `Nit`（防止无意义往返循环）。
- **严禁测试与破坏性操作**：禁止运行 `npm test` / `flutter test` / `test:points` / `test:integrations`；禁止运行破坏性 git 命令或读取 `.env*` 真密钥。
- **强制证据引用**：每条发现必须引用真实核对过的 `文件路径:行号`（严禁猜测文件名或编造行号）。
- **区分历史债**：非本次 diff 引入的原有缺陷标为 `[Pre-existing]`，不阻断当前变更。
- **忽略路径**：`dist/`、`web-dist/`、`build/`、`.dart_tool/`、`node_modules/`、`*.lock`、`apps/*/src/vendor/**`、`apps/*/public/**`、`apps/*/catalog/**`、`apps/ownline_app/android/app/src/main/java/org/pjsip/pjsua2/**`、`output/`、`tmp/`、`deploy/`。

## 3. Risk Tier & Required Review Depth
- **HIGH**（双审：深度功能 + 独立安全资损审 + 人工精读 + 1 分钟回滚方案）：`services/core/src/payment/**`、`pc/**`、`providers/**`、`duplex/outbound.ts`、`duplex/voice.ts`、`db/migrations/**`、鉴权/钱包/充值/管理后台、`apps/ownline_app/lib/duplex/voice_engine.dart`、`dx_api.dart`、`updater.dart`、隐私/协议页、`android/**`。
- **MEDIUM**（标准功能审 + 人工核验运行证据）：`packages/contracts/**`、其余 `services/core/src/**`、`apps/ownline_app/lib/**`、`apps/ownline-web/src/ownline/**`、`apps/duplex-web/src/**`。
- **LOW**（快速功能审 + 静态检查全绿）：纯文档、非合规敏感文案、纯样式/Shader 调整。

## 4. Required Output Format & Convergence
- **顶层摘要必填**：第一行给出 `Important: X | Nit: Y | Pre-existing: Z`（无问题明确写 `NO ISSUES FOUND`）。
- **按类合并**：同一根因在多处出现合并为一条，列出全部 `file:line`。
- **收敛上限**：最多 3 轮修-审循环；第 2 轮起只审新增增量 diff；第 3 轮仍有 `Important` 则停下重新评估方案。
