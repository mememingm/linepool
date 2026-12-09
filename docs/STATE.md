# NoonPing（原 Duplex）当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-09 · 工作区：`D:\Projects\worktrees\ownline\duplex`（`feature/duplex`，**唯一权威工作区**；`D:\duplex` 为废弃残余）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **品牌 / 域名**：**NoonPing**（原 Duplex 已更名）· `https://noonping.com/` → `8.218.73.2`（与 OwnLine 同机全隔离，独立用户 `duplex`、`/srv/duplex/`、`SITE_ID=duplex`）
- **当前线上版本**：`/srv/duplex/releases/20261209-pjsip-r2`（在 `20261208-voice` 基础上全量上线 **第二轮审阅 P1/P2 修复 + 后端/Web 同步**；回滚目标 `20261208-voice`）
- **服务与库**：`duplex-api`（`127.0.0.1:3060`）+ **单一** `duplex-worker`；库 `duplex_sandbox` **已执行迁移至 `086`**（迁前备份 `/srv/duplex/backups/pre-086-20261209-113511.dump`）
- **外部接入**：正式 PinClode（`PC_APPLICATION_ID=noonping`，`PC_BASE_URL` 指向 `pinclode.net`，`admin` 账号 1 为 ADMIN，`qiangcong` 账号 38 为官方店铺号池，已设最低合法价 `\$0.01`/能力档加价 `0` 且仅上架 5 个彩信号码）；AI 副驾 DeepSeek `deepseek-flash` 已上线
- **Android App**：`com.noonping.app` 线上 OTA 当前为 **`0.7.22 (38)`**（内置通话全面升级为原生 PJSIP + Android Telecom 底座，arm64 APK 瘦身至 13.23 MiB，支持多号码同时在线/锁屏来电/蓝牙耳机/切网重连 + 保留外部 SIP 扫码配网 + 第二轮审阅 P1/P2 全修复，`NoonPing-0.7.22-38.apk` 已推 `/srv/duplex/downloads/android/`）

## 2. 当前项目状态（均在本工作区，未提交）
- **🚀 已全量上线**：`W0`/`W2`/`W3`/`W5`/`W6`/`W7`/`W8` + **MMS 彩信全链路（迁移 `085`）** + **语音与 SIP（原生 PJSIP + Android Telecom 底座 & 外部 SIP 扫码）** + **第二轮审阅 P1/P2 全修复（迁移 `086`、`20261209-pjsip-r2`、Android `0.7.22 (38)` OTA）**
- **待真机联调**：Android `0.7.22 (38)` 真机验证 PJSIP 注册、多号码呼出/锁屏来电及切网重连
- **🧊 待定稿**：`W4` AI `Agent Pass` 商业化（由用户自行推进）

## 3. 下一步 P0
1. 用户自行推进 `W4` AI 商业化定稿与开发
2. 获用户授权后统一整理并提交 `feature/duplex` 工作区改动

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`（`W0`/`W2`/`W3`/`W5`/`W6`/`W7`/`W8` 已全部上线）
