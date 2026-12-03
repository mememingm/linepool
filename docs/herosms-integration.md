# HeroSMS 合作方 Protocol API 接入（2026-12-03）

分支 `feat/herosms-partner`（工作目录 `D:\ownline-herosms`），基于 `feat/analytics-drill`（247dff8，线上 `20261202-turnstile-sms` 的已提交部分）。**未部署、未推送、未在任何真实库执行迁移。**

HeroSMS 协议文档：<https://partners.hero-sms.com/docs/en/protocol-api>，完整字段表 <https://partners-cdn.hero-sms.com/HeroSMS-protocol-cn.pdf>。

## 1. 工作方式

HeroSMS 把请求 POST 到我们的**一个地址**：`https://getownline.com/api/partners/herosms`（在现有 `/api` 前缀下，Nginx 不用改）。请求是 JSON（UTF-8，可 gzip 压缩），每个请求都带 `key`，和 `HEROSMS_INBOUND_KEY` 不一致一律 403 `{"status":"ERROR","error":"BAD_KEY"}`。客户端带 `Accept-Encoding: gzip` 时响应也 gzip。

| action | 我们做什么 |
|---|---|
| `GET_COUNT`（每 10–20 秒） | 返回 `{"status":"SUCCESS","countMap":{"<HEROSMS_COUNTRY>":{"any":{"<服务>":{"SMS":n}}}}}`。n = 号池里**此刻真能发出去**的号码数：启用、不在激活中、在线、PinClode 账号正常、到期 > 1 小时、额度未耗尽（剩余 ≥3 或未知）、该服务没有被 1/3/14 结束过、该服务取消（4/15）不满 4 次。没有就报 0。GET_COUNT 与 GET_NUMBER 用的是同一条 SQL（`herosmsIssuableSql`），所以报的数就是能发的数。 |
| `GET_NUMBER` | 只接受配置的国家、运营商 `any`、配置的服务、`activationType=SMS`；其余（包括 `RENT_SMS`）回 `NO_NUMBERS`。在事务里 `FOR UPDATE OF 号池行 SKIP LOCKED` 随机锁一个可发号码，跳过以 `exceptionPhoneSet` 任一前缀开头的号码，写激活记录并把号池行的 `active_activation_id` 指向它。返回 `{"status":"SUCCESS","number":12135550123,"activationId":42}`（都是 JSON 数字）。并发安全靠三层：SKIP LOCKED、号池行上的 `active_activation_id`（并发语句对最新行版本复查）、`ownline_herosms_one_active` 唯一索引。事务内 `lock_timeout=1s`、`statement_timeout=2.5s`，保证 3 秒内答复。 |
| `FINISH_ACTIVATION` | 幂等：已结束的 id 直接回 SUCCESS 且不改原状态；不存在的 id 回 `ERROR ACTIVATION_NOT_FOUND`。1/3/14 → 该号码永不再给该服务；4/15 → 该服务取消次数 +1，满 4 次不再给；5/16 → 只释放号码。我们自己从不结束激活。 |
| `PUSH_SMS`（我们 → HeroSMS） | 号码有 ACTIVE 激活期间，每条存进 `ownline_messages` 的短信（不按平台过滤）在同一个事务里写入发件箱 `ownline_herosms_sms_outbox`（`delivery.ts` 里一条 INSERT … SELECT，不发网络请求，不拖慢收信 Webhook）。Worker 每 2 秒取到期行 POST 到 `<HEROSMS_API_BASE>/agent/api/sms`，带 `User-Agent`：`{"action":"PUSH_SMS","key":<OUTBOUND_KEY>,"smsId":<数字>,"phone":<数字>,"phoneFrom":"<发件方>","text":"<全文>"}`。HeroSMS 回 `SUCCESS` 就标记 DELIVERED、永不重发；其他任何结果 10 秒后重试，直到 SUCCESS。`smsId` 就是发件箱行 id。早于激活开始 5 分钟以上的短信（补拉的旧短信）不推。 |

