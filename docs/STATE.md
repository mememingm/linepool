# NoonPing（原 Duplex）当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-16 · 工作区：`D:\Projects\worktrees\ownline\duplex`（`feature/duplex`，**唯一权威工作区**；`D:\duplex` 为废弃残余）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **品牌 / 域名**：**NoonPing**（原 Duplex 已更名）· `https://noonping.com/` → `8.218.73.2`（与 OwnLine 同机全隔离，独立用户 `duplex`、`/srv/duplex/`、`SITE_ID=duplex`）
- **当前线上版本**：`/srv/duplex/releases/20261216-pool-isolation`（修复跨账号冲突回滚 + 官方店铺同步即刻补货 + B2B 号池状态解耦不再误报不可用 + Admin/Agent「正常号池 / 上游异常」隔离分栏；回滚目标 `20261216-team-upstream-direct`）
- **服务与库**：`duplex-api`（`127.0.0.1:3060`）+ **单一** `duplex-worker`；库 `duplex_sandbox` **已迁移至 `094`**（含 `093` 授权 + `094` B2B 团队 4 表 + 4 并发索引全 `indisvalid=true`；迁前备份 `/srv/duplex/backups/pre-094-20261211.dump`，1.7M）
- **5 档能力**：`RECEIVE`→`SEND`→`MMS`→`MMS_VOICE`→`VOICE`（仅 `VOICE` 可打 SIP 电话，降档自动吊销旧 SIP；C 端锁号/续费/下单已按每号上游 `pc_mms_supported` / `pc_voice_supported` 自动拦截不支持档位）；当前 5 档全 `$0` 可购，`/admin/tiers` 可调价
- **外部接入**：正式 PinClode（`PC_APPLICATION_ID=noonping`，账号 38 号池；新 SIP 域 `sip.voxtether.com:5061` DNS/TLS 已验通）；官方 Telegram 入口与 `@noonping_bot` 已上线；AI 副驾 `deepseek-flash`；视觉已配 `COPILOT_VISION_MODEL=gemini-3.5-flash-lite`（待决定合规视觉出口或 OpenAI 协议视觉模型）
- **Android App 与自动 CI**：线上 OTA **`0.7.30 (46)`**（`mememingm/noonping-android` commit `9e0734c`）；本机 Flutter 已新增合规文案、草稿/语音页优化、C 端选号彩信标签与 `mmsOnly` 筛选，待 bump 版本并运行 `sync-noonping-ci.ps1` 发版

## 2. 本机代码态（`feature/duplex`，未 push 主仓库）
- **最新提交**：`9049f97`（正常号池/上游异常隔离 + 跨账号冲突修复 + 官方号池同步即刻补货）；此前 `0186e13` / `fac4b7d` / `32b462b`；一键同步 App 发版：`powershell -ExecutionPolicy Bypass -File apps/ownline_app/scripts/sync-noonping-ci.ps1`
- **工作区状态**：线上已对齐 `20261216-pool-isolation`（本地另留 `services/core/src/duplex/telegram-bot.ts` 未提交改动）
- **🧊 待定稿**：`W4` AI `Agent Pass` 商业化（由用户自行推进）；长期规划 `/agent` 为定位 B（现阶段纯 B2B 团队工作台，保留未来代理分销散户扩展位）

## 3. 下一步 P0
1. 在 `/admin/tiers` 与 `/admin/official-pricing` 设定 5 档及官方基础/保号最终价格；确定聚合支付通道落地策略
2. 适时 bump `pubspec.yaml` 版本并跑 `sync-noonping-ci.ps1` 发布新版 Android OTA（带上合规文案 + C 端选号彩信筛选）
3. 推进 `W4` AI 商业化定稿与开发；决定合规视觉出口或 OpenAI 协议视觉模型

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`（`W0`/`W2`/`W3`/`W5`/`W6`/`W7`/`W8` 已上线）
