# LP 多域名代理店铺方案（v0.2）

**版本：** v0.2｜**日期：** 2026-11-09｜**基于：** v0.1 讨论稿 + 2026-11-09 讨论结论
**范围：** 仅 LinePool（LP）。ONCE 暂不实施，后续可复用同一模型。
**定位：** 一套 LP C 端代码服务多个销售域名。PC 只负责认证 B 端代理；LP 负责店铺、域名、店铺价格，以及消费者账号归属。

> 本文是设计方案，**不授权**任何数据库创建、迁移、导入、种子数据或真实上游/支付接入。实施前须按 `docs/handoff/lp-once-v41-master-plan.md` 获得具体授权。

---

## 0. 相比 v0.1 的变化

| 项 | v0.1 | v0.2 |
|---|---|---|
| 店铺表命名 | `storefront` | 改为 **`shops`**。现有 `storefronts` 表实际表示"站点"（linepool / once），保持原义不动 |
| 收款支付 | 待定 | **本期不做**。代理店铺只开放注册、登录和浏览 |
| C 端账号 | 倾向共用站点账号 | **按店铺隔离**：同一邮箱可在不同店铺各注册一次 |
| 代理账号与消费者账号 | 未区分 | **分开设计**：代理走 PC SSO，账号在官方范围；消费者账号属于某个店铺 |
| 账号归属 | 未明确 | **归属于店铺，不归属于域名**；换域名不影响客户 |
| 直营客户 | 未明确 | 用 `shop_id = NULL` 表示官方/直营范围，**现有数据一行不改** |
| 唯一约束 | 直接改成 `UNIQUE(shop_id,email)` | **两步兼容迁移**，先加字段，代码改完后再换约束 |

---

## 1. 已确认的决定

- **D1** 多个代理域名指向同一套 LP C 端应用；服务端按经过验证的 Host 识别店铺，不为每个代理复制站点或数据库。
- **D2** 支付和收款本期不做。代理店铺不能充值、不能用积分消费、不能下单。
- **D3** PC 代理账号和 C 端消费者账号分开：
  - 代理通过 PC 可信 `site + applicationCode + issuer + subject` 识别身份，只在 **LP 官方域名** 登录代理后台；
  - 消费者在店铺域名注册和登录，账号按 `shop_id` 隔离。
- **D4** 消费者归属于 Shop，不归属于域名。换域名只改"域名 → 店铺"的绑定，客户、数据和历史不变，不需要重新注册。
- **D5** 直营（LP 官方域名）消费者和管理员、PC 代理一样，都是 `shop_id = NULL`（官方范围）。现有用户不做数据回填。
- **D6** 不为了实现店铺级唯一性一次性改掉全局 `UNIQUE(email)`；采用第 6 节的两步兼容迁移。

---

## 2. 本期范围

**做：**
1. 店铺、域名、店铺价格的数据模型
2. 按 Host 解析请求范围：官方 / 某个店铺 / 未知
3. 代理在 LP 官方域名的后台：管理店铺资料、域名（添加、验证、设为主域名、停用）和店铺价格
4. 店铺域名上的消费者注册、登录、找回密码、修改资料，以及按店铺价格浏览商品
5. 平台管理员：停用店铺、审核域名改绑、查看全部店铺
6. 动态 Origin 白名单、反向代理和证书接入方案（基础设施配合）

**不做：**
- 任何支付、收款、充值，以及店铺内下单和交付
- 代理客户站内交易、批发、库存分发、结算（v4.2 中保持停用，历史表保留）
- 在代理域名登录代理后台或管理员后台
- 跨店铺单点登录或共享 Cookie
- ONCE 的多店铺
- 真实 PC、SIP 或支付接入（继续用 Mock）

---

## 3. 身份与入口

| 访问者 | 身份来源 | `users` 行特征 | 可登录的域名 | 进入页面 |
|---|---|---|---|---|
| 平台管理员 | 本地邮箱密码，或 PC SSO + 本站精确 ADMIN 授权 | `shop_id IS NULL`，`role='ADMIN'` | 仅 LP 官方域名 | 管理后台 |
| PC 代理（B 端） | PC SSO 可信 subject（`pc_agent_identities`） | `shop_id IS NULL`，`auth_kind='PINCLODE'` | 仅 LP 官方域名 | 代理后台（本人店铺） |
| 直营消费者 | 本地邮箱密码 | `shop_id IS NULL`，`auth_kind='LOCAL'`，`role='USER'` | 仅 LP 官方域名 | 现有 C 端 |
| 店铺消费者 | 本地邮箱密码 | `shop_id = <店铺>`，`auth_kind='LOCAL'`，`role='USER'` | 仅本店铺的有效域名 | 店铺 C 端 |

