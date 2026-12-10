# NoonPing（原 Duplex）当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-10 · 工作区：`D:\Projects\worktrees\ownline\duplex`（`feature/duplex`，**唯一权威工作区**；`D:\duplex` 为废弃残余）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **品牌 / 域名**：**NoonPing**（原 Duplex 已更名）· `https://noonping.com/` → `8.218.73.2`（与 OwnLine 同机全隔离，独立用户 `duplex`、`/srv/duplex/`、`SITE_ID=duplex`）
- **当前线上版本**：`/srv/duplex/releases/20261210-bulk-reply-jobs`（commit `ba78448`；含 `POST /copilot/batch-reply` 并发千人千面群回复、`batch-jobs` 云端锁屏后台发送队列与 `DuplexBatchJobWorker`、`/threads?limit=1000` 及 >365 天号码回落固定套餐；回滚目标 `20261210-term-fallback-0728`）
- **服务与库**：`duplex-api`（`127.0.0.1:3060`）+ **单一** `duplex-worker`；库 `duplex_sandbox` **已迁移至 `092`**（新增 `duplex_batch_jobs` / `duplex_batch_job_items`；迁前备份 `/srv/duplex/backups/pre-092-20261210.dump`，996K）
- **5 档能力**：`RECEIVE`→`SEND`→`MMS`→`MMS_VOICE`→`VOICE`（仅 `VOICE` 可打 SIP 电话，降档自动吊销旧 SIP）；当前 5 档全 `$0` 可购，`/admin/tiers` 可调价
- **外部接入**：正式 PinClode（`PC_APPLICATION_ID=noonping`，账号 38 号池；新 SIP 域 `sip.voxtether.com:5061` DNS/TLS 证书已验通）；AI 副驾 `deepseek-flash`；视觉已配 `COPILOT_VISION_MODEL=gemini-3.5-flash-lite`（待决定合规视觉出口或 OpenAI 协议视觉模型）
- **Android App 与自动 CI**：已推送 **`0.7.29 (45)`**（`mememingm/noonping-android` commit `f3dd0ce`，GitHub Actions 自动构建签名并发布非强制 OTA；含 AI 群回复、云端锁屏队列、高意向线索独立标签页与自动排优、低意向自动排除、以及图片优先 + 现场录音/音频/视频群发附件）

## 2. 本机代码态（`feature/duplex`，未 push 主仓库）
- **最新提交**：`ba78448`（迁移 `092` + `batch-reply` + `DuplexBatchJobWorker` + App `0.7.29+45`，后端已上线、App 已推 CI）；一键同步发版：`powershell -ExecutionPolicy Bypass -File apps/ownline_app/scripts/sync-noonping-ci.ps1`
- **🧊 待定稿**：`W4` AI `Agent Pass` 商业化（由用户自行推进）

## 3. 下一步 P0
1. 在 `/admin/tiers` 与 `/admin/official-pricing` 设定 5 档及官方基础/保号最终价格
2. 推进 `W4` AI 商业化定稿与开发；决定合规视觉出口或 OpenAI 协议视觉模型

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`（`W0`/`W2`/`W3`/`W5`/`W6`/`W7`/`W8` 已上线）
