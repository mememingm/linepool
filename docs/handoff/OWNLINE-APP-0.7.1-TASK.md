# OwnLine App 0.7.1 任务单（2026-11-24）

交给执行 agent。先读完「边界」一节再动手。

## 0. 现场

- 仓库：`D:\ownline`（git worktree），分支 `feature/ownline`。
- App：`apps/ownline_app`（Flutter，`D:/flutter/bin/flutter`）。网站前端：`apps/ownline-web`。
- 线上版本：**0.7.0+16**，2026-11-24 已发布，在 https://www.mime.monster/download/android/latest.json。
  - **0.7.0 的改动还没提交**，全在工作区里。动手前先 `git status`，确认 `apps/ownline_app/**` 下的改动都在，不要丢、不要回退。
  - 能不能提交，等用户点头。
- 测试手机：USB 连着的 Realme，序列号 `26d94412`。不要用模拟器。
  - adb：`C:/Users/27792/AppData/Local/Android/Sdk/platform-tools/adb.exe`。
  - 每次模拟点击前，先用 `dumpsys activity activities | grep topResumedActivity` 确认前台是 `net.ownline.app`。
  - 这台手机录屏被系统拦了，看动画只能连拍截图。App 日志也读不到。
- 打包和安装（只装到手机，不算发布）：
  ```
  cd apps/ownline_app
  D:/flutter/bin/flutter analyze
  D:/flutter/bin/flutter build apk --release --target-platform android-arm64
  adb -s 26d94412 install -r build/app/outputs/flutter-apk/app-release.apk
  ```
  - 签名用 `android/key.properties`，已经配好，不要改。
- 文字样式一律用 `ts()`（`lib/core/theme.dart`）：已经限定为 8 档字号、2 档字重，不要绕开它。
  - 颜色用 `C.*` 里的颜色名。
  - 公共组件在 `lib/ui/widgets.dart`：`Group` / `ListRow` / `Pill` / `InkButton` / `Press`。

## 1. 开屏缩短：去掉 3D 折纸，Logo 拉开后直接出号卡

文件：`lib/ui/splash.dart`（`_SplashState.build`、`_Page`、`_Crease`、`_StagePainter`）。

现状（0.7.0）：
1. Logo 两笔拉开（120–680 ms）；
2. 一张对折的纸立起来，卡片从纸里脱出（420–2350 ms）；
3. 「收到验证码」通知浮上来，数字逐位出现（2250–3500 ms）。

`_introMs = 3500`，第一次启动再乘 `SplashPace.factor = 1.3`。

同事反馈：太久。要求：**3D 效果全部删掉，Logo 拉开后直接是号卡**。

怎么做：
- 删掉纸页这一段：`_Page`、`_Crease`、`_floor`，以及 `sheetIn` / `rise` / `pop` / `fold` / `paperOn` / `upAngle` 这些变量和它们画出来的东西。
- 新时间线，建议值，可以微调，总长不超过约 2.2 s：
  - 0–120 ms：静止的 Logo，必须和系统启动图标同位置同大小，不要动 `_logo = 146` 和 `_StagePainter` 的画法。
  - 120–680 ms：Logo 两笔拉开，保持现状。
  - 约 450–750 ms：号卡在 `rest` 位置淡入，从 0.94 倍放大到 1 倍，用 `Curves.easeOutCubic`。**不要旋转，不要倾斜，不要用 `Matrix4` 透视。**
  - 约 900–1350 ms：「收到验证码」从卡片后面往上浮到顶部。现在是 `noteTop` 从 `rest.center.dy - 30` 插值到 `top + 14`，保留这个过渡，只把时间提前。
  - 约 1300–2000 ms：数字逐位落下。`_beats()` 里每位一下 `selectionClick` 的时间点要跟着改。卡片出现时的那一下 `mediumImpact` 也跟着挪到卡片出现的时刻。
- 首次启动的慢放倍数：`SplashPace` 里 `1.3` 改成 `1.15`。
- 交接逻辑不改：`_maybeLeave`、`_out`、`Handoff` 这些，卡片仍然要飞到收件箱的卡片或登录页的卡片上。
- 改完检查 `lerpDouble`、`math` 等 import 有没有多余的，跑 `flutter analyze`，要 0 issue。