代码：`services/core/src/ownline/herosms.ts`（协议、号池管理、发件箱 Worker）、`herosms-controller.ts`（协议入口与后台接口）、`http-configuration.ts`（该路径的 JSON/gzip 解析）、`delivery.ts`（入发件箱）。

## 2. 独占规则（HeroSMS 条款：HeroSMS 售出前后 2 个月内不得在别处卖同一号码，违约罚款）

- **入池条件**（数据库函数 `ownline_herosms_join_blocker`，号池表触发器强制，后台接口用同一函数给原因）：
  官方店连接下的号码（`NOT_OFFICIAL`）；没有 ACTIVE/HELD 租约（`LEASED`）；没有未过期锁号（`LOCKED`）；没有等码中的一次性订单（`OTP_WAITING`）；过去 60 天没有租约活动（创建、到期、释放、付费时段结束，`RECENT_LEASE`）；过去 60 天没有一次性订单（`RECENT_OTP`）。
  入池时在 OwnLine 号码锁（`ownline:number:<id>` advisory lock，租号、锁号、一次性下单都拿这把锁）下检查，并把官方店的上架状态改为下架。
- **在池中、以及出池后 60 天内**，OwnLine 所有出号路径都排除它：
  - `availableNumbersSql`（选号列表、锁号、下单、免费体验号、自动补货计数）；
  - `otpPoolSql`（一次性接码）；
  - 代理上架 `OwnlineListings.set/listAll`（`neverResoldSql`）和自动补货 `refillPool`；
  - 兜底触发器：`ownline_leases`、`ownline_number_locks`、`ownline_otp_orders` 插入，`ownline_number_listings` 上架（listed=true）时，号码属于 HeroSMS 则报错 `OWNLINE_HEROSMS_RESERVED`。
- 出池 = 后台「停用」，写 `disabled_at`；`disabled_at + 60 天` 之后 OwnLine 才能再卖。仍在激活中的号码停用后照常等 HeroSMS 结束。

## 3. 迁移 083

`services/core/db/migrations/083_ownline_herosms_partner.sql`（仅 `app.site_id='ownline'`；其他站点只记台账）。新增：

- `ownline_herosms_numbers`：号池（启用、当前激活、加入/停用时间与操作人、备注）。
- `ownline_herosms_activations`：激活（id 即 activationId，号码整数、服务、国家、运营商、类型、sum、currency、状态、结束码）。
- `ownline_herosms_service_history`：号码 × 服务的封禁时间与取消次数。
- `ownline_herosms_sms_outbox`：PUSH_SMS 发件箱（id 即 smsId，复制短信全文，SMS 保留期清空正文不影响待推）。
- 函数 `ownline_herosms_join_blocker`、`ownline_herosms_reserved` 和 5 个触发器（见上）。

不改已有表结构、不改 `orders_product_shape` 和 guard 函数。

## 4. 环境变量（`/etc/ownline/runtime.env`，与其他密钥同放）

| 变量 | 默认 | 说明 |
|---|---|---|
| `HEROSMS_ENABLED` | `false` | 总开关。关闭时入口回 404 `DISABLED`，Worker 不推送。开启时两个 key 必填，否则进程拒绝启动。 |
| `HEROSMS_INBOUND_KEY` | – | HeroSMS 请求里带的 key（≥8 字符）。 |
| `HEROSMS_OUTBOUND_KEY` | – | 我们 PUSH_SMS 时带的 key。 |
| `HEROSMS_API_BASE` | `https://api.partnersservices.net` | 生产必须 https。推送地址 = base + `/agent/api/sms`。 |
| `HEROSMS_COUNTRY` | `usa` | countMap 的国家键。HeroSMS 的美国是 id 187（eng `USA`）；**确切字符串请向 HeroSMS 客服确认**，见第 9 节。 |
| `HEROSMS_SERVICES` | `dr,tg,wa,go,lf,ds,tw,ig` | 报数和出号的服务代码（getServicesList）。 |
| `HEROSMS_USER_AGENT` | `OwnLine-HeroSMS/1.0` | 推送时的 User-Agent。 |

