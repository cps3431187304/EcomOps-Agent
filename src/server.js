/**
 * HTTP 服务：Web 控制台 + REST API + IM 渠道回调。
 * 零依赖，只用 node:http。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, activeChannels } from './config.js';
import { runAgent, capabilities, handleIncoming } from './core/agent.js';
import { scan, rewrite, checklist, categories } from './core/compliance.js';
import { buildProfile, classifyTicket, planDay, dailyBrief, searchCases, replyTemplates, communityTemplates, metrics, weeklyCalendar, detectIntent } from './core/engine.js';
import { searchKb, listSections, kb, stats } from './core/kb.js';
import { store } from './core/store.js';
import { uuid, formatDate, truncate } from './core/util.js';
import { verifyWecomUrl, handleWecomMessage } from './channels/wecom.js';
import { handleFeishuEvent } from './channels/feishu.js';
import { handleSlackEvent } from './channels/slack.js';
import { handleTelegramUpdate, startTelegram } from './channels/telegram.js';
import { handleGeneric } from './channels/generic.js';
import { freshnessStatus, updateSop, verify as verifyKb, changelog as kbChangelog, references, policyWatch } from './core/freshness.js';
import { privacyConfig, piplChecklist, dataMap, scanPII, consentGate, PURPOSES, redact } from './core/privacy.js';
import { inspect as inspectDecision, policySummary, draftApproval, formatApproval, APPROVAL_TYPES } from './core/approval.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

const WEB_DIR = config.webDir;

function json(res, code, data) {
  const body = JSON.stringify(data, null, 0);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token, X-Signature, X-Slack-Signature, X-Slack-Request-Timestamp',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  });
  res.end(body);
}

function text(res, code, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(code, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

async function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function authOk(req, url) {
  if (!config.adminToken) return true;
  const h = req.headers.authorization || '';
  const bearer = h.startsWith('Bearer ') ? h.slice(7) : '';
  const token = bearer || req.headers['x-admin-token'] || url.searchParams.get('token') || '';
  const a = Buffer.from(String(token));
  const b = Buffer.from(config.adminToken);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.resolve(WEB_DIR, rel);
  if (!file.startsWith(WEB_DIR)) {
    text(res, 403, 'Forbidden');
    return true;
  }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return false;
  const ext = path.extname(file).toLowerCase();
  const body = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=3600',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}

// ---------------------------------------------------------------------------
// API 路由
// ---------------------------------------------------------------------------

async function handleApi(req, res, url) {
  const { pathname } = url;
  const method = req.method;

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token, X-Signature, X-Slack-Signature, X-Slack-Request-Timestamp',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    });
    res.end();
    return;
  }

  // ---- 公共 ----
  if (pathname === '/api/health' && method === 'GET') {
    return json(res, 200, {
      ok: true,
      uptime: Math.round(process.uptime()),
      version: '0.1.0',
      llm: capabilities().llm,
      channels: activeChannels(),
      store: store.summary(),
    });
  }

  if (pathname === '/api/meta' && method === 'GET') {
    return json(res, 200, {
      ok: true,
      ...capabilities(),
      channels: activeChannels(),
      store: store.summary(),
      today: formatDate(),
    });
  }

  // ---- 渠道回调（走各自签名校验，不受 adminToken 影响）----
  if (pathname === '/api/feishu/event' && method === 'POST') {
    const raw = await readBody(req);
    let parsed = {};
    try {
      parsed = JSON.parse(raw.toString('utf8') || '{}');
    } catch {
      return json(res, 400, { code: 1, msg: 'invalid json' });
    }
    const out = await handleFeishuEvent(parsed);
    return json(res, out.status, out.body);
  }

  if (pathname === '/api/wecom/callback' && method === 'GET') {
    const out = verifyWecomUrl(Object.fromEntries(url.searchParams));
    if (!out.ok) return text(res, 403, out.error || 'forbidden');
    return text(res, 200, out.echo);
  }

  if (pathname === '/api/wecom/callback' && method === 'POST') {
    const raw = await readBody(req);
    const out = await handleWecomMessage(raw.toString('utf8'), Object.fromEntries(url.searchParams));
    return text(res, out.status, out.body);
  }

  if (pathname === '/api/slack/events' && method === 'POST') {
    const raw = await readBody(req);
    let parsed = {};
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch {
      return json(res, 400, { error: 'invalid json' });
    }
    const out = await handleSlackEvent(raw.toString('utf8'), parsed, req.headers);
    return json(res, out.status, out.body);
  }

  if (pathname === '/api/telegram/webhook' && method === 'POST') {
    const secret = config.channels.telegram.secret;
    if (secret && req.headers['x-telegram-bot-api-secret-token'] !== secret) {
      return json(res, 401, { ok: false, error: 'invalid secret token' });
    }
    const raw = await readBody(req);
    try {
      await handleTelegramUpdate(JSON.parse(raw.toString('utf8')));
    } catch (err) {
      console.warn('[telegram] webhook 处理失败：', err.message);
    }
    return json(res, 200, { ok: true });
  }

  if (pathname === '/api/webhook/generic' && method === 'POST') {
    const raw = await readBody(req);
    let payload = {};
    try {
      payload = JSON.parse(raw.toString('utf8') || '{}');
    } catch {
      return json(res, 400, { ok: false, error: 'invalid json' });
    }
    const out = await handleGeneric(payload, req.headers, raw.toString('utf8'));
    return json(res, out.status, out.body);
  }

  // ---- 其余 API 需要 adminToken（若已配置）----
  if (!authOk(req, url)) return json(res, 401, { ok: false, error: 'unauthorized' });

  const body = ['POST', 'PUT', 'DELETE'].includes(method) ? await readBody(req) : Buffer.alloc(0);
  const parseBody = () => {
    try {
      return JSON.parse(body.toString('utf8') || '{}');
    } catch {
      return {};
    }
  };

  if (pathname === '/api/chat' && method === 'POST') {
    const payload = parseBody();
    if (!payload.message) return json(res, 400, { ok: false, error: '缺少 message' });
    const sessionId = payload.sessionId || uuid('ses');
    const history = payload.history || store.history(sessionId, 8);
    const res1 = await runAgent({
      message: payload.message,
      history,
      customer: payload.customer || {},
      channel: 'web',
    });
    store.appendMessage(sessionId, { role: 'user', content: payload.message });
    store.appendMessage(sessionId, { role: 'assistant', content: res1.reply });
    if (res1.ticket && res1.ticket.level !== 'L1') {
      store.addTicket({
        level: res1.ticket.level,
        message: payload.message,
        intent: res1.intent?.label || '',
        owner: res1.ticket.owner,
        sla: res1.ticket.sla,
        channel: 'web',
      });
    }
    return json(res, 200, { ...res1, sessionId });
  }

  if (pathname === '/api/compliance' && method === 'POST') {
    const { text: src = '' } = parseBody();
    if (!src.trim()) return json(res, 400, { ok: false, error: '缺少 text' });
    return json(res, 200, {
      ok: true,
      scan: scan(src, { mode: 'copy' }),
      rewrite: rewrite(src, { mode: 'copy' }),
      category: categories().find((c) => src.includes(c.category)),
    });
  }

  if (pathname === '/api/rewrite' && method === 'POST') {
    const { text: src = '' } = parseBody();
    return json(res, 200, { ok: true, ...rewrite(src, { mode: 'copy' }) });
  }

  if (pathname === '/api/profile' && method === 'POST') {
    const p = parseBody();
    // 报法第 14/24 条：画像属自动化决策，需单独同意
    if (config.privacy.requireProfileConsent && p.consent !== true) {
      const purpose = PURPOSES.find((x) => x.id === 'profile');
      return json(res, 403, {
        ok: false,
        error: '需要「客户画像与分层推荐」的单独同意后才能生成画像',
        gate: {
          purpose,
          reason: '画像属于自动化决策，需依《个人信息保护法》第 14 条取得单独同意，并按第 24 条提供拒绝方式',
          articles: ['第 14 条 单独同意', '第 24 条 自动化决策与拒绝权', '第 17 条 处理前告知'],
          notice: purpose?.notice || '',
          howto: 'POST /api/privacy/consent { customerId, purpose: "profile", granted: true }',
        },
      });
    }
    return json(res, 200, { ok: true, profile: buildProfile(p) });
  }

  if (pathname === '/api/ticket' && method === 'POST') {
    const p = parseBody();
    if (!p.message) return json(res, 400, { ok: false, error: '缺少 message' });
    const t = classifyTicket(p.message, { amount: Number(p.amount) || 0 });
    const rec =
      t.level !== 'L1'
        ? store.addTicket({
            level: t.level,
            message: p.message,
            intent: detectIntent(p.message).label,
            owner: t.owner,
            sla: t.sla,
            channel: 'web',
          })
        : null;
    return json(res, 200, { ok: true, ticket: t, record: rec });
  }

  if (pathname === '/api/plan' && method === 'GET') {
    const date = url.searchParams.get('date') || formatDate();
    return json(res, 200, { ok: true, plan: dailyBrief(date), week: weeklyCalendar() });
  }

  if (pathname === '/api/kb/search' && method === 'GET') {
    const q = url.searchParams.get('q') || '';
    const top = Math.min(10, Number(url.searchParams.get('top')) || 5);
    return json(res, 200, { ok: true, query: q, results: searchKb(q, { topK: top }) });
  }

  if (pathname === '/api/kb/sections' && method === 'GET') {
    return json(res, 200, { ok: true, sections: listSections() });
  }

  if (pathname === '/api/kb/export' && method === 'GET') {
    const full = fs.readFileSync(path.join(config.dataDir, 'kb.md'), 'utf8');
    res.writeHead(200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="ecom-kb-${kb.meta.version}.md"`,
    });
    return res.end(full);
  }

  if (pathname === '/api/cases' && method === 'GET') {
    return json(res, 200, { ok: true, cases: searchCases(url.searchParams.get('q') || '') });
  }

  if (pathname === '/api/templates' && method === 'GET') {
    return json(res, 200, {
      ok: true,
      reply: replyTemplates(),
      community: communityTemplates(),
      metrics: metrics(),
      checklist: checklist(),
    });
  }

  if (pathname === '/api/customers' && method === 'GET') {
    return json(res, 200, { ok: true, customers: store.listCustomers(Number(url.searchParams.get('limit')) || 50) });
  }

  if (pathname === '/api/customers' && method === 'POST') {
    const p = parseBody();
    if (!p.id) p.id = uuid('cus');
    return json(res, 200, { ok: true, customer: store.upsertCustomer(p.id, p) });
  }

  if (pathname === '/api/tickets' && method === 'GET') {
    return json(res, 200, {
      ok: true,
      tickets: store.listTickets(url.searchParams.get('status') || 'all', Number(url.searchParams.get('limit')) || 50),
    });
  }

  if (pathname.startsWith('/api/tickets/') && pathname.endsWith('/close') && method === 'POST') {
    const id = pathname.split('/')[3];
    return json(res, 200, { ok: true, ticket: store.closeTicket(id) });
  }

  if (pathname === '/api/incoming' && method === 'POST') {
    const p = parseBody();
    if (!p.text) return json(res, 400, { ok: false, error: '缺少 text' });
    return json(res, 200, { ok: true, ...(await handleIncoming({ text: p.text, customer: p.customer || {}, channel: p.channel || 'api' })) });
  }

  // ---- 知识新鲜度 ----
  if (pathname === '/api/freshness' && method === 'GET') {
    return json(res, 200, {
      ok: true,
      status: freshnessStatus(),
      sop: updateSop(),
      changelog: kbChangelog(),
      references: references(),
      watch: policyWatch({ windowDays: 365 }),
    });
  }

  if (pathname === '/api/freshness/verify' && method === 'POST') {
    const p = parseBody();
    const out = verifyKb({ by: p.by || config.approval.approverName, notes: p.notes || '' });
    return json(res, 200, { ok: true, ...out });
  }

  // ---- 个人信息保护 ----
  if (pathname === '/api/privacy' && method === 'GET') {
    return json(res, 200, {
      ok: true,
      config: privacyConfig(),
      purposes: PURPOSES,
      checklist: piplChecklist(),
      dataMap: dataMap(),
      store: store.summary(),
    });
  }

  if (pathname === '/api/privacy/scan' && method === 'POST') {
    const { text: src = '' } = parseBody();
    return json(res, 200, { ok: true, ...scanPII(src), preview: redact(src) });
  }

  if (pathname === '/api/privacy/consent' && method === 'POST') {
    const p = parseBody();
    if (!p.customerId || !p.purpose) return json(res, 400, { ok: false, error: '需要 customerId 与 purpose' });
    if (!PURPOSES.find((x) => x.id === p.purpose)) return json(res, 400, { ok: false, error: '未知处理目的' });
    const cur = store.getCustomer(p.customerId) || {};
    const consent = {
      ...(cur.consent || {}),
      [p.purpose]: p.granted !== false,
      at: new Date().toISOString(),
      source: p.source || 'web',
    };
    const customer = store.upsertCustomer(p.customerId, { consent });
    return json(res, 200, { ok: true, customer, gate: consentGate(p.purpose, customer) });
  }

  if (pathname.startsWith('/api/privacy/customer/') && pathname.endsWith('/export') && method === 'GET') {
    const id = pathname.split('/')[4];
    const data = store.exportCustomer(id);
    if (!data) return json(res, 404, { ok: false, error: '客户不存在' });
    return json(res, 200, { ok: true, ...data });
  }

  if (pathname.startsWith('/api/privacy/customer/') && method === 'DELETE') {
    const id = pathname.split('/')[4];
    return json(res, 200, { ok: true, ...store.deleteCustomer(id) });
  }

  if (pathname === '/api/privacy/purge' && method === 'POST') {
    return json(res, 200, { ok: true, ...store.purgeExpired() });
  }

  // ---- 花钱决策审批 ----
  if (pathname === '/api/approvals' && method === 'GET') {
    return json(res, 200, {
      ok: true,
      policy: policySummary(),
      types: Object.values(APPROVAL_TYPES),
      approvals: store.listApprovals(url.searchParams.get('status') || 'all', 50),
    });
  }

  if (pathname === '/api/approvals/inspect' && method === 'POST') {
    const p = parseBody();
    const hit = inspectDecision(p.text || '', { level: p.level || 'L1' });
    return json(res, 200, {
      ok: true,
      decision: hit,
      draft: hit.hit && hit.kind === 'action' ? draftApproval(hit, { target: p.target || '' }) : null,
    });
  }

  if (pathname === '/api/approvals' && method === 'POST') {
    const p = parseBody();
    const text = p.text || p.reason || '';
    const hit = inspectDecision(text, { level: p.level || 'L1' });
    const fallbackType = APPROVAL_TYPES[p.type] || APPROVAL_TYPES.compensation;
    const draft = hit.hit
      ? draftApproval(hit, { target: p.target || '' })
      : {
          type: fallbackType.id,
          label: fallbackType.label,
          amount: Number(p.amount) || null,
          unit: '元',
          target: p.target || '',
          reason: p.reason || '人工发起',
          risk: fallbackType.risk,
          owner: fallbackType.owner,
          slaHours: fallbackType.slaHours,
          channel: 'web',
          requester: p.requester || '人工',
        };
    const record = store.addApproval({ ...draft, source: 'web', sourceText: truncate(text, 200) });
    return json(res, 200, { ok: true, approval: record, text: formatApproval(record) });
  }

  if (/^\/api\/approvals\/[^/]+\/(approve|reject)$/.test(pathname) && method === 'POST') {
    const parts = pathname.split('/');
    const id = parts[3];
    const action = parts[4];
    const p = parseBody();
    const rec = store.decideApproval(
      id,
      action === 'approve' ? 'approved' : 'rejected',
      p.approver || config.approval.approverName,
      p.note || '',
    );
    if (!rec) return json(res, 404, { ok: false, error: '审批单不存在' });
    return json(res, 200, { ok: true, approval: rec, text: formatApproval(rec) });
  }

  return json(res, 404, { ok: false, error: `未知接口 ${method} ${pathname}` });
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (serveStatic(req, res, decodeURIComponent(url.pathname))) return;
      if (req.method === 'GET' && !url.pathname.includes('.')) {
        if (serveStatic(req, res, '/index.html')) return;
      }
    }
    text(res, 404, 'Not Found');
  } catch (err) {
    console.error('[server] 未处理异常：', err);
    if (!res.headersSent) json(res, 500, { ok: false, error: String(err.message || err) });
    else res.end();
  }
});

function banner() {
  const info = capabilities();
  const ch = activeChannels();
  const lines = [
    '',
    '  ┌──────────────────────────────────────────────┐',
    `  │  ${config.agentName} · ${config.agentTitle}`.padEnd(48) + '│',
    '  └──────────────────────────────────────────────┘',
    `  控制台      http://127.0.0.1:${config.port}`,
    `  知识库      ${info.kb.title} ${info.kb.version}（${stats().chunks} 个章节 / ${stats().chars} 字）`,
    `  推理模式    ${info.llm.enabled ? `LLM · ${info.llm.model}` : '离线规则引擎（未配置 API Key）'}`,
    `  渠道        ${Object.entries(ch).filter(([, v]) => v).map(([k]) => k).join(' / ') || '仅 Web'}`,
    `  数据文件    ${config.storeFile}`,
    '',
  ];
  console.log(lines.join('\n'));
}

server.listen(config.port, config.host, () => {
  banner();
  if (config.channels.telegram.token && (process.argv.includes('--telegram') || process.env.TELEGRAM_AUTOSTART === 'true')) {
    startTelegram().catch((err) => console.warn('[telegram] 启动失败：', err.message));
  }
});

function shutdown(sig) {
  console.log(`\n[server] ${sig} 退出，保存数据…`);
  store.save();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

export { server };


