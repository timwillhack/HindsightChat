import { FALLBACK_MODELS } from './config.js';

/**
 * Thin client for any OpenAI-compatible /chat/completions endpoint.
 * OpenCode Go / Zen is the default target; swapping providers only needs
 * a different baseUrl + apiKey in Settings.
 */

const MODEL_CACHE_MS = 5 * 60 * 1000;
const modelCache = new Map(); // baseUrl -> { at, models }

export class LlmError extends Error {
  constructor(message, { status = 502, detail = '' } = {}) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

function authHeaders(settings, sessionId) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;
  // OpenCode uses this for routing + prompt caching. Harmless elsewhere.
  if (sessionId) headers['x-opencode-session'] = sessionId;
  return headers;
}

/** Fetch the live model list, falling back to the built-in list. */
export async function listModels(settings, { refresh = false } = {}) {
  const cached = modelCache.get(settings.baseUrl);
  if (!refresh && cached && Date.now() - cached.at < MODEL_CACHE_MS) {
    return { models: cached.models, source: cached.source };
  }

  try {
    const res = await fetch(`${settings.baseUrl}/models`, {
      headers: authHeaders(settings),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    const models = (body?.data ?? body?.models ?? [])
      .map((m) => (typeof m === 'string' ? m : m.id ?? m.name))
      .filter(Boolean);
    if (!models.length) throw new Error('empty model list');

    models.sort((a, b) => a.localeCompare(b));
    modelCache.set(settings.baseUrl, { at: Date.now(), models, source: 'api' });
    return { models, source: 'api' };
  } catch (err) {
    modelCache.set(settings.baseUrl, {
      at: Date.now(),
      models: FALLBACK_MODELS,
      source: 'fallback',
    });
    return { models: FALLBACK_MODELS, source: 'fallback', error: err.message };
  }
}

export function toApiMessages(settings, messages) {
  const out = [];
  const systemPrompt = (settings.systemPrompt ?? '').trim();
  if (systemPrompt) out.push({ role: 'system', content: systemPrompt });

  for (const message of messages) {
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    if (!message.content) continue;
    out.push({ role: message.role, content: message.content });
  }
  return out;
}

/**
 * Stream a completion. Calls onDelta(text) for each chunk and resolves with
 * { content, usage, finishReason }.
 */
export async function streamChat({ settings, messages, sessionId, signal, onDelta }) {
  if (!settings.apiKey) {
    throw new LlmError('No API key configured. Open Settings and add one.', { status: 400 });
  }

  const payload = {
    model: settings.model,
    messages: toApiMessages(settings, messages),
    stream: true,
  };
  if (Number.isFinite(settings.temperature)) payload.temperature = settings.temperature;
  if (Number.isFinite(settings.maxTokens)) payload.max_tokens = settings.maxTokens;

  const res = await fetchWithFriendlyErrors(`${settings.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: authHeaders(settings, sessionId),
    body: JSON.stringify(payload),
    signal,
  }, settings.baseUrl);

  if (!res.ok) {
    const detail = await safeText(res);
    throw new LlmError(describeHttpError(res.status, detail), {
      status: res.status === 401 || res.status === 403 ? 401 : 502,
      detail,
    });
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('text/event-stream')) {
    // Some gateways ignore stream:true and answer with a single JSON body.
    const body = await res.json().catch(() => null);
    const content = body?.choices?.[0]?.message?.content ?? '';
    if (!content) throw new LlmError('Upstream returned no content', { detail: JSON.stringify(body) });
    onDelta?.(content);
    return { content, usage: body?.usage ?? null, finishReason: 'stop' };
  }

  let content = '';
  let usage = null;
  let finishReason = null;

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let boundary;
    while ((boundary = buffer.indexOf('\n\n')) !== -1) {
      const rawEvent = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);

      for (const line of rawEvent.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;

        let chunk;
        try {
          chunk = JSON.parse(data);
        } catch {
          continue;
        }

        const choice = chunk.choices?.[0];
        const delta = choice?.delta?.content ?? choice?.text ?? '';
        if (delta) {
          content += delta;
          onDelta?.(delta);
        }
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        if (chunk.usage) usage = chunk.usage;
        if (chunk.error) {
          throw new LlmError(chunk.error.message ?? 'Upstream error', {
            detail: JSON.stringify(chunk.error),
          });
        }
      }
    }
  }

  if (!content.trim()) {
    throw new LlmError('The model returned an empty response.');
  }

  return { content, usage, finishReason };
}

function describeHttpError(status, detail) {
  const hint =
    status === 401 || status === 403
      ? 'Check the API key in Settings.'
      : status === 404
        ? 'Check the base URL and model name in Settings.'
        : status === 429
          ? 'Rate limited — try again in a moment.'
          : '';

  const shortDetail = detail ? ` ${detail.slice(0, 300)}` : '';
  return `Upstream error ${status}. ${hint}${shortDetail}`.trim();
}

async function safeText(res) {
  try {
    return (await res.text()).slice(0, 1000);
  } catch {
    return '';
  }
}

/** Undici's "fetch failed" says nothing useful; surface the real cause. */
async function fetchWithFriendlyErrors(url, options, baseUrl) {
  try {
    return await fetch(url, options);
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    const reason = err.cause?.code ?? err.cause?.message ?? err.message;
    throw new LlmError(
      `Could not reach ${baseUrl} (${reason}). Check the API base URL in Settings.`,
      { detail: String(reason) },
    );
  }
}
