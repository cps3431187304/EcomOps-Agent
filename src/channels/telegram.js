/**
 * Telegram 渠道：手机 App / 桌面端都可直接对话。
 * 两种接入方式：长轮询（默认，无需公网）或 Webhook（有公网时更省资源）。
 */
import { config } from '../config.js';
import { fetchJson } from '../core/util.js';
import { routeIncoming } from './common.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let running = false;
let offset = 0;

function api(method) {
  return `https://api.telegram.org/bot${config.channels.telegram.token}/${method}`;
}

export async function sendTelegram(chatId, text) {
  const chunks = [];
  const raw = String(text || '');
  for (let i = 0; i < raw.length; i += 3800) chunks.push(raw.slice(i, i + 3800));
  for (const chunk of chunks) {
    await fetchJson(api('sendMessage'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: chunk, disable_web_page_preview: true }),
      timeoutMs: 20000,
    });
  }
}

export async function handleTelegramUpdate(update) {
  const msg = update.message || update.edited_message;
  if (!msg || !msg.text) return null;
  if (msg.from && msg.from.is_bot) return null;

  const chatId = msg.chat.id;
  const allowed = config.channels.telegram.allowedChats;
  if (allowed.length && !allowed.includes(String(chatId))) {
    console.log(`[telegram] 忽略未授权会话 ${chatId}`);
    return null;
  }

  const name = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ');
  const res = await routeIncoming({
    text: msg.text,
    channel: 'telegram',
    customerId: `telegram:${msg.from?.id || chatId}`,
    customer: { name: name || '' },
  });

  if (res.spoken) await sendTelegram(chatId, res.spoken);
  return res;
}

export async function startTelegram() {
  const token = config.channels.telegram.token;
  if (!token) return { started: false, reason: '未配置 TELEGRAM_BOT_TOKEN' };
  if (running) return { started: true, already: true };
  running = true;
  console.log('[telegram] 长轮询已启动');

  (async () => {
    while (running) {
      try {
        const data = await fetchJson(api(`getUpdates?timeout=50&offset=${offset}`), {
          timeoutMs: 65000,
        });
        for (const update of data.result || []) {
          offset = update.update_id + 1;
          handleTelegramUpdate(update).catch((err) =>
            console.warn('[telegram] 处理失败：', err.message),
          );
        }
      } catch (err) {
        if (!running) break;
        console.warn('[telegram] 轮询异常，3 秒后重试：', err.message);
        await sleep(3000);
      }
    }
  })();

  return { started: true };
}

export function stopTelegram() {
  running = false;
  return { stopped: true };
}
