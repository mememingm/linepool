# OwnLine 邀请码写进 APK（方案 B）任务单（2026-11-24）

这份取代 `OWNLINE-APP-0.7.1-TASK.md` 第 3 节的方案 A（落地页复制到剪贴板）。用户实测方案 A 绑不上邀请，改走方案 B。
第 1、2 节（开屏缩短、删除下拉展开号码）不受影响，照原任务单做。

## 0. 结论先行：方案 B 已经验证可行

2026-11-24 在本机和测试手机 Realme `26d94412` 上做过原型（脚本见附录 A）：
- 拿 0.7.0 的正式包 `app-release.apk`，往 APK 签名块里加了一个自定义字段，内容是 `invite=8PJXX3H9`。
- `apksigner verify` 结果：**v2 签名验证仍然通过**，文件大小不变（邀请码占用了签名块原有的 4096 对齐填充）。
- `adb install -r` 安装成功。从手机上拉回已安装的 `base.apk`，**能读出 `invite=8PJXX3H9`**。

背景知识：Walle、VasDolly 这类渠道包工具用的就是这个原理。APK Signature Scheme v2/v3 的签名不覆盖签名块里的自定义字段，只要同时改对 EOCD 里的中央目录偏移，签名依然有效。
本 App 的情况：只有 v2 签名（v1、v3 都没有），签名块里原有 3 个字段：
- `0x7109871a`：v2 签名本身；
- `0x504b4453`：依赖信息；
- `0x42726577`：对齐填充，签名块总长保持 4096 的倍数。

## 1. 整体链路

**用户要求（2026-11-24）：分享出去的链接本身就是 App 的下载链接，不经过落地页。**

```
邀请人在 App 里点「分享邀请链接」
  → 链接：https://www.mime.monster/d/CODE（短链接，邀请码就在链接里）
  → 安卓系统浏览器里打开：立刻跳到 GET /api/ownline/app/android.apk?invite=CODE，直接开始下载，中间不停留
     （在微信里打开：提示「点右上角 ··· 在浏览器打开」，因为微信内置浏览器不能下载 APK；
      在 iPhone 上打开：跳网页注册 /?invite=CODE）
  → 后端读取当前最新的正式 APK，把 invite=CODE 写进签名块，边改边推流给下载者
  → 新用户安装、打开 App、进注册表单
  → App 读自己安装包里的邀请码，自动填进「邀请码」输入框
  → 注册时照旧走 api.setInvite(code)，后端拦截器 OwnlineReferralRegisterInterceptor 照旧绑定邀请人
```

绑定逻辑不改，后端只多一个下载接口。

## 2. 后端：下载接口（services/core）

新建 `services/core/src/ownline/app-download.ts`，里面一个 controller 加一个注入函数。

- **路由**：`GET /api/ownline/app/android.apk?invite=CODE`。
  - **公开接口，不加 SessionGuard。** 现有的 `OwnlineReferralController` 整个类都加了 SessionGuard，不要把这个接口塞进去，单独建一个 controller。
  - 照仓库现有的写法注册到 `module.ts` 的 `controllers` 数组里。
  - 看一下 `http-configuration.ts` 里的 `officialOnlyPrefixes` 和公开路径相关的配置：这个接口只在官方站点（www.mime.monster）提供，代理商站点不提供。
- **校验邀请码**：
  - 格式：`^[A-Z0-9]{4,16}$`，先 trim 再转大写。
  - 存在性：`SELECT 1 FROM ownline_referral_codes WHERE code=$1`。
  - 格式不对或不存在，都 **302 跳转到 `/download/android/OwnLine-latest.apk`**，也就是不带邀请码的普通包。下载永远不能因为邀请码出错而失败。
- **源文件**：
  - 目录 `/srv/ownline/downloads/android/`。发布脚本 `deploy/ownline-app-release.sh` 维护着 `OwnLine-latest.apk` 这个符号链接，指向当前版本。
  - 用 `fs.realpath` 解析出真实文件，例如 `OwnLine-0.7.1-17.apk`。
  - 把目录写成模块里的常量。本地开发时这个目录不存在，接口就 302 回普通链接。
  - 不要为此改 `environment.ts`：另一个会话正在改这个文件。
