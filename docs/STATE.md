# NoonPing（原 Duplex）当前态快照（STRICT ≤60 行且 ≤3.5 KB · 覆盖写）

> 更新：2026-12-09 · 工作区：`D:\Projects\worktrees\ownline\duplex`（`feature/duplex`，**唯一权威工作区**；`D:\duplex` 为废弃残余）
> 规则：一条一行短句，只保留当前态；新增必删已完成旧条，更新前须先重读最新版合并。红线见 `AGENTS.md` / `magpie-memory`，历史去 `docs/daily/`（默认不读）。

## 1. 线上运行态
- **品牌 / 域名**：**NoonPing**（原 Duplex 已更名）· `https://noonping.com/` → `8.218.73.2`（与 OwnLine 同机全隔离，独立用户 `duplex`、`/srv/duplex/`、`SITE_ID=duplex`）
- **当前线上版本**：`/srv/duplex/releases/20261209-tier5-fixes`（第三轮全盘安全/稳定性修复 + **5 档能力套餐与 `VOICE` 通话硬锁**；回滚目标 `20261209-pjsip-r2`）
- **服务与库**：`duplex-api`（`127.0.0.1:3060`）+ **单一** `duplex-worker`；库 `duplex_sandbox` **已执行迁移至 `087`**（迁前备份 `/srv/duplex/backups/pre-087-20261209.dump`）
- **5 档能力套餐**：`RECEIVE`（只收码）→ `SEND`（双向短信）→ `MMS`（彩信图文）→ **`MMS_VOICE`**（彩信+语音消息）→ **`VOICE`**（全能含 SIP 打电话；非 `VOICE` 不可注册/拨打且降档自动吊销旧 SIP）；当前全 5 档默认 `$0` 可购，可在 `/admin/tiers` 随时调价
- **外部接入**：正式 PinClode（`PC_APPLICATION_ID=noonping`，`PC_BASE_URL` 指向 `pinclode.net`，`admin` 账号 1 为 ADMIN，`qiangcong` 账号 38 为官方店铺号池）；AI 副驾 DeepSeek `deepseek-flash` 已上线（已加 1000/6000 字上限、600 tokens 上限与手机号脱敏）
- **Android App**：`com.noonping.app` 线上 OTA 当前为 **`0.7.23 (39)`**（**首次切换至 NoonPing 独立正式证书 `CN=NoonPing` 签名**，arm64 13.2 MB，`minVersionCode=0`，非强更；老测试机需卸载重装一次，证书备份于 `D:\工作文档\ownline\签名\`）

## 2. 本机代码态（`feature/duplex`，本地干净 0 积压，未 push）
- **最新代码提交**：`1760aca`（第三轮全盘审阅 P0/P1 安全/媒体/AI/Kotlin 修复）+ `5f323bc`（迁移 `087` 五档能力、VOICE 通话硬锁与降档 SIP 吊销、独立正式签名 `0.7.23+39`）
- **前置归档基线**：此前积压 158 项已分 5 批本地 commit 归档（`5cac563`..`ce44284`），`/android/build/` 与 `noonping-key.properties` 已进 `.gitignore`
- **🧊 待定稿**：`W4` AI `Agent Pass` 商业化（由用户自行推进）

## 3. 下一步 P0
1. 测试机卸载旧 debug 版 `0.7.22` 后安装正式签名 `0.7.23 (39)` 验证 5 档下单/升级与 `VOICE` 档通话；在 `/admin/tiers` 设定最终加价；现有 2 条测试租约处于 `SEND` 档，如需测通话可 `$0` 续租切至 `VOICE`
2. 按需 push 本地提交；用户自行推进 `W4` AI 商业化定稿与开发

## 4. 活跃任务单指针
- 蓝图：`D:\工作文档\指挥官任务单\00-总体执行蓝图-v2.1.md`（`W0`/`W2`/`W3`/`W5`/`W6`/`W7`/`W8` 已全部上线）
