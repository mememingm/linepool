# 今日现场

## GetOwnLine

> **OwnLine 线上 27 个一次性接码平台已完成调价（2026-12-07，用户授权）。** 生产 `8.218.73.2` `ownline_sandbox` 单事务更新 `ownline_otp_platforms`（`UPDATE 25`，递增 `version`），按中高欧美散客价调整为 `\$0.25 – \$1.50`（WhatsApp/WeChat `\$1.50`、Telegram/Tinder `\$1.00`、Google/Apple `\$0.75`、OpenAI `\$0.60`、Microsoft/Yahoo/AOL `\$0.25`），公网 `/api/ownline/otp/platforms` 实测生效。一键还原 SQL 见 `rollback-20261206-otp-prices\restore.sql`。见 [执行记录](lp-once-v41-master-plan.md#run-20261207-ownline-otp-pricing-update)。

> **OwnLine 实时收信状态页 `/status` + 首屏实时状态条及 P0+P1 审阅修复已上线（2026-12-06，未提交）。** 生产 `8.218.73.2` 发布 `/srv/ownline/releases/20261206-live-status`（基于 `20261205-home-trust-legal` 克隆替换 `contracts/dist`、`core/dist` 并叠加 `web-dist`，SHA-256 `6065ce95…49c9`，重启 `ownline-api` 与单一 `ownline-worker`）：公网 `/`（`index-C12TzHwA.js`）、`/status/`、`/sitemap.xml`、`/api/health`（`ok/ok/real`）及 `/api/ownline/status`（`malai` 真实数据：`online: true`、近 1h `673`、近 24h `10,500`、累计 `210,857`，0 号码/银行泄露）均 200。线上秒级回滚指回 `20261205-home-trust-legal` 并重启两服务；本地回滚见 `rollback-20261206-live-status\restore.ps1`。见 [执行记录](lp-once-v41-master-plan.md#run-20261206-ownline-live-status-page)。

> **OwnLine 审阅清单 P0 + 高性价比 P1 修复已完成（未提交、未部署，含后端改动）。** 位于 `D:\ownline-stripe`：① 后端修复 `catalog.ts` `minPoints` 计入售罄档位及 `ordering.ts` 余额页总消费漏算 `ORDER_CAPTURE` 导致恒为 `\$0.00` 的 Bug；② 前台修复 `CHEAPEST`/主按钮贴在售罄档、地图区号单复数与区号胶囊、`/buy/` 购买条款栏、`/otp/` 骨架屏、`/get/` 注册错链与二维码、登录页 `+1` 美国示例号与条款行；③ 后台修复英文界面夹杂中文（余额流水/邀请分享文案）及号码/接码/订单/收件箱/反馈/设置/转发 10 余处交互与文案问题。`api:typecheck`/`api:build`、`tsc`/`vite build`/`seo-prerender` 全通过；本地一键回滚见 `rollback-20261205-audit-p0-p1\restore.ps1`。见 [执行记录](lp-once-v41-master-plan.md#run-20261205-ownline-audit-p0-p1-fixes)。

> **OwnLine 官网首页信任优化、`SiteGate` 主域降级与 `/terms`、`/privacy` 合规页已上线（未提交）。** 生产 `8.218.73.2` 发布 `/srv/ownline/releases/20261205-home-trust-legal`（基于 `20261205-recharge-feedback-polish` 叠加 `web-dist`，SHA-256 `72ffc3c5…f909`，未重启 API/Worker）：① `SiteGate` 官方主域降级放行不再白屏报 `REQUEST_FAILED`；② 首页替换「长期运营不跑路」、补银行卡 FAQ、新增极简 3 步流程条与「美国实体卡 vs 虚拟号 VoIP」对比表；③ 新建中英双语 `/terms`（含退款与合规禁欺诈声明）与 `/privacy` 并挂入页脚与 `sitemap.xml`。公网 `/`（`index-Dr7_Z5jO.js`）、`/terms/`、`/privacy/`、`Legal-4UrVMjAl.js`、旧资源及 `/api/health` 均 200。线上回滚指回 `20261205-recharge-feedback-polish`，本地回滚见 `rollback-20261205-home-trust-legal\restore.ps1`。见 [执行记录](lp-once-v41-master-plan.md#run-20261205-ownline-home-trust-legal-and-sitegate-fallback)。

> **OwnLine Web「充值结果」卡片与「意见反馈」页修复已上线（未提交）。** 生产 `8.218.73.2` 发布 `/srv/ownline/releases/20261205-recharge-feedback-polish`（基于 `20261205-mask-otp` 叠加 `web-dist`，SHA-256 `2aea52df…5c75`，未重启 API/Worker）：① `RechargePanel` 终态订单自动清理本地记录与 `?recharge=`、旧残留静默清除、终态改显示「关闭」并区分「应付 / 原应付 / 实付」文案；② `Feedback` 改为 8:4 两栏消除右侧空洞、补赠送金说明与 `/app/support` 直链，并修复深色模式禁用态按钮几乎隐身问题。公网 `/`、`/login`（`index-DknUk3RJ.js`）、`BuyerShell-BdORDDHk.js`、旧资源及 `/api/health` 均 200。线上回滚指回 `20261205-mask-otp`，本地回滚见 `rollback-20261205-web-ui\restore.ps1`。见 [执行记录](lp-once-v41-master-plan.md#run-20261205-ownline-recharge-result-and-feedback-polish)。

> **OwnLine 网页钱包与充值页（`/app/points`）排版美化已上线（未提交）。** 生产 `8.218.73.2` 发布 `/srv/ownline/releases/20261204-recharge-layout`（基于 `20261204-seo-noscript` 叠加新版 `web-dist`，归档 SHA-256 `669ca68a…a16f`，未重启 API/Worker）：去掉顶部大字「余额」与大面积空洞，改为轻量面包屑 + 紧凑资产摘要栏 + 7:5 双卡充值工作区（含图标、翡翠绿赠金徽标、充值后预计余额、50px 主按钮与深浅色适配），未改动业务逻辑；公网 `/`、`/login`（`index-CpXUdP5Q.js`）、`BuyerShell-Dfgaw0KA.js` 与 `/api/health` 均已验证 200。见 [执行记录](lp-once-v41-master-plan.md#run-20261204-ownline-recharge-layout-polish)。

> **OwnLine SEO 预渲染去闪屏与 `app-shell.html` 分离已上线。** 生产 `8.218.73.2` 发布 `/srv/ownline/releases/20261204-seo-noscript`（基于 `20261204-recharge-ui`，保留 `index-BsEXmHBx.js`）并更新 Nginx `ownline-getownline`：`/app`、`/admin` 及 SPA 回退走干净的 `app-shell.html`，`/`、`/otp/`、`/buy/`、`/get/` 保留全套 `<head>` SEO 与 JSON-LD 并将静态正文移入 `<noscript>`，彻底消除刷新闪屏。见 [发布记录](lp-once-v41-master-plan.md#run-20261204-ownline-seo-noscript-release)。

> **OwnLine Stripe 风控加固与腾讯云 SES / OTP 后台合并修复已上线。** 用户已完成真实刷卡入账验证（`OLRBA37D8F7EB124B14A741CB70BAD8` 实付 `\$1.36`、入账 `\$1.00`）。生产 `8.218.73.2` 发布统一加固版 `/srv/ownline/releases/20261204-stripe-hardened`：恢复被上一版覆盖的腾讯云 SES（`GET /api/auth/register/email-code` 恢复 `required: true`）与 OTP 后台短信列表接口，上线 `\$10` 银行卡起充门槛与中性商品名，补齐建单限流（12 次/分钟 + 同账号 35 分钟内最多 3 笔未付卡单）、`livemode` 校验、拒付自动停用账号清会话、Webhook `@SkipThrottle()`，并为 `/buy/checkout` 快捷充值弹窗补齐银行卡选项。当前最完整代码在 `D:\ownline-stripe`。见 [加固与合并记录](lp-once-v41-master-plan.md#run-20261204-ownline-stripe-hardening-and-ses-merge)。

> **OwnLine 源站禁直连与体验号/发码防刷加固已上线。** 生产 `8.218.73.2` 发布 `20261204-trial-turnstile` 并启用 `ownline-origin-firewall.service`（`nftables` 仅放行回环与 Cloudflare 官方 IPv4/IPv6 段访问 TCP `80/443`，外网直连丢包）。App 端自动隐藏体验号卡片；领体验号与 `/otp` 邮箱发码启用严格 Turnstile（禁请求头绕过）；注册及登录发码拦截一次性临时邮箱并设每网段/全站发信上限。公网经 Cloudflare 访问正常。见 [加固记录](lp-once-v41-master-plan.md#run-20261204-ownline-origin-and-trial-hardening)。

> **OwnLine 已封禁异常注册来源和关联账号。** 生产 `U100057`、`U100059`–`U100069` 已停用，49 个会话、3 把买家 API 密钥和 1 个密码重置令牌已撤销。Cloudflare 与官网源站 Nginx 均拦截 `18.179.28.160`。公网健康接口经 Cloudflare 返回 200。见 [处置记录](lp-once-v41-master-plan.md#run-20261204-ownline-probe-containment)。

> **OwnLine 全站邮件已切至腾讯云香港 SES 并停用 Resend。** 生产 `8.218.73.2` 已发布 `20261204-tencent-ses-only`，移除全部 Resend `SMTP_*` 配置；注册发码、`/otp` 邮箱登录与转发绑定验证走已过审模板 `240793`（立即可用），密码重置（`240808`）与短信邮件转发（`240809`）已通过 API 提交审核并预配上线，过审自动生效。见 [发布记录](lp-once-v41-master-plan.md#run-20261204-ownline-tencent-ses-release)。

> **OwnLine PinClode 短信分域已上线。** 生产 Worker 已实际连接 `api.pinclode.net`，两条活跃连接完成轮询和号码快照，公网首页、健康及目录返回 200。旧版和配置备份已保留。见 [发布和回滚记录](lp-once-v41-master-plan.md#run-20261203-ownline-pinclode-sms-release)。

> **OwnLine Search Console 已配置。** `sitemap.xml` 读取成功，发现 4 页。已清理 4 条误提交记录。首页已收录，`/otp/`、`/buy/`、`/get/` 的索引请求均获 Google 确认。公开搜索的品牌词和域名样本暂未出现官网。见 [索引记录](lp-once-v41-master-plan.md#run-20261202-ownline-search-console)。

> **Westripa Telegram 社群已建。** `Westripa Community` 为邀请制群，群简介含 `westripa.com`；`@WestripaCommunityBot` 已作为普通成员加入。Telegram Web 已核对群资料和两位成员。见 [建群记录](lp-once-v41-master-plan.md#run-20261201-westripa-telegram-community)。

> **OwnLine 生产压测已完成。** MALAI Airbnb 500 笔真实订单全部自动退款，主动短信与充值均为 0，库存回到 9,058。5 笔/秒两轮无请求错误，10 笔/秒出现 13 个 HTTP 500 和 11 个客户端超时。主要超时集中在当天订单号计数器。见 [生产压测记录](lp-once-v41-master-plan.md#run-20261201-ownline-otp-production-load)。

> **OwnLine 邮箱验证码结账已上线。** 腾讯云 `20261201-otp-email-signin` 发布首页和 `/otp`，旧访客用原浏览器和未注册邮箱保留原订单、钱包；旧会话失效且已付款时走 Telegram 客服核对。切换时旧访客余额与冻结均为 0，1 笔未到账付款保留。见 [发布与回滚](OWNLINE-TENCENT-HANDOFF.md#一次性接码邮箱验证上线2026-12-01)。

> **Hark 微信长期监控已部署。** 美国 VPS `163.123.236.253` 接受 Hark 公钥登录 `harkmon`，固定返回微信登录状态、容器状态和近期脱敏日志。主机验收显示微信已登录、在线，原 root 临时授权已过期。待 Hark 沙箱用原私钥试连。官网腾讯云的状态监控沿用原入口。见 [微信监控交接](lp-once-v41-master-plan.md#run-20261202-ownline-hark-wechat)。

> **OwnLine 最新进度：** `2ba9302` 已上线，包含 MALAI 识码规则、`36bce0a` 网页打磨和新版平台 Logo。生产库已执行 081，公开目录 27 个平台；API、Worker、Chrome 公网桌面与手机页验证通过。完整回滚恢复 `20261127-ced58b4` 并停用 081 新增的 7 个平台。见 RUN-20261130-ownline-malai-otp-release 和 [回滚步骤](OWNLINE-TENCENT-HANDOFF.md#malai-识码与-27-平台上线2026-11-30)。

> **OwnLine Web 客服入口已上线** 官网页脚、买家设置、一次性取码和充值异常页链接 `@ownlinekefubot`；页脚「合作」栏新增 `westripa.com`。Chromium 公网实测两个外链。Android 源码已接入，按用户要求暂不发布，线上仍为 0.7.7 (23)。见 RUN-20261130-ownline-support-web-release。
> **用途：** 新会话 5 分钟内知道“现在在哪、下一步做什么、什么不能碰”，然后直接开工。
> **维护规则：** 本文件只保存**当前快照**，每次结束会话时**覆盖改写**，不追加历史。历史、证据和授权记录写进总执行文档 `lp-once-v41-master-plan.md` 的 10.3 节。本文与总文档冲突时，以总文档最新的 RUN 记录为准，并顺手修正本文。

## NoonPing

> 更新：2026-11-18；Duplex 正式 PC 登录代码已完成、Mock 演示数据已退役；用户选择暂不配置正式应用，正式接入暂停。

## 当前状态

### GetOwnLine

> **OwnLine 官网和发件已切到 `getownline.com`。** 旧 DNS 已由用户暂停，腾讯云旧 OwnLine 站点、Origin 和独立证书续签已停用。Android 0.7.8 已验证下载。PinClode 管理端仍需发布新回调和收信 Webhook。见 [域名迁移交接](OWNLINE-TENCENT-HANDOFF.md#getownlinecom-上线与旧域退役)。

### NoonPing

- 前端 `http://127.0.0.1:5228` / `duplex-web-17372` 保持运行；`/login` 已有「号码提供方登录」，`/agent` 为站内连接与自有号码页。
- `duplex-api-17372`、`duplex-worker-17372` 已停止，不恢复 Mock。正式 API/Worker 未启动，因此当前邮箱登录、PC 登录和业务 API 均暂不可用。
- 正式私有配置 `services/core/.local/duplex-real.env` 已存在：应用编码 duplex，PC base/issuer=`https://pinclode.net/pingcode`，本机库 `127.0.0.1:15433/duplex_sandbox`；PC_CLIENT_SECRET 缺失。用户表单选择 setup=pending，并回复「这个暂时不搞」；不得将该回复当作应用编码。
- 已在该本机库单事务退役 2 条 Mock 连接、下架并人工保留 42 个演示号码、暂停 2 个演示店铺、禁用 3 个演示账号；凭据清空，写审计 DUPLEX_MOCK_RETIRED。本机管理员保留用于后续配置。
- 历史订单 DX2611170001 和禁用演示买家的 800 分余额记录保留；没有删除订单或积分历史。

## 代码与验证

### GetOwnLine

> **OwnLine Android 0.7.9 (25) 强制更新已发布。** App 充值页已接入 `USDT / 银行卡 (Stripe)` 切换、通道费拆分展示、`\$10` 起充校验与切回前台即时查单（SHA-256 `f0e83488…efa4`）；`minVersionCode=25`，`0.7.8` 及以下版本打开必须升级后才可使用，新装直链 `https://getownline.com/get`。见 [发布记录](lp-once-v41-master-plan.md#run-20261204-ownline-app-079-stripe-release)。

### NoonPing

- 正式授权按钮复用共享 /api/pc/auth/start；回调仍由后端返回 /agent，前端已在同站接住，不再将代理回调发向未启动的 5229。买家邮箱登录保留，代理不进入买家工作台。
- `npm run duplex:web:build` 退出 0，包含 contracts 构建、前端类型检查和生产构建；实际浏览器已观察新入口，截图 `output/playwright/duplex-real-login-17372.png`。
- 未启动正式服务或发起真实 PC 登录，未做正式授权闭环验收；共享 Mock 实现保留给其他站点及集成夹具。本轮没有改共享后端源码、执行迁移、运行测试或提交。
- 证据：`services/core/.local/duplex-real-cutover-17372.json`；报告第 12 节；总文档 `RUN-20261118-ownline-17372-duplex-real-login-paused`。

## 后续

用户明确恢复后，先创建并开通正式 PC 应用，将有效 PC_CLIENT_SECRET 写入上述忽略配置。应用编码须与 PC_APPLICATION_ID 一致；首页 `http://127.0.0.1:5228`，回调 `http://127.0.0.1:5228/api/pc/auth/callback`。启动时使用 real 配置并令 LOCAL_SANDBOX=false；再启动单一 Worker 和完成正式登录验收。当前不得填假密钥、恢复 Mock 或把旧运行证据当作当前健康状态。

