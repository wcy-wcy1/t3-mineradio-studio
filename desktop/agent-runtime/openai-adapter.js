'use strict';

const { readFile } = require('node:fs/promises');

function cleanBaseUrl(value) {
  return typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
}

function endpointUrl(baseUrl) {
  const url = URL.parse(baseUrl);
  return url && /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash
    ? url : null;
}

function normalizeModels(models) {
  const normalized = new Map();
  for (const model of Array.isArray(models) ? models : []) {
    const value = typeof model === 'string' ? model : model?.id;
    if (typeof value !== 'string' || !value.trim()) continue;
    const id = value.trim();
    const label = typeof model?.label === 'string' ? model.label.trim() : '';
    if (!normalized.has(id)) normalized.set(id, { id, label: label || id, reasoningEfforts: [] });
  }
  return [...normalized.values()];
}

async function requestEndpoint(baseUrl, endpoint, apiKey, options = {}) {
  if (!endpointUrl(baseUrl)) throw new Error('Enter a valid OpenAI-compatible HTTP(S) base URL');
  const headers = { ...options.headers };
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  const request = prefix => fetch(baseUrl + prefix + endpoint, { ...options, headers });
  let response = await request('');
  if (response.status === 404 && !baseUrl.endsWith('/v1')) {
    await response.body?.cancel();
    response = await request('/v1');
  }
  if (!response.ok) {
    let detail = (await response.text()).trim();
    if (apiKey) detail = detail.replaceAll(apiKey, '[redacted]');
    throw new Error('OpenAI-compatible API HTTP ' + response.status + (detail ? ': ' + detail.slice(0, 300) : ''));
  }
  return response;
}

async function fetchModels({ baseUrl, apiKey } = {}) {
  const response = await requestEndpoint(cleanBaseUrl(baseUrl), '/models', apiKey, {
    signal: AbortSignal.timeout(12_000),
  });
  const result = await response.json();
  if (!Array.isArray(result?.data)) throw new Error('OpenAI-compatible models response must contain a data array');
  return normalizeModels(result.data).sort((a, b) => a.id.localeCompare(b.id));
}

async function userContent(text, attachments, signal) {
  const images = [];
  const lines = text ? [text] : [];
  for (const attachment of attachments) {
    const mimeType = attachment.mimeType || 'image/png';
    if (attachment.isImage || /^image\//i.test(attachment.mimeType || '')) {
      const data = await readFile(attachment.path, { encoding: 'base64', signal });
      images.push({ type: 'image_url', image_url: { url: 'data:' + mimeType + ';base64,' + data } });
    } else {
      lines.push('[Attached file: ' + attachment.name + ' (' + attachment.path + ')]');
    }
  }
  const content = lines.join('\n');
  return images.length ? [{ type: 'text', text: content }, ...images] : content;
}

async function streamDeltas(body, onEvent, apiKey) {
  if (!body) throw new Error('OpenAI-compatible API returned no response stream');
  const decoder = new TextDecoder();
  let buffer = '';

  function processLine(line) {
    if (!line.startsWith('data:')) return false;
    const data = line.slice(5).trim();
    if (!data) return false;
    if (data === '[DONE]') return true;
    let event;
    try {
      event = JSON.parse(data);
    } catch {
      throw new Error('OpenAI-compatible API returned invalid JSON in its response stream');
    }
    if (event?.error) {
      let detail = String(event.error.message || 'Unknown error');
      if (apiKey) detail = detail.replaceAll(apiKey, '[redacted]');
      throw new Error('OpenAI-compatible API stream error: ' + detail.slice(0, 300));
    }
    const delta = event?.choices?.[0]?.delta;
    const reasoning = delta?.reasoning_content ?? delta?.reasoning;
    if (typeof reasoning === 'string' && reasoning) onEvent?.({ type: 'reasoning_delta', delta: reasoning });
    if (typeof delta?.content === 'string' && delta.content) onEvent?.({ type: 'assistant_delta', delta: delta.content });
    return false;
  }

  for await (const chunk of body) {
    const lines = (buffer + decoder.decode(chunk, { stream: true })).split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (processLine(line)) return;
    }
  }
  processLine(buffer + decoder.decode());
}

function createOpenAiAdapter({ settings = {} } = {}) {
  const { apiKey, models } = settings.openai || {};
  const baseUrl = cleanBaseUrl(settings.openai?.baseUrl);

  function probe() {
    const url = endpointUrl(baseUrl);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url?.hostname);
    const configuredModels = normalizeModels(models);
    return {
      available: Boolean(url && (apiKey || local) && configuredModels.length),
      baseUrl, hasApiKey: Boolean(apiKey), models: configuredModels, error: null,
    };
  }

  async function startTurn({
    thread, historyMessages = [], currentMessageId, text, attachments = [], onEvent, signal,
  }) {
    try {
      signal?.throwIfAborted();
      const messages = [];
      if (thread.interaction_mode === 'plan') {
        messages.push({
          role: 'system',
          content: 'You are in Plan Mode. Produce a clear, structured implementation plan first before making changes.',
        });
      }
      const history = historyMessages.filter(message =>
        (message.role === 'user' || message.role === 'assistant') && message.status === 'completed');
      const last = history.at(-1);
      if (last?.role === 'user' && (currentMessageId != null ? last.id === currentMessageId
        : last.content === text && JSON.stringify(last.attachments ?? []) === JSON.stringify(attachments))) {
        history.pop();
      }
      for (const { role, content, attachments: files = [] } of history) {
        messages.push({ role, content: role === 'user' ? await userContent(content, files, signal) : content });
      }
      messages.push({ role: 'user', content: await userContent(text, attachments, signal) });

      const response = await requestEndpoint(baseUrl, '/chat/completions', apiKey, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ model: thread.model, messages, stream: true }), signal,
      });
      await streamDeltas(response.body, onEvent, apiKey);
      return { status: signal?.aborted ? 'cancelled' : 'completed' };
    } catch (error) {
      if (signal?.aborted) return { status: 'cancelled' };
      throw error;
    }
  }

  return { probe, fetchModels, startTurn };
}

module.exports = { createOpenAiAdapter };
