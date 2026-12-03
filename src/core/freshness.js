/**
 * 知识新鲜度：平台规则按月变，知识库必须有"到期即复核"的机制，而不是一年后才发现过期。
 * 这里给出三样东西：时效判定（status）、强制更新 SOP（sop）、版本台账（changelog）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { kb, rules } from './kb.js';
import { store } from './store.js';

const DAY = 86400000;

function loadChangelog() {
  try {
    return JSON.parse(fs.readFileSync(config.knowledge.changelogFile, 'utf8'));
  } catch {
    return { version: kb.meta.version, entries: [] };
  }
}

function daysBetween(a, b) {
  const t1 = new Date(a).getTime();
  const t2 = new Date(b).getTime();
  if (Number.isNaN(t1) || Number.isNaN(t2)) return 0;
  return Math.round((t2 - t1) / DAY);
}

function fmt(d) {
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

/** 附录 C 的政策原文链接 */
export function references() {
  const chunk = kb.chunks.find((c) => (c.title || '').includes('附录 C'));
  if (!chunk) return [];
  const out = [];
  const lines = chunk.text.split('\n');
  for (const line of lines) {
    const urls = line.match(/https?:\/\/[^\s)）]+/g) || [];
    for (const url of urls) {
      const label = line.replace(url, '').replace(/^\[\d+\]\s*/, '').trim();
      out.push({ label: label || url, url });
    }
  }
  return out;
}

/** 政策时间轴里已生效与临近的节点 */
export function policyWatch({ windowDays = 365 } = {}) {
  const today = new Date();
  const rows = (rules.policy_timeline || [])
    .map((r) => {
      const d = new Date(`${r.date}T00:00:00`);
      const passed = !Number.isNaN(d.getTime()) && d <= today;
      const daysAgo = Number.isNaN(d.getTime()) ? null : daysBetween(d, today);
      return { ...r, passed, daysAgo };
    })
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));

  const upcoming = rows.filter((r) => r.passed && r.daysAgo != null && r.daysAgo <= windowDays);
  return {
    rows,
    recent: upcoming,
    effectiveCount: rows.filter((r) => r.passed).length,
    total: rows.length,
  };
}

/** 时效状态 */
export function freshnessStatus(now = new Date()) {
  const changelog = loadChangelog();
  const lastEntry = changelog.entries?.[changelog.entries.length - 1];
  const verifiedAt = store.getKbVerified() || kb.meta.builtAt || lastEntry?.date || '';
  const ageDays = verifiedAt ? Math.max(0, daysBetween(verifiedAt, now)) : 0;
  const interval = config.knowledge.reviewIntervalDays;
  const staleAfter = config.knowledge.staleAfterDays;
  const daysToDue = interval - ageDays;
  const dueDate = verifiedAt ? new Date(new Date(verifiedAt).getTime() + interval * DAY) : null;

  let level = 'fresh';
  if (ageDays >= staleAfter) level = 'stale';
  else if (daysToDue <= 14) level = 'due';

  const label = { fresh: '新鲜', due: '临近复核', stale: '已过期' }[level];
  const advice = {
    fresh: `还有 ${daysToDue} 天到复核日，按 SOP 每周扫一次官方源即可。`,
    due: `距复核日仅 ${daysToDue} 天，本周内完成一次全量比对。`,
    stale: `已超期 ${Math.abs(daysToDue)} 天，未复核期间新生成的对外文案需人工复核后再发布。`,
  }[level];

  return {
    version: kb.meta.version,
    updatedLabel: kb.meta.updated,
    builtAt: kb.meta.builtAt,
    lastVerified: verifiedAt,
    verifiedBy: store.getKbVerifiedBy() || lastEntry?.owner || '运营中心',
    ageDays,
    intervalDays: interval,
    staleAfterDays: staleAfter,
    dueDate: dueDate ? fmt(dueDate) : '',
    daysToDue,
    level,
    levelLabel: label,
    advice,
    stale: level === 'stale',
    reviewRequired: level !== 'fresh',
    sources: references(),
    watch: policyWatch(),
    chunks: kb.chunks.length,
    tables: Object.entries(rules).filter(([k, v]) => Array.isArray(v) && !['cases', 'failures'].includes(k)).length,
  };
}

