/**
 * 运营引擎：把知识库的结构化规则变成可直接执行的能力。
 * 覆盖：异议应答、客诉分级、客户画像、社群日排期、案例检索。
 */
import { rules, findCallout } from './kb.js';
import { sanitizeReply } from './compliance.js';
import { clamp, formatDate } from './util.js';

// ---------------------------------------------------------------------------
// 异议与意图
// ---------------------------------------------------------------------------

const OBJECTION_SPECS = [
  { match: '太贵', label: '价格异议', aliases: ['太贵', '好贵', '贵了', '有点贵', '价格高', '超预算', '能便宜', '优惠点', '打折吗', '少点'] },
  { match: '再想想', label: '决策犹豫', aliases: ['再想想', '考虑一下', '再看看', '犹豫', '不着急', '想想再说'] },
  { match: '别家', label: '比价', aliases: ['别家', '其他家', '更便宜', '比价', '拼多多', '淘宝上', '京东', '同行', '人家'] },
  { match: '正品', label: '信任', aliases: ['正品', '真假', '假货', '授权', '是不是真的', '专柜', '验货'] },
  { match: '效果', label: '效果顾虑', aliases: ['效果', '有用吗', '管用', '不好用', '没效果', '智商税', '见效'] },
  { match: '发货', label: '履约焦虑', aliases: ['发货', '什么时候发', '几天到', '物流', '快递', '到货', '还没发', '催一下'] },
  { match: '尺码', label: '尺码不确定', aliases: ['尺码', '大小', '偏大', '偏小', '码数', '合身', '穿多大', '尺寸'] },
  { match: '赠品', label: '赠品比较', aliases: ['赠品', '送什么', '小样', '礼品', '加赠', '送点'] },
  { match: '直播', label: '口径不一致', aliases: ['直播', '主播说', '口播', '直播间', '视频里说'] },
  { match: '退货', label: '退货诉求', aliases: ['退货', '退款', '退掉', '不想要', '七天无理由', '退了'] },
  { match: '涨价', label: '价格公平感', aliases: ['涨价', '变贵', '昨天便宜', '活动价', '之前便宜'] },
  { match: '跑路', label: '交易安全', aliases: ['跑路', '倒闭', '骗子', '不发货了', '大额', '预付'] },
];

const TEMPLATE_ALIASES = [
  { scene: '欢迎', label: '首次接待', aliases: ['你好', '在吗', '有人吗', 'hello', 'hi', '您好', '咨询'] },
  { scene: '催付', label: '催付', aliases: ['没付款', '待付款', '没下单', '拍下没付', '催付'] },
  { scene: '缺货', label: '缺货', aliases: ['缺货', '没货', '断货', '售罄', '什么时候有货'] },
  { scene: '质量问题', label: '质量问题', aliases: ['质量', '坏了', '破损', '破了', '过敏', '漏发', '少发', '发错', '瑕疵', '异味'] },
  { scene: '差评安抚', label: '差评安抚', aliases: ['差评', '给了差评', '评价了', '中评'] },
  { scene: '物流延迟', label: '物流延迟', aliases: ['物流不动', '卡住', '延迟', '太慢', '还没到'] },
  { scene: '退换', label: '退换', aliases: ['换货', '换一个', '换尺码', '换颜色'] },
  { scene: '结束', label: '收尾', aliases: ['谢谢', '好的', '知道了', '麻烦你了'] },
];

function pickRow(list, test) {
  return (list || []).find((r) => test(r)) || null;
}

export function getObjections() {
  return (rules.objections || []).map((r) => ({
    key: r.key,
    psychology: r.psychology,
    reply: stripQuotes(r.reply),
    taboo: r.taboo,
  }));
}

