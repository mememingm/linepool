# OwnLine 今日现场（OwnLine 会话的第一份读物）

> **更新：** 2026-11-16 · 局域网 `http://192.168.0.102:5198/` 已开放，本站账号登录的“访问地址未获服务授权”已修复：明确授权 LAN Origin/官方 host，LOCAL_SANDBOX=false，仅重启 API。浏览器验证已进入正常密码校验，外部 Origin 仍被拒绝；未使用用户凭据。057 已按用户授权应用 sandbox，历史 OW1 旧清单问题保留。
> **维护规则：** 每阶段覆盖改写本文；证据与授权追加在本 worktree 总文档 `lp-once-v41-master-plan.md` 第 10.3 节。LP `CURRENT.md` 是冻结快照，不改。

## 1. 依据与本轮责任

根 `AGENTS.md` → 本文 → `output/reports/ownline-migration-057-brief.md` 及 `ownline-agent-selfserve-plan.md`。本轮由 ownline-42084 执行 057；用户追加要求：验证只用已提交 HEAD + 本次 057，不带入其他 WIP；`db/ownline-seed.ts` 与 `scripts/itest/*` 由用户修改，必须先报告适配点。本轮记录 `RUN-20261113-ownline-42084-057`。

前端有独立 agent（ownline-26076）在实施。不得改写、提交其 `apps/ownline-web` WIP，也不得启停其 5198 服务或操纵其浏览器状态。父会话负责数据库、集成、检查与报告；子任务仅在各自副本实现分配的后端文件。

## 2. 阶段状态

| 阶段 | 状态 | 证据 |
| --- | --- | --- |
| O1 前端骨架 | 已验收 | 原 O1 报告与提交保留 |
| O2 站点与契约 | 已验收 | 原 O2 报告与提交保留 |
| O3 前端 mock | 已验收 | 原 O3 报告与提交保留；视觉优化另由前端 agent 负责 |
| O4 建库迁移 | 已验收 | `output/reports/ownline-o4-database-20261112.md`；RUN-20261112-ownline-46724-O4 |
| O5 交易/租约 | 已验收 | 41/41 集成通过；`output/reports/ownline-o5-commerce-20261113.md` |
| O6 收码/额度 | 已验收 | 收码、补投、叠加包 5 条回归 + HTTP 边界；`ownline-o6-messaging-20261113.md` |
| O7 进货/代理 | 已验收（mock） | `ownline-o7-stock-20261112.md`；真实 PC 进货协议**未实现** |
| O8 店铺 | 已验收（mock） | `ownline-o8-shops-20261112.md` |
| O9 联调总验收 | 通过（mock 全流程）+ 真实 PC 登录/同步已通 | 第 3 节；总报告 `ownline-final-20261113.md` |
| 057 自助店铺数据层 | 代码完成；sandbox 已应用（2026-11-16，用户授权），OW1 旧清单未适配 | 一次性库 52 项、40/41；`ownline_sandbox` 52 项，schema_migrations=52 |

## 3. 实际现场

### 3.1 前端 agent 的运行观察（ownline-26076）

