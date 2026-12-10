# OwnLine 当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-10 · 工作区：`D:\Projects\worktrees\ownline\ownline-stripe`（`feat/stripe-recharge`，**线上完整基线**）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **域名 / 主机**：`https://getownline.com/` → `8.218.73.2`（`ownline_sandbox`，`ownline-api` 3030 + **单一** `ownline-worker`，`nftables` 禁直连只放行 Cloudflare）
- **当前线上版本**：`/srv/ownline/releases/20261210-stripe-wechat-ui`（入口 `assets/index-DIRNt4So.js`，回滚目标 `20261210-stripe-wechat-pay`）；临时开启 `OWNLINE_RECHARGE_TEST_CENTS=35`（实付 `$0.68` ≈ ¥5 元微信测试档，测完须撤除恢复 `$5` 起充）
- **本次上线内容**：Stripe 微信支付方案 B（后端 + Web + Android App `0.8.0 (26)` 三入口，去掉站内前置通道费说明交由 Stripe 收银台展示，App 按钮改为「充值」）；0 迁移
- **Android App**：`0.8.0 (26)` 已发布（`minVersionCode=25` 非强制更新，sha256 `df5ac171...43b5c`，含微信支付三入口与 `f494ac7` 3 项修复，`net.ownline.app`，下载 `https://getownline.com/get`）
- **核心外部服务**：PinClode 分域（短信 `api.pinclode.net` / 其余 `pinclode.net/pingcode`）；支付 Epusdt USDT + Stripe 银行卡（`$10` 起充，拒付封号）+ Stripe 微信支付（`$5` 起充，默认开，`OWNLINE_STRIPE_WECHAT_ENABLED=false` 可 10 秒独立熔断）；邮件腾讯云香港 SES（`240793`/`240808` 已过审，`240809` 转发待确认，Resend 已停用）
- **数据库迁移**：线上已跑至 `090_ownline_admin_ops_and_herosms_interrupt.sql`（备份 `/srv/ownline/backups/pre-090-20261210.dump`，`ownline_app` 权限与 5 项约束均已校验）；`072` 生产未执行（代码与 `090` 均已降级兼容）

## 2. 本机代码态（`feat/stripe-recharge`，工作区干净，已推送至 `origin/feat/stripe-recharge`）
- **最新代码提交**：`0.8.0+26` 发布提交；前置 `7e2ab11`（App 按钮改名 + 去掉前置通道费说明）、`ec0a370`（Flutter 三入口 + 测试档）、`50fd813`（Stripe 微信支付方案 B）

## 3. 下一步 P0
1. 在 Web 与 Android App `0.8.0 (26)` 完成微信 `$0.35`（实付 `$0.68` ≈ ¥5）实测后，立刻撤除服务器 `OWNLINE_RECHARGE_TEST_CENTS=35` 恢复 `$5` 起充，并按需决定是否将 `minVersionCode` 抬高至 `26`
2. 跟进 PC 补齐 `pc_app_` 路由映射后复测账号 41 `hk2-test`；核查 SES `240809` 审核状态

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`