现状核对（2026-11-09，主工作区）：
- 四类账号**都存在同一张 `users` 表**。
- PC 代理使用自动生成的 `{uuid}@pinclode.invalid` 占位邮箱，不会和真实邮箱冲突（`src/pc/authorization.ts:158`）。
- `users.email` 在 `001_initial.sql:3` 定义为全局 `UNIQUE`。
- 本地管理员授权 `admin:grant --email` 按邮箱查 LOCAL 账号（`scripts/admin-grant.ts:153`）。

**代理"管理店铺"入口：** 店铺页面可以放一个不显眼的入口，跳到 LP 官方登录页。PC SSO 继续只用**一个**已登记的官方回调地址。登录后的跳转目标只取服务端保存的登录意图，不接受 URL 参数指定的外部地址。

---

## 4. 请求链路：按 Host 解析范围

```
浏览器 → aaaa.com
  → 可信反向代理（终止 TLS，用真实 Host 覆盖 X-Forwarded-Host）
  → LP 前端静态资源 + 同源 /api
  → API：ScopeResolver(Host) → { kind: OFFICIAL } | { kind: SHOP, shopId } | UNKNOWN
```

规则：
1. **只信任来自 `TRUSTED_PROXY_IPS` 的转发头**（现有 `trust proxy` 配置）。其他来源的 `X-Forwarded-Host` 一律忽略。
2. 主机名规范化：转小写、IDN 转 punycode、去端口、去末尾的点。
3. 官方域名来自部署配置（环境变量列表），**禁止**被任何店铺绑定。
4. 店铺域名只有在 `shop_domains.status IN ('ACTIVE','REDIRECTING')` 且店铺为 `ACTIVE` 时才有效：
   - `ACTIVE`：进入店铺；
   - `REDIRECTING`：301 跳转到店铺的主域名。
5. 未知、未验证、已停用的域名一律返回中性的 404 页面，不暴露 LP 品牌，也不进入任何业务。
6. 解析结果可以短时缓存（建议 30–60 秒），域名或店铺状态变化时主动失效。
7. **前端不能传入 `shopId` 或 `agentId` 决定范围**。所有带范围的接口都只用服务端的解析结果。
8. 前端调用同源 `/api`（`aaaa.com/api`），不跨域调用 `api.linepool.com`，避免第三方 Cookie 问题。

---

## 5. 数据模型（拟新增，尚未实现）

迁移编号：截至 2026-11-09，主工作区和所有 worktree 的最大编号是 **047**。执行时必须重新核对，在最大值上加 1，不回填 027 的空缺。

### 5.1 `shops`

| 字段 | 说明 |
|---|---|
| `id uuid PK` | |
| `site_id text NOT NULL REFERENCES storefronts(id)` | 本期加 `CHECK (site_id='linepool')` |
| `agent_id uuid NOT NULL UNIQUE REFERENCES agents(id)` | 本期一个代理一个店铺 |
| `connection_id uuid NOT NULL REFERENCES upstream_accounts(id)` | 必须是该代理本人的连接 |
| `name text`、`contact_note text` | 店铺展示名；可选联系方式说明（见 10.3） |
| `status text` | `ACTIVE` / `SUSPENDED` / `CLOSED` |
| `created_at`、`updated_at` | |
| `UNIQUE(id, connection_id)` | 预留给以后订单表做复合外键，保证订单资源来自本店连接 |

触发器约束：
- `connection_id` 对应的 `upstream_accounts.owner_kind='AGENT'`，且 `agent_id` 等于 `shops.agent_id`、`storefront_id` 等于 `site_id`；
- `agent_id`、`connection_id`、`site_id` 创建后不可修改。

直营**不建** shop 记录，用 `shop_id = NULL` 表示（D5）。

### 5.2 `shop_domains`

| 字段 | 说明 |
|---|---|
| `id uuid PK` | |
| `shop_id uuid NOT NULL REFERENCES shops(id)` | |
| `hostname text NOT NULL UNIQUE` | 规范化后的主机名；**全局唯一，行永不删除** |
| `status text` | `PENDING` → `VERIFIED` → `ACTIVE`；可变为 `REDIRECTING` → `DISABLED` |
| `is_primary boolean` | 部分唯一索引：每个店铺最多一个 `ACTIVE` 主域名 |
| `verification_token_hash text` | DNS TXT 验证值的摘要 |
| `verified_at`、`activated_at`、`redirect_until`、`disabled_at` | |

