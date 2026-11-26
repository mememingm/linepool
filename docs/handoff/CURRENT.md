# 今日现场

> 更新：2026-11-18；Duplex 正式 PC 登录代码已完成、Mock 演示数据已退役；用户选择暂不配置正式应用，正式接入暂停。

## 当前状态

- 前端 `http://127.0.0.1:5228` / `duplex-web-17372` 保持运行；`/login` 已有「号码提供方登录」，`/agent` 为站内连接与自有号码页。
- `duplex-api-17372`、`duplex-worker-17372` 已停止，不恢复 Mock。正式 API/Worker 未启动，因此当前邮箱登录、PC 登录和业务 API 均暂不可用。
- 正式私有配置 `services/core/.local/duplex-real.env` 已存在：应用编码 duplex，PC base/issuer=`https://pinclode.net/pingcode`，本机库 `127.0.0.1:15433/duplex_sandbox`；PC_CLIENT_SECRET 缺失。用户表单选择 setup=pending，并回复「这个暂时不搞」；不得将该回复当作应用编码。
- 已在该本机库单事务退役 2 条 Mock 连接、下架并人工保留 42 个演示号码、暂停 2 个演示店铺、禁用 3 个演示账号；凭据清空，写审计 DUPLEX_MOCK_RETIRED。本机管理员保留用于后续配置。
- 历史订单 DX2611170001 和禁用演示买家的 800 分余额记录保留；没有删除订单或积分历史。

## 代码与验证

- 正式授权按钮复用共享 /api/pc/auth/start；回调仍由后端返回 /agent，前端已在同站接住，不再将代理回调发向未启动的 5229。买家邮箱登录保留，代理不进入买家工作台。
- `npm run duplex:web:build` 退出 0，包含 contracts 构建、前端类型检查和生产构建；实际浏览器已观察新入口，截图 `output/playwright/duplex-real-login-17372.png`。
- 未启动正式服务或发起真实 PC 登录，未做正式授权闭环验收；共享 Mock 实现保留给其他站点及集成夹具。本轮没有改共享后端源码、执行迁移、运行测试或提交。
- 证据：`services/core/.local/duplex-real-cutover-17372.json`；报告第 12 节；总文档 `RUN-20261118-ownline-17372-duplex-real-login-paused`。

## 后续

用户明确恢复后，先创建并开通正式 PC 应用，将有效 PC_CLIENT_SECRET 写入上述忽略配置。应用编码须与 PC_APPLICATION_ID 一致；首页 `http://127.0.0.1:5228`，回调 `http://127.0.0.1:5228/api/pc/auth/callback`。启动时使用 real 配置并令 LOCAL_SANDBOX=false；再启动单一 Worker 和完成正式登录验收。当前不得填假密钥、恢复 Mock 或把旧运行证据当作当前健康状态。

