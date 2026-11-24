# OwnLine 今日现场（OwnLine 会话的第一份读物）

> **PinClode 应用级收信 Webhook（2026-11-24，未提交；15:55 已部署腾讯 `releases/20261124-1550`，同时带上一键买号与连接稳定性修复；未迁移；16:26 密钥已配置，签名测试 200；等代理授权与首条真实推送）：** 依据用户下载的新版《应用接入文档》：PinClode 改为超管在「应用管理 → 收信 Webhook」配一个地址+密钥，按 `data.subject` 区分用户；用户在「应用服务 → 短信和彩信」授权接收新短信/彩信。改动：后端新增 `POST /api/ownline/webhooks/pingcode-app`（`pc-webhooks.ts` receiveApp，与旧路由共用验签；按 subject 匹配连接后只唤起拉取；未匹配回 2xx；测试/拒绝状态存内存），新环境变量 `OWNLINE_PC_APP_WEBHOOK_SECRET`（未设则该接口 404）；Worker 把最近 24h 的应用级推送也算作「已推送」，备份拉取每分钟一次；契约 `app` 字段；代理「短信推送」页改为两步（去 PinClode 授权 → 等首条推送），用户要求代理页完全不显示旧版按账号推送（旧路由后端仍可用，管理后台仍可移除）；管理后台显示平台回调地址与状态，旧表格标为旧版。彩信正文/附件**未导入**（短信列表没有彩信）。api:typecheck、OwnLine web typecheck、api:build、web build 通过；未跑集成测试。用户「全交给你执行」后整包部署，详见 `OWNLINE-TENCENT-HANDOFF.md` 末节。**下一步：**在 PinClode 应用管理填 `https://<站点>/api/ownline/webhooks/pingcode-app`，密钥写入服务器 env 并重启 API，后台发测试核对；代理各自在 PinClode 授权。说明见 `deploy/README.md`「应用级收信 Webhook」。

> **PinClode 连接稳定性修复（2026-11-23 晚，会话 ownline-e1，未提交、未部署）：** ①凭证续期结果不明（超时、断网、5xx、429、Worker 中途停止）时不再清掉 refreshToken，而是保留并按 15 秒→5 分钟退避重试；只有 PinClode 明确拒绝（4xx）才要求重新授权（`pc/worker.ts` refresh、`refreshRetry`；`worker-scope.ts` `claimRefreshCandidate` 新增 `skipIds`）。②拉短信时任何 4xx 都会把连接标成「需要重新授权」→ 现在只有 401/403 才算授权失效（`pollAccessRejected`）。③429 限流：`PcHttpFailure` 带 Retry-After；整账号号码分页遇 429 等待后重试同一页（最多 5 次），不丢已读页；拉短信遇 429 按 Retry-After（至少 30 秒）再来。工作台连接问题新增 `REFRESH_RETRYING`/`REFRESH_RESULT_UNKNOWN`/`PC_RATE_LIMITED` 文案。共享 core，LP 重新部署时同样生效。api typecheck、web tsc 通过；未跑集成测试。测试代理 `3c9b31da…` 掉线按用户说明不处理。

> **代理工作台「一键买号托管」（2026-11-23 17:00，会话 ownline-e1，未提交、未部署）：** 用户定：给代理和官方店用（官方店也是代理工作台账号），C 端从现货买；PinClode 已开通买号权限；托管续费由账户主人在 PinClode 自己决定，本站不管。实现：后端 `services/core/src/ownline/number-purchases.ts` + `number-purchase-controller.ts`（`/api/ownline/agent/number-purchases` 的 plans / quotes / orders / orders/:id，用代理自己 PinClode 连接上的应用凭证转调 `/api/app/v1/number-purchases`，不存订单、不碰钱；凭证由 Worker 提前续期，接口遇 401 只把到期时间提前让 Worker 续；查询详情时若已有交付就触发一次立即同步），`PcHttpProvider.numberPurchase()` 只允许这几个路径；契约 `ownlinePurchase*`；网页 `apps/ownline-web/src/ownline/agent/NumberPurchase.tsx`（+`purchase.css`）替换原 `/agent/stock`「获取号码」说明页：选套餐和数量 → 报价（倒计时）→ 确认下单（调用方持有幂等键，丢响应再点只查原单）→ 弹窗逐号进度（处理中每 7 秒刷新）；工作台其他「获取号码/补货」按钮改为站内跳转。无迁移。API typecheck、web `tsc` 通过。**未验证**：没有用真实 PinClode 跑过（用线上凭证做只读探测被权限系统拦下），返回字段按文档写；部署后先在工作台打开「获取号码」看套餐能否加载，再由用户决定是否下一笔真单。

> **修复 + App 0.6.9+15（2026-11-23 19:10，会话 e6c2，用户授权发布）：** ①领体验号 500：orders_quote_version_check（quote_version 须 >0），改用店铺定价版本，并补写 ownline_order_terms；线上 `20261123-1910`（只换 core dist）。②开屏速度 SplashPace 首次 ×1.9（约 4.8 秒）、之后 ×1.0（约 2.5 秒）。③改昵称「安全连接失败」：失败请求未到 nginx，手机代理网络掐断新 TLS 握手；App 对未发出的请求（连接超时/握手失败/连接 SocketException）最多重试 2 次，HttpClient idleTimeout 50 秒减少新握手。④收件箱空状态去掉示例卡「你的第一张卡」（用户：会以为是系统送的）。下次 App 发版 0.7.0+16。

> **上线活动（2026-11-23 18:30，会话 e6c2，用户授权「只执行 073 并上线」）：** 用户定：体验号每天 10 个、共 50 个、号码剩 1–10 天；兑换码发赠送金且 $5 要能买号（3–10 天档 $1.99、11–20 天档 $3.99 均可）；首充满 $10 送 $2；邀请奖励由我定（好友首单现金 ≥$1 后双方各 $1，同设备/同网络不发，6% 返利照旧）；不要 USDT 图文教程（以后接三方支付）。①迁移 `073_ownline_campaigns.sql`（8 张新表 + 默认配置），**已在腾讯 ownline_sandbox 以 ownline_owner 角色单事务执行**（app 用户无建表权限；默认权限自动给 ownline_app arwd）；执行前备份 `/srv/ownline/backups/pre-073-20261123-182411.dump`。**072 仍未执行**（手工只跑了 073，迁移器下次会补 072）。②后端 `ownline/campaigns.ts` + `campaign-controller.ts`：`GET /ownline/campaigns`、`POST /ownline/campaigns/trial`、`POST /ownline/campaigns/redeem`；管理 `/ownline/admin/campaigns`（开关/时间/额度、兑换码批次生成导出停用、体验号领取记录）。体验号=先记赠送金再按正常购买流程下单（订单/租约/流水与普通购买一致），号码池允许低于上架最低天数（`availableNumbersSql(false,true)`）。邀请奖励挂在 `recordReferralReward` 开头，首充挂在 `ownline/recharge.ts` 入账成功后，均在 SAVEPOINT 里，失败不影响主交易。防刷：每账号/每设备一次（`X-Device-Id`，App 用 ANDROID_ID，服务端只存加盐哈希 `OWNLINE_SIGNAL_SALT`）、同网络每天 2 次、兑换码每小时输错 10 次锁、登录/注册记录网络/设备信号用于邀请自查。③网页：买家总览/余额页 `buyer/Campaigns.tsx`；后台「活动」页 `admin/AdminCampaigns.tsx`。④App 0.6.8+14：收件箱/号码页空状态「免费领体验号」、我的「兑换码」、充值页首充提示、邀请页双方奖励说明（`ui/campaigns.dart`）。⑤线上版本 `20261123-1830`（从 `20261123-1425` 复制后替换三份构建产物；回退：把 current 指回 1425，073 的表留着无害）。⑥**库存提醒**：上线时剩 1–10 天的可售号只有 11 个（全是剩 2 天），总量 50 要靠后续号码自然到期补充；不够时可在后台把天数上限调到 20。未跑测试（用户自测）。下次 App 发版 0.6.9+15。

> **App 0.6.7+13（2026-11-23 18:30，会话 e6c2）：** 用户：首次打开慢、之后快；卡面用涂鸦；拉开后要 loading 参考里「随进度堆叠的 3D 台阶」；英文邀请横幅撑高。①`splash.dart` `SplashPace`（SharedPreferences `splash_seen`，首次 ×1.4≈3.5 秒，之后 ×0.7≈1.75 秒，`main.dart` 启动时加载）；时间轴基准 2500ms。②隧道换成 `paintSteps`：9 块转角圆角厚板透视俯视（rotateX .6，透视 .0009），从底往上逐块落下堆成台阶，卡片落在塔顶（按塔顶投影点对齐），登录页同场景常驻慢转。③`splashFace` 改 `Skin.street`（涂鸦，分层烘焙），开屏 didChangeDependencies 预烘焙，登录页同宽共用缓存（`splashCardWidth`）。④`invite_page.dart` 英文文案缩短 + maxLines 1。下次发版 0.6.8+14。

> **App 0.6.6+12（2026-11-23 18:00，会话 e6c2）：** 用户：登录页卡片轮播动画取消、开屏 eSIM 卡面太丑、开屏要更震撼但「不要过于花里胡哨」，选了方案 A。①`login_page.dart` 删掉三张演示卡轮播+验证码通知+彩色光斑，改为开屏同款隧道（`TunnelPainter`，40 秒一单位慢转）+ 镭射卡 `splashFace`（`Skin.holo`，随陀螺仪变色）；`Handoff.target` 指向这张卡，开屏卡飞过去、舞台淡出到同一场景。②`splash.dart`：卡面改用真卡 `NumberCard(Skin.holo)`；拉开时裂缝一次粉紫光（`BlendMode.plus`，已压暗）、隧道从深处冲上来急刹、卡片轻回弹冲出、一道高光扫过卡面、落定时震动一次；隧道抽成 `paintTunnel`。下次发版 0.6.7+13。

