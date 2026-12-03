/* ==========================================================================
   运策 · 电商运营智能体 — 前端逻辑（无框架、无构建）
   ========================================================================== */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const state = {
  meta: null,
  sessionId: localStorage.getItem('ecom_session') || '',
  customerId: localStorage.getItem('ecom_customer') || '',
  busy: false,
  installPrompt: null,
  lastPlan: '',
  apprText: '',
};

const TITLES = {
  chat: ['对话', '客户原话直接粘进来，我给出可发送的回复与依据。'],
  compliance: ['合规体检', '上线前扫一遍：绝对化用语、功效宣称、价格欺诈、诱导好评。'],
  profile: ['客户画像', '把“人群包”还原成具体的人：分层、性格、触达节奏。'],
  ops: ['社群运营', '一日四段的 SOP、一周内容日历与合规自查重点。'],
  tickets: ['客诉工单', '按 L1—L4 自动定级，给出处理人、时限与授权边界。'],
  approvals: ['审批', '改价、赔付、投放预算：智能体只建议，人签字才执行。'],
  kb: ['知识库', '58 个章节、34 张规则表，全部来自《电商运营知识库》。'],
  connect: ['接入', '浏览器、手机主屏、企业微信、飞书、Telegram、任意 Webhook。'],
};

const SUGGESTS = [
  '客户说太贵了，能便宜点吗',
  '帮我检查这段详情页：全网最低价，七天美白，好评返现10元',
  '今天社群怎么排',
  '生成一个年消费 12000、C 型客户的画像',
  '瑞幸的社群打法怎么复制到我的店',
  '收到货按压泵坏了，客户要投诉到 12315',
  '客诉 L2 和 L3 的区别是什么',
];

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 轻量 markdown：**粗体**、`代码`、【小标题】 */
function fmt(text) {
  let html = esc(text);
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  return html;
}

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `请求失败 ${res.status}`);
    err.data = data;
    err.status = res.status;
    throw err;
  }
  return data;
}

async function copy(text, label = '已复制') {
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast(label);
  }
}

function tag(text, cls = '') {
  return `<span class="tag ${cls}">${esc(text)}</span>`;
}

const TOPIC_LABEL = {
  reply: '客服回复',
  compliance: '合规体检',
  ticket: '客诉分诊',
  plan: '社群排期',
  profile: '客户画像',
  cases: '案例检索',
  kb: '知识检索',
  approval: '审批拦截',
  freshness: '知识新鲜度',
  privacy: '个人信息保护',
};

// ---------------------------------------------------------------------------
// 导航
// ---------------------------------------------------------------------------

function switchView(view) {
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $$('.view').forEach((v) => v.classList.toggle('active', v.dataset.view === view));
  const [title, sub] = TITLES[view] || ['', ''];
  $('#viewTitle').textContent = title;
  $('#viewSub').textContent = sub;
  location.hash = view === 'chat' ? '' : `#${view}`;
  if (view === 'kb') {
    renderSections();
    loadFreshness();
  }
  if (view === 'connect') renderConnect();
  if (view === 'ops' && !state.lastPlan) runPlan();
  if (view === 'tickets') loadTickets();
  if (view === 'approvals') {
    loadApprovals();
    if (state.meta?.governance?.approvalEnabled === false) {
      $('#govPill').textContent = '已关闭';
      $('#govPill').style.background = 'var(--danger-soft)';
      $('#govPill').style.color = 'var(--danger)';
    }
  }
}

// ---------------------------------------------------------------------------
// 对话
// ---------------------------------------------------------------------------

function addMsg(role, html, meta = '', more = '') {
  const log = $('#chatLog');
  const wrap = document.createElement('div');
  wrap.className = `msg ${role}`;
  wrap.innerHTML = `
    <div class="avatar">${role === 'user' ? '我' : '运'}</div>
    <div class="body">
      <div class="bubble">${html}</div>
      ${meta ? `<div class="msg-meta">${meta}</div>` : ''}
      ${more || ''}
    </div>`;
  log.appendChild(wrap);
  log.scrollTop = log.scrollHeight;
  return wrap;
}

function addTyping() {
  const log = $('#chatLog');
  const el = document.createElement('div');
  el.className = 'msg assistant';
  el.id = 'typingMsg';
  el.innerHTML = `<div class="avatar">运</div><div class="body"><div class="bubble"><span class="typing"><i></i><i></i><i></i></span></div></div>`;
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
}

function removeTyping() {
  $('#typingMsg')?.remove();
}

function renderResult(res) {
  const isCustomer = res.kind === 'customer';
  const body = isCustomer && res.spoken ? res.spoken : res.reply;

  const tags = [];
  tags.push(tag(TOPIC_LABEL[res.topic] || (isCustomer ? '客服回复' : '运营建议'), 'brand'));
  if (res.mode === 'llm') tags.push(tag('LLM', 'ok'));
  else if (res.mode === 'offline-fallback') tags.push(tag('LLM 失败·已降级', 'warn'));
  else if (res.mode === 'guardrail') tags.push(tag('已拦截·需人工签字', 'danger'));
  else tags.push(tag('离线规则', ''));
  if (res.intent?.label) tags.push(tag(`意图：${res.intent.label}`));
  if (res.ticket?.level) {
    const lv = res.ticket.level;
    tags.push(tag(`${lv} · ${res.ticket.owner}`, lv === 'L1' ? 'ok' : lv === 'L4' ? 'danger' : 'warn'));
  }

  const parts = [];
  if (res.explain) parts.push(res.explain);
  if (res.actions?.length) {
    parts.push('下一步：\n' + res.actions.map((a) => `· ${a}`).join('\n'));
  }
  if (res.trace?.length) {
    parts.push(
      '工具调用：\n' +
        res.trace.map((t) => `· ${t.tool}（${t.ok ? '成功' : '失败'}）${t.brief || ''}`).join('\n'),
    );
  }
  const cites = (res.citations || [])
    .slice(0, 4)
    .map((c) => `<span class="cite">${esc((c.path || []).join(' › ') || c.title)}</span>`)
    .join('');
  if (cites) parts.push('引用：');

  const more = parts.length
    ? `<details class="more"><summary>依据、动作与引用</summary><div class="more-body">${fmt(
        parts.join('\n\n'),
      )}${cites ? `\n${cites}` : ''}</div></details>`
    : '';

  addMsg('assistant', fmt(body), tags.join(''), more);

  const sug = $('#chatSuggest');
  sug.innerHTML = '';
  (res.suggestions || []).forEach((s) => {
    const b = document.createElement('button');
    b.className = 'suggest';
    b.textContent = s;
    b.onclick = () => sendChat(s);
    sug.appendChild(b);
  });
}

