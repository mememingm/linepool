# Duplex 今日现场

> 更新：2026-11-18；前端、API 与单一 Mock Worker 已重新启动，首页及接口验证通过；未提交。

## 进度

| 阶段 | 状态 |
| --- | --- |
| D0 | 完成：`D:/duplex` / `feature/duplex`，信号几何 |
| D1 家族化 + 060 | 代码已集成／全仓验收受阻；本轮 LP 44/44、OwnLine 61/61、Duplex 62/62，schema unchanged，定向构建通过；原 LinePool 19 项上游完整性阻塞待处理 |
| D2 前端 | 前端已完成；本机 Mock 实库登录、锁号付款、购买结果和收码对话已验证，全页面清单待逐项联调 |
| D3 发送 | 未开始，保持只收不发 |
| T1 转发 / T2 保号 | OwnLine 已有 061/062，尚未并入 Duplex；当前只有前端界面 |

## 当前运行

| 服务 | 地址 / 现场 |
| --- | --- |
| 前端 | `http://127.0.0.1:5228`；`duplex-web-17372`，ready/persistent |
| API | `http://127.0.0.1:3060`；`duplex-api-17372`，Nest PID 24732，ready/persistent；直连和代理 health 200、database ok、mode mock |
| Worker | `duplex-worker-17372`，ready/persistent；Node PID 36464；系统核对只有一例 Duplex Worker |
| 数据库 | 原数据目录当前为 `127.0.0.1:15433/duplex_sandbox`；duplex_app、app.site_id=duplex、55 条迁移已核对；共享 PostgreSQL 没有重启 |
| 配置 | 忽略的 `services/core/.local/duplex-app.env` 仍为 5433，本轮在进程环境覆盖为 15433；PC/支付保持 Mock |

两条连接 `mock-duplex-official`、`mock-duplex-agent` 均 ACTIVE，快照更新，problem=null。官方目录初始 30 个号码，购买后可售 29 个。

演示买家为 `buyer@duplex.local`；密码见忽略的 `services/core/.local/duplex-credentials.json` 的 `buyerPassword`。已有对话：`http://127.0.0.1:5228/app/n/31d46623-589d-48c5-a801-cf8702827252`。密码不要写入共享文档或日志。

如需重启，先停止对应现有实例。当前数据库端口为 15433，旧的直接启动命令会连接 5433；从仓库根目录的 Bash 中，以进程环境覆盖端口。API 执行下段，Worker 将首行的 api 改为 worker 后在另一终端执行；前端在第三个终端启动：

```bash
node --input-type=module - api duplex <<'NODE'
import fs from 'node:fs';
import { parseEnv } from 'node:util';
const values = parseEnv(fs.readFileSync('services/core/.local/duplex-app.env', 'utf8'));
const target = new URL(values.DATABASE_URL);
target.port = '15433';
Object.assign(process.env, values, {
  DATABASE_URL: target.href,
  CORE_ENV_FILE: '.local/duplex-app.env',
});
await import('./services/core/scripts/run-runtime.mjs');
NODE

# 前端：在第三个终端单独启动
npm run duplex:web:dev
```

## 证据

- 实页订单 `DX2611170001`：`+12135550100`、30 天 200 分，余额 1000→800。
- 仅插入本地 Mock 上游短信事实，Worker 投递 `246810`；一条 DELIVERED 记录，页面可见。截图：`output/playwright/duplex-preview-thread-29304.png`。
- 修复 `src/pc/worker.ts` 收尾 SQL 将第 8 个实参误写为 `$9`；新增 OW6，以完整 Nest Worker 生命周期检查成功快照不被标为 PC_SNAPSHOT_FAILED。
- 三站集成全部退出 0，含 contracts/core 构建；LP 44/44、OwnLine 61/61、Duplex 62/62，LP/OwnLine 条件迁移 schema unchanged。
- 本机随机库 `linepool_itest_9badcc632202bd57_itest`、`ownline_itest_3a9725ce9f0c8518_itest`、`duplex_itest_1d1ab0bd90093cfd_itest` 均已 DROP。
- 无密钥证据及日志：`services/core/.local/duplex-preview-*-29304.*`；最终运行核对为 `duplex-preview-final-29304.json`。报告第 11 节及总文档 `RUN-20261117-ownline-29304-duplex-preview` 已记录。

## 本轮重启核对

- 原三项监督进程已退出，3060/5228 无监听；原 PostgreSQL 数据目录的 postmaster.opts/pid 表明当前端口为 15433，PID 28284。复用该原库，没有重启共享数据库或更改私有 env。
- API/前端代理 health、站点与目录接口均 200；目录可售 29 个，两条连接 ACTIVE、problem=null，快照更新；只有一例 Duplex Worker。
- Playwright 已打开首页；完整渲染截图显示号码 213 555 0101、5 个区号、30 天 200 分。未登录浏览器的 /api/auth/me 返回 401，为正常访客状态。
- 截图 `output/playwright/duplex-restart-17372.png`；运行证据 `services/core/.local/duplex-restart-17372.json`；总文档 `RUN-20261118-ownline-17372-duplex-restart`。
- 前端启动包含 contracts 构建，退出 0；本轮未跑测试、建库、迁移、seed、购号或新增短信，没有改业务源码。


## 下一步与禁区

1. 保留三项服务与数据库，不重复 provision/seed；继续 D2 全页面清单联调。
2. D3、T1/T2 和 061–063 后续家族集成分别接续；彩信仍需 PC 补应用接口。
3. 单独处理 LinePool 19 项受保护上游完整性问题，再补齐 D1 全仓验收。
4. 不接真实 PC/支付/外部推送；不改已有迁移、受保护资源或其他站点现场；不提交、不推送、不建分支。

