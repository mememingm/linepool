# NoonPing（原 Duplex）当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-11 · 工作区：`D:\Projects\worktrees\ownline\duplex`（`feature/duplex`，**唯一权威工作区**；`D:\duplex` 为废弃残余）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **品牌 / 域名**：**NoonPing**（原 Duplex 已更名）· `https://noonping.com/` → `8.218.73.2`（与 OwnLine 同机全隔离，独立用户 `duplex`、`/srv/duplex/`、`SITE_ID=duplex`）
- **当前线上版本**：`/srv/duplex/releases/20261211-fix-admin-overview`（`44cbe47` + 热修 `admin.ts` 总览 `dispute_rows` SQL `42P01`；Web bundle `index-Cplt0JhP.js` / `index-S73xPnVE.css` / `AdminShell-BN6lwxeO.js` / `AgentShell-Df3yvivf.js` / `DuplexAdmin-BfghJrIV.js`；回滚目标 `20261211-p012-team-scale`）
- **服务与库**：`duplex-api`（`127.0.0.1:3060`）+ **单一** `duplex-worker`；库 `duplex_sandbox` **已迁移至 `094`**（已施 `093` 授权 + `094` B2B 团队工作区 4 表 + 非事务 `20261211_duplex_scale_indexes.sql` 4 并发索引全 `indisvalid=true`；迁前备份 `/srv/duplex/backups/pre-094-20261211.dump`，1.7M）
- **5 档能力**：`RECEIVE`→`SEND`→`MMS`→`MMS_VOICE`→`VOICE`（仅 `VOICE` 可打 SIP 电话，降档自动吊销旧 SIP）；当前 5 档全 `$0` 可购，`/admin/tiers` 可调价
- **外部接入**：正式 PinClode（`PC_APPLICATION_ID=noonping`，账号 38 号池；新 SIP 域 `sip.voxtether.com:5061` DNS/TLS 证书已验通）；AI 副驾 `deepseek-flash`；视觉已配 `COPILOT_VISION_MODEL=gemini-3.5-flash-lite`（待决定合规视觉出口或 OpenAI 协议视觉模型）
- **Android App 与自动 CI**：已推送 **`0.7.30 (46)`**（`mememingm/noonping-android` commit `9e0734c`，GitHub Actions 自动构建签名并发布非强制 OTA；含 120Hz 滑动分段切换优化、AI 群回复、云端锁屏队列、高意向线索独立标签页与多媒体群发）

## 2. 本机代码态（`feature/duplex`，未 push 主仓库）
- **最新提交**：`44cbe47`（Phase 0/1/2 全量加固 + B2B 团队工作区 `093`/`094` + 规模索引，已上线）；此前 `5b98bd8` / `142f07b`（App `0.7.30+46`）；一键同步发版：`powershell -ExecutionPolicy Bypass -File apps/ownline_app/scripts/sync-noonping-ci.ps1`
- **本机未提交**：`services/core/src/ownline/admin.ts`（总览 `dispute_rows` `CROSS JOIN bounds b` 顺序修复，已热发上线，未 commit）+ `apps/ownline_app/**`（13 个文件：B2B 团队工作区 Android 员工模式 + 审阅修复，待 Step B 独立提测发布）
- **🧊 待定稿**：`W4` AI `Agent Pass` 商业化（由用户自行推进）

## 3. 下一步 P0
1. 在 `/admin/tiers` 与 `/admin/official-pricing` 设定 5 档及官方基础/保号最终价格
2. 推进 `W4` AI 商业化定稿与开发；决定合规视觉出口或 OpenAI 协议视觉模型

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`（`W0`/`W2`/`W3`/`W5`/`W6`/`W7`/`W8` 已上线）
