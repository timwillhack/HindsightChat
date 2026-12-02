import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Settings live in <DATA_DIR>/settings.json and hold the API key.
 * DATA_DIR is gitignored, so secrets never reach the repo.
 *
 * Environment variables take precedence over the saved file. That keeps
 * container/CI setups working without ever writing a key to disk.
 */

export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve('data');

export const CHATS_DIR = path.join(DATA_DIR, 'chats');
export const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

export const DEFAULT_SETTINGS = {
  baseUrl: 'https://opencode.ai/zen/go/v1',
  apiKey: '',
  model: 'deepseek-v4.1-flash',
  temperature: 0.7,
  maxTokens: 2048,
};

/** Shown in the Settings model picker when the live model list can't be fetched. */
export const FALLBACK_MODELS = [
  'deepseek-v4.1-flash',
  'deepseek-v4-pro',
  'kimi-k2.7-code',
  'kimi-k2.6',
  'kimi-k2.5',
  'glm-5.2',
  'glm-5.1',
  'glm-5',
  'mimo-v2.5',
  'mimo-v2.5-pro',
  'mimo-v2-pro',
  'mimo-v2-omni',
  'hy3-preview',
];

export async function ensureDirs() {
  await fs.mkdir(CHATS_DIR, { recursive: true });
}

/** Settings as saved on disk (may be missing). */
export async function readSavedSettings() {
  try {
    const raw = await fs.readFile(SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_SETTINGS, ...sanitize(parsed) };
  } catch (err) {
    if (err.code === 'ENOENT') return { ...DEFAULT_SETTINGS };
    throw err;
  }
}

/**
 * The settings the server actually uses: file values with env overrides applied.
 * Returns `apiKeySource` so the UI can say whether the key came from env or disk.
 */
export async function getEffectiveSettings() {
  const saved = await readSavedSettings();

  const envBaseUrl = process.env.OPENCODE_BASE_URL || process.env.LLM_BASE_URL;
  const envApiKey = process.env.OPENCODE_API_KEY || process.env.LLM_API_KEY;
  const envModel = process.env.OPENCODE_MODEL || process.env.LLM_MODEL;

  return {
    ...saved,
    baseUrl: (envBaseUrl || saved.baseUrl || DEFAULT_SETTINGS.baseUrl).replace(/\/+$/, ''),
    apiKey: envApiKey || saved.apiKey || '',
    model: envModel || saved.model || DEFAULT_SETTINGS.model,
    apiKeySource: envApiKey ? 'env' : saved.apiKey ? 'file' : 'none',
    baseUrlSource: envBaseUrl ? 'env' : 'file',
    modelSource: envModel ? 'env' : 'file',
  };
}

/** Merge a partial update into <DATA_DIR>/settings.json. */
export async function saveSettings(patch) {
  const saved = await readSavedSettings();
  const next = { ...saved, ...sanitize(patch) };

  // An empty apiKey in the patch means "leave it alone" unless clearApiKey is set.
  if (patch && patch.clearApiKey) next.apiKey = '';
  if (patch && (patch.apiKey === '' || patch.apiKey == null) && !patch.clearApiKey) {
    next.apiKey = saved.apiKey;
  }

  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(SETTINGS_FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

function sanitize(input) {
  if (!input || typeof input !== 'object') return {};
  const out = {};

  if (typeof input.baseUrl === 'string') out.baseUrl = input.baseUrl.trim();
  if (typeof input.apiKey === 'string') out.apiKey = input.apiKey.trim();
  if (typeof input.model === 'string') out.model = input.model.trim();
  if (typeof input.systemPrompt === 'string') out.systemPrompt = input.systemPrompt;

  if (Number.isFinite(input.temperature)) {
    out.temperature = Math.min(2, Math.max(0, Number(input.temperature)));
  }
  if (Number.isFinite(input.maxTokens)) {
    out.maxTokens = Math.min(32000, Math.max(256, Math.round(Number(input.maxTokens))));
  }
  return out;
}

/** Public (browser-safe) view of settings: never leaks the key itself. */
export function toPublicSettings(settings) {
  return {
    baseUrl: settings.baseUrl,
    model: settings.model,
    temperature: settings.temperature,
    maxTokens: settings.maxTokens,
    systemPrompt: settings.systemPrompt ?? '',
    hasApiKey: Boolean(settings.apiKey),
    apiKeySource: settings.apiKeySource ?? 'none',
    apiKeyHint: settings.apiKey ? maskKey(settings.apiKey) : '',
  };
}

export function maskKey(key) {
  if (!key) return '';
  if (key.length <= 8) return '••••';
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}
