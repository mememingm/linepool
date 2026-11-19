# OwnLine 迁到另一台电脑：操作清单

> 2026-11-19 编写。目标：OwnLine 网站、API、Worker、数据库和 Webhook 隧道整体搬到另一台电脑（下称“新机”），本机只保留开发与远程。
> 本文只列步骤，尚未执行。涉及数据库导出/导入、PC 应用配置和停旧机服务的步骤，执行前逐步确认。

## 0. 先看一下：OwnLine 本身占多少内存

2026-11-19 11:05 实测，本机共 15.7 GB、空闲 3.8 GB。OwnLine 全部运行进程合计约 **0.6 GB**：

| 进程 | 内存 |
| --- | --- |
| node（API 3043、Web 443、Worker 等 6 个） | 约 473 MB |
| postgres（10 个） | 约 137 MB |

只迁 OwnLine 大约省下 0.6 GB。内存主要被别的程序占着（浏览器、VMware、编辑器、其他开发服务）。如果目的是腾内存，先看任务管理器里的大户，再决定要不要迁。

## 1. 新机准备

- [ ] Windows 10/11，建议 ≥ 8 GB 内存，D 盘 ≥ 10 GB 空闲。
- [ ] 与本机同一局域网；在路由器里给新机网卡做 **DHCP 地址保留**（固定 IP，避免像今天 .100 → .101 那样漂移）。记下新机 IP，下文记为 `<NEW_IP>`。
- [ ] 安装与本机一致的版本：
  - Node.js **v24.21.0**（npm 11.19.0）
  - PostgreSQL **18.6**（只装程序，不必建默认集群）
  - Git
  - cloudflared（Webhook 临时隧道用）
- [ ] 远程方式二选一：Windows 远程桌面（需 Pro 版），或 Tailscale（本机已装，新机装上并登录同一账号）。
- [ ] 新机防火墙放行入站 TCP **443**（HTTPS 站点）；如果同事还用 HTTP 预览，再放行 **5198**。不要放行 3043/3030/15433（只走 127.0.0.1）。

## 2. 要搬的东西

| 内容 | 本机位置 | 怎么搬 | 备注 |
| --- | --- | --- | --- |
| 代码 | `D:\ownline`（分支 `feature/ownline`，含未提交改动） | 整个目录复制，**不含** `node_modules`；新机在仓库根 `npm ci` | 未经授权不提交/推送，所以按目录复制 |
| 私有配置 | `services/core/.local/ownline-real.env`、`ownline-app.env`、`ownline-owner.env` | U 盘或局域网共享直接拷，**不要**经聊天、网盘、邮件 | 含 PC 应用密钥、数据库口令、Webhook 密钥 |
| Webhook 资料 | `services/core/.local/webhooks-45700/`（`ingress.mjs`、`addresses.json`、`pc36-hmac.txt`） | 同上 | `pc36-hmac.txt` 是密钥 |
| 启动器 | `services/core/.local/run-ownline-32932.mjs`、`ownline-lan-https.mjs` | 随 `.local` 一起拷 | 需改 IP，见第 4 步 |
| 数据库 | 集群 `D:\llinepool\services\core\.local\postgres`（852 MB），库 `ownline_sandbox`，端口 15433 | **推荐只导出 OwnLine 库**（见第 3 步），不整拷集群目录 | 集群里可能还有 LP 等其他库 |
| HTTPS 证书 | `%LOCALAPPDATA%\OwnLine\lan-tls\`；根证书私钥在本机“当前用户\个人”证书存储（CN=OwnLine LAN Root 2026-11-19） | 新机重新签发（见第 5 步） | 当前站点证书只含 .101/.100/127.0.0.1 |

## 3. 数据库迁移（停机窗口内做）

1. [ ] **停本机 Worker**（必须先停，避免两台机器同时拉 PC 数据、重复处理）。再停本机 API 3043/3030 和 Web 443。
2. [ ] 本机导出（只读）：
   ```
   D:\postgresql\bin\pg_dumpall.exe -h 127.0.0.1 -p 15433 -U <超级用户> --roles-only -f ownline-roles.sql
   D:\postgresql\bin\pg_dump.exe    -h 127.0.0.1 -p 15433 -U <超级用户> -d ownline_sandbox -Fc -f ownline_sandbox.dump
   ```
   `ownline-roles.sql` 里如果有与 OwnLine 无关的角色，导入前删掉。
3. [ ] 新机初始化集群并按同一端口启动（与启动器里写死的 15433 一致）：
   ```
   initdb -D D:\ownline-data\postgres -U postgres -E UTF8 --locale=C
   pg_ctl -D D:\ownline-data\postgres -l D:\ownline-data\postgres.log -o "-p 15433 -c listen_addresses=127.0.0.1" -w start
   ```
4. [ ] 新机导入：
   ```
   psql -h 127.0.0.1 -p 15433 -U postgres -f ownline-roles.sql
   createdb -h 127.0.0.1 -p 15433 -U postgres -O <ownline 属主角色> ownline_sandbox
   pg_restore -h 127.0.0.1 -p 15433 -U postgres -d ownline_sandbox --no-owner --role=<ownline 属主角色> ownline_sandbox.dump
   ```
   属主/应用角色名见 `ownline-owner.env`、`ownline-app.env`。
5. [ ] 核对：迁移台账条数（应为 63，最新 069）、表数（122）、`numbers`/`orders`/`users` 行数与本机导出前一致。
6. [ ] 导出文件用完后删除，或放到加密位置（含用户数据）。

## 4. 代码与配置

1. [ ] 新机仓库根目录：`npm ci`，然后 `npm run contracts:build`、`npm run api:build`、`npm run ownline:web:build`；把网页构建产物放到 `services/core/.local/ownline-lan-web`（与本机启动器一致，命令见 `OWNLINE-CURRENT.md` 第 6 节）。
2. [ ] `ownline-lan-https.mjs` 第 7 行：`const host = '<NEW_IP>';`
3. [ ] `ownline-real.env`：
   - `SELF_SERVICE_ORIGINS` 追加 `http://<NEW_IP>:5198`
   - `OWNLINE_OFFICIAL_HOSTS` 追加 `<NEW_IP>`
   - `DATABASE_URL` 主机仍为 `127.0.0.1`、库名 `ownline_sandbox`（启动器会强制改端口为 15433，并拒绝非本机库）
