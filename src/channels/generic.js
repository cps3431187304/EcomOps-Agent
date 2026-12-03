/**
 * 通用 Webhook 渠道：给任意 IM / 客服系统 / 自动化平台对接。
 *   POST /api/webhook/generic
 *   { "text": "客户原话", "user": "u_123", "name": "林女士", "disc": "C" }
 * 返回 { reply, ticket, intent, ... }，可直接被 n8n、Coze、Zapier、自建客服面板调用。
 * 若配置 GENERIC_WEBHOOK_SECRET，则要求请求头 x-signature = sha256(secret + body)。
 */
import crypto from 'node:crypto';
import { config } from '../config.js';
import { routeIncoming } from './common.js';

export function verifyGeneric(rawBody, headers) {
  const secret = config.channels.generic.secret;
  if (!secret) return true;
  const sig = headers['x-signature'] || '';
  const expected = crypto.createHash('sha256').update(secret + rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(sig));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function handleGeneric(payload, headers, rawBody) {
  if (!verifyGeneric(rawBody, headers)) {
    return { status: 401, body: { ok: false, error: 'invalid signature' } };
  }
  const text = payload?.text || payload?.message || payload?.content || '';
  if (!text) return { status: 400, body: { ok: false, error: '缺少 text 字段' } };

  const res = await routeIncoming({
    text,
    channel: payload.channel || 'generic',
    customerId: `generic:${payload.user || payload.userId || 'anonymous'}`,
    customer: {
      name: payload.name || '',
      disc: payload.disc || '',
      annualSpend: payload.annualSpend || 0,
    },
  });

  return {
    status: 200,
    body: {
      ok: true,
      reply: res.spoken,
      draft: res.draft,
      intent: res.intent,
      ticket: res.ticketRecord
        ? { id: res.ticketRecord.id, level: res.ticketRecord.level, owner: res.ticketRecord.owner }
        : res.ticket
          ? { level: res.ticket.level, owner: res.ticket.owner }
          : null,
      actions: res.actions,
      mode: res.mode,
    },
  };
}
