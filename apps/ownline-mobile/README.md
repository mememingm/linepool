# OwnLine 安卓 App（Expo SDK 58 / React Native 0.88）

买家专用：登录 → 我的号码 → 短信与验证码（一键复制）→ 查看转发设置。购买、充值、代理和后台都不在 App 里，到网站上办。

- 独立安装，**不在根 workspaces 里**：在本目录执行 `npm install`。
- 共享类型和校验直接引用 `packages/contracts`（见 `metro.config.js`、`tsconfig.json` 的 paths）。先在仓库根目录执行 `npm run contracts:build`，生成 `packages/contracts/dist`。
- 登录沿用网站的会话 cookie：React Native 用系统 cookie 存储，后端不需要任何改动。写操作带站点 Origin 请求头，用来通过后端的来源校验。

## 运行

1. 复制 `.env.example` 为 `.env.local`，填写 `EXPO_PUBLIC_API_BASE`。必须填 OwnLine 站点的域名，账号和写操作都按域名绑定。
2. `npx expo start`，手机装 **Expo Go**（SDK 58）扫码打开。
3. 出安装包：装好 Android Studio（SDK + 模拟器），再执行 `npx expo run:android`。iOS 暂不做。

### Windows 本机编译要点（2026-11-21 踩过的坑）

- Gradle 不读 `HTTPS_PROXY`。走本机代理时，在 `~/.gradle/gradle.properties` 加 `systemProp.http(s).proxyHost/proxyPort`。
- C++ 中间文件路径超过 260 字符。SDK 自带 CMake 3.22.1 的 ninja 1.10 不认长路径，要在 Android Studio 的 SDK Manager 装 CMake 4.1.2（ninja 1.12），然后在 `android/local.properties`（本机文件，不进 git）写：
  `sdk.dir=C:/Users/<用户>/AppData/Local/Android/Sdk` 和 `cmake.dir=C:/Users/<用户>/AppData/Local/Android/Sdk/cmake/4.1.2`。用正斜杠，反斜杠会被当成转义。`expo prebuild --clean` 会删掉这个文件，删了就重写。
- 只给模拟器编：`cd android && ./gradlew app:assembleDebug -PreactNativeArchitectures=x86_64`，再 `adb install -r app/build/outputs/apk/debug/app-debug.apk`、`adb reverse tcp:8081 tcp:8081`，然后 `npx expo start`。

## 界面

「回执」风格，与网站一致：字体用 Anton 和 JetBrains Mono（`@expo-google-fonts`），共用部件在 `src/lib/receipt.tsx`（票据、锯齿边、齿孔线、点线明细、标签、页头）。招牌交互是 `src/lib/tear.tsx`：点按或下拉票根，复制最新验证码。

## 检查

`npm run typecheck`、`npm run doctor`、`npx expo export --platform android`（只打 JS 包，用来确认能正常打包）。

## 暂不包含

推送通知（需要设备令牌表迁移和真实推送服务授权）。现在靠前台轮询：号码列表每 15 秒刷新一次，短信页打开时每 5 秒刷新一次。
