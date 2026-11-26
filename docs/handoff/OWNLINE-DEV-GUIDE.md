# OwnLine 后续开发手册

> 写于 2026-11-13，对应提交 `e9f1884` 之后的现场。接手 OwnLine 开发前先读本文，再读 `OWNLINE-CURRENT.md`（运行现场），业务背景读 `BUSINESS-OVERVIEW.md`。
> 本文讲"做什么、怎么做、别碰什么"；运行进程、数据库操作记录不在这里，在 `OWNLINE-CURRENT.md` 和总文档第 10.3 节。

## 1. OwnLine 是什么

美国整号租用站（中文名"专属号"）。买家用积分租一个号码 7 天或 30 天，租期内这个号码收到的所有短信都归他。**只收不发**。

- 站点：`SITE_ID=ownline`，产品 `NUMBER_LEASE`，订单号 `OL` + 年月日 + 4 位流水。
- 代码：worktree `D:\ownline`，分支 `feature/ownline`。
- 前端 `apps/ownline-web`（端口 5198），后端共用 `services/core`（OwnLine API 端口 3030，worker 单独进程，同一时间只能有一个 worker）。
- 号码来自代理和官方店铺的 PinClode（PC）连接，通过快照同步进来。OwnLine 自己不买号、不写卡。

## 2. 三种角色和入口

| 角色 | 登录方式 | 入口 | 能做什么 |
| --- | --- | --- | --- |
| 买家 | 本站邮箱注册（`authKind=LOCAL`） | `/` `/buy` `/app/*` | 选号、锁号、积分租号、续租、看验证码、积分和订单、邀请好友 |
| 代理 | PinClode 登录（`authKind=PINCLODE`） | `/agent/*` | 看自己 PC 连接里的号码和短信、维护白标店铺；买号去 PC |
| 管理员 | `role=ADMIN`（本站或 PinClode 账号均可） | `/admin/*` | 总览、用户和加积分、号码和重新上架、订单、投递、店铺、PC 连接 |

白标店铺：`/s/:slug`，只展示、不下单。

### 买家 API 接入

买家在登录店铺的 `/app/api` 创建或撤销只读密钥。每个账号最多一把有效密钥，创建时显示完整值。服务端请求使用同一店铺域名，通过 `Authorization: Bearer <key>` 认证。轮换时先撤销旧密钥，再生成新密钥。

- `GET /api/ownline/v1/numbers` 返回本人在租号码的 `leaseId`、`number`、`expiresAt`。
- `GET /api/ownline/v1/numbers/:leaseId/events` 按接收时间从新到旧返回 `messageId`、`leaseId` 和 `receivedAt`。两个接口都支持 `limit` 和 `cursor`。下一页使用响应里的 `data.nextCursor`。
- 在 `/app/forwarding` 为 Webhook 选择收件事件模式。回调 JSON 的 `type` 为 `sms.received`，其余三个字段与查询接口一致。接收端使用 Webhook 自己的签名密钥，对原始 HTTP 正文字节计算 HMAC-SHA256，核对 `X-Signature`，然后按 `messageId` 去重。

启用买家 API 的数据库前置条件是 OwnLine 迁移 `068`。

## 3. 功能现状（2026-11-13）

| 功能 | 状态 | 说明 |
| --- | --- | --- |
| 公开选号、锁号 10 分钟、抢号提示 | ✅ | mock 全流程走通 |
| 积分租号（7 天 / 30 天） | ✅ | 价格在 `ownline_plans`，现为 70 / 200 积分 |
| 收件箱、验证码 | ✅ | 真实 PC 收码链路已通；买家只看自己租期内的短信 |
| 站内续租 | ✅（本站一侧） | ⚠️ 没有调用 PC 续号，见 §5 |
| 短信额度、叠加包 | 🟡 只有 mock | 真实模式下接口 404，等 PC 接口 |
| 买家工作台、邀请好友页面 | ✅ 页面 | 邀请返利后端没做，页面显示"即将开放"；约定见 `OWNLINE-REFERRAL-SPEC.md` |
| 代理：登录、号码同步、库存、看码 | ✅ 真实可用 | |
| 代理补货 | ✅ 跳转 PC | 侧栏"去 PC 买号"，打开 `VITE_OWNLINE_PC_URL`（默认 `https://pinclode.net/`） |
| 白标店铺 | 🟡 | 后端完成，页面没在真实数据上验收 |
| 管理后台 | ✅ | 重新上架页面没有实际走过 |
| 代理自定价 | ❌ | 已决定要做，未立项 |
| 支付 | ❌ | 暂时做不了，等待；积分只能由管理员加 |
| 官方店铺 | ⏸ 待定 | 位置已空出，不要擅自绑定任何连接 |

## 4. 已定的决策（不要再推翻）

| 日期 | 决策 |
| --- | --- |
| 11-12 | 用户把 OwnLine 的产品决定授权给 Claude；主任务单 `D:/工作文档/ownline/任务单/ownline-master-task.md`（P1–P16） |
| 11-13 | **不再做站内进货**：代理在 PC 买号，我们靠同步拿到。代理端只留跳转；管理端"进货单"页面和提醒已删除。后端 `stock.ts`、`stock-controller.ts` 只在 mock 下注册，保留不删 |
| 11-13 | 邀请返利按**好友消费比例**返积分（建议 10%），只给本站账号，返利不能提现 |
| 11-13 | 官方店铺归属**整个待定** |
| 11-13 | PC 接口文档和支付**只能等**，不要自己猜接口去实现 |
| 11-13 | 代理自定价：保留 `/api/pc/plans`，以后由代理在 OwnLine 自定价 |
| 一直 | 页面不出现"平台"二字；积分说明写"官方发放积分"；不出现任何发短信入口 |

