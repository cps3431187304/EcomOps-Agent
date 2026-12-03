/**
 * 个人信息保护（PIPL）落地：处理清单、同意状态、PII 识别与脱敏、留存与删除权。
 * 目标不是"合规背书法"，而是把《个保法》的几条硬义务落成可执行的函数与接口。
 */
import { config } from '../config.js';
import { desensitize } from './util.js';

// ---------------------------------------------------------------------------
// 处理目的（PIPL 第 6 条最小必要 + 第 14/17 条告知同意）
// ---------------------------------------------------------------------------

export const PURPOSES = [
  {
    id: 'service',
    name: '售前咨询与履约',
    basis: '订立/履行合同所必需（第 13 条第 1 款第 2 项）',
    required: true,
    desc: '处理订单、发货、退换货、售后答复',
    notice: '为完成交易与售后，我们需要处理您的订单、收件与联系方式信息。',
  },
  {
    id: 'profile',
    name: '客户画像与分层推荐',
    basis: '单独同意（第 14 条）+ 自动化决策告知（第 24 条）',
    required: false,
    desc: '生成画像卡、消费分层、个性化推荐',
    notice:
      '我们会对您的购买记录做分层分析，用于推荐更合适的商品。这属于自动化决策，您可以拒绝，拒绝不影响正常购物，我们也不会因此对您设置不同价格。',
  },
  {
    id: 'marketing',
    name: '营销触达（短信 / 外呼 / 企微）',
    basis: '单独同意（第 13 条）+ 明示拒绝方式（第 24 条）',
    required: false,
    desc: '促销通知、召回、会员活动',
    notice: '我们可能会通过短信/企微向您发送活动信息，您可以随时回复"退订"或要求我们停止。',
  },
  {
    id: 'improve',
    name: '产品与服务改进',
    basis: '同意或去标识化处理（第 4 条）',
    required: false,
    desc: '统计分析、体验优化',
    notice: '我们会以去标识化的方式统计咨询问题，用于改进商品与页面。',
  },
];

export const PURPOSE_MAP = Object.fromEntries(PURPOSES.map((p) => [p.id, p]));

/** 默认同意状态：履约必需项视为已具备合同基础，其余一律默认 false。 */
export function defaultConsent(at = '') {
  return {
    service: true,
    profile: false,
    marketing: false,
    improve: false,
    at,
  };
}

/**
 * 是否具备处理依据。
 * @returns {{allowed:boolean, purpose:object, reason:string, notice:string}}
 */
export function consentGate(purposeId, customer = {}) {
  const purpose = PURPOSE_MAP[purposeId];
  if (!purpose) {
    return { allowed: false, purpose: null, reason: `未知处理目的：${purposeId}`, notice: '' };
  }
  if (purpose.required) {
    return { allowed: true, purpose, reason: '履约所必需，无需单独同意', notice: purpose.notice };
  }
  const consent = customer.consent || {};
  if (consent[purposeId] === true) {
    return {
      allowed: true,
      purpose,
      reason: `已取得单独同意（${consent.at || '时间未记录'}）`,
      notice: purpose.notice,
    };
  }
  return {
    allowed: false,
    purpose,
    reason: `缺少「${purpose.name}」的单独同意`,
    notice: purpose.notice,
  };
}

// ---------------------------------------------------------------------------
// PII 识别与脱敏
// ---------------------------------------------------------------------------

