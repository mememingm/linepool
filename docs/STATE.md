# OwnLine 当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-15 · 工作区：`D:\Projects\worktrees\ownline\ownline-stripe`（`feat/stripe-recharge`，**线上完整基线**）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **域名 / 主机**：`https://getownline.com/` → `8.218.73.2`（`ownline_sandbox`，PG `max_connections=100`，`ownline-api` 3030 + **单一** `ownline-worker`，`nftables` 禁直连只放行 Cloudflare）
- **当前线上版本**：`/srv/ownline/releases/20261215-cn-code-session-ttl`（后端+前端发布版，回滚目标 `20261214-compliance-overhaul`）；已启用 `OWNLINE_SHOP_BASE_DOMAINS='getownline.com'`（Cloudflare + Nginx `*.getownline.com` 泛子域名通配）；已设 `OWNLINE_STRIPE_ENABLED=false` 与 `OWNLINE_STRIPE_WECHAT_ENABLED=false` 全面下架 Stripe 支付
- **本次上线内容**：中文验证码提取修复（支持 `G-`/`FB-` 前缀修复中文 Google 验证码漏提、补齐繁简标签与中文品牌词、`bilibili` 等紧凑句式）+ OwnLine 普通买家 Session 默认延长至 30 天（`OWNLINE_BUYER_SESSION_TTL_HOURS=720`，管理员/代理保持 24h）并在 `SessionGuard` 启用剩余 <50% 半程滑动续期（旧 24h 会话自动顺延、零迁移、无需更新 App）；延续 `20261214-compliance-overhaul` 全站支付合规大整改
- **Android App**：`0.8.1 (27)` 已发布（`minVersionCode=25` 非强制更新，19.5 MB arm64，sha256 `fa166694...42edb54`，含邮箱验证码登录、登录失败引导、通知/省电提醒条与跳系统设置、72h 临期续费卡、`Shell` 登出空安全修复与 `app_error` 帧埋点，`net.ownline.app`，下载 `https://getownline.com/get`）
- **核心外部服务**：PinClode 分域（短信 `api.pinclode.net` / 其余 `pinclode.net/pingcode`）；支付 Epusdt USDT 正常运行；Stripe 银行卡与微信支付已通过 `OWNLINE_STRIPE_ENABLED=false` / `OWNLINE_STRIPE_WECHAT_ENABLED=false` 全面下架（因 Westripa, LLC Stripe 账户关闭）；邮件腾讯云香港 SES（`240793`/`240808` 已过审，`240809` 转发待确认，Resend 已停用）
- **数据库迁移**：线上已跑至 `090_ownline_admin_ops_and_herosms_interrupt.sql`（备份 `/srv/ownline/backups/pre-090-20261210.dump`，`ownline_app` 权限与 5 项约束均已校验）；`072` 生产未执行（代码与 `090` 均已降级兼容）

## 2. 本机代码态（`feat/stripe-recharge`）
- **最新代码提交**：`f5e1ef6` + 本机未提交变更（全站支付合规大整改 + 中文验证码提取修复 + 买家 30 天滑动 Session，均已发版上线至 `/srv/ownline/releases/20261215-cn-code-session-ttl`，本地待按需 commit）
- **C 端生态 Phase 3（未提交）**：新增仅官方店（`!isShop`）可见的 `EcosystemGuide.tsx`（分流至 NoonPing/USIMBox，零跨库迁移）与 `Support.tsx` 冷迁移说明，补齐 `ownline.ts` 埋点枚举，编译全绿

## 3. 下一步 P0
1. 评估并接入替代收款通道（如 Airwallex / PayPal Business 等），并按需决定是否恢复 OwnLine `/otp` 页面（以及是否抬高 `minVersionCode`）
2. 跟进 PC 补齐 `pc_app_` 路由映射后复测账号 41 `hk2-test`；核查 SES `240809` 审核状态

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`