> **App 0.6.5+11（2026-11-23 17:20，会话 e6c2，未提交）：** ①开屏重做（`ui/splash.dart`）：系统启动图同款 Logo → 两笔沿左下/右上拉开、中间黑色舞台随之展开铺满（内有逐层转角的方块隧道）→ eSIM 卡倾斜飞入落定 → 顶部「收到验证码」通知数字逐位出现；约 2.1 秒，期间首屏在下面布局/烘焙；登录后卡片飞到收件箱首张卡，未登录则淡出到登录页。②中英文切换修复（`main.dart`）：原来用 `MaterialApp(key: ValueKey(en))`，但 navigatorKey 是同一个 GlobalKey，旧路由被整体搬过去 → 半页旧语言、开关显示旧选择且点不回去；改为语言变化时对全树 `markNeedsBuild`，保留状态。③号码页空状态不居中（`numbers_page.dart` 外层 `SizedBox.expand`）。④改昵称「连接超时」：nginx 日志显示那次 PATCH 根本没到服务器（前后 GET 都正常），是手机网络丢了新连接；`api.dart` 遇 connectionTimeout 自动重试一次（请求未发出，任何方法都安全）。下次发版 0.6.6+12。

> **App 界面精简 + 换新 Logo（2026-11-23 16:10，会话 ownline-e1，未提交；已作为 0.6.4+10 发布）：** 按 `output/reports/ownline-app-ui-trim-task.md`：号码页没有号码时显示空状态（「去开卡」跳开卡页，`NumbersPage.onBuy`），没有使用中的号码时不再显示「0 个号码都在正常接收」；开卡页删掉两行描述和滑动条下的说明，改为一行灰色小提示「可用 X–Y 天 · 续费 $Z/30 天」（上一单未确认时的「不会重复扣款」提示保留）；我的页「网页版」去掉右侧说明。Logo 换成 `C:/Users/27792/Downloads/OwnLine_A_symbol.svg`（两笔交错的黑色符号）：`lib/ui/paint/logo.dart` 重写（`mono` = 白色，登录页暗底用白色）；开屏改为纸色底黑符号，落到卡片时淡出成墨色块（`splash.dart`，`_logo` 146 对齐系统启动图标）；Android 自适应图标前景 `drawable/ic_launcher_foreground.xml`（符号占 108 画布的 34），旧版 PNG 由脚本重绘。旧图标备份 `D:/工作文档/ownline/改前源码/2026-11-23-logo/`。模拟器看过：桌面图标、开屏、登录页；号码页空状态和开卡页小提示需要登录，未实测。下次发版 0.6.5+11。

> **App 0.6.3+9 已发布 + 后端 `20261123-1425` 已上线（2026-11-23 14:25，会话 ownline-e1，用户授权，未提交）：** ①整个 App 中英文切换：`lib/core/i18n.dart`（`L(zh, en)`、`Lang` 存本机，首次按手机语言），根部 `ValueListenableBuilder` 切换即全树重建；开关在登录页右上角和「我的 → 语言」（`LangSwitch` 在 `widgets.dart`）。未翻译的只有 `areas.dart` 城市中文名（英文用 `en` 字段）和 `sender.dart` 识别中文短信的正则（不能翻）。新增界面文字一律写成 `L('中文', 'English')`。②登录/注册弹层：键盘弹起时按钮固定在键盘上方、只有输入框区域滚动、间距收紧、切换链接收起；验证码框提示文字不再被等宽字距拉开。模拟器实测（英文）通过；中文和真机待用户看。③更新：启动画面期间就去取 `latest.json`，开屏结束立即弹出；App 从后台回来再查一次；「以后再说」后同一版本 4 小时内不再弹（强制更新除外）。④后端与 APK 发布详情见 `OWNLINE-TENCENT-HANDOFF.md` 末节。下次 App 发版用 0.6.4+10。

> **App 补功能 + 我的页打磨（2026-11-23 下午，会话 ownline-e1，未提交、未发版）：** 用户定：代理店客户用 App、付费保号、短信转发、推送都**不做**。新增：①自选号码 `lib/ui/pick_page.dart`（开卡页左上「自选号码」→ 区号 + 数字搜索，结果高亮匹配数字 → 底部弹层锁号、选时长、从余额付；丢响应复用原键，`PRICE_CHANGED`/锁号过期自动重锁；买到后跳到该号码）；②订单页 `lib/ui/orders_page.dart`（我的 → 订单，按天分组，点开看订单号/到期/失败原因，处理中可「重新查询」）；③昵称 `lib/ui/account_sheets.dart`（PATCH /account/profile field=displayName）；④联系客服（同文件，读 `/ownline/site` 官方店资料的「联系方式」，**为空时这一行不显示**——需要在官方店资料里填联系方式）。我的页重排：顶部头像+昵称+邮箱（点击改昵称）→ 余额卡（不再从 0 滚动计数）→ 邀请 → [订单 · 卡面图鉴] → [修改密码 · 联系客服 · 网页版 · 检查更新(显示版本号)] → 退出登录；底部版本行去掉。叠加包没做：后端只有本地 Mock，正式 PinClode 没有额度充值接口。`flutter analyze` 0 问题，debug 包已装到模拟器，但模拟器没登录，**登录后的页面没有实际验收**（在线服务注册账号属于写操作，未授权）。发版前 pubspec 要升到 0.6.3+9（0.6.2+8 已发布）。

> **找回密码页 / App 内改密码 / 取消充值订单（2026-11-23，会话 e6c2；14:25 已由 ownline-e1 部署到腾讯 releases/20261123-1425（从工作区打包），App 0.6.3+9 已发布；仍未提交，下一版 App 须 0.6.4+10）：** ① 网页 `/forgot-password` `/reset-password` 坏了：背景是 LinePool 动画场景 iframe（`/login-scene/scene.html`），被 11-20 加的 `X-Frame-Options: DENY` 挡住 → 破图+灰底。已重写 `linepool/welcome/WelcomePasswordRecovery.tsx` 用登录页同款「登机牌」布局（`AuthPage` 导出 `ArrivalsBoard` 复用），`App.tsx` 去掉 `OriginalScene` 并懒加载；逻辑不变。② App「我的 → 修改密码」改为本地弹窗 `ui/password_sheet.dart`（`PATCH /account/profile field:password`，后端早已支持；成功后服务端退出其他设备；含「忘记当前密码？发重置邮件」）。③ 取消充值：后端 `POST /ownline/recharge/orders/:id/cancel`（`ownline/recharge.ts cancel()` + controller），只允许 PENDING/CHECKING 且网关未见付款，否则 409 `RECHARGE_ALREADY_PAID`；已关闭订单原样返回；**无迁移**（库约束本就有 CANCELLED）。安全：取消后若仍有经签名验证的付款到达，`applyObservation` 先把 CANCELLED 改回 EXPIRED 再走原入账（共享的 `services/core/src/recharge.ts` 未改，LP 不受影响）。App `topup_page.dart` 付款页/跳转页/超时页加「取消订单」（确认弹窗），恢复横幅加「不付了，取消这笔」；网页 `CryptoPayment.tsx` 加「取消订单」+ 已取消文案；两端错误码映射已加。检查：`flutter analyze` 0；`tsc --noEmit` services/core 0；ownline-web 只剩另一会话的 `buyer/Records.tsx(143)` 类型错误（非本会话改动，需那边修，否则 web 构建可能失败）。**上线需用户授权**：提交 → 按 git archive 流程部署 API+前端 → App 改版本号（0.6.2+8 已发布，下一版 ≥0.6.3+9，ownline-e1 也在加 App 功能，建议合并发版）。

> **App 已发布 0.6.2（versionCode 8，64 位，2026-11-23 12:5x，用户授权推送）：** 线上 `latest.json` = 0.6.2/8，`OwnLine-0.6.2-8.apk`（19.8MB，sha256 bda418d1…）。这一包**同时含**「App 0.6.1」体验改动和「11 个缺陷修复」两轮（构建时 pubspec 已被另一会话升到 0.6.2+8）。更新说明是两轮合并版（`D:/工作文档/ownline/app更新说明/0.6.2-实际发布.txt`，已直接改线上 latest.json 的 notes，APK/sha 未动）。0.6.1（code 7）从未上线。插曲：发布中途改了 `deploy/ownline-app-release.sh` 导致正在运行的发布读到错位脚本报语法错误（未写服务器）；另一会话的两次 0.6.2 发布同样会失败，已被停掉并清理临时目录——**不要再重跑 0.6.2 发布**（会因版本号不新被拒）。脚本现要求 libapp.so/libflutter.so 只有 arm64；打包命令 `flutter build apk --release --target-platform android-arm64`。**教训：脚本运行中不要编辑它。**本地安装包 `D:/工作文档/ownline/app安装包/OwnLine-0.6.2-release-20261123.apk`。

> **三方审阅修复与腾讯云发布（2026-11-23，提交 `2acd9c235d`，已发布）：** 按复审批注只处理剩余项。后端：投递付费时段查询与开卡/续费共用号码 advisory 锁，租期起点改用加锁后的 `clock_timestamp()` 微秒值；库存快照失败不再阻断同一连接的短信拉取（共享 Worker，仅 OwnLine 分支变更，LP/ONCE 行为不变）；转发入队失败改为可重试并可由运营台「重试转发」补建，已清理回执返回不可重试；返利参与者在钱包/订单号计数前按 UUID 升序加锁，消除邀请人与好友并发下单死锁，返利失败十分钟后再试；手动下架不再被自动补货翻回；订单、返利、短信游标改为数据库微秒精度；账单新增 `kind`/`tz` 与服务端 `summary`（累计获得/累计消费/30 天日消费，预扣不计消费、退回不计收支）；运营投递列表新增 `retryable`。App：请求按会话隔离（退出/换号取消在途请求、旧 401 不再注销新会话）、Cookie 队列化、开卡尝试按账号持久化并在进程重启后只重放原键、续费用订单实际到期时间、充值查询单飞、账单页 mounted 检查。网页：结账快捷充值移出锁号分支并用 `ownline:last-recharge-id` 恢复原单；账单按服务端类型筛选并使用账户级汇总；返利明细分页。发布：后端/契约/前端构建产物切换至 `/srv/ownline/releases/2acd9c235d`，API/Worker 重启，health `ok/ok/real`，home/site 200，单一 Worker。APK 已由并发会话发布为 `0.6.2+8`（arm64，19.8MB，见上一条），构建自同一工作区，包含上述 App 修复。**未执行迁移 072**（仓库规则禁止远程迁移）：事件/冲突正文清理与已清理回执的摘要去重只有在 072 获准应用后才生效；应用代码在 072 之前安全降级为 071 行为。验证：`flutter analyze` 0 问题，`api:typecheck`、`api:build`、`build:web` 通过；未运行集成测试（本机 15433 未就绪），未做真机交易。

