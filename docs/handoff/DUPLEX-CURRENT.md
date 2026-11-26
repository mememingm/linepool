# Duplex 今日现场

> **2026-11-26 晚：** T2 完成：`feature/ownline`（到 d05cf78）已合入 `feature/duplex`（提交 7be8b58），OL 新代码里写死 `'ownline'` 的站点判断改为 `isLeaseFamily` / `current_setting('app.site_id')`，后端 typecheck+build 与 ownline-web tsc 通过。T3 迁移文件已写：`077_duplex_catch_up_071_075_capability_tiers.sql`（补 071/072/074/075 + 功能档），**未在任何库执行**；076 在 OL 尚未提交，之后需单独追平。下一步 T4：后端套餐分档 + 发送模块。分支已推到私有仓库 github.com/mememingm/duplex（只推 feature/duplex）。

> **2026-11-26 最新：** 用户确认 OL 保持只收不发，发短信放在 Duplex，Duplex 以 OL 为蓝本，**以 App 为主（网页只做管理，买家网页暂停），套餐按功能分四档，彩信和语音先占位**。下一步的任务、注意事项和坑见 `DUPLEX-SEND-PLAN-20261126.md`（先做 T1 问题单、T2 同步 OL 分支、T3 追平迁移）。下面是 11-18/19 的旧现场，仍然有效。

> 更新：2026-11-18。用户要求退役 Mock、接正式 PC；代码与演示数据退役已完成，用户随后选择「暂时不搞」正式应用配置，接入暂停。未提交。

## 当前服务

| 服务 | 状态 |
| --- | --- |
| 前端 | 2026-11-19 已按用户要求停止（5228 不再监听）；恢复：在 apps/duplex-web 执行 `npx vite preview --host 127.0.0.1 --port 5228 --strictPort`（先 build） |
| API | `duplex-api-17372` 已停止；正式 API 尚未启动，3060 业务接口当前不可用 |
| Worker | `duplex-worker-17372` 已停止；未启动正式 Worker |
| 数据库 | 原 `127.0.0.1:15433/duplex_sandbox`，app.site_id=duplex；本轮无迁移、建库或 seed |
| 正式配置 | 忽略的 `services/core/.local/duplex-real.env`，PC_MODE=real，应用编码 duplex，base/issuer=https://pinclode.net/pingcode；缺 PC_CLIENT_SECRET；文件仍有 LOCAL_SANDBOX=true，正式启动时应设为 false |

当前只有前端可看，邮箱和 PC 登录都需要后端恢复后才能使用。旧文档中的三项服务 ready、29 个可售号码和健康检查 200 是此前证据，不能当作当前状态。

## 本轮实现

- `/login` 保留买家邮箱登录，新增「号码提供方登录」；`PcLogin.tsx` 调用共享 PC 授权协议并跳转 authorizeUrl，可用于首次登录和重新授权。
- `/agent` 新增站内落地页：显示可信登录身份、连接状态、最近同步、自有号码、重新授权、刷新和退出；以 /api/pc/session 读取真实归属数据，不接买家租约接口。
- 成功回调不再跳向未启动的 5229 代理后台；原 `/admin/*` 目标保留。公共导航识别代理身份，买家壳及租约查询拒绝将代理当作买家。
- 回调错误转成可读文案，不直接展示未知上游错误码。没有修改共享 PC 授权后端、生产依赖或其他站点代码。

## 演示数据退役

- 用户授权的本机 Duplex 库内，2 条 pingcode-mock 连接设为 INACTIVE/UNAUTHORIZED、清空授权凭据并撤销在途 claim。
- 42 条演示号码下架并人工保留，42 条 listing 取消上架；2 家演示店铺 SUSPENDED。
- 2 个 Mock 代理账号与演示买家账号共 3 个账号 DISABLED；本机管理员保留供后续设置；没有可撤销的活跃演示 session。
- 原订单 DX2611170001 及演示买家 800 分余额记录保留，写入 DUPLEX_MOCK_RETIRED 管理审计。共享 Mock 实现保留给其他站点与集成夹具，未重新 seed。

## 验证与暂停

- `npm run duplex:web:build` 退出 0，包含 contracts 构建、前端类型检查和生产构建；Agent 页面按需分包，gzip 2.35KB。
- Playwright 实际观察登录页新增入口；截图 `output/playwright/duplex-real-login-17372.png`。
- 用户表单回答 setup=pending，应用编码输入框写了「这个暂时不搞」；将其作为暂停意图，不作为应用编码写入配置。正式服务因缺密钥未启动，真实 PC 登录和代理账号落地尚未验收。
- 证据：`services/core/.local/duplex-real-cutover-17372.json`；原后端报告第 12 节；总文档 `RUN-20261118-ownline-17372-duplex-real-login-paused`。

