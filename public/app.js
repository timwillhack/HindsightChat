/**
 * Hindsight Chat — front-end.
 * Plain DOM, no build step. Talks to the Express API in ../src/server.js
 */

const $ = (id) => document.getElementById(id);

const state = {
  chats: [],
  current: null, // { id, title, messages: [], draft: bool }
  settings: null,
  streaming: false,
  controller: null,
};

// ------------------------------------------------------------------- helpers

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers ?? {}) },
  });

  if (res.status === 204) return null;

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(message, kind = 'info') {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast ${kind === 'error' ? 'error' : ''}`;
  el.hidden = false;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => {
    el.hidden = true;
  }, kind === 'error' ? 6000 : 2600);
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c]);
}

/** Small, escape-first markdown renderer: code fences, inline code, emphasis, links, lists. */
function renderMarkdown(text) {
  const blocks = [];
  let src = escapeHtml(text ?? '');

  src = src.replace(/```([\w+-]*)\n?([\s\S]*?)```/g, (_m, lang, code) => {
    const index =
      blocks.push(`<pre><code data-lang="${lang}">${code.replace(/\n$/, '')}</code></pre>`) - 1;
    return `\u0000B${index}\u0000`;
  });

  src = src.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  src = src.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  src = src.replace(/(^|[\s(])_([^_\n]+)_/g, '$1<em>$2</em>');
  src = src.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
  );

  const html = src
    .split(/\n{2,}/)
    .map((paragraph) => {
      const block = paragraph.trim().match(/^\u0000B(\d+)\u0000$/);
      if (block) return paragraph.trim();

      const heading = paragraph.match(/^(#{1,4})\s+([\s\S]*)$/);
      if (heading) {
        const level = Math.min(4, heading[1].length);
        return `<h${level}>${heading[2].replace(/\n/g, ' ')}</h${level}>`;
      }

      const lines = paragraph.split('\n');
      if (lines.every((line) => /^\s*[-*+]\s+/.test(line))) {
        return `<ul>${lines.map((line) => `<li>${line.replace(/^\s*[-*+]\s+/, '')}</li>`).join('')}</ul>`;
      }
      if (lines.every((line) => /^\s*\d+[.)]\s+/.test(line))) {
        return `<ol>${lines.map((line) => `<li>${line.replace(/^\s*\d+[.)]\s+/, '')}</li>`).join('')}</ol>`;
      }

      return `<p>${paragraph.replace(/\n/g, '<br>')}</p>`;
    })
    .join('');

  return html.replace(/\u0000B(\d+)\u0000/g, (_m, index) => blocks[Number(index)] ?? '');
}

function relativeTime(iso) {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const diff = Date.now() - then;
  const minutes = Math.floor(diff / 60000);

  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function dateBucket(iso) {
  const date = new Date(iso);
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const dayMs = 24 * 60 * 60 * 1000;
  const diff = startOfToday.getTime() - date.getTime();

  if (diff < 0) return 'Today';
  if (diff < dayMs) return 'Yesterday';
  if (diff < dayMs * 7) return 'Previous 7 days';
  if (diff < dayMs * 30) return 'Previous 30 days';
  return 'Older';
}

// -------------------------------------------------------------------- sidebar

function renderSidebar() {
  const list = $('chat-list');
  list.textContent = '';

  if (!state.chats.length) {
    const hint = document.createElement('div');
    hint.className = 'empty-list';
    hint.textContent = 'No conversations yet.';
    list.append(hint);
    return;
  }

  let bucket = null;
  for (const chat of state.chats) {
    const next = dateBucket(chat.updatedAt);
    if (next !== bucket) {
      bucket = next;
      const label = document.createElement('div');
      label.className = 'empty-list';
      label.style.padding = '10px 12px 4px';
      label.textContent = bucket;
      list.append(label);
    }
    list.append(renderChatItem(chat));
  }
}

function renderChatItem(chat) {
  const row = document.createElement('div');
  row.className = 'chat-item';
  row.dataset.id = chat.id;
  if (state.current?.id === chat.id) row.classList.add('active');

  const title = document.createElement('span');
  title.className = 'title';
  title.textContent = chat.title || 'Untitled';
  title.title = chat.title || '';

  const meta = document.createElement('span');
  meta.className = 'meta';
  meta.textContent = relativeTime(chat.updatedAt);

  const actions = document.createElement('div');
  actions.className = 'row-actions';

  const renameBtn = document.createElement('button');
  renameBtn.type = 'button';
  renameBtn.textContent = '✎';
  renameBtn.title = 'Rename';
  renameBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    renameChat(chat);
  });

  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'del';
  deleteBtn.textContent = '🗑';
  deleteBtn.title = 'Delete';
  deleteBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    removeChat(chat);
  });

  actions.append(renameBtn, deleteBtn);
  row.append(title, meta, actions);
  row.addEventListener('click', () => openChat(chat.id));
  row.addEventListener('dblclick', (event) => {
    event.preventDefault();
    renameChat(chat);
  });

  return row;
}

// --------------------------------------------------------------------- render

function renderMessages() {
  const container = $('messages');
  container.textContent = '';

  const messages = state.current?.messages ?? [];
  if (!messages.length) {
    container.append(emptyState());
  } else {
    for (const message of messages) container.append(renderMessage(message));
  }

  $('chat-title').textContent = state.current?.title || 'New chat';
  $('model-badge').textContent = state.current?.model || state.settings?.model || '—';
  scrollToBottom(true);
}

function emptyState() {
  const wrap = document.createElement('div');
  wrap.className = 'empty';
  wrap.innerHTML = `
    <div class="empty-inner">
      <h2>Start a conversation</h2>
      <p>Type a message below. Chats are saved as JSON on the server.</p>
      <button class="btn primary" type="button">Configure API key</button>
    </div>`;
  wrap.querySelector('button').addEventListener('click', openSettings);
  return wrap;
}

function renderMessage(message) {
  const wrap = document.createElement('div');
  wrap.className = `msg ${message.role}`;
  wrap.dataset.id = message.id ?? '';

  const body = document.createElement('div');
  body.className = 'body';

  if (message.error) {
    const error = document.createElement('div');
    error.className = 'error';
    error.textContent = message.error;
    body.append(error);
  }

  const content = document.createElement('div');
  content.className = 'content';
  content.innerHTML = renderMarkdown(message.content ?? '');
  body.append(content);

  if (message.role === 'assistant' && message.content) {
    const foot = document.createElement('div');
    foot.className = 'foot';
    if (message.model) {
      const model = document.createElement('span');
      model.textContent = message.model;
      foot.append(model);
    }
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'copy';
    copy.textContent = 'Copy';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(message.content);
        copy.textContent = 'Copied';
        setTimeout(() => (copy.textContent = 'Copy'), 1200);
      } catch {
        toast('Clipboard unavailable', 'error');
      }
    });
    foot.append(copy);
    body.append(foot);
  }

  // Only the assistant gets an avatar; user turns are plain right-aligned bubbles.
  if (message.role === 'assistant') {
    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.textContent = 'AI';
    wrap.append(avatar);
  }

  wrap.append(body);
  return wrap;
}

function appendLive(type, message) {
  const container = $('messages');
  $('messages .empty')?.remove();

  const el = renderMessage(message);
  el.dataset.live = type;
  container.append(el);
  scrollToBottom();
  return el;
}

function scrollToBottom(force = false) {
  const container = $('messages');
  const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 160;
  if (force || nearBottom) container.scrollTop = container.scrollHeight;
}

// ----------------------------------------------------------------------- data

async function loadSettings() {
  const settings = await api('/api/settings');
  applySettings(settings);
  return settings;
}

function applySettings(settings) {
  state.settings = settings;

  const dot = $('key-dot');
  const text = $('key-text');
  const hasKey = Boolean(settings.hasApiKey);
  dot.classList.toggle('ok', hasKey);
  text.textContent = hasKey
    ? settings.apiKeySource === 'env'
      ? 'Key from env'
      : 'Key saved'
    : 'No key';

  const datalist = $('model-options');
  datalist.textContent = '';
  for (const model of settings.models ?? []) {
    const option = document.createElement('option');
    option.value = model;
    datalist.append(option);
  }

  $('model-badge').textContent =
    state.current?.model || settings.model || '—';
}

async function loadChats() {
  const { chats } = await api('/api/chats');
  state.chats = chats;
  renderSidebar();
}

async function openChat(id) {
  if (state.streaming) abortStream();
  localStorage.setItem('hindsight:lastChat', id);
  closeSidebarOnMobile();

  const { chat } = await api(`/api/chats/${id}`);
  state.current = chat;
  renderSidebar();
  renderMessages();
  $('input').focus();
}

function openDraft() {
  if (state.streaming) abortStream();
  localStorage.removeItem('hindsight:lastChat');
  state.current = { id: null, title: 'New chat', messages: [], model: state.settings?.model };
  renderSidebar();
  renderMessages();
  $('input').focus();
  closeSidebarOnMobile();
}

async function renameChat(chat) {
  const next = prompt('Rename conversation', chat.title ?? '');
  if (next == null) return;
  try {
    const { chat: summary } = await api(`/api/chats/${chat.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: next }),
    });
    const index = state.chats.findIndex((item) => item.id === chat.id);
    if (index !== -1) state.chats[index] = { ...state.chats[index], ...summary };
    if (state.current?.id === chat.id) state.current.title = summary.title;
    renderSidebar();
    renderMessages();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function removeChat(chat) {
  if (!confirm(`Delete "${chat.title || 'this chat'}"? This cannot be undone.`)) return;
  try {
    await api(`/api/chats/${chat.id}`, { method: 'DELETE' });
    state.chats = state.chats.filter((item) => item.id !== chat.id);
    if (state.current?.id === chat.id) openDraft();
    else renderSidebar();
  } catch (err) {
    toast(err.message, 'error');
  }
}

