# NoonPing（原 Duplex）当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-17 · 工作区：`D:\Projects\worktrees\ownline\duplex`（`feature/duplex`，**唯一权威工作区**；`D:\duplex` 为废弃残余）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **品牌 / 域名**：**NoonPing**（原 Duplex 已更名）· `https://noonping.com/` → `8.218.73.2`（与 OwnLine 同机全隔离，独立用户 `duplex`、`/srv/duplex/`、`SITE_ID=duplex`）
- **当前线上版本**：`/srv/duplex/releases/20261217-mms-media-fix`（修复入站彩信下载 `/pingcode/api/...` 路径前缀 502 + 北美无 `+` 来信号码 E.164 `+1` 归一化 + B2B `TEAM_ASSIGN` `LEFT JOIN orders` + MMS 去重 + AI 托管额度；回滚目标 `20261217-sender-e164-fix`）
- **服务与库**：`duplex-api`（`127.0.0.1:3060`）+ **单一** `duplex-worker`（已启 `DuplexAutopilotWorker concurrency=6`，支持拆 `PROCESS_ROLE=autopilot_worker`）；库 `duplex_sandbox` **已迁移至 `095`**（`095_duplex_ai_autopilot.sql` 新增 8 表 + `duplex_team_settings` 3 列 + `duplex_app` 授权；迁前备份 `/srv/duplex/backups/duplex_sandbox-pre-095-20261216.sql.gz`，340K）
- **5 档能力**：`RECEIVE`→`SEND`→`MMS`→`MMS_VOICE`→`VOICE`（仅 `VOICE` 可打 SIP 电话，降档自动吊销旧 SIP；C 端锁号/续费/下单已按每号上游 `pc_mms_supported` / `pc_voice_supported` 自动拦截不支持档位）；当前 5 档全 `$0` 可购，`/admin/tiers` 可调价
- **外部接入**：正式 PinClode（`PC_APPLICATION_ID=noonping`，账号 38 号池；新 SIP 域 `sip.voxtether.com:5061` DNS/TLS 已验通）；官方 Telegram 入口与 `@noonping_bot` 已上线；AI 副驾 `deepseek-flash`；视觉已配 `COPILOT_VISION_MODEL=gemini-3.5-flash-lite`（待决定合规视觉出口或 OpenAI 协议视觉模型）
- **Android App 与自动 CI**：线上 OTA **`0.7.32 (48)`**（`mememingm/noonping-android` `bf0e52a`，SHA-256 `de9d4b2c...301f`，含 B2B AI 托管接管条 + PJSIP 串行线程/异步 DNS 探针；回滚目标 `0.7.31 (47)`）

## 2. 本机代码态（`feature/duplex`，未 push 主仓库）
- **最新提交**：`273d2bc`（来信号码 E.164 `+1` 归一化）；此前 `a350cd5`（团队号入站 `LEFT JOIN` + MMS 去重 + AI 托管额度）
- **工作区状态**：NoonPing 线上/CI 已对齐 `20261217-mms-media-fix` 与 `0.7.32 (48)`（`http-provider.ts` 已同步本地修复，因含 USIMBox 并发改动暂未单独入库）
- **🧊 待定稿**：`W4` AI `Agent Pass` 商业化（由用户自行推进）；长期规划 `/agent` 为定位 B（现阶段纯 B2B 团队工作台，保留未来代理分销散户扩展位）

## 3. 下一步 P0
1. 在 `/admin/tiers` 与 `/admin/official-pricing` 设定 5 档及官方基础/保号最终价格；确定聚合支付通道落地策略
2. 验证 B2B `/agent/autopilot` 真实剧本/打粉/Telegram 告警及真机 OTA `0.7.32 (48)` 员工接管体验（可选在 `/etc/duplex/runtime.env` 补配 `COPILOT_FALLBACK_*` 备用模型）
3. 推进 `W4` AI 商业化定稿与开发；决定合规视觉出口或 OpenAI 协议视觉模型

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`（`W0`/`W2`/`W3`/`W5`/`W6`/`W7`/`W8` 已上线）
