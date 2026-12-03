/**
 * 用 Chrome DevTools Protocol 做一次 UI 冒烟：逐页操作、截图、收集控制台错误。
 * 用法：先启动 chrome --headless=new --remote-debugging-port=9222，再 node scripts/ui_check.js
 */
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.CDP_PORT || 9222);
const BASE = process.env.APP_URL || 'http://127.0.0.1:8787';
const OUT = path.resolve('shots');
fs.mkdirSync(OUT, { recursive: true });

let ws;
let seq = 0;
const pending = new Map();
const consoleErrors = [];

function send(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function listTargets() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return res.json();
}

async function connect() {
  const targets = await listTargets();
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('没有可用的 page target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(msg.params.exceptionDetails?.exception?.description || 'exception');
    }
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 960,
    deviceScaleFactor: 1,
    mobile: false,
  });
}

async function evaluate(expression) {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || 'evaluate failed');
  return res.result?.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
  console.log(`  · shots/${name}.png`);
}

async function goto(url) {
  await send('Page.navigate', { url });
  await sleep(1600);
}

async function main() {
  await connect();
  await goto(`${BASE}/`);
  await sleep(600);
  await shot('01-chat');

  // 对话：发一条客户消息
  await evaluate(`
    (() => {
      const i = document.querySelector('#chatInput');
      i.value = '客户说这个太贵了，能不能便宜点，我再想想';
      document.querySelector('#composer').requestSubmit();
    })()
  `);
  await sleep(1400);
  await shot('02-chat-reply');

  // 合规体检
  await evaluate(`document.querySelector('.nav-item[data-view="compliance"]').click()`);
  await sleep(200);
  await evaluate(`
    (() => {
      const t = document.querySelector('#compInput');
      t.value = '全网最低价，销量第一，七天美白，治疗痘痘，好评返现10元，假一赔万';
      document.querySelector('#compRun').click();
    })()
  `);
  await sleep(1000);
  await shot('03-compliance');

  // 客户画像
  await evaluate(`document.querySelector('.nav-item[data-view="profile"]').click()`);
  await sleep(200);
  await evaluate(`document.querySelector('#profileDemo').click()`);
  await sleep(900);
  await shot('04-profile');

  // 社群运营
  await evaluate(`document.querySelector('.nav-item[data-view="ops"]').click()`);
  await sleep(300);
  await evaluate(`document.querySelector('#opsRun').click()`);
  await sleep(1100);
  await shot('05-ops');

  // 客诉工单
  await evaluate(`document.querySelector('.nav-item[data-view="tickets"]').click()`);
  await sleep(200);
  await evaluate(`document.querySelector('#ticketDemo').click()`);
  await sleep(1400);
  await shot('06-tickets');

  // 知识库
  await evaluate(`document.querySelector('.nav-item[data-view="kb"]').click()`);
  await sleep(300);
  await evaluate(`
    (() => {
      document.querySelector('#kbInput').value = '原价 价格欺诈 划线价';
      document.querySelector('#kbRun').click();
    })()
  `);
  await sleep(900);
  await shot('07-kb');

  // 接入
  await evaluate(`document.querySelector('.nav-item[data-view="connect"]').click()`);
  await sleep(400);
  await shot('08-connect');

  // 审批：检测 → 生成审批单
  await evaluate(`document.querySelector('.nav-item[data-view="approvals"]').click()`);
  await sleep(350);
  await evaluate(`document.querySelectorAll('#apprSamples .btn')[1].click()`);
  await sleep(900);
  await shot('11-approvals');
  await evaluate(`document.querySelector('#apprSubmit') && document.querySelector('#apprSubmit').click()`);
  await sleep(800);
  await shot('12-approval-created');

  // 知识库：新鲜度与更新 SOP
  await evaluate(`document.querySelector('.nav-item[data-view="kb"]').click()`);
  await sleep(700);
  await evaluate(`document.querySelector('#freshToggle').click()`);
  await sleep(400);
  await evaluate(`document.querySelector('#freshPanel').scrollIntoView({block:'start'})`);
  await sleep(500);
  await shot('13-freshness');

  // 客户画像：未取得同意被拦截
  await evaluate(`document.querySelector('.nav-item[data-view="profile"]').click()`);
  await sleep(300);
  await evaluate(`document.querySelector('#profileDemo').click()`);
  await sleep(900);
  await shot('14-profile-gate');

  // 移动端
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await goto(`${BASE}/`);
  await sleep(700);
  await shot('09-mobile-chat');
  await evaluate(`document.querySelector('.nav-item[data-view="compliance"]').click()`);
  await sleep(400);
  await shot('10-mobile-compliance');

  const info = await evaluate('JSON.stringify({title: document.title, views: document.querySelectorAll(".view").length})');
  console.log('  · page', info);
  console.log(`\n控制台错误：${consoleErrors.length}`);
  consoleErrors.slice(0, 10).forEach((e) => console.log('  ✗', String(e).slice(0, 300)));
  process.exit(consoleErrors.length ? 1 : 0);
}

main().catch((err) => {
  console.error('UI 检查失败：', err.message);
  process.exit(1);
});

