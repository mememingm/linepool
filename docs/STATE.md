# OwnLine 当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-31 · 工作区：`D:\Projects\worktrees\ownline\ownline-stripe`（`feat/stripe-recharge`）& 线上构建源 `D:\Projects\getownline`
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **域名 / 主机**：`https://getownline.com/` → `8.218.73.2`（`ownline_sandbox`，PG `max_connections=100`，`ownline-api` 3030 + **单一** `ownline-worker`，`nftables` 禁直连只放行 Cloudflare）
- **当前线上版本**：`/srv/ownline/releases/20261231-seo-geo`（基于 `20261231-balance-renewal-fix` 增量上线完整 SEO/GEO：新增 `llms.txt` / `llms-full.txt` / 真 `favicon.ico` / `SoftwareApplication` JSON-LD / AI 爬虫 `robots.txt` / IndexNow + 三站生态互链，Nginx 补垃圾后缀真 404 与 UTF-8 `llms*.txt`；完整保留 `admin-reauth` 与 `balance-renewal-fix`；回滚目标 `/srv/ownline/releases/20261231-balance-renewal-fix`）；已启用 `OWNLINE_SHOP_BASE_DOMAINS='getownline.com'`；已下架 Stripe
- **Android App**：`0.8.1 (27)` 已发布（`minVersionCode=25`，19.5 MB arm64，sha256 `fa166694...42edb54`，`net.ownline.app`，下载 `https://getownline.com/get`）
- **核心外部服务**：PinClode 分域（短信 `api.pinclode.net` / 其余 `pinclode.net/pingcode`）；支付 Epusdt USDT 正常运行；邮件腾讯云香港 SES（`240793`/`240808` 已过审，`240809` 待确认，Resend 已停用）
- **数据库迁移与备份**：线上停在 `117_ownline_google_shortcode_sends.sql`（含 `112`–`114` 与 `072` 保留清理；已备份 `/srv/ownline/backups/ownline_sandbox-20261231-pre-117.dump`，39 MB）；`ownline-backup.timer` 每日 03:30 自动备份校验正常

## 2. 本机代码态（`feat/stripe-recharge`）
- **最新代码提交**：`8506f7b`（工作区含未提交的 `20261222`–`20261229` 改动，均已构建并与线上发布对齐）

## 3. 下一步 P0
1. 官方店（PC 账号 `41`）8 个空闲号将于 `2026-12-31` 到期，元旦前补货或续费
2. 评估并接入替代收款通道（如 Airwallex / PayPal Business 等），并按需决定是否恢复 OwnLine `/otp` 页面（以及是否抬高 `minVersionCode`）
3. 跟进 PC 补齐 `pc_app_` 路由映射后复测账号 41 `hk2-test`；核查 SES `240809` 审核状态

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`
