# 今日现场

> 更新：2026-11-18；Duplex 前端、API 和单一 Mock Worker 已重新启动，首页与接口验证通过。

## 当前运行

- 前端 `http://127.0.0.1:5228`：`duplex-web-17372`，ready/persistent。
- API `http://127.0.0.1:3060`：`duplex-api-17372`，Nest PID 24732，ready/persistent。
- Worker：`duplex-worker-17372`，Node PID 36464，ready/persistent；系统核对仅一例 Duplex Worker。
- 原 PostgreSQL 数据目录当前运行在 `127.0.0.1:15433`；已用 duplex_app 核对原 `duplex_sandbox`、app.site_id=duplex、55 条迁移。共享数据库没有重启。
- 私有 `.local/duplex-app.env` 仍保存 5433；本轮启动仅在进程环境把 DATABASE_URL 端口覆盖为 15433。重启方法见 `DUPLEX-CURRENT.md`，不能直接照旧连接 5433。
- 直连及前端代理 health 均 200、database ok、mode mock；站点与目录接口 200，可售 29。两条演示连接 ACTIVE、problem=null，快照已更新。
- 已打开真实浏览器：首页显示可租号码、5 个区号、30 天 200 积分；截图 `output/playwright/duplex-restart-17372.png`。

## 进度与接续

- 之前的购买/收码实页与回归证据保留：订单 DX2611170001、验证码 246810；LP 44/44、OwnLine 61/61、Duplex 62/62。本轮只重启和检查运行，没有重新测试或购号演示。
- D1 全仓仍有既有 LinePool 19 项上游完整性阻塞；D2 全页面清单、D3 发送、T1/T2 和 061–063 后续家族功能按原任务接续。
- 演示买家 `buyer@duplex.local`；密码见忽略的 `services/core/.local/duplex-credentials.json` 的 buyerPassword，不写进共享文档或日志。
- 本轮记录：总文档 `RUN-20261118-ownline-17372-duplex-restart`；证据 `services/core/.local/duplex-restart-17372.json`。
- 保留现有服务与数据；不重复建库、迁移或 seed；不改受保护资源，不连真实供应商，不提交、推送或建分支。