- **注入算法**（照附录 A 的原型移植成 TypeScript，用 `fs.promises.open` 读小块，不要把 20 MB 整个读进内存）：
  1. 从文件末尾往前找 EOCD（签名 `0x06054b50`），读出中央目录偏移 `cd`（EOCD 第 16 字节起，u32 小端）。
  2. 检查 `cd-16..cd` 是不是 `"APK Sig Block 42"`。读 `cd-24` 处的 u64 得到 `size`，签名块起点 `start = cd - size - 8`。
  3. 解析字段：每个字段是 u64 长度 + u32 ID + 内容。去掉旧的邀请字段（ID `0x4F4C4956`）和对齐填充（ID `0x42726577`），加上 `0x4F4C4956 → "invite=CODE"`（UTF-8）。
  4. 重新加对齐填充，让签名块总长（含首尾两个 size 字段和 magic）是 4096 的倍数。
  5. 新签名块 = `u64 sz` + 所有字段 + `u64 sz` + magic，其中 `sz = 字段总长 + 8 + 16`。
  6. 输出顺序：`[0, start)` 原样 + 新签名块 + `[cd, eocd)` 原样 + EOCD。EOCD 里第 16 字节的 u32 要改成 `cd + 长度差`。
  7. 每个文件的解析结果（`start`、`cd`、`eocd`、原有字段）可以按 `realpath + mtime` 缓存在内存里。
- **响应**：
  - 用 `Content-Length` 写出总长，按顺序推流：原文件第一段 → 新签名块 buffer → 原文件第二段 → EOCD buffer。
  - 响应头：
    - `Content-Type: application/vnd.android.package-archive`
    - `Content-Disposition: attachment; filename="OwnLine-<versionName>.apk"`，版本号从 realpath 文件名里取。
    - `Cache-Control: private, no-store`
- **兜底**：解析出任何异常（不是 APK、没有签名块、字段格式不对），都记一行不含邀请码的错误日志，然后 302 回普通包。
- **限流**：看 `services/core` 里有没有现成的限流工具。有就按 IP 限，比如每分钟 10 次；没有就不加，并在交付说明里写明。
- nginx 已经把 `/api/` 转给 3030 端口，**不用改 nginx**。服务以 `ownline` 用户运行，下载目录是 755、文件是 644，有读权限。

## 3. App（apps/ownline_app）

1. **Kotlin**（`MainActivity.kt` 里已有的 `ownline/native` 通道，加一个方法）：
   - `"installInvite"`：用 `RandomAccessFile(applicationInfo.sourceDir)` 按上面第 1～3 步解析，找 ID `0x4F4C4956` 的字段。内容以 `invite=` 开头就返回后面的邀请码，否则返回 `null`。
   - 整个过程 try/catch，任何异常都返回 `null`。
   - 只读这一个文件，不需要任何权限。
2. **Dart**：`lib/core/native.dart` 加 `static Future<String?> installInvite()`。注意现有的 `_call` 不返回值，要单独写一个带返回值的。
3. **注册表单**（`lib/ui/login_page.dart` 的 `AuthSheet`，只在注册时）：
   - 打开时调一次 `Native.installInvite()`。拿到邀请码就填进 `_invite`，把 `_showInvite` 设为 true，输入框下面加一行小字「已带上邀请码」。
   - 用户可以改或清空这个输入框。提交逻辑不变（`api.setInvite` 加 register）。
   - **删掉 0.7.1 加的剪贴板读取逻辑（方案 A）**。不再读剪贴板，也就不会弹「已粘贴」的系统提示。
4. 分享链接（`invite_page.dart` 的 `_link`）改成 `${Api.base}/d/CODE`。文案保持明写邀请码，作为手动填写的兜底，例如：
   `我在用 OwnLine 收美国手机验证码，下载 App：https://www.mime.monster/d/CODE （邀请码 CODE）`