## 恢复条件与边界

1. 等用户明确恢复。创建/开通 PC 应用，在私有文件填写有效 PC_CLIENT_SECRET，确认实际应用编码与 PC_APPLICATION_ID 一致；不要把密钥发到聊天或日志。
2. 当前配置首页 `http://127.0.0.1:5228`、回调 `http://127.0.0.1:5228/api/pc/auth/callback`；正式 API/Worker 必须使用 real 文件并令 LOCAL_SANDBOX=false，不能恢复旧 duplex-app.env 的 Mock。
3. 配置后再启动 API 和单一 Worker，验证真实授权、可信 subject、站内代理页与号码同步。不得将占位密钥或构建成功当作正式接通。
4. D1 历史回归和全仓阻塞沿原报告记录，其他功能按原计划接续；本轮不迁移数据库、不接真实支付/外部推送、不提交/推送/建分支。


## 2026-11-19 前端打磨（未提交）

- 判断：保留用户选定的 Signal Geometry 方向和全部类名/接口，按《网站设计经验-OwnLine回执》第五节打磨，不重做。
- 新增 `apps/duplex-web/src/design/calm.css`（main.tsx 最后引入）：工作台 1px 浅线、侧栏浅纸色 + 蓝色左边标记当前项、细滚动条；最新验证码卡在深浅两种模式都是唯一的深色焦点（深色模式不再反白）。
- 招牌交互＝复制验证码：验证码卡上的数字本身可点击复制，复制后数字下方划出一条蓝线；对话气泡和首页示例里的验证码同样一点即复制。
- 会话列表改为日志行：从短信正文提取服务名（`serviceName`，位于 `lib/format.ts`），验证码直接显示在列表里，正文显示两行，空正文显示“（空短信）”；去掉没有内容的大尾号列。去掉尚未开放的“发送状态”图例。
- 验证码页：卡片统一浅色，最新一条加蓝边和“最新”标记。
- 首页：价格挪到行动按钮旁；“一根竖线是一条短信”示意图换成标注“示例”的收件箱，可以在里面试用复制；“转发 / 保号 / 长租”的“即将开放”是旧文案，已去掉，只有“收发短信”保留该标记；手机上区号选择排在示例收件箱前面。
- 验证：`npm run duplex:web:build` 通过；用只读示例数据桩截图 14 页 × 桌面/深色/手机，改前后对比在 `output/playwright/duplex-polish-20261119/{before,after}/`。
- 运行：5228 原有的 `vite preview` 在重新构建期间退出，已用同样的命令重启（后台任务）；API 3060 仍未启动。

## 2026-11-19 全局背景流动 + 首页排版（未提交）

- 用户要求“全局背景 flow”。实现：`design/FlowField.tsx`（原生 WebGL1，无新依赖）+ `design/flow.ts`（`pulse()`、动效开关、`?flow=` 变体），在 `App.tsx` 的 `GlobalFlow` 全站挂载；工作台强度 0.45，公开页 1。
- 三个变体：`carrier`（默认，横向信号线 + 少量线上“数据包”流过）、`contour`（等高线）、`mist`（蓝雾 + 颗粒）。用 `/?flow=contour` 切换，选择会记住。
- 动效对用户动作有回应：鼠标附近的线会被拨动；复制验证码、选区号、收到新短信时，从发生的位置荡开一圈蓝色波纹。
- 降级：标签页隐藏时暂停；系统“减少动态效果”或手动关掉时停在一帧；不支持 WebGL 时不渲染；约 30fps，mist 用半分辨率。开关在公开页页脚“动效 开/关”和设置页“背景动效”。
- 首页：首屏改为“现在可租 N 个号码”实时行 + 大号码 + 卖点/价格/按钮、区号卡、示例收件箱（半透明卡片）；下方各节改为左侧粘性标题、右侧内容；修复价格卡溢出、悬停时选中区号白字看不清、手机页脚按钮被挤。样式在 `design/home.css`。
- 截图：`output/playwright/duplex-flow-20261119/`（三个变体、工作台、选号页、复制时的波纹帧）。无界面浏览器用软件渲染截图，真机 GPU 性能未测。


## 2026-11-19 暂停

用户要求暂停 Duplex 全部服务：前端 5228（vite preview）已停止；API 3060、Worker、5229 本来就没有运行。15433 上的 Postgres 是 LinePool/OwnLine 共用的本地库（数据目录在 D:/llinepool），没有停。
