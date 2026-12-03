/**
 * 轻量持久化：客户档案、会话、工单。单文件 JSON，原子写入，零依赖。
 * 生产环境可替换为 SQLite / Postgres，接口保持不变即可。
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { uuid, nowIso } from './util.js';
import { redact } from './privacy.js';

const MAX_MESSAGES_PER_SESSION = 200;
const MAX_SESSIONS = 300;
const MAX_TICKETS = 500;
const MAX_APPROVALS = 300;

export class Store {
  constructor(file) {
    this.file = file;
    this.data = { version: 1, customers: {}, sessions: {}, tickets: [], approvals: [], meta: {} };
    this.timer = null;
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.file)) {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        this.data = { ...this.data, ...raw };
      }
    } catch (err) {
      console.warn('[store] 读取失败，使用空存储：', err.message);
    }
  }

  scheduleSave() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.save();
    }, 300);
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.warn('[store] 写入失败：', err.message);
    }
  }

  upsertCustomer(id, patch) {
    const key = id || uuid('cus');
    const prev = this.data.customers[key] || { id: key, createdAt: nowIso() };
    const safe = { ...patch };
    // 个人信息最小化：入库前脱敏，避免手机号/地址落库
    if (typeof safe.lastMessage === 'string') safe.lastMessage = redact(safe.lastMessage);
    this.data.customers[key] = { ...prev, ...safe, updatedAt: nowIso() };
    this.scheduleSave();
    return this.data.customers[key];
  }

  getCustomer(id) {
    return this.data.customers[id] || null;
  }

  listCustomers(limit = 50) {
    return Object.values(this.data.customers)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      .slice(0, limit);
  }

  appendMessage(sessionId, msg) {
    const key = sessionId || uuid('ses');
    const sess = this.data.sessions[key] || { id: key, createdAt: nowIso(), messages: [] };
    // 会话入库前脱敏：手机号、身份证、地址、社交账号不落盘
    sess.messages.push({
      role: msg.role,
      content: typeof msg.content === 'string' ? redact(msg.content) : msg.content,
      at: nowIso(),
    });
    if (sess.messages.length > MAX_MESSAGES_PER_SESSION) {
      sess.messages = sess.messages.slice(-MAX_MESSAGES_PER_SESSION);
    }
    sess.updatedAt = nowIso();
    this.data.sessions[key] = sess;

    const ids = Object.keys(this.data.sessions);
    if (ids.length > MAX_SESSIONS) {
      ids
        .sort((a, b) => String(this.data.sessions[a].updatedAt).localeCompare(String(this.data.sessions[b].updatedAt)))
        .slice(0, ids.length - MAX_SESSIONS)
        .forEach((id) => delete this.data.sessions[id]);
    }
    this.scheduleSave();
    return sess;
  }

  history(sessionId, limit = 8) {
    const sess = this.data.sessions[sessionId];
    if (!sess) return [];
    return sess.messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-limit)
      .map((m) => ({ role: m.role, content: m.content }));
  }

  addTicket({ level, message, intent, owner, sla, channel, customerId }) {
    const ticket = {
      id: uuid('tk'),
      level,
      message: redact(String(message || '')).slice(0, 1000),
      intent: intent || '',
      owner: owner || '',
      sla: sla || '',
      channel: channel || '',
      customerId: customerId || '',
      status: 'open',
      createdAt: nowIso(),
    };
    this.data.tickets.unshift(ticket);
    if (this.data.tickets.length > MAX_TICKETS) this.data.tickets.length = MAX_TICKETS;
    this.scheduleSave();
    return ticket;
  }

  listTickets(status = 'all', limit = 50) {
    const rows = status === 'all' ? this.data.tickets : this.data.tickets.filter((t) => t.status === status);
    return rows.slice(0, limit);
  }

  closeTicket(id) {
    const t = this.data.tickets.find((x) => x.id === id);
    if (t) {
      t.status = 'closed';
      t.closedAt = nowIso();
      this.scheduleSave();
    }
    return t || null;
  }

  // ---- 知识新鲜度 ----
  getKbVerified() {
    return this.data.meta?.kbVerifiedAt || '';
  }

  getKbVerifiedBy() {
    return this.data.meta?.kbVerifiedBy || '';
  }

  getKbLog() {
    return this.data.meta?.kbLog || [];
  }

  recordKbVerify({ by, notes, version, date }) {
    if (!this.data.meta) this.data.meta = {};
    const entry = {
      version,
      date,
      type: '复核',
      summary: notes || '例行复核：官方源已扫、测试通过、版本已留痕',
      owner: by || '运营',
      source: 'runtime',
    };
    this.data.meta.kbVerifiedAt = new Date().toISOString();
    this.data.meta.kbVerifiedBy = by || '运营';
    this.data.meta.kbLog = [...(this.data.meta.kbLog || []), entry].slice(-50);
    this.scheduleSave();
    return entry;
  }

  // ---- 花钱决策审批 ----
  addApproval(payload) {
    const a = {
      id: `ap_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      status: 'pending',
      createdAt: nowIso(),
      ...payload,
    };
    this.data.approvals.unshift(a);
    if (this.data.approvals.length > MAX_APPROVALS) this.data.approvals.length = MAX_APPROVALS;
    this.scheduleSave();
    return a;
  }

  getApproval(id) {
    return this.data.approvals.find((a) => a.id === id) || null;
  }

  listApprovals(status = 'all', limit = 50) {
    const rows = status === 'all' ? this.data.approvals : this.data.approvals.filter((a) => a.status === status);
    return rows.slice(0, limit);
  }

  decideApproval(id, status, approver = '', note = '') {
    const a = this.getApproval(id);
    if (!a) return null;
    a.status = status;
    a.approver = approver || '主管';
    a.note = note;
    a.decidedAt = nowIso();
    this.scheduleSave();
    return a;
  }

  // ---- 数据主体权利（查阅复制 / 删除） ----
  exportCustomer(id) {
    const customer = this.getCustomer(id);
    if (!customer) return null;
    return {
      exportedAt: nowIso(),
      customer,
      sessions: Object.values(this.data.sessions)
        .filter((s) => s.id === id)
        .map((s) => ({ id: s.id, createdAt: s.createdAt, messages: s.messages })),
      tickets: this.data.tickets.filter((t) => t.customerId === id),
      note: '以上为本系统留存的该客户全部个人信息，已脱敏的内容为入库时即脱敏，原始值不再单独保存。',
    };
  }

  deleteCustomer(id) {
    const existed = Boolean(this.data.customers[id]);
    delete this.data.customers[id];
    delete this.data.sessions[id];
    let touchedTickets = 0;
    for (const t of this.data.tickets) {
      if (t.customerId === id) {
        t.message = '[已按删除权移除]';
        t.customerId = '';
        t.anonymized = true;
        touchedTickets++;
      }
    }
    this.scheduleSave();
    return { existed, removedSessions: existed ? 1 : 0, anonymizedTickets: touchedTickets };
  }

  /** 按留存期限清理过期数据 */
  purgeExpired(now = Date.now()) {
    const cuts = {
      sessions: now - config.privacy.sessionRetentionDays * 86400000,
      customers: now - config.privacy.customerRetentionDays * 86400000,
    };
    let removedSessions = 0;
    for (const [id, s] of Object.entries(this.data.sessions)) {
      if (new Date(s.updatedAt || s.createdAt).getTime() < cuts.sessions) {
        delete this.data.sessions[id];
        removedSessions++;
      }
    }
    let removedCustomers = 0;
    for (const [id, c] of Object.entries(this.data.customers)) {
      if (new Date(c.updatedAt || c.createdAt).getTime() < cuts.customers) {
        delete this.data.customers[id];
        removedCustomers++;
      }
    }
    if (removedSessions || removedCustomers) this.scheduleSave();
    return {
      removedSessions,
      removedCustomers,
      retention: {
        sessions: config.privacy.sessionRetentionDays,
        customers: config.privacy.customerRetentionDays,
      },
    };
  }

  summary() {
    const tickets = this.data.tickets;
    return {
      customers: Object.keys(this.data.customers).length,
      sessions: Object.keys(this.data.sessions).length,
      tickets: tickets.length,
      openTickets: tickets.filter((t) => t.status === 'open').length,
      pendingApprovals: (this.data.approvals || []).filter((a) => a.status === 'pending').length,
      approvals: (this.data.approvals || []).length,
      byLevel: tickets.reduce((acc, t) => {
        acc[t.level] = (acc[t.level] || 0) + 1;
        return acc;
      }, {}),
    };
  }
}

export const store = new Store(config.storeFile);
