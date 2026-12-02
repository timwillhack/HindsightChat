import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { CHATS_DIR } from './config.js';

/**
 * One JSON file per conversation in <DATA_DIR>/chats/<id>.json.
 * Filenames are random UUIDs, never titles, so no path/escaping issues.
 */

const CHAT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidChatId(id) {
  return typeof id === 'string' && CHAT_ID_RE.test(id);
}

function chatPath(id) {
  if (!isValidChatId(id)) throw new HttpError(400, 'Invalid chat id');
  return path.join(CHATS_DIR, `${id}.json`);
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function newMessage(role, content, model) {
  return {
    id: crypto.randomUUID(),
    role,
    content,
    model: model ?? null,
    createdAt: new Date().toISOString(),
  };
}

/** Title from the first user message: one line, trimmed, no trailing ellipsis spam. */
export function titleFromContent(content, maxLength = 48) {
  const clean = String(content ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return 'New chat';
  return clean.length > maxLength ? `${clean.slice(0, maxLength - 1).trimEnd()}…` : clean;
}

export async function createChat({ model } = {}) {
  const now = new Date().toISOString();
  const chat = {
    id: crypto.randomUUID(),
    title: 'New chat',
    model: model ?? null,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  await writeChat(chat);
  return chat;
}

export async function readChat(id) {
  try {
    const raw = await fs.readFile(chatPath(id), 'utf8');
    const chat = JSON.parse(raw);
    chat.messages ??= [];
    return chat;
  } catch (err) {
    if (err.code === 'ENOENT') throw new HttpError(404, 'Chat not found');
    if (err instanceof SyntaxError) throw new HttpError(500, 'Chat file is corrupt');
    throw err;
  }
}

async function writeChat(chat) {
  await fs.mkdir(CHATS_DIR, { recursive: true });
  const target = chatPath(chat.id);
  const temp = `${target}.tmp`;
  // Write-then-rename so a crash can never leave a half-written chat.
  await fs.writeFile(temp, `${JSON.stringify(chat, null, 2)}\n`, 'utf8');
  await fs.rename(temp, target);
}

/** Lightweight list for the sidebar: no message bodies. */
export async function listChats() {
  await fs.mkdir(CHATS_DIR, { recursive: true });
  const entries = await fs.readdir(CHATS_DIR);

  const chats = [];
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    const id = entry.slice(0, -'.json'.length);
    if (!isValidChatId(id)) continue;
    try {
      const chat = await readChat(id);
      chats.push(summarize(chat));
    } catch {
      // Skip unreadable files rather than breaking the whole sidebar.
    }
  }

  chats.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return chats;
}

export function summarize(chat) {
  return {
    id: chat.id,
    title: chat.title,
    model: chat.model ?? null,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    messageCount: chat.messages?.length ?? 0,
  };
}

export async function renameChat(id, title) {
  const chat = await readChat(id);
  const clean = String(title ?? '').replace(/\s+/g, ' ').trim();
  chat.title = clean ? clean.slice(0, 120) : 'Untitled chat';
  chat.updatedAt = new Date().toISOString();
  await writeChat(chat);
  return chat;
}

export async function deleteChat(id) {
  try {
    await fs.unlink(chatPath(id));
  } catch (err) {
    if (err.code === 'ENOENT') throw new HttpError(404, 'Chat not found');
    throw err;
  }
}

export async function appendMessage(id, role, content, model) {
  const chat = await readChat(id);
  const message = newMessage(role, content, model);
  chat.messages.push(message);
  chat.updatedAt = message.createdAt;
  if (role === 'user' && chat.messages.filter((m) => m.role === 'user').length === 1) {
    chat.title = titleFromContent(content);
  }
  await writeChat(chat);
  return { chat, message };
}

/** Replace the whole message array (used after a streamed assistant reply). */
export async function saveChat(chat) {
  chat.updatedAt = new Date().toISOString();
  await writeChat(chat);
  return chat;
}

export { newMessage };
