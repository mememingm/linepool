# 2026-11 任务单归档

本目录保存 2026-11 D 盘根目录 `lp-*.md` 任务单的逐字副本，**只作历史记录，不作为执行依据**。D 盘原文件未改动，用户可自行删除。提交哈希由 `git log --oneline --all` 与任务单内容比对得出；“未执行或未找到”表示没有找到对应提交。

| 文件名 | 说明 | 对应提交哈希 |
|---|---|---|
| `lp-admin-dogfood-task.md` | 以平台运营者身份只读试用 LP 管理后台的体验走查任务单（A01–A26 问题来源） | 未执行或未找到（只读走查，报告 `output/reports/lp-admin-dogfood-20261111.md` 未入库） |
| `lp-admin-polish-1-task.md` | 管理后台打磨第 1 轮（A/B/C 三次交付），问题来源为管理后台走查报告 | `c144151`、`99929d4` |
| `lp-audit-addendum.md` | 2026-11-11 审计项目补充约束（报告与工具位置、禁读凭据、报告脱敏要求） | 未执行或未找到（审计在仓库外运行） |
| `lp-audit-fix-1-task.md` | 审计修复第 1 单：后端上线前必须修复项（P1-1～P1-4、P2-5 等） | `7470d95`、`2e17f21`、`7068275` |
| `lp-audit-fix-2-task.md` | 审计修复第 2 单：管理后台短号显示、刷新、漏投提醒、切日时区 | `31f286b`、`9e199d7`、`58bd064` |
| `lp-console-dogfood-task.md` | 以代理商身份只读试用代理工作台的体验走查任务单 | 未执行或未找到（只读走查，报告 `output/reports/lp-console-dogfood-20261111*.md` 未入库） |
| `lp-console-polish-1-task.md` | 代理工作台打磨第 1 轮：短信取码号码选择、焦点样式、搜索面板 | `f07aa50`（附文档记录 `3599a50`） |
| `lp-maintenance-m1-task.md` | 代码维护 M1：清理旧代码、补安全网、最小集成测试（已于 2026-11-10 执行完成） | `4954499`、`3b6f96f`、`9b610d7`、`bfae905`、`b1a9b5c` |
| `lp-pc-multi-domain-agent-storefront-proposal-v0.2.md` | LP 多域名代理店铺方案 v0.2：一套 LP C 端代码服务多个销售域名 | 未执行或未找到（方案文件，未获执行授权） |
| `lp-phase1-wrapup-task.md` | 第一期收尾整理：删死代码、归档文档、整理上线清单 | 未执行或未找到（本单正在执行） |
| `lp-shop-pricing-plan.md` | LP 店铺各自定价方案（各卖各的，待确认） | 未执行或未找到（待确认方案） |
| `lp-short-ids-task.md` | 短编号 + 代理菜单去掉“切换本站账号” | `1dfecf9`、`ae654b1`、`90a17f8` |
| `lp-ui-polish-brief.md` | LP 代理工作台与 PinClode 登录入口页面美化交接说明 | 未执行或未找到 |
| `lp-unified-agent-model-plan.md` | LP 统一代理模型重构方案（方案 1：自营与代理由同一模型表达） | `c9fedb6` |
| `lp-worker-auto-onboarding-task.md` | 代理连接自动接入、恢复补投、补 Telegram 关键词 | `724ebf7`、`e16aac8`（附文档记录 `3599a50`） |

## 未归档的任务单

另有 8 份 2026-11 任务单因含真实手机号（部分还含真实买家邮箱）未复制入库，文件名见本期汇报。需要查阅时请直接使用 D 盘原文件。