验收：
- 杀掉进程后冷启动 App，连拍截图：不能出现纸页或任何 3D 透视；Logo 拉开后马上看到正面朝前的号卡；整段大约 2 s。
- 已登录：卡片落到收件箱的卡片位置。
- 未登录：落到登录页的卡片位置。两种都要看一遍。

## 2. 删掉收件箱「下拉展开号码」

文件：`lib/ui/inbox_page.dart`。0.7.0 加了一个隐藏操作：在卡片上往下拉，所有号码叠成一摞展开。**整个删掉，恢复成没有这个功能时的样子。**

要删的东西：
- 类声明上的 `with SingleTickerProviderStateMixin`。删之前先确认没有别的地方在用这个 mixin。
- 字段 `_fan`、`_fanPull`、`_fanAt`、`_deck`，以及 `dispose()` 里的 `_fan.dispose()`。
- 方法 `_fanGap`、`_fanStart`、`_fanMove`、`_fanEnd`、`_fanLayer`。
- `_cards()` 外面包的那层 `GestureDetector(onVerticalDrag...)`，恢复成直接返回 `SizedBox(key: _cardsKey, ...)`，注意括号要配平。
- `build()` 里 `return Stack(children: [LogoRefresh(...), _fanLayer()])`，恢复成直接 `return LogoRefresh(...)`。

验收：
- `flutter analyze` 0 issue。
- 用号码多的账户（测试账户 11@11.com，密码向用户要），在卡片上下拉没有任何反应。左右滑切换号码正常，卡片以外的地方下拉刷新正常。

## 3. 邀请链接直接去下载 App，同时保住邀请关系

### 3.1 现状

- App 的邀请页：`lib/ui/invite_page.dart`。
  - 点「分享邀请链接」会调系统分享，内容是 `我在用 OwnLine 收美国手机验证码，用我的链接注册：https://www.mime.monster/?invite=CODE`。
  - 链接由 `_link` 生成，就是 `${Api.base}/?invite=CODE`。
- 网站：`apps/ownline-web/src/ownline/invite.ts`。
  - 任何页面带 `?invite=CODE` 打开，都会把邀请码存进 cookie `ol_invite`，存 30 天。
  - 后端在注册时读这个 cookie 绑定邀请人：`services/core/src/ownline/referral.ts` 里的 `OwnlineReferralRegisterInterceptor`。
- App 自己注册也能绑定，链路如下：
  - 注册表单里有一个折叠的「有邀请码？」输入框（`lib/ui/login_page.dart` 的 `_invite` / `_showInvite`）。
  - 填了邀请码以后，`api.setInvite(code)` 会把同名 cookie 写进 App 自己的 cookie 罐，后端照常绑定。
  - **所以后端不用改。**
- 用户的问题：
  1. 链接点开是网站首页，不是下载 App。
  2. 担心的风险：如果链接直接下 APK，网站存的 cookie 进不了 App，新用户在 App 里注册时邀请码就丢了，除非他自己手动填。

### 3.2 方案（本次做 A，B 只记录不做）

**A. 落地页加剪贴板传递，不改后端。**

1. **网站加一个下载落地页**，路径 `/app`，例如 `https://www.mime.monster/app?invite=8PJXX3H9`。
   - 路由在 `apps/ownline-web/src/app/App.tsx` 和 `app/router.ts`，照现有页面的写法加。风格用 OwnLine 网站现有组件，不要另起一套。
   - 页面内容：
     - Logo 和一句话（例如「OwnLine · 美国号码收验证码」）。
     - 一个主按钮「下载 Android App」。
     - 下面一行小字：`邀请码 8PJXX3H9`，旁边一个复制按钮。
     - 一个次要链接「在网页上注册」，指向带邀请码的首页 `/?invite=CODE`，保留网页注册这条路。
   - `captureInvite()` 本来就会在所有页面执行，cookie 照常写，网页注册不受影响。
   - 点主按钮时：
     1. 先 `navigator.clipboard.writeText('OwnLine邀请码:CODE')`，失败就忽略。
     2. 再跳到 `/download/android/OwnLine-latest.apk`。这个固定链接由发布脚本维护，nginx 已经配好。
   - 在 iPhone 上打开时，主按钮改成「iPhone 暂不支持，请在网页上注册」，并直接显示网页注册的入口。用 UA 判断就行。
