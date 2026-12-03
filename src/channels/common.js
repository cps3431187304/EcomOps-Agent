/**
 * 渠道公共逻辑：统一做「记档 → 生成回复 → 自动开工单」。
 */
import { store } from '../core/store.js';
import { runAgent, handleIncoming } from '../core/agent.js';
import { dailyBrief, classifyTicket, buildProfile, searchCases } from '../core/engine.js';
import { scan, rewrite } from '../core/compliance.js';
import { searchKb } from '../core/kb.js';
import { truncate } from '../core/util.js';

/** 客户消息：自动回复 + 自动建单 */
export async function answerCustomer({ text, channel, customerId, customer = {} }) {
  const res = await handleIncoming({ text, customer, channel });
  const id = customerId || `${channel}:anonymous`;

  store.upsertCustomer(id, {
    name: customer.name || '',
    disc: customer.disc || '',
    channel,
    lastMessage: truncate(text, 200),
    lastSeenAt: new Date().toISOString(),
  });
  store.appendMessage(id, { role: 'user', content: text });
  store.appendMessage(id, { role: 'assistant', content: res.spoken });

  let ticket = null;
  if (res.ticket && res.ticket.level !== 'L1') {
    ticket = store.addTicket({
      level: res.ticket.level,
      message: text,
      intent: res.intent?.label,
      owner: res.ticket.owner,
      sla: res.ticket.sla,
      channel,
      customerId: id,
    });
  }
  return { ...res, ticketRecord: ticket };
}

/** IM 里的运营指令：/plan /check /kb /case /profile /ticket */
export async function handleCommand(text) {
  const m = /^\/(\w+)\s*([\s\S]*)$/.exec(String(text || '').trim());
  if (!m) return null;
  const cmd = m[1].toLowerCase();
  const arg = m[2].trim();

  if (cmd === 'start' || cmd === 'help') {
    return [
      '我是运策，电商运营智能体。两种用法：',
      '· 直接说客户的原话，我生成可发送的客服回复（如“这个能便宜点吗”）',
      '· 用指令做运营动作：',
      '/plan 今日排期',
      '/check <文案> 合规体检与改写',
      '/kb <问题> 查知识库',
      '/case <主题> 找案例',
      '/profile <年消费> <客单> <DISC> 生成画像',
      '/ticket <投诉内容> 工单分诊',
    ].join('\n');
  }

  if (cmd === 'plan') {
    const p = dailyBrief();
    return [
      `${p.greeting}`,
      '',
      ...p.tasks.map((t) => `${t.time} ${t.action}（${t.owner}）`),
      '',
      `合规自查：#${p.complianceFocus?.no} ${p.complianceFocus?.item}（${p.complianceFocus?.risk}风险）`,
      `指标关注：${p.metricFocus?.metric}｜健康值 ${p.metricFocus?.healthy}`,
    ].join('\n');
  }

  if (cmd === 'check') {
    if (!arg) return '用法：/check <文案>';
    const s = scan(arg, { mode: 'copy' });
    const rw = rewrite(arg, { mode: 'copy' });
    const lines = [`合规评分 ${s.score}（${s.grade}）· ${s.findings.length} 处风险`];
    s.findings.slice(0, 5).forEach((f) => lines.push(`· ${f.type}｜“${f.term}” → ${f.advice}`));
    if (rw.changed) lines.push('', '改写：', rw.text);
    return lines.join('\n');
  }

  if (cmd === 'kb') {
    const rows = searchKb(arg, { topK: 3 });
    if (!rows.length) return '知识库没有直接对应条目，换个关键词试试。';
    return rows
      .map((r, i) => `${i + 1}. ${r.path.join(' > ')}\n${truncate(r.plain || r.text, 220)}`)
      .join('\n\n');
  }

  if (cmd === 'case') {
    const rows = searchCases(arg).slice(0, 3);
    return rows
      .map((c) => `【${c.title}】\n${truncate(c.play, 200)}\n可复用：${(c.reuse || []).join('；')}`)
      .join('\n\n');
  }

  if (cmd === 'profile') {
    const nums = arg.match(/\d+/g) || [];
    const p = buildProfile({
      annualSpend: Number(nums[0] || 0),
      aov: Number(nums[1] || 0),
      disc: (/[DISC]/i.exec(arg) || [])[0] || '',
    });
    return [
      `层级：${p.card.tier}`,
      `性格：${p.card.disc}`,
      `生命周期：${p.card.lifecycle}`,
      '策略：',
      ...p.actions.map((a, i) => `${i + 1}. ${a}`),
    ].join('\n');
  }

  if (cmd === 'ticket') {
    const t = classifyTicket(arg);
    return [
      `${t.level} · ${t.owner}`,
      `时限：${t.sla}`,
      `授权：${t.authority}`,
      `事由：${t.why}`,
    ].join('\n');
  }

  return null;
}

/** 统一的渠道入口：先看指令，再走客户回复 */
export async function routeIncoming({ text, channel, customerId, customer = {}, allowCommands = true }) {
  const cmd = allowCommands ? await handleCommand(text) : null;
  if (cmd) {
    store.appendMessage(customerId || `${channel}:ops`, { role: 'user', content: text });
    store.appendMessage(customerId || `${channel}:ops`, { role: 'assistant', content: cmd });
    return { ok: true, spoken: cmd, kind: 'ops', mode: 'offline', trace: [] };
  }
  const res = await answerCustomer({ text, channel, customerId, customer });
  return { ok: true, kind: 'customer', ...res };
}

/** 运营问答（Web/API 与 IM 指令共用） */
export async function askAgent({ message, history, customer, channel }) {
  return runAgent({ message, history, customer, channel });
}
