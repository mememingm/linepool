# Westripa Platform（GetOwnLine & NoonPing 统一主线）

本仓库为 **GetOwnLine**（`SITE_ID=ownline`，美国实体 SIM 长期专属号，只收不发）与 **NoonPing**（`SITE_ID=duplex`，美国专属实体号双向短信/彩信/SIP 语音/AI 副驾与 B2B 团队工作区）的统一 Monorepo 主线。使用 React + Vite、NestJS、PostgreSQL、Flutter，前后端通过 `@westripa/contracts` 共享 TypeScript / Zod 契约。

## 目录导航

| 目录 | 内容与用途 |
| --- | --- |
| `packages/contracts/` | `@westripa/contracts` 共享 TypeScript / Zod 契约 |
| `services/core/` | `@westripa/platform-core` 双站共享 NestJS API、Worker 与 PostgreSQL 迁移（`001..094`） |
| `apps/ownline-web/` | 双站共享 React 前端（`VITE_SITE=ownline` 构建 GetOwnLine；`VITE_SITE=duplex` 构建 NoonPing） |
| `apps/duplex-web/` | NoonPing 独立 Web 实验前端（`@duplex/web`） |
| `apps/ownline_app/` | 双端共享 Flutter Android 客户端（OwnLine 默认 `net.ownline.app`；`DUPLEX_APP=1` 构建 `com.noonping.app`） |
| `deploy/` | Linux 部署说明与 Nginx / systemd / App 发布模板 |
| `docs/` | 当前运行态快照（`docs/STATE.md`）与专题文档 |

`apps/ownline-web/src/vendor/`、`apps/ownline-web/public/`、`apps/ownline-web/catalog/` 和 `*upstream-lock.json` 为只读上游基线，整理目录时须保留这些资源及许可证。

## 启动与构建

需要 Node.js 22+。在仓库根目录统一安装、类型检查与构建：

```sh
npm ci
npm run typecheck:all
npm run build:all
```

- **GetOwnLine 本地开发**：`npm run ownline:api:dev`（3030）、`npm run ownline:worker:dev`、`npm run ownline:web:dev`（5198）
- **NoonPing 本地开发**：`npm run duplex:api:dev`（3060）、`npm run duplex:worker:dev`、`VITE_SITE=duplex npm run ownline:web:dev`
- **双站前端构建**：
  - GetOwnLine：`npm run ownline:web:build`（自动执行 OwnLine SEO 预渲染）
  - NoonPing：`VITE_SITE=duplex npm run ownline:web:build`（自动执行 `noonping-seo.mjs`）

API 运行入口为 `services/core/dist/core/src/main.js`，前端构建产物位于 `apps/ownline-web/web-dist/`。本地 `output/`、`tmp/`、环境配置和数据库目录不属于发布文件。
