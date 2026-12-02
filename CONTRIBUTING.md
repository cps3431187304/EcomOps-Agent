# 贡献指南

感谢你愿意让这个工具变得更好。先看这几条，能省掉一轮返工。

## 开发环境

```bash
git clone <your-fork>
cd ecom_agent
node src/server.js            # 无需 npm install，运行时零依赖
node tests/run_tests.js
```

- Node ≥ 18.17（推荐 22）
- 仅有 Python 脚本（`scripts/build_kb.py`）需要 `python-docx`
- 不新增运行时依赖：这是项目的硬约束，请用 `node:` 内置模块实现

## 提交前自检

```bash
node --check src/server.js
node tests/run_tests.js
node tests/smoke.js
```

改动了界面时，补跑：

```bash
chrome --headless=new --remote-debugging-port=9222 about:blank
node scripts/ui_check.js      # 会输出 10 张截图，并报告控制台错误
```

## 可以贡献什么

### 1. 新的渠道适配器

1. 新建 `src/channels/<name>.js`，实现：收消息 → `routeIncoming()` → 回发；
2. `src/server.js` 挂一条路由，`src/config.js` 加配置与 `activeChannels()` 判断；
3. `src/web/app.js` 的 `CHANNEL_INFO` 补接入说明；
4. `docs/CHANNELS.md` 补一节，包含验签、加密、权限、调试方法；
5. 渠道必须做**签名校验**与**消息去重**，否则不接受合并。

### 2. 行业规则表

如果你有某一类目（食品、化妆品、医疗器械、跨境）的合规清单：

1. 在 `scripts/build_kb.py` 的 `TABLE_MAP` 里加映射；
2. 更新 `src/data/rules.json` 与 `src/data/kb.json`；
3. 在 `tests/run_tests.js` 加一条断言，锁住条数。

### 3. 话术与案例

在源 DOCX 里补充，然后重跑构建脚本，并在 `docs/KNOWLEDGE.md` 记录版本变化。不要直接手改 JSON——下次构建会被覆盖。

### 4. 检索改进

`src/core/kb.js` 目前是 BM25 + 中文二元组。欢迎提交：

- 同义词表 / 拼音纠错；
- 向量召回 + 融合排序；
- 更好的片段抽取。

任何改动都要给出 `tests/` 里的检索用例前后对比。

## 代码风格

- ES Modules，无构建步骤；浏览器端不用框架
- 中文注释，解释「为什么」而不是「做了什么」
- 函数保持可测试：纯逻辑放 `core/`，I/O 放 `server.js` 与 `channels/`
- 错误不静默：要么抛出，要么 `console.warn` 带上下文

## 合规相关内容的要求

这是电商合规工具，**不能有猜测性表述**：

- 引用法规必须能对应到知识库中的具体章节或官方原文链接；
- 不新增没有出处的数字、比例、案例结论；
- 风险词表新增条目必须写明依据（附录 A 或具体法条）；
- 测试用例要覆盖「应当命中」和「不应误报」两侧。

## 治理红线（不接受绕过）

三道闸门是产品的核心承诺，任何 PR 都不得：

1. **新增自动执行花钱动作的路径**：改价、赔付、投放预算必须经 `approval.js` 判定并在超授权时拦截，不接受"老板说可以自动"这类理由；
2. **绕过同意闸门**：画像与营销必须走 `consentGate()`，不得为了演示方便默认 `true`；
3. **在写盘或外发前跳过脱敏**：新增存储字段若含个人信息，必须过 `redact()`；
4. **新增渠道时绕开 `routeIncoming()`**：它是审批、脱敏、工单归档的统一入口，直连 `runAgent()` 会漏掉治理逻辑。

评审时这几条是硬门槛，见 [docs/GOVERNANCE.md](./docs/GOVERNANCE.md)。

## 提交信息

```
feat(channel): 增加钉钉适配器
fix(compliance): 修复「全网最低」被拆成两条命中
docs(knowledge): 补充化妆品类目资质来源
```

## 行为准则

参与本项目即表示同意遵守 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)。