> **App/网页 11 个缺陷修复（2026-11-23，用户授权，未提交、未构建安装包、未发布）：** 依据一份外部审查清单逐条核实后修复，全部属实。改前源码备份 `D:/工作文档/ownline/改前源码/2026-11-23-bug修复/`（App 目录未纳入 git，只能靠这个备份回退）。①App 开卡（`packs_page.dart` `_Attempt`）：同一次购买保留锁号、确认价和幂等键；网络中断/5xx/18 秒后仍 PENDING 时不再提示"已退款"，下一次滑动只按原键重放原订单（后端 `ordering.ts` 先查重放）；②锁号报价与档位价不同时先停下显示新价，再滑一次才扣；③付款页区分"已收到转账正在入账"（`providerState=paid_awaiting_callback` 或 `PAID_UNCREDITED`）和"付款时间已过"，两种都不再显示地址/二维码（App `topup_page.dart` + 网页 `CryptoPayment.tsx`）；④号码列表新增 `messageCount`（后端 `leases.ts` 计算字段 + 合约 `.default(0)`，**无迁移**），App 轮询按它判断拉短信，网页先读也不漏；⑤App 充值建单丢响应时同金额复用原键，网页 `answerLost()` 区分网络错误/5xx 与真正拒绝（`RechargePanel`/`QuickTopUp`）；App 充值页会提示"有一笔充值还没付款 · 继续付款"；⑥回到前台刷新余额；退出时清本机 Cookie；续费遇 `PRICE_CHANGED` 重新取价换新键；注册按服务端 `email-code` 设置决定要不要验证码；「全部短信」支持加载更早（`AppState.loadOlder`），打开卡片只标记已加载的短信为已读。检查：`flutter analyze` 0 问题；contracts build/typecheck、api typecheck、ownline-web `tsc --noEmit` 均 0。**待办**：后端需重新部署 `messageCount` 才生效（旧服务端下 App 自动回退按未读数判断）；网页需重建发布；App 需打新版本（改版本号走 `deploy/ownline-app-release.sh`）；真机手测开卡断网重试、USDT 已付待入账、网页读短信后 App 是否刷新。

> **App 0.6.1（2026-11-23，用户体验反馈一轮，未提交、未发布）：** ① 开屏：Flutter 开屏不再重播 Logo 动画，直接接住安卓系统启动图标（同大小同位置，约 130dp 居中；`MainActivity.kt` 关掉系统图标淡出），加载好后 Logo 方块飞到收件箱前排卡片位置变成卡片（未登录则缩进登录页左上角 Logo），号码切换条、面板、导航栏依次落位（`splash.dart` Handoff/Arrive；起飞前先烘焙好前排卡面，飞行中真卡隐藏）。② 登录页：背景模糊改渐变、弹出登录框时背后演示动画暂停、键盘弹起页面不再被压缩（`main.dart` resizeToAvoidBottomInset=false）；登录框限高可滚动，不再顶到状态栏/被键盘截断；文案只留「你的美国号码」，去掉描述、标签和登录框副标题；注册去掉「怎么称呼你」（用邮箱前缀），邀请码折叠为「有邀请码？」。③ 国风卡面下线：选择/图鉴/默认分配都去掉，默认仍按 8 格哈希、国风那格改从其余 7 款取，其他号码卡面不变；手动选过国风的回落默认。④ 检查更新：启动时的结果缓存 10 分钟，点了立刻显示「正在检查…」。⑤ 收件箱卡片：轻点只放卡面特效，长按复制（有验证码复制验证码，否则复制号码）；换卡面只在号码详情页。⑥ 短信发送方头像改品牌图标（Simple Icons CC0，45 个服务，`paint/brand_icons.dart`，新依赖 path_drawing；Shop/Chime/Affirm/Citi 无图标仍用字母）。用户要求自己手测，模拟器只看过开屏、卡片手势、登录页静态布局。安装包 `D:/工作文档/ownline/app安装包/OwnLine-0.6.1-release-20261123.apk`，更新说明已写 `app更新说明/0.6.1.txt`；**用户确认后**再 `bash deploy/ownline-app-release.sh "D:/工作文档/ownline/app更新说明/0.6.1.txt"` 推送。

> **App 应用内更新 + 正式签名（2026-11-23，用户授权直接上服务器，未提交）：** 0.6.0+6 起 App 打开时读 `https://www.mime.monster/download/android/latest.json`，有新版弹窗「立即更新」→ 下载（校验 sha256）→ 系统安装确认；`minVersionCode` 高于本机版本时为强制更新；「我的」加「检查更新」。代码 `lib/ui/update_sheet.dart`（ota_update + package_info_plus，开了 core library desugaring）。**正式签名**：`D:/工作文档/ownline/签名/ownline-release.jks` + `key.properties`（密码在里面，必须另外备份，丢了就再也发不了更新；SHA-256 E6:44:D0:BF…C4:95），`android/key.properties` 已 git 忽略，没有它 release 构建直接失败。旧 0.5.0 是调试签名，客户须**卸载旧版再装 0.6.0**（只丢登录状态）。服务器：Nginx `ownline` 站加 `/download/`（静态，`/srv/ownline/downloads/`），备份 `/etc/nginx/sites-available/ownline.bak-20261123-112155-download`，模板 `deploy/ownline-nginx.conf.example` 同步。**以后发版**：改 pubspec 版本号 → `flutter build apk --release --target-platform android-arm64`（2026-11-23 用户定：从 0.6.2 起只打 64 位，约 20MB；脚本会拒绝含 32 位/x86 的包）→ 写更新说明（`D:/工作文档/ownline/app更新说明/<版本>.txt`）→ 仓库根目录 `bash deploy/ownline-app-release.sh <说明文件> [最低版本号]`。首次安装固定链接 `https://www.mime.monster/download/android/OwnLine-latest.apk`。按用户要求未在模拟器测试更新流程。

> **App 流畅度（2026-11-22，未提交）：** 用户反馈收件箱↔号码切换、收件箱左右切卡卡顿。加了帧耗时记录 `lib/core/perf.dart`（只有 `--dart-define=PERF=true` 的 profile 包才打印 `PERF` 到 logcat，正式包不输出），模拟器上逐项排除后改了：①「接收中」小圆点原来无限脉动，导致静止时也每秒整屏重画 60 次 → 出现时跳两下后停住（`widgets.dart` LiveDot）；隐藏的标签页暂停动画（`shell.dart` TickerMode）；②背景两团光晕原来是全屏高斯模糊，改为径向渐变（`ambient.dart`），外观相同；③卡面插画原来第一次显示时同步烘焙、缓存按 30 张计数（19 个号码×大卡+缩略图互相挤掉）→ 改为后台烘焙 + 按内存 160MB 计、收件箱停下后预烘焙前后两张和全部缩略图（`layered_skins.dart` prebakeLayered / `number_card.dart` prebakeCard，开卡揭晓和号码详情仍当场烘焙 `eager`）；④卡面文字的模糊阴影（每行文字一次离屏模糊，单项就让切卡每帧时间翻倍）→ 改为不模糊的叠层阴影，可读性截图对比无差；⑤切标签页不再两页同时交叉淡化，旧页立即隐藏、新页滑入淡入；缩略图阴影按尺寸缩小；只有当前卡监听陀螺仪。实测（模拟器 profile，光栅线程每帧平均/最差）：切卡 31→16ms / 120→57ms，切标签页最差 94→36ms，静止时每秒 60 帧→0。动了 ownline-2b 名下的 number_card / layered_skins 和 ownline-e7 名下的 inbox_page / shell，**需真机手感确认**。安装包已覆盖 `OwnLine-0.5.0-release-20261122.apk`。

> **App 内容与布局（2026-11-22，会话 ownline-e7，未提交）：** 依据用户精选的 12 篇文章（`output/ui-content-articles/`）和 `C:/Users/27792/Downloads/UI_CONTENT_LAYOUT_AGENT_GUIDE.md`，先读代码、按任务一步步走、在模拟器上实测，再动手。蓝图、问题清单、实测记录和进度都在 `docs/handoff/ownline-app-content-blueprint.md`。用户确认：典型用户最多约 5 个号码，少数十几个 → 收件箱保持一张号码一张卡。已改：收件箱点卡片/主按钮复制号码，按状态换主角（新验证码 / 去注册 / 续费）；号码列表行显示绑定过的服务 + 复制按钮；号码详情「看短信」改为本页面板（以前返回键会直接退出 App）、没绑服务的号码说明「不续也不影响账号」；默认名「主号/号码 N」（随列表位置变）改为「尾号 1234」；回到前台时后台期间到的验证码会翻卡显示（`app_state.dart`，**需真机用真实短信验证**）；我的页余额卡合并充值/账单；`C.muted`/`C.red` 加深到 4.5:1；导航栏不透明。文件分工（已和 ownline-2b 约定）：inbox_page、numbers_page、other_pages、shell、theme 颜色、app_state 的 refresh/titleOf、messages_sheet 的号码切换副标题归 ownline-e7；卡面、开卡、揭晓、邀请、图鉴归 ownline-2b。开卡页底部信息区（ownline-2b 交出）已改：三档对比条、续费价写清楚、卡包放大填空白。改前源码在 `D:/工作文档/ownline/app截图/2026-11-22-内容布局/改前源码/`。

> **App 第五轮：卡面重做 + 邀请返利 + 开卡动画（2026-11-22，未提交）：** 用户只喜欢涂鸦、云海、星图，其余嫌普通；要求认真学 8 张参考图（`C:/Users/27792/Downloads/meishu`，miHoYo 宣传图，只学方法）。学习笔记 `D:/工作文档/ownline/风格预览/卡面美术-参考图学习笔记.md`（结论：八成画面低饱和+小面积高饱和点缀、模糊前景压边做纵深、颗粒和干笔、明确光源）。新画法 `lib/ui/paint/layered_skins.dart`：每张卡面分背景/中景/前景三层，首次绘制时烘焙成图片，转动手机三层位移不同；卡面列表收成 8 款（涂鸦、云海、星图、赤夜、双生、风丘、银冠、国风），新卡面不画芯片，浅色文字加阴影；旧卡面仍可显示但不再出现在选择里，默认卡面改为这 8 款（`AppState.defaultSkinFor`）。删掉 `art_skins.dart`。点卡片有按卡面区分的触摸反馈（`touch_fx.dart`）。我的页加「卡面图鉴」（长按一张可重播开卡动画，不扣款）。开卡揭晓重做为 `reveal_stage.dart`：深色舞台、蓄力（粒子吸入+震动渐密）→闪光冲击波→卡片三圈旋转落定→可拖动/转动把玩；揭晓的卡面就是这个号码之后的默认卡面。四个标签页顶部大标题去掉（导航栏已有），收件箱顶部改为当前号码名+切换。邀请返利接入（服务端早已有 `/ownline/referral`、`/friends`、`/rewards`，6%）：`invite_page.dart`（返利比例、邀请码、复制链接 `https://www.mime.monster/?invite=CODE`、统计、好友/返利明细、规则）；注册表单加选填邀请码，写入 `ol_invite` cookie 后再注册（与网页相同的绑定方式，服务端不改）。修掉烘焙颗粒时数组越界导致卡面不显示的问题。银冠后来改画成银色长发（成束的细发丝+高光）+金冠珍珠；国风松针改为点刻质感。用户说卡面够了，不再加新卡面。版本 0.5.0+5，安装包 `OwnLine-0.5.0-release-20261122.apk`，截图 `D:/工作文档/ownline/app截图/2026-11-22-卡面v2/`。待定同上一轮：正式签名、推送、App 内注册（含邀请码绑定）未实测。