// ----------------------------------------------------------------------- chat

function setComposerBusy(busy) {
  state.streaming = busy;
  $('send-btn').hidden = busy;
  $('stop-btn').hidden = !busy;
  $('send-btn').disabled = busy;
  $('input').disabled = busy;
}

function abortStream() {
  state.controller?.abort();
  state.controller = null;
}

async function sendMessage() {
  const input = $('input');
  const text = input.value.trim();
  if (!text || state.streaming) return;

  if (!state.settings?.hasApiKey) {
    toast('Add an API key in Settings first.', 'error');
    openSettings();
    return;
  }

  input.value = '';
  autoResize();

  // A draft becomes a real chat the first time it is used.
  if (!state.current?.id) {
    try {
      const { chat } = await api('/api/chats', {
        method: 'POST',
        body: JSON.stringify({ model: state.settings.model }),
      });
      state.current = { ...chat, messages: [] };
      state.chats.unshift(chat);
      localStorage.setItem('hindsight:lastChat', chat.id);
    } catch (err) {
      toast(err.message, 'error');
      return;
    }
  }

  const current = state.current;
  const userMessage = {
    id: `local-${Date.now()}`,
    role: 'user',
    content: text,
    createdAt: new Date().toISOString(),
    local: true,
  };
  current.messages.push(userMessage);
  renderMessages();

  const assistant = {
    id: `live-${Date.now()}`,
    role: 'assistant',
    content: '',
    model: state.settings.model,
  };
  current.messages.push(assistant);
  const liveEl = appendLive('assistant', assistant);
  const contentEl = liveEl.querySelector('.content');
  contentEl.classList.add('cursor');

  rotateTitleIfNeeded();

  setComposerBusy(true);
  state.controller = new AbortController();

  let received = '';

  try {
    const res = await fetch(`/api/chats/${current.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: text }),
      signal: state.controller.signal,
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Request failed (${res.status})`);
    }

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
          const payload = line.slice(5).trim();
          if (!payload) continue;

          let event;
          try {
            event = JSON.parse(payload);
          } catch {
            continue;
          }

          if (event.type === 'message') {
            // Replace the optimistic user bubble with the stored one.
            const index = current.messages.findIndex((m) => m.id === userMessage.id);
            if (index !== -1) current.messages[index] = event.message;
          } else if (event.type === 'delta') {
            received += event.text;
            assistant.content = received;
            contentEl.innerHTML = renderMarkdown(received);
            scrollToBottom();
          } else if (event.type === 'done') {
            assistant.content = event.message.content;
            if (event.chat) {
              current.title = event.chat.title;
              const index = state.chats.findIndex((item) => item.id === current.id);
              if (index !== -1) state.chats[index] = event.chat;
              else state.chats.unshift(event.chat);
              renderSidebar();
              $('chat-title').textContent = current.title;
            }
          } else if (event.type === 'error') {
            assistant.error = event.message;
          }
        }
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      assistant.content = received;
    } else {
      assistant.error = err.message;
    }
  } finally {
    setComposerBusy(false);
    state.controller = null;
    // Re-render from state so the bubble gets its final markup, footer and errors.
    renderMessages();
    updateChatOrder();
    $('input').focus();
  }
}

