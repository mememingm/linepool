# OwnLine 当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-11 · 工作区：`D:\Projects\worktrees\ownline\ownline-stripe`（`feat/stripe-recharge`，**线上完整基线**）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **域名 / 主机**：`https://getownline.com/` → `8.218.73.2`（`ownline_sandbox`，PG `max_connections=100`，`ownline-api` 3030 + **单一** `ownline-worker`，`nftables` 禁直连只放行 Cloudflare）
- **当前线上版本**：`/srv/ownline/releases/20261211-p0-p1-isolation-finance`（提交 `0293cbd`，入口 `assets/index-CEAtec__.js`，回滚目标 `20261210-stripe-wechat-ui`）；维持 `OWNLINE_STRIPE_WECHAT_ENABLED=false` 临时下架微信支付
- **本次上线内容**：Phase 0 + Phase 1（多代理隔离与权限堵漏、性能止血、官方钱包闭环五项财务对账、全后台 `shopId` 筛选与店铺徽章、`SwapNumberModal`/`useCursorList` 修复）；0 SQL 迁移
- **Android App**：`0.8.0 (26)` 已发布（`minVersionCode=25` 非强制更新，sha256 `df5ac171...43b5c`，含微信支付三入口与 `f494ac7` 3 项修复，`net.ownline.app`，下载 `https://getownline.com/get`）
- **核心外部服务**：PinClode 分域（短信 `api.pinclode.net` / 其余 `pinclode.net/pingcode`）；支付 Epusdt USDT + Stripe 银行卡（`$10` 起充，拒付封号）+ Stripe 微信支付（**当前已通过 `OWNLINE_STRIPE_WECHAT_ENABLED=false` 临时下架**，恢复改为 `true` 并重启服务即可）；邮件腾讯云香港 SES（`240793`/`240808` 已过审，`240809` 转发待确认，Resend 已停用）
- **数据库迁移**：线上已跑至 `090_ownline_admin_ops_and_herosms_interrupt.sql`（备份 `/srv/ownline/backups/pre-090-20261210.dump`，`ownline_app` 权限与 5 项约束均已校验）；`072` 生产未执行（代码与 `090` 均已降级兼容）

## 2. 本机代码态（`feat/stripe-recharge`，工作树干净）
- **最新代码提交**：`0293cbd`（Phase 0 + Phase 1 多代理隔离、性能止血与财务精准分账，已上线）；前置 `6df51c7`（Android `0.8.0+26`）、`7e2ab11`、`ec0a370`、`50fd813`

## 3. 下一步 P0
1. 排查并解决微信支付问题后，再按需将 `OWNLINE_STRIPE_WECHAT_ENABLED` 恢复为 `true`（以及决定是否将 `minVersionCode` 抬高至 `26`）
2. 跟进 PC 补齐 `pc_app_` 路由映射后复测账号 41 `hk2-test`；核查 SES `240809` 审核状态

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`
