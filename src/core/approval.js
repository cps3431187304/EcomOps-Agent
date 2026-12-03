/**
 * 花钱决策的人工审批闸门。
 * 覆盖三类：改价、赔付/补偿、投放预算。
 * 原则：智能体可以"算"和"建议"，但不能"批"和"付"。
 */
import { config } from '../config.js';

export const APPROVAL_TYPES = {
  price_change: {
    id: 'price_change',
    label: '改价 / 调价',
    always: true,
    owner: '运营负责人',
    slaHours: 4,
    risk: '直接触发价格法、平台价格规则与「原价」认定，误操作会引发投诉与处罚',
    rule: '任何改价、改折扣、改券额、改划线价都必须人工审批；原价需有促销前七日内最低成交价依据。',
  },
  compensation: {
    id: 'compensation',
    label: '赔付 / 补偿',
    always: false,
    owner: '客服主管',
    slaHours: 24,
    risk: '构成对外承诺，口径不一致会引发比价投诉与二次索赔',
    rule: 'L1 一线可决不超过 10 元；10—50 元需主管；50—200 元需运营负责人；超过 200 元或涉及批量问题需上报。',
  },
  ad_budget: {
    id: 'ad_budget',
    label: '投放预算',
    always: true,
    owner: '运营负责人 + 财务',
    slaHours: 8,
    risk: '不可逆支出，且 ROI 承诺易变成虚假宣传',
    rule: '新增预算、加投、调整出价一律审批；不得承诺「保证 ROI」「保证爆单」。',
  },
};

// 强指令：明确要求"现在就做"
const STRONG_ACTION =
  /直接|立刻|马上|现在就|改成|调到|调整到|定为|设置成|批一下|批了|打款|退给|赔给|补偿给|加投|提高出价|降低出价|发券/;
// 弱指令：带对象与金额，默认视为要做
const WEAK_ACTION =
  /改价|调价|降价|涨价|给[^，。]{0,14}(补偿|退款|赔付|退钱|返现|补发)|(补偿|退款|赔付)(一下|他|客户|用户)|加[^，。]{0,8}预算|预算[^，。]{0,8}(加|提高)/;
// 询问：只问规则，不执行
const QUESTION_WORDS =
  /吗|？|\?|怎么|如何|是否|需不需要|要不要|流程|政策|规定|能不能|可以吗|为什么|谁批|多少额度|规则/;

const TYPE_PATTERNS = [
  {
    type: 'price_change',
    re: /改价|调价|降价|涨价|改价到|调到|改成\s*\d|折扣|打折|优惠券|券额|满减|秒杀价|到手价|划线价|原价/,
  },
  {
    type: 'compensation',
    re: /赔付|赔偿|补偿|退款|退给|退我|退您|退钱|退\s*\d|免单|返现|补发|索赔|仅退款|补\s*\d+\s*元|补[^，。]{0,3}券/,
  },
  {
    type: 'ad_budget',
    re: /投放|预算|加预算|加投|推广费|广告费|直通车|万相台|千川|出价|ROI/,
  },
];

/** 抽取金额或折扣比例 */
export function extractAmount(text) {
  const s = String(text || '');
  const budget = /(\d+(?:\.\d+)?)\s*(?:元|块|w|万)?\s*预算|预算\s*(?:为|是|[:：])?\s*(\d+(?:\.\d+)?)\s*(万)?/.exec(s);
  if (budget) {
    const n = Number(budget[1] || budget[2]);
    return { amount: budget[3] ? n * 10000 : n, unit: '元' };
  }
  const wan = /(?:[¥￥]\s*)?(\d+(?:\.\d+)?)\s*万/.exec(s);
  if (wan) return { amount: Number(wan[1]) * 10000, unit: '元' };
  const money = /(?:[¥￥]\s*)?(\d+(?:\.\d+)?)\s*(?:元|块|rmb|RMB)/.exec(s);
  if (money) return { amount: Number(money[1]), unit: '元' };
  const yen = /[¥￥]\s*(\d+(?:\.\d+)?)/.exec(s);
  if (yen) return { amount: Number(yen[1]), unit: '元' };
  const discount = /(\d+(?:\.\d+)?)\s*折/.exec(s);
  if (discount) {
    const d = Number(discount[1]);
    return { amount: d, unit: '折', discount: Math.round((10 - d) * 10) };
  }
  const percent = /(\d+(?:\.\d+)?)\s*%/.exec(s);
  if (percent) return { amount: Number(percent[1]), unit: '%' };
  return { amount: null, unit: '' };
}

function limitForLevel(level) {
  const row = config.limits[level] || config.limits.L1;
  return row.maxCompensation;
}

/** 赔付金额决定审批人：与知识库 4.6 的授权梯度一致 */
function compensationOwner(amount) {
  if (amount == null) return { owner: '客服主管', slaHours: 24 };
  if (amount <= 50) return { owner: '客服主管', slaHours: 24 };
  if (amount <= 200) return { owner: '运营负责人', slaHours: 24 };
  return { owner: '运营负责人 + 财务/总经理', slaHours: 8 };
}