5. 版本号用 `0.7.2+18`（0.7.1+17 已于 2026-11-24 发布，带新卡面）。

> 注意：App 通过应用内更新升级时，下载的是普通包，安装后 `base.apk` 里不再有邀请码。正常流程是装上就注册，影响不大，不用处理。

## 4. 网站：短链接 `/d/CODE`（apps/ownline-web）

照现有路由写法（`src/ownline/routes.tsx`、`src/app/App.tsx`，0.7.1 加 `/get` 时就是这么写的）加一个公开路由 `/d/:code`：
- nginx 的 `location /` 本来就回退到 `index.html`，`/d/...` 不需要改 nginx。
- 先校验邀请码格式（`^[A-Z0-9]{4,16}$`，转大写），再调 `captureInvite`，写 `ol_invite` cookie，网页注册也能绑上。然后看是在哪打开的：
  - **安卓，且不在微信或 QQ 内置浏览器里**（UA 含 `Android`，不含 `MicroMessenger`、`QQ/`）：
    - 立刻 `window.location.replace('/api/ownline/app/android.apk?invite=CODE')`。
    - 页面上只留一行「正在下载 OwnLine…」，加一个「没有开始？点这里重新下载」的链接，指向同一个地址。
  - **微信或 QQ 内置浏览器**：整页提示「点右上角 ··· 选择『在浏览器打开』即可下载」，右上角画一个箭头。不要自动跳转，在微信里跳 APK 只会拿到空白页。
  - **iPhone 或 iPad**：`location.replace('/?invite=CODE')`，去网页注册。
- 邀请码格式不对：照安卓规则处理，但下载普通包 `/download/android/OwnLine-latest.apk`。
- 页面要极简：一个 Logo 加一行字，用网站现有组件，不要做营销页。
- `/get` 落地页（0.7.1 已建）保留，作为网站上「下载 App」的通用入口。它的下载按钮也改成跳 `/api/ownline/app/android.apk?invite=CODE`（有邀请码时），并删掉剪贴板写入。
- **不要用 `/app` 开头的路径**：nginx 里 `/app` 是需要登录的网页控制台。

## 5. 验收

本地：
- `services/core` 的 build 和 typecheck 通过，`apps/ownline-web` 的 build 通过，`flutter analyze` 0 issue。都在仓库根目录跑，按 AGENTS.md。
- 写一个一次性的 node 脚本放在 scratchpad，**不要放进仓库，也不是测试脚本**：
  1. 用新的注入函数处理本地的 `app-release.apk`，邀请码用 `TEST1234`；
  2. 用 `apksigner verify -v` 验证，要求 v2 签名通过；
  3. 读回邀请码，要求是 `TEST1234`。
- 把注入了 `TEST1234` 的包装到 Realme（`adb install -r`）。退出登录，打开注册表单：邀请码输入框自动展开、填好 `TEST1234`，并显示「已带上邀请码」。**不要真的提交注册**，在线上创建账户要用户同意。
- 安装没注入的普通包：注册表单和以前一样，邀请码输入框是折叠的。

线上（部署后，要用户同意）：
- 用真实邀请码访问 `https://www.mime.monster/api/ownline/app/android.apk?invite=<真实邀请码>`，下载下来的文件要能通过 apksigner 验证，并且能读回邀请码。
- 用不存在的邀请码访问，要 302 跳到普通包。
- 用安卓手机的系统浏览器打开 `https://www.mime.monster/d/<真实邀请码>`：直接开始下载。在微信里打开：显示「在浏览器打开」的提示。在 iPhone 上打开：跳到网页注册。

## 6. 上线顺序（每一步都要用户点头）

1. **先发 App**（0.7.1 或 0.7.2）：线上提供的 APK 必须是能读邀请码的那一版，否则写进去也没人读。
2. **再部署后端**的下载接口。
3. **最后部署网站**的 `/d/CODE` 短链接和 `/get` 按钮改动。