4. [ ] 本机 PostgreSQL 路径 `D:\llinepool\...` 只在旧的恢复命令里出现；新机按第 3 步的新数据目录启动，不用这个路径。

## 5. HTTPS 证书（新 IP）

二选一：
- **A. 沿用现有根证书（推荐，同事不用重装）**：在本机把 `CN=OwnLine LAN Root 2026-11-19` 连私钥导出为带密码的 `.pfx`，拷到新机导入“当前用户\个人”，再用它签发 SAN=`<NEW_IP>` 的站点证书，写入新机 `%LOCALAPPDATA%\OwnLine\lan-tls\server.key`、`server.pem`。
- **B. 新机新建根证书**：所有访问者重新安装 `output/OwnLine-LAN-Root.cer`。

新机和每位访问者都要把根证书装到“受信任的根证书颁发机构”（会弹确认框）。

## 6. 启动顺序（新机）

在 `services/core` 下：
1. [ ] PostgreSQL（第 3 步的 `pg_ctl ... start`）
2. [ ] `node .local/ownline-lan-https.mjs api` → 3043
3. [ ] `node .local/ownline-lan-https.mjs web` → `<NEW_IP>:443`
4. [ ] `node .local/run-ownline-32932.mjs worker` → **全网只能有这一个 Worker**
5. [ ] Webhook（如需）：`node .local/run-ownline-32932.mjs api`（3030）→ `node .local/webhooks-45700/ingress.mjs`（3058）→ `cloudflared tunnel --url http://127.0.0.1:3058 --no-autoupdate --protocol http2`

可选：用“任务计划程序”设开机自启（登录前运行），避免新机重启后要人去点。

## 7. 外部配置同步

- [ ] PinClode 应用 `ownline`：首页 URL `https://<NEW_IP>/`，登录回调 `https://<NEW_IP>/api/pc/auth/callback`。
- [ ] Webhook：隧道重建后域名会变。把新域名写入 `ownline-real.env` 的 `OWNLINE_PUBLIC_BASE_URL`，重启 3030；再在 PC 账号 18、36 里把回调地址换成新域名（路由令牌不变，见 `OWNLINE-CURRENT.md` 第 8 节）。

## 8. 验收

- [ ] `https://<NEW_IP>/api/health` 返回 `status ok / database ok / mode real`
- [ ] 首页 200，本机和同事电脑浏览器无证书警告
- [ ] PinClode 登录能回到站点并进入工作台
- [ ] Worker 日志出现 `OWNLINE worker started`；进程表里只有一个 worker
- [ ] 有新短信时收件箱能看到（或 Webhook 推送记录为成功）

## 9. 旧机收尾与回退

- [ ] 新机验收前，本机数据库**不删除、不再写入**，作为回退点。
- [ ] 回退方法：停新机 Worker → 本机按 `OWNLINE-CURRENT.md` 第 6 节恢复服务 → PC 应用地址改回。
- [ ] 新机稳定运行几天后，再决定本机集群里 `ownline_sandbox` 的去留（删除需另行确认）。
- [ ] 更新 `OWNLINE-CURRENT.md` 第 6 节“当前运行现场”为新机信息。