> **App 第四轮：卡面 + 上线前打磨（2026-11-22，未提交）：** 新卡面 8 款，全部代码绘制、不用第三方图：数据卡面「指纹」（10 位号码算出纹路）、「星图」（收过码的服务=星，按先后连线）、「护照」（每个服务一枚入境章，防伪底纹）、「时区」（区号所在地实时天色，含夏令时）、「钛金」；插画风「涂鸦」「云海」「国风」（按用户给的参考图风格方向，参考图是 miHoYo 版权宣传图，未使用其任何内容）。选卡面改成大卡轮播 + 一句说明。默认卡面按号码 id 稳定分配（以前按列表位置，买新号会让旧号换脸）。功能：账单页（`GET /ownline/points`，描述本地化）、会话过期自动回欢迎页、离线横幅（显示具体原因）、打开号码同步已读（`messages/read`）、号码页下拉刷新、退出登录二次确认、修改密码/网页入口、版本号。用户已在手机上用 0.3.0 真实开卡 5 次、充值 0.10 USDT 成功（账单可见）。安装包 `OwnLine-0.4.0-release-20261122.apk`，截图 `D:/工作文档/ownline/app截图/2026-11-22-卡面/`。待定：正式签名密钥（现在 release 用 debug 签名）、推送（FCM，需迁移授权）、App 内注册未实测。

> **App 第三轮：接通真实功能（2026-11-21，未提交）：** 用户真机反馈：登录报「网络连接失败」、启动慢、首屏普通、卡面丑、要能真正用（含注册）。已做：① 网络错误改为显示具体原因（超时/域名解析/连不上/证书），连接超时 8 秒；真机失败原因待用户用新包反馈（本机直连 www.mime.monster 正常，证书链 Let's Encrypt YE2→ISRG X1 有效）。② 改发 release 包（debug 包在真机上本来就慢）；启动不再等网络：缓存上次的用户、号码、短信，冷启动约 1 秒，随后后台刷新。③ 新欢迎页（深色舞台，三张卡自动演示「验证码到达→翻面→下一张」，价格取 `/ownline/catalog/tiers` 的最低价）+ 登录/注册（邮箱验证码，`/auth/register/email-code`）/找回密码底部抽屉。④ 开卡接真实下单：卡包=三个时长档位（3–10/11–20/21–30 天，$1.99/3.99/5.49），可选区号；滑动支付 → `catalog/pick` → `holds` → `orders`（Idempotency-Key）→ 撕开揭晓真实号码；余额不足引导充值。⑤ 续费：号码详情 → `renewal-options` → `renewals`。⑥ USDT 充值页：`/ownline/recharge` 档位 → 建单 → 本页显示网络/地址/精确金额/二维码，每 5 秒刷新到账。默认卡面不再用极光（用户说丑）。新增依赖 qr_flutter、url_launcher。模拟器已验收只读部分（登录、档位/余额/区号、充值页、续费选项）；**下单、续费、充值、注册都是对线上库的真实写入，尚未实测，等用户授权或用户本人在手机上测。** 安装包 `OwnLine-0.3.0-release-20261121.apk`，截图 `D:/工作文档/ownline/app截图/2026-11-21-flutter-v3/`。

> **App 第二轮打磨（2026-11-21，未提交）：** 用户实测反馈：开卡页导航栏消失只能点返回；信息一股脑铺开（收件箱一直往下滑）；可交互的地方少。按 `C:/Users/27792/Downloads/ui.md` 的流程和 `output/ui-articles/` 的资料改版：收件箱只放「最新验证码」大字（点一下复制），下面是「收过验证码的服务」卡片和折叠入口（全部短信 / 通知和营销），完整记录在底部抽屉里按天分组，点一条展开全文；号码页把需要处理的排前面，每行写这个号码最近给哪个服务收过码，点进去是号码详情（卡片飞入、改名只存本机、复制号码、看短信、换卡面、到期进度、绑定过的服务、近 14 天收码柱状图）；导航栏常驻并且每个都有文字，只在撕包到揭晓这段让位，系统返回键先回收件箱；顶部加了状态栏渐隐；启动不再等全部短信（先进 App，短信每次并发 4 个补齐）。新增文件 `lib/core/digest.dart`、`lib/ui/messages_sheet.dart`、`lib/ui/numbers_page.dart`。模拟器已验收，截图 `D:/工作文档/ownline/app截图/2026-11-21-flutter-v2/`（00 开头的是改前），安装包 `OwnLine-0.2.0-debug-20261121.apk`。

> **App 改用 Flutter（2026-11-21，未提交）：** 用户按同事建议改用 Flutter，要求「非常惊艳、丝滑」。设计定稿是 `D:/工作文档/ownline/app原型/2026-11-21/ownline-app-原型-v2.html`（实体卡方向：六款卡面；验证码到达时顶部弹出通知、卡片翻面；开卡包可撕开、翻牌揭晓），**Logo 选定 A**（剪角号卡加白环）。新项目 `apps/ownline_app/`（applicationId `net.ownline.app`），SDK 装在 `D:/flutter`（3.50.1）。`flutter analyze` 无问题。已接通真实接口：登录、号码、短信（前台每 6 秒轮询）、复制、卡面（按号码本地保存）、退出。只做了演示的：开卡包（不扣款、随机号码，界面标注「演示」），长按「收件箱」标题可预览验证码到达。已在模拟器 `Medium_Phone_API_37.0` 上用测试账号走通：开场、登录、14 个号码的卡堆、真实短信、验证码到达和复制、换卡面、开卡包（撕开、靓号金卡）。截图在 `D:/工作文档/ownline/app截图/2026-11-21-flutter/`，安装包在 `D:/工作文档/ownline/app安装包/`。修掉的问题：轮询超过服务器每分钟 120 次的限流（改成每 6 秒只请求号码列表，未读数变多才拉短信）、数字滚动组件不显示、开卡轮播报错、付款滑条被压窄。编译注意：NDK 用 28.2；`android/gradle.properties` 关了 Kotlin 增量编译（C 盘和 D 盘跨盘会报错）。共用规则有个缺口：「WeChat verification code (355598)」这种括号写法，网页和 App 都识别不出验证码，要改 `packages/contracts/src/ownline-code.ts`（App 里的 `lib/core/sender.dart` 同步改）。下一步：把买号、续费、充值接到真实接口。旧的 Expo 版 `apps/ownline-mobile/` 只作参考。架构说明（网页和 App 共用后端）见 `D:/工作文档/ownline/架构/网页与App共用后端.md`。

> **安卓 App 跑通并按「回执」风格改版（2026-11-21，未提交）：** 本机编译跑通，模拟器 `Medium_Phone_API_37.0` 用测试号 `11@11.com` 实测了登录、号码列表、短信页、撕票根复制、设置、退出登录，中英文都看过。编译坑和解决方法写在 `apps/ownline-mobile/README.md`（Gradle 代理、CMake 4.1.2 解决长路径）。改版内容：Anton 和 JetBrains Mono 字体（新增依赖 `expo-font`、`@expo-google-fonts/anton`、`@expo-google-fonts/jetbrains-mono`，需要重新编译原生包）；`src/lib/receipt.tsx` 放票据、锯齿边、齿孔线、点线明细；`src/lib/tear.tsx` 是撕票根复制验证码；登录页做成登机牌；号码列表有新短信的排前面。修了三个问题：退出登录点了没反应（`client.clear()` 导致界面没收到退出状态）、空短信被显示成「已过保留期清除」、英文界面里混着「短号码」。截图在 `D:/工作文档/ownline/app截图/2026-11-21-回执改版/`。下一步：用户看截图给反馈；推送放 M2；出正式包前核对「附近设备」权限（debug 包才需要）。

> **无人值守一天巡检（2026-11-21 10:4x）：** 服务无重启，收短信正常，03:30 备份成功。处理：① 按用户要求**停用 Telegram 机器人**：在 `/etc/ownline/runtime.env` 里注释掉 `OWNLINE_TELEGRAM_BOT_TOKEN/USERNAME`（备份 `runtime.env.bak-20261121-103853-telegram-off`），已重启 API 和 Worker，前端显示「暂未开放」；要恢复，去掉注释后重启即可。② 3 笔放弃的充值单（PENDING 到期没有回调）在线上库手动改为 EXPIRED。③ 提交 `af7a907`（**未发布**）：`recharge.ts` 的 `expireStale()`，只在 API 进程、真实支付下运行，每 10 分钟一次。超过 1 小时的单先查网关；超过 24 小时还没结的在本地关闭，网关显示已付款的除外。迟到的回调仍能给 EXPIRED 单入账。`api:build` 通过。另外：11-20 21 点 malai 连接约 2,575 个号码短暂「来源不可用」，已自愈，不影响在租或在售的号。
> **自选号码与隐藏 PinClode（2026-11-21，提交 `d95d10a`，未发布）：** `/buy/pick` 恢复自选：按区号选，并按数字搜号码（后端 `?digits=`，匹配号码里任意位置），价格按剩余天数算，档位页底部有入口；生产环境重新开放公开号码列表。普通登录页和找回密码页不再显示 PinClode；代理从 `/agent` 进入，会跳到代理模式的登录页并显示 PinClode 按钮。没有用 admin 子域名，那样要配 DNS、证书，还要在 PinClode 重登回调地址，而且只是隐藏入口，安全性一样。