- 用户仅要求启动 OwnLine 前后端，且不得影响多个 agent 的修改。后端 3030 已存在，复用 PID 14388；直连 `/api/health` 返回 HTTP 200，`status=ok`、`database=ok`、`mode=mock`，未重启 API/Worker。
- 5198 原无监听；本轮通过根目录 `npm exec --workspace @ownline/ui-react -- vite --host 127.0.0.1 --port 5198 --strictPort` 启动持久服务 `ownline-web-26076`，实际监听 PID 22300。未触发 predev、contracts 构建或前端构建。
- `http://127.0.0.1:5198/api/health` 返回同样的 HTTP 200 健康结果，前端至后端代理已通。
- 实页验证：首页（`http://127.0.0.1:5198/`）完整渲染 30 个可选号码、70 积分起、五个官方区号（Los Angeles/Miami/San Francisco/Austin/New York），浏览器 `errors()` 为空；页面内 `fetch('/api/health')` 返回 200，确认 5198→3030 代理与 `ownline_sandbox` 实际数据链路。
- 启动初期首页曾因并行 WIP 尚未创建的 `src/ownline/fx/fx.css` 触发 Vite 导入错误；该文件 10:47 由前端实施会话补齐后，页面恢复。本轮未改任何 `apps/ownline-web` 源码，未隐藏错误、未改用旧构建。
- 2026-11-13 追加：按用户要求为 `11@11.com`（U100018，LOCAL/ACTIVE）经 OwnLine 自身后台接口发放 200 积分，成功；29 秒后该用户 30 天租号订单 `OL2611130004` 扣 200 分，余额回 0，租约 ACTIVE 至 2026-12-13。流水 `COMPENSATION`、`admin_audit` 的 `OWNLINE_POINTS_GRANT` 均存在。详见 `RUN-20261113-ownline-26076-grant`。
- 2026-11-13 12:40 按用户要求重启 3030：旧 PID 39608 已停止；本会话启动的 `ownline-api-26076`（API 11620）在 12:40:50 因并行会话的新实例接管端口而退出（exit 1）。当前 3030 由 PID 25936（launcher 20088，同为 `ownline-real.env`）提供，直连与 5198 代理 health 均 200、`mode=real`。现场存在两个 Worker（20528 用 `ownline-app.env`、24180 用 `ownline-real.env`），违反“只允许一个 Worker”，本会话未处置，待用户决定。详见 `RUN-20261113-ownline-26076-restart`。
- 边界：除按指令重启 API 外，本轮未启停 Worker、前端或其他站点服务；未执行测试/迁移/seed。启动记录见 `RUN-20261113-ownline-26076-startup`。

### 3.2 后端集成与实页全流程（ownline-20648）

- 校验：OwnLine `test:integration` **41/41**；LP 回归 **44/44**；`typecheck:all`、`build:all` 退出 0；一次性 `_itest` 库全部删除。日志在忽略目录 `services/core/.local/ownline-*-20261113.log`。
- 实页全流程在**隔离前端副本** `O:/ownline-o9-e2e`（5199）对本地 API 3030 执行，未触碰前端 agent 的 5198 与其浏览器：
  未登录选号 → 去支付跳登录 → 注册后回到原确认页并锁号 10 分钟 → 余额 0 时支付提示“积分不足：还差 200 积分”且无订单 → 管理员加 500 分 → 支付 30 天生成 `OL2611130001` → 注入一条 mock 短信后买家详情页看到验证码、额度 100→99 → 续费 7 天（到期 12-13→12-20）→ 100 条叠加包 `APPLIED`、额度 99→199 → 积分明细全部中性文案、无“平台”。
- 抢号：买家 B 先锁同区号号码，买家 A 用真实 HTTP 再锁 → **409 `NUMBER_TAKEN`**，推荐同区号 0104/0105；对已租号码直达确认页正确显示“已下架或不存在”。
- 管理端：后台用户页加积分（两步确认）、总览、订单均实页可用；real 模式下 `POST /api/ownline/agent/stock-orders` 与 `GET /api/ownline/sms-packs` 返回 **404**（mock-only 模块未注册），符合预期。

### 3.3 真实 PC（用户 2026-11-13 明确要求切换）

