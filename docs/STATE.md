# GetOwnLine & NoonPing 统一当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-15 · 工作区：`D:\Projects\worktrees\ownline\platform-main`（`refactor/unified-main`，双站收敛主线）
> 规则：一条一行短句，只保留当前态；新增必删旧条，更新前先重读合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`。

## 1. GetOwnLine 线上运行态（`SITE_ID=ownline`，只收不发）
- **主机 / 服务**：`https://getownline.com/` → `8.218.73.2`（`ownline_sandbox`，PG `max_connections=100`，`ownline-api` 3030 + 单一 `ownline-worker`，`nftables` 仅放行 Cloudflare，`*.getownline.com` 泛解析）
- **当前版本**：`/srv/ownline/releases/20261214-compliance-wsetripa`（前端 Stripe 申诉合规版：隐藏/重定向 `/otp`/`/sms/*` 至 `/buy`、去一次性接码与 USDT 文案、对齐 `Westripa, LLC`；后端 `cd2398f`，回滚 `20261211-status-all-active-shops`）
- **数据库 / 支付 / 邮件**：已跑至迁移 `090`（`072` 生产未施，代码兼容）；Epusdt USDT + Stripe 银行卡（`$10` 起充，拒付封号）+ Stripe 微信支付（`OWNLINE_STRIPE_WECHAT_ENABLED=false` 临时下架）；腾讯云香港 SES（`240793`/`240808` 过审，`240809` 待核）
- **Android App**：`0.8.1 (27)` 已发布（`net.ownline.app`，`minVersionCode=25`，19.5 MB arm64，邮箱验证码登录、通知/省电提醒条、72h 临期续费卡）

## 2. NoonPing 线上运行态（`SITE_ID=duplex`，双向收发+语音+AI+B2B）
- **主机 / 服务**：`https://noonping.com/` → `8.218.73.2`（同机隔离：用户 `duplex`、`/srv/duplex/`、`duplex-api` 3060 + 单一 `duplex-worker`）
- **当前版本**：`/srv/duplex/releases/20261211-fix-admin-overview`（`44cbe47` + 热修 `admin.ts` 总览 `dispute_rows` SQL `42P01`，回滚 `20261211-p012-team-scale`）
- **数据库 / 5 档能力**：`duplex_sandbox` 已迁移至 `094`（`093` 授权 + `094` B2B 团队工作区 4 表 + 4 张并发索引）；5 档 `RECEIVE`→`SEND`→`MMS`→`MMS_VOICE`→`VOICE` 当前全 `$0` 可购
- **外部接入 / App**：正式 PinClode（账号 38）；SIP `sip.voxtether.com:5061`；AI 副驾 `deepseek-flash` + 视觉待定出口；Android `0.7.30 (46)`（`com.noonping.app`，CI 自动 OTA；另有 B2B 员工模式 13 文件待发）

## 3. 本机代码态（`refactor/unified-main`）
- **Phase 0+1 已收口**：合干双主线、清 24 废 worktree、删 9.79 万行死代码并统一 `@westripa/*`；完成双站 SQL/SEO 隔离与 Android 双端 VoIP/PJSIP 物理拆离
- **Phase 2（SDK 验证完成 · 生产待验收）**：落地 `/api/storefront/v1/*`（51 路径 + 实时 `TenantCapabilities` + OpenAPI 3.1）、零依赖 `@westripa/storefront-sdk`（显式幂等键 + Fake 沙盒）；修 P0 续费静默降档并迁 `apps/duplex-web` 至纯 SDK（0 contracts/zod，暂不替换现网 NoonPing）
- **跨工作区提醒**：发版前须先合并 `ownline-stripe` / `duplex` 其他窗口的在途改动

## 4. 下一步 P0
1. 合入 `ownline-stripe` / `duplex` 在途改动至 `platform-main`，再按验收单实测 Storefront 链路；Phase 3/4 按需推进
2. 现网运营：跟进 OwnLine 微信支付、SES `240809`、PC `pc_app_` 映射；设 NoonPing `/admin/tiers` 与 `/admin/official-pricing` 定价

## 5. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`
