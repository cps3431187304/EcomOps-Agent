/**
 * Slack 渠道：Events API（app_mention / message.im）。
 * 配置：SLACK_BOT_TOKEN / SLACK_SIGNING_SECRET
 */
import crypto from 'node:crypto';
import { config } from '../config.js';
import { fetchJson } from '../core/util.js';
import { routeIncoming } from './common.js';

const seen = new Set();

function verifySignature(rawBody, headers) {
  const secret = config.channels.slack.signingSecret;
  if (!secret) return true;
  const ts = headers['x-slack-request-timestamp'];
  const sig = headers['x-slack-signature'];
  if (!ts || !sig) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const base = `v0:${ts}:${rawBody}`;
  const expected = `v0=${crypto.createHmac('sha256', secret).update(base).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(String(sig));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function sendSlack(channel, text, threadTs) {
  await fetchJson('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      Authorization: `Bearer ${config.channels.slack.botToken}`,
    },
    body: JSON.stringify({ channel, text, thread_ts: threadTs }),
    timeoutMs: 20000,
  });
}

export async function handleSlackEvent(rawBody, parsed, headers) {
  if (!verifySignature(rawBody, headers)) {
    return { status: 401, body: { error: 'invalid signature' } };
  }
  if (parsed.type === 'url_verification') {
    return { status: 200, body: { challenge: parsed.challenge } };
  }
  if (parsed.type !== 'event_callback') return { status: 200, body: { ok: true } };

  const event = parsed.event || {};
  if (event.bot_id || event.subtype === 'bot_message') return { status: 200, body: { ok: true } };
  if (!['app_mention', 'message'].includes(event.type)) return { status: 200, body: { ok: true } };
  if (!event.text) return { status: 200, body: { ok: true } };

  const dedupeKey = parsed.event_id || `${event.channel}:${event.ts}`;
  if (seen.has(dedupeKey)) return { status: 200, body: { ok: true } };
  seen.add(dedupeKey);
  if (seen.size > 500) seen.delete(seen.values().next().value);

  const text = event.text.replace(/<@[A-Z0-9]+>/g, '').trim();
  const res = await routeIncoming({
    text,
    channel: 'slack',
    customerId: `slack:${event.user || 'unknown'}`,
  });

  if (res.spoken) {
    try {
      await sendSlack(event.channel, res.spoken, event.thread_ts || event.ts);
    } catch (err) {
      console.warn('[slack] 发送失败：', err.message);
    }
  }
  return { status: 200, body: { ok: true } };
}
