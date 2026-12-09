# NoonPing（原 Duplex）当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-09 · 工作区：`D:\Projects\worktrees\ownline\duplex`（`feature/duplex`，**唯一权威工作区**；`D:\duplex` 为废弃残余）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **品牌 / 域名**：**NoonPing**（原 Duplex 已更名）· `https://noonping.com/` → `8.218.73.2`（与 OwnLine 同机全隔离，独立用户 `duplex`、`/srv/duplex/`、`SITE_ID=duplex`）
- **当前线上版本**：`/srv/duplex/releases/20261209-tier5-fix1`（热修 `capabilities.ts` PG `42P08` 下单/续租报错 + 5 档能力与 `VOICE` 通话硬锁；回滚目标 `20261209-pjsip-r2`）
- **服务与库**：`duplex-api`（`127.0.0.1:3060`）+ **单一** `duplex-worker`；库 `duplex_sandbox` **已迁移至 `087`**（迁前备份 `/srv/duplex/backups/pre-087-20261209.dump`）
- **5 档能力**：`RECEIVE`→`SEND`→`MMS`→`MMS_VOICE`→`VOICE`（仅 `VOICE` 可打 SIP 电话，降档自动吊销旧 SIP）；当前 5 档全 `$0` 可购，`/admin/tiers` 可调价
- **外部接入**：正式 PinClode（`PC_APPLICATION_ID=noonping`，账号 38 号池）；AI 副驾 `deepseek-flash`（已加长度/tokens 上限与手机号脱敏）
- **Android App 与自动 CI**：线上 OTA 升级至 **`0.7.24 (40)`**（正式证书 `CN=NoonPing`，新增扫码导入外部 SIP 线路：原生 Camera2+ZXing 扫码/相册选图、Linphone XML 单/多号合码与 JSON 解析、独立 `ext:` 账号接入 PJSIP 拨号）；由公开 CI 仓库 `https://github.com/mememingm/noonping-android` 全自动构建并经 `apk-publisher` 推送 OTA

## 2. 本机代码态（`feature/duplex`，本地干净 0 积压，未 push 主仓库）
- **最新提交**：`1760aca`（审阅修复）+ `5f323bc`（5 档与正式签名）+ 本轮 NoonPing CI 同步脚本与发布说明模板；一键同步发版：`powershell -ExecutionPolicy Bypass -File apps/ownline_app/scripts/sync-noonping-ci.ps1`
- **🧊 待定稿**：`W4` AI `Agent Pass` 商业化（由用户自行推进）

## 3. 下一步 P0
1. 测试机卸载旧 debug 版 `0.7.22` 后重装 `0.7.23 (39)` 验证 5 档与通话；后续改完 App 只需升 `pubspec.yaml` 版本号并跑一键同步脚本即可全自动云端打包与热更新
2. 在 `/admin/tiers` 设定最终价格；推进 `W4` AI 商业化定稿与开发

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`（`W0`/`W2`/`W3`/`W5`/`W6`/`W7`/`W8` 已上线）