async function sendChat(text) {
  const msg = String(text || '').trim();
  if (!msg || state.busy) return;
  state.busy = true;
  $('#sendBtn').disabled = true;

  addMsg('user', fmt(msg));
  addTyping();

  try {
    const res = await api('/api/chat', {
      method: 'POST',
      body: { message: msg, sessionId: state.sessionId || undefined },
    });
    state.sessionId = res.sessionId || state.sessionId;
    localStorage.setItem('ecom_session', state.sessionId);
    removeTyping();
    renderResult(res);
  } catch (err) {
    removeTyping();
    addMsg('assistant', fmt(`出错了：${err.message}`), tag('异常', 'danger'));
  } finally {
    state.busy = false;
    $('#sendBtn').disabled = false;
    $('#chatInput').focus();
  }
}

function initChat() {
  addMsg(
    'assistant',
    fmt(
      '我是**运策**，基于《电商运营知识库》的运营与客服智能体。\n\n' +
        '· 客户消息：直接粘原话，我给出**可发送的回复**（含意图判断、工单定级）\n' +
        '· 运营事务：合规体检、客户画像、社群排期、客诉分诊、案例检索\n' +
        '· 治理动作：知识保鲜、数据合规、花钱决策审批\n\n' +
        '当前未配置模型 Key，走**离线规则引擎**，所有结论仍来自知识库原文。',
    ),
    tag('就绪', 'ok') + tag('知识库 V1.0') + tag('治理已启用'),
  );

  const box = $('#chatSuggest');
  SUGGESTS.forEach((s) => {
    const b = document.createElement('button');
    b.className = 'suggest';
    b.textContent = s;
    b.onclick = () => sendChat(s);
    box.appendChild(b);
  });

  const form = $('#composer');
  const input = $('#chatInput');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = input.value;
    input.value = '';
    input.style.height = 'auto';
    sendChat(v);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(140, input.scrollHeight)}px`;
  });
  $('#clearChat').onclick = () => {
    $('#chatLog').innerHTML = '';
    state.sessionId = '';
    localStorage.removeItem('ecom_session');
    initChat();
  };
}

// ---------------------------------------------------------------------------
// 合规体检
// ---------------------------------------------------------------------------

const COMP_SAMPLES = [
  ['绝对化+功效', '全网最低价，销量第一，七天美白，治疗痘痘，百分百有效'],
  ['诱导好评', '五星好评返现10元，晒图必返，仅限好评有礼'],
  ['价格促销', '原价999元，今日秒杀仅剩3件，最后1小时，到手价99元'],
];

function initCompliance() {
  const box = $('#compSamples');
  COMP_SAMPLES.forEach(([name, text]) => {
    const b = document.createElement('button');
    b.className = 'btn ghost';
    b.style.fontSize = '11.5px';
    b.style.padding = '6px 11px';
    b.textContent = name;
    b.onclick = () => {
      $('#compInput').value = text;
      runCompliance();
    };
    box.appendChild(b);
  });

  $('#compRun').onclick = runCompliance;
  $('#compDemo').onclick = () => {
    $('#compInput').value = COMP_SAMPLES[0][1];
    runCompliance();
  };

  const cl = $('#checklistBox');
  if (!cl) return;
  // 清单由 meta 提供，init 时渲染
}

async function runCompliance() {
  const text = $('#compInput').value.trim();
  if (!text) return toast('先粘贴一段文案');
  const box = $('#compResult');
  box.innerHTML = `<div class="empty"><div class="typing"><i></i><i></i><i></i></div><p>正在比对规则…</p></div>`;
  try {
    const r = await api('/api/compliance', { method: 'POST', body: { text } });
    renderCompliance(r, box);
  } catch (err) {
    box.innerHTML = `<div class="empty"><p>体检失败：${esc(err.message)}</p></div>`;
  }
}

function ring(score) {
  const c = 2 * Math.PI * 40;
  const color = score >= 90 ? 'var(--ok)' : score >= 75 ? 'var(--brand)' : score >= 60 ? 'var(--warn)' : 'var(--danger)';
  return `<div class="ring">
    <svg viewBox="0 0 92 92">
      <circle class="track" cx="46" cy="46" r="40" fill="none"/>
      <circle class="bar" cx="46" cy="46" r="40" fill="none" stroke="${color}"
        stroke-dasharray="${(c * score) / 100} ${c}"/>
    </svg>
    <div class="label"><div class="num" style="color:${color}">${score}</div><div class="grade">${score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : 'D'} 级</div></div>
  </div>`;
}

function renderCompliance(r, box) {
  const s = r.scan;
  const rw = r.rewrite;
  const findings = s.findings
    .map(
      (f) => `<div class="finding ${f.severity}">
        <div class="f-top">
          <span class="f-type">${esc(f.type)}</span>
          <span class="f-term">${esc(f.term)}</span>
          <span class="tag ${f.severity === 'blocker' ? 'danger' : f.severity === 'high' ? 'accent' : 'warn'}">${esc(f.severityLabel)}</span>
        </div>
        <div class="f-advice">${esc(f.advice)}</div>
        <div class="f-src">依据：${esc(f.source)}</div>
      </div>`,
    )
    .join('');

  const manual = rw.manual?.length
    ? `<div class="section-label">仍需人工判断</div>` +
      rw.manual
        .slice(0, 5)
        .map((m) => `<div class="finding medium"><div class="f-top"><span class="f-term">${esc(m.term)}</span></div><div class="f-advice">${esc(m.advice)}</div></div>`)
        .join('')
    : '';

  box.innerHTML = `
    <div class="score-head">
      ${ring(s.score)}
      <div class="score-copy">
        <h3>${s.pass ? '可以进入人工复核' : '不建议直接发布'}</h3>
        <p>${esc(s.summary)}<br/>共比对 ${s.rulesChecked} 条规则，命中 ${s.findings.length} 处。</p>
      </div>
    </div>
    ${findings || '<div class="finding"><div class="f-advice">未命中知识库中的高风险表述。仍需确认：资质是否齐全、依据是否留存、承诺能否兑现。</div></div>'}
    ${
      rw.changed
        ? `<div class="rewrite-box">
            <div class="rewrite-head"><span>改写版本（${rw.before.score} → ${rw.after.score} 分）</span>
            <button class="link" data-copy="rewrite">复制</button></div>
            <div class="rewrite-body" id="rewriteBody">${esc(rw.text)}</div>
          </div>`
        : ''
    }
    ${manual}
    ${
      r.category
        ? `<div class="section-label">类目提示 · ${esc(r.category.category)}</div>
           <div class="finding"><div class="f-advice"><b>必备资质</b>：${esc(r.category.license)}<br/><b>宣传红线</b>：${esc(r.category.redline)}<br/><b>履约售后</b>：${esc(r.category.fulfillment)}</div></div>`
        : ''
    }
  `;

  const copyBtn = box.querySelector('[data-copy="rewrite"]');
  if (copyBtn) copyBtn.onclick = () => copy($('#rewriteBody').textContent, '改写版已复制');
}

// ---------------------------------------------------------------------------
// 客户画像
// ---------------------------------------------------------------------------

function initProfile() {
  $('#profileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const fd = new FormData(form);
    const payload = Object.fromEntries(fd.entries());
    ['annualSpend', 'aov'].forEach((k) => (payload[k] = Number(payload[k] || 0)));
    payload.consent = $('#profileConsent').checked;
    const box = $('#profileResult');
    box.innerHTML = `<div class="empty"><div class="typing"><i></i><i></i><i></i></div><p>正在计算分层…</p></div>`;
    try {
      const r = await api('/api/profile', { method: 'POST', body: payload });
      renderProfile(r.profile, box);
    } catch (err) {
      if (err.data?.gate) return renderConsentGate(err.data.gate, box, form);
      box.innerHTML = `<div class="empty"><p>生成失败：${esc(err.message)}</p></div>`;
    }
  });

  $('#profileDemo').onclick = () => {
    const f = $('#profileForm');
    f.name.value = '林女士';
    f.city.value = '上海';
    f.annualSpend.value = 12000;
    f.aov.value = 900;
    f.disc.value = 'C';
    f.lifecycle.value = '复购';
    f.concerns.value = '担心成分不安全，怕买贵';
    f.channel.value = '企业微信 + 短信';
    f.requestSubmit();
  };
}

/** 个保法第 14/24 条：没有单独同意就不生成画像 */
function renderConsentGate(gate, box, form) {
  box.innerHTML = `
    <div class="gov-banner" style="margin-bottom:14px">
      <div class="gov-mark" style="background:var(--warn-soft);color:var(--warn)">!</div>
      <div class="gov-copy">
        <h2>已拦截：缺少画像单独同意</h2>
        <p>${esc(gate.reason)}</p>
      </div>
    </div>
    <div class="kv">
      <div class="k">处理目的</div><div class="v">${esc(gate.purpose?.name || '')}</div>
      <div class="k">法律依据</div><div class="v">${esc(gate.purpose?.basis || '')}</div>
      <div class="k">对应条款</div><div class="v">${(gate.articles || []).map(esc).join('；')}</div>
    </div>
    <div class="pc-note">应告知客户：${esc(gate.notice)}</div>
    <div class="panel-actions">
      <button class="btn primary" id="consentGrant">记录同意并重试</button>
      <button class="btn ghost" id="consentCancel">先不生成</button>
    </div>
  `;
  $('#consentCancel').onclick = () => {
    box.innerHTML = `<div class="empty"><p>已取消</p><span>未取得同意时不得生成画像，也不得据此差别定价</span></div>`;
  };
  $('#consentGrant').onclick = async () => {
    if (!state.customerId) {
      state.customerId = `cus_web_${Date.now().toString(36)}`;
      localStorage.setItem('ecom_customer', state.customerId);
    }
    try {
      await api('/api/privacy/consent', {
        method: 'POST',
        body: { customerId: state.customerId, purpose: 'profile', granted: true, source: 'web' },
      });
      $('#profileConsent').checked = true;
      toast('已记录单独同意');
      form.requestSubmit();
    } catch (err) {
      toast(`记录失败：${err.message}`);
    }
  };
}

function renderProfile(p, box) {
  const c = p.card;
  box.innerHTML = `
    <div class="profile-card">
      <div class="pc-head">
        <div>
          <div class="pc-name">${esc(c.name)}</div>
          <div class="pc-sub">${esc(c.basic)}</div>
        </div>
        <div class="pc-tier">${esc((c.tier || '').split('（')[0])}</div>
      </div>
      <div class="pc-grid">
        <div class="pc-cell"><div class="k">年消费 / 客单</div><div class="v">${esc(c.annualSpend)} · ${esc(c.aov)}</div></div>
        <div class="pc-cell"><div class="k">生命周期</div><div class="v">${esc(c.lifecycle)}</div></div>
        <div class="pc-cell"><div class="k">性格与沟通</div><div class="v">${esc(c.disc)}</div></div>
        <div class="pc-cell"><div class="k">偏好渠道</div><div class="v">${esc(c.preferredChannel)}</div></div>
        <div class="pc-cell" style="grid-column:1/-1"><div class="k">主要顾虑</div><div class="v">${esc(c.concerns)}</div></div>
      </div>
      <div>
        <div class="section-label" style="margin-top:0">运营策略</div>
        <ul class="pc-actions">${p.actions.map((a, i) => `<li><b>${i + 1}</b><span>${esc(a)}</span></li>`).join('')}</ul>
      </div>
      ${p.taboo ? `<div class="finding high"><div class="f-top"><span class="f-type">沟通禁忌</span></div><div class="f-advice">${esc(p.taboo)}</div></div>` : ''}
      ${p.warnings?.length ? `<div class="finding medium"><div class="f-top"><span class="f-type">风险提示</span></div><div class="f-advice">${p.warnings.map(esc).join('<br/>')}</div></div>` : ''}
      <div class="pc-note">${esc(p.boundary)}</div>
    </div>`;
}

// ---------------------------------------------------------------------------
// 社群运营
// ---------------------------------------------------------------------------

function initOps() {
  const d = new Date();
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  $('#opsDate').value = iso;
  $('#opsRun').onclick = runPlan;
  $('#opsDate').onchange = runPlan;
  $('#opsCopy').onclick = () => copy(state.lastPlan, '排期已复制');
}

async function runPlan() {
  const date = $('#opsDate').value;
  const box = $('#opsPlan');
  box.innerHTML = `<div class="empty"><div class="typing"><i></i><i></i><i></i></div><p>正在生成排期…</p></div>`;
  try {
    const r = await api(`/api/plan?date=${encodeURIComponent(date)}`);
    const p = r.plan;
    const tl = p.tasks
      .map(
        (t) => `<div class="tl-item">
          <div class="tl-time">${esc(t.time)}</div>
          <div class="tl-action">${esc(t.action)}</div>
          <div class="tl-body">${esc(t.content)} · ${esc(t.owner)}</div>
        </div>`,
      )
      .join('');
    const must = p.mustDo
      .map((m) => `<li>${tag(m.tag)}<span>${esc(m.text)}</span></li>`)
      .join('');
    const focus = p.complianceFocus
      ? `<div class="focus-box"><div class="fb-k">今日合规自查 · #${esc(p.complianceFocus.no)}</div>
          <div class="fb-v"><b>${esc(p.complianceFocus.item)}</b>（${esc(p.complianceFocus.risk)}风险）<br/>${esc(p.complianceFocus.standard)}</div></div>`
      : '';
    const metric = p.metricFocus
      ? `<div class="focus-box" style="background:var(--paper);border:1px solid var(--line)"><div class="fb-k" style="color:var(--gold)">指标关注</div>
          <div class="fb-v"><b>${esc(p.metricFocus.metric)}</b> · 健康值 ${esc(p.metricFocus.healthy)}<br/>异常先查：${esc(p.metricFocus.firstcheck)}</div></div>`
      : '';

    box.innerHTML = `
      <div class="panel-head">
        <h2>${esc(p.date)} ${esc(p.weekday)}</h2>
        <span class="hint">${esc(p.theme)}</span>
      </div>
      <div class="timeline">${tl}</div>
      <ul class="mustdo">${must}</ul>
      ${focus}${metric}
      ${p.caseOfDay ? `<div class="focus-box" style="background:var(--accent-soft)"><div class="fb-k" style="color:var(--accent)">今日案例</div><div class="fb-v"><b>${esc(p.caseOfDay.title)}</b><br/>${(p.caseOfDay.reuse || []).map(esc).join('；')}</div></div>` : ''}
    `;

    state.lastPlan = [
      `${p.date} ${p.weekday}｜${p.theme}`,
      ...p.tasks.map((t) => `${t.time} ${t.action}（${t.owner}）— ${t.content}`),
      '',
      ...p.mustDo.map((m) => `· [${m.tag}] ${m.text}`),
    ].join('\n');

    renderWeek(r.week);
    renderTemplates();
  } catch (err) {
    box.innerHTML = `<div class="empty"><p>生成失败：${esc(err.message)}</p></div>`;
  }
}

function renderWeek(week) {
  if (!week?.length) return;
  $('#weekBox').innerHTML = week
    .map(
      (w) => `<div class="week-row">
        <span class="w-day">${esc(w.weekday)}</span>
        <span class="w-theme">${esc(w.theme)}</span>
        <span class="w-form">${esc(w.form)}｜${esc(w.goal)}</span>
      </div>`,
    )
    .join('');
}

function renderTemplates() {
  const t = state.meta?.templates?.community;
  if (!t) return;
  const items = [
    ['入群欢迎语', t.welcome],
    ['群公告（置顶）', t.rules],
    ['禁言与移出话术', t.silence],
  ].filter(([, v]) => v);
  $('#tplBox').innerHTML = items
    .map(
      ([name, body], i) => `<div class="tpl">
        <div class="tpl-head"><span>${esc(name)}</span><button data-tpl="${i}">复制</button></div>
        <div class="tpl-body">${esc(body)}</div>
      </div>`,
    )
    .join('');
  $$('#tplBox [data-tpl]').forEach((btn) => {
    btn.onclick = () => copy(items[Number(btn.dataset.tpl)][1], '模板已复制');
  });
}

// ---------------------------------------------------------------------------
// 客诉工单
// ---------------------------------------------------------------------------

const TICKET_DEMO = '收到的面霜按压泵坏了，要求换货，客户情绪很急，说已经投诉到平台了';

function initTickets() {
  $('#ticketRun').onclick = runTicket;
  $('#ticketDemo').onclick = () => {
    $('#ticketInput').value = TICKET_DEMO;
    runTicket();
  };
}

async function runTicket() {
  const message = $('#ticketInput').value.trim();
  if (!message) return toast('先粘贴投诉内容');
  const box = $('#ticketResult');
  box.innerHTML = `<div class="empty"><div class="typing"><i></i><i></i><i></i></div><p>正在定级…</p></div>`;
  try {
    const r = await api('/api/ticket', { method: 'POST', body: { message } });
    const t = r.ticket;
    const reply = await api('/api/incoming', { method: 'POST', body: { text: message } });
    box.innerHTML = `
      <div class="level-banner">
        <div class="level-badge ${t.level}">${t.level}</div>
        <div class="level-meta">
          <h3>${esc(t.owner)}</h3>
          <p>${esc(t.why)}<br/>${esc(t.sla)}</p>
        </div>
      </div>
      <div class="kv">
        <div class="k">适用情形</div><div class="v">${esc(t.scenario)}</div>
        <div class="k">授权范围</div><div class="v">${esc(t.authority)}</div>
        <div class="k">首响时限</div><div class="v">${t.replySlaMin ? `${t.replySlaMin} 分钟` : '立即上报'}</div>
      </div>
      <ol class="steps">${(t.steps || []).map((s) => `<li>${esc(s.replace(/^[①②③④]\s*/, ''))}</li>`).join('')}</ol>
      <div class="reply-preview">
        <div class="rp-head"><span>建议首响话术</span><button class="link" data-copy-reply>复制</button></div>
        <div class="rp-body" id="ticketReply">${esc(reply.spoken || '')}</div>
      </div>
      ${t.needEscalate ? `<div class="finding high" style="margin-top:14px"><div class="f-advice">已升级处理：${esc(t.level)} 级需在 ${esc(t.sla)} 内给出方案，超出 L1 授权的补偿必须走审批并留痕。</div></div>` : ''}
    `;
    box.querySelector('[data-copy-reply]').onclick = () => copy($('#ticketReply').textContent, '话术已复制');
    loadTickets();
  } catch (err) {
    box.innerHTML = `<div class="empty"><p>分诊失败：${esc(err.message)}</p></div>`;
  }
}

async function loadTickets() {
  try {
    const r = await api('/api/tickets?limit=12');
    const list = r.tickets || [];
    $('#ticketCount').textContent = `${list.length} 条`;
    $('#ticketList').innerHTML = list.length
      ? list
          .map(
            (t) => `<div class="ticket-row">
              <span class="tr-level">${esc(t.level)}</span>
              <div>
                <div class="tr-msg">${esc(t.message).slice(0, 90)}</div>
                <div class="tr-meta">${esc(t.owner)} · ${esc(t.status === 'open' ? '处理中' : '已闭环')} · ${esc((t.createdAt || '').slice(5, 16).replace('T', ' '))}</div>
              </div>
              ${t.status === 'open' ? `<button class="tr-close" data-close="${esc(t.id)}">闭环</button>` : ''}
            </div>`,
          )
          .join('')
      : `<div class="empty" style="padding:26px"><span>暂无工单，分诊后自动入队</span></div>`;

    $$('#ticketList [data-close]').forEach((b) => {
      b.onclick = async () => {
        await api(`/api/tickets/${b.dataset.close}/close`, { method: 'POST' });
        toast('已闭环');
        loadTickets();
      };
    });
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// 审批（花钱决策）
// ---------------------------------------------------------------------------

const APPR_SAMPLES = [
  '帮我把这款改价到 59 元',
  '给这个客户补偿 200 元',
  '明天给直通车加 3000 预算',
  '一线能直接补 10 元券吗',
];

function moneyText(a) {
  if (a.amount == null) return '金额未明确';
  if (a.unit === '折') return `${a.amount} 折`;
  if (a.unit === '%') return `${a.amount}%`;
  return `¥${a.amount}`;
}

function initApprovals() {
  const box = $('#apprSamples');
  if (!box) return;
  APPR_SAMPLES.forEach((s) => {
    const b = document.createElement('button');
    b.className = 'btn ghost';
    b.style.fontSize = '11.5px';
    b.style.padding = '6px 11px';
    b.textContent = s;
    b.onclick = () => {
      $('#apprInput').value = s;
      inspectApproval();
    };
    box.appendChild(b);
  });
  $('#apprInspect').onclick = inspectApproval;
  $('#apprPolicy').onclick = async () => {
    const r = await api('/api/approvals');
    renderPolicy(r.policy);
  };
}

function renderPolicy(policy) {
  const box = $('#apprResult');
  box.innerHTML = `
    <div class="section-label" style="margin-top:0">审批规则</div>
    <div class="pc-note" style="border-top:none;padding-top:0">${esc(policy.principle)}</div>
    ${policy.rows
      .map(
        (r) => `<div class="finding medium" style="margin-top:10px">
        <div class="f-top"><span class="f-type">${esc(r.label)}</span><span class="tag">${esc(r.owner)}</span><span class="tag">${esc(r.sla)}</span></div>
        <div class="f-advice">${esc(r.rule)}<br/><span style="color:var(--muted)">风险：${esc(r.risk)}</span></div>
      </div>`,
      )
      .join('')}
    <div class="section-label">赔付授权梯度</div>
    <div class="pc-note" style="border-top:none;padding-top:0">${esc(policy.compensationLimits)}</div>
  `;
}

async function inspectApproval() {
  const text = $('#apprInput').value.trim();
  if (!text) return toast('先写一句要做的动作');
  const box = $('#apprResult');
  box.innerHTML = `<div class="empty"><div class="typing"><i></i><i></i><i></i></div><p>正在判定…</p></div>`;
  try {
    const r = await api('/api/approvals/inspect', { method: 'POST', body: { text } });
    const d = r.decision;
    if (!d.hit) {
      box.innerHTML = `<div class="empty"><p>不是花钱动作</p><span>未识别到改价 / 赔付 / 投放预算，可按普通运营问题处理</span></div>`;
      return;
    }
    if (d.kind === 'question') {
      const pr = await api('/api/approvals');
      renderPolicy(pr.policy);
      return;
    }
    box.innerHTML = `
      <div class="finding ${d.requiresApproval ? 'high' : 'medium'}" style="margin-bottom:14px">
        <div class="f-top">
          <span class="f-type">${esc(d.label)}</span>
          <span class="f-term">${esc(moneyText(d))}</span>
          <span class="tag ${d.requiresApproval ? 'danger' : 'ok'}">${d.requiresApproval ? '需人工审批' : '授权内'}</span>
        </div>
        <div class="f-advice">${esc(d.reason)}</div>
      </div>
      <div class="kv">
        <div class="k">审批人</div><div class="v">${esc(d.owner)}</div>
        <div class="k">时限</div><div class="v">${d.slaHours} 小时内</div>
        <div class="k">风险</div><div class="v">${esc(d.risk)}</div>
        <div class="k">规则</div><div class="v">${esc(d.rule)}</div>
      </div>
      ${
        d.requiresApproval
          ? `<div class="panel-actions"><button class="btn primary" id="apprSubmit">生成审批单</button></div>
             <div class="pc-note">生成后进入待审批队列；审批通过前不得对客户承诺金额。</div>`
          : `<div class="pc-note">在授权额度内，可直接执行；执行后请在工单记录原因、凭证与回访结果。</div>`
      }
    `;
    if (d.requiresApproval) {
      $('#apprSubmit').onclick = async () => {
        const rec = await api('/api/approvals', { method: 'POST', body: { text } });
        toast(`已生成 ${rec.approval.id}`);
        loadApprovals();
        box.innerHTML = `<div class="finding medium">
            <div class="f-top"><span class="f-type">审批单已生成</span><span class="tag warn">待审批</span></div>
            <div class="f-advice">${esc(rec.text).replace(/\n/g, '<br/>')}</div>
          </div>
          <div class="pc-note">先把客户稳住：告知“已受理，${rec.approval.slaHours} 小时内给答复”，不要承诺具体金额。</div>`;
      };
    }
  } catch (err) {
    box.innerHTML = `<div class="empty"><p>判定失败：${esc(err.message)}</p></div>`;
  }
}

async function loadApprovals() {
  try {
    const r = await api('/api/approvals?limit=20');
    const list = r.approvals || [];
    const pending = list.filter((a) => a.status === 'pending').length;
    $('#apprCount').textContent = `${pending} 待批 / ${list.length} 总`;
    $('#apprList').innerHTML = list.length
      ? list
          .map(
            (a) => `<div class="appr-row">
        <div class="ar-main">
          <div class="ar-title">${esc(a.label)}｜${esc(moneyText(a))}</div>
          <div class="ar-meta">${esc(a.id)} · ${esc(a.owner)} · ${esc(String(a.slaHours))}h · ${esc((a.createdAt || '').slice(5, 16).replace('T', ' '))}</div>
          <div class="ar-meta">${esc(a.reason || '')}</div>
        </div>
        <span class="appr-status ${esc(a.status)}">${{ pending: '待审批', approved: '已通过', rejected: '已驳回', auto: '授权内' }[a.status] || esc(a.status)}</span>
        ${
          a.status === 'pending'
            ? `<div class="ar-actions">
                 <button class="ok" data-ok="${esc(a.id)}">通过</button>
                 <button class="no" data-no="${esc(a.id)}">驳回</button>
               </div>`
            : ''
        }
      </div>`,
          )
          .join('')
      : `<div class="empty" style="padding:26px"><span>暂无审批单，检测后可生成</span></div>`;

    $$('#apprList [data-ok]').forEach((b) => {
      b.onclick = () => decideApproval(b.dataset.ok, 'approve');
    });
    $$('#apprList [data-no]').forEach((b) => {
      b.onclick = () => decideApproval(b.dataset.no, 'reject');
    });
  } catch {
    /* ignore */
  }
}

async function decideApproval(id, action) {
  try {
    await api(`/api/approvals/${id}/${action}`, { method: 'POST', body: { approver: '主管' } });
    toast(action === 'approve' ? '已通过，可执行' : '已驳回');
    loadApprovals();
  } catch (err) {
    toast(`操作失败：${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// 知识新鲜度
// ---------------------------------------------------------------------------

let freshCache = null;

async function loadFreshness(force = false) {
  const strip = $('#freshStrip');
  if (!strip) return;
  if (freshCache && !force) return renderFreshness(freshCache);
  strip.innerHTML = `<span class="fresh-dot"></span><div><div class="fresh-main">正在读取知识库时效…</div></div>`;
  try {
    freshCache = await api('/api/freshness');
    renderFreshness(freshCache);
  } catch (err) {
    strip.innerHTML = `<span class="fresh-dot stale"></span><div class="fresh-main">时效读取失败：${esc(err.message)}</div>`;
  }
}

function renderFreshness(r) {
  const s = r.status;
  const strip = $('#freshStrip');
  strip.innerHTML = `
    <span class="fresh-dot ${esc(s.level)}"></span>
    <div>
      <div class="fresh-main">知识库 ${esc(s.version)} · 更新于 ${esc(s.updatedLabel)} · 距今 ${esc(String(s.ageDays))} 天 · ${esc(s.levelLabel)}</div>
      <div class="fresh-sub">复核周期 ${esc(String(s.intervalDays))} 天，下次 ${esc(s.dueDate)}｜共 ${esc(String(s.chunks))} 章节 / ${esc(String(s.tables))} 组规则表｜${esc(s.advice)}</div>
    </div>
    <div class="fresh-actions">
      <button class="btn ghost" id="freshVerify">标记已复核</button>
      <button class="btn ghost" id="freshToggle">更新 SOP</button>
    </div>
  `;
  $('#freshVerify').onclick = verifyFreshness;
  $('#freshToggle').onclick = () => {
    const panel = $('#freshPanel');
    panel.hidden = !panel.hidden;
    if (!panel.hidden) {
      renderSop(r.sop);
      renderLog(r.changelog);
      renderRefs(r);
    }
  };
  if (!$('#freshPanel').hidden) {
    renderSop(r.sop);
    renderLog(r.changelog);
    renderRefs(r);
  }
}

async function verifyFreshness() {
  if (!confirm('确认已按 SOP 完成本轮复核？（官方源已扫 / 影响已判定 / 物料已改 / 测试已过）')) return;
  const r = await api('/api/freshness/verify', { method: 'POST', body: { by: '运营', notes: '网页端标记复核' } });
  freshCache = null;
  toast(`已记录复核 ${r.entry.date}`);
  loadFreshness(true);
}

function renderSop(sop) {
  $('#sopBox').innerHTML = sop.cadence
    .map(
      (s) => `<div class="sop-step">
        <div class="sop-when">${esc(s.when)}<br/><span style="color:var(--muted)">${esc(s.owner)}</span></div>
        <div>
          <div class="sop-action">${esc(s.action)}</div>
          <div class="sop-detail">${esc(s.detail)}</div>
          <div class="sop-out">产出：${esc(s.output)}｜留痕：${esc(s.evidence)}</div>
        </div>
      </div>`,
    )
    .join('');
  const def = document.createElement('div');
  def.className = 'pc-note';
  def.style.marginTop = '12px';
  def.textContent = `完成标准：${sop.definition}`;
  $('#sopBox').appendChild(def);
}

function renderLog(log) {
  const entries = (log.entries || []).slice().reverse();
  $('#logCount').textContent = `${entries.length} 条`;
  $('#logBox').innerHTML = entries.length
    ? entries
        .map(
          (e) => `<div class="log-row">
        <span class="log-ver">${esc(e.version || '')}</span>
        <span class="log-date">${esc(e.date || '')}</span>
        <span class="log-body">${esc(e.type || '')}｜${esc(e.summary || '')}<span style="color:var(--muted)">（${esc(e.owner || '')}）</span></span>
      </div>`,
        )
        .join('')
    : `<div class="empty" style="padding:20px"><span>暂无记录，重跑 build_kb.py 会自动写入</span></div>`;
}

function renderRefs(r) {
  const monitor = (r.sop.sources || [])
    .map(
      (s) => `<div class="ref-item"><span class="ref-tag">监测</span><b>${esc(s.name)}</b>：${esc(s.what)}${
        s.url ? ` · <a href="${esc(s.url)}" target="_blank" rel="noreferrer">${esc(s.url)}</a>` : ''
      }</div>`,
    )
    .join('');
  const refs = (r.references || [])
    .map(
      (x) => `<div class="ref-item"><span class="ref-tag">原文</span>${esc(x.label)} · <a href="${esc(x.url)}" target="_blank" rel="noreferrer">${esc(x.url)}</a></div>`,
    )
    .join('');
  $('#refBox').innerHTML = monitor + refs || '<div class="ref-item">暂无</div>';
}

// ---------------------------------------------------------------------------
// 知识库
// ---------------------------------------------------------------------------

let sectionsCache = null;

async function loadSections() {
  if (sectionsCache) return sectionsCache;
  const r = await api('/api/kb/sections');
  sectionsCache = r.sections;
  return sectionsCache;
}

async function renderSections() {
  const box = $('#kbSections');
  if (!box || box.dataset.ready) return;
  const secs = await loadSections();
  $('#kbCount').textContent = `${secs.length} 节`;
  box.innerHTML = secs
    .map(
      (s) => `<div class="sec-item" data-q="${esc(s.title)}">
        <span class="s-part">${esc((s.part || '').replace('PART ', 'P'))}</span>
        <span class="s-title">${esc(s.title)}</span>
      </div>`,
    )
    .join('');
  box.dataset.ready = '1';
  $$('.sec-item', box).forEach((el) => {
    el.onclick = () => {
      $('#kbInput').value = el.dataset.q;
      runKb();
    };
  });
}

async function runKb() {
  const q = $('#kbInput').value.trim();
  if (!q) return toast('输入关键词');
  const box = $('#kbResults');
  box.innerHTML = `<div class="empty"><div class="typing"><i></i><i></i><i></i></div><p>检索中…</p></div>`;
  try {
    const r = await api(`/api/kb/search?q=${encodeURIComponent(q)}&top=6`);
    if (!r.results.length) {
      box.innerHTML = `<div class="empty"><p>没有命中</p><span>换个说法，或直接浏览左侧目录</span></div>`;
      return;
    }
    box.innerHTML = r.results
      .map(
        (h) => `<div class="kb-hit">
          <div class="kh-path">${esc((h.path || []).join(' › '))}<span class="kh-score">${h.score}</span></div>
          <div class="kh-text">${esc(h.snippet || '').replace(/…$/, '…')}</div>
        </div>`,
      )
      .join('');
  } catch (err) {
    box.innerHTML = `<div class="empty"><p>检索失败：${esc(err.message)}</p></div>`;
  }
}

function initKb() {
  $('#kbRun').onclick = runKb;
  $('#kbInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runKb();
  });
}