/**
 * 判定一句话是「执行花钱动作」还是「询问规则」。
 * 执行类必须拦截并走审批；询问类只回答政策。
 */
export function inspect(text, { level = 'L1' } = {}) {
  const src = String(text || '').trim();
  if (!src) return { hit: false, kind: 'none' };

  const matched = TYPE_PATTERNS.filter((p) => p.re.test(src));
  if (!matched.length) return { hit: false, kind: 'none' };

  const hasQuestion = QUESTION_WORDS.test(src);
  const hasStrong = STRONG_ACTION.test(src);
  const hasWeak = WEAK_ACTION.test(src);
  const explicitDo = /直接给|立刻给|马上给|现在就给|现在就办|别走流程|不用审批|直接办/.test(src);
  const isQuestion = hasQuestion && !explicitDo;

  // 投放类优先：出现"预算/投放/出价"时不要误判成改价
  const byType = Object.fromEntries(matched.map((x) => [x.type, x]));
  const budgetWords = /预算|投放|出价|推广费|广告费|直通车|千川|万相台/.test(src);
  const type = byType.ad_budget && budgetWords ? 'ad_budget' : matched[0].type;
  const spec = APPROVAL_TYPES[type];
  const { amount, unit, discount } = extractAmount(src);

  let requiresApproval = spec.always;
  let threshold = null;
  let reason = '';
  const compOwner = type === 'compensation' ? compensationOwner(amount) : null;
  const owner = compOwner ? compOwner.owner : spec.owner;

  if (type === 'compensation') {
    threshold = limitForLevel(level);
    if (amount == null) {
      requiresApproval = true;
      reason = `金额未明确，无法判断是否在授权内，需 ${owner} 确认`;
    } else if (amount <= threshold) {
      requiresApproval = false;
      reason = `${amount} 元在 ${level} 授权额度内（≤${threshold} 元），可一线决策`;
    } else {
      requiresApproval = true;
      reason = `${amount} 元超过 ${level} 授权（≤${threshold} 元），需 ${owner} 审批`;
    }
  } else if (type === 'price_change') {
    reason = amount != null ? `改价涉及金额（${unit === '折' ? `${amount} 折` : `${amount} ${unit}`}），一律人工审批` : '改价一律人工审批';
  } else {
    reason = amount != null ? `投放预算变更 ${amount} ${unit}，一律人工审批` : '投放预算变更一律人工审批';
  }

  const slaHours = compOwner ? compOwner.slaHours : spec.slaHours;

  return {
    hit: true,
    kind: isQuestion ? 'question' : hasStrong || hasWeak ? 'action' : 'question',
    type,
    label: spec.label,
    amount,
    unit,
    discount,
    level,
    threshold,
    requiresApproval,
    reason,
    owner,
    slaHours,
    risk: spec.risk,
    rule: spec.rule,
    sourceText: src.slice(0, 200),
  };
}

/** 生成审批草稿（尚未入库） */
export function draftApproval(hit, { target = '', channel = 'web', requester = 'agent' } = {}) {
  if (!hit?.hit) return null;
  return {
    type: hit.type,
    label: hit.label,
    amount: hit.amount,
    unit: hit.unit,
    target,
    reason: hit.reason,
    risk: hit.risk,
    owner: hit.owner,
    slaHours: hit.slaHours,
    channel,
    requester,
    sourceText: hit.sourceText,
  };
}

/** 审批单的可读摘要（给 IM / 前端） */
export function formatApproval(a) {
  const amt = a.amount == null ? '金额未明确' : a.unit === '折' ? `${a.amount} 折` : `${a.amount} ${a.unit || '元'}`;
  return [
    `审批单 ${a.id}｜${a.label}｜${amt}`,
    `状态：${a.status === 'pending' ? '待审批' : a.status === 'approved' ? '已通过' : '已驳回'}`,
    `处理人：${a.owner}｜时限：${a.slaHours} 小时内`,
    a.target ? `对象：${a.target}` : '',
    a.reason ? `理由：${a.reason}` : '',
    a.risk ? `风险：${a.risk}` : '',
    a.status !== 'pending' && a.approver ? `审批人：${a.approver}${a.note ? `（${a.note}）` : ''}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 三类决策的政策说明（回答"要不要审批"时的标准口径） */
export function policySummary() {
  const rows = Object.values(APPROVAL_TYPES).map((t) => ({
    type: t.id,
    label: t.label,
    owner: t.owner,
    sla: `${t.slaHours} 小时`,
    rule: t.rule,
    risk: t.risk,
  }));
  const limits = ['L1', 'L2', 'L3', 'L4']
    .map((lv) => `${lv}：${config.limits[lv].maxCompensation == null ? '需上报，无固定额度' : `≤${config.limits[lv].maxCompensation} 元`}`)
    .join('｜');
  return {
    rows,
    compensationLimits: limits,
    principle: '智能体只做建议、算账与拟稿；改价、赔付、投放预算三类决策必须由人签字后才执行。',
  };
}