- 配置只写在忽略文件 `services/core/.local/ownline-real.env`：`PC_MODE=real`、`PC_BASE_URL=http://120.55.75.51/pingcode`、`PC_APPLICATION_ID=ownline`、`PC_ISSUER` 同上、回调 `http://127.0.0.1:5198/api/pc/auth/callback`、`PC_NUMBER_REGION=us`，客户端密钥取自用户提供的 `miyao.txt`（未回显、未入库）。
- API 以该配置重启：`/api/health` → `mode=real`；`POST /api/pc/auth/start` 返回 `http://120.55.75.51/pingcode/app-login`，不再是本地 `/api/pc/mock/authorize`。
- 用户已在自己的 Chrome 完成真实登录。库内连接：`provider=pingcode`、`owner_kind=AGENT`、`application_id=ownline`、`issuer=http://120.55.75.51/pingcode`、`auth_status=ACTIVE`、1 个身份。
- 唯一 real Worker 已启动；首次同步 `last_synced_at=2026-11-13T03:11:04Z`，无 `pc_connection_issues`，**上游账号当前 0 个号码**（因此真实号码的买家流程尚无法执行）。
- 边界：真实登录、快照导入、收码投递走共享 PC 链路；**进货、额度、短信包只有 mock 实现**，real 模式不注册这三个接口。
- omp 托管浏览器访问外网被策略拦截（`ERR_BLOCKED_BY_CLIENT`），真实 PC 登录只能在用户自己的 Chrome 完成；relay 版本过旧，未使用。
- 2026-11-13 追加：PC 的 admin 账号（`application=ownline`、`subject=1`、显示名 `admin`）在平台原为 `USER/PINCLODE`，已被用户要求升为管理员。数据改为 `role=ADMIN` 并写 `admin_audit`（`OWNLINE_ADMIN_GRANT`）；`requireActiveAdmin` 取消 `auth_kind='LOCAL'` 限制，改为“ACTIVE + ADMIN 角色”，发放对象仍必须是 LOCAL。验证：`/api/admin/session` 200（role ADMIN、authKind PINCLODE）、后台总览/用户 200、写接口守卫放行（无效 id 返回 `NUMBER_NOT_FOUND` 而非 403）、管理员下单被拒 `SELF_SERVICE_ACCOUNT_REQUIRED`。提交 `5815e4c`。
- 注意：前端 `AgentShell` 对 `role=ADMIN` 显示“当前不是代理账号”，不进代理工作台；管理员入口是 `/admin`。该文件属前端 agent WIP，本会话未改。
- 2026-11-13 追加：xiaoming（真实 `subject=8`）登录后“号码库存”报 `NOT_FOUND`、显示 0 个号码。实际库里该连接已同步 **120 个号码**（3 ONLINE / 117 OFFLINE，74 个已过期），失败原因是 `GET /api/ownline/agent/numbers` 原本只在 mock 模式注册。已把只读库存查询拆为 `OwnlineAgentInventory`，real 模式同样注册；实测该接口 200、返回 120 条。进货仍为 404（依赖上游购买协议）。提交 `5d55aee`，集成 41/41。

### 3.4 057 当前验证与阻塞（ownline-42084）

- 新增 `services/core/db/migrations/057_ownline_shop_selfserve.sql`：自助开店、可售天数、店铺套餐/订单快照、上架、买家范围、代理积分归属、品牌资产与域名守卫。001–056 未改，未写 058。
- VerifyPrerequisites 核对主仓及全部 18 个 worktree：主仓最高 055，本 worktree 最高 056，057 无冲突；Migration057 独占编写 SQL，父会话统一验证。
- 主工作区业务 WIP 改动了店铺参数签名，首次 core typecheck 20 处报错；未修业务源码。最终验证使用 ovnfs 隔离副本的 HEAD `58db93b` 加唯一未跟踪源文件 057；contracts build、core typecheck 和 integration 自带完整构建通过。日志已保存到主工作区，临时副本 `O:/ownline-057-42084` 已移除。
- OwnLine `ITEST_SITE=ownline npm run test:integration`：创建 `ownline_itest_8e0e7967626e24ba_itest`，52 项迁移成功，40/41，最后成功 DROP。唯一失败：`services/core/scripts/itest/ownline-cases.ts:18–23` 的 OW1 将所有 `ownline_*` 表固定为 056 的 15 表，057 新增 7 表后不再相等。已通知用户；本会话没有修改夹具或 seed，也未减少用例。
- LP 默认 `npm run test:integration`：`linepool_itest_ac670f0b1128a6e8_itest` 成功应用 52 项迁移，实际 schema 对比 `unchanged`，44/44，最后成功 DROP。日志 `services/core/.local/lp-integration-057.log`；OwnLine 日志 `ownline-integration-057.log`；隔离编译日志 `ownline-contracts-057-isolated.log`、`ownline-core-typecheck-057-isolated.log`。
- 2026-11-13T11:44:12Z sandbox 只读预检：`127.0.0.1:5433/ownline_sandbox`、owner `ownline_owner`、site ownline、51 项至 056；1 个 ACTIVE 店、120 个关联号码、10 个用户、无代理 ACTIVE 店重复、30 天原价 200。区号 API 200：213 可用 2、747 可用 1。证据 `services/core/.local/ownline-057-before.json`。
- 只有 OwnLine 全部通过后才应用 sandbox；因此当前未执行 057，也没有迁移后的回填/接口对比结果。现有 API 3030、Worker、前端 5198 均保留。
- 本会话可执行验证与交接已收尾；“OwnLine 全部通过”和“sandbox 应用后核对”仍未完成，转入下述接续事项，不因自动待办提醒重复运行相同失败用例。恢复条件是用户负责的 OW1 适配进入已提交 HEAD。

