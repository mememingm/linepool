# OwnLine 当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-08 · 工作区：`D:\Projects\worktrees\ownline\ownline-stripe`（`feat/stripe-recharge`，**线上完整基线**）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **域名 / 主机**：`https://getownline.com/` → `8.218.73.2`（`ownline_sandbox`，`ownline-api` 3030 + **单一** `ownline-worker`，`nftables` 禁直连只放行 Cloudflare）
- **当前线上版本**：`/srv/ownline/releases/20261208-w0-w1a`（入口 `assets/index-C7-K13jU.js`，回滚目标 `20261207-ux-fixes`）
- **本次上线内容**：`W0`（PC 收码热修）+ `W1-A`（`/admin` 五项财务真日聚合 + `/agent` 万号服务端真分页与跨页短信检索）+ 后端定价/对账接口；前端按指令**剥离 Codex（`W1-B`）页面与换肤**，保持原版管理后台/代理台界面
- **Android App**：`0.7.9 (25)` 强制更新（`minVersionCode=25`，`net.ownline.app`，下载 `https://getownline.com/get`）
- **核心外部服务**：PinClode 分域（短信 `api.pinclode.net` / 其余 `pinclode.net/pingcode`）；支付 Epusdt USDT + Stripe 银行卡（`$10` 起充，拒付封号）；邮件腾讯云香港 SES（`240793`/`240808` 已过审，`240809` 转发待确认，Resend 已停用）
- **数据库迁移**：本基线最高 `083`（全盘最高 `084` 在 `duplex` 已上线）；`072` 生产未执行（代码降级兼容）

## 2. 本机未提交状态（均在本工作区）
- 工作区含已上线 `W0 + W1-A` 改动，且前端已从 `AdminShell.tsx` / `AgentShell.tsx` / `Shell.tsx` / `receipt.css` / `console.css` 剥离 `b34f356` Codex 页面引用（未删已跟踪文件，打包自动 Tree-shake）

## 3. 下一步 P0
1. 梳理合并 `ownline-stripe` 与 `D:\ownline` 未提交改动并经授权统一 Git 提交
2. 跟进 PC 补齐 `pc_app_` 路由映射后复测账号 41 `hk2-test` 分流与受控发信；核查 SES `240809` 审核状态

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`
