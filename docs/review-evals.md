# OwnLine Review Evals（事故与漏检回归集）

> 借鉴 Anthropic 的“Our incidents are the eval”闭环：每次 OwnLine 线上故障、回滚或人工抓出 AI 漏检的严重问题，2 分钟记入此表，并将防线左移到 `typecheck` / `verify:upstream` / `pre-review-gate.ps1` / `REVIEW.md`。

## A. 高危缺陷回归集（Recall Cases）

| ID | 类别 | 关键代码定位 | 缺陷本质（Reviewer 必须能抓住） | 永久防线位置 |
| :--- | :--- | :--- | :--- | :--- |
| `OL-001` | 支付幂等与验签 | `services/core/src/payment/stripe.ts`, `payssion.ts`, `epusdt.ts`, `recharge.ts` | 支付 Webhook 未基于 raw body 验签，或重复回调缺少幂等锁/唯一约束导致重复充值入账 | `REVIEW.md` #1 + `security-review-prompt.md` #2 |
| `OL-002` | 站点只收不发隔离 | `services/core/src/ownline/module.ts`, `apps/ownline-web/src/ownline/**`, `apps/ownline_app/lib/**` | `ownline` 构建或路由中混入 `duplex` 出站发信、语音通话或 AI 副驾入口 | `REVIEW.md` #2 + `security-review-prompt.md` #1 |
| `OL-003` | 上游只读基线破坏 | `apps/ownline-web/src/vendor/**`, `public/**`, `*upstream-lock.json` | 误改上游 vendor/public/lock 文件导致 `verify:upstream` 或 `verify:catalog-upstream` 漂移 | `REVIEW.md` #3 + `pre-review-gate.ps1` |
| `OL-004` | 跨站点数据库守卫破坏 | `services/core/db/migrations/*.sql` | 新建迁移修改共享守卫函数时遗漏 `duplex` 或 `ownline` 分支，或修改了历史迁移/误用 `027` 编号 | `REVIEW.md` #6 + `pre-review-gate.ps1` |
| `OL-005` | 分页本地筛选漏单 | `apps/ownline-web/src/ownline/admin/AdminRecharges.tsx` | 对服务端 30 条分页结果在前端本地二次筛选，导致后续页的拒付/退款被隐藏且总数失真 | `REVIEW.md` #7 + `bug-patterns-checklist.md` #4 |
| `OL-006` | 上游 401 清空登录 & 合规词泄露 | `services/core/src/pc/**`, `apps/ownline_app/lib/core/api.dart`, `apps/ownline-web/src/ownline/**` | 上游 `401` 透传导致客户端清空有效会话；或用户可见文案出现禁用合规词（E2EE / 端到端加密 / OTP 零泄露 / AI 无限次） | `REVIEW.md` #4, #5 + `pre-review-gate.ps1` |
| `OL-007` | SQL 表别名缺失 & 跨店归属越界 | `services/core/src/ownline/analytics-insights.ts`, `status.ts`, `password-recovery.ts` | CTE 外层引用未声明别名导致接口 500；公开页按可变 `display_name` 匹配店铺或代理店密码重置错走官店 SES | `bug-patterns-checklist.md` #3 + `security-review-prompt.md` #1 |
| `OL-008` | Turnstile 伪造 Host & CSV 注入 | `services/core/src/turnstile.ts`, `apps/ownline-web/src/ownline/console/kit.tsx` | 信任未校验的 `X-Forwarded-Host` 且不核验 `payload.hostname`；导出 CSV 未中和 `=+-@` 公式前缀 | `security-review-prompt.md` #1, #5 |

> **追加新案例模板**：出现真实线上 Bug 或回滚时，按 `OL-007` 继续追加，并注明“哪一层防线本该拦住它 + 新增了什么永久防线”。

## B. 干净提交基线（Noise / False-Positive Control）

> 修改 `REVIEW.md` 或换评审模型时，挑 2–3 个确认干净的历史 commit 重放 Review，确认不产生有害误报（目标：0 条误报 `Important`）。

| Commit SHA | 改动简述 | 期望结论 | 最近一次重放结果 |
| :--- | :--- | :--- | :--- |
| `f494ac7` | OwnLine 全盘审阅 14 文件 P0/P1 修复（已上线 `20261209-audit-fixes`） | `NO ISSUES FOUND` | 2026-12-09 门禁+全量编译+线上冒烟全过 |

## C. 每周 1 分钟护栏自查
- **误报率护栏**：如果 AI 报的 `Important` 被你判定为误报/无意义超过 25%，立刻收紧 `REVIEW.md`。
- **质量护栏**：如果本周返工/回滚次数上升，把漏网 Bug 立即写入表 A，并把检查前移到脚本或类型层。