function rotateTitleIfNeeded() {
  const title = $('chat-title');
  if (title.textContent === 'New chat') {
    const firstUser = state.current.messages.find((m) => m.role === 'user');
    if (firstUser) {
      title.textContent =
        firstUser.content.length > 48
          ? `${firstUser.content.slice(0, 47).trimEnd()}…`
          : firstUser.content;
    }
  }
}

function updateChatOrder() {
  const index = state.chats.findIndex((item) => item.id === state.current?.id);
  if (index === -1) return;
  const [chat] = state.chats.splice(index, 1);
  chat.updatedAt = new Date().toISOString();
  state.chats.unshift(chat);
  renderSidebar();
}

// -------------------------------------------------------------------- modals

function openSettings() {
  const settings = state.settings;
  if (!settings) return;

  $('base-url').value = settings.baseUrl ?? '';
  $('api-key').value = '';
  $('api-key').placeholder = settings.apiKeyHint || 'sk-…';
  $('model').value = settings.model ?? '';
  $('system-prompt').value = settings.systemPrompt ?? '';
  $('temperature').value = settings.temperature ?? 0.7;
  $('max-tokens').value = settings.maxTokens ?? 2048;
  $('settings-error').hidden = true;

  $('key-help').innerHTML = settings.hasApiKey
    ? `A key is already saved (<code>${escapeHtml(settings.apiKeyHint)}</code>). Leave this blank to keep it.`
    : 'Stored server-side in <code>data/settings.json</code> (gitignored). Never committed.';

  $('settings-dialog').showModal();
}

