# OwnLine 今日现场（OwnLine 会话的第一份读物）

> **更新：** 2026-11-16 16:30 · **sandbox 已改连正式 PinClode `https://pinclode.net/pingcode`，120 测试服废弃，prelive 停用。** 已经用户授权：备份后 DROP 并重建 `ownline_sandbox`，迁移 56 条到 062，不跑 seed，库现在是空的（无用户、无店、无号码）；转发等功能所在的提交 9e39249 已提交。3030 和唯一 Worker 都跑在 9e39249 的构建上，等用户在 Chrome 里用正式 PC 登录代理账号。详见 RUN-20261116-ownline-62-sandbox-prod-pc。
> **维护：** 本文只保存当前快照；历史、证据与授权以总计划第 10.3 节 RUN 为准。LP CURRENT.md 继续冻结。

## 1. 接续依据

根 AGENTS.md → 本文 → lp-once-v41-master-plan.md 第 8/9 节及 RUN-20261116-ownline-41040-forward-hold-plans。本轮任务单为 output/reports/ownline-forward-hold-plans-brief.md；交付报告为 output/reports/ownline-forward-hold-plans-20261116.md。

使用 ovnfs 隔离副本实施和统一验证后合入 D:/ownline，副本已移除。未提交、push、建分支；没有改受保护 vendor/public/上游锁。原自助开店和支付成果保留，其授权与证据见 RUN-20261116-ownline-30220-selfserve/payment。

## 2. 当前阶段

| 阶段 | 当前结果 | 证据 |
| --- | --- | --- |
| O1–O8、O9 Mock | 历史验收保留；真实 PC 进货/额度/top-up 仍待上游协议和专项任务 | 原 O4–O9 报告与 RUN |
| 057/自助开店后端 | Host、买家/钱包范围、开店、套餐、上架、域名、品牌保持；完整自助开店前端另有任务 | selfserve 报告；本轮集成用例继续通过 |
| 058/059 | 已应用 sandbox 的历史事实保留；本轮未改或重新执行 | 支付阶段台账 54 条，ownline-058-059-applied-30220.json |
| Payssion B1 | Mock 验收和代码保持，真实联调仍待授权 | payment 报告；OP1–OP12 本轮通过 |
| T1 转发 | 五渠道、验证、目标/记录页、隐私隔离、异步队列、重试限流完成；默认 mock | OWF1–OWF9 通过；061 待 sandbox 授权 |
| T2 保号 | 七天免费保留默认值、保号报价与幂等扣分、续租保留较晚期限、代理/管理定价与买家入口完成 | OWH1–OWH5 通过；062 待 sandbox 授权 |
| T3 长套餐 | 配置时长、有效期过滤、月价/优惠、库存提醒完成；没有开放 sandbox 长时长 | OWC2/OWH6 与双语 UI 检查 |
| T4 团队/API | 双语静态说明、侧栏入口和即将开放完成 | 浏览器截图；无后台能力 |

## 3. 已交付行为

- 转发仅对本人已付款时段的 DELIVERED 短信入队，NO_LEASE、保号期和前号主消息不转发；最多五个已验证目标，可选全部号码或指定租约，默认 CODE_ONLY。转发入队故障通过 savepoint 隔离，不影响收码。
- Worker 异步投递，最多五次尝试、连续二十次失败暂停；每目标每小时最多六十次，超额合并通知并在重试中保留计数。真实模式缺配置拒绝启动；webhook 限制地址/协议、签名、超时且不跟随跳转。真实外部渠道未连接。
- 保号只延长 hold_until，不增加已付时段；ACTIVE/未到期 HELD 可买，RELEASED 不可买；版本报价、积分预扣/捕获、幂等、上限和只追加快照完整。快照直接读取数据库时间以保留微秒精度；续租取 GREATEST，已有较晚保留期不缩短。
- 默认 OWNLINE_HOLD_DAYS=7、OWNLINE_HOLD_MAX_DAYS=365，只影响新计算；已有 hold_until 不回填。默认保号三十天六十积分、九十天一百五十积分；新增长套餐默认价 90/180/365 天为 540/1020/1920，时长开关仍由管理员控制。
- 新租按资源有效期过滤和校验时长，续租保持原有上游有效期规则；代理定价、每三十天价格/高价提醒和库存提示，以及买家购买/续租优惠展示完成。代理店页面沿用店铺品牌。

## 4. 验证事实

