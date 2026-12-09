# NoonPing 第二轮代码审阅报告

审阅基线为 NoonPing（原 Duplex）权威工作区 `feature/duplex`，`HEAD` 为 `f2efba2`，包含审阅时的未提交改动。范围覆盖 Android 内置通话与听写、SIP 后端、短信与彩信收发、AI 副驾、Web 后台和相关数据库迁移。

本报告依据本地源码、迁移和锁定版本的 `sip_ua` 依赖。审阅期间未运行测试、操作数据库或连接线上服务。结论描述代码在所列条件下的行为，生产版本的实际影响范围尚未核实。

## 本轮新发现

### P1 · 线路切换后可能从旧号码拨出

`DxVoiceEngine.connect()` 在拉取凭证前就记录目标线路。不同线路可以并发执行。若旧线路的凭证请求晚于新线路返回，旧请求仍会用自己的凭证重启共享 SIP 客户端，界面记录的线路 ID 却仍指向新线路。下一次拨号可能复用旧线路的注册，让对端看到错误的主叫号码。 [线路切换](../apps/ownline_app/lib/duplex/store.dart#L1094) · [SIP 注册与复用](../apps/ownline_app/lib/duplex/voice_engine.dart#L72)

### P1 · 点挂断后仍可能拨出，已结束来电可能显示接通

外呼界面在麦克风初始化完成前就进入拨号状态并提供挂断操作。此时 SIP 呼叫可能尚未创建，挂断只结束界面状态。麦克风初始化返回后，原任务仍可发出呼叫。接听流程也会在等待权限和音频初始化后继续使用先前捕获的呼叫。如果对方已经挂断，App 仍可能打开麦克风、尝试接听并启动计时。 [外呼](../apps/ownline_app/lib/duplex/voice_engine.dart#L210) · [接听与挂断](../apps/ownline_app/lib/duplex/voice_engine.dart#L246) · [界面挂断入口](../apps/ownline_app/lib/duplex/call_screen.dart#L490)

### P1 · 运营商鉴权失败会清除买家的登录

App 会为当前线路自动请求 SIP 凭证。语音后端把 PinClode 返回的 HTTP `401` 传给 App，通用请求层按买家会话过期处理。只要该 `401` 到达客户端，App 就会清除本地会话、停止轮询并回到登录界面，原本仍有效的买家登录也会中断。 [语音错误映射](../services/core/src/duplex/voice.ts#L127) · [自动注册](../apps/ownline_app/lib/duplex/shell_screen.dart#L45) · [客户端 401 处理](../apps/ownline_app/lib/duplex/dx_api.dart#L693) · [会话清理](../apps/ownline_app/lib/duplex/store.dart#L317)

### P2 · 轮换 SIP 密码后内置通话仍使用旧凭证

语音页拿到轮换后的凭证并传给 `connect()`。同一线路已经注册时，`connect()` 会提前返回，跳过新凭证和重新注册。扫码配网导出已更新，内置客户端则可能在下次 SIP 鉴权时失败。 [轮换调用](../apps/ownline_app/lib/duplex/voice_screen.dart#L65) · [注册复用](../apps/ownline_app/lib/duplex/voice_engine.dart#L72)

### P2 · 双向激活漏斗可能虚增转化

出站阶段统计已入队的记录，发送失败也会计入。回复阶段接受同一账号在统计期内收到的任意已投递入站消息，还接受 `first_sms` 和 `code_arrive` 事件。统计没有要求回复发生在发送之后，也没有将回复与同一租约和联系人关联。页面再用各阶段的独立总量计算全链路转化和流失率。 [漏斗 SQL](../services/core/src/ownline/analytics-app-report.ts#L139) · [转化展示](../apps/ownline-web/src/ownline/admin/AdminAppAnalytics.tsx#L110)

### P2 · 对账筛选可能漏掉其他页的拒付和退款

API 分页返回充值记录，每页 30 条。渠道和「仅待处理」筛选只作用于浏览器当前拿到的一页，分页总数仍按未应用这两项筛选的记录计算。当前页没有匹配项时，界面会显示「没有符合条件的充值记录」，即使后续页面有符合条件的争议或退款。 [分页请求与本地筛选](../apps/ownline-web/src/ownline/admin/AdminRecharges.tsx#L45) · [空态](../apps/ownline-web/src/ownline/admin/AdminRecharges.tsx#L126)

### P2 · 发信日志自动刷新会丢掉已加载记录

`/agent` 与 `/admin` 的发信日志每 15 秒刷新首屏，成功后都会清空通过「加载更多」拿到的记录并重置游标。如果旧翻页请求在更改筛选后才返回，它还可能把旧查询的记录追加进新列表。 [供号排障台](../apps/ownline-web/src/ownline/agent/AgentShell.tsx#L756) · [管理后台](../apps/ownline-web/src/ownline/admin/DuplexAdmin.tsx#L98)

## 上轮问题复核

| 优先级 | 本轮状态 | 代码证据 |
| --- | --- | --- |
| P1 | **入站彩信仍无法走通。** 两条回调都查询 `phone_numbers.external_number_id`，上游号码 ID 实际存于绑定表。即使修正查询，回调仍缺少投递外键要求的 `provider_message_receipts` 记录。投递失败可被捕获，随后 webhook 事件仍可能提交并确认接收，重复推送会被去重，短信轮询也无法补拉 MMS。 | [回调处理](../services/core/src/ownline/pc-webhooks.ts#L276) · [现有绑定查询](../services/core/src/pc/worker.ts#L354) · [投递外键](../services/core/db/migrations/060_duplex_lease_family_base.sql#L207) · [恢复查询](../services/core/src/ownline/delivery.ts#L234) |
| P1 | **Android 回短信仍可能从另一条租用线路发出。** 会话页持有原联系人，发送时取全局当前线路。原号码过了保留期被移除后，当前线路可回退到另一个号码。 | [租约刷新](../apps/ownline_app/lib/duplex/store.dart#L471) · [发送参数](../apps/ownline_app/lib/duplex/store.dart#L825) |
| P1 | **AI 仍默认开启并随普通聊天触发。** 无已保存偏好时，打开含入站消息的会话即可触发摘要。真实模型请求包含对端号码和最多 15 条通过过滤的正文。隐私页承诺由用户主动点击或开启。 | [默认设置](../apps/ownline_app/lib/duplex/store.dart#L1025) · [聊天触发](../apps/ownline_app/lib/duplex/chat_screen.dart#L55) · [模型请求](../services/core/src/duplex/copilot/service.ts#L81) · [隐私条款](../apps/ownline-web/src/ownline/public/NoonPingLegal.tsx#L347) |
| P1 | **发送结果未知仍可能显示「没有发出」。** 上游可能已收单。若响应丢失后发送资格发生变化，Worker 可把尝试次数不足三次的记录改为 `FAILED / NOT_SENDABLE`，操作员可能据此重复发送。 | [Worker 状态转换](../services/core/src/duplex/outbound.ts#L424) · [状态文案](../apps/ownline-web/src/ownline/admin/DuplexAdmin.tsx#L24) |
| P1 | **语音查询已修正，SIP 到期回收仍缺可靠重试。** 语音接口已移除错误字段引用。到期和释放触发的吊销仍可能因无可用令牌或上游失败而跳过。重新上架流程未检查吊销结果。 | [语音查询](../services/core/src/duplex/voice.ts#L153) · [吊销](../services/core/src/duplex/voice.ts#L377) · [维护任务](../services/core/src/ownline/maintenance.ts#L45) · [重新上架](../services/core/src/ownline/admin.ts#L318) |
| P2 | **出站队列仍有资格检查缺口。** `STOP` 只在入队时检查。Worker 先检查连接令牌，断连期间旧消息可继续排队，若发信开关先恢复，仍符合条件的旧消息可在连接恢复后发送。 | [入队检查](../services/core/src/duplex/outbound.ts#L132) · [Worker 提交顺序](../services/core/src/duplex/outbound.ts#L415) |
| P2 | **Android 仍用 SMS 接口重试失败的 MMS。** 带文字的彩信可能只重发文字，纯图片彩信会在短信正文校验处失败。 | [重试入口](../apps/ownline_app/lib/duplex/line_workspace_screen.dart#L104) · [重试实现](../apps/ownline_app/lib/duplex/store.dart#L889) |
| P2 | **Web 后台仍会丢失认证错误或保留旧筛选。** PinClode 回调失败返回 `/agent?authError=…`，落地页只显示发起认证时报的错。已打开用户列表时，全局搜索更新 URL，列表仍可能使用原筛选。 | [认证回调](../services/core/src/pc/authorization.ts#L208) · [落地页](../apps/ownline-web/src/ownline/agent/AgentShell.tsx#L921) · [用户筛选](../apps/ownline-web/src/ownline/admin/AdminShell.tsx#L227) |
