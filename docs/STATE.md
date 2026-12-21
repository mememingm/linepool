# NoonPing（原 Duplex）当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-21 · 工作区：`D:\Projects\worktrees\ownline\duplex`（`feature/duplex`，唯一权威工作区）
> 规则：一条一行短句，只保留当前态；红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`。

## 1. 线上运行态
- **品牌 / 域名**：NoonPing · `https://noonping.com/` → `8.218.73.2`（与 OwnLine 同机隔离，`/srv/duplex/`、`SITE_ID=duplex`）
- **线上版本**：`/srv/duplex/releases/20261221-moebius-ui-v2`（NoonPing Web 莫比乌斯清线重构 v2：含登录态 `/app`、`/claim/usimbox` 扁平 ≤2 层渐进披露重构、去重按钮、单行移动 Tab 与 `/app/points` 莫比乌斯充值面板，桌面/移动登录态截图全验通；后端与库保持 `20261219-hosting-ux-v2` / 迁移 `103` 不变，零 DB 变更；回滚目标 `20261219-hosting-ux-v2`）
- **服务与库**：`duplex-api`（`127.0.0.1:3060`）+ 单一 `duplex-worker`（`DuplexAutopilotWorker concurrency=6`）；`duplex_sandbox` 已迁移至 `103`（备份 `/srv/duplex/backups/duplex_sandbox-pre-096-20261218.dump`，追加表 `duplex_app` 仅 `INSERT,SELECT`）
- **能力与外部接入**：自营 5 档 `RECEIVE`→`SEND`→`MMS`→`MMS_VOICE`→`VOICE`（按号能力门控，`/admin/tiers` 调价）；正式 PinClode（`PC_APPLICATION_ID=noonping`，账号 38；SIP `sip.voxtether.com:5061`）；`@noonping_bot` 上线；AI `deepseek-flash`
- **Android OTA**：`0.7.32 (48)`（`mememingm/noonping-android` `bf0e52a`，含 B2B AI 接管条 + PJSIP 异步 DNS；回滚 `0.7.31 (47)`）

## 2. 本机代码态（`feature/duplex`，已 push `origin`）
- **已提交并推送**：`921da27`（Phase 1A–1C）→ `61ba994`（Phase 2A–2B）→ `1641836`（Phase 3）；USIMBox（`D:\roam-esim` `main` `edb55d2`）已部署至 `8.218.205.69` `/opt/usimbox`（`roam_shop` 完成 `V14`–`V19`，已启用 `SHOP_HOSTING_ENABLED=true`，双向 64 位 HMAC 桥接公网验通）
- **待部署后端项**：12-19 后端代付/快同步与迁移 `104`/`105` 已随代码合入 `origin/feature/duplex`，尚未执行远端库迁移与后端服务发版，待单独授权推进

## 3. 下一步 P0
1. 用 1 张真实 USIMBox 测试卡跑通端到端真卡托管闭环（发起托管 → 认领扣 2U → PC 写卡交付 → 收发短信/加购彩信语音 → 退托管释放）
2. 设定 `/admin/tiers` 与 `/admin/official-pricing` 价格；核查 `recharge.ts` `DUPLEX_STRIPE_SERVICE_NAME` 合规文案；验证 OTA `0.7.32 (48)` 真机接管

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`（`W0`/`W2`/`W3`/`W5`/`W6`/`W7`/`W8` 已上线）
