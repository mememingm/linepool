# NoonPing（原 Duplex）当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-10 · 工作区：`D:\Projects\worktrees\ownline\duplex`（`feature/duplex`，**唯一权威工作区**；`D:\duplex` 为废弃残余）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **品牌 / 域名**：**NoonPing**（原 Duplex 已更名）· `https://noonping.com/` → `8.218.73.2`（与 OwnLine 同机全隔离，独立用户 `duplex`、`/srv/duplex/`、`SITE_ID=duplex`）
- **当前线上版本**：`/srv/duplex/releases/20261210-mms-audio-mime`（基于 `20261209-listing-fix` 补齐 `duplexMmsUploadInputSchema` 的 `audio/mp4` / `audio/ogg` / `audio/wav` / `image/jpg` 白名单，解决 `.m4a` 语音彩信上传 400；回滚目标 `20261209-listing-fix`）
- **服务与库**：`duplex-api`（`127.0.0.1:3060`）+ **单一** `duplex-worker`；库 `duplex_sandbox` **已迁移至 `087`**（迁前备份 `/srv/duplex/backups/pre-087-20261209.dump`）
- **5 档能力**：`RECEIVE`→`SEND`→`MMS`→`MMS_VOICE`→`VOICE`（仅 `VOICE` 可打 SIP 电话，降档自动吊销旧 SIP）；当前 5 档全 `$0` 可购，`/admin/tiers` 可调价
- **外部接入**：正式 PinClode（`PC_APPLICATION_ID=noonping`，账号 38 号池；新 SIP 域 `sip.voxtether.com:5061` DNS/TLS 证书已验通，后端与 App 全动态透传零硬编码）；AI 副驾 `deepseek-flash`；视觉已配 `COPILOT_VISION_MODEL=gemini-3.5-flash-lite`（后端兼容 `COPILOT_VISION_PROTOCOL=gemini|openai`，因 `8.218.73.2` 香港 IP 受 Google 地区限制，待决定合规视觉出口或 OpenAI 协议视觉模型）
- **Android App 与自动 CI**：线上 OTA 已升级至 **`0.7.27 (43)`**（`mememingm/noonping-android` commit `c99cf11`，非强制 OTA；含微信同款按住说话实时声波浮层 + 本地上传音频 + 全部 AI 极光交互升级）

## 2. 本机代码态（`feature/duplex`，本地含 AI 升级 + `0.7.27+43` 微信按住录音 & 上传音频未提交改动，未 push 主仓库）
- **最新提交**：`1760aca`（审阅修复）+ `5f323bc`（5 档与正式签名）；一键同步发版：`powershell -ExecutionPolicy Bypass -File apps/ownline_app/scripts/sync-noonping-ci.ps1`
- **🧊 待定稿**：`W4` AI `Agent Pass` 商业化（由用户自行推进）

## 3. 下一步 P0
1. 测试机卸载旧 debug 版 `0.7.22` 后重装 `0.7.23 (39)` 验证 5 档与通话；后续改完 App 只需升 `pubspec.yaml` 版本号并跑一键同步脚本即可全自动云端打包与热更新
2. 在 `/admin/tiers` 设定最终价格；推进 `W4` AI 商业化定稿与开发

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`（`W0`/`W2`/`W3`/`W5`/`W6`/`W7`/`W8` 已上线）
