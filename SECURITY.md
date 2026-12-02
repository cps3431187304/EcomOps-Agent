# 安全策略

## 报告漏洞

请**不要**公开提 issue。通过以下任一方式私下联系维护者：

- 邮件：security@example.com（替换为你的实际邮箱）
- GitHub Security Advisories：仓库 → Security → Report a vulnerability

请在报告中包含：版本、复现步骤、影响范围、是否已有公开利用。我们会在 7 个工作日内响应。

## 部署方需要自己处理的安全项

本仓库是一个**可自托管的单进程服务**，安全边界由部署方式决定。上线前请确认：

1. **HTTPS**：渠道回调（企微/飞书/Slack）必须走 HTTPS，前面挂 Nginx/Caddy。
2. **管理接口鉴权**：设置 `ADMIN_TOKEN`，否则 `/api/*` 对任何能访问端口的人开放。
3. **端口暴露**：不要直接把 8787 暴露到公网；用反向代理只转发需要的路径。
4. **密钥管理**：`.env` 不要提交到仓库（已在 `.gitignore` 中）；生产环境用 Secret 管理。
5. **数据备份与保留**：`data/store.json` 含客户会话与工单，按业务最短必要期限保存。
6. **模型数据出境**：使用境外的模型服务时，注意个人信息与订单数据的跨境传输要求。
7. **权限最小化**：企微/飞书应用只申请收发消息所需权限，不要开通通讯录全量读取。

## 已实现的防护

| 项 | 实现 |
|---|---|
| 企微回调验签 | SHA1 排序签名 + AES-256-CBC 解密，校验 receiveid |
| 飞书加密事件 | `sha256(encrypt_key)` 派生密钥解密，校验 verification token |
| Slack 验签 | HMAC-SHA256 `v0:timestamp:body`，5 分钟时间窗 |
| 通用 Webhook | `x-signature = sha256(secret + body)`，定长比较 |
| Telegram | 可选 `X-Telegram-Bot-Api-Secret-Token` |
| 消息去重 | 按 event_id / MsgId / update_id，5 分钟窗口 |
| 路径穿越 | 静态文件解析后校验必须位于 `src/web/` 内 |
| 请求体大小 | 默认上限 1 MB |
| 外发内容 | 红线词替换 + 越权承诺拦截 |
| 存储 | 原子写（临时文件 + rename），避免半截 JSON |

## 已知边界

- 单文件 JSON 存储不适合多实例并发写；水平扩展请先替换 `store.js`。
- 规则引擎基于词表与正则，存在漏报（新话术变体）与误报（正常语义被替换），生产使用需人工复核抽检。
- 未做速率限制；公网部署时请在反向代理层加限流，防止被刷。
