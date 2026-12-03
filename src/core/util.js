/**
 * 通用工具：中文分词、相似度、HTTP 请求、ID、脱敏。
 */

/** 中文按字 + 二元组切分，英文/数字按词切分。用于 BM25 检索。 */
export function tokenize(text) {
  const out = [];
  if (!text) return out;
  const lower = String(text).toLowerCase();
  const re = /[\u4e00-\u9fa5]+|[a-z0-9]+/g;
  let m;
  while ((m = re.exec(lower)) !== null) {
    const t = m[0];
    if (/^[a-z0-9]+$/.test(t)) {
      out.push(t);
    } else {
      for (let i = 0; i < t.length; i++) {
        out.push(t[i]);
        if (i + 1 < t.length) out.push(t.slice(i, i + 2));
      }
    }
  }
  return out;
}

/** 简单集合相似度（0—1），用于意图打分。 */
export function overlapScore(query, target) {
  const q = new Set(tokenize(query));
  if (!q.size) return 0;
  const t = new Set(tokenize(target));
  let hit = 0;
  for (const tok of q) if (t.has(tok)) hit++;
  return hit / q.size;
}

export function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

export function uuid(prefix = 'id') {
  const rnd = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}${rnd}`;
}

export function nowIso() {
  return new Date().toISOString();
}

export function formatDate(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 门店/客户场景下的轻量脱敏：手机号、身份证、邮箱、地址门牌。 */
export function desensitize(text) {
  if (!text) return '';
  return String(text)
    .replace(/(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g, '$1****$2')
    .replace(/(?<!\d)(\d{6})\d{8}(\d{3}[\dXx])(?!\d)/g, '$1********$2')
    .replace(/([\w.+-]+)@([\w-]+\.[\w.-]+)/g, (m, a, b) => `${a.slice(0, 2)}***@${b}`)
    .replace(/(省|市|区|县|镇|路|街|号)[\u4e00-\u9fa5\d]{2,10}(室|栋|楼|单元)/g, '$1***$2');
}

/** 带超时的 fetch，返回解析后的 JSON；失败抛出可读错误。 */
export async function fetchJson(url, options = {}) {
  const { timeoutMs = 30000, ...rest } = options;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...rest, signal: ctrl.signal });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    if (!res.ok) {
      const detail =
        (data && (data.error?.message || data.error_description || data.msg || data.message)) ||
        text.slice(0, 300);
      const err = new Error(`HTTP ${res.status} ${url}: ${detail}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 截断到 n 个字符，保留完整句子边界优先。 */
export function truncate(text, n = 320) {
  if (!text) return '';
  const s = String(text).replace(/\s+/g, ' ').trim();
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  const lastPunc = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'), cut.lastIndexOf('！'));
  return (lastPunc > n * 0.6 ? cut.slice(0, lastPunc + 1) : cut) + '…';
}

/** 取第一个中文引号内的短语，用于把“建议替换”转成可内联替换。 */
export function firstQuoted(s) {
  const m = /[“"]([^”"]{2,40})[”"]/.exec(s || '');
  return m ? m[1] : '';
}