## 4. 不变的产品与边界

- `SITE_ID=ownline`，`PRODUCT=NUMBER_LEASE`，订单 `product_type=OWNLINE`，`orders.shop_id` / `orders.lease_id` 必须 NULL，Cookie ownline_session，订单号 OL+YYMMDD+4 位流水。
- 锁号 10 分钟，每买家一把；保留 7 天；续费 `max(now,expiresAt)+days`；过保留期释放后待处理，30 天后管理员手动重新上架，绝不自动再卖。
- 短信按号码存，买家仅看自己已付款时间段，断档与上一任号主短信不可见；只收不发，能力/数据库/模块三层防线。
- 后端新代码在 `services/core/src/ownline`；契约 `packages/contracts/src/ownline.ts` 是唯一接口依据。LP/ONCE 专属模块不改，已有迁移不改，只新增 ownline 条件迁移。
- 不改 `D:/llinepool` 源码、不启停 LP/ONCE、不动 vendor/public/catalog/锁字节、不 push、不提交前端 agent 的代码。
- 真实 PC 只允许 OwnLine 专属应用 `ownline`；不得复用 LP 的 `linepool` 应用（P12 站点隔离）。

## 5. 下一步

优先完成 057：用户适配 OW1 并形成可用于 HEAD 验证的提交后，仅 HEAD + 057 重跑 OwnLine 集成；全部通过后应用已授权的 `127.0.0.1:5433/ownline_sandbox`，核对每 ACTIVE 店 30 天套餐、30/60/90 仅 30 开启、上架数、用户范围 NULL 及区号响应不变。禁止本会话改 seed/itest，禁止带入其他未提交业务改动。

0. 未做功能与接口的完整清单：`output/reports/ownline-remaining-20261113.md`（第 8 节为上线阻塞项 B1–B6；前端 mock API 已于 2026-11-13 删除；B4 部署件、F3 后端字段已完成，见报告第 9 节；mock 账号已下线、官方店铺位已空出，F1/F2/F7 已改，见第 11 节）（含上游需新增的 5 个 PC 接口、我方 5 个待注册路由、前端 8 项、数据/配置缺口与产品决策）。

1. 官方店铺连接仍是 0 个号码；xiaoming 的连接有 120 个但 117 个 OFFLINE、74 个已过期。需要在 PC 侧整理号码状态，并按清单第 5 节的产品决策确定官方店归属。
2. `OwnlinePcProvider` 的真实实现（进货、额度、top-up）尚未编写；补齐前 real 模式不提供代理进货与短信包。
3. 管理后台“重新上架”只在集成测试覆盖冷却期；页面路径未实页验证。
4. 前端 agent 完成视觉与交互后，用真实 PC 再走一遍代理端与店铺页。

## 6. 运行现场

