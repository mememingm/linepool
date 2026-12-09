# OwnLine 腾讯云部署交接

OwnLine 官网运行在腾讯云，正式入口是 **[https://getownline.com/](https://getownline.com/)**。`www.getownline.com` 跳到裸域。旧域名的兼容入口和退役条件见下方。原局域网入口 `https://192.168.0.101/` 和 Box CLI 发布流程属于历史部署。

## 服务器和服务

| 项目 | 当前配置 |
| --- | --- |
| 腾讯云实例 | 硅谷轻量应用服务器 `43.153.7.111`，Ubuntu 26.04 LTS x86_64，2 核、2 GB 内存 |
| SSH | `ssh ubuntu@43.153.7.111`，使用已绑定的 SSH 密钥 |
| DNS | Cloudflare 代理 `getownline.com`、`www.getownline.com`，两条 A 记录均指向 `43.153.7.111` |
| 公网入口 | Nginx 在 TCP `80` 和 `443` 提供服务。`80` 保留 ACME 验证路径，其余请求跳转 HTTPS。腾讯云实例防火墙已允许公网 IPv4 访问 `443` |
| TLS | Let’s Encrypt 证书覆盖 `getownline.com` 和 `www.getownline.com`，由 `certbot.timer` 定期续签，部署钩子重载 Nginx |
| 线上版本 | `20261201-getownline-web`，API 沿用 `20261201-buyfix-a91ce54` |
| 前端 | Nginx 提供 `/srv/ownline/current/apps/ownline-web/web-dist`，正式站点配置 `/etc/nginx/sites-available/ownline-getownline` |
| API | `ownline-api.service`，监听 `127.0.0.1:3030`，由 Nginx 转发 `/api/` |
| Worker | `ownline-worker.service`，运行用户 `ownline`，只保留一个实例 |
| 运行时 | Node.js `24.21.0`，路径 `/opt/ownline/node/bin/node`。API 也以 `ownline` 用户运行 |
| 数据库 | PostgreSQL 18，服务 `postgresql@18-main.service`，应用连接 `127.0.0.1:5432/ownline_sandbox`，应用角色 `ownline_app`，属主 `ownline_owner` |
| 私有配置 | `/etc/ownline/runtime.env`，由 API 和 Worker 读取。数据库口令、PinClode 应用密钥和 Webhook 加密密钥留在该文件中 |

运行模式为 `NODE_ENV=production`、`SITE_ID=ownline`、`LOCAL_SANDBOX=false`、`PC_MODE=real`、`PC_WORKER_SCOPE=agents`。`WEB_ORIGIN`、`SELF_SERVICE_ORIGINS`、`OWNLINE_PUBLIC_BASE_URL`、Epusdt 新订单通知和返回地址使用 `https://getownline.com`。API 和 PostgreSQL 仅监听回环。

## 数据来源和切换验收

按用户指定，迁移快照来自 Windows 本机 `127.0.0.1:15433/ownline_sandbox`。腾讯云以单事务恢复了快照，恢复时有 **64 条迁移记录、18 个用户、14 笔订单、5,132 个号码**。本机原库保留。Box 独有的数据不在这次快照内。此次通过恢复现有库部署，没有执行迁移文件。

切换时确认 Nginx、API、Worker、PostgreSQL 均为 `active`，浏览器可加载公网首页，`/api/health`、`/api/ownline/site`、`/api/ownline/catalog/summary` 均返回 `200`。直接打开缺少授权参数的登录回调会返回 `303`，跳到新域名的 `/agent?authError=PC_STATE_INVALID`。这个结果确认回调路由可达，完整登录要等用户登记新域名后实测。

## PinClode 回调迁移

| PinClode OwnLine 应用字段 | 值 |
| --- | --- |
| 应用首页 URL | `https://getownline.com/` |
| 登录回调 URL | `https://getownline.com/api/pc/auth/callback` |
| 应用级收信 Webhook | `https://getownline.com/api/ownline/webhooks/pingcode-app` |

腾讯云 `PC_AUTH_CALLBACK_URL` 已切到新域，`/agent` 在本域打开。待管理员在 PinClode「应用服务 → 应用管理」发布首页和登录回调，再在「收信 Webhook」保存新接收地址并沿用原签名密钥。公网缺状态回调返回 303，签名测试事件返回 200。真实登录、PinClode 出站测试和正常推送待平台侧验收。

生产库只读核对时没有已启用且手工指向旧域的账号级 Webhook 地址。

## 接手后的常用操作

先用只读命令确认现场：

```bash
ssh ubuntu@43.153.7.111
readlink -f /srv/ownline/current
systemctl is-active nginx ownline-api.service ownline-worker.service postgresql@18-main.service certbot.timer
sudo journalctl -u ownline-api.service -u ownline-worker.service -n 80 --no-pager
curl -fsS https://getownline.com/api/health
```

已授权发布时，从本地仓库根构建 `npm run api:build` 和 `npm run build:web --workspace @ownline/ui-react`，把 API、共享契约和前端静态产物上传到腾讯云的新版本目录。依赖按发布版本的锁文件安装，切换 `/srv/ownline/current` 前保留上一版。切换后重启 `ownline-api.service` 和 `ownline-worker.service`，核对 API 健康、前端资源和 Worker 启动日志。涉及版本回退或维护时，确保同一 PinClode 应用始终只有一个 Worker。数据库迁移或导入以另行授权的具体目标为准。

详细执行记录见 [总计划中的腾讯云迁移记录](lp-once-v41-master-plan.md#run-20261119-ownline-29012-tencent)。

## 真实支付（2026-11-19 19:34，用户授权）

`/etc/ownline/runtime.env` 已改为 `PAYMENT_MODE='real'`、`PAYMENT_PROVIDER='epusdt'`，网关 `https://epusdt.121.40.200.35.sslip.io`；商户号和密钥来自用户提供的 `pay.txt`，只写在该文件里。回调 `https://www.mime.monster/api/ownline/recharge/epusdt/notify`，付款后返回 `https://www.mime.monster/app/points`。链、币种、法币用默认值 tron / usdt / usd。改动前的备份是 `/etc/ownline/runtime.env.bak-20261119-193407-payment`。已重启 API 和 Worker，两者均为 active；`/api/health` 返回 ok/ok/real；空请求打回调路由返回 415（路由可达）；从服务器访问网关首页返回 200。还没有做真实付款，待用户用 $1 实测：跳转付款页 → 付款 → 回调入账 → 余额更新。回退方法：用备份文件覆盖后重启两个服务。

## 验证码转发与邮件（2026-11-19 20:20，用户授权）

- 线上版本 `b0b6d1b`（`/srv/ownline/releases/b0b6d1b`，从 `ba0a51b` 复制依赖后替换 API、契约、前端三份构建产物，依赖未变）。上一版 `ba0a51b` 保留。`/srv/ownline` 和 `current` 属于 root，切换要用 `sudo ln -sfn … current.new && sudo mv -T current.new current`。
- `/etc/ownline/runtime.env`：`OWNLINE_FORWARD_MODE='real'`，转发加密密钥在服务器上用 `openssl rand -hex 32` 生成（**丢失后已保存的飞书/企微/Webhook 密钥无法解密**，备份时要一起备份）；SMTP 走 Resend：`smtp.resend.com:465`、`SMTP_SECURE=true`、`SMTP_USER=resend`、`SMTP_FROM=noreply@mime.monster`，密码为 Resend API Key。备份 `/etc/ownline/runtime.env.bak-20261119-201955-forward`。Resend 域名 `mime.monster` 已 verified，DNS 在阿里云。
- 当前可用渠道：邮件、Webhook、飞书、企业微信；Telegram 未配置，前端显示「暂未开放」。补 Telegram：加 `OWNLINE_TELEGRAM_BOT_TOKEN`、`OWNLINE_TELEGRAM_BOT_USERNAME`（两项必须一起）后重启两个服务。
- 发布过程中第一次切换软链接因权限失败，服务用旧代码加新配置重启，启动失败约 1 分钟（20:20:32），改用 sudo 切换后 20:20:40 恢复。之后 health ok/ok/real，首页加载新前端 `index-DJUuofHU.js`，转发接口未登录返回 401。
- 待用户实测：绑定邮箱、发送测试、找回密码。

## Telegram 转发（2026-11-20 10:49，用户提供机器人信息）

- `/etc/ownline/runtime.env` 加了 `OWNLINE_TELEGRAM_BOT_TOKEN` 和 `OWNLINE_TELEGRAM_BOT_USERNAME='jimingmingBot'`（getMe 验证有效）。备份 `/etc/ownline/runtime.env.bak-20261120-104542-telegram`。
- 重启后 Worker 每 15 秒报一次 `OwnLine Telegram binding poll failed`。PG 日志显示原代码 `UPDATE ownline_forward_worker_state SET value=$2 … [nextOffset]` 只有一个参数却引用了 `$2`（真实模式下从来没跑到过这里）。修复提交 `9e7a6c3`，只替换编译后的 `forwarding.js`，从 `b0b6d1b` 复制出新版本目录 `/srv/ownline/releases/9e7a6c3` 后切换。重启后 45 秒内没有失败，`telegram_offset` 已推进到 269946474（之前发给机器人的 3 条不是绑定口令，按设计跳过）。
- 现在五个渠道（邮件、Telegram、Webhook、飞书、企业微信）全部可用。保留的旧版本：`ba0a51b`、`b0b6d1b`。

## 注册邮箱验证、转发格式、Telegram 绑定（2026-11-20 11:13，用户授权）

- 线上版本 `8c0576c`（`/srv/ownline/releases/8c0576c`），从 `9e7a6c3` 复制后替换三份构建产物。保留 `ba0a51b`、`b0b6d1b`、`9e7a6c3`。
- 注册邮箱验证：`GET/POST /api/auth/register/email-code`，线上 GET 返回 `required: true`。验证码只存在 API 进程内存（10 分钟、5 次、60 秒重发、每邮箱每小时 5 次），没有新表或迁移；API 重启后未用的验证码失效，用户重新获取即可。
- 转发消息：完整号码、按短信内容识别平台（「Yahoo（短号码 28440）」），邮件标题带验证码，HTML 卡片；Telegram/飞书/企微同一文字格式。
- Telegram：绑定按钮、可重新获取链接、弹窗自动检测、机器人回「绑定成功」。
- 重启后 API、Worker active，health ok/ok/real，Worker 40 秒内无错误。待用户实测：新邮箱注册、Telegram 绑定、真实验证码的邮件和 Telegram 样式。

## 按档位卖号、PinClode 续期、连接告警、清理（2026-11-20 11:47，用户授权）

- 线上版本 `fefcbdc`（含 `fb20741`）。从 `8c0576c` 复制；后端和契约整份替换，前端只上传新增的 17 个文件，再删除新构建里没有的旧文件，核对前端目录与本地构建一致。保留 `ba0a51b`、`b0b6d1b`、`9e7a6c3`、`8c0576c`。
- 挑号：`/buy` 显示三档收据和每档库存，可选区号；`POST /api/ownline/catalog/pick` 随机分配，结账页锁号。线上 `/api/ownline/catalog/tiers` 返回 3–10 天 4 个、11–20 天 15 个、21–30 天 31 个；公开号码列表 `/api/ownline/catalog/numbers` 在生产返回 404。
- PinClode 续期改用 PinClode 返回的 `refreshExpiresAt`（`pc/worker.ts`，共用代码），每次续期得到新的 7 天，不再到期必断。
- 连接告警（`ownline/connection-watch.ts`）已部署，但 `OWNLINE_OPS_ALERT_EMAIL` / `OWNLINE_OPS_ALERT_TELEGRAM_CHAT` 未设置，所以不会发送。用户决定邮箱暂不填。
- systemd：给 `ownline-api`、`ownline-worker` 加了 `/etc/systemd/system/<unit>.service.d/restart.conf`（`Restart=always`、`RestartSec=5s`、`StartLimitIntervalSec=0`），任何退出都会自动拉起。
- 清理：删除前端模拟支付页、转发页的模拟绑定控件，隐藏「店铺域名」页和 `/s/:slug` 店铺展示页。后端模拟代码保留，因为集成测试依赖它们，而且生产环境不会走到。

## 审查修复与短信趋势（2026-11-20 12:27，用户授权）

- 线上版本 `6cbbcc4`。另一个会话当时在工作区新增 `ownline/hosting-contribution.ts` 并改了 `module.ts`（未提交），所以这次从提交 `6cbbcc4` 用 `git archive` 导出干净代码到草稿目录构建，确认发布产物不含 `hosting-contribution.js`。前端增量上传 19 个文件，目录与构建一致。保留 `fefcbdc` 等旧版本。
- 内容：钱相关重试用固定幂等键（下单/续费/叠加包/后台发放），充值失败后可重开订单、查状态不再持锁等网关，Epusdt 回调验证失败回 503 让网关重试，飞书/企微 200 内错误码判失败，告警发出才记录，注册验证码并发限额，PC 续期超时不丢新令牌，代理工作台短信趋势改为后端按天统计（`GET /api/pc/messages/daily`），新增 `OWNLINE_TIME_ZONE`（默认 Asia/Shanghai）。
- 集成测试 88/88 通过（本机 15433 上的一次性 `_itest` 库；本机 PG 于 11-19 19:09 异常停止，今天 12:10 重新启动，自动恢复正常）。

## 安全检查与修复（2026-11-20 12:43，用户授权）

- 线上版本 `5dc3eb7`（同样从提交导出干净代码构建，不含另一个会话未提交的 `hosting-contribution`）。集成测试 88/88。
- 外部检查通过的项：未登录访问受保护接口都返回 401；非法输入、SQL 注入、路径穿越被校验挡住，报错里没有堆栈；1MB 请求体返回 413；忘记密码不泄露邮箱是否注册；伪造的 Epusdt 回调被拒；其他网站来源和不带来源的写请求都被拒（ORIGIN_REJECTED）；跨域不放行；登录限流有效，伪造 X-Forwarded-For 绕不过。
- 修复：转发请求加 10 秒总时限；邮箱转发验证码按收件地址限频（每分钟 1 次、每小时 5 次）；登录锁定改为「邮箱+IP」10 次加「邮箱」100 次两层；开启注册验证时拒绝未经验证的改邮箱，资料接口限 5 次/分；每个 IP 最多 5 个账号同时锁号；Webhook 签名改为签 `${X-Timestamp}.${body}`（买家接入文档已更新，已有接收方需要按新格式验签）；店铺域名的路径检查忽略大小写和重复斜杠；翻页游标严格校验。
- Nginx：新增 `/etc/nginx/snippets/ownline-security-headers.conf`（HSTS、X-Frame-Options DENY、nosniff、Referrer-Policy、基础 CSP、Permissions-Policy），每个带 add_header 的 location 都 include 一次；`server_tokens off`。备份 `*.bak-20261120-124051`。
- 未处理：转发验证邮件的发件人显示名用的是店铺名（代理店铺暂停，当前只有官方店，风险低）。

## 发件人名称（2026-11-20 15:3x，用户授权）

- 线上版本 `ac09e3e`（只换后端，从提交导出干净代码构建；前端沿用 `5dc3eb7`）。转发邮件和验证邮件的发件人名称：官方店用店铺名，代理店铺一律用「OwnLine」，防止代理用店铺名冒充其他品牌。
- 本机 PostgreSQL（15433）因电脑内存不足无法创建新连接（日志 error code 487），这次没跑集成测试；改动的两条 SQL 在线上库用只读事务和 EXPLAIN 验证通过。重启后 health ok、45 秒内无错误。

## 发件方显示、数据清理、每日备份（2026-11-20 17:14，用户授权）

- 线上版本 `8a9c951`：转发邮件/Telegram 和网页统一显示平台名（「发件方：OpenAI」），短号码只在认不出平台时显示；验证码识别补了 Instagram/Cash App/Telegram/WeChat 等真实格式。识别逻辑在 `packages/contracts/src/ownline-service.ts`。`48299ce` 误带了另一个会话未提交的 AgentShell 改动（收款开通、店铺域名，引用未提交文件），已由 `8a9c951` 从提交中撤掉，工作区里对方的改动保留未动。
- 表结构不删：空表（outbound_messages、purchase_intents、once_* 等）挂着触发器和外键，短信入库触发器和充值校验都依赖它们，删了会直接失败。
- 数据清理（事务内）：删 12 个测试账号（10 个 @ownline.test 巡检号、aaa、liu）及其空钱包和邀请码；保留高玩1/3/4号和 PinClode 代理账号，用户剩 6 个；删 56 条过期 pc_auth_states、2212 条已解决 pc_connection_issues；VACUUM ANALYZE。清理前备份 `/var/backups/ownline/ownline_sandbox-20261120-165953-before-cleanup.dump`。
- 每日备份：`/usr/local/bin/ownline-backup`，由 `ownline-backup.timer` 每天北京时间 03:30 执行（pg_dump -Fc，pg_restore -l 校验，本机保留 7 天）。首次执行 `ownline_sandbox-20261120-171437.dump`（23MB）。存在 `/etc/ownline/cos.env` 且装了 coscli 时会同时上传 COS——COS 尚未配置。

## 代理店收款与一键上架（2026-11-20 17:33，用户授权）

- 线上版本 `5efc406`（含 `3628f14`）。从 `8a9c951` 复制；后端和契约整份替换，前端换 17 个文件、删 16 个，与本地构建逐文件哈希一致。保留 `8a9c951`。
- 代理店收款（方案 A）：每个代理店用自己的 Epusdt 商户，钱直接到代理，平台不结算。商户写在 `/etc/ownline/shop-payments.json`（root:ownline 640，按店铺 ID：`{"<shopId>":{"pid":"…","secretKey":"…","enabled":true}}`，可选 `network`、`token`），保存后 API 自动重读，不用重启。网关地址、回调地址、法币沿用官方的 `EPUSDT_*`，回调仍走官方域名。`runtime.env` 新增 `OWNLINE_SHOP_PAYMENTS_FILE`，备份 `runtime.env.bak-20261120-173259-shop-payments`。
- 代理域名 HTTPS：代理把域名 A 记录指向本机，并在工作台验证后，执行 `sudo bash ownline-add-shop-domain.sh <域名>`（仓库 `deploy/`）。脚本签发 Let’s Encrypt 证书，并按官方 443 配置生成 `/etc/nginx/sites-available/ownline-shop-<域名>`。
- 一键上架：`POST /api/ownline/agent/numbers/list-all`。
- 检查：health ok/ok/real，新接口未登录 401，重启后无错误，只有一个 Worker。待测：代理店真实付款（同事）。

## 代理店默认子域名（2026-11-21 11:2x，用户授权提交和发布）

- 线上版本 `d891518`，从 `5efc406` 复制后替换三份构建产物，依赖不变。保留 `5efc406`。没有迁移，集成测试按用户要求没跑（用户自测）。
- 功能：每个代理店开店就有 `https://{slug}.<主域>`；绑定自有主域名后，默认地址 301 跳到自有域名；`OWNLINE_SHOP_BASE_DOMAINS` 第一个是当前主域，后面的旧主域 301 到当前主域（换域名用）。保留名（www/admin/api 等）不能当 slug；主域下的域名不能被代理当自有域名绑定。
- **当前未开启**：`runtime.env` 还没设 `OWNLINE_SHOP_BASE_DOMAINS`，线上 `/api/ownline/site` 返回 `shopBaseDomain: null`，行为与上一版相同。
- 开启步骤：① 阿里云 DNS 加 `*` A 记录 → `43.153.7.111`；② `sudo Ali_Key=… Ali_Secret=… bash deploy/ownline-wildcard-shops.sh mime.monster`（acme.sh dns_ali 签泛域名证书并自动续期，生成 `/etc/nginx/sites-available/ownline-shops-mime.monster`）；③ `runtime.env` 加 `OWNLINE_SHOP_BASE_DOMAINS='mime.monster'`，重启 API 和 Worker。
- 换主域名：新域名重复 ①②，然后改为 `OWNLINE_SHOP_BASE_DOMAINS='新域名,mime.monster'`，旧地址自动跳转。
- **已开启（2026-11-21 11:34，用户授权）**：用户在阿里云加了 `*` A 记录；用用户提供的 RAM AccessKey（仅 DNS 权限）执行 `ownline-wildcard-shops.sh mime.monster`，acme.sh 签发 `CN=*.mime.monster`（到 2027-02-19，root crontab 自动续期，key 保存在 `/root/.acme.sh/account.conf`），证书 `/etc/ownline/tls/wildcard.mime.monster/`，站点 `/etc/nginx/sites-available/ownline-shops-mime.monster`。`runtime.env` 加了 `OWNLINE_SHOP_BASE_DOMAINS='mime.monster'`，备份 `runtime.env.bak-20261121-113348-shop-base`，已重启 API 和 Worker。
- 实测：`https://testshop.mime.monster/` 200，站点信息为 SHOP（高玩1号店）；该子域名下后台和代理工作台接口 404；`admin.`、不存在的子域名为 UNKNOWN，业务接口 404；http 301 到 https；官方 `www` 不变。回退：用备份覆盖 `runtime.env` 后重启两个服务（子域名随即全部 404）。

## 0.1U 测试充值（2026-11-21 11:45，用户要求）

- 线上版本 `38f45c5`（从 `d891518` 复制，只替换后端 `environment.js`、`ownline/recharge.js`）。保留 `d891518`。
- `runtime.env` 加 `OWNLINE_RECHARGE_TEST_CENTS=10`，备份 `runtime.env.bak-20261121-114458-test-cents`。充值页多一个 $0.10 按钮（官方店和代理店都有）；只有这个金额能绕过整美元规则，自定义金额仍须整美元。测完删掉这一行并重启 API/Worker 即关闭。

## 自己的 USDT 付款页（2026-11-21，用户要求）

- 线上版本 `b83b56b`（从 `38f45c5` 复制，替换后端 `ownline/recharge.js`、契约 dist、前端 web-dist）。保留 `38f45c5`。依赖不变（新增的 `qrcode-generator@1.4.4` 只打进前端包）。
- 充值订单返回 `payment`（收款地址、精确 USDT 金额、过期时间，取自 Epusdt 下单快照；只接受 tron/usdt 与合法 T 地址）。充值页和结账快捷充值都在站内显示付款页：金额/地址复制、地址二维码、TRC20 与精确金额提示、倒计时、自动查询到账。不再跳转或新开网关收银台。网关回调和记账不变。
- 刷新页面后回到未完成的订单会恢复付款页；超时后提示不要再转账并可重新下单。

## 裸域修复与巡检（2026-11-23 11:00，用户授权）

- 问题：`mime.monster` 裸域没有站点配置。http 落到 nginx 默认欢迎页；https 证书只有 www，访问报证书错误；跳过证书后 `/app`、`/admin/*` 返回 500。11-23 06:41 有真实访客从 Google 进来，连续碰到 6 次 500。500 的根因是 API 对未知 Host 返回 404，而 `auth_request` 只认 2xx/401/403。
- 修复：
  - 新增 `/etc/nginx/sites-available/ownline-apex`（已启用）：裸域 80 端口保留 ACME 路径，其余请求和 443 一律 301 到 `https://www.mime.monster$request_uri`。裸域不加安全头 snippet，以免 HSTS includeSubDomains 扩大到整个 `*.mime.monster`。
  - 证书 `www.mime.monster` 用 webroot `--expand` 加入 `mime.monster`，到期 2027-02-21，续期配置里 webroot_map 已包含两个名字。
  - `ownline` 和 `ownline-shops-mime.monster` 两个站点：在 `_ownline_session` / `_ownline_admin` 里加 `proxy_intercept_errors on; error_page 404 = @ownline_auth_deny;`（返回 403）。仓库模板 `deploy/ownline-nginx.conf.example` 同步修改；两个店铺脚本从线上主配置生成，会自动继承。
  - 备份：`/etc/nginx/sites-available/ownline.bak-20261123-105946-apex`、`/root/ownline-shops-mime.monster.bak-20261123-105946-apex`。回退方法：用备份覆盖，删除 `sites-enabled/ownline-apex`，然后 reload。
- 实测：http/https 裸域都 301 到 www；www 首页 200，`/app`、`/admin` 未登录 302 到登录页；`/api/health` 200；不存在的店铺子域 `/app`、`/admin` 403（原来是 500）。
- 只读巡检（没有写库）：
  - PC 连接 `3c9b31da…`（代理名下）从 11-18 12:32 起 `REAUTH_REQUIRED/REFRESH_REJECTED`。名下 5 个号，从来没有租约，对买家无影响。需要该代理重新用 PinClode 登录。连接告警目前没有配置收件人，所以掉线 5 天无人发现。
  - 641 条 `QUARANTINED/PC_MESSAGE_RESOURCE_UNCONFIRMED`（11-16、20、21，同一个账号）是实时短信，到达时号码还没有本地绑定。涉及 210 个号码，现在全部已经绑定，0 条落在任何租约期内。属于设计内行为，不需要补投。

## 审阅修复发布（2026-11-23 13:0x，用户授权）

- 线上版本 `2acd9c235d`，目录 `/srv/ownline/releases/2acd9c235d`，从 `b83b56b` 复制后替换 `services/core/dist`、`packages/contracts/dist`、`apps/ownline-web/web-dist`。上一版 `b83b56b` 保留。依赖未变。
- 重启 `ownline-api`、`ownline-worker`。核对：health `ok/ok/real`，首页与 `/api/ownline/site` 200，未登录 `/api/ownline/points`、`/api/ownline/admin/deliveries` 401，唯一 Worker，启动后两分钟无错误日志。前端入口 `assets/index-CGLo7Emw.js`。
- 本轮含投递/转发恢复、库存失败隔离、返利锁序、补货不复活下架、精确游标、账单筛选汇总、App 会话隔离与开卡重放。APK `0.6.2+8` 由并发会话发布（`OwnLine-0.6.2-8.apk`，arm64，19.8MB）。
- **迁移 072 未执行**：`072_ownline_sms_receipt_retention.sql` 已在提交中，但远程迁移需对具体数据库另行授权。应用前先在测试库验证两个 guard 的保留例外；应用后不要继续运行旧 Worker。未应用时事件/冲突正文清理与摘要去重不生效，其余修复正常。
- 回退：`sudo ln -sfn /srv/ownline/releases/b83b56b /srv/ownline/current.new && sudo mv -Tf /srv/ownline/current.new /srv/ownline/current && sudo systemctl restart ownline-api ownline-worker`。

## 中英文 + 自选号码 + 取消充值发布（2026-11-23 14:25，用户授权）

- 线上版本 `20261123-1425`（工作区未提交，目录名用时间），从 `2acd9c235d` 复制后替换 `services/core/dist`、`packages/contracts/dist`、`apps/ownline-web/web-dist`；`2acd9c235d` 保留。依赖未变，无迁移。
- 含：充值取消接口 `POST /ownline/recharge/orders/:id/cancel`（会话 ownline-7e）、号码列表 `messageCount`、网页找回密码页修复、`Records.tsx` 一处类型写法（`Boolean(first.error)`，不改逻辑）。
- 核对：health `ok/ok/real`；首页 200、前端入口 `assets/index-C2J23rOY.js`；未登录 orders/points/cancel 401（cancel 部署前是 404）；重启后无 warning 以上日志。
- APK `0.6.3+9`（arm64，19.1MB，sha256 `bffc3fb4…d7ac`）已用 `deploy/ownline-app-release.sh` 发布，说明 `D:/工作文档/ownline/app更新说明/0.6.3.txt`，下载校验一致。
- 回退：`sudo ln -sfn /srv/ownline/releases/2acd9c235d /srv/ownline/current.new && sudo mv -Tf /srv/ownline/current.new /srv/ownline/current && sudo systemctl restart ownline-api ownline-worker`。

## App 0.6.4+10（2026-11-23 16:20，用户授权）

- 只发 App，后端不变（仍是 `20261123-1425`）。新 Logo、开卡页一行提示、号码页空状态、我的页精简。arm64，19.1MB，sha256 `c57448f7…7322`，下载校验一致。说明 `D:/工作文档/ownline/app更新说明/0.6.4.txt`。下次发版 0.6.5+11。

## 支付网关换成 pay.pinclode.net（2026-11-23 16:34，用户提供参数）

- 旧网关 `https://epusdt.121.40.200.35.sslip.io` 已无响应（从本机和服务器访问都不通）；新网关 `https://pay.pinclode.net`（后台 `/sign-in`）。
- 只改了 `/etc/ownline/runtime.env` 的 `EPUSDT_BASE_URL`；`EPUSDT_PID=1002`、密钥、`EPUSDT_NOTIFY_URL`、`EPUSDT_REDIRECT_URL` 不变。付款链接白名单自动包含新网关域名。备份 `/etc/ownline/runtime.env.bak-20261123-163418-paygw`。重启 API/Worker 后 health ok，无报错。
- 代理店收款文件 `/etc/ownline/shop-payments.json` 仍为空，代理店共用这个网关地址。仓库和 nginx 里没有写死旧网关地址。
- 未做：真实下一笔小额充值验证（会在网关产生真实订单，需用户自己在 App 或网页试一笔，可用 `OWNLINE_RECHARGE_TEST_CENTS` 的小额档）。

## App 0.6.5+11（2026-11-23 17:35，用户「有更新直接推送」）

- 只发 App，后端不变。新开屏动画、中英文切换修复、号码页空状态居中、连接超时自动重试一次。arm64，19.1MB，sha256 `c43f8ef3…8572`。说明 `D:/工作文档/ownline/app更新说明/0.6.5.txt`。下次发版 0.6.6+12。

## App 0.6.6+12（2026-11-23 18:00）

- 只发 App。开屏方案 A（克制版）、镭射卡面、登录页改用开屏场景。说明 `D:/工作文档/ownline/app更新说明/0.6.6.txt`。下次发版 0.6.7+13。

## App 0.6.7+13（2026-11-23 18:30）

- 只发 App。3D 台阶开屏、涂鸦卡面、首次慢之后快、英文邀请横幅修复。说明 `D:/工作文档/ownline/app更新说明/0.6.7.txt`。下次发版 0.6.8+14。

## 活动上线（2026-11-23 18:30，用户授权只执行 073）

- 迁移 073 以 `sudo -u postgres psql -d ownline_sandbox` + `SET LOCAL ROLE ownline_owner` 单事务执行并写入 schema_migrations（checksum `053dbab0…3ce0`）；备份 `/srv/ownline/backups/pre-073-20261123-182411.dump`。072 未执行。
- 线上版本 `/srv/ownline/releases/20261123-1830`（复制 1425 后替换 core/contracts dist 与 web-dist 的 index.html+assets）。health ok；`/api/ownline/campaigns`、`/api/ownline/admin/campaigns` 未登录 401；重启后无 warning。
- App 0.6.8+14 已发布。回退：current 指回 `20261123-1425` 并重启 API/Worker。

## 修复发布（2026-11-23 19:10，用户授权）

- 线上 `/srv/ownline/releases/20261123-1910`（复制 1830，仅换 services/core/dist：体验号订单 quote_version 修复）。health ok，无 warning。App 0.6.9+15。回退：current 指回 `20261123-1830`。

## 应用级收信 Webhook 上线（2026-11-24 15:55，用户「全交给你执行」）

- 线上 `/srv/ownline/releases/20261124-1550`：复制 `20261123-1910` 后替换 `services/core/dist`、`packages/contracts/dist`、`apps/ownline-web/web-dist`（前端入口 `assets/index-BB1CQK9p.js`），依赖未变，未执行迁移（072 仍未执行，代码已兼容）。从工作区 HEAD `c128c2f` + 未提交的 Webhook 改动构建，因此**一并上线**了此前未部署的 `b99bd5d` 一键买号托管和 `202d5a8` PinClode 连接稳定性修复。
- 核对：API/Worker active；health `ok/ok/real`；首页 200；公网 `POST /api/ownline/webhooks/pingcode-app` 返回业务 API 的 404 NOT_FOUND（未设 `OWNLINE_PC_APP_WEBHOOK_SECRET` 时按设计关闭）；重启后 2 分钟内无 warning 以上日志。
- 待办：PinClode「应用管理 → 收信 Webhook」填 `https://www.mime.monster/api/ownline/webhooks/pingcode-app`，签名密钥写入 `/etc/ownline/runtime.env` 的 `OWNLINE_PC_APP_WEBHOOK_SECRET`（先备份），重启 API，PinClode 发测试后看管理后台状态；代理各自到「应用服务 → 短信和彩信」授权。
- 回退：`sudo ln -sfn /srv/ownline/releases/20261123-1910 /srv/ownline/current.new && sudo mv -Tf /srv/ownline/current.new /srv/ownline/current && sudo systemctl restart ownline-api ownline-worker`。- 16:26 密钥已写入 `/etc/ownline/runtime.env`（备份 `runtime.env.bak-20261124-162637-appwebhook`），只重启了 API。未签名请求返回 401 WEBHOOK_TIMESTAMP_INVALID；本机用同一密钥签名的测试事件（test=true）返回 200 accepted。剩余：PinClode 后台发测试、代理授权、看第一条真实短信推送。

## 邀请码下载接口与 `/d/邀请码` 短链接上线（2026-11-24 19:58，用户授权仅上线邀请相关改动）

- 线上版本 `/srv/ownline/releases/20261124-1945`：从 `/srv/ownline/releases/20261124-1550` 复制，仅替换 `services/core/dist` 与 `apps/ownline-web/web-dist`（`packages/contracts/dist` 和 `node_modules` 未变，未执行迁移，未改 `runtime.env` 与 nginx）。
- 构建来源：从 `HEAD`（`9c372ff`）干净导出至临时目录，只带入以下邀请相关改动（其余工作区未提交的统计分析、迁移 074、到期号码过滤、短信清理修复等均未带入，构建产物已校验不含 `analytics` 与 `track(`）：
  - 后端：`services/core/src/ownline/app-download.ts`（新文件原样复制）、`services/core/src/ownline/scope.ts`（`officialOnlyPrefixes` 增加 `'/api/ownline/app'`）、`services/core/src/ownline/module.ts`（在 HEAD 版本上仅手动加入 `OwnlineAppDownloads` 与 `OwnlineAppDownloadController` 的 import、provider 和 controller 注册）。
  - 前端：`apps/ownline-web/src/ownline/public/DirectDownload.tsx`（新文件原样复制）、`apps/ownline-web/src/ownline/public/GetApp.tsx`（新文件原样复制）、`apps/ownline-web/src/ownline/routes.tsx`（相对 HEAD 仅增加 `/get` 和 `/d/:code` 路由）。HEAD 的 `ui.tsx` 已包含 `CopyButton` 与 `LinkButton`，`ui.tsx`、`Home.tsx`、`site.tsx` 无需额外补片段即通过类型检查。
- 线上验收：
  - `GET https://www.mime.monster/api/health` 返回 `{"data":{"status":"ok","database":"ok","mode":"real"}}`；`ownline-api`、`ownline-worker` 均为 `active`，`journalctl -n 50` 无新报错。
  - `curl -sI "https://www.mime.monster/api/ownline/app/android.apk?invite=8PJXX3H9"` 返回 `200 OK`，`Content-Length: 20164801`，`Content-Disposition: attachment; filename="OwnLine-0.7.1-17.apk"`。
  - `invite=ZZZZ0000`（不存在的码）与 `invite=@@`（格式错误）均返回 `302 Found`，`Location: /download/android/OwnLine-latest.apk`。
  - 下载 `invite=8PJXX3H9` 的 APK 到本地，`apksigner verify -v` 验证 v2 签名通过（`Verified using v2 scheme (APK Signature Scheme v2): true`）；按附录 A 原型读取签名块 `0x4F4C4956` 字段，成功读回 `invite=8PJXX3H9`。
  - 浏览器打开 `https://www.mime.monster/d/8PJXX3H9` 与 `https://www.mime.monster/get` 均正常渲染。
- 回退：`sudo ln -sfn /srv/ownline/releases/20261124-1550 /srv/ownline/current.new && sudo mv -Tf /srv/ownline/current.new /srv/ownline/current && sudo systemctl restart ownline-api ownline-worker`。

## 网页 A 版 Logo 上线（2026-11-25）

- 用户授权仅发布 Logo。基于 `20261124-1945` 的静态产物替换标准 Logo、小尺寸 Logo 和 favicon。入口为 `assets/index-DxLgI78I-logo-02641abb2ac3.js`。引用新入口的模块使用新地址，旧资源仍可请求。
- 切换 `current` 后，公网健康接口返回 `ok/ok/real`，API 和 Worker 持续运行。Playwright 验证官网首页浅色和深色页眉、标签页图标及登录页标志。
- 网页回退使用 `sudo ln -s /srv/ownline/releases/20261124-1945 /srv/ownline/current.logo-rollback.new && sudo mv -Tf /srv/ownline/current.logo-rollback.new /srv/ownline/current`。



## 意见反馈 + 积压修复上线，App 0.7.4（2026-11-25 14:20，用户授权「加迁移并部署」）

- 迁移 075 以 `sudo -u postgres psql -d ownline_sandbox` + `SET LOCAL ROLE ownline_owner` 单事务执行并写入 schema_migrations（checksum `7f591bf8…e580`）；备份 `/srv/ownline/backups/pre-075-20261125-141429.dump`。072、074 未执行。
- 线上版本 `/srv/ownline/releases/20261125-1420-feedback`：复制 `20261125-logo-a` 后替换 `services/core/dist`、`packages/contracts/dist`、`apps/ownline-web/web-dist`（依赖未变），来自提交 `c43becf`/`ad7b3cb`。一并上线：短信保留期清理 SQL 修复、额度用完的到期号码不再出售/领体验号、买家网页短信限流、埋点代码（074 未执行，写入失败被吞掉）、反馈接口与后台页。
- 核对：API/Worker active；health `ok/ok/real`；`POST /api/ownline/feedback` 无 Origin 时 `ORIGIN_REJECTED`；重启后无 warning。
- App 0.7.4 (20) 已发布（sha256 `58f67760…08b2`），latest.json 说明发布后手工补了一行。
- 回退：`sudo ln -sfn /srv/ownline/releases/20261125-logo-a /srv/ownline/current.new && sudo mv -Tf /srv/ownline/current.new /srv/ownline/current && sudo systemctl restart ownline-api ownline-worker`。

## 网页埋点启用（2026-11-25 15:14）

- 用户明确授权在腾讯云生产库执行 074 的一次性例外。变更前备份 `/srv/ownline/backups/pre-074-20261125-151354.dump`，54,532,411 字节，权限 600，归档目录及数据流读取通过。
- 在 `ownline_sandbox` 以 `ownline_owner` 单事务应用 `074_ownline_analytics_events.sql` 并登记校验和 `412f36360f7c0e27c3dfb04ebb90b41eac120db313f6bda90d8a34919d9170ff`。核对事件表、转发关联字段和 `ownline_app` 权限。072 未执行，075 保留。
- 现网 `20261125-1420-feedback` 已包含埋点代码，沿用当前发布。API 与 Worker 仍 active，公网健康返回 `ok/ok/real`。匿名官网访问触发 `POST /api/ownline/events` 200，库中读到 1 条 `page_view`，线上报表服务按应用角色只读返回 9 个漏斗步骤和 1 位访问者。

## 审阅修复上线 + App 0.7.5（2026-11-25 17:45 / 19:30）

- 17:45 线上版本 `/srv/ownline/releases/20261125-1745-review`：复制 `20261125-1420-feedback` 后替换 `services/core/dist`、`packages/contracts/dist`、`apps/ownline-web/web-dist`，来自提交 `07d58c1`（代码审阅修复：漏斗转化率、充值状态、试用锁顺序、补货、反馈分页等）。无新迁移，依赖未变。核对：本机 health `ok/ok/real`，首页 200，未登录 `/api/ownline/admin/feedback` 401，重启后无 warning。
- 回退：`sudo ln -sfn /srv/ownline/releases/20261125-1420-feedback /srv/ownline/current.new && sudo mv -Tf /srv/ownline/current.new /srv/ownline/current && sudo systemctl restart ownline-api ownline-worker`。
- 19:30 App `0.7.5+21` 已用 `deploy/ownline-app-release.sh` 发布（提交 `adaba6e`），说明 `D:/工作文档/ownline/app更新说明/0.7.5.txt`（6 行，线上 latest.json 与文件一致），APK 副本 `D:/工作文档/ownline/app安装包/OwnLine-0.7.5-release-20261125.apk`。内容：沿虚线撕开即蓄力的开包（预览 `D:/工作文档/ownline/卡面/2026-11-25/开包预览-撕开即蓄力.html`）、云雷/日蚀/斜阳/霜花的落定背景、新卡面斜阳与云雷、金门下架、普通/稀有/传说三档。

## App 埋点 + 076 + App 0.7.6（2026-11-26 12:10，用户授权「执行076，按顺序发版」）

- 迁移 076 以 `sudo -u postgres psql -d ownline_sandbox -v ON_ERROR_STOP=1 --single-transaction`，文件内 `SET LOCAL ROLE ownline_owner; SET LOCAL app.site_id = 'ownline';` 执行并写入 schema_migrations（checksum `e8c2463357d999e4c658314e1238469673065be0f8862c4abeb6cc0126db666e`）；备份 `/srv/ownline/backups/pre-076-20261126-115037.dump`。072 未执行。
- 线上 `/srv/ownline/releases/20261126-app-analytics`：复制 `20261125-1745-review` 后替换 `services/core/dist`、`packages/contracts/dist`、`apps/ownline-web/web-dist`；随后 `20261126-app-analytics-b` 只换 `services/core/dist`（报表不把升级用户算新安装）。依赖未变，未改 runtime.env 与 nginx。工作区未提交。
- 核对：API/Worker active，health `ok/ok/real`，首页 200，`/api/ownline/admin/analytics` 与 `/app` 未登录 401，`POST /api/ownline/events/app` 200，带自由文本 400；冒烟行已删除；真机 Realme 事件入库。
- App 0.7.6 (22) 已发布，sha256 `e77d2d00260ec7640978365dcd3276c15bc4ec94017d8abe0f17f9068728a505`。
- 回退：`sudo ln -sfn /srv/ownline/releases/20261125-1745-review /srv/ownline/current.new && sudo mv -Tf /srv/ownline/current.new /srv/ownline/current && sudo systemctl restart ownline-api ownline-worker`（076 不用回退，旧代码兼容新列）。


## 复审两批 + P1-04 上线（2026-11-27 11:10，用户授权「1.2 可以」）

- 线上 `/srv/ownline/releases/20261127-772312d`：复制 `20261126-app-analytics-b` 后替换 `services/core/dist`、`packages/contracts/dist`、`apps/ownline-web/web-dist`，来自提交 `772312d`。依赖未变，无迁移（072 仍未执行）。
- 核对：API/Worker active；health `ok/ok/real`；首页 200，入口 `assets/index-DJMgKTYE.js`；未登录 `/api/ownline/leases` 401；重启后无 warning。
- App 仍为 0.7.6+22；0.7.7 待用户另行授权。
- 回退：`sudo ln -sfn /srv/ownline/releases/20261126-app-analytics-b /srv/ownline/current.new && sudo mv -Tf /srv/ownline/current.new /srv/ownline/current && sudo systemctl restart ownline-api ownline-worker`。

## 一次性接码上线（2026-11-27 14:50，用户授权「直接上线测试」）

- 迁移 079：备份 `/srv/ownline/backups/pre-079-20261127-144552.dump`；回滚事务核对 orders_product_shape 与 062 一致；`sudo -u postgres psql --single-transaction`，`SET LOCAL ROLE ownline_owner; SET LOCAL app.site_id='ownline'`，登记 checksum `fe0e51a65e15d038919929156f1ee830eb4e6777d20769d2ce99c1d37bb19e28`。
- 线上 `/srv/ownline/releases/20261127-f614f4e`：复制 `20261127-772312d` 后替换三份构建产物，依赖未变，nginx 未改（`location /` 已回落 index.html，`/otp`、`/c/<token>` 可用）。
- 核对：health ok/ok/real；`/api/ownline/otp/platforms` 200；未登录 `/api/ownline/otp/orders` 与 `/api/ownline/admin/otp/platforms` 401；重启后无 warning。
- 回退：`sudo ln -sfn /srv/ownline/releases/20261127-772312d /srv/ownline/current.new && sudo mv -Tf /srv/ownline/current.new /srv/ownline/current && sudo systemctl restart ownline-api ownline-worker`。

## 一次性接码免登录 + 20 平台上线（2026-11-27 15:25，用户「提交并上线」）

- 迁移 080：备份 `/srv/ownline/backups/pre-080-20261127-152159.dump`；单事务 `SET LOCAL ROLE ownline_owner; SET LOCAL app.site_id='ownline'`，checksum `f64ee77c5ea558340cd3f9c8f0bc5c315e3a8f5b5b0eb951db329471e6757945`。
- 线上 `/srv/ownline/releases/20261127-366fb25`（复制 `20261127-f614f4e` 后换三份构建产物）。health ok/ok/real；20 平台；`/otp` 200；无 Origin 的 `POST /api/ownline/otp/checkout` 返回 ORIGIN_REJECTED；重启后无 warning。
- 回退：`sudo ln -sfn /srv/ownline/releases/20261127-f614f4e /srv/ownline/current.new && sudo mv -Tf /srv/ownline/current.new /srv/ownline/current && sudo systemctl restart ownline-api ownline-worker`（080 可留）。

## 官网 App 板块 + App 0.7.7（2026-11-27 16:05，用户「上线吧，0.7.7 也发布一下」）

- 网页：提交 `ced58b4`，`/srv/ownline/releases/20261127-ced58b4`（复制 `20261127-e3fe074` 只换 web-dist）。回退指回 `20261127-e3fe074`。
- 网页打磨：提交 `36bce0a`，`/srv/ownline/releases/20261127-36bce0a`（复制 `20261127-ced58b4` 只换 web-dist，入口 `assets/index-C06UgdV_.js`）。回退指回 `20261127-ced58b4`。
- App 0.7.7 (23)：`deploy/ownline-app-release.sh`，sha256 `1d21e4eadfdfd3bc6961cd4ca38d307259f72177ecf8c61c6d2fe8d00d6dd511`；`OwnLine-latest.apk` 指向 0.7.7，0.7.6 文件保留。

## MALAI 识码与 27 平台上线（2026-11-30）

- 线上版本 `/srv/ownline/releases/20261130-2ba9302`，包含 `36bce0a` 的网页打磨、MALAI 短信识码、27 平台目录和品牌 Logo。保留前一版 `/srv/ownline/releases/20261127-ced58b4`。新版本替换 contracts/core 和 Web 构建产物，传输后核对 687 个文件的 SHA-256。旧网页静态资源仍可由当前目录提供给切换前已打开的页面。
- 生产 `ownline_sandbox` 于北京时间 14:16 执行 `081_ownline_otp_consumer_platforms.sql`。事务使用 `ownline_owner` 与标准迁移锁，登记 checksum `1e0f187da9a90dd4adb2720999286949896939505f963ebde0683d9992b2119b`。执行前备份 `/srv/ownline/backups/pre-081-20261130-141424.dump`，105,182,726 字节，权限 600，`pg_restore` 核对 1,348 个归档条目并完整读取。072 仍未执行。
- API 和 Worker 已加载该发布目录，health `ok/ok/real`，`/` 和 `/otp` 200，未登录订单和管理目录请求返回 401。MALAI Worker 切换后继续同步，未解决的资源问题均早于本次上线。公开目录 27 项，新增 7 项每单 $0.10。Chrome 公网验证桌面目录和手机搜索、选中、付款栏；证据 `output/playwright/ownline-malai-otp/live-*.png`。无真实付款或收码演示。

### 回滚到发布前的 20 平台版本

需要回滚时，从本机运行下方命令。停用新增的 7 个平台并递增报价版本，原有订单和迁移记录保留。切换发布目录后重启 API、Worker，再看公开目录和 `/otp`。备份仅供灾难恢复，按此步骤回滚无需恢复整库。

```bash
ssh ubuntu@43.153.7.111 'sudo -n bash -s' <<'ROLLBACK'
set -euo pipefail
current=/srv/ownline/current
new=/srv/ownline/releases/20261130-2ba9302
previous=/srv/ownline/releases/20261127-ced58b4
test "$(readlink -f "$current")" = "$new"
test -s "$previous/apps/ownline-web/web-dist/index.html"
test -s "$previous/services/core/dist/core/src/main.js"
ln -s "$previous" "$current.rollback-081"
trap 'rm -f -- "$current.rollback-081"' EXIT
sudo -n -u postgres psql -X -v ON_ERROR_STOP=1 --single-transaction -d ownline_sandbox -f - <<'SQL'
SET LOCAL ROLE ownline_owner;
SET LOCAL app.site_id = 'ownline';
SET LOCAL lock_timeout = '5s';
UPDATE ownline_otp_platforms
SET enabled=false, version=version+1, updated_at=now()
WHERE enabled AND id IN ('aol','temu','walmart','shopify','doordash','lyft','airbnb');
SQL
mv -Tf "$current.rollback-081" "$current"
trap - EXIT
systemctl restart ownline-api ownline-worker
systemctl is-active ownline-api ownline-worker
ROLLBACK
curl -fsS --retry 5 --retry-delay 1 https://www.mime.monster/api/health
curl -fsS https://www.mime.monster/api/ownline/otp/platforms | jq '.data.items | length'
```

回滚后目录应为 20 个平台。再次启用这 7 项时，在新版本运行后重新上架，沿用已登记的 081。

## Telegram 客服与公司官网链接上线（2026-11-30）

- 用户授权仅发布 Web。`/srv/ownline/releases/20261130-web-support` 基于 `20261130-2ba9302`，仅叠加 Web 产物，保留上一版静态资源。构建通过，传输后全部 199 个 Web 文件通过 SHA-256 校验。
- 公网 `/`、`/otp` 加载 `assets/index-CUWfpFqo.js`，上一版入口仍返回 HTTP 200。390px Chromium 在公网首页点击并确认 Telegram 客服和公司官网的实际目的地。健康接口正常，目录仍为 27 个平台，API/Worker PID 与切换前一致。APK 清单校验和与下载链接一致，版本仍为 0.7.7 (23)。
- 回滚时确认 `current` 指向本次发布，把它原子切回 `20261130-2ba9302`。API、Worker 不需重启。该回滚只撤销网页链接改动。

```bash
ssh ubuntu@43.153.7.111 'sudo -n bash -s' <<'ROLLBACK'
set -euo pipefail
current=/srv/ownline/current
test "$(readlink -f "$current")" = /srv/ownline/releases/20261130-web-support
ln -s /srv/ownline/releases/20261130-2ba9302 "$current.web-support.rollback"
mv -Tf "$current.web-support.rollback" "$current"
ROLLBACK
```

## 一次性接码邮箱验证上线（2026-12-01）

- 用户授权直接上线。新目录 `/srv/ownline/releases/20261201-otp-email-signin` 基于 `20261130-web-support`，替换 contracts、core 和网页构建产物。上传归档 SHA-256 校验通过。未执行数据库迁移，未直接改写旧访客钱包或付款记录。
- 截至切换，旧访客余额和冻结额均为 0，历史充值 2 笔已过期、1 笔仍待付款。待付款记录保留，最后一次查询时原访客会话已不在库中。若收到迟到的付款，由客服根据原付款记录核对归属。仍持有效旧会话的访客可在 `/otp` 验证尚未注册的邮箱，保留原用户 ID、订单和钱包，并换发正式会话。
- `api:build`、OwnLine Web build 和 `tsc --noEmit` 通过。公网发布入口 `assets/index-BFV-fGY_.js`，前版入口仍返回 200。Chromium 390px 验证首页新文案及点击 Google 付款后出现邮箱验证弹窗。公开目录 27 项，匿名结账 401，无有效验证码的登录请求 400，API 健康 `ok/ok/real`，Worker 运行中。用户已做业务测试，本次发布核验未触发真实邮件或付款。
- 回滚时确认 `current` 仍指向本次发布，再原子切回 `/srv/ownline/releases/20261130-web-support` 并重启 `ownline-api` 与 `ownline-worker`。已绑定的邮箱和原钱包数据随数据库保留。

## getownline.com 域名切换准备

- 用户要求把 OwnLine 官网切到 `getownline.com`。Cloudflare 已是权威 DNS。查询时裸域无 A 记录，`www` 不存在。控制台要求登录，当前会话没有 DNS 管理权限。
- 腾讯云已启用 `/etc/nginx/sites-available/ownline-getownline` 的 HTTP 配置。两个域名的 `/.well-known/acme-challenge/` 读取 `/var/www/ownline-acme`，其余路径在准备阶段返回 404。`nginx -t` 通过，双域名在源站读取临时挑战文件成功，公网 TCP 80 可达。原官网 API 健康正常，Nginx、API、Worker 均 active。
- DNS 接续时在 Cloudflare 添加 `@` 和 `www` 两条 A 记录，均指向 `43.153.7.111`，选择 **DNS only**。权威解析生效后，沿用 Certbot webroot 为两个名字签一张证书，再启用裸域 HTTPS 和 `www` 跳转。
- 旧域名仍承载 Android API、更新下载、访客会话、PinClode 登录与收信回调、Epusdt 通知和代理店。PinClode 的登录状态 Cookie 绑定发起登录的域名，换主域时应保留旧域完整授权路径，直到新的回调在 PinClode 登记。验收新域首页、`/otp`、官方站点范围、目录及旧入口后再启用官网跳转。
- 准备配置可通过停用 `/etc/nginx/sites-enabled/ownline-getownline` 并运行 `nginx -t` 后重载撤销。记录见 `RUN-20261201-ownline-22244-domain-prep`。

## getownline.com 上线与旧域退役

- 用户在 Cloudflare 加入裸域和 `www` 的 A 记录并开启代理。两条记录都通过 HTTP-01，Certbot 签发双域证书，有效期至 2027-03-01。`www` 和 HTTP 均 301 到新域 HTTPS，保留路径和查询参数。新站只信任 Cloudflare 官方网段传入的访客 IP，已在源站日志验证。新域为官方站点，首页、`/otp`、`/get`、27 项一次性接码目录、API 健康及未经登录的访问守卫通过；Chromium 实际打开首页和 `www` 下的 `/otp`。
- Epusdt 新通知与返回路径、重置密码默认地址、OwnLine 公共链接使用新域。DNS 停用前，新旧 Epusdt POST 路由均可达，空请求返回 415。生产检查曾有 1 笔待处理充值，未创建真实订单或直接写业务库。
- 用户导入了四条 Resend 邮件记录，Cloudflare 两台权威 DNS 均已提供记录，Resend 显示全部 `verified`。生产 `SMTP_FROM='noreply@getownline.com'`，SMTP 连接和认证通过，未发送实测邮件。备份 `/etc/ownline/getownline-smtp-aLRJZ6xx/`。PinClode 运行时回调和 `/agent` 已改为新域，备份 `/etc/ownline/getownline-pc-MQFiZ0kL/`，管理端发布待核实。
- 生产无启用的代理店或生效的代理自定义域。已清空 `OWNLINE_SHOP_BASE_DOMAINS`，官方站点接口返回 `shopBaseDomain: null`。启用新代理默认地址前先接入 `*.getownline.com` 和可续期证书。配置备份 `/etc/ownline/getownline-shop-base-CvOBov3Z/`。
- Android 0.7.8 (24) 已发行，和 0.7.7 的发布签名一致，编译产物指向新域，公网清单及下载 SHA-256 一致。已停用旧 DNS 的情况下，旧 App 从 `https://getownline.com/get` 下载覆盖安装，需要时用原账号重新登录。新版尚未做真机覆盖试装。
- 官网下载二维码已发布到 `20261201-getownline-web`。生产构建、117 个上游文件完整性、归档 SHA-256 与 Chromium 下载区域通过。需要撤销这一项时，可将 `current` 切回 `20261201-buyfix-a91ce54`，无需重启服务。
- 用户暂停阿里云旧域 DNS 后，腾讯云已停用 OwnLine 的旧 `www`、裸域和通配站点，归档旧 `www.mime.monster` 的 Certbot 续签配置，并移除旧 Host 和 Origin。源站 API 的旧 Host 返回 404，公网新官网、`www` 跳转、代理入口、27 项目录、APK 清单和服务健康均通过。下线备份 `/etc/ownline/retired-mime-Wk0etWAd/`，包含三条站点软链接、旧续签配置、运行配置和新站配置。Duplex 独立站点仍使用旧泛域证书，保留其配置和证书。代理店部署脚本现在从新官网的 HTTPS 块生成配置，已检查 Bash 语法与仅提取一个站点块。
- 域名切换前备份在 `/etc/ownline/getownline-cutover-20261201-172730-S4X198/`，包含 `runtime.env` 和两个站点文件。需要回滚时还原相应文件，`nginx -t` 通过后重载，若修改环境文件则重启 API 和 Worker。记录 `RUN-20261201-ownline-22244-domain-cutover`。

## Turnstile 人机验证与短信体验优化（2026-12-02）

- 用户授权部署。先将 `feat/analytics-drill`（`247dff8`，含 `/app/support`、`/app/feedback`、数据分析钻取与购号修复）无冲突合入当前工作区，统一构建 `contracts`、`core` 与 `ownline-web`（`verify:upstream` 117 文件无变更）。
- 线上新版本 `/srv/ownline/releases/20261202-turnstile-sms`（基于 `20261202-home-refocus` 复制后替换三份构建产物，无数据库迁移）。
- 内容：① 代理「短信取码」新增「只看已售号码」前后端分页筛选（`GET /api/pc/messages?soldOnly=true`）；② Cloudflare Turnstile 人机验证（覆盖登录、注册、注册发码、`/otp` 发码、忘记密码；自动豁免 Android App 与未托管的外部代理域名）；③ 识别 `X App`（`X (Twitter)`）与中文前置验证码，未识别短号码排版弱化为灰色 `发件短号 xxxxx`。
- `/etc/ownline/runtime.env` 写入 `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY`，备份 `/etc/ownline/runtime.env.bak-20261202-turnstile`。Nginx 安全头 CSP 未限制 `script-src`/`frame-src`，无需修改。
- 验收：`nginx`、`ownline-api`、单一 `ownline-worker` 均为 `active`；`/api/health` 返回 `ok/ok/real`；`/api/ownline/site` 返回 `turnstileSiteKey`；无 token 调 `POST /api/auth/login` 返回 400 `TURNSTILE_REQUIRED`；`/login` 返回 200。
- 回滚：用 `/etc/ownline/runtime.env.bak-20261202-turnstile` 覆盖 `runtime.env`，将 `/srv/ownline/current` 原子切回 `/srv/ownline/releases/20261202-home-refocus` 并重启 `ownline-api.service` 与 `ownline-worker.service`。

## 服务器迁移至 `8.218.73.2`（2026-12-02）

- 用户授权将 OwnLine 从腾讯云硅谷（`43.153.7.111`）整体迁至 `8.218.73.2`（Ubuntu 24.04.2 LTS，2 核 / 3.4 GiB / 49 GB，`ssh root@8.218.73.2` 已配置本机公钥免密登录）。
- 新机已安装 PostgreSQL 18.7、Nginx 1.24、Certbot 2.9，并同步 `/opt/ownline/node`（v24.21.0）、`/srv/ownline/releases/20261202-turnstile-sms`（`current` 指向它）、`/srv/ownline/downloads`、`/etc/ownline/runtime.env` & `shop-payments.json`、Nginx 配置与 `getownline.com` Let's Encrypt 证书、systemd 服务与 `/usr/local/bin/ownline-backup`。
- 为避免双 Worker 冲突，先在 `43.153.7.111` 停止并禁用 `ownline-api.service`、`ownline-worker.service`、`ownline-backup.timer`，再导出最新库快照（留存于旧机 `/srv/ownline/backups/pre-migration-20261202.dump` 与新机 `/srv/ownline/backups/migrated-from-sv-20261202.dump`）并在新机单事务恢复，同时配置 `ALTER DATABASE ownline_sandbox SET app.site_id = 'ownline'`。行计数核对完全一致（`users=17`、`phone_numbers=12026`、`orders=43`、`ownline_leases=37`、`schema_migrations=71`）。
- 验收：`postgresql@18-main`、`nginx`、`ownline-api`、单一 `ownline-worker`、`ownline-backup.timer`、`certbot.timer` 均为 `active`；通过 `--resolve getownline.com:443:8.218.73.2` 实测 `/api/health` 返回 `ok/ok/real`、`/api/ownline/site` 返回 `turnstileSiteKey`、无 token 登录返回 400 `TURNSTILE_REQUIRED`、`/ /login /otp /get /download/android/latest.json` 全部 200。临时迁移 SSH 密钥已从双机清除。
- **切换 DNS**：用户在 Cloudflare 将 `@`（`getownline.com`）和 `www` 的 A 记录改为 `8.218.73.2` 即可无缝切换公网流量（HTTPS 证书已就绪）。
- 回滚：若需切回旧机，先停新机 `ownline-api`/`ownline-worker`，将 Cloudflare A 记录改回 `43.153.7.111` 并在旧机重新启用 `ownline-api` 与 `ownline-worker`。

## PinClode 短信分域发布（2026-12-03）

- `8.218.73.2` 的 `/srv/ownline/current` 指向 `20261203-pinclode-sms`。仅替换已核对哈希的环境和 PinClode 连接器模块，`runtime.env` 新增 `OWNLINE_PC_SMS_BASE_URL=https://api.pinclode.net`。短信拉取走新域，登录、令牌续期、号码和买号继续走 `https://pinclode.net/pingcode`。
- 生产 Worker 的 TLS 连接已观察到新域。两条活跃连接完成号码快照和短信轮询，公网首页、健康和目录 HTTP 200。上线证据及回滚步骤见 [发布记录](lp-once-v41-master-plan.md#run-20261203-ownline-pinclode-sms-release)。

## 源站关闭直连与体验号/邮箱防刷加固（2026-12-04）

- 用户授权部署代码加固并关闭 `8.218.73.2` 的 `80/443` 源站直连（仅放行 Cloudflare 回源网段）。
- 应用发布：`8.218.73.2` 新目录 `/srv/ownline/releases/20261204-trial-turnstile` 克隆自 `20261203-home-trust`（保留 `node_modules` 含 `mmdb-lib` 与上一版静态哈希资源），替换 `contracts/dist`、`services/core/dist` 并叠加 `ownline-web/web-dist`（归档 SHA-256 `93dc301add965befd9a21536e4d5e50ec83747d0938c183721a067648543da75`）。`GET /api/ownline/campaigns` 对原生 App 请求隐藏 `trial`；`POST /api/ownline/campaigns/trial` 与 `POST /api/auth/email-signin/code` 启用严格 Turnstile（禁请求头豁免）；注册及登录发码拦截一次性临时邮箱（`400 EMAIL_DISPOSABLE_BLOCKED`）并设每 `/24` 网段 10 次/时、全站 120 次/时发信守卫。
- 源站防火墙：新增 `/etc/ownline/origin-firewall.nft` 与 `/etc/systemd/system/ownline-origin-firewall.service`（已 `enable --now`），`nftables` 仅允许回环 `lo`、已建立连接及 Cloudflare 官方 IPv4/IPv6 网段访问 TCP `80/443`，其余外网直连在内核层丢包；SSH `22` 及出站连接不受影响。
- 验收：经 Cloudflare 访问 `/`（`assets/index-S3X9-jNt.js`，旧入口 `assets/index-DM1hnsUD.js` 仍 200）、`/otp/`、`/get/`、`/api/health`（`ok/ok/real`）、27 平台全部 200；绕过代理直连 `8.218.73.2:80/443` 连接超时（`exit 28`），内核丢包计数递增；伪造原生请求头调 `/api/auth/email-signin/code` 返回 `400 TURNSTILE_REQUIRED`；`guerrillamailblock.com` 与 `euploading.com` 调注册发码返回 `400 EMAIL_DISPOSABLE_BLOCKED`。
- 回滚：
  - 回滚应用：`ln -sfn /srv/ownline/releases/20261203-home-trust /srv/ownline/current.new && mv -Tf /srv/ownline/current.new /srv/ownline/current && systemctl restart ownline-api ownline-worker`
  - 关闭源站直连拦截：`systemctl disable --now ownline-origin-firewall.service`
  - 详细证据见 [总文档记录](lp-once-v41-master-plan.md#run-20261204-ownline-origin-and-trial-hardening)。

## Stripe 银行卡充值预上线（2026-12-04）

- 生产机 `8.218.73.2` 基于 `20261204-tencent-ses-only` 克隆并叠加 `D:\ownline-stripe` 构建产物（归档 SHA-256 `67940b7294cc23386f622920b6e8881d7c58a46c6473394c57a96088333e800d`），切换 `/srv/ownline/current` 至 `/srv/ownline/releases/20261204-stripe` 并重启 `ownline-api` 与单一 `ownline-worker`，完整保留 `tencent-ses.js`、后台短信视图及防刷改动。
- `/etc/ownline/runtime.env` 已写入 `STRIPE_SECRET_KEY`、`STRIPE_WEBHOOK_SECRET` 与 `OWNLINE_STRIPE_ENABLED='true'`（备份 `/etc/ownline/runtime.env.bak-20261204-stripe`）；公网无签名调 `POST https://getownline.com/api/ownline/recharge/stripe/webhook` 返回 `400 PAYMENT_SIGNATURE_INVALID`，源站调 `api.stripe.com` 返回 `200`，`/`（`assets/index-z8_INwzd.js`）与 `/api/health` 返回 200。
- 回滚：`ln -sfn /srv/ownline/releases/20261204-tencent-ses-only /srv/ownline/current.new && mv -Tf /srv/ownline/current.new /srv/ownline/current && systemctl restart ownline-api ownline-worker`。详见 [总文档记录](lp-once-v41-master-plan.md#run-20261204-ownline-stripe-deploy)。

## 腾讯云 SES 全量发信上线与停用 Resend（2026-12-04）

- 模板 `240793`（`OwnLine邮箱验证码`）审核通过后，用户提供 CAM 子用户 `email` 凭据并要求停用 Resend、全部使用腾讯云 SES。
- 线上版本 `/srv/ownline/releases/20261204-tencent-ses-only`（从 `20261204-otp-admin` 硬链接克隆，先 `unlink` 再替换 `registration-email.js`、`password-recovery.js`、`ownline/forward-senders.js` 并新增 `tencent-ses.js`，原 `20261204-otp-admin` 字节未变）。
- `/etc/ownline/runtime.env` 已移除全部 6 项 Resend `SMTP_*` 变量，写入 `TENCENT_SES_REGION='ap-hongkong'`、`TENCENT_SES_FROM='noreply@otp.getownline.com'`、`TENCENT_SES_TEMPLATE_ID='240793'`、`TENCENT_SES_RESET_TEMPLATE_ID='240808'`、`TENCENT_SES_FORWARD_TEMPLATE_ID='240809'` 及子用户密钥，备份 `/etc/ownline/runtime.env.bak-20261204-tencent-ses`。
- 模板状态：`240793`（注册/登录验证码及转发绑定验证）已过审生效；`240808`（`OwnLine密码重置`）与 `240809`（`OwnLine短信转发通知`）已通过 API 提交审核，过审后自动生效无需重启。
- 注意：源码写入 `D:/ownline`（`tencent-ses.ts`、`registration-email.ts`、`password-recovery.ts`、`ownline/forward-senders.ts`、`environment.ts`）；若后续从 `D:/ownline-home` 整包构建 `services/core/dist` 发布，需先同步这 5 个文件。
- 回滚：
  ```bash
  cp -pf /etc/ownline/runtime.env.bak-20261204-tencent-ses /etc/ownline/runtime.env
  ln -sfn /srv/ownline/releases/20261204-otp-admin /srv/ownline/current.new
  mv -Tf /srv/ownline/current.new /srv/ownline/current
  systemctl restart ownline-api ownline-worker
  ```
  详细证据见 [总文档记录](lp-once-v41-master-plan.md#run-20261204-ownline-tencent-ses-release)。

## Stripe 风控加固与腾讯云 SES 合并上线（2026-12-04）

- 用户完成真实刷卡入账验收（订单 `OLRBA37D8F7EB124B14A741CB70BAD8`，实付 `\$1.36`、到账 `\$1.00`）后，授权合并修复 `20261204-stripe-otp` 覆盖引发的邮件发码回退，并一次性上线 Stripe 风控加固。
- 在 `D:\ownline-stripe` 完整合入 `tencent-ses.ts`、`registration-email.ts`、`password-recovery.ts`、`ownline/forward-senders.ts`、`environment.ts`（`TENCENT_SES_*`）及 `ownline/otp.ts` + `ownline/otp-controller.ts`（`GET /api/ownline/admin/otp/messages`），并新增：
  - `OWNLINE_STRIPE_MIN_CREDIT_USD=10`（`\$10` 银行卡起充门槛）与中性商品名 `'OwnLine one-time service order'`；
  - `POST /api/ownline/recharge/orders` 限流（12 次/分钟）与同账号 35 分钟内未付 Stripe 订单上限 3 笔（`429 RECHARGE_PENDING_LIMIT`）；
  - `StripeProvider` 强制校验 `livemode === this.livemode`；Webhook 控制器加 `@SkipThrottle()`；
  - `charge.dispute.created` 自动将买家 `users.account_status` 置为 `'DISABLED'` 并清理 `sessions` 与 `password_reset_tokens`；
  - `/buy/checkout` 快捷充值弹窗 `QuickTopUp.tsx` 支持切换 `银行卡 (Stripe)` 与「取消重选」（同步过期 Stripe Session），`/otp` 支持 `?recharge=<uuid>` 回跳恢复。
- 发布至 `8.218.73.2` `/srv/ownline/releases/20261204-stripe-hardened`（归档 SHA-256 `85707fce089b379be3e751d21b121fe914b85c9c281ad55733f34a45bb68c044`），`ownline-api`、`ownline-worker`（单实例）、`ownline-origin-firewall`、`nginx` 均为 `active`；公网 `/api/health` 正常，`GET /api/auth/register/email-code` 恢复返回 `{"data":{"required":true}}`，`GET /api/ownline/admin/otp/messages` 返回 `401`。
- 回滚：
  ```bash
  ln -sfn /srv/ownline/releases/20261204-stripe /srv/ownline/current.new
  mv -Tf /srv/ownline/current.new /srv/ownline/current
  systemctl restart ownline-api ownline-worker
  ```
  详见 [总文档记录](lp-once-v41-master-plan.md#run-20261204-ownline-stripe-hardening-and-ses-merge)。

## Android App `0.7.9 (25)` 接入 Stripe 充值并发布（2026-12-04）

- App 端 `topup_page.dart` / `models.dart` / `api.dart` 已接入 `USDT / 银行卡 (Stripe)` 切换、通道费试算展示、`\$10` 起充校验、拉起外部浏览器付款及切回 App 自动即时查单；`deploy/ownline-app-release.sh` 默认主机更新为 `root@8.218.73.2`。
- 构建 `arm64-v8a` 正式签名包（`CN=OwnLine`，SHA-256 `f0e834882ebf176b5df6f49051adbb88698501e2845be23289a4dd7dfb3defa4`）并原子发布至 `/srv/ownline/downloads/android/OwnLine-0.7.9-25.apk`，`OwnLine-latest.apk` 与 `latest.json`（`versionCode=25`、`minVersionCode=25` 强制更新）均已更新并公网核验通过。详见 [总文档记录](lp-once-v41-master-plan.md#run-20261204-ownline-app-079-stripe-release)。
