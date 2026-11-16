# Duplex 今日现场

> 更新：2026-11-16；D1 后端代码已集成，定向验证通过，全仓验收受阻；未提交。

## 进度

| 阶段 | 状态 |
| --- | --- |
| D0 分支与视觉方向 | 完成：`D:/duplex` / `feature/duplex`，信号几何 |
| D1 后端家族化 + 060 | **代码已集成／全仓验收受阻**：API 类型检查、core/contracts 构建通过；LP 44/44、OwnLine 60/60、Duplex 61/61；schema 等价通过。`typecheck:all`/`build:all` 被 LinePool 19 项上游完整性错误阻塞 |
| D2 前端 | 完成，除实库联调；本轮前端 typecheck/build 通过，`OL|DX` 订单契约和 PC 站点枚举已扩展 |
| D3 发送 | 未开始；D1 仍在 API、能力、数据库三层只收不发 |
| T1 转发 / T2 保号 | OwnLine 已有 061/062；尚未并入 Duplex，当前仍只有前端界面 |

## 证据

- 报告：`output/reports/duplex-d1-backend-family-20261116.md`；总执行文档 `RUN-20261116-ownline-26996-duplex-d1`。
- 日志：`services/core/.local/duplex-d1-*-final.log`；最终三站命令结果 `duplex-d1-verification-final.json`。
- LP 和 OwnLine 条件迁移 schema 均 unchanged；两站原始 schema 各 4233 条定义，15 项文本差异仅限站点扩展或无语义格式，详见 `duplex-d1-schema-diff.json`。
- 最终 3 个随机本机 `_itest` 库均应用 55 条迁移并删除；本轮前序临时库也均已删除。未操作 sandbox。
- 测试子任务误写 `D:/ownline` 的 15 个路径已恢复：14 个原文件保留首次读取的用户原文，1 个误建辅助文件删除。关键原始指纹 seed198F/run3D0E/cases6177/stockA486；原文快照保存在 Duplex `.local/`。

## 下一步

1. 单独处理 LinePool `src/vendor/magic/` 下 19 项上游完整性不匹配，再补齐 D1 全仓验收；本轮不改受保护资源或锁。
2. 用户授权具体目标 `127.0.0.1:5433/duplex_sandbox` 建库/迁移后，准备 `.env.duplex`，启动 3060 API、单一 Worker，再做 D2 页面完整联调。现有前端 5228 仍代理到 3060，本轮未启动常驻后端。
3. D3 按站点方案接 Mock 发送；T1/T2 接口与 061–063 后续家族功能单独集成后再接前端按钮。
4. 真实 PC duplex 应用联调和支付另行授权；彩信和发送回调仍需 PC 补应用接口。

## 禁区

- OwnLine 行为保持只收不发；001–059 不改；060 已使用，后续编号核对全部工作区。
- 不建/迁移未授权 sandbox，不连真实供应商，不启停既有业务服务。
- 前端不写假数据；`/_design` 仅开发环境；保留现有前端改动。
- 不提交、不推送、不建分支，等待用户另行指令。