// ---------------------------------------------------------------------------
// 接入
// ---------------------------------------------------------------------------

const CHANNEL_INFO = [
  {
    key: 'web',
    name: '浏览器控制台',
    desc: '当前页面。完整功能：对话、合规、画像、排期、工单、知识库。',
    env: '默认开启',
    steps: ['直接访问', '手机浏览器可添加到主屏幕'],
  },
  {
    key: 'telegram',
    name: 'Telegram',
    desc: '手机 App 直接私聊机器人；支持 /plan /check /kb 等指令。',
    env: 'TELEGRAM_BOT_TOKEN=…',
    steps: ['@BotFather 创建机器人拿 token', '写入 .env 后重启', '手机搜索机器人开始对话'],
  },
  {
    key: 'wecom',
    name: '企业微信',
    desc: '自建应用接收客户消息并自动回复；群机器人可定时播报战报。',
    env: 'WECOM_CORP_ID / AGENT_ID / SECRET / TOKEN / AES_KEY',
    steps: ['企微后台建自建应用', '接收消息设为 /api/wecom/callback', '可信 IP 与公网域名配置'],
  },
  {
    key: 'feishu',
    name: '飞书 / Lark',
    desc: '事件订阅 im.message.receive_v1，机器人自动应答。',
    env: 'FEISHU_APP_ID / APP_SECRET / VERIFICATION_TOKEN',
    steps: ['开放平台创建自建应用', '事件订阅地址 /api/feishu/event', '开通 im:message 权限'],
  },
  {
    key: 'slack',
    name: 'Slack',
    desc: 'Events API，@机器人即可问答。',
    env: 'SLACK_BOT_TOKEN / SIGNING_SECRET',
    steps: ['创建 Slack App', 'Event Subscriptions 指向 /api/slack/events', '订阅 app_mention'],
  },
  {
    key: 'generic',
    name: '通用 Webhook',
    desc: '任意客服系统 / n8n / Coze / Zapier 都能接，进出都是 JSON。',
    env: 'GENERIC_WEBHOOK_SECRET（可选）',
    steps: ['POST /api/webhook/generic', 'body: {text, user, name, disc}', '返回 {reply, ticket, intent}'],
  },
];

