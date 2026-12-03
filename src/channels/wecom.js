/**
 * 企业微信渠道（自建应用 + 回调）。
 * 需要：WECOM_CORP_ID / WECOM_AGENT_ID / WECOM_SECRET / WECOM_TOKEN / WECOM_AES_KEY
 * 回调地址：https://你的域名/api/wecom/callback
 * 另支持群机器人推送：WECOM_GROUP_WEBHOOK（key=... 的完整地址）
 */
import crypto from 'node:crypto';
import { config } from '../config.js';
import { fetchJson } from '../core/util.js';
import { routeIncoming } from './common.js';

const API = 'https://qyapi.weixin.qq.com/cgi-bin';
const seen = new Map();
let tokenCache = { token: '', exp: 0 };

function dedupe(id) {
  const now = Date.now();
  for (const [k, v] of seen) if (now - v > 5 * 60 * 1000) seen.delete(k);
  if (seen.has(id)) return true;
  seen.set(id, now);
  return false;
}

function aesKeyBuffer() {
  const raw = (config.channels.wecom.aesKey || '').trim();
  const padding = '='.repeat((4 - (raw.length % 4)) % 4);
  return Buffer.from(raw + padding, 'base64');
}

function pkcs7Unpad(buf) {
  const pad = buf[buf.length - 1];
  if (pad < 1 || pad > 32) return buf;
  return buf.subarray(0, buf.length - pad);
}

function decrypt(encryptB64) {
  const key = aesKeyBuffer();
  const iv = key.subarray(0, 16);
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  decipher.setAutoPadding(false);
  const dec = Buffer.concat([decipher.update(Buffer.from(encryptB64, 'base64')), decipher.final()]);
  const content = pkcs7Unpad(dec);
  const msgLen = content.readUInt32BE(16);
  const msg = content.subarray(20, 20 + msgLen).toString('utf8');
  const receiveId = content.subarray(20 + msgLen).toString('utf8');
  return { msg, receiveId };
}

function sign(...parts) {
  return crypto.createHash('sha1').update(parts.sort().join('')).digest('hex');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function parseXml(xml) {
  const out = {};
  const re = /<(\w+)>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([\s\S]*?))<\/\1>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    out[m[1]] = (m[2] !== undefined ? m[2] : m[3] || '').trim();
  }
  return out;
}

/** GET 验证回调地址，返回明文 echostr */
export function verifyWecomUrl(query) {
  const { msg_signature: sig, timestamp, nonce, echostr } = query;
  const c = config.channels.wecom;
  if (!c.token || !c.aesKey) return { ok: false, error: '未配置 WECOM_TOKEN / WECOM_AES_KEY' };
  if (!safeEqual(sig, sign(c.token, String(timestamp || ''), String(nonce || ''), String(echostr || '')))) {
    return { ok: false, error: '签名校验失败' };
  }
  const { msg, receiveId } = decrypt(echostr);
  if (receiveId && c.corpId && receiveId !== c.corpId) {
    return { ok: false, error: 'receiveid 不匹配' };
  }
  return { ok: true, echo: msg };
}

export async function accessToken() {
  if (tokenCache.token && Date.now() < tokenCache.exp) return tokenCache.token;
  const c = config.channels.wecom;
  const data = await fetchJson(
    `${API}/gettoken?corpid=${encodeURIComponent(c.corpId)}&corpsecret=${encodeURIComponent(c.secret)}`,
    { timeoutMs: 15000 },
  );
  if (!data.access_token) throw new Error(`获取 access_token 失败：${JSON.stringify(data)}`);
  tokenCache = { token: data.access_token, exp: Date.now() + Math.max(60, (data.expires_in || 7200) - 120) * 1000 };
  return tokenCache.token;
}

/** 主动给成员发消息（被动回复受限时用它） */
export async function sendWecomText(userId, text) {
  const c = config.channels.wecom;
  const token = await accessToken();
  await fetchJson(`${API}/message/send?access_token=${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      touser: userId,
      msgtype: 'text',
      agentid: Number(c.agentId),
      text: { content: text },
      safe: 0,
    }),
    timeoutMs: 15000,
  });
}

/** 群机器人推送（适合定时播报、每日战报） */
export async function sendWecomGroup(text) {
  const url = config.channels.wecom.groupWebhook;
  if (!url) throw new Error('未配置 WECOM_GROUP_WEBHOOK');
  await fetchJson(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ msgtype: 'text', text: { content: text } }),
    timeoutMs: 15000,
  });
}

/** 处理回调 POST，返回 { status, body } */
export async function handleWecomMessage(rawBody, query) {
  const c = config.channels.wecom;
  const xml = String(rawBody || '');
  const outer = parseXml(xml);
  const encrypt = outer.Encrypt;
  if (!encrypt) return { status: 200, body: 'success' };

  const { msg_signature: sig, timestamp, nonce } = query;
  if (!safeEqual(sig, sign(c.token, String(timestamp || ''), String(nonce || ''), encrypt))) {
    return { status: 200, body: 'invalid signature' };
  }

  const { msg, receiveId } = decrypt(encrypt);
  if (c.corpId && receiveId !== c.corpId) return { status: 200, body: 'invalid receiveid' };

  const inner = parseXml(msg);
  if (inner.MsgType !== 'text') return { status: 200, body: 'success' };
  if (inner.MsgId && dedupe(inner.MsgId)) return { status: 200, body: 'success' };

  const from = inner.FromUserName;
  const content = inner.Content || '';

  // 企业微信要求 5 秒内响应，先返回再异步处理
  setImmediate(async () => {
    try {
      const res = await routeIncoming({
        text: content,
        channel: 'wecom',
        customerId: `wecom:${from}`,
      });
      if (res.spoken) await sendWecomText(from, res.spoken);
    } catch (err) {
      console.warn('[wecom] 处理失败：', err.message);
    }
  });

  return { status: 200, body: 'success' };
}
