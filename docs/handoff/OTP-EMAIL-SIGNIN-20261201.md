# /otp 免登录改为邮箱验证码登录（2026-12-01，已部署，源码未提交）

用户决定：去掉免登录访客，改成在 /otp 页内用「邮箱 + 6 位验证码」登录或开户，密码以后再设（走忘记密码）。

## 改动
- `registration-email.ts`：验证码区分用途 `register` / `signin`（key 分开）；`signin` 不拒已注册邮箱，拒 `@guest.ownline.invalid`；邮件标题/正文按用途区分。没配 SMTP 时 `signin` 的 check 直接 404，不存在无验证的退路。
- `authentication.ts`：新增 `emailSignIn()`：同店铺范围内已有 LOCAL USER（非代理）直接发会话；新邮箱走 `register()` 建正式账号，密码为随机 32 字节（没人知道）。管理员、代理、PinClode 账号返回 403 `PASSWORD_LOGIN_REQUIRED`。`getSession` 排除 `@guest.ownline.invalid`，旧访客会话全站视为未登录（堵住访客领试用号、进后台）。
- `controllers.ts`：`POST /api/auth/email-signin/code`（5 次/分）、`POST /api/auth/email-signin`（10 次/分），仅 SMTP 已配置（即 OwnLine）时可用。
- `campaign-controller.ts`：signals 拦截器加 `/api/auth/email-signin`，邀请风控能看到这类登录。
- `ownline/otp-checkout.ts`：不再建访客账号，也不再发 Cookie；未登录返回 401。迁移 080 的表保留。
- 契约 `emailSignInCodeInputSchema` / `emailSignInInputSchema`。
- 网页 `OtpLanding.tsx`：未登录时点「支付」弹出「用邮箱继续」（发码、60 秒倒计时重发、填码），登录后自动接着付款；需要密码的账号提示去 /login；没配 SMTP（404）时跳 /login。文案「不用注册」改为「邮箱验证即可下单」。`api.ts` 加 `emailSignInCode` / `emailSignIn`；`otp.css` 加按钮行样式。
- itest：`ownline-test-server.ts` 返回 `app`；`ownline-otp-cases.ts` 原 OTP9 换成 OTP11–13（匿名 401 且不发 Cookie；旧访客会话 /auth/me 和试用都是 401；邮箱码开户→付款→超时退款→再次登录是同一账号、余额还在、可用余额再买；错码拒绝；管理员邮箱拒绝；访客域名拒绝）。邮件在测试里用内存 transporter 截获。

## 验证
- services/core `tsc --noEmit` 通过，ownline-web `tsc --noEmit` 通过（Hark 远程会话无法穿过 node_modules 的 junction，用临时 tsconfig paths 指向 packages/contracts/dist 跑的，已删除）。
- 用户已做业务测试。发布阶段未重跑集成测试；API 构建、Web 构建、Web 类型检查与公网发布核验通过。

## 上线注意
- 不需要新迁移。
- 旧访客验证一个未注册的邮箱后，沿用原账号 ID，保留订单和余额，并换发正式会话。旧会话失效且已付款的用户请提供原付款记录给官网 Telegram 客服。
- 依赖线上 SMTP 已配置（注册验证码已在用）。
- 线上 `20261201-otp-email-signin`，回滚至 `20261130-web-support` 并重启 API、Worker。切换时旧访客余额和冻结均为 0，仍有 1 笔未到账付款，保留原记录。详见 [腾讯云交接](OWNLINE-TENCENT-HANDOFF.md#一次性接码邮箱验证上线2026-12-01)。