- 根 npm run typecheck:all、npm run build:all 退出 0；OwnLine 前端独立 tsc --noEmit、ownline:web:build 退出 0。最终后端修复由 integration 前置 contracts/core build 再次编译。
- 最终 OwnLine 75/75、LP 44/44，OwnLine conditional migration schema comparison=unchanged；每库应用 56 条迁移。日志在 services/core/.local/ownline-forward-hold-{types,build,webtypes,webbuild,ownline,linepool}-41040.log。
- 最终 ownline_itest_b2ff67026a1d7b1f_itest、linepool_itest_144fb818ee0f2609_itest 及两轮失败库均由 runner DROP。首轮 67/75、第二轮 74/75 的日志保留为 first/second；未削减断言或放宽守卫。
- 独立 5201 浏览器预览使用拦截夹具覆盖转发/保号/长套餐、管理/代理入口、双语、390px 和白标；十三张截图在 output/playwright/*41040.png。该浏览器、预览、临时脚本和 ovnfs 副本已清理，日志和截图保留。
- 前次 sandbox 的 058/059、支付实页和原始数据核对见 payment 报告；本轮未连接 sandbox/prelive，不将一次性库结果表述为现有运行实例已生效。

## 5. 下一步

1. ✅ 061/062 已随重建执行（RUN-20261116-ownline-62-sandbox-prod-pc）。下一步：用户在 Chrome 里用正式 PC 登录代理账号，核对首次同步结果；设管理员、加积分、锁号、租号等**写操作要逐步取得用户同意**，因为现在碰的是真实号码和真实短信。保号套餐按用户决定默认开放。
2. T3.5 的 sandbox 90/180/365 开放和正式价格仍待专项授权；当前没有代替用户开放。
3. 真实 Telegram/SMTP/webhook 需对具体目标另授权；保持 OWNLINE_FORWARD_MODE=mock。Payssion 的正式汇率/档位、pm_id、公网通知/返回地址及真实联调仍按支付任务另行决定。
4. 自助开店完整前端、真实 PC 进货/额度/top-up 与原空目录/连接状态问题按各自任务接续；prelive 仍按 RUN-20261116-ownline-39352-prelive，不擅自启动其服务或迁移数据。

## 6. 运行现场

- PG：`D:/postgresql/bin/pg_ctl.exe -D D:/llinepool/services/core/.local/postgres -l D:/llinepool/services/core/.local/postgres-20261116.log -w start`，当前 PID 12592。2026-11-16 曾发现它已经停止。
- API 3030：launcher 42756 / Nest 6084；Worker（唯一）：launcher 45560 / Nest 17452（16:33 换成正式服新建的 ownline 应用密钥后重启，密钥来自用户的 key.txt 单行，未输出；日志后缀 20261116b）。两者都以 Start-Process 隐藏窗口启动，启动前清掉了 shell 里会冲突的环境变量。日志在 `services/core/.local/ownline-{api,worker}-prodpc-20261116{,.err}.log`。
- 5198 前端：loopback 14556、LAN 192.168.0.102 30048，未重启。health 三处都是 200（mode=real），`/api/pc/auth/start` 指向 pinclode.net。
- env `ownline-real.env` 现在指向正式服，密钥取自用户指定的 key.txt 第 2 行，未输出。`PAYMENT_MODE=mock`、`OWNLINE_FORWARD_MODE=mock`，`OWNLINE_DELIVERY_SINCE=2026-11-16T00:00:00Z`。旧 120 配置和库的备份在 `services/core/.local/backup/`。
- prelive 3040/5208/Worker 已全部停止；`D:\ownline-prelive` 和 `ownline_prelive` 库保留，删不删由用户决定。
- 风险：5198 开放在局域网，局域网里的人能看到真实验证码。
- 前次 LAN Origin、官方 host、LOCAL_SANDBOX=false 配置保留；只允许一个 Worker。常规入口为 services/core 下 CORE_ENV_FILE=.local/ownline-real.env node scripts/run-runtime.mjs api|worker ownline；具体重载须先核对身份和取得授权，凭据不输出。

## 7. 保持的边界

OwnLine 独立站点、数据库、Cookie 和 PC 应用，只收不发。订单 product_type=OWNLINE、orders.shop_id/lease_id 保持 NULL；保号事实在 ownline_order_hold_plans，正常续租从 max(now,expiresAt) 起算。平台不代收代理销售款，代理店没有 Payssion 充值入口。

001–059 不改，060 留给 Duplex 追平；061/062 已交付且仅在 OwnLine/Duplex 家族执行，尚未应用 sandbox。后续迁移编号先核对所有相关 worktree；不得复用旧目标授权，不连真实外部目标、不提交/push，除非用户明确授权。
