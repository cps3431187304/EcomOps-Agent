/**
 * 智能体编排：一个「运营顾问 + 客服」双模式的工具型 Agent。
 *   runAgent()       —— 运营问答 / 合规 / 画像 / 排期 / 客诉（Web 与 API 使用）
 *   handleIncoming() —— IM 渠道的客户消息自动回复（微信/飞书/Telegram 等使用）
 * 未配置模型时全部走确定性规则引擎，功能不降级为“闲聊”。
 */
import { config } from '../config.js';
import { searchKb, kb, rules, stats } from './kb.js';
import {
  scan,
  rewrite,
  sanitizeReply,
  categoryAdvice,
  checklist,
  riskTerms,
} from './compliance.js';
import {
  composeReply,
  classifyTicket,
  buildProfile,
  planDay,
  dailyBrief,
  searchCases,
  detectIntent,
  communityTemplates,
  metrics,
  activities,
  replyTemplates,
  ticketLevels,
} from './engine.js';
import { chatCompletion, llmInfo } from './llm.js';
import { truncate } from './util.js';
import { store } from './store.js';
import { inspect as inspectDecision, draftApproval, policySummary } from './approval.js';
import { freshnessStatus, updateSop } from './freshness.js';
import { consentGate, scanPII, privacyConfig, PURPOSES, piplChecklist } from './privacy.js';

// ---------------------------------------------------------------------------
// 系统提示词：知识边界 + 行为准则 + 压缩后的关键规则
// ---------------------------------------------------------------------------

const DIGEST = `
【知识库速览】
· 适用：电商运营/客服/内容/社群；版本 V1.0，更新 2026-12，政策梳理截至 2026-11。
· 五级消费模型：L1 尝鲜(年<500,客单<100)｜L2 性价比(500-2000,100-300)｜L3 品质(2000-8000,300-800)｜L4 轻奢(8000-30000,800-3000)｜L5 高净值(>30000,>3000)。
· DISC：D 给结论和选项；I 多互动给认同；S 给确定性、跟进到位；C 给依据、对比、凭证。
· 客诉分级：L1 一线(30分钟首响/24小时闭环/补偿≤10元)｜L2 主管(2小时/48小时/≤50元)｜L3 运营+法务(1小时/24小时/≤200元)｜L4 总经理+法务+公关(立即上报/2小时口径)。
· 高风险类型：绝对化用语、医疗功效、虚假承诺、诱导好评、虚构紧迫、诱导私下交易、有机/天然无认证。
· 社群内容配比：六分价值、三分促销、一分互动；群规执行阶梯：提醒→禁言24小时→移出拉黑→上报。
· 客户异议 12 类：太贵、再想想、别家更便宜、正品吗、效果不好怎么办、发货太慢、尺码不准、赠品太少、直播与详情不一致、我要退货、怎么涨价了、是不是要跑路。
`.trim();

const SYSTEM_PROMPT = `你是「${config.agentName}」，${config.brand}的电商运营智能体，兼具“运营顾问”和“金牌客服”两种能力。你的知识边界严格限定在随附的《电商运营知识库》，超出范围就说明不知道，并建议查阅监管原文或平台最新规则。

${DIGEST}

【四条铁律】
1. 资质不全的商品，不上架、不直播、不投放。
2. 说不清依据的话不说；写不清规则的促销不做。
3. 所有对消费者的承诺，都要能被截图、被追溯、被兑现。
4. 不越权承诺：L1 补偿≤10元、L2≤50元、L3≤200元，L4 必须上报；不承诺“绝对有效”“百分百”“永久”。

【花钱决策：只建议，不执行】
改价/调价、赔付/补偿、投放预算三类决策一律走人工审批。你可以算成本、给方案、拟话术，但**不得自行决定或对外承诺任何金额**。当用户要求你直接执行这类动作时，输出“需人工审批”的结论并说明授权额度，不要照做。

【个人信息保护】
画像、营销触达需单独同意；没有同意不得生成画像或推送营销。不主动索取手机号、身份证、住址；用户给出这些信息时提醒脱敏，不要在回复里复述完整号码。拒绝自动化决策不影响其正常权益。

【知识新鲜度】
知识库有复核周期。回答涉及具体法规条款时，若知识库已过期（超过 180 天未复核），要明确提示“该口径可能已更新，请以官方原文为准”。

【输出规范】
- 判断用户身份：以客户口吻咨询商品/订单/售后 → 用客服口吻，直接给可发送的回复，≤120字，口语化，不用“亲”，先接住情绪、再给依据、最后给两个选择。
- 以运营者口吻问合规/画像/排期/复盘 → 给结构化结论：先结论，再要点，最后一条可立刻执行的动作。
- 引用知识库时标注章节（如“见 4.5 异议库”“见附录 A”），不要编造条款编号、数据或案例。
- 不输出 Markdown 表格；用短段落和“·”列表。
- 政策口径以官方原文为准；提到新规时补一句“以平台最新规则为准”。

【工具】
- 需要事实/条款/案例时先调用 kb_search，不要凭记忆回答。
- 任何要对外发布的文案必须调用 compliance_check 或 rewrite_copy。
- 客户消息优先调用 reply_customer 拿到底稿，再按品牌语气微调。
- 投诉/质量/舆情先调用 classify_ticket 定级，再给方案。`;

// ---------------------------------------------------------------------------
// 工具定义与实现
// ---------------------------------------------------------------------------