`hostname` 全局唯一且行不删除，意味着一个域名一旦绑过某个店铺，就不能被另一个店铺直接重新绑定（见第 7 节）。

### 5.3 `shop_offer_prices`

| 字段 | 说明 |
|---|---|
| `shop_id`、`offer_id`（引用现有 `offers`） | |
| `amount_minor bigint`、`currency text` | 代理的展示价格。**不是积分**，本期只展示 |
| `enabled boolean`、`version bigint`、`updated_at` | 价格改动保留版本，以后订单可做快照 |

本店可售商品 = 平台 `offers` 中 **该店连接的能力和资源能交付** 的部分。实施前要先核对 `offers` 和 PC 连接资源（`phone_numbers.upstream_account_id`、`pc_capabilities`）之间的对应方式，不能从直营或其他连接兜底。

### 5.4 `users.shop_id`

见第 6 节。

### 5.5 以后的订单（本期不建）

后续开放交易时，订单至少要记录 `shop_id`、`connection_id`、价格和商品快照、消费者 `user_id`，并用复合外键 `(shop_id, connection_id) → shops(id, connection_id)`。域名只作为审计快照，**不参与归属判断**。

---

## 6. 账号兼容迁移（两步）

### 第一步：只加字段，不改唯一约束（迁移 M1，可与 5.1–5.3 放在同一个迁移）

```sql
ALTER TABLE users ADD COLUMN shop_id uuid REFERENCES shops(id);
ALTER TABLE users ADD CONSTRAINT users_shop_scope_shape
  CHECK (shop_id IS NULL OR (auth_kind = 'LOCAL' AND role = 'USER'));
CREATE INDEX users_shop ON users(shop_id) WHERE shop_id IS NOT NULL;
```

- 所有现有行都是 `NULL`，行为完全不变。
- 店铺账号在数据库层面就不可能是管理员或 PC 代理。
- 还需要加一个触发器：`shop_id` 创建后不可修改，避免账号在店铺之间被"搬家"。
- 这一阶段全局 `UNIQUE(email)` 仍然有效：同一邮箱暂时不能跨店注册。可以先上线，**功能正确，只是限制更严**。

### 代码改为按范围处理（在第一步和第二步之间完成）

所有依赖邮箱唯一的地方都改成"邮箱 + 范围"。已查到的位置：

| 位置 | 现状 | 改为 |
|---|---|---|
| `src/authentication.ts:64` 登录 | `WHERE u.email=$1 AND auth_kind='LOCAL'` | 加 `AND u.shop_id IS NOT DISTINCT FROM $scope` |
| `src/authentication.ts:76` 注册 | `ON CONFLICT(email) DO NOTHING` | 改成普通 INSERT 并捕获 `23505 unique_violation` 返回 `EMAIL_EXISTS`；写入 `shop_id = $scope`。**两种约束状态下都能工作**，所以不需要和第二步同时发布 |
| `src/password-recovery.ts:27` 找回密码 | `WHERE email=$1 AND auth_kind='LOCAL'` | 加范围条件；重置链接用该店铺的**当前主域名**生成 |
| `updateProfile` 修改邮箱 | 依赖全局唯一 | 唯一性检查加范围 |
| `scripts/admin-grant.ts:153` | `WHERE email=$1 AND auth_kind='LOCAL'` | 加 `AND shop_id IS NULL`，店铺账号永远不能被授权为管理员 |
| `db/demo-seed.ts:65` | `ON CONFLICT(email)` | 官方范围的 demo 账号，改成和注册相同的写法 |
| `src/administration.ts` 管理员用户列表和搜索 | 无范围 | 显示所属店铺，支持按店铺筛选 |
| 会话校验 `getSession` | 只核对 token | 额外核对 `user.shop_id` 等于当前请求解析出的范围，否则视为未登录（Cookie 本来就按域名隔离，这里是纵深防御） |

执行前再全局搜索一遍 `email`、`ON CONFLICT`，确认没有遗漏（包括 `scripts/import-once.ts` 等脚本）。

### 第二步：替换约束（迁移 M2）

```sql
-- 执行前先查实际约束名，001 默认应为 users_email_key
ALTER TABLE users DROP CONSTRAINT users_email_key;
CREATE UNIQUE INDEX users_email_official ON users(email) WHERE shop_id IS NULL;
CREATE UNIQUE INDEX users_email_per_shop ON users(shop_id, email) WHERE shop_id IS NOT NULL;
```

