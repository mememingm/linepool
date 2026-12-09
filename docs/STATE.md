# OwnLine 当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-09 · 工作区：`D:\Projects\worktrees\ownline\ownline-stripe`（`feat/stripe-recharge`，**线上完整基线**）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **域名 / 主机**：`https://getownline.com/` → `8.218.73.2`（`ownline_sandbox`，`ownline-api` 3030 + **单一** `ownline-worker`，`nftables` 禁直连只放行 Cloudflare）
- **当前线上版本**：`/srv/ownline/releases/20261209-audit-fixes`（入口 `assets/index-DAfJTILE.js`，回滚目标 `20261208-w0-w1a`）
- **本次上线内容**：全盘审阅 14 文件 P0/P1 修复（留存下钻 SQL 500、SES 未配转发模板回退 SMTP、`/status` 锁官店、代理店密码重置、worker 游标、短信查看 `admin_audit`、充值记录跨页异常/通道筛选、用户真分页、CSV 防公式注入、Turnstile Host 校验）；保留原版回执视觉
- **Android App**：`0.7.9 (25)` 强制更新（`minVersionCode=25`，`net.ownline.app`，下载 `https://getownline.com/get`）；本轮 Flutter 3 文件修复已合入本地提交，待下次 App 发版带上
- **核心外部服务**：PinClode 分域（短信 `api.pinclode.net` / 其余 `pinclode.net/pingcode`）；支付 Epusdt USDT + Stripe 银行卡（`$10` 起充，拒付封号）；邮件腾讯云香港 SES（`240793`/`240808` 已过审，`240809` 转发待确认，Resend 已停用）
- **数据库迁移**：本基线最高 `083`（全盘最高 `087` 在 `duplex` 已上线）；`072` 生产未执行（代码降级兼容）

## 2. 本机代码态（`feat/stripe-recharge`，本地干净 0 积压，未 push）
- **最新代码提交**：`f494ac7`（全盘审阅 14 文件 P0/P1 修复，已通过门禁、`api:build`、`ownline-web` SEO 构建及 `flutter analyze`）
- **前置归档基线**：此前积压 119 项已分 4 批本地 commit 归档（`b9f88e0`..`a75bfa9`）

## 3. 下一步 P0
1. 跟进 PC 补齐 `pc_app_` 路由映射后复测账号 41 `hk2-test` 分流与受控发信；核查 SES `240809` 审核状态
2. 按需 push 本地提交并决定 `D:\ownline` 旧工作区收口策略；下次打包 OwnLine App 时带上本轮 3 项客户端修复

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`