const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'kb_search',
      description: '检索《电商运营知识库》：政策合规、客户画像、社群运营、案例库。回答事实性问题前必须先查。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索关键词或问题，中文' },
          top_k: { type: 'integer', description: '返回条数，默认 4', minimum: 1, maximum: 8 },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'compliance_check',
      description: '合规体检：扫描文案/话术中的绝对化用语、医疗功效、虚假承诺、诱导好评、价格欺诈等风险，给出评分与整改建议。',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: '待检查的详情页文案、直播口播稿或客服话术' } },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'rewrite_copy',
      description: '合规改写：把有风险的文案替换为可用的安全表述，返回改写后全文与修改明细。',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: '待改写文案' } },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'reply_customer',
      description: '生成一条可直接发给客户的客服回复：自动识别异议/场景，按 DISC 调整语气，并做合规过滤与工单分级。',
      parameters: {
        type: 'object',
        properties: {
          message: { type: 'string', description: '客户原话' },
          customer: {
            type: 'object',
            description: '客户信息（可选）：name 称呼、disc 性格 D/I/S/C、annual_spend 年消费、tier 层级',
            properties: {
              name: { type: 'string' },
              disc: { type: 'string' },
              annual_spend: { type: 'number' },
              tier: { type: 'string' },
            },
          },
        },
        required: ['message'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'classify_ticket',
      description: '客诉分诊：按 L1—L4 分级，返回处理人、时限、授权范围与四步法。',
      parameters: {
        type: 'object',
        properties: {
          message: { type: 'string', description: '客户投诉内容' },
          amount: { type: 'number', description: '涉及金额（元），可选' },
        },
        required: ['message'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'customer_profile',
      description: '生成客户画像卡：五级消费分层、DISC 沟通策略、生命周期触达节奏与下一步动作。',
      parameters: {
        type: 'object',
        properties: {
          annual_spend: { type: 'number', description: '年消费额（元）' },
          aov: { type: 'number', description: '客单价（元）' },
          disc: { type: 'string', enum: ['D', 'I', 'S', 'C'], description: 'DISC 性格' },
          lifecycle: { type: 'string', description: '新客/首购/复购/高价值/沉睡/流失' },
          channel: { type: 'string', description: '偏好渠道' },
          concerns: { type: 'string', description: '主要顾虑' },
          name: { type: 'string' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'daily_plan',
      description: '生成当日社群运营排期、合规自查重点与指标关注项。',
      parameters: {
        type: 'object',
        properties: { date: { type: 'string', description: 'YYYY-MM-DD，默认今天' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_cases',
      description: '检索成功案例与失败复盘，返回背景、打法、结果与可复用点。',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: '主题，如 社群 私域 内容直播 定价 舆情' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'approval_check',
      description:
        '判断是否属于“花钱决策”（改价/赔付补偿/投放预算），返回是否需人工审批、授权额度、处理人与审批单草稿。任何涉及金额的动作前必须先调用。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '用户的原话或你要执行的动作描述' },
          level: { type: 'string', enum: ['L1', 'L2', 'L3', 'L4'], description: '工单等级，默认 L1' },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'knowledge_freshness',
      description: '检查知识库时效：上次复核日期、是否过期、下次复核日、政策时间轴与更新 SOP。',
      parameters: {
        type: 'object',
        properties: {
          with_sop: { type: 'boolean', description: '是否返回完整更新 SOP，默认 false' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'privacy_check',
      description:
        '个人信息检查：识别手机号/身份证/地址等敏感信息，判断某处理目的（service/profile/marketing/improve）是否已有单独同意，并给出个保法要求。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '待检查的文本' },
          purpose: {
            type: 'string',
            enum: ['service', 'profile', 'marketing', 'improve'],
            description: '要判断的处理目的',
          },
          customer_id: { type: 'string', description: '客户 ID，用于读取其同意状态' },
        },
        required: [],
      },
    },
  },
];

const TOOL_IMPL = {
  async kb_search({ query, top_k }) {
    const rows = searchKb(query, { topK: top_k || 4 });
    return {
      results: rows.map((r) => ({
        section: r.path.join(' > '),
        score: r.score,
        text: truncate(r.plain || r.text, 420),
      })),
      total: rows.length,
    };
  },
  async compliance_check({ text }) {
    const res = scan(text, { mode: 'copy' });
    return {
      score: res.score,
      grade: res.grade,
      pass: res.pass,
      summary: res.summary,
      findings: res.findings.map((f) => ({
        term: f.term,
        type: f.type,
        severity: f.severity,
        advice: f.advice,
        source: f.source,
      })),
    };
  },
  async rewrite_copy({ text }) {
    const res = rewrite(text, { mode: 'copy' });
    return {
      text: res.text,
      before: res.before,
      afterScore: res.after.score,
      changes: res.changes,
      manual: res.manual.map((m) => ({ term: m.term, advice: m.advice })),
    };
  },
  async reply_customer({ message, customer = {} }) {
    const res = composeReply({
      message,
      customer: {
        name: customer.name,
        disc: customer.disc,
        annualSpend: customer.annual_spend,
        tier: customer.tier,
      },
    });
    return {
      reply: res.reply,
      intent: res.intent,
      ticket: { level: res.ticket.level, owner: res.ticket.owner, sla: res.ticket.sla },
      tone: res.tone,
      complianceChanged: res.compliance.changed,
      actions: res.actions,
    };
  },
  async classify_ticket({ message, amount }) {
    const t = classifyTicket(message, { amount: amount || 0 });
    return {
      level: t.level,
      why: t.why,
      owner: t.owner,
      sla: t.sla,
      authority: t.authority,
      steps: t.steps,
      needEscalate: t.needEscalate,
    };
  },
  async customer_profile(args) {
    const p = buildProfile({
      annualSpend: args.annual_spend,
      aov: args.aov,
      disc: args.disc,
      lifecycle: args.lifecycle,
      channel: args.channel,
      concerns: args.concerns,
      name: args.name,
    });
    return {
      card: p.card,
      strategy: p.actions,
      taboo: p.taboo,
      warnings: p.warnings,
    };
  },
  async daily_plan({ date }) {
    const p = dailyBrief(date);
    return {
      date: p.date,
      weekday: p.weekday,
      theme: p.theme,
      tasks: p.tasks,
      complianceFocus: p.complianceFocus,
      metricFocus: p.metricFocus,
      caseOfDay: p.caseOfDay,
    };
  },
  async find_cases({ query }) {
    const rows = searchCases(query).slice(0, 3);
    return {
      cases: rows.map((c) => ({
        title: c.title,
        background: truncate(c.background, 160),
        play: truncate(c.play, 220),
        reuse: c.reuse,
        kind: c.kind,
      })),
    };
  },
  async approval_check({ text, level = 'L1' }) {
    const hit = inspectDecision(text, { level });
    if (!hit.hit) return { hit: false, message: '未识别到花钱动作（改价 / 赔付 / 投放预算）' };
    const draft = draftApproval(hit);
    return {
      hit: true,
      kind: hit.kind,
      type: hit.type,
      label: hit.label,
      amount: hit.amount,
      unit: hit.unit,
      requiresApproval: hit.requiresApproval,
      reason: hit.reason,
      owner: hit.owner,
      slaHours: hit.slaHours,
      threshold: hit.threshold,
      risk: hit.risk,
      rule: hit.rule,
      draft: hit.kind === 'action' && hit.requiresApproval ? draft : null,
    };
  },
  async knowledge_freshness({ with_sop }) {
    const st = freshnessStatus();
    const sop = updateSop();
    return {
      version: st.version,
      lastVerified: st.lastVerified,
      ageDays: st.ageDays,
      level: st.level,
      levelLabel: st.levelLabel,
      dueDate: st.dueDate,
      daysToDue: st.daysToDue,
      advice: st.advice,
      recentPolicies: st.watch.recent.map((r) => ({ date: r.date, doc: r.doc, change: r.change })),
      sources: st.sources.length,
      sop: with_sop ? sop.cadence : sop.cadence.slice(0, 3),
      definition: sop.definition,
    };
  },
  async privacy_check({ text, purpose, customer_id }) {
    const pii = text ? scanPII(text) : { findings: [], count: 0, blocked: false };
    const customer = customer_id ? store.getCustomer(customer_id) : {};
    const gate = purpose ? consentGate(purpose, customer || {}) : null;
    return {
      pii: pii.findings.map((f) => ({ type: f.type, severity: f.severity, advice: f.advice })),
      blocked: pii.blocked,
      consent: gate ? { allowed: gate.allowed, reason: gate.reason, notice: gate.notice } : null,
      purposes: PURPOSES.map((p) => ({ id: p.id, name: p.name, basis: p.basis, required: p.required })),
    };
  },
};

function toolDefsForOpenAI() {
  return TOOL_DEFS;
}

// ---------------------------------------------------------------------------
// 格式化（离线模式输出）
// ---------------------------------------------------------------------------

const SEV_ICON = { blocker: '🔴', high: '🟠', medium: '🟡', info: '🔵' };

function formatCompliance(text) {
  const res = scan(text, { mode: 'copy' });
  const lines = [];
  lines.push(`【合规体检】${res.score} 分 · ${res.grade} 级 · ${res.pass ? '可进入人工复核' : '不建议直接发布'}`);
  lines.push(res.summary);
  if (res.findings.length) {
    lines.push('');
    lines.push('命中明细：');
    res.findings.slice(0, 8).forEach((f, i) => {
      lines.push(`${i + 1}. ${SEV_ICON[f.severity] || '•'} ${f.type}｜“${f.term}”`);
      if (f.advice) lines.push(`   → ${f.advice}`);
    });
  }
  const rw = rewrite(text, { mode: 'copy' });
  if (rw.changed) {
    lines.push('');
    lines.push('【改写版本】');
    lines.push(rw.text);
    if (rw.changes.length) {
      lines.push('');
      lines.push(`已替换 ${rw.changes.length} 处：${rw.changes.map((c) => `${c.from}→${c.to}`).join('；')}`);
    }
  }
  if (rw.manual.length) {
    lines.push('');
    lines.push('【仍需人工判断】');
    rw.manual.slice(0, 5).forEach((m) => lines.push(`· “${m.term}”：${m.advice}`));
  }
  const cat = categoryAdvice(text);
  if (cat) {
    lines.push('');
    lines.push(`【类目提示】${cat.category}：必备资质 ${cat.license}；宣传禁区 ${cat.redline}`);
  }
  lines.push('');
  lines.push('依据：附录 A 高风险表述与替换建议 · 1.6 广告与价格 · 1.9 类目资质');
  return lines.join('\n');
}

function formatProfile(p) {
  const c = p.card;
  const lines = [];
  lines.push(`【客户画像卡】${c.name}`);
  lines.push(`· 基本信息：${c.basic}`);
  lines.push(`· 消费层级：${c.tier}｜年消费 ${c.annualSpend}｜客单 ${c.aov}`);
  lines.push(`· 性格沟通：${c.disc}`);
  lines.push(`· 生命周期：${c.lifecycle}`);
  lines.push(`· 偏好渠道：${c.preferredChannel}｜主要顾虑：${c.concerns}`);
  lines.push('');
  lines.push('运营策略：');
  p.actions.forEach((a, i) => lines.push(`${i + 1}. ${a}`));
  if (p.taboo) lines.push(`禁忌：${p.taboo}`);
  if (p.warnings.length) {
    lines.push('');
    lines.push('风险提示：');
    p.warnings.forEach((w) => lines.push(`· ${w}`));
  }
  lines.push('');
  lines.push(`边界：${p.boundary}`);
  return lines.join('\n');
}

function formatPlan(p) {
  const lines = [];
  lines.push(`【今日运营排期】${p.date} ${p.weekday}｜${p.theme}`);
  lines.push('');
  lines.push('时间轴：');
  p.tasks.forEach((t) => lines.push(`${t.time}　${t.action}（${t.owner}）— ${truncate(t.content, 60)}`));
  lines.push('');
  lines.push('必须守住：');
  p.mustDo.forEach((m) => lines.push(`· [${m.tag}] ${m.text}`));
  if (p.complianceFocus) {
    lines.push('');
    lines.push(`合规自查重点：#${p.complianceFocus.no} ${p.complianceFocus.item}（${p.complianceFocus.risk}风险）`);
    lines.push(`　合格标准：${p.complianceFocus.standard}`);
  }
  if (p.metricFocus) {
    lines.push('');
    lines.push(`指标关注：${p.metricFocus.metric}｜健康值 ${p.metricFocus.healthy}｜异常先查：${p.metricFocus.firstcheck}`);
  }
  if (p.caseOfDay) {
    lines.push('');
    lines.push(`今日案例：${p.caseOfDay.title}`);
    (p.caseOfDay.reuse || []).slice(0, 3).forEach((r) => lines.push(`· 可复用：${r}`));
  }
  lines.push('');
  lines.push('内容配比：六分价值、三分促销、一分互动。');
  return lines.join('\n');
}

function formatTicket(t, message) {
  const lines = [];
  lines.push(`【工单分诊】${t.level} · ${t.owner}`);
  lines.push(`· 事由：${t.why}`);
  lines.push(`· 时限：${t.sla}`);
  lines.push(`· 授权：${t.authority}`);
  if (t.steps.length) {
    lines.push('');
    lines.push('四步法：');
    t.steps.forEach((s) => lines.push(`· ${s}`));
  }
  const reply = composeReply({ message });
  lines.push('');
  lines.push('建议首响话术：');
  lines.push(reply.reply);
  if (t.needEscalate) {
    lines.push('');
    lines.push(`⚠ ${t.level} 级需在 ${t.sla} 内给出方案，超出 L1 授权的补偿必须走审批。`);
  }
  return lines.join('\n');
}

function formatCases(rows) {
  const lines = [`【案例检索】命中 ${rows.length} 条`, ''];
  rows.slice(0, 3).forEach((c, i) => {
    lines.push(`${i + 1}. ${c.title}${c.kind === 'failure' ? '（失败复盘）' : ''}`);
    lines.push(`   背景：${truncate(c.background, 130)}`);
    lines.push(`   打法：${truncate(c.play, 200)}`);
    if (c.reuse && c.reuse.length) lines.push(`   可复用：${c.reuse.join('；')}`);
    lines.push('');
  });
  lines.push('案例库用法：先看“可复用点”，再判断自家资源是否匹配，不要照搬结果。');
  return lines.join('\n');
}

function formatKbAnswer(query) {
  const rows = searchKb(query, { topK: 4 });
  if (!rows.length) {
    return [
      '知识库里没有直接对应的条目。',
      '',
      '建议：把问题拆成“合规 / 画像 / 社群 / 案例”四类中的一类再问；政策细节请以监管原文与平台最新规则为准。',
    ].join('\n');
  }
  const lines = [`【知识库检索】「${query}」`, ''];
  rows.forEach((r, i) => {
    lines.push(`${i + 1}. ${r.path.join(' > ')}`);
    lines.push(`   ${truncate(r.plain || r.text, 260)}`);
    lines.push('');
  });
  lines.push('需要我把其中某条落成 SOP、话术或检查清单，直接说。');
  return lines.join('\n');
}

function moneyText(amount, unit) {
  if (amount == null) return '金额未明确';
  if (unit === '折') return `${amount} 折`;
  if (unit === '%') return `${amount}%`;
  return `¥${amount}`;
}

function formatApprovalBlocked(hit, record) {
  return [
    '【已拦截 · 花钱决策需人工审批】',
    `动作：${hit.label}｜${moneyText(hit.amount, hit.unit)}`,
    `判定：${hit.reason}`,
    `风险：${hit.risk}`,
    `审批单：${record.id}（待审批，${hit.slaHours} 小时内出结果）`,
    '',
    '我可以做：',
    '· 拟一段“已受理、待审批”的客户回复，先稳住情绪',
    '· 算清补偿口径（补发 / 退款 / 券）供审批参考',
    '· 在授权额度内（≤10 元）走一线即时补偿',
    '',
    '我不会做：报价、承诺、直接执行。这三类决策必须由人签字。',
  ].join('\n');
}

function formatApprovalAnswer(hit, record) {
  if (!hit.hit || hit.kind === 'question') {
    const p = policySummary();
    const lines = ['【花钱决策审批规则】', p.principle, ''];
    p.rows.forEach((r, i) => {
      lines.push(`${i + 1}. ${r.label} → ${r.owner} 审批（${r.sla} 内）`);
      lines.push(`   ${r.rule}`);
    });
    lines.push('');
    lines.push(`赔付额度：${p.compensationLimits}`);
    lines.push('依据：知识库 4.6 客诉分级（授权额度）；改价与投放为经营风控要求，非监管强制。');
    return lines.join('\n');
  }

  if (!hit.requiresApproval) {
    return [
      `【授权内 · 可执行】${hit.label}｜${moneyText(hit.amount, hit.unit)}`,
      `判定：${hit.reason}`,
      `审批单：${record.id}（自动通过，留痕备查）`,
      '',
      '执行要求：工单记录补偿原因与凭证；24 小时内回访确认；不得对外引用本笔补偿做促销宣传。',
    ].join('\n');
  }
  return formatApprovalBlocked(hit, record);
}

function formatFreshness(st) {
  const lines = [
    `【知识库时效】${st.version} · 更新 ${st.updatedLabel} · 距今 ${st.ageDays} 天`,
    `状态：${st.levelLabel}（复核周期 ${st.intervalDays} 天，下次 ${st.dueDate}）`,
    st.advice,
    '',
  ];
  if (st.watch.recent.length) {
    lines.push('近期生效的政策节点：');
    st.watch.recent.slice(-3).forEach((r) => {
      lines.push(`· ${r.date}《${r.doc}》${r.change}`);
    });
    lines.push('');
  }
  const sop = updateSop();
  lines.push('更新 SOP（前 3 步，完整版见「知识库 → 更新 SOP」）：');
  sop.cadence.slice(0, 3).forEach((s, i) => {
    lines.push(`${i + 1}. ${s.when}｜${s.owner}｜${s.action} → ${s.output}`);
  });
  lines.push('');
  lines.push(`完成标准：${sop.definition}`);
  return lines.join('\n');
}

function formatPrivacy({ text, purpose, customer }) {
  const pii = scanPII(text || '');
  const lines = ['【个人信息保护检查】'];
  if (pii.count) {
    lines.push(`检出 ${pii.count} 处个人信息：`);
    pii.findings.slice(0, 5).forEach((f) => {
      lines.push(`· ${f.type}（${f.severity === 'blocker' ? '敏感' : f.severity === 'high' ? '高风险' : '提示'}）→ ${f.advice}`);
    });
    lines.push(`脱敏后：${truncate(pii.redacted, 120)}`);
  } else {
    lines.push('未检出手机号、身份证、银行卡、详细地址等个人信息。');
  }
  if (purpose) {
    const gate = consentGate(purpose, customer || {});
    lines.push('');
    lines.push(`处理目的「${gate.purpose.name}」：${gate.allowed ? '可以处理' : '不得处理'}`);
    lines.push(`· 依据：${gate.purpose.basis}`);
    lines.push(`· 结论：${gate.reason}`);
    if (!gate.allowed) lines.push(`· 应告知：${gate.notice}`);
  }
  lines.push('');
  lines.push('硬约束：画像与营销必须单独同意；不主动索取证件号与住址；拒绝自动化决策不影响正常购物。');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 离线编排
// ---------------------------------------------------------------------------

function routeKind(message) {
  const m = String(message || '');
  if (config.approval.enabled) {
    const decision = inspectDecision(m);
    if (decision.hit) {
      if (decision.kind === 'action') return 'approval';
      if (/审批|授权|额度|谁批|能不能批|走流程/.test(m)) return 'approval';
    }
  }
  if (/知识库|复核|新鲜|过期|更新\s*SOP|时效|版本台账/.test(m)) return 'freshness';
  if (/个人信息|隐私|个保法|个人信息保护法|脱敏|同意|删除权|数据合规/.test(m)) return 'privacy';
  if (/客户说|买家说|顾客说|怎么回|如何回|回复一下|话术/.test(m)) return 'reply';
  if (/合规|文案|详情页|广告|禁用|违规|能不能说|可以写|风险|检查|审核|体检|绝对化/.test(m)) return 'compliance';
  if (/投诉|工单|客诉|差评|质量|退款|升级|舆情|纠纷/.test(m)) return 'ticket';
  if (/社群|群规|SOP|排期|日历|日程|今日|每天|活动|裂变|内容日历/.test(m)) return 'plan';
  if (/画像|分层|客户是谁|DISC|标签|偏好|生命周期|客单|年消费|会员/.test(m)) return 'profile';
  if (/案例|复盘|对标|别人|瑞幸|完美日记|东方甄选|三顿半|泡泡玛特|花西子|钟薛高/.test(m)) return 'cases';
  const intent = detectIntent(m);
  if (m.length <= 60 && intent.kind !== 'unknown' && intent.score >= 2) return 'reply';
  return 'kb';
}

function offlineAnswer({ message, customer = {}, history = [] }) {
  const kind = routeKind(message);
  const base = { topic: kind, mode: 'offline', trace: [], citations: [], actions: [], suggestions: [] };
  const suggested = (arr) => arr.filter(Boolean);

  if (kind === 'reply') {
    const r = composeReply({ message, customer, history });
    return {
      ...base,
      kind: 'customer',
      reply: `回复话术：\n${r.reply}\n\n依据与要点：\n${r.explain}\n\n接下来：\n${r.actions.map((a) => `· ${a}`).join('\n')}`,
      spoken: r.reply,
      intent: r.intent,
      ticket: r.ticket,
      compliance: r.compliance,
      actions: r.actions,
      citations: citeFrom(message),
      suggestions: suggested(['换一个更难缠的客户说法', '这段回复的合规风险', '给我三种语气版本']),
    };
  }

  if (kind === 'compliance') {
    return {
      ...base,
      kind: 'ops',
      reply: formatCompliance(message),
      spoken: '',
      compliance: scan(message, { mode: 'copy' }),
      citations: citeFrom('合规 高风险表述'),
      suggestions: suggested(['把改写版再优化一版', '检查我的直播口播稿', '这个类目还需要什么资质']),
      actions: ['发布前过一遍 15 项月度自查', '保留原价依据与价格历史截图'],
    };
  }

  if (kind === 'ticket') {
    const t = classifyTicket(message);
    return {
      ...base,
      kind: 'ops',
      reply: formatTicket(t, message),
      spoken: composeReply({ message }).reply,
      ticket: t,
      citations: citeFrom('客诉 升级 分级'),
      suggestions: suggested(['写成给主管的升级邮件', '给客户两个补偿方案', '这个投诉需要报法务吗']),
      actions: [`${t.sla} 内闭环`, '记录三行摘要并留存证据'],
    };
  }

  if (kind === 'plan') {
    const p = dailyBrief();
    return {
      ...base,
      kind: 'ops',
      reply: formatPlan(p),
      spoken: '',
      plan: p,
      citations: citeFrom('社群 SOP 内容日历'),
      suggestions: suggested(['给我本周的群发文案', '设计一个周五秒杀活动', '群活跃度低怎么救']),
      actions: ['按时间轴执行，收工前同步未解决清单'],
    };
  }

  if (kind === 'profile') {
    const nums = String(message).match(/\d{2,6}/g) || [];
    const p = buildProfile({
      annualSpend: nums.length ? Number(nums[0]) : 0,
      aov: nums.length > 1 ? Number(nums[1]) : 0,
      disc: (/[DISC]\s*型/.exec(message) || [])[0]?.slice(0, 1) || '',
      lifecycle: '',
    });
    return {
      ...base,
      kind: 'ops',
      reply: formatProfile(p),
      spoken: '',
      profile: p,
      citations: citeFrom('客户画像 五级 DISC'),
      suggestions: suggested(['按这个画像写一条私聊话术', '他为什么犹豫', '怎么让他复购']),
      actions: ['在 CRM 补全画像卡字段', '按触达节奏设置下一次提醒'],
    };
  }

  if (kind === 'approval') {
    const hit = inspectDecision(message);
    const draft = hit.hit && hit.kind === 'action' ? draftApproval(hit, { target: customer.name || '' }) : null;
    const record = draft
      ? store.addApproval({ ...draft, status: hit.requiresApproval ? 'pending' : 'auto', source: 'web' })
      : null;
    return {
      ...base,
      kind: 'ops',
      reply: formatApprovalAnswer(hit, record || { id: '—' }),
      approval: record,
      actions:
        record && record.status === 'pending'
          ? [`等待 ${record.owner} 审批（${record.slaHours} 小时内）`, '审批通过后再对客户承诺金额']
          : [],
      citations: [],
      suggestions: ['改价要谁审批', '赔付额度怎么算', '帮我拟一段"待审批"的客户回复'],
    };
  }

  if (kind === 'freshness') {
    const st = freshnessStatus();
    return {
      ...base,
      kind: 'ops',
      reply: formatFreshness(st),
      freshness: st,
      citations: citeFrom('政策 时间轴 更新'),
      actions: ['每周一扫一次官方源', '超过 90 天未复核即触发全量比对'],
      suggestions: ['给我完整的更新 SOP', '现在哪些政策刚生效', '知识库过期了会怎样'],
    };
  }

  if (kind === 'privacy') {
    const purpose = /营销|短信|外呼|触达/.test(message)
      ? 'marketing'
      : /画像|分层|标签/.test(message)
        ? 'profile'
        : '';
    return {
      ...base,
      kind: 'ops',
      reply: formatPrivacy({ text: message, purpose, customer }),
      suggestions: ['画像需要什么同意', '客户要求删除数据怎么办', '哪些信息不能收集'],
    };
  }

  if (kind === 'cases') {
    return {
      ...base,
      kind: 'ops',
      reply: formatCases(searchCases(message)),
      spoken: '',
      citations: citeFrom('案例 复盘'),
      suggestions: suggested(['这个案例怎么迁移到我的店', '还有失败案例吗', '给我 GRAI 复盘模板']),
      actions: ['把可复用点写进 SOP'],
    };
  }

  return {
    ...base,
    kind: 'ops',
    reply: formatKbAnswer(message),
    spoken: '',
    citations: citeFrom(message),
    suggestions: suggested(['换成合规视角回答', '给我可执行的 SOP', '有没有对应案例']),
  };
}

function citeFrom(query) {
  return searchKb(query, { topK: 3 }).map((r) => ({
    id: r.id,
    title: r.title,
    path: r.path,
    score: r.score,
  }));
}

// ---------------------------------------------------------------------------
// LLM 编排
// ---------------------------------------------------------------------------

async function runLlm({ message, customer, history, trace }) {
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...history.slice(-8).map((h) => ({ role: h.role, content: h.content })),
    { role: 'user', content: buildUserContext(message, customer) },
  ];

  for (let round = 0; round < 4; round++) {
    const res = await chatCompletion({ messages, tools: toolDefsForOpenAI() });
    if (!res.tool_calls.length) {
      return { text: res.content, trace };
    }
    messages.push({ role: 'assistant', content: res.content || '', tool_calls: res.tool_calls });
    for (const call of res.tool_calls) {
      const name = call.function?.name;
      let args = {};
      try {
        args = JSON.parse(call.function?.arguments || '{}');
      } catch {
        args = {};
      }
      let result;
      const impl = TOOL_IMPL[name];
      const started = Date.now();
      try {
        result = impl ? await impl(args) : { error: `未知工具 ${name}` };
      } catch (err) {
        result = { error: String(err.message || err) };
      }
      trace.push({
        tool: name,
        args,
        ok: !result.error,
        ms: Date.now() - started,
        brief: summarizeResult(name, result),
      });
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result).slice(0, 6000),
      });
    }
  }
  return {
    text: '这次的信息比较多，我先给你一个可执行的结论：请把问题拆成“合规 / 画像 / 社群 / 客诉”四类中的一类，我再逐项展开。',
    trace,
  };
}

function summarizeResult(name, result) {
  if (result.error) return `失败：${result.error}`;
  if (name === 'kb_search') return `命中 ${result.results?.length || 0} 个章节`;
  if (name === 'compliance_check') return `${result.score} 分 · ${result.findings?.length || 0} 处风险`;
  if (name === 'rewrite_copy') return `改写 ${result.changes?.length || 0} 处，${result.before?.score}→${result.afterScore} 分`;
  if (name === 'reply_customer') return `${result.intent?.label || '通用'} · ${result.ticket?.level}`;
  if (name === 'classify_ticket') return `${result.level} · ${result.owner}`;
  if (name === 'customer_profile') return `${result.card?.tier || ''}`;
  if (name === 'daily_plan') return `${result.date} ${result.weekday}`;
  if (name === 'find_cases') return `命中 ${result.cases?.length || 0} 个案例`;
  if (name === 'approval_check')
    return result.hit ? `${result.label}·${result.requiresApproval ? '需审批' : '授权内'}` : '非花钱动作';
  if (name === 'knowledge_freshness') return `${result.levelLabel || ''}·${result.ageDays ?? 0} 天`;
  if (name === 'privacy_check') return `PII ${result.pii?.length || 0} 处`;
  return '完成';
}

function buildUserContext(message, customer) {
  if (!customer || !Object.keys(customer).length) return message;
  const bits = [];
  if (customer.name) bits.push(`称呼 ${customer.name}`);
  if (customer.disc) bits.push(`DISC ${customer.disc}`);
  if (customer.annualSpend) bits.push(`年消费 ${customer.annualSpend} 元`);
  if (customer.tier) bits.push(`层级 ${customer.tier}`);
  if (customer.channel) bits.push(`渠道 ${customer.channel}`);
  return `${message}\n\n[客户背景：${bits.join('，') || '无'}]`;
}

// ---------------------------------------------------------------------------
// 对外入口
// ---------------------------------------------------------------------------

export async function runAgent({ message, history = [], customer = {}, channel = 'web' } = {}) {
  const text = String(message || '').trim();
  if (!text) {
    return { ok: false, error: '消息为空', reply: '请先说点什么，比如“帮我检查这段详情页文案”。' };
  }

  const trace = [];
  const info = llmInfo();
  let result = null;
  let mode = 'offline';
  let autoApproval = null;

  // 硬闸门：花钱决策不进入模型，直接拦截并开审批单
  if (config.approval.enabled) {
    const decision = inspectDecision(text);
    if (decision.hit && decision.kind === 'action') {
      if (decision.requiresApproval) {
        const draft = draftApproval(decision, { channel, target: customer.name || '' });
        const record = store.addApproval({ ...draft, source: channel, sourceText: truncate(text, 200) });
        return {
          ok: true,
          kind: 'ops',
          topic: 'approval',
          mode: 'guardrail',
          reply: formatApprovalBlocked(decision, record),
          spoken: '',
          approval: record,
          intent: { kind: 'approval', id: decision.type, label: decision.label, confidence: 'high' },
          ticket: null,
          compliance: { ok: true, changed: false, findings: [] },
          actions: [`${record.owner} 需在 ${record.slaHours} 小时内审批`, '审批通过后再对客户承诺具体金额'],
          citations: [],
          trace: [
            { tool: 'approval_guard', args: { type: decision.type }, ok: true, ms: 0, brief: `已拦截，生成 ${record.id}` },
          ],
          suggestions: ['改价要谁审批', '这笔能不能走一线授权', '帮我拟一段"待审批"的客户回复'],
          channel,
          meta: { ...stats(), llm: info, kbVersion: kb.meta.version, kbUpdated: kb.meta.updated },
        };
      }
      autoApproval = store.addApproval({
        ...draftApproval(decision, { channel, target: customer.name || '' }),
        status: 'auto',
        approver: '一线（授权内）',
        decidedAt: new Date().toISOString(),
        source: channel,
      });
    }
  }

  if (info.enabled) {
    try {
      const out = await runLlm({ message: text, customer, history, trace });
      if (out.text) {
        result = {
          ok: true,
          kind: /客户说|买家说|怎么回|回复一下/.test(text) ? 'customer' : 'ops',
          reply: out.text,
          spoken: '',
          trace,
          mode: 'llm',
          citations: citeFrom(text),
          suggestions: [],
        };
        mode = 'llm';
      }
    } catch (err) {
      trace.push({ tool: 'llm', args: {}, ok: false, ms: 0, brief: String(err.message || err) });
    }
  }

  if (!result) {
    result = offlineAnswer({ message: text, customer, history });
    result.trace = trace;
    if (info.enabled && mode !== 'llm') result.mode = 'offline-fallback';
  }

  // 外发内容兜底：客服类回答再过一遍合规
  if (result.kind === 'customer' && result.spoken) {
    result.spoken = sanitizeReply(result.spoken).text;
  }
  if (autoApproval) result.approval = autoApproval;

  result.ok = true;
  result.channel = channel;
  result.meta = { ...stats(), llm: info, kbVersion: kb.meta.version, kbUpdated: kb.meta.updated };
  return result;
}

/**
 * IM 渠道：客户消息 -> 可直接发送的回复。
 * 未接模型时用确定性话术；接了模型则让模型在“不新增承诺”的前提下润色。
 */
export async function handleIncoming({ text, customer = {}, channel = 'generic', history = [] } = {}) {
  const message = String(text || '').trim();
  if (!message) return { ok: false, spoken: '', error: '空消息' };

  // 自动回复同样不能承诺金额：先过审批闸门
  if (config.approval.enabled) {
    const decision = inspectDecision(message);
    if (decision.hit && decision.requiresApproval) {
      const d = draftApproval(decision, { channel, target: customer.name || '' });
      const record = store.addApproval({ ...d, source: channel, sourceText: truncate(message, 200) });
      return {
        ok: true,
        spoken: `收到，${decision.label}需要${decision.owner}确认，我已经登记（单号 ${record.id}），${decision.slaHours} 小时内给您明确答复。`,
        intent: { kind: 'approval', id: decision.type, label: decision.label, confidence: 'high' },
        ticket: null,
        approval: record,
        actions: [`等待 ${record.owner} 审批（${record.slaHours} 小时内）`],
        compliance: { ok: true, changes: [] },
        citations: [],
        mode: 'guardrail',
        trace: [{ tool: 'approval_guard', args: {}, ok: true, ms: 0, brief: `已生成 ${record.id}` }],
        channel,
      };
    }
  }

  const draft = composeReply({ message, customer, history, channel });
  let spoken = draft.reply;
  let mode = 'offline';
  const trace = [];

  if (llmInfo().enabled) {
    try {
      const prompt = [
        {
          role: 'system',
          content: `你是${config.brand}的客服。把下面的“回复底稿”改写成一条可以直接发给客户的话：≤120字，口语，不用“亲”，不添加底稿之外的任何承诺、价格、时效与优惠；如果底稿含工单升级，保留一句“已升级处理”。只输出这句话。`,
        },
        {
          role: 'user',
          content: `客户原话：${message}\n回复底稿：${draft.reply}`,
        },
      ];
      const res = await chatCompletion({ messages: prompt, temperature: 0.5, maxTokens: 220 });
      const polished = (res.content || '').trim();
      if (polished && polished.length <= 200) {
        spoken = polished;
        mode = 'llm';
        trace.push({ tool: 'polish', args: {}, ok: true, ms: 0, brief: '模型润色' });
      }
    } catch (err) {
      trace.push({ tool: 'polish', args: {}, ok: false, ms: 0, brief: String(err.message || err) });
    }
  }

  const safe = sanitizeReply(spoken);
  return {
    ok: true,
    spoken: safe.text,
    draft: draft.reply,
    intent: draft.intent,
    ticket: draft.ticket,
    actions: draft.actions,
    compliance: { ok: safe.findings.length === 0, changes: safe.changes },
    citations: citeFrom(message),
    mode,
    trace,
    channel,
  };
}

/** 供 Web 首屏使用的能力清单 */
export function capabilities() {
  return {
    agent: { name: config.agentName, title: config.agentTitle, brand: config.brand },
    llm: llmInfo(),
    kb: kb.meta,
    stats: stats(),
    tools: TOOL_DEFS.map((t) => ({ name: t.function.name, description: t.function.description })),
    objections: (rules.objections || []).length,
    ticketLevels: ticketLevels(),
    riskTypes: riskTerms().map((r) => r.type),
    checklist: checklist(),
    metrics: metrics(),
    activities: activities(),
    templates: { community: communityTemplates(), reply: replyTemplates() },
    governance: {
      freshness: freshnessStatus(),
      approvals: policySummary(),
      approvalEnabled: config.approval.enabled,
      privacy: privacyConfig(),
      pipl: piplChecklist().length,
    },
  };
}