## 5. 往号池加号码

后台接口（管理员会话，官方域名，POST 需带 `Origin: https://getownline.com`）：

| 接口 | 作用 |
|---|---|
| `GET /api/ownline/admin/herosms` | 开关、国家、服务、当前 countMap、号池/激活/待推/24h 已推/30 天售出计数（不返回 key） |
| `GET /api/ownline/admin/herosms/eligible?search=213&limit=100` | 现在**可以入池**的官方店空闲号码（在线、未在池、join_blocker 为空），标出是否正在官方店上架 |
| `GET /api/ownline/admin/herosms/numbers` | 号池列表：启用状态、当前激活、售出数、被封服务、取消次数、出池后 OwnLine 可再卖时间 |
| `POST /api/ownline/admin/herosms/numbers` | `{"numberIds":["<uuid>"],"numbers":["+12135550123"],"note":"..."}`，逐个入池，返回 `added` / `rejected[{numberId,reason}]` |
| `POST /api/ownline/admin/herosms/numbers/<uuid>/disable` | 出池（开始 60 天冷却） |
| `POST /api/ownline/admin/herosms/numbers/<uuid>/enable` | 重新入池（重新检查条件） |

浏览器已登录管理员时，在 `https://getownline.com` 的控制台里执行即可（同源，自动带 Cookie 和 Origin）：

```js
await (await fetch('/api/ownline/admin/herosms/eligible?limit=50')).json()
await (await fetch('/api/ownline/admin/herosms/numbers', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ numbers: ['+12135550123', '+12135550124'], note: 'HeroSMS 首批' }) })).json()
```

或在服务器上用 SQL（同样受触发器约束，不合格会报 `OWNLINE_HEROSMS_INELIGIBLE:<原因>`）：

```sql
-- 可入池的号码
SELECT n.id, n.phone_number FROM phone_numbers n
  JOIN shops s ON s.connection_id=n.upstream_account_id AND s.kind='OFFICIAL' AND s.status='ACTIVE'
 WHERE n.resource_status='ONLINE' AND NOT n.source_missing
   AND NOT EXISTS (SELECT 1 FROM ownline_herosms_numbers h WHERE h.number_id=n.id)
   AND ownline_herosms_join_blocker(n.id) IS NULL
 ORDER BY n.phone_number LIMIT 50;

-- 入池一个号码（锁号码 → 下架 → 入池）
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('ownline:number:'||id::text,0)) FROM phone_numbers WHERE phone_number='+12135550123';
UPDATE ownline_number_listings SET listed=false,updated_at=now()
 WHERE listed AND number_id=(SELECT id FROM phone_numbers WHERE phone_number='+12135550123');
INSERT INTO ownline_herosms_numbers(number_id,note) SELECT id,'manual' FROM phone_numbers WHERE phone_number='+12135550123';
COMMIT;

-- 出池
UPDATE ownline_herosms_numbers SET enabled=false,disabled_at=now(),updated_at=now()
 WHERE number_id=(SELECT id FROM phone_numbers WHERE phone_number='+12135550123') AND enabled;
```

建议：入池前先确认号码对常见服务（tg/wa/go 等）还没被注册过，否则 HeroSMS 会频繁回 1/4。

## 6. 自测

1. 服务器本机（不经 HeroSMS）：
   ```bash
   K='<HEROSMS_INBOUND_KEY>'
   curl -s https://getownline.com/api/partners/herosms -H 'Content-Type: application/json' \
     -d "{\"action\":\"GET_COUNT\",\"key\":\"$K\"}"
   curl -s --compressed https://getownline.com/api/partners/herosms -H 'Content-Type: application/json' -H 'Content-Encoding: gzip' \
     --data-binary @<(printf '{"action":"GET_COUNT","key":"%s"}' "$K" | gzip)
   curl -s https://getownline.com/api/partners/herosms -H 'Content-Type: application/json' \
     -d '{"action":"GET_COUNT","key":"wrong"}'   # 期望 403 BAD_KEY
   ```
   **注意**：GET_NUMBER 会真的占用号码，测完用 FINISH_ACTIVATION 状态 4 或 5 释放（4 计入取消次数，5 不计）。
