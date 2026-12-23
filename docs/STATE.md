# OwnLine 当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-23 · 工作区：`D:\Projects\worktrees\ownline\ownline-stripe`（`feat/stripe-recharge`，**线上完整基线**）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **域名 / 主机**：`https://getownline.com/` → `8.218.73.2`（`ownline_sandbox`，PG `max_connections=100`，`ownline-api` 3030 + **单一** `ownline-worker`，`nftables` 禁直连只放行 Cloudflare）
- **当前线上版本**：`/srv/ownline/releases/20261223-ui-polish`（回滚目标 `20261223-worker-conflict-fix`）；已启用 `OWNLINE_SHOP_BASE_DOMAINS='getownline.com'`（`*.getownline.com` 泛子域名）；已设 `OWNLINE_STRIPE_ENABLED=false` 与 `OWNLINE_STRIPE_WECHAT_ENABLED=false` 下架 Stripe
- **本次上线内容**：前端全站体验与交互精修（保持回执风格，零后端/DB 变更）：优化首页首屏 2 行主标题与折线内完整主 CTA、重排 `AppSection` 回执规格卡、修复 `/buy/checkout` 时长网格边线与 `TelegramFab` 回执风格及 `Escape`/外部点击关闭、重排买家总览临期预警与验证码优先级、融合 `EcosystemGuide` 回执样式、以原生 `<Modal>` 替换 `CryptoPayment` 阻塞 `window.confirm()`、补齐 `Modal`/菜单/命令面板焦点管理与降动效守卫；完整继承 `20261223-worker-conflict-fix` 后端与 `072` 清理
- **Android App**：`0.8.1 (27)` 已发布（`minVersionCode=25`，19.5 MB arm64，sha256 `fa166694...42edb54`，`net.ownline.app`，下载 `https://getownline.com/get`）
- **核心外部服务**：PinClode 分域（短信 `api.pinclode.net` / 其余 `pinclode.net/pingcode`）；支付 Epusdt USDT 正常运行；邮件腾讯云香港 SES（`240793`/`240808` 已过审，`240809` 待确认，Resend 已停用）
- **数据库迁移**：线上停在 `090_ownline_admin_ops_and_herosms_interrupt.sql`，并已于 `2026-12-23` 安全补齐 `072_ownline_sms_receipt_retention.sql`（保留 `090` `guard_receipt_allocation`，新增 `provider_events_provider_ext_msg` 索引并开启 `provider_event_receipts` 超期正文清理）

## 2. 本机代码态（`feat/stripe-recharge`）
- **最新代码提交**：`8506f7b`（工作区含未提交的 `20261222-ownline-community`、`20261223` `worker.ts`/`webhook-inbox.ts` 修复及 `20261223-ui-polish` 前端精修，均已构建并与线上发布对齐）

## 3. 下一步 P0
1. 官方店（PC 账号 `41`）8 个空闲号将于 `2026-12-31` 到期，元旦前补货或续费
2. 评估并接入替代收款通道（如 Airwallex / PayPal Business 等），并按需决定是否恢复 OwnLine `/otp` 页面（以及是否抬高 `minVersionCode`）
3. 跟进 PC 补齐 `pc_app_` 路由映射后复测账号 41 `hk2-test`；核查 SES `240809` 审核状态

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`