## 5. 等上游的事（到了再做）

| 上游要提供 | 我们要做的 |
| --- | --- |
| **号码续期接口**（最关键） | 买家续租时调用 PC 给号码续期，失败要退积分。现在代码里没有任何 PC 续号调用 |
| `/api/app/v1/numbers` 填上 `expiresAt` | 无需改代码；现在大部分号码这个字段是空的 |
| 额度查询接口 | 实现 `OwnlinePcProvider.quota`，real 模式注册额度定时刷新 |
| 充值接口和充值状态 | 实现 `topUp`，real 模式注册 `/sms-packs` 两个接口和叠加包推进任务 |
| HTTPS 地址、生产回调登记 | 改部署配置 |
| 支付 | 另立项 |

真实 provider 的抽象在 `services/core/src/ownline/pc-provider.ts`，mock 实现在 `pc-mock.ts`，注册开关在 `module.ts` 的 `mockSandbox()`。

**另一个会话还没提交的改动（11-13）**：保留期 7 → 29 天；下单只要求号码在 PC 没过期，续租不再检查 PC 有效期；只卖 `ACTIVE` 号码。它的前提是"PC 会按我们的要求续号"，而这个接口还不存在。接手时先看 `git status`，确认这批改动是否已提交。

## 6. 代码地图

### 前端 `apps/ownline-web/src/ownline/`

| 位置 | 内容 |
| --- | --- |
| `routes.tsx` | 路由分发；顺带导入 `invite.ts`（读取 `?invite=` 写 Cookie） |
| `api.ts` | 全部接口调用，用 zod 校验；错误码的中文文案也在这里 |
| `session.ts`、`ui.tsx`、`ink.tsx`、`brand.ts` | 登录态、基础组件、水墨组件（印章 `Seal`）、品牌名 |
| `console/Shell.tsx`、`kit.tsx`、`console.css` | 三个工作台共用的外壳和组件（KPI、Panel、AlertList、Chips、Pager 等），类名前缀 `oc-` |
| `buyer/` | 买家工作台。`BuyerShell` 负责导航和数据轮询；`Overview`、`Numbers`、`Records`、`Invite` 是各页面；`parts.tsx` 放公共小件；样式在 `buyer.css`，类名前缀 `ob-` |
| `agent/AgentShell.tsx` | 代理工作台，所有页面都在这一个文件里；会导入 `buyer/buyer.css` 复用步骤卡样式 |
| `admin/AdminShell.tsx` | 管理后台，同样是单文件 |
| `public/` | 首页、选号、确认支付、结果页 |
| `shop/Showcase.tsx` | 白标店铺页 |
| `fx/` | 首页动效 |

### 后端 `services/core/src/ownline/`

`catalog`（在售目录）、`holds`（锁号）、`ordering`（下单和续租）、`leases`（租约）、`maintenance`（到期和释放）、`messaging-access`、`delivery`（收码投递）、`quota`、`shops`、`admin`、`agent-inventory`；`stock*` 只在 mock 下有用。契约是 `packages/contracts/src/ownline.ts`，它是接口的唯一依据。

迁移：OwnLine 从 `056_ownline_base.sql` 开始。新迁移要先查主仓和所有 worktree 里的最大编号再顺延；不改旧迁移，不填补 027 的空缺。

## 7. 开发与验证

- 安装、构建、类型检查都在**仓库根目录**跑：
  - `npx tsc -p apps/ownline-web --noEmit --noUnusedLocals`
  - `npm run ownline:web:build`
- 测试：只允许 `npm run test:integration`，且只能连本机名字以 `_itest` 结尾的一次性库（OwnLine 用 `ITEST_SITE=ownline`）。其他测试脚本都不许跑。
- 前端预览不要占用别人的端口：5198、5199、3030 属于其他会话。自己预览用别的端口，例如 `OWNLINE_API_TARGET=http://127.0.0.1:<假接口端口> npx vite --host 127.0.0.1 --port <端口> --strictPort`（在 `apps/ownline-web` 下运行），用完就停。
- 前端已经没有 mock 层了。要截图看效果，就在自己的临时目录里写一个只返回假数据的小 HTTP 服务，再让 Vite 代理过去。不要往项目里加 mock 文件。
- 截图检查三件事：宽屏、深色模式、390 宽的手机屏都不能横向溢出；页面上不能出现"平台"；空数据和接口 404 时不能显示红色报错。

## 8. 红线

- 不 push，不建分支，不改 Git 配置；没有用户明确同意不 commit。提交信息末尾加 `Co-Authored-By`。
- 多个会话会同时改这个 worktree。只 add 自己改的文件，不用 `git add -A`。别人改动混在同一个文件里时，只暂存自己那部分。
- 不改 `D:\llinepool`，不停止、不重启 LP 和 ONCE 的进程，也不停其他会话的进程。
- 不连接真实支付或 SIP，不加真实密钥。真实 PC 只能用 OwnLine 专属应用 `ownline`，不能用 LP 的。
- 不打印凭据、Cookie、token。号码在文档和日志里只写后 4 位。
- 不改 `src/vendor/**`、`public/**`、各个 upstream lock、`catalog/**` 的字节。
- 不提交 `output/**`、`.local/**`、`.env*`（`*.example` 除外）和截图。
- 建库、跑迁移、写库都要用户对具体目标单独授权。

## 9. 建议的下一步（不依赖上游）

1. 白标店铺页、重新上架页用真实数据各走一遍。
2. 设计代理自定价：报价从哪里来、价格版本怎么管、代理工作台加什么页面。先写方案，再动手。
3. 上游续期接口一到，优先接续租联动（§5 第一行）。