2. **App 分享的内容改成指向落地页**（`invite_page.dart` 的 `_link` 和分享文案）：
   - 链接：`${Api.base}/app?invite=CODE`。
   - 文案把邀请码明写出来，接收方就算换设备、剪贴板被覆盖了，也能手动填：
     `我在用 OwnLine 收美国手机验证码。下载 App：https://www.mime.monster/app?invite=CODE ，注册时填邀请码 CODE`
   - 「复制邀请码」按钮保持不变。
3. **App 注册时自动带上邀请码**（`lib/ui/login_page.dart` 的 `AuthSheet`）：
   - 注册表单（`register == true`）第一次显示时，读一次剪贴板：`Clipboard.getData('text/plain')`。
   - 用正则 `OwnLine邀请码[:：]\s*([A-Z0-9]{4,16})` 匹配。匹配上了，就把邀请码填进 `_invite`，把 `_showInvite` 设为 true，在输入框下方显示一行小字「已从下载页带上邀请码」。
   - **只在注册表单读，只读一次。** 启动、登录、其他页面都不要读剪贴板：Android 12+ 每读一次都会弹「已粘贴」的系统提示，频繁读会让用户不安。
   - 用户可以手动改或清空这个输入框。提交逻辑不变，还是现有的 `invite: inv`。
4. **后端不改。**

A 的局限，要写进交付说明：用户从下载到注册之间又复制了别的东西，自动填就失效。这时只能靠分享文案里明写的邀请码手动填。

**B. 把邀请码写进每次下载的 APK（只记录，不做）。**
- 做法：服务器在提供下载时，把邀请码写进 APK 签名块里的一个自定义字段，写进去不会破坏 v2/v3 签名，Walle、VasDolly 渠道包就是这么做的。App 注册时读取自己安装包里的这个字段。
- 好处：不依赖剪贴板，最稳。
- 代价：
  - 要新开一个服务端下载接口，每次下载都要复制改写约 20 MB 的文件；
  - 要改 nginx 和部署；
  - App 要加一个原生方法来读自己的 APK。
- 涉及线上服务器，**需要用户单独批准**，本次不做。

### 3.3 验收

- 网站 `npm run build`（在仓库根目录跑，按 AGENTS.md）和 typecheck 都要通过。
- 本地打开 `/app?invite=TEST1234`：页面正常；点「下载」后剪贴板里是 `OwnLine邀请码:TEST1234`，并且开始下载 APK。
- App 里点「分享邀请链接」，分享出去的文案里有 `/app?invite=` 和明写的邀请码。
- 剪贴板里放 `OwnLine邀请码:TEST1234`，打开 App 注册表单，邀请码输入框自动展开并填好。打开登录表单则什么都不发生。
- **网站改动需要部署到线上才能真正生效。部署要用户点头，不要自己部署。**

## 4. 交付

- 版本号改成 `0.7.1+17`（`apps/ownline_app/pubspec.yaml`），打包后装到 Realme 上自测。
- 第 1、2、3 节都要截图，放进本地文件夹，给用户看路径。
- **发布要用户明确说「发布」才做**。发布用 `bash deploy/ownline-app-release.sh <说明文件>`，从仓库根目录执行。服务器带宽约 40 KB/s，上传要 8～10 分钟。
  - 更新说明建议写：开屏更快；邀请好友可以直接下载 App，邀请码自动带上。

## 5. 边界（必须遵守）

- **不提交、不推送、不建分支**，除非用户明确授权。AGENTS.md 的规定。
- **不要碰**另一个会话正在改的文件：
  - `apps/ownline-web/src/ownline/admin/AdminShell.tsx`
  - `apps/ownline-web/src/ownline/agent/*`
  - `deploy/README.md`、`deploy/ownline.env.example`
  - `packages/contracts/src/ownline.ts`
  - `services/core/src/environment.ts`
  - `services/core/src/ownline/{http-configuration,module,pc-webhook-controller,pc-webhooks}.ts`
  - `services/core/src/pc/worker.ts`
  - `docs/handoff/OWNLINE-CURRENT.md`
- **不改后端、不做数据库迁移、不碰线上服务器**。部署网站、发布 App 都要用户点头。
- 不跑测试脚本（AGENTS.md）。build、typecheck、`flutter analyze` 可以跑。
- 不加新的 Flutter 依赖。剪贴板用 `package:flutter/services.dart` 自带的 `Clipboard`。
- 不要顺手改其他界面。0.7.0 的导航栏、页面放大转场、变形菜单、后台通知都是用户确认过的，保持原样。