function renderConnect() {
  const box = $('#connectGrid');
  if (box.dataset.ready) return;
  const ch = state.meta?.channels || {};
  box.innerHTML = CHANNEL_INFO.map((c) => {
    const on = c.key === 'web' || ch[c.key];
    return `<div class="ch-card">
      <div class="ch-head">
        <h3>${esc(c.name)}</h3>
        <span class="ch-state ${on ? 'on' : ''}">${on ? '已接入' : '未配置'}</span>
      </div>
      <p class="ch-desc">${esc(c.desc)}</p>
      <div class="ch-cmd">${esc(c.env)}</div>
      <ol class="ch-steps">${c.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    </div>`;
  }).join('');
  box.dataset.ready = '1';

  const origin = location.origin;
  $('#apiSnippet').textContent = `# 客服自动回复（IM 渠道统一入口）
curl -X POST ${origin}/api/incoming \\
  -H "Content-Type: application/json" \\
  -d '{"text":"这个能便宜点吗","customer":{"name":"林女士","disc":"C"}}'

# 通用 Webhook（任意 IM / 自动化平台）
curl -X POST ${origin}/api/webhook/generic \\
  -H "Content-Type: application/json" \\
  -d '{"text":"我要退货","user":"u_1024"}'

# 合规体检
curl -X POST ${origin}/api/compliance \\
  -H "Content-Type: application/json" \\
  -d '{"text":"全网最低价，七天美白"}'

# 知识库检索
curl "${origin}/api/kb/search?q=价格欺诈&top=3"`;
}

