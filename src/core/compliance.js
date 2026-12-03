/**
 * 合规引擎：基于知识库《附录 A 高风险表述》+ 广告/价格/直播条款做确定性扫描与改写。
 * 它不替代法务，作用是在文案上线、客服发话前把已知红线拦下来。
 */
import { rules } from './kb.js';
import { firstQuoted } from './util.js';

const SEV_WEIGHT = { blocker: 18, high: 10, medium: 4, info: 1 };
const SEV_LABEL = { blocker: '红线', high: '高风险', medium: '需注意', info: '提示' };

/** 去掉示例里的括号注解，如“最后 1 小时（不实）” -> “最后 1 小时” */
function cleanTerm(t) {
  return String(t || '')
    .replace(/[（(][^）)]*[）)]\s*$/, '')
    .replace(/[“”"']/g, '')
    .trim();
}

/** 结构化风险词表 -> 规则 */
function buildTermRules() {
  const out = [];
  for (const rec of rules.risk_terms || []) {
    const examples = (rec.examples || []).map(cleanTerm).filter((t) => t.length >= 2);
    const safe = firstQuoted(rec.replacement) || '';
    for (const term of examples) {
      const needsVerify = /不实|无认证|需有|依据|证明/.test(rec.replacement || '');
      out.push({
        id: `risk:${rec.type}:${term}`,
        term,
        type: rec.type,
        severity: needsVerify ? 'medium' : term.length <= 2 ? 'medium' : 'high',
        advice: rec.replacement,
        safe,
        source: '附录 A · 高风险表述与替换建议',
      });
    }
  }
  return out;
}

/** 词表覆盖不到的补充规则（正则） */
const REGEX_RULES = [
  {
    id: 'regex:absolute',
    re: /最(?:好|佳|低|高|强|优|新|快|大|便宜|划算)|第[一1]名?|NO\.?\s*1|顶级|国家级|唯一|全网|史无前例|空前/g,
    type: '绝对化用语',
    severity: 'high',
    advice: '改为可举证的相对表述，如“近期热销”“同价位中口碑较好”，并保留依据。',
    safe: '近期热销',
    source: '1.6 广告合规 / 附录 A',
  },
  {
    id: 'regex:medical',
    re: /治愈|根治|药到病除|疗效|治疗(?:痘痘|湿疹|皮炎|失眠|脱发)|消炎|抗菌(?:率)?\s*\d|处方级|药用/g,
    type: '医疗功效宣称',
    severity: 'blocker',
    advice: '普通商品/化妆品不得宣称疾病治疗功能；删去医疗表述，改为“帮助改善肤感”等有依据的表述。',
    safe: '帮助改善肤感',
    source: '1.6 广告合规 / 1.9 类目资质',
  },
  {
    id: 'regex:efficacy',
    re: /(\d+|[一二三四五六七八九十]+)\s*天(?:美白|祛斑|瘦|见效|变白|去皱)|立即见效|立竿见影|永久(?:有效|不反弹)|永不反弹/g,
    type: '功效/时效承诺',
    severity: 'high',
    advice: '不得承诺确定时效与永久效果，改为“持续使用有助于改善”并注明个体差异。',
    safe: '持续使用有助于改善',
    source: '附录 A · 功效宣称',
  },
  {
    id: 'regex:falsePromise',
    re: /百分百|100\s*%|假一赔(?:万|十|百)|保证(?:有效|见效|正品|最低)|绝对(?:正品|有效|安全|最低)/g,
    type: '虚假承诺',
    severity: 'high',
    advice: '改为可兑现的承诺：30 天无理由退换、支持官方验货、正品保障。',
    safe: '30 天无理由退换',
    source: '附录 A · 虚假承诺',
  },
  {
    id: 'regex:reviewInduce',
    re: /好评返现|晒图必返|五星(?:好评)?返|返现\s*\d+\s*元|仅限好评|好评有礼(?:返|送现金)/g,
    type: '诱导好评',
    severity: 'blocker',
    advice: '改为“晒单得积分”“分享使用体验”，不得限定好评或返现金。',
    safe: '晒单得积分',
    source: '1.7 反不正当竞争 / 附录 A',
  },
  {
    id: 'regex:scarcity',
    re: /仅剩\s*\d+\s*(?:件|个|单|席|名额)|最后\s*\d+\s*(?:件|小时|分钟|单)|即将售罄|马上涨价/g,
    type: '虚构紧迫',
    severity: 'medium',
    advice: '库存与倒计时必须真实可查；活动结束立即恢复原价，不得“假秒杀”。',
    safe: '',
    source: '1.6 价格合规 / 附录 A',
  },
  {
    id: 'regex:privateDeal',
    re: /(?:加|扫)(?:微信|VX|V信).{0,6}(?:转账|付款|下单)|私下(?:转账|交易)|脱离平台(?:交易|下单)/g,
    type: '诱导私下交易',
    severity: 'blocker',
    advice: '禁止引导消费者脱离平台交易；改为“在店铺/小程序内下单，支持平台担保”。',
    safe: '在店铺内下单更安全',
    source: '1.6 直播电商 / 3.11 风险清单',
  },
  {
    id: 'regex:organic',
    re: /纯天然|零添加|无添加|100%\s*天然|有机(?:食品|蔬菜|棉|认证)?/g,
    type: '有机/天然宣称',
    severity: 'medium',
    advice: '无认证不得宣称有机；“零添加”需与配料表一致，否则属虚假宣传。',
    safe: '按配料表如实标注',
    source: '1.9 类目资质 / 附录 A',
  },
  {
    id: 'regex:price',
    re: /(?:原价|划线价|日常价)\s*[:：]?\s*[¥￥]?\s*\d+/g,
    type: '价格标注',
    severity: 'medium',
    advice: '原价需有促销前七日内最低成交价依据；保留价格历史截图，活动规则一次性写清。',
    safe: '',
    source: '1.6 价格合规',
  },
];

const TERM_RULES = buildTermRules();
/** 只在“文案体检”里出现的软规则，避免干扰客服回复 */
const COPY_ONLY = new Set(['regex:organic', 'regex:price', 'regex:scarcity']);

function isOverlap(a, b) {
  return a.index >= 0 && b.index >= 0 && a.index < b.index + b.length && b.index < a.index + a.length;
}

/**
 * 扫描文本。
 * @param {string} text
 * @param {{mode?: 'copy'|'reply'}} opts
 */
export function scan(text, { mode = 'copy' } = {}) {
  const src = String(text || '');
  const findings = [];

  const push = (rule, index) => {
    findings.push({
      term: src.slice(index, index + rule.term.length) || rule.term,
      type: rule.type,
      severity: rule.severity,
      severityLabel: SEV_LABEL[rule.severity],
      index,
      length: rule.term.length,
      advice: rule.advice,
      safe: rule.safe,
      source: rule.source,
      ruleId: rule.id,
    });
  };

  for (const rule of TERM_RULES) {
    let from = 0;
    let guard = 0;
    while (guard++ < 20) {
      const i = src.indexOf(rule.term, from);
      if (i < 0) break;
      push(rule, i);
      from = i + rule.term.length;
    }
  }

  for (const rule of REGEX_RULES) {
    if (mode === 'reply' && COPY_ONLY.has(rule.id)) continue;
    rule.re.lastIndex = 0;
    let m;
    let guard = 0;
    while ((m = rule.re.exec(src)) !== null && guard++ < 20) {
      const index = m.index;
      findings.push({
        term: m[0],
        type: rule.type,
        severity: rule.severity,
        severityLabel: SEV_LABEL[rule.severity],
        index,
        length: m[0].length,
        advice: rule.advice,
        safe: rule.safe,
        source: rule.source,
        ruleId: rule.id,
      });
      if (m[0].length === 0) break;
    }
  }

  // 去重 + 去重叠（保留更严重或更长的）；同类且相邻的命中合并，避免“全网”+“最低”被拆成两条
  findings.sort(
    (a, b) =>
      b.index - a.index === 0
        ? SEV_WEIGHT[b.severity] - SEV_WEIGHT[a.severity] || b.length - a.length
        : b.index - a.index,
  );
  const kept = [];
  for (const f of findings) {
    if (f.index < 0) continue;
    const hit = kept.find(
      (k) => isOverlap(k, f) || (k.index === f.index && k.term === f.term),
    );
    if (hit) {
      if (f.index < hit.index || f.index + f.length > hit.index + hit.length) {
        const start = Math.min(hit.index, f.index);
        const end = Math.max(hit.index + hit.length, f.index + f.length);
        hit.index = start;
        hit.length = end - start;
        hit.term = src.slice(start, end);
      }
      continue;
    }
    // 同类且首尾相接（间隔 ≤1 字）的命中合并，避免“全网”+“最低”被拆成两条
    const adjacent = kept.find((k) => {
      if (k.ruleId !== f.ruleId || k.type !== f.type) return false;
      const gap = Math.max(k.index, f.index) - Math.min(k.index + k.length, f.index + f.length);
      return gap >= 0 && gap <= 1;
    });
    if (adjacent) {
      const start = Math.min(adjacent.index, f.index);
      const end = Math.max(adjacent.index + adjacent.length, f.index + f.length);
      adjacent.index = start;
      adjacent.length = end - start;
      adjacent.term = src.slice(start, end);
      continue;
    }
    kept.push(f);
  }
  kept.sort((a, b) => a.index - b.index);

  const structural = [];
  if (mode === 'copy') {
    if (/(原价|划线价|到手价|折扣|立减|满减)/.test(src) && !/(活动时间|以.*为准|截止|有效期|规则)/.test(src)) {
      structural.push({
        term: '促销缺少时间/规则说明',
        type: '促销信息不完整',
        severity: 'medium',
        severityLabel: SEV_LABEL.medium,
        index: -1,
        length: 0,
        advice: '在详情页一次性写清活动时间、适用范围、叠加与退款规则，避免价格欺诈争议。',
        safe: '',
        source: '1.3 消保条例 / 1.6 价格合规',
        ruleId: 'struct:promo',
      });
    }
    if (/(推荐|测评|好物|种草|体验)/.test(src) && /(链接|购买|下单|点击|橱窗)/.test(src) && !/广告/.test(src)) {
      structural.push({
        term: '商业推广未标“广告”',
        type: '广告可识别性',
        severity: 'high',
        severityLabel: SEV_LABEL.high,
        index: -1,
        length: 0,
        advice: '通过测评、体验分享推销并附购买链接的，应显著标明“广告”。',
        safe: '',
        source: '1.6 广告合规',
        ruleId: 'struct:ad',
      });
    }
    if (/终身|永久(?:质保|免费)|包退包换包修/.test(src)) {
      structural.push({
        term: '超长期承诺',
        type: '履约能力风险',
        severity: 'medium',
        severityLabel: SEV_LABEL.medium,
        index: -1,
        length: 0,
        advice: '承诺必须可兑现、可追溯；改为明确的“X 天无理由退换 + 质保期”。',
        safe: '',
        source: '1.10 履约与售后',
        ruleId: 'struct:promise',
      });
    }
  }

  const all = [...kept, ...structural];
  const penalty = all.reduce((s, f) => s + (SEV_WEIGHT[f.severity] || 0), 0);
  const score = Math.max(0, Math.min(100, 100 - penalty));
  const grade = score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : 'D';
  const summary =
    all.length === 0
      ? '未命中知识库中的高风险表述，可进入人工复核。'
      : `命中 ${all.length} 处风险，其中红线 ${all.filter((f) => f.severity === 'blocker').length} 处、高风险 ${
          all.filter((f) => f.severity === 'high').length
        } 处。`;

  return {
    score,
    grade,
    pass: score >= 75,
    summary,
    findings: all,
    counts: {
      blocker: all.filter((f) => f.severity === 'blocker').length,
      high: all.filter((f) => f.severity === 'high').length,
      medium: all.filter((f) => f.severity === 'medium').length,
      info: all.filter((f) => f.severity === 'info').length,
    },
    rulesChecked: TERM_RULES.length + REGEX_RULES.length + 4,
  };
}

/** 生成改写版本：能安全替换的直接替换，不能的给出人工建议。 */
export function rewrite(text, opts = {}) {
  const src = String(text || '');
  const result = scan(src, opts);
  let out = src;
  const changes = [];
  const manual = [];

  // 从后往前替换，保持索引稳定
  const replaceable = result.findings
    .filter((f) => f.index >= 0 && f.safe && f.safe !== f.term)
    .sort((a, b) => b.index - a.index);
  for (const f of replaceable) {
    out = out.slice(0, f.index) + f.safe + out.slice(f.index + f.length);
    changes.push({ from: f.term, to: f.safe, type: f.type });
  }

  for (const f of result.findings) {
    if (f.index < 0 || !f.safe || f.safe === f.term) manual.push(f);
  }

  const after = scan(out, opts);
  return {
    original: src,
    text: out,
    changed: out !== src,
    changes,
    manual,
    before: { score: result.score, grade: result.grade, findings: result.findings.length },
    after: { score: after.score, grade: after.grade, findings: after.findings },
  };
}

/** 客服外发话术的兜底过滤（不阻断，只替换并留痕）。 */
export function sanitizeReply(text) {
  const res = rewrite(text, { mode: 'reply' });
  return { text: res.text, changes: res.changes, findings: res.after.findings };
}

export function checklist() {
  return (rules.checklist || []).map((row) => ({ ...row, checked: false }));
}

export function categories() {
  return rules.categories || [];
}

export function categoryAdvice(query) {
  const q = String(query || '');
  const list = rules.categories || [];
  let best = null;
  let bestLen = 0;
  for (const c of list) {
    const name = c.category || '';
    if (name && q.includes(name) && name.length > bestLen) {
      best = c;
      bestLen = name.length;
    }
  }
  return best;
}

export function riskTerms() {
  return rules.risk_terms || [];
}

export const severityLabel = SEV_LABEL;