function stripQuotes(s) {
  return String(s || '')
    .trim()
    .replace(/^[“"']/, '')
    .replace(/[”"']$/, '')
    .trim();
}

/** 意图识别：异议 > 质量问题 > 模板 > 未知 */
export function detectIntent(message) {
  const msg = String(message || '').toLowerCase();
  let best = null;
  for (const spec of OBJECTION_SPECS) {
    const obj = pickRow(rules.objections, (r) => (r.key || '').includes(spec.match));
    if (!obj) continue;
    let score = 0;
    const hits = [];
    for (const a of spec.aliases) {
      if (msg.includes(a.toLowerCase())) {
        score += a.length >= 3 ? 2 : 1;
        hits.push(a);
      }
    }
    if (spec.match === '退货' && /退/.test(msg) === false) score = 0;
    if (score > 0 && (!best || score > best.score)) {
      best = {
        kind: 'objection',
        id: spec.match,
        label: spec.label,
        score,
        hits,
        objection: {
          key: stripQuotes(obj.key),
          psychology: obj.psychology,
          reply: stripQuotes(obj.reply),
          taboo: obj.taboo,
        },
      };
    }
  }

  // 质量问题优先级最高：它一定是工单，而不是普通异议
  for (const spec of TEMPLATE_ALIASES) {
    const hits = spec.aliases.filter((a) => msg.includes(a.toLowerCase()));
    if (!hits.length) continue;
    const row = pickRow(rules.reply_templates, (r) => (r.scene || '').includes(spec.scene));
    if (!row) continue;
    const score = hits.reduce((s, a) => s + (a.length >= 3 ? 2 : 1), 0);
    if (spec.scene === '质量问题') {
      return { kind: 'template', id: spec.scene, label: spec.label, score: score + 3, hits, template: stripQuotes(row.text) };
    }
    if (!best || (best.kind === 'template' && score > best.score)) {
      best = { kind: 'template', id: spec.scene, label: spec.label, score, hits, template: stripQuotes(row.text) };
    }
  }

  if (!best) {
    return { kind: 'unknown', id: 'unknown', label: '通用咨询', score: 0, hits: [] };
  }
  return best;
}

// ---------------------------------------------------------------------------
// 客诉分级
// ---------------------------------------------------------------------------

const LEVEL_RULES = [
  {
    level: 'L4',
    re: /监管|12315|市场监督|工商局|媒体|记者|律师|起诉|立案|诈骗|敲诈|群体|集体投诉|曝光到|举报到|消协/,
    why: '涉及监管、媒体、法律或群体舆情',
  },
  {
    level: 'L3',
    re: /批量|大量|多人都|平台介入|小二介入|投诉到平台|律师函|工商|质检|抽检|整批/,
    why: '可能升级为平台介入或批量质量事件',
  },
  {
    level: 'L2',
    re: /质量|破损|破了|坏了|碎了|裂了|烂了|过敏|漏发|少发|发错|瑕疵|异味|变形|缺件|态度|辱骂|过期|临期|空包/,
    why: '涉及商品质量或服务态度',
  },
];

export function classifyTicket(message, { amount = 0 } = {}) {
  const msg = String(message || '');
  let level = 'L1';
  let why = '常规咨询/物流/退换';
  for (const r of LEVEL_RULES) {
    if (r.re.test(msg)) {
      level = r.level;
      why = r.why;
      break;
    }
  }
  if (level === 'L1' && /退款|退货|补偿|赔偿/.test(msg) && amount > 300) {
    level = 'L2';
    why = '涉及金额较高的退款诉求';
  }
  const row = pickRow(rules.tickets, (t) => t.level === level) || {};
  const stepsCallout = findCallout('客诉处理四步法');
  const steps = stepsCallout
    ? stepsCallout.body
        .split(/\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  return {
    level,
    levelName: { L1: '一线客服', L2: '客服主管', L3: '运营负责人 + 法务', L4: '总经理 + 法务 + 公关' }[level],
    why,
    scenario: row.scenario || '',
    owner: row.owner || '',
    sla: row.sla || '',
    authority: row.authority || '',
    replySlaMin: { L1: 30, L2: 120, L3: 60, L4: 0 }[level],
    needEscalate: level !== 'L1',
    steps,
  };
}

// ---------------------------------------------------------------------------
// 客户画像
// ---------------------------------------------------------------------------

function parseRange(s) {
  const nums = (String(s || '').match(/\d+/g) || []).map(Number);
  if (!nums.length) return null;
  if (/以上/.test(s)) return [nums[0], Infinity];
  if (/以下|低于/.test(s)) return [0, nums[0]];
  if (nums.length >= 2) return [nums[0], nums[1]];
  return [nums[0], nums[0]];
}

function tierForAnnual(annual) {
  const tiers = rules.tiers || [];
  const val = Number(annual || 0);
  for (const t of tiers) {
    const r = parseRange(t.annual);
    if (!r) continue;
    if (val >= r[0] && val < r[1]) return t;
  }
  return tiers[tiers.length - 1] || null;
}

function tierForAov(aov) {
  const tiers = rules.tiers || [];
  const val = Number(aov || 0);
  for (const t of tiers) {
    const r = parseRange(t.aov);
    if (!r) continue;
    if (val >= r[0] && val < r[1]) return t;
  }
  return tiers[0] || null;
}

const DISC_KEY = { D: '支配', I: '影响', S: '稳健', C: '谨慎' };

export function buildProfile(input = {}) {
  const annual = Number(input.annualSpend || 0);
  const aov = Number(input.aov || 0);
  const tier = tierForAnnual(annual) || tierForAov(aov) || (rules.tiers || [])[0];
  const tierByAov = tierForAov(aov);
  const discKey = String(input.disc || '').toUpperCase().slice(0, 1);
  const discRow =
    pickRow(rules.disc, (d) => (d.type || '').includes(discKey || '#')) ||
    pickRow(rules.disc, (d) => (d.type || '').includes(DISC_KEY[discKey] || '#'));
  const stageName = String(input.lifecycle || '');
  const lifecycle =
    pickRow(rules.lifecycle, (l) => stageName && (l.stage || '').includes(stageName.slice(0, 2))) ||
    pickRow(rules.lifecycle, (l) => l.stage === '新客');

  const actions = [];
  if (tier) actions.push(`主推策略：${tier.focus}`);
  if (discRow) actions.push(`沟通方式：${discRow.preference.replace(/。$/, '')}；开口用“${stripQuotes(discRow.script)}”`);
  if (lifecycle) actions.push(`触达节奏：${lifecycle.action}（频次上限：${lifecycle.freq}）`);
  if (input.channel) actions.push(`优先渠道：${input.channel}；内容按其审美偏好与活跃时段投放。`);

  const warnings = [];
  if (tierByAov && tier && tierByAov.level !== tier.level) {
    warnings.push(
      `按年消费落在 ${tier.level}，但客单价接近 ${tierByAov.level}：客户可能在大促囤货，建议按“年消费为主、客单价为辅”判断，不因单次大额直接升档。`,
    );
  }
  if (annual <= 0) warnings.push('缺少年消费数据，分层仅按客单价估算，建议补齐订单数据后重算。');
  const boundary =
    '画像只用于提升匹配效率，不得用于差别定价或差别服务：对同一商品设置不同价格、对老客抬价、对特定地域或群体拒绝服务，都可能构成价格歧视或消费歧视；标签每季度清理一次。';

  const card = {
    name: input.name || '未命名客户',
    basic: [input.city, input.age, input.job].filter(Boolean).join(' · ') || '—',
    annualSpend: annual ? `¥${annual.toLocaleString('zh-CN')}` : '—',
    aov: aov ? `¥${aov}` : '—',
    tier: tier ? `${tier.level}（${tier.decision}）` : '—',
    disc: discRow ? `${discRow.type}：${discRow.preference}` : '未识别',
    lifecycle: lifecycle ? `${lifecycle.stage} · ${lifecycle.judge}` : '—',
    preferredChannel: input.channel || '—',
    concerns: input.concerns || '—',
  };

  return {
    card,
    tier,
    disc: discRow,
    lifecycle,
    actions,
    warnings,
    boundary,
    nextTouch: lifecycle ? `${lifecycle.stage}：${lifecycle.action}` : '',
    taboo: discRow ? discRow.taboo : '',
  };
}

// ---------------------------------------------------------------------------
// 社群日排期
// ---------------------------------------------------------------------------

const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function planDay(dateStr) {
  const d = dateStr ? new Date(`${dateStr}T09:00:00`) : new Date();
  const date = Number.isNaN(d.getTime()) ? new Date() : d;
  const weekday = WEEKDAY_CN[date.getDay()];
  const cal = pickRow(rules.content_calendar, (c) => c.weekday === weekday);
  const dayIndex = Math.floor((date - new Date(date.getFullYear(), 0, 0)) / 86400000);
  const list = rules.checklist || [];
  const focus = list.length ? list[dayIndex % list.length] : null;
  const metric = (rules.metrics || [])[dayIndex % Math.max(1, (rules.metrics || []).length)];

  const tasks = (rules.daily_sop || []).map((row) => ({
    time: row.time,
    action: row.action,
    owner: row.owner,
    content: row.action.includes('早安') && cal ? `${cal.theme}：${cal.form}` : row.content,
    done: false,
  }));

  const mustDo = [
    { text: `首响时长 ≤ 30 分钟（工作时间），当前按 L1 标准执行`, tag: '客服' },
    { text: '群内禁发外链与二维码，违规按“提醒→禁言 24h→移出”阶梯处理', tag: '群务' },
    { text: '今日上新/秒杀的价格、库存、倒计时必须真实可查', tag: '合规' },
    { text: '收工前完成当日未解决问题清单，并同步次日预告', tag: '收尾' },
  ];

  return {
    date: formatDate(date),
    weekday,
    theme: cal ? `${cal.theme}｜${cal.form}｜目标：${cal.goal}` : '常规运营日',
    tasks,
    mustDo,
    complianceFocus: focus
      ? { no: focus.no, item: focus.item, standard: focus.standard, risk: focus.risk }
      : null,
    metricFocus: metric
      ? { metric: metric.metric, healthy: metric.healthy, firstcheck: metric.firstcheck }
      : null,
    contentRatio: '六分价值、三分促销、一分互动（价值内容低于三成，群会失去存在理由）',
  };
}

export function weeklyCalendar() {
  return rules.content_calendar || [];
}

export function communityTemplates() {
  const welcome = findCallout('入群欢迎语');
  const groupRules = findCallout('群公告');
  const silence = findCallout('禁言与移出话术');
  return {
    welcome:
      (welcome && welcome.body) ||
      '欢迎加入【品牌名】福利群 👋 我是群主小 X，负责每天的福利播报和售后问题。',
    rules:
      (groupRules && groupRules.body) ||
      '【群规】禁止发布广告、拉人、砍价链接、二维码；售后问题请提供订单号。',
    silence: (silence && silence.body) || '',
  };
}

export function metrics() {
  return rules.metrics || [];
}

export function activities() {
  return rules.activities || [];
}

// ---------------------------------------------------------------------------
// 案例
// ---------------------------------------------------------------------------

export function searchCases(query) {
  const q = String(query || '').toLowerCase();
  const all = [
    ...(rules.cases || []).map((c) => ({ ...c, kind: 'success' })),
    ...(rules.failures || []).map((c) => ({ ...c, kind: 'failure' })),
  ];
  if (!q) return all;
  const scored = all
    .map((c) => {
      const hay = `${c.title} ${c.background} ${c.play} ${c.result} ${(c.reuse || []).join(' ')}`.toLowerCase();
      let score = 0;
      for (const tok of q.split(/[\s，,。]+/).filter((t) => t.length >= 2)) {
        if (hay.includes(tok)) score += 2;
        for (const ch of tok) if (hay.includes(ch)) score += 0.1;
      }
      return { ...c, score };
    })
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.length ? scored : all;
}

// ---------------------------------------------------------------------------
// 回复编排
// ---------------------------------------------------------------------------

const TONE_TAIL = {
  D: '要的话我现在就帮您锁定。',
  I: '您眼光真好，这款最近问的人特别多。',
  S: '您放心，发货后我第一时间把单号发您。',
  C: '需要的话我把检测报告和成分表发您，您对比着看。',
};

/**
 * 生成一条可直接发给客户的回复（含合规过滤）。
 * @returns {{reply, explain, intent, ticket, compliance, actions, escalation, tone}}
 */
export function composeReply({ message, customer = {}, history = [], channel = 'web' } = {}) {
  const intent = detectIntent(message);
  const discKey = String(customer.disc || '').toUpperCase().slice(0, 1);
  const ticket = classifyTicket(message, { amount: customer.amount || 0 });

  let body = '';
  if (intent.kind === 'objection') {
    body = intent.objection.reply;
  } else if (intent.kind === 'template') {
    body = intent.template;
  } else {
    body =
      '您好，我在的。您把具体需求或订单号发我，我按“先解决、后定责”帮您处理；涉及尺码、成分、发货的问题我会一次说清，不让您反复问。';
  }

  // 首次接待加称呼
  const isFirst = !history || history.length === 0;
  const who = customer.name ? `${customer.name}，` : '';
  const alreadyGreeted = /^(您好|你好|在的|欢迎)/.test(body);
  if (isFirst && intent.id !== '欢迎' && !alreadyGreeted) body = `${who}您好，${body}`;
  else if (!isFirst && who) body = `${who}${body}`;

  // DISC 语气适配
  let tone = '';
  if (TONE_TAIL[discKey]) {
    tone = TONE_TAIL[discKey];
    if (discKey === 'D') body = `${body}${tone}`;
    else body = `${body} ${tone}`;
  }

  // 承诺边界：不越过 L1 授权
  if (ticket.level !== 'L1' || intent.id === '质量问题') {
    body += ` 这件事我已按 ${ticket.level} 级工单升级给${ticket.owner || '主管'}，${ticket.sla || '2 小时内'}给您明确方案。`;
  }

  const clean = sanitizeReply(body);

  const explain = [
    intent.kind === 'objection'
      ? `命中《知识库》4.5 异议库「${intent.objection.key}」：客户真实心理是「${intent.objection.psychology}」，话术逻辑为“先接住情绪、再给依据、最后给选择”。`
      : intent.kind === 'template'
        ? `命中《知识库》附录 B 客服标准话术「${intent.id}」。`
        : '未命中具体场景，采用通用接待话术（先确认事实，再给方案）。',
    `禁忌：${intent.objection?.taboo || '不承诺绝对效果、不诱导私下交易、不推给平台。'}`,
    ticket.needEscalate ? `风险：${ticket.why}，按 ${ticket.level} 级处理（${ticket.owner}，${ticket.sla}）。` : `工单等级：${ticket.level}（${ticket.why}）。`,
  ].join('\n');

  const actions = [];
  if (ticket.needEscalate) actions.push(`升级 ${ticket.level}：通知${ticket.owner}，${ticket.sla}`);
  actions.push('按“三行摘要”记录：诉求 / 处理 / 下次注意');
  if (intent.id === '质量问题' || intent.id === '退货') actions.push('留存照片与订单截图，24 小时内回访闭环');
  if (intent.id === '发货') actions.push('核对揽收记录，避免“填单不揽收”被判虚假发货');
  if (intent.id === '太贵' || intent.id === '别家') actions.push('不改价、不贬低竞品；用单次成本/用量做价值换算');
  if (intent.id === '直播') actions.push('调取直播回放核对；表述不清的按直播承诺执行');

  return {
    reply: clean.text,
    rawReply: body,
    explain,
    intent: {
      kind: intent.kind,
      id: intent.id,
      label: intent.label,
      confidence: intent.score > 2 ? 'high' : intent.score > 0 ? 'medium' : 'low',
    },
    ticket,
    compliance: {
      ok: clean.findings.length === 0,
      changed: clean.changes.length > 0,
      changes: clean.changes,
      findings: clean.findings,
    },
    actions,
    escalation: ticket.needEscalate ? { level: ticket.level, owner: ticket.owner, sla: ticket.sla } : null,
    tone: discKey || 'neutral',
    channel,
  };
}

export function replyTemplates() {
  return (rules.reply_templates || []).map((r) => ({ scene: r.scene, text: stripQuotes(r.text) }));
}

export function ticketLevels() {
  return rules.tickets || [];
}

export function dailyBrief(dateStr) {
  const plan = planDay(dateStr);
  const cases = rules.cases || [];
  const dayNum = Number(plan.date.replace(/-/g, '')) || 0;
  const focusCase = cases.length ? cases[dayNum % cases.length] : null;
  return {
    ...plan,
    caseOfDay: focusCase ? { title: focusCase.title, reuse: focusCase.reuse } : null,
    greeting: `${plan.date} ${plan.weekday}｜${plan.theme}`,
  };
}

export const _internals = { parseRange, tierForAnnual, tierForAov, clamp };
