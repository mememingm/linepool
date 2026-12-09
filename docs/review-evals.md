# NoonPing Review Evals（事故与漏检回归集）

> 借鉴 Anthropic 的“Our incidents are the eval”闭环：每次出现线上故障、回滚或漏检的 P1/P2 Bug，将其记入此表，并优先固化到 `typecheck` / `pre-review-gate.ps1` / `REVIEW.md`。
> 修改 `REVIEW.md`、Review Skill 或更换评审模型时，挑 3–5 条真实案例 + 2–3 条干净 commit 重放核分。

## A. 真实缺陷回归集（Recall Cases）

> 以下首批案例直接提炼自本仓库真实历史审阅记录（[noonping-code-review-round-2.md](./noonping-code-review-round-2.md)）。

| ID | 类别 | 关键代码定位 | 缺陷本质（Reviewer 必须能抓住） | 永久防线位置 |
| :--- | :--- | :--- | :--- | :--- |
| `NP-001` | 并发竞态 / 线路错位 | `apps/ownline_app/lib/duplex/store.dart`, `voice_engine.dart` | 并发拉取 SIP 凭证时，晚返回的旧线路请求覆盖共享客户端，导致界面显示新线路却从旧号码拨出 | `REVIEW.md` #1 + `bug-patterns-checklist.md` #1 |
| `NP-002` | 异步取消缺失 | `apps/ownline_app/lib/duplex/voice_engine.dart`, `call_screen.dart` | 麦克风/权限初始化完成前点击挂断仅结束 UI，异步完成后仍继续拨出或接听已结束来电 | `REVIEW.md` #1 + `bug-patterns-checklist.md` #1 |
| `NP-003` | 上游错误透传 | `services/core/src/duplex/voice.ts`, `apps/ownline_app/lib/duplex/dx_api.dart`, `store.dart` | PinClode 返回 `401` 透传给 App，被通用拦截器误判为买家会话过期并清空有效登录态 | `REVIEW.md` #2 + `security-review-prompt.md` #1 |
| `NP-004` | 缓存早退 / 凭证轮换 | `apps/ownline_app/lib/duplex/voice_screen.dart`, `voice_engine.dart` | 同一线路已注册时 `connect()` 提前返回，轮换 SIP 密码后内置通话继续使用旧凭证 | `REVIEW.md` #3 + `bug-patterns-checklist.md` #2 |
| `NP-005` | 隐私/文档撒谎 | `apps/ownline_app/lib/duplex/store.dart`, `chat_screen.dart`, `NoonPingLegal.tsx` | 隐私页承诺用户主动点击/开启 AI，实际无偏好时默认开启并将对端号码与 15 条短信发给模型 | `REVIEW.md` #5 + `security-review-prompt.md` #4 |
| `NP-006` | Webhook 吞错丢单 | `services/core/src/ownline/pc-webhooks.ts`, `delivery.ts` | 查错号码字段且缺少 `provider_message_receipts` 外键记录，吞错后仍确认并去重导致入站彩信永久丢失 | `REVIEW.md` #4 + `bug-patterns-checklist.md` #3 |
| `NP-007` | 全局状态目标错位 | `apps/ownline_app/lib/duplex/store.dart` | 会话页发送短信读取全局 `currentLine` 而非绑定原线路，原号过期后静默切到另一条租用号发出 | `REVIEW.md` #1 + `bug-patterns-checklist.md` #1 |
| `NP-008` | 未知状态错判失败 | `services/core/src/duplex/outbound.ts`, `DuplexAdmin.tsx` | 上游可能已收单但响应丢失，资格变化后错标为 `FAILED / NOT_SENDABLE` 诱导操作员重发 | `REVIEW.md` #4 + `bug-patterns-checklist.md` #3 |
| `NP-009` | 回收吊销无兜底 | `services/core/src/duplex/voice.ts`, `ownline/maintenance.ts`, `ownline/admin.ts` | 到期/释放触发的 SIP 吊销失败被跳过，号码重上架前未检查吊销状态 | `REVIEW.md` #3 + `bug-patterns-checklist.md` #2 |
| `NP-010` | 出站资格漏检 & MMS 重试错通道 | `services/core/src/duplex/outbound.ts`, `apps/ownline_app/lib/duplex/store.dart` | `STOP` 仅入队检查未在 Worker 执行前复检；失败 MMS 重试误调 SMS 接口 | `REVIEW.md` #4 + `bug-patterns-checklist.md` #3 |
| `NP-011` | 分页本地筛选 & 轮询清游标 | `apps/ownline-web/src/ownline/admin/AdminRecharges.tsx`, `AgentShell.tsx`, `DuplexAdmin.tsx` | 仅在当前 30 条分页内本地筛选漏掉后续页拒付/退款；15s 自动刷新清空“加载更多”且旧请求覆盖新筛选 | `REVIEW.md` #8 + `bug-patterns-checklist.md` #4 |
| `NP-012` | 漏斗统计虚增 | `services/core/src/ownline/analytics-app-report.ts`, `AdminAppAnalytics.tsx` | 漏斗 SQL 未排除失败发送、未强制回复晚于发送、未绑定同一租约与联系人 | `bug-patterns-checklist.md` #4 |
| `NP-013` | 媒体代理 SSRF / XSS 与跨源泄凭据 | `services/core/src/pc/http-provider.ts`, `duplex/outbound.ts`, `apps/ownline_app/lib/duplex/dx_api.dart` | 媒体下载未校验同源路径导致 Bearer Token 泄露；返回媒体缺少 `nosniff`/CSP/`attachment`；客户端缓存 401/JSON 响应或跨源带 Cookie | `security-review-prompt.md` #1, #5 |
| `NP-014` | 档位越权与降档/封号未吊销 SIP | `services/core/src/duplex/voice.ts`, `capabilities.ts`, `ownline/recharge.ts` | 非 `VOICE` 档位仍可获取 SIP 凭据；退租/封号或从 `VOICE` 降档后未重置 `sip_revoked_at` 导致旧终端持续呼出 | `security-review-prompt.md` #1, #2 |
| `NP-015` | Android 正式签名缺失与 OTA 缺哈希 | `apps/ownline_app/android/app/build.gradle.kts`, `lib/duplex/updater.dart` | Release APK 误用 debug 证书签名；OTA 更新器未强制要求 64 位 SHA-256 导致校验被跳过 | `pre-review-gate.ps1` + `security-review-prompt.md` #3 |
| `NP-016` | SQL 参数跨类型复用 42P08 | `services/core/src/duplex/capabilities.ts` | 同一 `$2` 同时赋给 `varchar(10)` 列并与 untyped `'VOICE'` 比较，触发 PostgreSQL `42P08` 导致所有选号下单与续租报 `INTERNAL_ERROR` | `bug-patterns-checklist.md` #3 + `REVIEW.md`（复用参数须显式 `::text`/`::boolean` 或拆参） |