> **安卓 App M1（2026-11-20，未提交）：** 新增 `apps/ownline-mobile/`（Expo SDK 58，独立安装，不在根 workspaces 里），只给买家用：登录、号码、短信和验证码复制、转发只读、设置。后端零改动、无迁移，复用网站 cookie 会话。typecheck、expo-doctor、安卓 JS 打包都通过；还没在手机上跑过（本机没有 Android SDK）。无推送，推送放 M2。`.env.local` 已指向 `https://www.mime.monster`。用户已装 Android Studio（SDK 在 `%LOCALAPPDATA%\Android\Sdk`，AVD `Medium_Phone_API_37.0`，WHPX 可用）；首次 `expo run:android` 卡在下载 Gradle 依赖（海外仓库慢），19:4x 按用户要求暂停，Gradle 守护进程已停，缓存保留。下一步：配置镜像或代理后续跑编译，然后截图并按「回执」风格改版（用户反馈当前页面太简陋）。见 `RUN-20261120-ownline-mobile-m1` 和 `apps/ownline-mobile/README.md`。

> **线上版本 `5efc406`（2026-11-20 17:33）：** 代理店收款方案 A 和库存「一键上架全部」已发布到腾讯云；店铺收款配置文件 `/etc/ownline/shop-payments.json`，目前为空，还没有店开通。开通方法：在网关开 PID，把 `{"<店铺ID>":{"pid":"…","secretKey":"…"}}` 写进该文件，保存即生效。真实付款待同事测试。
> **代理店收款（方案 A，2026-11-20）：** 代理用自己的 Epusdt 商户收款，钱直接到代理，平台不结算。代码：`ownline/shop-payments.ts`（PID/密钥在服务器文件 `OWNLINE_SHOP_PAYMENTS_FILE`，按店铺 ID 配置）、`recharge.ts` 按店铺选商户、`ownline/hosting-contribution.ts`、代理「收款开通」页和「店铺域名」页、后台「代理收款」和「托管贡献」页、`deploy/ownline-add-shop-domain.sh`。没有迁移。typecheck/build 通过；集成测试因本机 15433 内存不足没跑成；新 SQL 已在线上只读验证。待用户授权提交和发布。见 `RUN-20261120-ownline-shop-payment-a`。

> **OwnLine 已部署到腾讯云 `43.153.7.111`。** 公网入口 `https://www.mime.monster/`，版本 `ba0a51b`，Nginx、API、唯一 Worker、PostgreSQL 运行。源库为本机 `127.0.0.1:15433/ownline_sandbox`，目标同机回环 `5432/ownline_sandbox`，已恢复 64 条迁移记录。模拟充值关闭。PinClode 首页填 `https://www.mime.monster/`，登录回调填 `https://www.mime.monster/api/pc/auth/callback`。账号 1、18、36 在新站等待重新授权，官方店 18 优先。以下 Box 记录为历史。见 `RUN-20261119-ownline-29012-tencent`。

> **接手入口：** [OwnLine 腾讯云部署交接](OWNLINE-TENCENT-HANDOFF.md)。后续发布、重启和故障排查以腾讯云为准。

> **前端四处小改（2026-11-19 16:50，仅源码，未发布到 Box）：** ① 收件箱工具栏加「输入手机号码查询」框（选「全部号码」时显示，忽略格式和 +1，`?number=` 可预填）；主搜索框对发件方号码也按纯数字匹配。② 充值面板重排：去掉重复的余额行（余额放面板右上），预设金额铺满一行、去掉「到账 $X」重复字样，其他金额改为带 $ 前缀的普通输入框、只在越界时报错；底部选中后才显示「需付款 / 到账 / 充值后余额」。`AmountPicker` 同时用于结账快捷充值，弹窗内只在差额场景显示「够付 / 不够这单」。③ 代理工作台库存：红色「租约晚于号码有效期」改为「N 天内去 PinClode 续费」（≤3 天红、其余黄，仅在售出且租约未结束时显示）；详情改为说明号主租到哪天、PC 付费到哪天，链接收益页待续费清单，字段名改「PinClode 付费到」。④ 首页「常用来收这些验证码」加平台 Logo（`public/logos/`，取自 `D:/llinepool/output/platform-logos`，原样复制；素材库无 Tinder，换成 Apple）；单色 Logo 深色模式反色。`apps/ownline-web` `tsc --noEmit` 0。未构建、未重启、未做实页检查。下一步：用户确认后重建局域网静态并发布到 Box。

> **本机 OMP 已接入 Simular Box（2026-11-19）：** OAuth 授权通过，MCP 握手和 `box_list` 调用成功，看到运行中的 `main`。打开新会话，或在既有会话执行 `/mcp reload` 加载。见 `RUN-20261119-ownline-29012-box`。

> **OwnLine 在 Box `main` 运行，同一局域网访问 `https://192.168.0.101/`。** 本机运行 `ownline-box-lan-relay`，将 `192.168.0.0/24` 的 HTTPS 请求转发到 Box。访问电脑需信任 `output/OwnLine-LAN-Root.cer`。Box 内浏览器仍可访问 `http://127.0.0.1:5198/`，本机原数据库保留。见 `RUN-20261119-ownline-29012-box-lan`。

> **PinClode 回调的 Box 出站配置已修正。** OwnLine API 和 Worker 现在通过 Box 自带代理连接 PinClode。已确认两个服务加载代理，局域网首页、健康、站点和目录接口返回 200。用户需从登录入口重新发起一次授权，旧回调中的授权码不可复用。见 `RUN-20261119-ownline-29012-box-egress`。

> **Box Worker 在运行。** 官方店 PinClode 账号 18 于北京时间 15:14 同步号码，近 20 分钟导入 45 条短信。账号 36 收到 `REFRESH_REJECTED`，需要用该账号重新通过 PC 登录。本机 HTTPS 转发已停用 Box 上游连接复用，重启后局域网健康、目录和代理页返回 200。见 `RUN-20261119-ownline-29012-box-worker`。

> **Box 前端已发布结账快捷充值。** 局域网入口加载 `index-DMzfKS0E.js`，余额不足时官方店结账页可打开快捷充值弹窗。已核对新前端资源，充值业务验收由用户操作。见 `RUN-20261119-ownline-29012-box-quick-top-up`。

