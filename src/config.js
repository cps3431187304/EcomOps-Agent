/**
 * 配置加载：优先环境变量，其次项目根目录 .env（零依赖实现）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

loadEnvFile(path.join(ROOT, '.env'));

const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
const list = (v) =>
  (v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export const config = {
  root: ROOT,
  dataDir: path.join(ROOT, 'src', 'data'),
  webDir: path.join(ROOT, 'src', 'web'),
  storeFile: process.env.STORE_FILE || path.join(ROOT, 'data', 'store.json'),
  port: num(process.env.PORT, 8787),
  host: process.env.HOST || '0.0.0.0',
  publicUrl: process.env.PUBLIC_URL || '',

  brand: process.env.BRAND_NAME || '本店',
  agentName: process.env.AGENT_NAME || '运策',
  agentTitle: process.env.AGENT_TITLE || '电商运营智能体',

  llm: {
    mode: process.env.LLM_MODE || 'auto', // auto | llm | offline
    baseUrl: (process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, ''),
    apiKey:
      process.env.LLM_API_KEY ||
      process.env.DEEPSEEK_API_KEY ||
      process.env.OPENAI_API_KEY ||
      '',
    model: process.env.LLM_MODEL || 'deepseek-chat',
    temperature: num(process.env.LLM_TEMPERATURE, 0.4),
    maxTokens: num(process.env.LLM_MAX_TOKENS, 1400),
    timeoutMs: num(process.env.LLM_TIMEOUT_MS, 45000),
  },

  adminToken: process.env.ADMIN_TOKEN || '',

  channels: {
    telegram: {
      token: process.env.TELEGRAM_BOT_TOKEN || '',
      allowedChats: list(process.env.TELEGRAM_ALLOWED_CHATS),
      secret: process.env.TELEGRAM_WEBHOOK_SECRET || '',
    },
    feishu: {
      appId: process.env.FEISHU_APP_ID || '',
      appSecret: process.env.FEISHU_APP_SECRET || '',
      verificationToken: process.env.FEISHU_VERIFICATION_TOKEN || '',
      encryptKey: process.env.FEISHU_ENCRYPT_KEY || '',
    },
    wecom: {
      corpId: process.env.WECOM_CORP_ID || '',
      agentId: process.env.WECOM_AGENT_ID || '',
      secret: process.env.WECOM_SECRET || '',
      token: process.env.WECOM_TOKEN || '',
      aesKey: process.env.WECOM_AES_KEY || '',
      groupWebhook: process.env.WECOM_GROUP_WEBHOOK || '',
    },
    slack: {
      botToken: process.env.SLACK_BOT_TOKEN || '',
      signingSecret: process.env.SLACK_SIGNING_SECRET || '',
    },
    generic: {
      secret: process.env.GENERIC_WEBHOOK_SECRET || '',
    },
  },

  /** 授权边界：与知识库 4.6 客诉分级一致 */
  limits: {
    L1: { replySlaMin: 30, closeSlaHour: 24, maxCompensation: 10 },
    L2: { replySlaMin: 120, closeSlaHour: 48, maxCompensation: 50 },
    L3: { replySlaMin: 60, closeSlaHour: 24, maxCompensation: 200 },
    L4: { replySlaMin: 0, closeSlaHour: 2, maxCompensation: null },
  },

  /** 知识新鲜度：到期即复核 */
  knowledge: {
    reviewIntervalDays: num(process.env.KB_REVIEW_INTERVAL_DAYS, 90),
    staleAfterDays: num(process.env.KB_STALE_AFTER_DAYS, 180),
    changelogFile: path.join(ROOT, 'src', 'data', 'changelog.json'),
  },

  /** 个人信息保护 */
  privacy: {
    requireProfileConsent: String(process.env.PRIVACY_REQUIRE_PROFILE_CONSENT ?? 'true') !== 'false',
    sessionRetentionDays: num(process.env.PRIVACY_SESSION_RETENTION_DAYS, 180),
    customerRetentionDays: num(process.env.PRIVACY_CUSTOMER_RETENTION_DAYS, 365),
  },

  /** 花钱决策必须人工审批 */
  approval: {
    enabled: String(process.env.APPROVAL_ENABLED ?? 'true') !== 'false',
    approverName: process.env.APPROVER_NAME || '运营负责人',
  },
};

export function llmEnabled() {
  if (config.llm.mode === 'offline') return false;
  if (config.llm.mode === 'llm') return true;
  return Boolean(config.llm.apiKey);
}

export function activeChannels() {
  const c = config.channels;
  return {
    telegram: Boolean(c.telegram.token),
    feishu: Boolean(c.feishu.appId && c.feishu.appSecret),
    wecom: Boolean(c.wecom.corpId && c.wecom.secret && c.wecom.agentId),
    slack: Boolean(c.slack.botToken),
    generic: true,
  };
}
