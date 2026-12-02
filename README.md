<div align="center">

# 运策 · EcomOps Agent

**把一份电商运营知识库，变成会干活、能开口的智能体**

合规体检 · 客户画像 · 社群排期 · 全自动客服回复 · 多渠道路由

![node](https://img.shields.io/badge/node-%E2%89%A518-3c873a?style=flat-square)
![deps](https://img.shields.io/badge/runtime%20dependencies-0-blue?style=flat-square)
![license](https://img.shields.io/badge/license-MIT-black?style=flat-square)
![tests](https://img.shields.io/badge/tests-62%20passed-1d7a52?style=flat-square)

[快速开始](#快速开始) · [能力](#能做什么) · [治理机制](#治理机制) · [接入渠道](#接入渠道) · [架构](./docs/ARCHITECTURE.md) · [API](./docs/API.md)

</div>

---

## 这是什么

输入是**一份 2 万字的电商运营知识库**（政策合规、客户画像、社群运营、案例库）。输出是：

1. **一个浏览器控制台**——粘一段详情页文案，秒出合规评分与可发布版本；粘一句客户原话，秒出可发送的回复；
2. **一个手机能装的 PWA**——加到主屏幕，像 App 一样用；
3. **一批聊天机器人**——企业微信、飞书、Telegram、Slack、任意 Webhook，客户消息自动回。

关键差别：它**不是**把知识库塞进提示词然后祈祷模型不胡说。五级消费模型、12 条异议话术、L1—L4 客诉分级、30 余条风险规则，全部编译成结构化表 + 确定性函数。没配大模型也能跑，配了模型只是让表达更自然。

> 离线模式实测：合规评分、意图识别、工单定级、画像分层与在线模式完全一致，因为它们是同一套规则。

<table>
<tr>
<td><img src="docs/screenshots/compliance.png" alt="合规体检" /></td>
<td><img src="docs/screenshots/chat.png" alt="对话" /></td>
</tr>
<tr>
<td align="center">合规体检：评分 + 命中明细 + 可发布改写</td>
<td align="center">对话：客户原话 → 可发送回复 + 依据</td>
</tr>
<tr>
<td><img src="docs/screenshots/ops.png" alt="社群运营" /></td>
<td><img src="docs/screenshots/mobile.png" alt="手机端" /></td>
</tr>
<tr>
<td align="center">社群排期：一日四段 SOP + 合规重点</td>
<td align="center">手机端：可添加到主屏幕</td>
</tr>
<tr>
<td><img src="docs/screenshots/approvals.png" alt="花钱决策审批" /></td>
<td><img src="docs/screenshots/freshness.png" alt="知识新鲜度" /></td>
</tr>
<tr>
<td align="center">花钱决策必须人工签字：检测、审批单、台账</td>
<td align="center">知识保鲜：时效条 + 更新 SOP + 版本台账</td>
</tr>
</table>

## 能做什么

| 场景 | 输入 | 输出 | 依赖的知识 |
|---|---|---|---|
| **合规体检** | 详情页文案 / 直播口播 / 客服话术 | 0—100 评分、命中明细、可直接发布的改写版 | 附录 A 高风险表述、1.6 广告与价格、1.9 类目资质 |
| **客服回复** | 客户原话（可带 DISC/年消费） | 可发送话术 + 意图 + 依据 + 工单等级 | 4.5 异议库、2.3 DISC、附录 B 话术 |
| **客诉分诊** | 投诉内容 | L1—L4、处理人、时限、授权额度、四步法 | 4.6 客诉升级 SOP |
| **客户画像** | 年消费 / 客单价 / DISC / 生命周期 | 画像卡 + 运营策略 + 禁忌 + 边界提示 | 2.2 五级模型、2.3 DISC、2.7 画像卡 |
| **社群排期** | 日期 | 6 段 SOP、四条硬约束、当日自查项、指标、案例 | 3.4 一日 SOP、3.5 内容日历、3.9 指标 |
| **案例检索** | 主题 | 成功案例 / 失败复盘 + 可复用点 | 4.2 / 4.3 |
| **月度自查** | — | 15 项清单，可按日轮换提醒 | 1.6 合规自查表 |
| **知识保鲜** | — | 时效判定、更新 SOP、版本台账、复核留痕 | 1.4 规则版本台账、1.12 政策时间轴 |
| **数据合规** | 文本 / 目的 / 客户 ID | PII 识别与脱敏、同意闸门、查阅与删除 | 1.8 数据与个人信息（个保法映射） |
| **花钱审批** | 一句话动作 | 改价/赔付/投放判定、审批人、时限、审批单 | 4.6 授权梯度（扩展为经营风控） |

### 三条内置红线

- 资质不全的商品，不上架、不直播、不投放。
- 说不清依据的话不说；写不清规则的促销不做。
- 所有对消费者的承诺，都要能被截图、被追溯、被兑现。

具体到代码：`sanitizeReply()` 会拦截每一条外发消息中的绝对化用语、医疗功效、好评返现、私下交易；`composeReply()` 不允许 L1 客服承诺超过 10 元补偿，超限自动改成「已升级处理」。

## 治理机制

自动化的风险不在答得不好，而在**知识过期、数据越界、越权决策**。这三件事都做成了闸门，而不是提示词里的一句"注意合规"。

| 机制 | 拦截点 | 可验证的行为 |
|---|---|---|
| **知识新鲜度** | 复核周期 90 天、过期阈值 180 天 | 界面常驻时效条；`/api/freshness` 返回等级、下次复核日、六个动作的更新 SOP 与版本台账；过期后法规类回答强制带"以官方原文为准" |
| **个人信息保护** | `consentGate()` + 入库前脱敏 | 画像默认无同意 → `403` 并给出条款与告知文案；手机号/身份证/地址在写盘前脱敏；`/api/privacy/customer/{id}` 支持导出与删除 |
| **花钱决策审批** | Agent 入口 / IM 入站 / 话术生成 | 改价、赔付、投放预算一律不开绿灯；"退我 300 块"只回"已登记、X 小时内答复"；审批单可查、可通过、可驳回 |

三个容易踩的细节：

1. **合规体检不会被审批误伤**——"帮我检查好评返现 10 元"是检查请求，不是赔付动作，判定分"强指令/弱指令/问句"三层；
2. **L1 授权内的 10 元不是绕过审批**——系统会留一条 `auto` 记录，防止化整为零；
3. **知识库过期不是弹个提示**——`stale` 状态下对外文案要求人工复核，版本台账能追到每次构建的内容指纹。

```bash
# 知识时效
curl http://127.0.0.1:8787/api/freshness | jq '.status.level, .status.dueDate'
# 花钱动作判定
curl -X POST http://127.0.0.1:8787/api/approvals/inspect \
  -H "Content-Type: application/json" -d '{"text":"给这个客户补偿 200 元"}'
# PII 扫描
curl -X POST http://127.0.0.1:8787/api/privacy/scan \
  -H "Content-Type: application/json" -d '{"text":"电话13812345678"}'
```

完整规则、条款映射与部署方仍需完成的事项见 [docs/GOVERNANCE.md](./docs/GOVERNANCE.md)。

## 快速开始

```bash
cd ecom_agent
node src/server.js
```

打开 <http://127.0.0.1:8787>。**不需要 npm install，不需要 API Key**，运行时零依赖。

接大模型（可选，任一 OpenAI 兼容服务）：

```bash
cp .env.example .env
# 编辑 .env
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=sk-...
LLM_MODEL=deepseek-chat
```

重启后右上角会从「离线规则引擎」变成「LLM · deepseek-chat」。调用失败会自动降级，不会把错误抛给客户。

## 接入渠道

| 渠道 | 怎么用 | 需要的配置 |
|---|---|---|
| 浏览器 / PWA | 直接访问；手机浏览器「添加到主屏幕」 | 无 |
| Telegram | `npm start -- --telegram`，手机搜机器人即可 | `TELEGRAM_BOT_TOKEN` |
| 企业微信 | 自建应用 + 回调 `/api/wecom/callback` | `WECOM_CORP_ID` 等 5 项 |
| 飞书 / Lark | 事件订阅 `/api/feishu/event` | `FEISHU_APP_ID` / `SECRET` |
| Slack | Event Subscriptions `/api/slack/events` | `SLACK_BOT_TOKEN` |
| 任意系统 | `POST /api/webhook/generic` | 可选 `GENERIC_WEBHOOK_SECRET` |

详细步骤（含验签、加密、内网穿透）见 [docs/CHANNELS.md](./docs/CHANNELS.md)。

IM 里还能用运营指令：

```
/plan                     今日排期
/check 全网最低价，七天美白    合规体检
/kb 原价怎么标               查知识库
/case 社群                   找案例
/profile 12000 900 C         生成画像
/ticket 整批货有质量问题       工单分诊
```

## 架构

```
 Web (PWA) ─┐
 Telegram  ─┤   统一入口            ┌── 合规引擎（词表 + 正则 + 改写）
 飞书/企微  ─┼─▶ routeIncoming() ──▶ ├── 运营引擎（异议·画像·排期·分级）
 Slack      ─┤   runAgent()          └── BM25 检索（58 章节）
 Webhook   ─┘         │
                      ▼
            8 个工具 + 意图路由
                      │
          ┌───────────┴───────────┐
      配置了 Key              未配置 Key
      LLM 工具调用循环         确定性规则编排
          └───────────┬───────────┘
                      ▼
        三道闸门：审批拦截 → 同意校验 → 合规过滤
                      ▼
            落库（客户/会话/工单/审批单，入库前脱敏）
```

11 个工具：`kb_search`、`compliance_check`、`rewrite_copy`、`reply_customer`、`classify_ticket`、`customer_profile`、`daily_plan`、`find_cases`、`approval_check`、`knowledge_freshness`、`privacy_check`。

三道闸门在模型之前生效：花钱动作不进模型、未同意的画像不生成、外发前必过合规替换。设计取舍、时序图与扩展点见 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)。

## 目录

```
ecom_agent/
├── src/
│   ├── server.js            HTTP 路由 + Webhook 挂载
│   ├── config.js            环境变量
│   ├── core/                kb / compliance / engine / agent / llm / store / util
│   │                        + approval / privacy / freshness（三道治理闸门）
│   ├── channels/            telegram / feishu / wecom / slack / generic
│   ├── web/                 控制台（PWA，无构建）
│   └── data/                kb.json · rules.json · kb.md · changelog.json
├── scripts/
│   ├── build_kb.py          DOCX → 结构化知识（唯一数据入口）
│   ├── make_icons.py        PWA 图标
│   └── ui_check.js          CDP 界面冒烟（截图 + 控制台错误）
├── tests/
│   ├── run_tests.js         20 项单元测试
│   └── smoke.js             16 项 HTTP 冒烟
├── docs/                    ARCHITECTURE / CHANNELS / API / KNOWLEDGE
├── Dockerfile · docker-compose.yml · .env.example
└── LICENSE (MIT)
```

## 知识库

`src/data/` 下的三个文件由源 DOCX 编译而来：

```bash
python scripts/build_kb.py "电商运营知识库.docx" src/data
```

- `kb.json`：58 个章节块，表格转 Markdown，供 BM25 检索；
- `rules.json`：34 张规则表 + 5 个成功案例 + 2 个失败复盘 + 9 个话术框；
- `kb.md`：人读版，前端「导出 Markdown」即此文件。

更新流程、表结构与检索算法见 [docs/KNOWLEDGE.md](./docs/KNOWLEDGE.md)。

## 测试

```bash
node tests/run_tests.js   # 33 项单元：检索、合规、意图、分级、画像、排期、Agent、三项治理
node tests/smoke.js       # 29 项 HTTP：真实起服务打全部接口
node scripts/ui_check.js  # 界面：CDP 驱动 8 个页面 + 移动端，截图并收集控制台错误
```

`ui_check.js` 需要先启动 Chrome：

```bash
chrome --headless=new --remote-debugging-port=9222 about:blank
```

## 部署

**Docker（推荐）**

```bash
cp .env.example .env   # 填渠道与模型配置
docker compose up -d --build
```

**内网穿透（本地调试企微/飞书）**

```bash
cloudflared tunnel --url http://127.0.0.1:8787
# 把拿到的 https 地址填到平台回调配置里
```

**生产建议**

- 前面挂 Nginx/Caddy 做 HTTPS 与限流；
- 设置 `ADMIN_TOKEN`，避免管理接口裸奔；
- `data/store.json` 定期备份；数据量超过 10 万条时把 `src/core/store.js` 换成 SQLite（接口不变）。

## 数据与隐私

- 渠道只传 openid/chat id，不落手机号；客户档案的 `lastMessage`、会话消息、工单正文在**写盘前**即脱敏（手机号/身份证/银行卡/地址/社交账号）。
- 画像属自动化决策，默认未授权：需 `consent.profile = true` 才生成，拒绝不影响正常购物，也不得据此差别定价。
- 会话默认保留 180 天、客户档案 365 天未互动后清理；支持按客户导出与删除（个保法第 45/47 条）。
- 发送到模型的内容仅限当前对话与检索片段；完全不出境设 `LLM_MODE=offline`。
- 字段级处理清单与 12 项自查：`GET /api/privacy`。

## 免责声明

本项目的合规规则来自所附知识库的整理，**不构成法律意见**。政策口径以监管原文与平台最新规则为准；用于生产前请由法务或合规负责人复核你所在类目的具体要求。案例数据取自公开报道，不代表任何企业经营数据。

## 开源协议

代码以 [MIT](./LICENSE) 协议开源，可商用、可修改、可闭源分发。

`src/data/` 下的知识库内容由使用方提供的文档生成，其著作权与使用范围由该文档权利人决定，不在 MIT 授权范围内——对外分发前请确认你拥有相应内容的使用权。

## 参与贡献

见 [CONTRIBUTING.md](./CONTRIBUTING.md)。欢迎提交新的渠道适配器、行业规则表、以及更准的中文检索方案。

## Roadmap

- [ ] SQLite 存储适配器
- [ ] 会话级多轮记忆与「上次说到哪」摘要
- [ ] 直播间实时字幕合规监控（流式 ASR → 逐句扫描）
- [ ] 向量检索 + BM25 混合召回
- [ ] 钉钉 / 微信公众号 / WhatsApp Cloud 适配器
- [ ] 可视化规则编辑器（不写代码改词表）