> **安全加固 3/3：短信保留期（2026-11-19，用户选「保留期 + 读取记录」、30 天）：** 071 已在 `127.0.0.1:15433/ownline_sandbox` 执行（台账 63→64、表 122 不变，证据 `services/core/.local/ownline-071-apply.json`）。Worker 新任务 `ownline/sms-retention.ts` 每小时清除收件超过 `OWNLINE_SMS_RETENTION_DAYS`（默认 30）天的短信正文与验证码：`ownline_messages.body/code`（记 `content_purged_at`）、OwnLine 连接回执 `raw_payload.body` 与 `normalized_payload.content/code`（加 `contentPurgedAt`）、模拟转发记录；记录和元数据保留；仍在等待投递的回执跳过。071 仅在 OwnLine 库重建 `guard_receipt_allocation`（与 041 逐字相同，仅允许带 `ownline.sms_retention_purge` 标记的这一种改写）；回滚事务内实测：无标记改写被拒、正确清除通过、清除夹带其他改动被拒；任务 SQL 以 0 天在回滚事务内跑通（5/5）。目前最早短信 11-12，尚无可清除。读取记录：运营台 `/api/pc/messages`（`OwnlinePcController`，仅 OwnLine 注册）每位操作者每个号码筛选 10 分钟写一条 `admin_audit` OWNLINE_SMS_VIEW；admin 后台本身不展示短信正文。前端被清除的短信显示「内容已超过保留期，已清除」。未做全文加密（需改 LP 共用回执代码）；生产上用磁盘加密 + 加密备份。3043 API、唯一 Worker 已重启，health 200。
> **安全加固 1/2（2026-11-19，参照同事 NumDock）：** ① 真实客户端 IP：Vite dev/preview 代理加 `xfwd: true`，`ownline-real.env` 新增 `TRUSTED_PROXY_IPS="127.0.0.1,::1"`（只信本机代理；备份 `.bak-20261119-security`）。此前所有经 443 的请求在 API 看来都是 127.0.0.1，登录 10 次/分、注册 3 次/分是全站共用。② `authentication.ts` 同一邮箱（按店铺范围）15 分钟内失败 10 次即 429 RATE_LIMITED，成功清零，进程内存计数；前端 `RATE_LIMITED` 显示「尝试太频繁，请稍后再试」。③ 会话 Cookie 与 PC 授权 state Cookie：生产模式或请求经 HTTPS 时加 Secure（`authentication.ts`、`pc/authorization.ts`）。实测：同 IP 第 11 次 429；伪造 XFF 绕不过；不同真实 IP 分桶（10.20.30.40→401，192.168.0.101→429）；同邮箱跨 IP 第 11 次 429、其他邮箱 401。均为不存在邮箱的失败登录，未写库。Secure 标志未做运行时观察。api/web typecheck、api build、LAN 静态重建 0；3043、443 已重启。
> **仍为开发模式（有意）：** `NODE_ENV=development` 才能用模拟充值（`ownline/recharge.ts:418/427`）；`LOCAL_SANDBOX=false`、`PC_MODE=real` 已关掉其余 Mock 入口。**上线公网前必须**：接真实支付并 `NODE_ENV=production`（模拟充值等于白送余额）、所有来源改 HTTPS、去掉 127.0.0.1/局域网来源。
> **方向调整（2026-11-19 用户决定）：** 先做好官方店铺、服务 C 端用户。官方店 = PC 账户登录后的代理工作台，在 admin 设为官方店；所有客户看到的都是该 PC 账户的号码。**代理工作台保留**（就是官方店的运营台）；暂缓的是其他代理自己开店（白标域名、店铺品牌、代理店买家等）。买家流程（结账、余额、充值、邀请）已由用户和同事实页验收通过。支付与额度接口仍待做。
> **后台开关时长 500 已修（2026-11-19 11:50）：** 管理员开启 60 天可售时长报「服务暂不可用」，PG 日志为 admin_audit.target_id NOT NULL 违反（23502）。`ownline/selfserve.ts` 的 OWNLINE_PLAN_DURATION 与 `ownline/hold-plans.ts` 的 OWNLINE_HOLD_DURATION 原写 NULL，现写 `plan-duration/<天>`、`hold-duration/<天>`。api typecheck/build 0，3043 已重启 health 200；Worker 未重启（不涉及）。未经用户实页复验。3030 未运行。
> **PG 15433 掉线已恢复（2026-11-19 11:39）：** 原 postmaster（PID 9172，无日志）约 11:17 异常退出，此后 API health 503、Worker 周期失败约 1,350 次。按原数据目录重启，日志改写到 `D:/llinepool/services/core/.local/postgres-ownline-20261119.log`，自动恢复正常（新 PID 8888）；health 200，Worker 无新失败。根因未知，未改配置、未写数据。
> **局域网地址改为 192.168.0.101（2026-11-19）：** DHCP 把本机分到 .101，.100 已被另一设备（e2-1e-c8-6f-ed-24）占用。启动器 `.local/ownline-lan-https.mjs` host 改 .101，`ownline-real.env` 的 SELF_SERVICE_ORIGINS / OWNLINE_OFFICIAL_HOSTS 追加 .101（备份 `*.bak-100`）。旧根证书私钥不在本机，已新建根 `CN=OwnLine LAN Root 2026-11-19`（私钥留在 CurrentUser\My，指纹 3D3D2B38…3917）并签发服务器证书（SAN .101/.100/127.0.0.1，180 天）；旧证书备份在 `%LOCALAPPDATA%/OwnLine/lan-tls/backup-100`，新根导出到 `output/OwnLine-LAN-Root.cer`（旧的为 `OwnLine-LAN-Root-100.cer.bak`）。3043 API 与 443 web 已启动，health 200、首页 200。PC 应用须改为 `https://192.168.0.101/` 与 `https://192.168.0.101/api/pc/auth/callback`；本机及同事需安装新根证书。Worker 已于 11:02 启动（`node .local/run-ownline-32932.mjs worker`，Nest PID 3036，唯一一个，mode=real scope=agents）。
> **买家体验小修（2026-11-18 晚）：** 余额页充值面板移到页首并在右上加「充值」按钮（`buyer/Records.tsx`）；挑号列表「剩 N 天」去掉强制 `--ol-text` 颜色，深色主题不再白字叠黄底（`public/Buy.tsx`）。前端 typecheck 退出 0，已 `vite build --mode web` 重建 `services/core/.local/ownline-lan-web`，5198/443 均返回新入口 index-DNx1jRlQ.js。未做浏览器验收。
> **官方店买家列表与邀请链接（同晚）：** ① `selfserve.ts` 买家列表：店铺为 OFFICIAL 时纳入全部官方站用户（shop_id IS NULL，只读），此前只显示在本店租过号的；只读查询官方站用户 12 个。② 邀请链接从未生效（ownline_referrals 0 条）：`captureInvite()` 只在买家工作台分包里执行，新访客落地 `/?invite=` 不写 `ol_invite` cookie；现于 `main.tsx` 入口显式调用（裸 import 会被 sideEffects 摇掉）。core build 0，3030/3043 API 已重启 health 200，Worker 未动；LAN 静态页已重建。未做浏览器验收，未写数据。
> **邀请返利改为即时到账（同晚）：** `OWNLINE_REFERRAL_SETTLE_DAYS` 默认 7→0；为 0 时 `recordReferralReward` 在购买事务内用 SAVEPOINT 直接发放赠送金（失败只回滚该步，保留 PENDING 由 Worker 补发；N>0 时仍按旧逻辑延后）。邀请页无待到账时隐藏「待到账」卡，规则文案改「订单完成后立即到账」；SPEC 第 28 行同步。core/web typecheck 0，3030/3043 API 已重启 health 200，Worker 未重启，LAN 静态页已重建。未跑集成测试，未做真实下单验证。
> **首页信号地图（同晚，用户选方向 A）：** 新增 `public/SignalMap.tsx`（WebGL1 点精灵，无依赖；无 WebGL 退 Canvas2D 静态，减少动效不播动画；按需绘制不常驻动画）与 `public/areaGeo.ts`（区号→城市/坐标，含 overlay；也补全区号格子里空白的城市名）。点亮城市=实时在售区号；选区号时涟漪+信号弧线飞向打印机，`Printer` 新增 `feedDelay` 让小票在落点时打印；主按钮移入地图读数区保证首屏可开始。FAQ 保留期 29→7 天（与 `OWNLINE_HOLD_DAYS` 一致）。web typecheck 0，Playwright 本机截图（亮/暗/悬停/弧线/390 手机）已看，LAN 静态页已重建。
> **首页第二轮打磨（同晚，按用户反馈）：** 暗色「验证码」黄框居中；地图移出首屏成独立板块 01（含当前区号读数、按钮、尾号搜索，原 02 尾号板块并入，弧线改飞向读数）；价格三张小票一行；去掉板块 kicker 行和说明小字、首屏「注册时间」行；板块间距 110–184→64–112px（页高 5265→4253）；THANK YOU 换成深色收尾横幅（暗色模式保持深底），公共页脚改为品牌+三列链接+底栏（`PublicLayout.tsx`、`ownline.css`，代理店铺同用）。小票恢复「往下拽撕下即复制」：纯 HTML/CSS 变换（不再用会皱折切字的 WebGL 纸带），超过 96px 撕下、掉落、复制最新验证码并重新出纸；触屏只抓出纸口拉片以免挡住滚动。Playwright 验证剪贴板拿到验证码。

> **局域网首页已恢复。** PostgreSQL 子进程异常退出后，HTTPS 站点信息和目录接口返回 503。经授权重启 15433 实例后，本机 Chrome 正常显示首页，健康、站点信息和目录接口均返回 200。见 `RUN-20261118-ownline-30532-https-recovery`。

> **源码交付目标** `unnamed-dev-lab/ming`（私有），默认分支为 `feat/imei-template`。本地发布来源为 `feature/ownline`。本次 87 个文件的提交范围见 `RUN-20261118-ownline-30532-publish`。

> **局域网 HTTPS 登录入口** `https://192.168.0.100/`，PC 应用回调填 `https://192.168.0.100/api/pc/auth/callback`。本机 Chrome 已信任局域网证书。同事需从站点负责人获取 `output/OwnLine-LAN-Root.cer` 并安装到当前用户的受信任根证书存储。详见 `RUN-20261118-ownline-7788-lan-https`。
> **租期新规则已在 sandbox 生效（15:47）。** 069 已执行（台账 63、表 122），官方店首期按 PC 剩余整天数分档（3–10 天 $1.99 / 11–20 天 $3.99 / 21–30 天 $5.49，不足 3 天下架），可加购 30 天（$6.99）；365 天已停售；在售池 50 个已由 Worker 自动补满。3030/3043 API 与唯一 Worker 用新构建运行，局域网页面已重建。代理工作台新增「收益统计」和套餐定价页「首期分档价」。90/180 天因平台时长未开放目前不出现在加购选项。15:42 sandbox PostgreSQL 曾异常停止，已重启恢复。见 `RUN-20261118-ownline-pc-aligned-terms`。
> **买家 API 接入已在 sandbox 启用并重做页面（14:00）。** 068 已执行；收件事件接口和「JSON 事件」Webhook 现在返回 sender、body、code（code 用 matchOwnlineCode 读取时识别）。页面改为密钥卡、三步指引（curl/Python/Node）、返回示例、试一下、参数与错误码、Webhook 校验示例。3030/3043 已重启，局域网静态页已重建。集成 84/85（唯一失败为既有 OWA2 文案）。见 `RUN-20261118-ownline-buyer-api-code-redesign`。
> **更新：** 2026-11-18 · 已生成本地单文件数据库概况 `output/reports/ownline-db-overview-20261118.html`。11:33 只读快照：113 表、43 张非空、91,469 行、103.51 MiB（PG 显示 104 MB）；短信分 11-16—18 三天入库，实际发生日期覆盖 11-13—18 六天。页面默认略过 ≤10 行的小表，仅展示 23 张，支持搜索、排序和展开全部。用户要求“不检查了”，已停止页面验证，不宣称浏览器验收通过；本地报告入口 http://127.0.0.1:5246。此前推送指引和 401 定位见原 RUN，本轮未改业务数据或启停既有业务服务。
> 本日收件箱修复已由 OwnLine API 与唯一 Worker 加载。24 个样例和隔离 Chrome 的筛选、高亮、剪贴板验证见 `RUN-20261118-ownline-7788-sms-code`。本机重启、API 健康及 Worker 数量见 `RUN-20261118-ownline-7788-restart`。
> **局域网运行状态** 068 部署后，HTTP 入口 `http://192.168.0.100:5198/` 和 HTTPS 入口 `https://192.168.0.100/` 的健康与目录接口均返回 200。原两条 API 监督任务的退出告警对应已替换的进程。见 `RUN-20261118-ownline-7788-lan-cutover-check`。
> **2026-11-18 美元钱包与邀请返利：** 067 已在 ownline_sandbox 执行（迁移 61 条，表 118 张），旧积分已清零（1 个账户 96900 → 0）。API 和 Worker 已用新构建重启：API Nest 32872，Worker Nest 20472，health 200。充值档位已写入（$5/$10/$20/$50，1:1，模拟支付，RUN-20261118-ownline-recharge-presets）。规则见 `OWNLINE-REFERRAL-SPEC.md`，证据见 RUN-20261118-ownline-067-sandbox-apply。
> **维护：** 本文只保存当前快照；历史、证据与授权以总计划第 10.3 节 RUN 为准。LP `CURRENT.md` 继续冻结。

## 1. 接续依据

根 `AGENTS.md` → 本文 → 总计划第 8/9 节与 `RUN-20261118-ownline-7788-buyer-api`。数据库概况见 `RUN-20261118-ownline-21720-db-overview-html`，推送指引见 `RUN-20261118-ownline-21720-push-guide-and-db-review`。

用户先要求查看数据库数据量，再优先排查 WEBHOOK_HTTP_401，并根据截图明确要求修正不存在的 PC“发送测试”步骤。本轮改动仅为 `agent/PushSetup.tsx` 与 `admin/AdminShell.tsx` 的前端状态/指引；数据库统计和账号配置诊断均为 SELECT，只读事务中执行，未更改真实回调地址或密钥，未清理数据、执行迁移或调用 PC 接口。

> **2026-11-17 前端：** 已采用用户选定的第三轮「回执」风格 B，国风存档在 `D:/工作文档/ownline/国风存档/`，不做切换。原类型/构建证据见 RUN-20261117-ownline-receipt-skin；32932 本轮实际打开首页及区号选择页，截图 `output/playwright/ownline-start-32932-home.png`。其余页面和交易流程未由本轮验收；与 F1/F4–F6 前端修复会话同改 `public/Buy.tsx`、`ownline.css` 的合并注意仍保留。

> **2026-11-17 公开页打磨：** 导航切页动画、锚点不再整页刷新、滑动高亮与滚动定位、手机菜单；首页板块加大间距、左标题吸顶分栏、A–D 步骤线、FAQ 动画。见 RUN-20261117-ownline-public-polish。3030 API 已用启动器重启。

