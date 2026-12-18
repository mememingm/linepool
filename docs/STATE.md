# NoonPing（原 Duplex）当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-18 · 工作区：`D:\Projects\worktrees\ownline\duplex`（`feature/duplex`，唯一权威工作区）
> 规则：一条一行短句，只保留当前态；红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`。

## 1. 线上运行态
- **品牌 / 域名**：NoonPing · `https://noonping.com/` → `8.218.73.2`（与 OwnLine 同机隔离，`/srv/duplex/`、`SITE_ID=duplex`）
- **线上版本**：`/srv/duplex/releases/20261217-mms-media-fix`（入站彩信路径修复 + E.164 `+1` 归一化 + `TEAM_ASSIGN` 入站修复；回滚目标 `20261217-sender-e164-fix`）
- **服务与库**：`duplex-api`（`127.0.0.1:3060`）+ 单一 `duplex-worker`（`DuplexAutopilotWorker concurrency=6`）；`duplex_sandbox` 已迁移至 `095`（备份 `/srv/duplex/backups/duplex_sandbox-pre-095-20261216.sql.gz`）
- **能力与外部接入**：自营 5 档 `RECEIVE`→`SEND`→`MMS`→`MMS_VOICE`→`VOICE`（按号能力门控，`/admin/tiers` 调价）；正式 PinClode（`PC_APPLICATION_ID=noonping`，账号 38；SIP `sip.voxtether.com:5061`）；`@noonping_bot` 上线；AI `deepseek-flash`
- **Android OTA**：`0.7.32 (48)`（`mememingm/noonping-android` `bf0e52a`，含 B2B AI 接管条 + PJSIP 异步 DNS；回滚 `0.7.31 (47)`）

## 2. 本机代码态（`feature/duplex`，未 push）
- **C 端生态 Phase 1A–1C 已本地提交**：`duplex` `921da27`（迁移 `096`–`101`）+ `D:\roam-esim` `99e1b29`（MySQL 迁移 `V14`–`V17`）；线上库仍停在 `095`
- **C 端生态 Phase 2A + 2B 已实现并验通（未提交）**：`duplex` 新增迁移 `102`、`/team` 官方团队池/员工派发/SIP 吊销闸门（`PENDING_SIP_REVOKE`）/有限只读交接与防敏感码过滤/批量入云；`D:\roam-esim` 新增 `V18` 与批量托管接口；PG 18.6（`team` 3/3 + `hosting` 3/3 + `ownline` 零泄漏）与真实 MySQL 8.0（2/2）全过，两轮独立审查 `Important: 0`
- **待定稿**：`W4` AI `Agent Pass` 商业化由用户推进；`/agent` 保留自营供号与排障台，官方团队工作台落于 `/team`

## 3. 下一步 P0
1. 经用户确认后本地提交 Phase 2A + 2B，并按需规划 Phase 1–2 联合发版（MySQL `V14`–`V18` + PG `096`–`102`）
2. 设定 `/admin/tiers` 与 `/admin/official-pricing` 价格；核查 `recharge.ts` `DUPLEX_STRIPE_SERVICE_NAME` 合规文案
3. 验证 `/agent/autopilot` 与 OTA `0.7.32 (48)` 真机接管；推进 `W4` AI 商业化与视觉模型选型

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`（`W0`/`W2`/`W3`/`W5`/`W6`/`W7`/`W8` 已上线）