- 在同一个事务中执行。官方范围的唯一性不变，店铺内也唯一。
- 回滚条件：只有在不存在"同一邮箱跨店"的数据时，才能恢复全局唯一。一旦店铺开放注册，原则上不再回滚。
- 发布顺序：M1 → 代码改为按范围处理并上线 → 核对无遗漏 → M2 → 开放店铺注册。

---

## 7. 域名生命周期与换域名

```
PENDING ──(DNS TXT 验证通过)──▶ VERIFIED ──(证书就绪 + 代理启用)──▶ ACTIVE
ACTIVE ──(换成新主域名)──▶ REDIRECTING ──(到期 redirect_until)──▶ DISABLED
任意状态 ──(代理停用 / 管理员停用)──▶ DISABLED
```

- **验证控制权：** 代理添加域名后，系统生成 TXT 记录值，服务端查到才算验证通过。只填写域名不会启用。
- **证书：** 建议用支持按需签发的反向代理（例如 Caddy on-demand TLS），签发前回调 LP 内部接口，只对 `VERIFIED` / `ACTIVE` / `REDIRECTING` 状态的域名放行，防止任意域名指过来就签证书。
- **换域名（D4）：**
  1. 代理添加并验证 `newaaaa.com`；
  2. 设为主域名：新域名变为 `ACTIVE + is_primary`，旧域名变为 `REDIRECTING`，默认保留 30 天，可配置；
  3. 访问旧域名时 301 跳转到新域名的相同路径；
  4. 到期后旧域名变为 `DISABLED`。
- **对客户的影响：**
  - 账号、资料和以后的订单都挂在 `shop_id` 上，**不受影响，不需要重新注册**；
  - Cookie 绑定在域名上，客户在新域名需要**重新登录一次**；
  - 找回密码等邮件里的链接一律用当前主域名。
- **防止改绑：** `hostname` 全局唯一且行不删除，已经停用的域名不能被另一个店铺直接认领。确实需要转让时，由平台管理员审核后处理，审核记录留痕。这样可以避免接手旧域名的人冒充原店铺、钓鱼原店铺的客户。
- **店铺停用：** 店铺 `SUSPENDED` 后，它所有的域名都返回中性页面，客户无法登录。数据保留，恢复后可以继续使用。

---

## 8. 认证与会话

- **代理：** 沿用现有 PC SSO 流程（state / PKCE / 服务端兑换）。会话只在官方域名，后台接口只能操作本人 `agent_id` 对应的店铺（从会话推导，不接受参数）。
- **店铺消费者：** 注册、登录、找回密码、修改资料都带服务端解析出的 `shop_id`。错误提示保持中性，不暴露其他店铺或 LP 的存在。
- **Cookie：** 保持现在的 host-only（不设置 `domain`），`httpOnly` + `SameSite=Lax` + 生产环境 `Secure`。
- **Origin 校验和 CORS：** 现在的 `SELF_SERVICE_ORIGINS` / `WEB_ORIGIN` 是静态环境变量，需要改为"官方 Origin ∪ 所有有效店铺域名的 `https://` Origin"，从数据库读取并缓存。另外要求请求的 Origin 主机名**等于**当前解析出的 Host，防止 A 店的页面调用 B 店的接口。
- **邮件：** 发件人显示名和邮件内容按店铺区分，不出现 LP 品牌。SMTP 通道本期沿用一套。

---

## 9. 权限隔离与资金红线

1. **积分禁用（D2，必须在数据库访问的入口处拦截）：**
   - 现有登录查询使用 `JOIN point_accounts`，为了兼容，店铺账号注册时**仍然创建** `point_accounts`；
   - `points-wallet.ts` 的 `lockPointAccount()` 是所有积分操作的入口，在里面增加 `users.shop_id IS NULL` 的检查，否则返回 `SHOP_PAYMENT_DISABLED`；
   - 充值、下单接口对店铺范围的请求一律拒绝（新增 Guard 或扩展现有 `SelfServiceGuard`）；
   - 平台的 SELF_SERVICE 连接不得为任何店铺消费者提供资源。
2. **代理后台：** 店铺、域名、价格的所有读写都按 `agent_id = 会话代理` 过滤，接口不接受 `shopId` 参数。
3. **代理能看到的消费者数据：** 本期只提供本店注册数，以及脱敏列表（显示名、邮箱掩码、注册时间）。是否开放完整邮箱见 10.2。
4. **管理员：** 管理员后台可以查看所有店铺、域名、店铺账号，可以停用店铺、审核域名转让。店铺账号永远不能被授予管理员（第 6 节的 CHECK 加上 admin-grant 的过滤）。

---

## 10. 风险与待定事项

### 10.1 已识别的风险