async function submitSettings(event) {
  event.preventDefault();
  const submitter = event.submitter;
  const dialog = $('settings-dialog');

  if (submitter?.value === 'cancel') {
    dialog.close();
    return;
  }

  const errorEl = $('settings-error');
  errorEl.hidden = true;

  const payload = {
    baseUrl: $('base-url').value.trim(),
    model: $('model').value.trim(),
    systemPrompt: $('system-prompt').value,
    temperature: Number($('temperature').value),
    maxTokens: Number($('max-tokens').value),
  };

  const typedKey = $('api-key').value.trim();
  if (typedKey) payload.apiKey = typedKey;

  if (!payload.model) {
    errorEl.textContent = 'Pick a model.';
    errorEl.hidden = false;
    return;
  }

  const saveBtn = $('save-settings');
  saveBtn.disabled = true;
  try {
    const settings = await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    applySettings(settings);
    dialog.close();
    toast('Settings saved');
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
  } finally {
    saveBtn.disabled = false;
  }
}

async function reloadModels() {
  const button = $('reload-models');
  button.disabled = true;
  button.textContent = 'Loading…';
  try {
    const { models, source } = await api('/api/models?refresh=1');
    const datalist = $('model-options');
    datalist.textContent = '';
    for (const model of models) {
      const option = document.createElement('option');
      option.value = model;
      datalist.append(option);
    }
    $('model-help').textContent =
      source === 'api'
        ? `${models.length} models from the provider.`
        : 'Could not reach the provider — showing the built-in list.';
  } catch (err) {
    $('model-help').textContent = err.message;
  } finally {
    button.disabled = false;
    button.textContent = 'Reload models';
  }
}

// -------------------------------------------------------------------- layout

function autoResize() {
  const input = $('input');
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 220)}px`;
}

function closeSidebarOnMobile() {
  if (window.matchMedia('(max-width: 860px)').matches) {
    $('sidebar').classList.remove('open');
  }
}

// ---------------------------------------------------------------------- boot

function wireEvents() {
  $('new-chat-btn').addEventListener('click', openDraft);
  $('settings-btn').addEventListener('click', openSettings);
  $('empty-settings-btn')?.addEventListener('click', openSettings);
  $('settings-form').addEventListener('submit', submitSettings);
  $('reload-models').addEventListener('click', reloadModels);

  $('toggle-key').addEventListener('click', () => {
    const input = $('api-key');
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    $('toggle-key').textContent = showing ? 'Show' : 'Hide';
  });

  $('composer').addEventListener('submit', (event) => {
    event.preventDefault();
    sendMessage();
  });

  $('stop-btn').addEventListener('click', () => abortStream());

  $('input').addEventListener('input', autoResize);
  $('input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  });

  $('menu-btn').addEventListener('click', () => $('sidebar').classList.toggle('open'));

  // Ctrl/Cmd+K opens a new chat, like most chat apps.
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      openDraft();
    }
  });
}

async function boot() {
  wireEvents();
  try {
    await loadSettings();
    await loadChats();

    const lastId = localStorage.getItem('hindsight:lastChat');
    const exists = lastId && state.chats.some((chat) => chat.id === lastId);
    if (exists) await openChat(lastId);
    else openDraft();
  } catch (err) {
    toast(err.message, 'error');
    openDraft();
  }
}

boot();