const PII_RULES = [
  {
    id: 'phone',
    type: '手机号',
    re: /(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g,
    advice: '非履约必需不留存；确需联系时用企业微信/虚拟号，展示与存储均脱敏。',
    severity: 'high',
  },
  {
    id: 'idcard',
    type: '身份证号',
    re: /(?<!\d)(\d{6})\d{8}(\d{3}[\dXx])(?!\d)/g,
    advice: '属敏感个人信息，需单独同意并加密存储；能不看就不看，核验后立即删除。',
    severity: 'blocker',
  },
  {
    id: 'bankcard',
    type: '银行卡号',
    re: /(?<!\d)(\d{4})\d{8,11}(\d{4})(?!\d)/g,
    advice: '支付信息应由支付机构处理，商家侧不应落库。',
    severity: 'blocker',
  },
  {
    id: 'email',
    type: '邮箱',
    re: /([\w.+-]{2})[\w.+-]*@([\w-]+\.[\w.-]+)/g,
    advice: '仅用于发送订单/发票时收集，营销使用需单独同意。',
    severity: 'medium',
  },
  {
    id: 'address',
    type: '详细地址',
    re: /([\u4e00-\u9fa5]{2,8}(?:省|市|区|县|镇|路|街|号))[\u4e00-\u9fa5\d]{2,20}(室|栋|楼|单元|号)/g,
    advice: '收件地址属履约必需，但应在订单完成后按最短期限删除或脱敏。',
    severity: 'high',
  },
  {
    id: 'wechat',
    type: '社交账号',
    re: /(?:微信|VX|vx|QQ|qq)\s*[:：]?\s*([a-zA-Z0-9_-]{5,20})/g,
    advice: '引导加微信属于脱离平台交易风险，同时构成个人信息收集，需告知目的。',
    severity: 'medium',
  },
  {
    id: 'minor',
    type: '未成年人线索',
    re: /(我(?:家)?(?:孩子|儿子|女儿)|学生|未成年|初中|高中|小学)/g,
    advice: '不满 14 周岁的个人信息属敏感信息，需监护人同意；不得向其营销或诱导消费。',
    severity: 'high',
  },
];

/**
 * 扫描文本中的个人信息。
 * @returns {{findings:Array, count:number, blocked:boolean, redacted:string}}
 */
export function scanPII(text) {
  const src = String(text || '');
  const findings = [];
  for (const rule of PII_RULES) {
    rule.re.lastIndex = 0;
    let m;
    let guard = 0;
    while ((m = rule.re.exec(src)) !== null && guard++ < 10) {
      findings.push({
        type: rule.type,
        term: m[0],
        index: m.index,
        length: m[0].length,
        advice: rule.advice,
        severity: rule.severity,
      });
      if (m[0].length === 0) break;
    }
  }
  findings.sort((a, b) => a.index - b.index);
  const blocked = findings.some((f) => f.severity === 'blocker');
  return { findings, count: findings.length, blocked, redacted: redact(src) };
}

/** 脱敏：在通用脱敏之上，补社交账号与地址门牌。 */
export function redact(text) {
  let out = desensitize(String(text || ''));
  out = out.replace(/((?:微信|VX|vx|QQ|qq)\s*[:：]?\s*)[a-zA-Z0-9_-]{5,20}/g, '$1***');
  return out;
}

// ---------------------------------------------------------------------------
// 数据地图（个人信息处理清单）
// ---------------------------------------------------------------------------

export function dataMap() {
  return [
    {
      field: 'customer.name / disc / channel',
      where: 'data/store.json · customers',
      purpose: '服务记录与沟通风格适配',
      basis: '履行合同 / 同意',
      retention: `${config.privacy.customerRetentionDays} 天未互动后清理`,
      minimization: '仅存称呼，不存完整姓名；不存手机号',
    },
    {
      field: 'customer.lastMessage',
      where: 'data/store.json · customers',
      purpose: '会话上下文',
      basis: '履行合同',
      retention: '随客户记录',
      minimization: '入库前强制脱敏（手机号/身份证/地址/社交账号）',
    },
    {
      field: 'session.messages',
      where: 'data/store.json · sessions',
      purpose: '多轮对话与工单追溯',
      basis: '履行合同 / 同意',
      retention: `${config.privacy.sessionRetentionDays} 天后自动清理`,
      minimization: '入库前脱敏；单会话最多 200 条',
    },
    {
      field: 'ticket.message',
      where: 'data/store.json · tickets',
      purpose: '客诉处理与责任追溯',
      basis: '履行合同 / 法定义务',
      retention: '关闭后按业务最短期限保留',
      minimization: '脱敏后存储；删除客户时同步打码',
    },
    {
      field: 'customer.consent',
      where: 'data/store.json · customers',
      purpose: '同意留痕（第 14 条举证）',
      basis: '法定义务',
      retention: '与客户记录同周期',
      minimization: '只存用途与时间，不存同意页面截图之外的额外信息',
    },
    {
      field: '聊天原文（发送给模型时）',
      where: '第三方模型服务',
      purpose: '生成回复',
      basis: '同意 / 委托处理（第 21 条）',
      retention: '由模型服务方按其政策处理',
      minimization: '发送前脱敏；可用 LLM_MODE=offline 完全不出境',
    },
  ];
}

// ---------------------------------------------------------------------------
// 个保法自查清单
// ---------------------------------------------------------------------------

export function piplChecklist() {
  return [
    {
      id: 1,
      article: '第 13/17 条',
      item: '告知同意',
      standard: '隐私政策明示处理目的、方式、种类、保存期限；不得默认勾选',
      status: 'code',
      implementation: '四类处理目的已内置告知文案（PURPOSES.notice），前台需展示并记录 consent',
    },
    {
      id: 2,
      article: '第 6 条',
      item: '最小必要',
      standard: '只收集实现目的所必需的信息，不过度采集',
      status: 'code',
      implementation: '客户档案只存称呼/性格/渠道；lastMessage 与 session 入库前脱敏',
    },
    {
      id: 3,
      article: '第 14/23/29 条',
      item: '单独同意',
      standard: '敏感信息、对外提供、公开处理需单独同意，不能与其他条款捆绑',
      status: 'code',
      implementation: 'profile / marketing 默认 false，consentGate() 拦截未授权调用',
    },
    {
      id: 4,
      article: '第 24 条',
      item: '自动化决策',
      standard: '透明说明、提供拒绝方式；不得对个人在价格等条件上实行不合理差别待遇',
      status: 'code',
      implementation: '画像边界固定输出"不得差别定价"；consentGate 支持拒绝',
    },
    {
      id: 5,
      article: '第 45 条',
      item: '查阅复制',
      standard: '个人有权查阅、复制其个人信息',
      status: 'code',
      implementation: 'GET /api/privacy/customer/{id}/export 导出完整数据',
    },
    {
      id: 6,
      article: '第 46 条',
      item: '更正补充',
      standard: '发现信息不准确或不完整时，应及时更正、补充',
      status: 'code',
      implementation: 'POST /api/customers 覆盖式更新；画像卡支持重算',
    },
    {
      id: 7,
      article: '第 47 条',
      item: '删除权',
      standard: '目的达成、撤回同意、违规处理等情形应主动删除',
      status: 'code',
      implementation: 'DELETE /api/privacy/customer/{id} 删除客户与会话，工单打码',
    },
    {
      id: 8,
      article: '第 31 条',
      item: '未成年人',
      standard: '不满 14 周岁需监护人同意，制定专门处理规则',
      status: 'partial',
      implementation: 'scanPII 可识别未成年人线索并提示；行业规则（酒类/盲盒）在知识库 1.6/1.9',
    },
    {
      id: 9,
      article: '第 38—40 条',
      item: '跨境传输',
      standard: '满足安全评估 / 标准合同 / 认证之一，并履行告知',
      status: 'deployer',
      implementation: '本项目默认本地存储；接入境外模型即构成出境，需自行完成合规路径，或设 LLM_MODE=offline',
    },
    {
      id: 10,
      article: '第 21 条',
      item: '委托处理',
      standard: '与受托方约定处理目的、期限、方式，并监督',
      status: 'deployer',
      implementation: '模型服务商、云主机属受托方，需签数据处理协议；日志与备份同样受约束',
    },
    {
      id: 11,
      article: '第 51 条',
      item: '安全管理',
      standard: '加密、去标识化、权限分级、操作日志、应急预案',
      status: 'partial',
      implementation: '脱敏与权限已实现；加密与审计日志依赖部署环境（HTTPS、磁盘加密、反向代理日志）',
    },
    {
      id: 12,
      article: '第 57 条',
      item: '安全事件',
      standard: '立即补救、告知个人与监管',
      status: 'deployer',
      implementation: '需在部署侧建立事件响应流程；建议开启 ADMIN_TOKEN 与访问日志',
    },
  ];
}

/** 汇总当前生效的隐私配置，供界面与文档展示。 */
export function privacyConfig() {
  return {
    requireProfileConsent: config.privacy.requireProfileConsent,
    sessionRetentionDays: config.privacy.sessionRetentionDays,
    customerRetentionDays: config.privacy.customerRetentionDays,
    redactBeforeStore: true,
    purposes: PURPOSES,
  };
}