/**
 * 更新 SOP：四个节奏 + 六个动作。
 * 依据知识库 1.4「规则版本台账」、1.12 政策时间轴、1.13 90 天排期。
 */
export function updateSop() {
  return {
    title: '知识库更新 SOP',
    cadence: [
      {
        when: '每周一',
        owner: '运营（知识库维护人）',
        action: '扫官方源',
        detail:
          '查市场监管总局、网信办、平台规则中心、消协公告；关键词：网络交易、直播电商、明码标价、消费者权益、平台规则。截图留存生效时间与关键条款。',
        output: '变更候选清单（链接 + 截图 + 生效日）',
        evidence: '变更日志',
      },
      {
        when: '每月第一个工作日',
        owner: '合规负责人',
        action: '影响判定',
        detail:
          '对照知识库 1.6 广告与价格、1.9 类目资质、1.10 履约售后三条线，判断影响哪些类目、页面、话术与直播脚本。',
        output: '影响清单与责任分工',
        evidence: '影响评估记录',
      },
      {
        when: '判定后 3 个工作日内',
        owner: '内容 + 客服',
        action: '修订口径',
        detail: '改详情页禁用词、客服话术、直播脚本；同步更新源 DOCX 对应章节，不直接在 JSON 上改。',
        output: '新版物料与话术',
        evidence: '物料版本号',
      },
      {
        when: '修订后 1 个工作日内',
        owner: '运营',
        action: '重编译 + 回归',
        detail:
          'python scripts/build_kb.py 文档 src/data → node tests/run_tests.js → node tests/smoke.js；核对章节数与规则条数是否变化。',
        output: '构建报告 + 测试通过记录',
        evidence: 'CI / 测试日志',
      },
      {
        when: '发布当日',
        owner: '运营',
        action: '发布与留痕',
        detail: '更新版本号与本文件 changelog，全群公告；保留上一版 kb.json 以便回滚。',
        output: '版本台账条目',
        evidence: 'changelog.json',
      },
      {
        when: '重大变更 24 小时内',
        owner: '运营负责人',
        action: '应急处理',
        detail:
          '若新规涉及禁售、资质失效或处罚风险，先下架相关商品/暂停直播，再修订知识库；不得等文档更新完才处理。',
        output: '下架/整改记录与复盘',
        evidence: '应急记录',
      },
    ],
    sources: [
      { name: '市场监管总局', url: 'https://www.samr.gov.cn/', what: '网络交易、广告、价格、反不正当竞争类规章' },
      { name: '中国政府网', url: 'https://www.gov.cn/', what: '法律与行政法规原文' },
      { name: '国家网信办', url: 'https://www.cac.gov.cn/', what: '个人信息保护、数据出境、算法推荐' },
      { name: '平台规则中心', url: '', what: '各平台商家管理规范、发货时效、仅退款、扣分规则' },
      { name: '中消协 / 12315', url: 'https://www.12315.cn/', what: '消费投诉热点与典型案例' },
    ],
    triggers: [
      '平台规则改版或新增处罚项',
      '本类目出现监管处罚案例或媒体曝光',
      '新法规公布（含公布日与施行日两个节点）',
      '店铺发生客诉升级、平台介入或监管问询',
      '知识库超过 90 天未复核',
    ],
    rollback:
      '每次发布前把 src/data 打包为 data/kb-{version}.tar.gz；出现误改时用上一版覆盖并重跑冒烟测试，再复盘原因。',
    definition: '知识库"已复核"的定义：官方源已扫、影响已判定、物料已改、测试已过、版本已留痕。五件事缺一不算。',
  };
}

/** 版本台账 */
export function changelog() {
  const base = loadChangelog();
  const runtime = store.getKbLog();
  return {
    version: base.version || kb.meta.version,
    entries: [...(base.entries || []), ...runtime].sort((a, b) => String(a.date).localeCompare(String(b.date))),
  };
}

/** 记录一次复核（写入运行时数据，不动源码） */
export function verify({ by = '运营', notes = '', version = '' } = {}) {
  const entry = store.recordKbVerify({
    by,
    notes,
    version: version || kb.meta.version,
    date: fmt(new Date()),
  });
  return { ok: true, entry, status: freshnessStatus() };
}

export function isStale() {
  return freshnessStatus().level === 'stale';
}