## B. 干净提交基线（Noise / False-Positive Control）

> 每次你修改 `REVIEW.md` 后，挑 2–3 个你确认完全没问题的历史 commit 跑一遍 Review，记录是否乱报 `Important`（目标：0 条有害误报）。

| Commit SHA | 改动简述 | 期望结论 | 最近一次重放结果 |
| :--- | :--- | :--- | :--- |
| `1760aca` | NoonPing 全盘审阅第三轮 P0/P1 安全/媒体/AI/Kotlin 修复 | `NO ISSUES FOUND` | 2026-12-09 门禁+全量编译+线上冒烟全过 |
| `5f323bc` | NoonPing 5 档能力套餐、`VOICE` 通话硬锁与独立正式签名 `0.7.23+39` | `NO ISSUES FOUND` | 2026-12-09 迁移 087+正式验签+线上 OTA 全过 |

## C. 噪音追踪（每周 1 分钟自查）

记录本周 AI Review 报出的 `Important` 评论处置比例：
- 如果 **拒绝 / 误报占比 > 25%**：立刻精简 `REVIEW.md` 或加强 `Verify before reporting` 约束。
- 如果 **线上出现新漏网 Bug**：立刻按 `NP-013` 顺序追加到表 A，并把防线左移到类型/脚本/`REVIEW.md`。
