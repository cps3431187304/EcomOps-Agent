/**
 * 飞书 / Lark 渠道：自建应用 + 事件订阅（im.message.receive_v1）。
 * 配置：FEISHU_APP_ID / FEISHU_APP_SECRET / FEISHU_VERIFICATION_TOKEN / FEISHU_ENCRYPT_KEY
 * 回调地址：https://你的域名/api/feishu/event
 */
import crypto from 'node:crypto';
import { config } from '../config.js';
import { fetchJson } from '../core/util.js';
import { routeIncoming } from './common.js';

const BASE = 'https://open.feishu.cn/open-apis';
const seen = new Map();
let tokenCache = { token: '', exp: 0 };

function dedupe(id) {
  const now = Date.now();
  for (const [k, v] of seen) if (now - v > 5 * 60 * 1000) seen.delete(k);
  if (seen.has(id)) return true;
  seen.set(id, now);
  return false;
}

function decrypt(encryptB64) {
  const key = crypto.createHash('sha256').update(config.channels.feishu.encryptKey).digest();
  const buf = Buffer.from(encryptB64, 'base64');
  const iv = buf.subarray(0, 16);
  const data = buf.subarray(16);
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

async function tenantToken() {
  if (tokenCache.token && Date.now() < tokenCache.exp) return tokenCache.token;
  const data = await fetchJson(`${BASE}/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      app_id: config.channels.feishu.appId,
      app_secret: config.channels.feishu.appSecret,
    }),
    timeoutMs: 15000,
  });
  if (!data.tenant_access_token) throw new Error(`获取 tenant_access_token 失败：${JSON.stringify(data)}`);
  tokenCache = {
    token: data.tenant_access_token,
    exp: Date.now() + Math.max(60, (data.expire || 7200) - 120) * 1000,
  };
  return tokenCache.token;
}

export async function sendFeishu(chatId, text) {
  const token = await tenantToken();
  await fetchJson(`${BASE}/im/v1/messages?receive_id_type=chat_id`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      receive_id: chatId,
      msg_type: 'text',
      content: JSON.stringify({ text }),
    }),
    timeoutMs: 20000,
  });
}

/** 返回 HTTP 响应体（飞书要求 200 + 指定 JSON） */
export async function handleFeishuEvent(rawBody) {
  let body = rawBody;
  if (body && body.encrypt) {
    if (!config.channels.feishu.encryptKey) {
      return { status: 400, body: { code: 1, msg: '收到加密事件但未配置 FEISHU_ENCRYPT_KEY' } };
    }
    body = JSON.parse(decrypt(body.encrypt));
  }

  if (body.challenge) {
    return { status: 200, body: { challenge: body.challenge } };
  }

  const token = body.header?.token || body.token;
  if (config.channels.feishu.verificationToken && token !== config.channels.feishu.verificationToken) {
    return { status: 403, body: { code: 403, msg: 'verification token 不匹配' } };
  }

  const eventType = body.header?.event_type || body.event?.type;
  if (eventType !== 'im.message.receive_v1') return { status: 200, body: { code: 0 } };

  const eventId = body.header?.event_id || '';
  if (eventId && dedupe(eventId)) return { status: 200, body: { code: 0 } };

  const msg = body.event?.message;
  if (!msg) return { status: 200, body: { code: 0 } };

  let text = '';
  try {
    const content = JSON.parse(msg.content || '{}');
    text = content.text || '';
  } catch {
    text = '';
  }
  text = text.replace(/@_user_\d+/g, '').trim();
  if (!text) return { status: 200, body: { code: 0 } };

  const senderId = body.event?.sender?.sender_id?.open_id || body.event?.sender?.sender_id?.user_id || 'unknown';
  const res = await routeIncoming({
    text,
    channel: 'feishu',
    customerId: `feishu:${senderId}`,
  });

  if (res.spoken && msg.chat_id) {
    try {
      await sendFeishu(msg.chat_id, res.spoken);
    } catch (err) {
      console.warn('[feishu] 发送失败：', err.message);
    }
  }
  return { status: 200, body: { code: 0 } };
}