> **Webhook 当前状态：** 公网入口已恢复并接到 3030 业务回调，地址已换域名，PC 中须同步新完整地址。3079 独立记录器仍停止，它不参与业务收信。公网可达与真实签名/短信成功分别记录；当前 PC 36 secretSet=false。

## 2. 当前阶段

| 阶段 | 当前结果 | 证据 |
| --- | --- | --- |
| O1–O8、O9 Mock | 历史验收保留；真实 PC 进货/额度/top-up 仍按专项任务 | 原 O4–O9 报告与 RUN |
| 057/自助开店后端、058/059、Payssion B1 | 原实现和 Mock 验收保留；平台不代收代理销售款，真实支付仍待授权 | RUN-20261116-ownline-30220-selfserve/payment |
| 自助开店完整前端 | 27 个源码/资源文件已合主目录；最终集成版验证暂停，Vite Host 配置待处理 | 前端报告及 RUN-20261116-ownline-45700-selfserve-web-integrated |
| T1 转发、T2 保号 | 原 Mock/一次性库验收保留；061/062 已随 sandbox 重建执行；真实转发渠道未接 | forward-hold 报告；ownline-62 RUN |
| 收件箱验证码识别 | 买家、代理与转发按正文识别。当前 API 和唯一 Worker 已加载该构建。 | RUN-20261118-ownline-7788-sms-code、RUN-20261118-ownline-7788-restart |
| T3 长套餐、T4 买家 API | 长套餐正式定价仍待专项决定。团队版入口已移除，买家 API 和仅收件事件的 Webhook 已通过隔离验收，待 sandbox 启用 | RUN-20261118-ownline-7788-buyer-api |
| 正式 PC sandbox、Webhook | API 与唯一 real/agents Worker 运行；公网入口已恢复，PC 36 路由保持，域名已同步；签名密钥与真实收信仍待验 | RUN-20261118-ownline-21720-webhook-restart；第 8 节 |
| 美元钱包、6% 邀请返利、官方店新价格 | 已在 sandbox 生效；待登录实页验收 | RUN-20261118-ownline-usd-wallet-referral；OWNLINE-REFERRAL-SPEC.md |
| 用户反馈与商品售卖整理 | F2/F3 后端已通过回归并启用；F1 页面问题、号码搜索、滚动和视觉由前端负责人接续；911sms 仅研究商品怎么卖 | docs/handoff/ownline-feedback-and-911sms-sales-20261116.md；RUN-20261116-ownline-30644-backend-bugs |
| 本机 Webhook 测试接收器 | 旧 3079 进程已退出，本轮未恢复；它只记录请求，不接业务入库 | 第 8 节；原本机接收器 RUN |
| 回调地址手动编辑 | 第 1 步可编辑保存、刷新保留、清空恢复默认；账号令牌与密钥保留，账号之间隔离 | OwnLine 78/78、LP 44/44；output/playwright/ownline-callback-editor-34544.png |
| 数据库审查四项修复 | 原类型/构建与隔离组件验证保留；现有 API/Worker 产物已由 32932 加载，资金并发与真实离线恢复仍未验 | output/reports/ownline-db-fix-28780-20261117.md；RUN-20261117-ownline-32932-start-runtime |
| 站点隔离 P2/P3 补齐 | 原类型检查通过；api:build 已通过，现有 API 构建已加载 webhook 及店铺资产范围修复 | RUN-20261117-ownline-storefront-p2p3；RUN-20261117-ownline-32932-load-isolation |
| 推送指引修正与 401 定位 | WAITING_PUSH/等待首条短信推送；第 2 步显示当前 PC 账号，代理与后台不再要求手动发送测试。401 的账号错配已给出修正地址，业务配置未代改 | RUN-20261118-ownline-21720-push-guide-and-db-review |
| 数据库数据量复核与 HTML | 11:33 只读精确计数：113 表、43 张非空、91,469 行、103.51 MiB；3 天入库、6 天短信。HTML 默认略过 ≤10 行的表，展示 23 张；用户叫停后未继续页面检查 | 第 9 节；`output/reports/ownline-db-overview-20261118.html`；RUN-20261118-ownline-21720-db-overview-html |

## 3. 前端已合入的行为

- `/agent/settings`：自助开店、资料与实时预览、品牌色、logo/favicon 原始字节上传与移除；PNG/JPEG/WebP/ICO、512 KB 前置校验。
- `/agent/plans`：沿用租用/保号定价、月价/高价提醒，补未开放灰显和改价确认；未开店显示开店入口。
- `/agent/inventory`：多选、最多 500 个、批量上/下架、资源与上架状态分列；无店或停用店不提供上架操作。
- `/agent/buyers`、`/agent/domains`：买家搜索、有原因的两步积分调整及同次重试幂等 key；买家页已按 canAdjustPoints 显示调整按钮或只读文字，官方积分由平台管理。域名/TXT 复制/验证/主域切换/永久停用确认保持。
- 管理后台：沿用租用与保号时长页面，补确认与租用 30 天禁关；官方店操作、原因与确认；用户店铺归属。
- 启动先读取站点：OFFICIAL 使用新 OwnLine 标志；SHOP 使用店铺名称/图片/favicon/主题/联系方式，隐藏充值、代理与后台入口；UNKNOWN 为中性页面。买家交易流程继续复用现有页面。
- 登录、找回、买家及公开页面使用当前站点品牌；原“只展示、不下单”等文案按新规则替换。登录后预热移除 LP catalog/dashboard 两条请求。
- `/agent/push` 第 1 步改为“设置你的回调地址”，支持完整 HTTP/HTTPS 地址、保存和复制已保存地址；清空保存恢复默认。`PUT /api/ownline/agent/pc-webhook/callback` 只修改登录代理自己的连接，地址记录在可空 `callback_url` 列。自定义服务需把原始正文和签名头转到本站接收接口，才能唤起本站拉取。

用户确认的三项调整仍有效：租用 30 天仅在管理界面禁关；未付款买家改价后重新确认；主域跳转期限以服务端配置和实际截止时间为准。

## 4. 验证事实与缺口

- 推送页修正：根目录 `npm exec --workspace @ownline/ui-react -- tsc --noEmit && npm run build --workspace @ownline/ui-react` 退出 0，upstream 117 文件 unchanged。隔离挂载实际 PushSetupPage，以 GET 展示夹具驱动页面从“等待首条短信推送”经原有 5 秒轮询变为“推送正常”；页面无运行异常，没有向 PC 或真实 API 发送写请求。截图 `output/playwright/ownline-push-21720-{waiting,received}.png`；临时 HTML 和验证浏览器已清理，输出脚本/截图按仓库规则保留。该证据不是签名或真实收信验收。

- 21720 本机恢复的首页/代理健康及截图证据保留在 `.local/ownline-restart-21720.json`、`output/playwright/ownline-restart-21720-home.png`。最新 Webhook 阶段 API 3030/PID 6376、ingress 3058/PID 28208；API health 200、ok/ok/real，公网 GET /health 200，随机不存在的合规路由 POST 返回业务 API 的 404 NOT_FOUND，未写事件或拒绝状态。最新地址及证据 `services/core/.local/ownline-webhook-21720.json`。PC 36 enabled=true、secretSet=false，尚未验证真实签名或短信入页。

- 28780 本轮：根目录 `npm run api:typecheck && npm exec --workspace @ownline/ui-react -- tsc --noEmit` 及最终 `npm run api:build` 退出 0。ovnfs 隔离实际 BuyersPage 中只读行 0 个操作按钮、可调整行 1 个，填写后可进入二次确认，浏览器错误为空；只拦截一条示例列表 GET，没有提交积分 POST。截图为 `output/playwright/ownline-db-fix-28780-{buyers,confirm}.png`。未运行测试或业务库场景，不把页面夹具当成资金入账验收。

- 合并前副本 `O:/ownline-45700-selfserve-web` 的根类型/构建、OwnLine 独立类型/网站构建、两项 upstream 校验均退出 0；日志在 `output/reports/ownline-selfserve-web-45700/`。这些结果不能外推为最新主目录通过。
- 整体自助前端最终验收仍按原暂停边界；本轮仅针对回调编辑完成独立类型/构建、实际组件浏览器交互和真实 HTTP/一次性库验证，不扩大为其他页面已验收。
- 开发配置补丁 `output/reports/ownline-selfserve-web-vite-host-45700.patch` 尚未应用，避免改 Vite 配置触发正在使用的 5198 自动重载。[INFERENCE] 代理店域名直接刷新受保护页的身份探测可能按官方范围执行，待 Mock 实页验证。
- 原转发/保号阶段 OwnLine 75/75、LP 44/44 及截图是历史证据，路径和细节见 `output/reports/ownline-forward-hold-plans-20261116.md`，不视为本轮前端验收。
- 回调编辑：OwnLine 最终 78/78（首次 77/78 是新夹具未创建 point_accounts 导致会话 401，补齐夹具后通过），LP 44/44、OwnLine 条件迁移对 LP schema unchanged；最终临时库均 DROP。日志 `services/core/.local/callback-34544/{ownline-first,ownline-final,linepool-final}.log`；隔离与主目录 contracts/API/UI 构建通过，OwnLine 独立 tsc 通过，upstream 117 unchanged。
- UI 使用独立 5239 预览及 Playwright 验证实际 PushSetup 组件，API 拦截夹具只用于浏览器展示；持久化、权限、无效地址、恢复默认及令牌/密钥保持由真实 HTTP 集成用例 OWHTTP4 覆盖。截图 `output/playwright/ownline-callback-editor-34544.png`；临时浏览器、预览和入口已清理。

## 5. 下一步

0. **美元钱包**：067 已执行，服务已重启。充值档位已写入。接下来：用买家账号验收结账（先扣赠送金）、余额页、充值和邀请页；叠加包价格还没定。

买家 canAdjustPoints 的入口接入已由 28780 完成并隔离验证；完整修复与范围见 `output/reports/ownline-db-fix-28780-20261117.md`。库存顶层 syncProblem/lastSyncedAt 仍待前端接入；F1 继续核对当前账号与店铺响应，不据空表单自动重开店或合并账号。

1. API/Worker 已由本轮加载现有构建；资金并发、跨店拒绝和长消息周期下的实际离线复查仍待专项业务验证，不把启动烟测当成业务验收。重启当前服务使用第 6 节的本机启动器，避免回到原 5433 连接配置。
   识码修复已于 11:28 加载，原收件箱可刷新查看历史短信的分类。
