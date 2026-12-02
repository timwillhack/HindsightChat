import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ensureDirs,
  getEffectiveSettings,
  saveSettings,
  toPublicSettings,
  DATA_DIR,
} from './config.js';
import {
  appendMessage,
  createChat,
  deleteChat,
  isValidChatId,
  listChats,
  readChat,
  renameChat,
  saveChat,
  summarize,
  newMessage,
  HttpError,
} from './store.js';
import { listModels, streamChat, LlmError } from './llm.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const PORT = Number(process.env.PORT ?? 3000);

const app = express();
app.use(express.json({ limit: '2mb' }));

app.use((req, res, next) => {
  const started = Date.now();
  res.on('finish', () => {
    if (req.path.startsWith('/api')) {
      console.log(`${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - started}ms`);
    }
  });
  next();
});

// ---------------------------------------------------------------- settings

app.get('/api/settings', async (req, res, next) => {
  try {
    const settings = await getEffectiveSettings();
    const { models, source, error } = await listModels(settings);
    res.json({
      ...toPublicSettings(settings),
      models,
      modelsSource: source,
      modelsError: error ?? null,
      dataDir: DATA_DIR,
    });
  } catch (err) {
    next(err);
  }
});

app.put('/api/settings', async (req, res, next) => {
  try {
    const body = req.body ?? {};
    await saveSettings({
      baseUrl: body.baseUrl,
      apiKey: body.apiKey,
      model: body.model,
      temperature: body.temperature,
      maxTokens: body.maxTokens,
      systemPrompt: body.systemPrompt,
      clearApiKey: body.clearApiKey === true,
    });
    const settings = await getEffectiveSettings();
    const { models, source } = await listModels(settings, { refresh: true });
    res.json({ ...toPublicSettings(settings), models, modelsSource: source });
  } catch (err) {
    next(err);
  }
});

app.get('/api/models', async (req, res, next) => {
  try {
    const settings = await getEffectiveSettings();
    const refresh = req.query.refresh === '1';
    const result = await listModels(settings, { refresh });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// ------------------------------------------------------------------- chats

app.get('/api/chats', async (req, res, next) => {
  try {
    res.json({ chats: await listChats() });
  } catch (err) {
    next(err);
  }
});

app.post('/api/chats', async (req, res, next) => {
  try {
    const settings = await getEffectiveSettings();
    const chat = await createChat({ model: req.body?.model ?? settings.model });
    res.status(201).json({ chat });
  } catch (err) {
    next(err);
  }
});

app.get('/api/chats/:id', async (req, res, next) => {
  try {
    const chat = await readChat(req.params.id);
    res.json({ chat });
  } catch (err) {
    next(err);
  }
});

app.patch('/api/chats/:id', async (req, res, next) => {
  try {
    const chat = await renameChat(req.params.id, req.body?.title);
    res.json({ chat: summarize(chat) });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/chats/:id', async (req, res, next) => {
  try {
    await deleteChat(req.params.id);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

/**
 * Send a user message and stream the assistant reply back as SSE.
 *
 * Events:
 *   {"type":"message","message":{...}}      the persisted user message
 *   {"type":"delta","text":"..."}           assistant token chunk
 *   {"type":"done","message":{...},"chat":{...}}
 *   {"type":"error","message":"..."}
 */
app.post('/api/chats/:id/messages', async (req, res, next) => {
  const { id } = req.params;
  const content = String(req.body?.content ?? '').trim();

  if (!isValidChatId(id)) return next(new HttpError(400, 'Invalid chat id'));
  if (!content) return next(new HttpError(400, 'Message is empty'));

  let chat;
  try {
    chat = await readChat(id);
  } catch (err) {
    return next(err);
  }

  const settings = await getEffectiveSettings();
  if (!settings.apiKey) {
    return next(new HttpError(400, 'No API key configured. Open Settings and add one.'));
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const send = (event) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  const controller = new AbortController();
  res.on('close', () => controller.abort());

  let partial = '';

  try {
    const { chat: saved } = await appendMessage(id, 'user', content, settings.model);
    chat = saved;
    send({ type: 'message', message: chat.messages[chat.messages.length - 1] });

    const { content: reply, usage } = await streamChat({
      settings,
      messages: chat.messages,
      sessionId: chat.id,
      signal: controller.signal,
      onDelta: (text) => {
        partial += text;
        send({ type: 'delta', text });
      },
    });

    chat.messages.push({
      ...newMessage('assistant', reply, settings.model),
      usage: usage ?? null,
    });
    const finalChat = await saveChat(chat);

    send({
      type: 'done',
      message: finalChat.messages[finalChat.messages.length - 1],
      chat: summarize(finalChat),
    });
  } catch (err) {
    if (controller.signal.aborted) {
      // Client hit Stop or navigated away: keep the partial reply so it survives a reload.
      if (partial.trim()) {
        chat.messages.push(newMessage('assistant', partial, settings.model));
        await saveChat(chat).catch(() => {});
      }
    } else {
      console.error('stream failed:', err.message);
      send({ type: 'error', message: err.message ?? 'Something went wrong.' });
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
});

// ------------------------------------------------------------------ static

app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next(new HttpError(404, 'Not found'));
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// ------------------------------------------------------------------ errors

app.use((err, req, res, _next) => {
  const status = err.status ?? (err instanceof LlmError ? err.status : 500);
  if (status >= 500) console.error(err);
  if (res.headersSent) return res.end();
  res.status(status).json({ error: err.message ?? 'Internal error' });
});

await ensureDirs();
app.listen(PORT, () => {
  console.log(`Hindsight Chat listening on http://localhost:${PORT}`);
  console.log(`Data directory: ${DATA_DIR}`);
});