2. HeroSMS 网页测试台 <https://api.partnersservices.net/docs.html>：填我们的 URL 与 key，依次测 GET_COUNT、GET_NUMBER、FINISH_ACTIVATION 和 PUSH_SMS（拿到号码后给它发一条短信，确认 HeroSMS 收到、我们库里 `ownline_herosms_sms_outbox.status='DELIVERED'`）。
3. HeroSMS 正式测试会做：同一服务 30 个并发 GET_NUMBER（不得重号）、重复 FINISH、PUSH_SMS 只推一次、数字字段类型、号码带国家码、3 秒内出号、GET_COUNT 真实、exceptionPhoneSet。以上都有集成测试覆盖（第 8 节）。测试期间号池里至少放几个号码。

## 7. HeroSMS 后台设置

HeroSMS 合作方后台 **Settings → Protocol**：

1. 生成两个 key：HeroSMS 调我们用的那个填 `HEROSMS_INBOUND_KEY`，我们推短信用的那个填 `HEROSMS_OUTBOUND_KEY`（如后台只给一个 key，两个变量填同一个值）。
2. URL 填 `https://getownline.com/api/partners/herosms`。
3. 先做第 6 节自测，再点 **Start testing**，等 HeroSMS 测试通过。
4. 测试通过后点 **Enable sales**。

## 8. 测试

新增 `services/core/scripts/itest/ownline-herosms-cases.ts`（HS1–HS10，已挂进 `run.ts` 的 OwnLine 套件末尾）：

- HS1 入池条件：官方号、已在池、非官方、锁号（服务层与数据库触发器都拒绝）、等码中/60 天内一次性订单、ACTIVE 租约、60 天内释放的租约。
- HS2 OwnLine 排除：一次性号池、整号可售列表、`availableNumber`、锁号/上架触发器；出池后 60 天内仍排除，过期后恢复。
- HS3 GET_COUNT 与 GET_NUMBER 一致；激活中的号码对所有服务都不计数；无号时报 0。
- HS4 30 个并发相同 GET_NUMBER，12 个号码恰好发出 12 次、无重复，其余 NO_NUMBERS。
- HS5 exceptionPhoneSet。
- HS6 FINISH 幂等、不改已结束状态、未知 id、非法状态码。
- HS7 1/3 永久封该服务、4/15 满 4 次封、5 只释放。
- HS8 PUSH_SMS 经真实收信路径入发件箱；本地模拟 HeroSMS 先回 ERROR、再回 502、再 SUCCESS：10 秒后重试、SUCCESS 后不再发；smsId/phone 是数字、带 User-Agent；无激活和激活结束后的短信不推；同一回执重复投递只入一次。
- HS9 HTTP：错误 key 403、gzip 请求与响应、任意 Content-Type、number/activationId 为 JSON 数字、坏 JSON 400、未知 action、开关关闭 404。
- HS10 RENT_SMS/其他国家/其他运营商/未配置服务 → NO_NUMBERS；国家与 any 大小写不敏感；缺字段 → ERROR。

本地运行（Quek 机器，需本机 PostgreSQL 维护账号，端口不能是 5432）：

```powershell
cd D:\ownline-herosms
npm install            # 新工作目录没有 node_modules
$env:ITEST_SITE='ownline'
$env:TEST_DATABASE_ADMIN_URL='postgresql://<管理员>:<口令>@127.0.0.1:<端口>/postgres'
npm run test:integration
npm run typecheck:all
```