在第 3 步上线之前，新版 App 分享出去的 `/d/CODE` 会落到网站首页，邀请码会通过 cookie 写进网页注册，不会报错，但不会自动下载。所以第 2、3 步要紧挨着做。

## 7. 边界

- **不提交、不推送、不建分支、不部署、不发布**，都要用户明确授权。
- **工作区里有别的会话没提交的改动，绝对不能回退、重排格式或覆盖**：analytics 相关文件、`module.ts`、`http-configuration.ts`、`environment.ts`、`packages/contracts/src/ownline.ts`、PinClode webhook 相关文件等。
  - `module.ts` 只允许加一行 controller 注册和一个 import。
  - `http-configuration.ts` 只在确实需要时加最少的配置。
  - 改之前先 `git diff` 看清楚别人改了什么。
- **不做数据库迁移**。只读 `ownline_referral_codes`，不新建表。
- 不改邀请绑定逻辑（`OwnlineReferrals.bind` 和注册拦截器）。
- 不加新的 npm 或 Flutter 依赖。签名块解析用 Node 自带的 `fs` / `Buffer`，Kotlin 用标准库。
- 不跑测试脚本（AGENTS.md）。

## 附录 A：已验证的原型（Python，仅供移植参考）

```python
import struct
ID_INVITE = 0x4F4C4956  # 'OLIV'
ID_PAD = 0x42726577     # apksigner 的对齐填充

def inject(src, dst, code):
    f = open(src, 'rb').read()
    e = f.rfind(b'PK\x05\x06')
    cd = struct.unpack('<I', f[e+16:e+20])[0]
    assert f[cd-16:cd] == b'APK Sig Block 42'
    size = struct.unpack('<Q', f[cd-24:cd-16])[0]
    start = cd - size - 8
    pairs, p = [], start + 8
    while p < cd - 24:
        n = struct.unpack('<Q', f[p:p+8])[0]
        pid = struct.unpack('<I', f[p+8:p+12])[0]
        pairs.append((pid, f[p+12:p+8+n])); p += 8 + n
    pairs = [(i, v) for i, v in pairs if i not in (ID_INVITE, ID_PAD)]
    pairs.append((ID_INVITE, ('invite=' + code).encode()))
    body = lambda ps: b''.join(struct.pack('<Q', len(v)+4) + struct.pack('<I', i) + v for i, v in ps)
    raw = len(body(pairs)) + 8 + 8 + 16
    pairs.append((ID_PAD, b'\0' * ((-(raw + 12)) % 4096)))
    b = body(pairs); sz = len(b) + 8 + 16
    block = struct.pack('<Q', sz) + b + struct.pack('<Q', sz) + b'APK Sig Block 42'
    delta = len(block) - (cd - start)
    eocd = bytearray(f[e:]); struct.pack_into('<I', eocd, 16, cd + delta)
    open(dst, 'wb').write(f[:start] + block + f[cd:e] + bytes(eocd))
```

原型的验证结果：0.7.0 的包写入 `8PJXX3H9` 后，`apksigner verify -v` 显示 v2 通过；Realme 上 `adb install -r` 成功；从安装后的 `base.apk` 能读回 `invite=8PJXX3H9`。

## 附录 B：执行范围（2026-11-24 补充）
- 执行者做第 2、3、4 节的代码，并完成第 5 节里的本地验收：`flutter analyze`、release 构建、Realme 真机安装；用附录 A 的原型往构建出的 APK 写入邀请码后安装，确认注册页自动带出邀请码；后端只做 `npm run build` / typecheck。
- **不发布、不上传、不部署**。0.7.2 的发布由主会话审核后执行。后端和网站的部署另行确认：`services/core` 和 `apps/ownline-web` 里有其他会话没提交的改动（统计分析、迁移 074 等），不能顺带上线。
- 新卡面相关文件（`lib/ui/paint/new_faces.dart`、`shaders/`、`number_card.dart`、`skins.dart`、`skin_sheet.dart`）不要动。
- 结束时在本文件末尾追加一段执行记录：改了哪些文件、验收结果和证据、没做完的事。