| 风险 | 应对 |
|---|---|
| Host 头伪造 | 只信任可信代理的转发头；未知 Host 返回 404 |
| 任意域名签证书 | 签发前回调接口，只放行已验证的域名 |
| 漏改依赖邮箱唯一的代码 | 第 6 节两步迁移 + M2 前全局搜索核对 |
| 店铺账号误用积分 | 在 `lockPointAccount` 这一入口拦截 + 接口 Guard |
| 白标暴露 LP | 页面标题、邮件、错误文案、响应头都按店铺区分；404 页保持中性 |
| 旧域名被他人接手 | 域名全局唯一且不删除，转让需管理员审核 |
| 代理只能展示无法成交，业务价值有限 | 已接受（D2），阶段三再定支付 |

### 10.2 待定（不阻塞阶段一、二）

1. 代理能否看到本店消费者的完整邮箱？涉及个人信息，建议默认脱敏。
2. 一个代理能否开多个店铺？本期 `agent_id UNIQUE`，以后放开需要单独评估连接资源的分配方式。
3. 旧域名的跳转保留期：默认 30 天，是否可以由代理自行设置？
4. 店铺品牌化范围：Logo、主题色、页脚等，必须在 LP 上游视觉组件已有的 props 范围内，不改 vendor 组件。

### 10.3 产品提示

不能交易的情况下，店铺页面可以展示代理填写的"联系方式说明"（`contact_note`），由代理在站外自行沟通。平台不经手任何款项，也不在站内开通资源。这一功能是否开放需要产品确认；不开放就不展示这个字段。

---

## 11. 分阶段与验收

### 阶段一：设计评审（本文）
- 验收：D1–D6 和本文数据模型确认；迁移编号和约束名核对完毕；先完成原有真实短信链路的验收，不抢占当前任务。

### 阶段二：最小实现（2–3 个代理，本地 Mock 环境）
1. M1 迁移：`shops`、`shop_domains`、`shop_offer_prices`、`users.shop_id`（需要针对具体本地数据库的执行授权）
2. 按 Host 解析范围、动态 Origin 校验、会话范围校验
3. 认证代码改为按范围处理（第 6 节表格中的全部位置）
4. 代理后台：店铺资料、域名管理（DNS 验证用 Mock）、店铺价格
5. 店铺 C 端：注册、登录、找回密码、浏览店铺价格；积分和下单入口全部关闭
6. M2 迁移：替换邮箱唯一约束，开放店铺注册

验收要点（按项目规则，以 build / typecheck 和人工演示为证据，不运行测试脚本）：
- 同一邮箱能在 A 店和 B 店各自注册，在官方域名上仍然唯一；
- A 店的账号无法登录 B 店或官方域名，管理员和代理无法在店铺域名登录；
- A 店换域名后，原有账号在新域名可以登录，旧域名 301 跳转；
- 店铺账号无法充值、消费积分或下单；
- 代理后台只能看到和修改自己的店铺；
- 未知或已停用的域名返回中性 404。

### 阶段三：销售闭环（另行立项）
确定支付和收款模式后，再做店铺下单、交付、退款和售后、统计（订单表按 5.5 设计），之后再复用到 ONCE。

---

## 12. 依据

- 对话结论（2026-11-09）：支付暂不做；接受按店铺隔离账号；代理和消费者账号分开；账号归属于店铺不归属于域名；直营用 `shop_id = NULL`。
- 代码核对（主工作区 `D:\llinepool`，2026-11-09）：
  - `services/core/db/migrations/001_initial.sql:3`：`users.email` 全局唯一
  - `services/core/db/migrations/031_storefront_upstream_accounts.sql`：`storefronts` 表示站点
  - `services/core/db/migrations/041_pc_connections.sql`：`pc_agent_identities`、`pc_agent_owner`、`pc_self_service_owner`、`guard_pc_connection()`
  - `services/core/src/pc/authorization.ts:158`：PC 代理使用 `.invalid` 占位邮箱
  - `services/core/src/authentication.ts`、`src/password-recovery.ts`、`scripts/admin-grant.ts`、`db/demo-seed.ts`：依赖邮箱唯一的位置
  - `services/core/src/environment.ts`：静态 Origin 配置，Cookie 为 host-only
  - `services/core/src/points-wallet.ts`：`lockPointAccount()` 是积分操作的入口
- 上游依据：《应用接入文档 · PinClode》中的 SSO、回调校验和本人号码访问说明；其中没有域名映射、管理员角色或多店铺接口。
- 工程背景：`docs/handoff/lp-once-v41-master-plan.md` v4.2。

**本文是架构方案，不是数据库操作或功能实施的执行授权。**