Hark 在 SSH 会话里用临时集群（127.0.0.1:15434，测试库为 `ownline_itest_*_itest`，跑完即删）跑过整套 OwnLine 集成测试：本分支最终两轮均为 **123/124**，HS1–HS10 全部通过。剩下的 1 个失败是随机夹具造成的偶发问题，与本改动无关：OTP8（`ownline_number_listings_pkey` 主键冲突）在基线 247dff8 上同样失败（基线 113/114）；OTP10（facebook 取码）只在一轮中出现过。

## 9. 部署清单（Quek 自己执行）

1. 合并：把 `feat/herosms-partner` 合进发布线。线上 `20261202-turnstile-sms` 含 `D:\ownline` 里**未提交**的 Turnstile 改动，合并时 `environment.ts`、`module.ts`、`http-configuration.ts` 可能有小冲突，两边都保留即可。
2. 备份：`pg_dump -Fc` 到 `/srv/ownline/backups/pre-083-<时间>.dump` 并 `pg_restore -l` 核对。
3. 执行 083（与 076 相同做法）：
   ```bash
   cd <release>/services/core/db/migrations
   { echo "SET LOCAL ROLE ownline_owner; SET LOCAL app.site_id = 'ownline';"; cat 083_ownline_herosms_partner.sql; \
     echo "INSERT INTO schema_migrations(version,checksum) VALUES('083_ownline_herosms_partner.sql','$(tr -d '\r' < 083_ownline_herosms_partner.sql | sha256sum | cut -c1-64)');"; } \
   | sudo -u postgres psql -d ownline_sandbox -v ON_ERROR_STOP=1 --single-transaction
   ```
4. 权限：确认 `ownline_app` 对 4 张新表有 SELECT/INSERT/UPDATE、对两个 identity 序列（activations、outbox）有 USAGE（默认权限若没覆盖就手动 GRANT）。
5. 发布：构建 contracts + core，按惯例复制到新 release 目录，先保持 `HEROSMS_ENABLED=false`，重启 `ownline-api` 和 `ownline-worker`，核对 `/api/health` ok/ok/real，`POST /api/partners/herosms` 回 404 `DISABLED`。
6. 号池：用第 5 节方法加入一批号码，`GET /api/ownline/admin/herosms/numbers` 核对。
7. 开启：备份 `runtime.env`，写入 `HEROSMS_ENABLED=true`、两个 key、（确认后的）`HEROSMS_COUNTRY`，重启两个服务。只有一个 `ownline-worker` 在跑即可（发件箱用 SKIP LOCKED，多进程也不会重复推）。
8. 第 6 节自测 → 第 7 节 HeroSMS 后台设置 → Start testing → Enable sales。
9. 若 getownline.com 走 Cloudflare 代理，确认 WAF/Bot 规则不拦 HeroSMS 对 `/api/partners/herosms` 的 POST。
10. 回滚：`HEROSMS_ENABLED=false` 并重启即停用（HeroSMS 请求 404，推送停止）；代码回滚指回上一个 release。083 可以保留（旧代码不读新表）；注意保留号池记录，60 天独占期仍要遵守。

## 10. 待确认 / 后续

- **国家键**：默认 `usa`。HeroSMS 国家表里美国是 id 187（eng `USA`，chn「美国（物理）」），示例里的键是小写英文名（`england`、`italy`），推测为 `usa`，需向 HeroSMS 客服确认后再开卖。
- **RENT_SMS（租用）** 及来电类激活（CALL_*、14/15/16 的租用流程、`estimatedDate`、租用设置 API）未实现，GET_NUMBER 对其回 NO_NUMBERS，GET_COUNT 只报 SMS。
- **运营商**：只报 `any`；请求指定具体运营商时回 NO_NUMBERS。
- **状态 5（退款）** 只释放号码、不封服务；如 HeroSMS 认为退款也应视为「该服务已用过」，改 `BLOCKING_STATUSES` 即可。
- 发件箱复制了短信全文，暂未接入 SMS 保留期清理（`OWNLINE_SMS_RETENTION_DAYS`）。
- 后台目前只有接口，没有页面。
- 出池 60 天冷却按「出池时间」算，比「最后一次 HeroSMS 售出时间」更保守。
