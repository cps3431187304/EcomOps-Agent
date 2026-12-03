/**
 * LLM 客户端：兼容 OpenAI /chat/completions 协议（DeepSeek、Moonshot、通义、Ollama、vLLM 等）。
 * 未配置 Key 时自动降级到离线规则引擎，保证开箱可用。
 */
import { config, llmEnabled } from '../config.js';
import { fetchJson } from './util.js';

export function llmInfo() {
  return {
    enabled: llmEnabled(),
    mode: config.llm.mode,
    model: llmEnabled() ? config.llm.model : 'offline-rules',
    baseUrl: llmEnabled() ? config.llm.baseUrl : '',
    hasKey: Boolean(config.llm.apiKey),
  };
}

/**
 * 单轮对话（非流式），支持 function calling。
 * @returns {Promise<{role:'assistant', content:string, tool_calls?:Array}>}
 */
export async function chatCompletion({ messages, tools, temperature, maxTokens, timeoutMs } = {}) {
  const body = {
    model: config.llm.model,
    messages,
    temperature: temperature ?? config.llm.temperature,
    max_tokens: maxTokens ?? config.llm.maxTokens,
    stream: false,
  };
  if (tools && tools.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  const data = await fetchJson(`${config.llm.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.llm.apiKey}`,
    },
    body: JSON.stringify(body),
    timeoutMs: timeoutMs ?? config.llm.timeoutMs,
  });

  const msg = data?.choices?.[0]?.message;
  if (!msg) {
    throw new Error(`模型返回为空：${JSON.stringify(data).slice(0, 300)}`);
  }
  return {
    role: 'assistant',
    content: (msg.content || '').trim(),
    tool_calls: msg.tool_calls || [],
  };
}

export async function healthCheck() {
  if (!llmEnabled()) return { ok: true, mode: 'offline' };
  try {
    const res = await chatCompletion({
      messages: [{ role: 'user', content: '回复 ok' }],
      maxTokens: 8,
      timeoutMs: 15000,
    });
    return { ok: true, mode: 'llm', sample: res.content.slice(0, 40) };
  } catch (err) {
    return { ok: false, mode: 'llm', error: String(err.message || err) };
  }
}