2. 前端负责人继续 F1 店铺空表单、库存同步状态、号码搜索与滚动/视觉。买家只读入口本轮已接好；整体自助前端最终实页验收仍暂停，Vite Host 补丁仍未应用。
3. 长时长开放/正式价格，真实 Telegram/SMTP/webhook，Payssion 正式汇率/档位、pm_id、公网地址和真实接入仍按各专项决定。
4. 买家 API 启用顺序为取得本机 `ownline_sandbox` 的 068 迁移授权，执行迁移，部署对应前端、API 和唯一 Worker。真实出站 Webhook 另按转发渠道配置启用。

## 6. 当前运行现场

- **当前以腾讯云 `43.153.7.111` 为准。** 公网 `https://www.mime.monster/`，发布目录 `/srv/ownline/current`，API `127.0.0.1:3030`，PostgreSQL `127.0.0.1:5432/ownline_sandbox`，Nginx 负责静态页面与 HTTPS。API 和唯一 Worker 由 systemd 管理。以下 Box 与原机条目供历史参考。
- 历史 Box 局域网入口为 `https://192.168.0.101/`，由本机 `ownline-box-lan-relay` 转发。当前站点和 PinClode 登录回调以腾讯云域名为准。

- 18:03 已按用户要求启动 OwnLine Worker。`proc://ownline-worker-30532` 的 Node PID 为 32892，当时仅一个 OwnLine Worker，已连接 15433。18:01 核对时 3030、3043 均无监听。

- PG：原目录 `D:/llinepool/services/core/.local/postgres`，PID 27828，监听 `127.0.0.1:15433`，仍使用原 `ownline_sandbox`。本轮命令 `D:/postgresql/bin/pg_ctl.exe -D D:/llinepool/services/core/.local/postgres -l D:/llinepool/services/core/.local/postgres-ownline-start-21720.log -o "-p 15433" -w start` 成功；没有新建集群、修改 PG 配置或执行迁移。旧 5433 绑定问题沿此前 RUN 记录。
- 此前业务只读记录（本轮未重做）：subject 18 为 OFFICIAL，库存 5121、上架 30，买家 1；subject 36 为 AGENT，库存 5、上架 5，买家 1。subject 18 的 syncProblem 为 SOURCE_RESOURCE_ISSUE，subject 36 为 null；不把历史数量或问题码当成当前实测。
- 正式 PinClode：`https://pinclode.net/pingcode`；120 废弃，prelive 停用。密钥仅在私有配置，未输出。`PAYMENT_MODE=mock`、`OWNLINE_FORWARD_MODE=mock`。
- API 监听 `127.0.0.1:3030`，068 构建，启动进程 PID 34628（原 36308 已停）。恢复命令为在 `services/core` 执行 `node .local/run-ownline-32932.mjs api`。Worker 已停止。
- 前端：`proc://ownline-web-21720`，启动监督 PID 29540 / 实际监听 PID 16972，`http://127.0.0.1:5198/`。根目录命令 `npm exec --workspace @ownline/ui-react -- vite --host 127.0.0.1 --port 5198 --strictPort`。首页及代理 health 已验；本轮仅恢复 loopback。
- HTTPS 前端为 `proc://ownline-https-web-h2-7788`，绑定 `192.168.0.100:443`。其 API 监听 `127.0.0.1:3043`，068 构建，启动进程 PID 38528（原 33556 已停）。恢复时在 `services/core` 依次启动 `node .local/ownline-lan-https.mjs api` 和 `node .local/ownline-lan-https.mjs web`。本机服务器密钥位于 `%LOCALAPPDATA%/OwnLine/lan-tls`，证书有效至 2027-05-17。
- 同事在同一局域网访问 `http://192.168.0.100:5198/`。独立静态预览服务为 `proc://ownline-lan-web-7788`。恢复命令在仓库根执行 `npm run preview --workspace @ownline/ui-react -- --outDir ../../services/core/.local/ownline-lan-web --host 192.168.0.100 --port 5198 --strictPort`。无线网卡 IP 变化时同步更新绑定和本机应用的主机及来源配置。
- 迁移历史：066 已由此前授权应用，台账 60 条、callback_url 可空、原连接数 1→1，证据 `services/core/.local/callback-34544/migration.json`、`runtime.json`。本轮只启动原数据目录，没有执行迁移、导入、seed 或真实账号演示保存。
- `D:/ownline-prelive` 和 `ownline_prelive` 保留、服务已停；旧库/env 备份在 `services/core/.local/backup/`，不擅自删除或恢复。
- 证据目录 `output/reports/ownline-bugs-18888/`：最终 integration.log 77/77，根运行构建 runtime-build.log，runtime-readonly.json 与 runtime-processes.json；早期失败日志保留。原 Webhook ingress/tunnel 监督服务接续时记录为 exited，本轮未恢复或复验公网地址。

## 7. 保持的边界

OwnLine 独立站点、数据库、Cookie 和 PC 应用，只收不发。订单 `product_type=OWNLINE`，`orders.shop_id/lease_id` 保持 NULL；保号事实在 `ownline_order_hold_plans`，正常续租从 `max(now,expiresAt)` 起算。平台不代收代理销售款，代理店没有 Payssion 充值入口。

既有迁移不改；新增 066 已在本机获准目标执行，未来迁移先核对相关工作区最大号并取得对应目标授权。本轮 ovnfs 回调编辑副本在交付后清理；原前端副本仍按原任务保留。不提交/push，除非用户明确授权。

## 8. 当前业务 Webhook 地址

- **PC 账号 36 填写：** `https://hugh-womens-utc-kruger.trycloudflare.com/api/ownline/webhooks/pingcode/6js0lGx24uEIfRBGgiq1gIA8JwBKH-3Q`。沿用原路由令牌，没有新建或替换路由；enabled=true、secretSet=false，未设置自定义 callback_url，使用已更新的默认域名。
- **账号 18 的正确业务地址：** `https://hugh-womens-utc-kruger.trycloudflare.com/api/ownline/webhooks/pingcode/dtkWSjEwWwbGgu5keYXwbMuj32lLdjjt`。10:49 的只读核对显示 18 名下已保存密钥，但其自定义 callback_url 使用 36 的令牌；36 于 10:48:08 被拒 WEBHOOK_SECRET_MISSING。已告知用户在 18 的第 1 步清空保存以恢复本账号默认地址，再把 PC 同一账号的地址同步为上述 18 地址。本轮没有代改业务配置或跨账号复制密钥。
- **运行链路：** Cloudflare 临时 HTTPS → `127.0.0.1:3058` 受限 ingress → `127.0.0.1:3030` OwnLine 业务接口。`proc://ownline-webhook-ingress-21720`（启动监督 15268 / 监听 28208）；`proc://ownline-webhook-tunnel-21720`（启动监督 4304），http2，均保持运行。原代理仅转发匹配业务回调路径的 POST，另提供只读 /health。
- **配置与存续：** `.local/ownline-real.env` 的 OWNLINE_PUBLIC_BASE_URL 已改为 `https://hugh-womens-utc-kruger.trycloudflare.com`，API 已重启加载。PC 中须把旧域名改为新完整地址；临时隧道依赖本机进程，重建可能再换域名。最新地址元数据 `services/core/.local/ownline-webhook-21720.json`，旧 32932 元数据仅作历史。
- **验证与下一步：** 公网可达的前次证据保留；本轮未重发用户失败请求。使用与工作台相同的 PinClode 账号，匹配该账号的回调地址与签名密钥；密钥填写在当前页面第 3 步。第 4 步等待号码收到短信后由 PC 自动推送，不要求 PC 提供“发送测试”按钮。真实签名/收信状态以服务端有效推送记录为准，本轮 UI 夹具不作业务成功证明。
- **恢复命令：** services/core 执行 `node .local/webhooks-45700/ingress.mjs`；隧道为 `'C:/Program Files (x86)/cloudflared/cloudflared.exe' tunnel --url http://127.0.0.1:3058 --no-autoupdate --protocol http2`。域名变化后同步应用与 PC 的配置。
- **独立记录器：** 原 3079 服务仍停止，只保存请求、不参与业务收信；不以它替代上述公网业务地址。

## 9. 数据库只读快照

- 最新目标仍为 `127.0.0.1:15433/ownline_sandbox`，2026-11-18 11:33:34 北京时间固定快照：108,533,439 字节，103.51 MiB（PostgreSQL 四舍五入显示 104 MB）。113 张用户表逐表 COUNT，合计 91,469 行；43 张非空、70 张为空，23 张超过 10 行。HTML 为 `output/reports/ownline-db-overview-20261118.html`，内嵌完整计数与容量，不含短信正文或凭据，双击可离线打开；本地浏览入口 `http://127.0.0.1:5246`，监督服务 `proc://ownline-db-overview-21720`，只提供该报告。
- 首次入库 11-16 16:48:55，最新入库 11-18 11:30:27，跨 3 个自然日、首末相隔约 42 小时 42 分钟。按入库日：11-16 为 10,773 条（正常 10,676、隔离 97），11-17 为 1,975，11-18 截至快照为 2,505。正常短信发生日期覆盖 11-13—18 六个自然日，分别 910、2,478、1,255、6,035、2,591、1,887 条；时间均为北京时间。入库包含历史补拉，不能将三天入库当作三天发生量，也不能据此外推稳定日增长。
- 来源短信、上游事件、事件处理各 15,253 行，本站正常短信及投递各 15,156 行，隔离 97；同一短信产生多层记录，合计行数不是独立短信数。号码 5,126、订单 13、积分流水 27、用户 14；DELIVERED 22、NO_LEASE 15,134，事件处理次数最多 1。两个上游收件表合计占全库约 59.3%。连接问题/同步冲突未按当前是否解决拆分，累计行数不等于当前故障数。
- 本次仅 SELECT，事务 `REPEATABLE READ READ ONLY`，连接设置 `default_transaction_read_only=on`。未执行删除、VACUUM、ANALYZE、迁移、导入、seed 或业务写入。HTML 按用户要求默认隐藏 ≤10 行的小表，保留展开开关，全库汇总仍包含这些表。用户随后要求“不要检查了”，浏览器未完成页面验收且已关闭，没有追加测试、构建或数据库复查；报告服务保留供查看。
- 此前 11:01 的历史快照及当天补拉、Webhook 状态证据保留在 `services/core/.local/ownline-db-review-21720.json` 与原 RUN，不将旧时间点的状态当作本次实测。长期留存与隔离原因检查仍须按后续需求安排，本轮未清理数据。