- API（real）：`proc://ownline-api-lan-40296`，3030（2026-11-16 12:15 重启，launcher 29160 / Nest 34996，`ownline-real.env`）；原 `ownline-api-real` 已停止，由此实例加载 LAN 授权配置。
- Worker（real，唯一）：`proc://ownline-worker-real`，Nest PID 31604（2026-11-16 10:53 重启，`ownline-real.env`；现场单 Worker）。
- 隔离验收前端 `ownline-web-poll-20648`（5199）已在此前结束；当前使用前端 5198。
- 前端 5198 由 `ownline-web-35588`（Vite PID 14556）提供，未改前端代码。
- 启动命令（`services/core`，先清理冲突变量）：`CORE_ENV_FILE=.local/ownline-real.env node scripts/run-runtime.mjs api|worker ownline`。
- 2026-11-16 现场：旧 API/Worker/前端均已退出、5433 残留 pid 后停止；本会话重建 PG（PID 16832）并启动 API（launcher 18244 / Nest 17236）、单 Worker（Nest 31604）、前端（5198）。日志 `mode=real scope=agents`。
- 实际验证：3030 直连 `/api/health` 与 5198 代理 `/api/health` 均 HTTP 200，`status=ok/database=ok/mode=real`；`/api/ownline/{site,catalog/summary,catalog/areas}` 200；浏览器首页与 `/buy/us` 正常。
- 旧 `ownline-worker-20648`（mock）、`ownline-worker-real-20648`、`ownline-api-real5-20648` 均记录 exit 127；旧 mock Worker 已不在进程表，不恢复。保留日志不足以确定终止原因，不能仅凭 127 断言“监督外壳退出、应用未崩”。
- 再次收到旧服务失败通知时先核对实际监听与进程身份；保留其他会话的健康实例，只恢复缺失服务。保持一个 real Worker，不同时启用 mock Worker。
- 证据：总文档 `RUN-20261113-ownline-20648-runtime-check`。本次未构建/测试/迁移、未写业务数据、未改私有配置或其他站点。
- 局域网预览：`http://192.168.0.102:5198/`；服务 `proc://ownline-web-lan-40296`，launcher PID 592 / Vite PID 30048。根目录启动命令：`npm exec --workspace @ownline/ui-react -- vite --host 192.168.0.102 --port 5198 --strictPort`。与原 `127.0.0.1:5198`（PID 14556）并存，不接管其他会话服务；`/api` 代理到原 3030。
- LAN 验证：本机浏览器通过 LAN 地址打开首页和 `/buy/us`、无页面错误；当前公开库存为空。health/site/catalog summary/areas 均 HTTP 200、health `database=ok/mode=real`。已有匹配 Node TCP 的入站允许规则覆盖当前 WLAN/Public，未改系统防火墙；同事设备尚未实测。主机需开机联网，同事需同一局域网；IP 变化需重启此 LAN 服务并更新地址。记录 `RUN-20261116-ownline-40296-lan`，不据此宣布异机 PinClode 登录已验收。
- LAN 本站登录修复：私有 `ownline-real.env` 的 SELF_SERVICE_ORIGINS 明确保留 `http://127.0.0.1:5198` 并新增 `http://192.168.0.102:5198`，OWNLINE_OFFICIAL_HOSTS=`192.168.0.102`，LOCAL_SANDBOX=false（该模式原本要求所有访问地址只能 loopback）。WEB_ORIGIN 与 PC 回调仍保留原值，数据库目标仍为 ownline_sandbox；不修改业务源码或 OriginGuard。
- 生效验证：LAN/loopback 的登录空输入均 400 VALIDATION_ERROR，不受信任 Origin 仍 403 ORIGIN_REJECTED；真实浏览器 LAN 登录表单用不存在账号返回 401 INVALID_CREDENTIALS、显示正常密码错误。LAN health 200、database ok/mode real。仅重启 API，未启停 Worker/前端、未写业务数据；记录 `RUN-20261116-ownline-40296-lan-login`。用户刷新原页面后使用自己的凭据登录；异机 PinClode 回调尚未调整。
