# 今日现场（新会话第一份读物）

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

> **PingCode 接入资料** 源码在 `D:/PingCode-github`（`main`，`10f36e1`），公开应用 API 文档已导出到 `output/reports/pinclode-application-api.md`。见总文档 RUN-20261119-ownline-32436-01、RUN-20261119-ownline-32436-02。

> **OwnLine 官网和发件已切到 `getownline.com`。** 旧 DNS 已由用户暂停，腾讯云旧 OwnLine 站点、Origin 和独立证书续签已停用。Android 0.7.8 已验证下载。PinClode 管理端仍需发布新回调和收信 Webhook。见 [域名迁移交接](OWNLINE-TENCENT-HANDOFF.md#getownlinecom-上线与旧域退役)。

> OwnLine 网页 A 版 Logo 已上线。公网浏览器验证首页浅色和深色页眉、登录页及标签页图标。见 RUN-20261125-ownline-464-logo-release。

> **OwnLine Android 0.7.9 (25) 强制更新已发布。** App 充值页已接入 `USDT / 银行卡 (Stripe)` 切换、通道费拆分展示、`\$10` 起充校验与切回前台即时查单（SHA-256 `f0e83488…efa4`）；`minVersionCode=25`，`0.7.8` 及以下版本打开必须升级后才可使用，新装直链 `https://getownline.com/get`。见 [发布记录](lp-once-v41-master-plan.md#run-20261204-ownline-app-079-stripe-release)。

---

## 1. 开工顺序

1. 读根目录 `AGENTS.md`（硬性规则）。涉及 LP 前端时再读 `apps/linepool-web/AGENTS.md`。
2. 读本文件。
3. 只在需要细节时，读总文档第 1–2 节（决定与边界）和 10.3 节中本文引用的 RUN。**不要从总文档第 11 节开工**（该节是 11-07～11-09 的历史快照）。
4. 根据用户本轮指令确认角色，然后从第 5 节“下一步”接着做。
5. 结束前：在总文档 10.3 追加 RUN、更新第 9 节，**覆盖改写本文件**。

## 2. 角色分工

| 角色 | 谁 | 做什么 |
|---|---|---|
| 指挥 | Claude 指挥会话 | 只做规划、写任务单、复核报告 |
| 执行 | `llinepool-<编号>` 会话 | 按任务单实施，报告写 `output/reports/`，记录写进总文档 10.3 |
| 页面 | `cc-<编号>` / 其他前端会话 | 代理工作台视觉与前端接入 |

- 任务单放在 `D:/lp-*.md`（仓库外）或 `docs/handoff/*.md`。
- 报告放在 `output/reports/*.md`（被 Git 忽略）。

## 3. 架构一句话

- 一套代码（`services/core` NestJS + `packages/contracts`），LP 与 ONCE 两站独立部署、独立数据库。
- **LP：** 前端 5178，API 3010，库 `127.0.0.1:5433/linepool_v42_sandbox`。同一号码可按平台卖给多个买家。
- **ONCE：** 前端 5174，API 3011，无 Worker；整号独占；当前不在开发范围。
- **统一代理模型：** 每个 PC 账号都是一个代理，用自己的 PC 连接拉取自己的号码和短信；官方店铺是 oncetest。
- **收码路径：** PC → Worker 用该代理凭证拉取（受 Worker 范围控制）→ `provider_message_receipts` → 连接属于启用店铺时识别平台 → 投给托管期内买家（052）→ 失败写 053，Worker 每 60 秒补投。

## 4. 当前状态（截至 2026-11-12 买家端上线修复）

### 4.0 本轮三件要记住的事

1. **内测积分由后台手动发放。** 管理员在“用户详情 → 加积分”操作；开关是环境变量 `ADMIN_POINTS_GRANT_ENABLED`，**默认 false**，内测期间由部署方显式设为 true，正式开通支付后关闭。买家只会看到“平台发放积分”。
2. **客服目前只是占位。** 常量 `SUPPORT_CONTACT = null`（`apps/linepool-web/src/linepool/support.tsx`）。侧栏、短信中心、订单详情三处入口都只弹出“客服渠道即将开通”；接入真实渠道时只改这个常量。
3. **下一步：重新执行《上线前本地测试》。** 先重启 LP API（3010）和单一 Worker，否则新接口 `/api/catalog/summary` 和加积分接口都不生效；真实等码和加积分属于写操作，需要对具体目标另行授权。

### 4.1 Git

- 分支 `feature/lp-unified-shop`，未推送。
- 第 1 单：`7470d95`、`2e17f21`、`7068275`。第 2 单：`31f286b`、`9e199d7`、`58bd064`。
- 第一期收尾共 4 个提交（删除无引用代码、归档文档、上线清单、删除 `pcAgentMenu`），最后一个是 `b91921a`。
- 买家端上线修复共 3 个提交：`b3d4d1f`（后端、契约、K1–K9）、`7a7923e`（前端、i18n）、`docs: record buyer launch fixes`（`deploy/`、总文档、本文）。详见 RUN-20261112-llinepool-claude-02。
- 工作区仅 `functions.ask` 未跟踪，永远不进提交。

### 4.2 第一期已完成

| 范围 | 状态 | 说明 |
|---|---|---|
| 审计修复第 1 单 | 代码已提交（`7470d95`/`2e17f21`/`7068275`） | 生产启动校验 V1–V5、消息 checkpoint 自愈与后台重置、暂停撤销在途 claim、连接页重置入口、部署模板与清单 |
| 审计修复第 2 单 | 代码已提交（`31f286b`/`9e199d7`/`58bd064`） | 总览“补投停摆 / 最近 24 小时没有有效买家”提醒、北京时间切日、短号显示、刷新与失败数、人工处理指引、G1–G4 集成用例 |
| 第一期收尾 | 已提交（至 `b91921a`） | 删除无引用代码、归档旧交接文档与 2026-11 任务单、上线前清单 |
| 买家端上线修复 | 已提交（`b3d4d1f`/`7a7923e`） | 官方店铺号码可“开始等待”（不再 409）；后台内测加积分；公开在售汇总 `GET /api/catalog/summary`（无库存数）；首页按在售显示、一次性选项卡隐藏、买家文案、客服占位、深色订单卡片、侧栏去代理中心；`test:integration` 44/44，页面检查 95/95（假数据、不登录） |
| 第 2 单页面检查 §5.2 | **未做** | LP API 当时未能启动（见 4.3） |

### 4.3 运行现场（sandbox，上次记录）

- 2026-11-12 买家端上线修复时：5433、前端 5178（Vite 开发服务，会热更新）、LP API 3010 都在监听，但 **3010 运行的是改动前的代码**，需重启才能加载新接口。本轮**未重启 API/Worker、未写 sandbox**；Worker 是否在跑以 `proc://` 为准。
- 启动方式（原样）：从 `services/core` 执行 `CORE_ENV_FILE=.local/pc-real-20261107-29068/lp-app.env node scripts/run-runtime.mjs api linepool`，worker 同理把 `api` 换成 `worker`；启动前 `unset NODE_ENV SITE_ID PRODUCT DATABASE_URL`；**只允许一个 Worker**。
- 迁移台账最高 **055**（`services/core/db/migrations/`，本单未建迁移）；连接 4 条：oncetest/ext 30、xin/ext 5、xiaoming/ext 8、admin/ext 1（已排除），均为 `AGENT/pingcode`（上次记录）。

### 4.4 上线前必读

正式 LP 启动校验只对 `NODE_ENV=production` 且 `SITE_ID=linepool` 生效；缺 V1–V5 会拒绝启动。部署前必须看 `deploy/README.md` 的“LP 上线检查与应急”：
- `PC_MODE=real`；
- `PC_WORKER_SCOPE` 显式配置；`list` 时名单非空；
- `SHOP_DELIVERY_SWEEP_SINCE` 必填，取正式库应用 052 的时间；
- `LOCAL_SANDBOX=false`；
- 自营连接异常用 `PC_WORKER_EXCLUDE_CONNECTION_IDS` + 重启 Worker（第一期书面预案）；
- 消息卡住用后台“重置消息同步进度”。

## 5. 下一步

1. **重新执行《上线前本地测试》。** 按原方式重启 LP API（3010）与单一 Worker，然后：官方店铺号码点“开始等待”能等到码；在开关打开的环境里给测试买家加积分并核对积分明细；首页数字与购买页一致。这些都是写操作，需对具体目标另行授权。上线前把代理套餐名“测试2”改成正式名称。
2. **上线准备（L1–L7，见第 6 节）。** L1 部署方案需用户另行授权；L2 按 `deploy/README.md` 配置正式库；L3/L6 用真实短信走完整流程；L4 收集 Google（22000）真实样本；L5 索引补建需新迁移、另开任务单；L7 由用户确认仓库私有。
3. 用户启动 LP API（3010）和单一 Worker 后，按 `D:/lp-audit-fix-2-task.md` §5.2 补做页面检查：新标签页、只读；总览两条提醒用 CDP 拦截 `/api/admin/summary` 造数；平台规则弹窗只点取消；号码打码、截图不进仓库；深浅色与 390px 各看一遍。
4. 仍待用户实测（沿用）：第 1 单“重置消息同步进度”弹窗；短编号页面验收；暂停/恢复；Telegram 关键词 `Telegram login code`。
5. 第二期（不在第一期）：一次性接码、ONCE、更多平台；审计报告标【第二期前】的项（投递识别加强、补测试、拆 AdminShell 与 agent-inventory、清理依赖、清理 ONCE 死代码）；管理后台改版、买家工作台改版；`workspace.ts` 买家首页的月/30 天切日另评估；NO_BUYER 数据量变大时考虑 `(outcome, occurred_at)` 索引。
6. 下一批功能（第二期再排）：识别规则“试一试”、积分流水、测试账号标记（Q6）、管理员只读查看代理工作台（Q4）、批量重试与失败原因统计。

## 6. 上线前清单（只记录，不执行）

| # | 事项 | 现状 |
|---|---|---|
| L1 | 正式环境部署方案：服务器、域名、HTTPS、正式 PC 应用 | 未开始，需用户另行授权 |
| L2 | 正式库按 `deploy/README.md` 清单配置，`SHOP_DELIVERY_SWEEP_SINCE` 取正式库应用 052 的时间 | 清单已有 |
| L3 | 真实短信全流程：代理开店 → 买家下单 → 发送验证码 → 买家页面收到 | 上线时做 |
| L4 | 收集 Google（22000）真实短信样本，核对识别规则 | 未做 |
| L5 | 补索引 `provider_message_receipts (connection_id, ingested_at)`、052/053 按实际过滤列建索引（P3-7） | 未做，需新迁移另开任务单 |
| L6 | 买家端界面看到一条真实投递 | 随 L3 一起验证 |
| L7 | 确认 GitHub 仓库私有 | 由用户确认 |

## 7. 已定决定（不要重新讨论）

- **第一期只上 LP。** 一次性接码、ONCE、更多平台放第二期；管理后台与买家工作台改版放第二期。
- **代理不需要买号。** 代理菜单不再提供“切换本站账号进入工作台”，不做账号绑定。
- **界面不再显示 UUID。** 订单新号 `LP` + `YYMMDD` + 当天 4 位流水；用户显示 `U` + 100001 起编号；代理端买家仍用 8 位短码。
- **Worker 范围：** 新代理自动接入（`agents` 模式，只拉 `AGENT`，永不拉 `SELF_SERVICE`）；管理员可手动暂停；暂停只停拉取不停刷新。
- **平台先做** Telegram、WhatsApp、Google 三个。
- **053 补投起点固定 `2026-11-10T04:07:23.515Z`**（052 应用时间），禁止改成滚动值。
- **投递「未识别」= `UNRECOGNIZED`**（同时匹配 UNMATCHED/AMBIGUOUS）。
- **收码规则：** 识别不到平台不投递记 UNMATCHED；代理看自己连接全部短信，买家互相隔离；第一期只做托管接码。
- **旧代理工作台已永久退役**；管理后台侧栏为 日常运营／店铺与商品／代理与连接／历史／技术。
- **号码到期（方案 B）：** PC 未返回到期时间按长期有效；取码台与库存共用状态。
- **在售平台口径：** 只显示本店已上架（`isActive && !adminHold`）。
- **内测积分 = 后台手动发放**（`COMPENSATION`，开关 `ADMIN_POINTS_GRANT_ENABLED` 默认关，被禁用用户不能加）；**客服 = 占位**（`SUPPORT_CONTACT = null`）；**首页只读公开汇总** `/api/catalog/summary`，`/api/catalog` 仍需登录。
- **漏投第一期人工处理：** 判为“未识别 / 没有买家”的短信不自动重新判定、不改 052、不建重判队列；后台看得见、有提醒，运营联系代理转告买家。后台总览有“补投停摆”提醒（RETRYING 超过预定时间 10 分钟）。
- **后台“今天”= 北京时间自然日**，统一用 `shanghaiDayStart`，不依赖数据库会话时区。

## 8. 最容易踩的坑

- 不跑测试；只有 `npm run test:integration` 例外，且只能连 `_itest` 库。运行前 `unset NODE_ENV SITE_ID PRODUCT DATABASE_URL` 并显式提供 `TEST_DATABASE_ADMIN_URL`（127.0.0.1:5433 的 `/postgres`）；凭据在 `services/core/.local/pg-credentials.json`，不得写进文档或输出。
- 迁移只能用 `lp_v42_owner` 在 sandbox 执行；`--env-file` 不覆盖已导出变量，先 `unset DATABASE_URL`。
- **不改已有迁移。** 当前最大编号 055；新建前核对主目录与所有 worktree。
- `PC_WORKER_SCOPE=list` 且名单为空时**一条都不拉**；生产启动校验会直接拒绝这种配置。
- 暂停现在会撤销在途 poll claim；不要恢复旧行为。
- 只允许一个 LP Worker；重启前先检查 `proc://` 是否已有重复 worker。
- 正式环境启动校验已上线；本地 sandbox 是 development，不受 V1–V5 影响。
- 不连正式 PC，不打印凭据；oncetest 密码绝不能使用或输出。
- 不 commit、不 push、不建分支、不删已跟踪文件，除非用户明确授权。
- `src/vendor/**`、`public/**` 以及两个 lock 文件，一个字节都不能改。
