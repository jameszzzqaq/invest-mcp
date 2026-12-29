# invest-mcp

本仓为独立的 Cloudflare Worker。只处理 `/mcp` 和 `/mcp/health`。遵守工作区跨仓契约，保持其余仓库只读。

- 每次请求独立鉴权和创建 MCP 传输对象。公开调用仅使用聚合站。个人查询仅向配置的行情源发送 X-API-Key，禁止跟随重定向、记录凭据或存储个人持仓。
- 修改看板字段映射时核对上游生成器和公开样本，保留数据日、未知值与回退来源。更新 tests/fixtures.json 时只截取公开数据。
- 使用 Node.js 24。提交前执行 `npm ci`、`npm test`、`npm run typecheck`、`npm run test:live` 和 `npx wrangler deploy --dry-run`。本地协议检查见 README。
- 配置远程后，提交和推送前先执行 `git pull --rebase origin main`。推送、设置远程密钥和部署须经人工确认。