function initConnect() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.installPrompt = e;
    const btn = $('#installBtn');
    btn.disabled = false;
    btn.onclick = async () => {
      if (!state.installPrompt) return;
      state.installPrompt.prompt();
      const { outcome } = await state.installPrompt.userChoice;
      if (outcome === 'accepted') toast('已添加到主屏幕');
      state.installPrompt = null;
      btn.disabled = true;
    };
  });
  $('#installBtn').onclick = () => {
    toast('iOS 请用 Safari 分享菜单 → 添加到主屏幕');
  };
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------

async function initMeta() {
  try {
    const meta = await api('/api/meta');
    state.meta = meta;

    $('#chipKb').textContent = `知识库 ${meta.kb.version}`;
    const llm = meta.llm;
    $('#chipMode').textContent = llm.enabled ? `LLM · ${llm.model}` : '离线规则引擎';
    $('#chipMode').className = `chip ${llm.enabled ? 'ok' : 'warn'}`;
    $('#chipTools').textContent = `${meta.tools.length} 个工具`;

    const pill = $('#statusPill');
    pill.classList.add('online');
    $('#statusText').textContent = llm.enabled ? '已连接模型' : '离线模式可用';

    // 自查清单
    const cl = $('#checklistBox');
    if (cl) {
      cl.innerHTML = meta.checklist
        .map(
          (c) => `<label class="check-item">
            <input type="checkbox" />
            <span>${esc(c.no)}. ${esc(c.item)}</span>
            <span class="ci-risk ${esc(c.risk)}">${esc(c.risk)}</span>
          </label>`,
        )
        .join('');
    }
  } catch (err) {
    $('#statusText').textContent = '服务未连接';
    console.error(err);
  }
}

async function main() {
  initChat();
  initCompliance();
  initProfile();
  initOps();
  initTickets();
  initApprovals();
  initKb();
  initConnect();

  $$('.nav-item').forEach((b) => {
    b.addEventListener('click', () => switchView(b.dataset.view));
  });

  await initMeta();
  renderTemplates();

  const hash = location.hash.replace('#', '');
  if (hash && TITLES[hash]) switchView(hash);
  else switchView('chat');

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

main();
