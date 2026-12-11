# OwnLine 当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-11 · 工作区：`D:\Projects\worktrees\ownline\ownline-stripe`（`feat/stripe-recharge`，**线上完整基线**）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **域名 / 主机**：`https://getownline.com/` → `8.218.73.2`（`ownline_sandbox`，PG `max_connections=100`，`ownline-api` 3030 + **单一** `ownline-worker`，`nftables` 禁直连只放行 Cloudflare）
- **当前线上版本**：`/srv/ownline/releases/20261211-shops-dedupe`（代码提交 `e992c6b`，前端 `assets/index-IKagxSTB.js` / `AdminShell-C8w16gAl.js`，回滚目标 `20261211-agent-buyers-42p18-fix`）；已启用 `OWNLINE_SHOP_BASE_DOMAINS='getownline.com'`（Cloudflare + Nginx `*.getownline.com` 泛子域名通配）；维持 `OWNLINE_STRIPE_WECHAT_ENABLED=false` 临时下架微信支付
- **本次上线内容**：管理后台新增聚合「全部代理店 (`AGENTS`)」店铺范围筛选（覆盖总览/用户/号码/订单/充值/分析/历史短信）、号码页停用店铺显示店名+「已停用」徽章、左侧一级导航新增「历史短信 (`/admin/sms`)」并支持按店铺/正文关键词筛选、号码行新增「短信」直达按钮与 `Ctrl+K` 搜历史短信；0 SQL 迁移（含前序 Phase 2 100 代理加固、4 张并发索引与 Web/后端转化优化）
- **Android App**：`0.8.1 (27)` 已发布（`minVersionCode=25` 非强制更新，19.5 MB arm64，sha256 `fa166694...42edb54`，含邮箱验证码登录、登录失败引导、通知/省电提醒条与跳系统设置、72h 临期续费卡、`Shell` 登出空安全修复与 `app_error` 帧埋点，`net.ownline.app`，下载 `https://getownline.com/get`）
- **核心外部服务**：PinClode 分域（短信 `api.pinclode.net` / 其余 `pinclode.net/pingcode`）；支付 Epusdt USDT + Stripe 银行卡（`$10` 起充，拒付封号）+ Stripe 微信支付（**当前已通过 `OWNLINE_STRIPE_WECHAT_ENABLED=false` 临时下架**，恢复改为 `true` 并重启服务即可）；邮件腾讯云香港 SES（`240793`/`240808` 已过审，`240809` 转发待确认，Resend 已停用）
- **数据库迁移**：线上已跑至 `090_ownline_admin_ops_and_herosms_interrupt.sql`（备份 `/srv/ownline/backups/pre-090-20261210.dump`，`ownline_app` 权限与 5 项约束均已校验）；`072` 生产未执行（代码与 `090` 均已降级兼容）

## 2. 本机代码态（`feat/stripe-recharge`）
- **最新代码提交**：`e992c6b`（`shops.adminList` 按代理去重仅展示 1 条当前店铺 + 隐藏已有活跃官方店时的无效「设为官方店/恢复」按钮，已部署至 `20261211-shops-dedupe`）、`b19d717`、`280daea`、`0bcdf1c`

## 3. 下一步 P0
1. 排查并解决微信支付问题后，按需将 `OWNLINE_STRIPE_WECHAT_ENABLED` 恢复为 `true`（以及决定是否抬高 `minVersionCode`）
2. 跟进 PC 补齐 `pc_app_` 路由映射后复测账号 41 `hk2-test`；核查 SES `240809` 审核状态

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`
