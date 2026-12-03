/**
 * 知识库加载与检索（BM25，零依赖）。
 * 数据由 scripts/build_kb.py 从 DOCX 生成：kb.json（分块）+ rules.json（结构化规则表）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenize, truncate } from './util.js';

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export const kb = readJson(path.join(DATA_DIR, 'kb.json'));
export const rules = readJson(path.join(DATA_DIR, 'rules.json'));

const K1 = 1.2;
const B = 0.72;

/** 建索引：标题加权（重复 3 次），正文正常。 */
const docs = kb.chunks.map((c) => {
  const weighted = `${c.title} ${c.title} ${c.title} ${(c.path || []).join(' ')} ${c.text}`;
  const toks = tokenize(weighted);
  const tf = new Map();
  for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
  return { chunk: c, tf, len: toks.length };
});

const avgLen = docs.reduce((s, d) => s + d.len, 0) / Math.max(1, docs.length);

const df = new Map();
for (const d of docs) {
  for (const t of d.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
}
const N = docs.length;
const idf = (t) => {
  const n = df.get(t) || 0;
  return Math.log(1 + (N - n + 0.5) / (n + 0.5));
};

function scoreDoc(d, queryTokens) {
  let score = 0;
  for (const t of queryTokens) {
    const f = d.tf.get(t);
    if (!f) continue;
    const denom = f + K1 * (1 - B + (B * d.len) / avgLen);
    score += idf(t) * ((f * (K1 + 1)) / denom);
  }
  return score;
}

/** 把 markdown 表格压平成“a ｜ b ｜ c”，便于在对话与检索结果里阅读。 */
export function flattenTables(text) {
  return String(text || '')
    .split('\n')
    .map((line) => {
      const t = line.trim();
      if (/^\|[\s:\-|]+\|$/.test(t)) return '';
      if (t.startsWith('|') && t.endsWith('|')) {
        const cells = t
          .slice(1, -1)
          .split('|')
          .map((s) => s.trim())
          .filter(Boolean);
        return cells.join(' ｜ ');
      }
      return line;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}

/** 抽取命中上下文片段。 */
function snippet(text, queryTokens, size = 240) {
  const clean = flattenTables(text).replace(/\s+/g, ' ').trim();
  if (clean.length <= size) return clean;
  const q = queryTokens.filter((t) => t.length >= 2);
  let best = -1;
  let bestHits = 0;
  const step = Math.max(20, Math.floor(size / 3));
  for (let start = 0; start < clean.length; start += step) {
    const win = clean.slice(start, start + size);
    let hits = 0;
    for (const t of q) if (win.includes(t)) hits++;
    if (hits > bestHits) {
      bestHits = hits;
      best = start;
    }
  }
  if (best < 0) return truncate(clean, size);
  const start = Math.max(0, best - 40);
  return (start > 0 ? '…' : '') + truncate(clean.slice(start, start + size), size);
}

/**
 * 检索知识库。
 * @returns {Array<{id,title,path,part,tags,score,snippet,text}>}
 */
export function searchKb(query, { topK = 5, part = null, minScore = 0.35 } = {}) {
  const qt = tokenize(query);
  if (!qt.length) return [];
  const results = [];
  for (const d of docs) {
    if (part && d.chunk.part !== part) continue;
    let s = scoreDoc(d, qt);
    // 精确短语命中加成，避免长尾问题检索不到
    const plain = String(query).trim();
    if (plain.length >= 2 && d.chunk.text.includes(plain)) s += 3.5;
    if (s <= 0) continue;
    results.push({
      id: d.chunk.id,
      title: d.chunk.title,
      path: d.chunk.path,
      part: d.chunk.part,
      tags: d.chunk.tags || [],
      score: Math.round(s * 100) / 100,
      snippet: snippet(d.chunk.text, qt),
      plain: flattenTables(d.chunk.text),
      text: d.chunk.text,
    });
  }
  results.sort((a, b) => b.score - a.score);
  const max = results[0]?.score || 1;
  return results
    .filter((r) => r.score >= Math.max(minScore, max * 0.18))
    .slice(0, topK);
}

export function getChunk(id) {
  return kb.chunks.find((c) => c.id === id) || null;
}

export function listSections() {
  return kb.chunks.map((c) => ({
    id: c.id,
    title: c.title,
    path: c.path,
    part: c.part,
    tags: c.tags,
    chars: c.chars,
  }));
}

export function findCallout(keyword) {
  const k = String(keyword || '');
  return (
    kb.callouts.find((c) => c.title.includes(k)) ||
    kb.callouts.find((c) => k.includes(c.title.slice(0, 4))) ||
    null
  );
}

export function kbMeta() {
  return kb.meta;
}

export function stats() {
  return {
    chunks: kb.chunks.length,
    tables: Object.keys(rules).filter((k) => Array.isArray(rules[k]) && !['cases', 'failures'].includes(k)).length,
    callouts: kb.callouts.length,
    cases: (rules.cases || []).length,
    objections: (rules.objections || []).length,
    chars: kb.chunks.reduce((s, c) => s + (c.chars || 0), 0),
  };
}

