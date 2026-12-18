# OwnLine 当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-18 · 工作区：`D:\Projects\worktrees\ownline\ownline-stripe`（`feat/stripe-recharge`，**线上完整基线**）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **域名 / 主机**：`https://getownline.com/` → `8.218.73.2`（`ownline_sandbox`，PG `max_connections=100`，`ownline-api` 3030 + **单一** `ownline-worker`，`nftables` 禁直连只放行 Cloudflare）
- **当前线上版本**：`/srv/ownline/releases/20261218-ecosystem-guide`（回滚目标 `20261215-cn-code-session-ttl`）；已启用 `OWNLINE_SHOP_BASE_DOMAINS='getownline.com'`（`*.getownline.com` 泛子域名）；已设 `OWNLINE_STRIPE_ENABLED=false` 与 `OWNLINE_STRIPE_WECHAT_ENABLED=false` 下架 Stripe
- **本次上线内容**：新增仅官方店（`!isShop`）可见的 `EcosystemGuide` 生态场景引导（分流至 NoonPing / USIMBox，零跨库迁移）与 `/app/support` 人工冷迁移指引，补齐 `packages/contracts/src/ownline.ts` 埋点枚举（零 DB 迁移）；延续 `20261215` 支付合规、中文验证码修复与 30 天买家滑动 Session
- **Android App**：`0.8.1 (27)` 已发布（`minVersionCode=25`，19.5 MB arm64，sha256 `fa166694...42edb54`，`net.ownline.app`，下载 `https://getownline.com/get`）
- **核心外部服务**：PinClode 分域（短信 `api.pinclode.net` / 其余 `pinclode.net/pingcode`）；支付 Epusdt USDT 正常运行；邮件腾讯云香港 SES（`240793`/`240808` 已过审，`240809` 待确认，Resend 已停用）
- **数据库迁移**：线上仍停在 `090_ownline_admin_ops_and_herosms_interrupt.sql`（备份 `/srv/ownline/backups/pre-090-20261210.dump`；`072` 生产未执行，代码已兼容）

## 2. 本机代码态（`feat/stripe-recharge`，已 push `origin`）
- **最新代码提交**：`08500c2`（已整合 12-15 线上基线与 Phase 3 官方店生态引导，构建与线上发布一致）

## 3. 下一步 P0
1. 评估并接入替代收款通道（如 Airwallex / PayPal Business 等），并按需决定是否恢复 OwnLine `/otp` 页面（以及是否抬高 `minVersionCode`）
2. 跟进 PC 补齐 `pc_app_` 路由映射后复测账号 41 `hk2-test`；核查 SES `240809` 审核状态

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`
