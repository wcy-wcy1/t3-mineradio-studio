'use strict';

const { randomUUID } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const { createStore, attachmentMime, previewImageMimes } = require('./store');
const { createCodexAdapter, fallbackModels } = require('./codex-adapter');
const { createAcpAdapter } = require('./acp-adapter');
const { createOpenAiAdapter } = require('./openai-adapter');
const { createQueueManager } = require('./queue-manager');
const {
  listProjectFiles, resolveSafeProjectFile, readSafeProjectFile, listOpenInTargets, openProjectIn,
} = require('./workspace-files');
const gitService = require('./git-service');
const { createScriptRunner } = require('./script-runner');
const { terminalIdentity, terminalKey, terminalDimensions, validateTerminalData } = require('./t3-server-bridge');

const deltaFields = {
  assistant_delta: 'content', reasoning_delta: 'reasoning', plan_delta: 'plan_text',
};
const defaultTitles = new Set(['Welcome', '新建会话', 'New thread', '']);
const summaryHeading = '## 会话上下文压缩摘要';
const backendEngines = new Set(['t3-shared', 't3-isolated', 'local']);
const runtimeModes = new Set(['approval-required', 'auto-accept-edits', 'auto', 'full-access']);
const windows = process.platform === 'win32';
const execFileAsync = promisify(execFile);
const t3Required = '需连接 T3 Code Server';
const chatGptMaxBytes = 50 * 1024 * 1024;
const chatGptMaxConversations = 200;
const system32 = windows && process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32') : '';

function requireT3() {
  throw new Error(t3Required);
}

function requireT3ForHistoryImport() {
  throw new Error('需连接 T3 Code Server 后才能导入原生会话');
}

function appendChatGptMessage(messages, role, value) {
  if (role !== 'user' && role !== 'assistant') return;
  let content = typeof value === 'string' ? value : '';
  if (Array.isArray(value?.parts)) {
    content = value.parts.filter(part => typeof part === 'string' && part.trim()).join('\n');
  }
  if (!content.trim() && typeof value?.text === 'string') content = value.text;
  if (content.trim()) messages.push({ role, content });
}

function parseChatGptConversations(rawText) {
  if (typeof rawText !== 'string') throw new Error('ChatGPT 导出内容必须为 JSON 文本');
  if (Buffer.byteLength(rawText, 'utf8') > chatGptMaxBytes) throw new Error('ChatGPT 导出文件不能超过 50 MB');
  let parsed;
  try {
    parsed = JSON.parse(rawText.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('ChatGPT 导出文件包含无效的 JSON');
  }
  const source = Array.isArray(parsed) ? parsed : parsed?.conversations;
  if (!Array.isArray(source)) throw new Error('ChatGPT 导出文件缺少会话数组');

  const conversations = [];
  for (const conversation of source.slice(0, chatGptMaxConversations)) {
    const messages = [];
    if (conversation?.mapping && typeof conversation.mapping === 'object') {
      const { mapping } = conversation;
      const visited = new Set();
      let nodeId = conversation.current_node;
      while (typeof nodeId === 'string' && Object.hasOwn(mapping, nodeId) && !visited.has(nodeId)) {
        visited.add(nodeId);
        const node = mapping[nodeId];
        appendChatGptMessage(messages, node?.message?.author?.role, node?.message?.content);
        nodeId = node?.parent;
      }
      messages.reverse();
    } else if (Array.isArray(conversation?.messages)) {
      for (const message of conversation.messages) appendChatGptMessage(messages, message?.role, message?.content);
    }
    if (messages.length) {
      const title = typeof conversation.title === 'string' && conversation.title.trim();
      conversations.push({ title: title || 'ChatGPT 会话', messages });
    }
  }
  return { conversations, skippedCount: source.length - conversations.length };
}

async function readChatGptFile(filePath) {
  const file = await fs.promises.open(filePath, 'r');
  try {
    const stats = await file.stat();
    if (!stats.isFile()) throw new Error('请选择 ChatGPT 导出的 JSON 文件');
    if (stats.size > chatGptMaxBytes) throw new Error('ChatGPT 导出文件不能超过 50 MB');
    const chunks = [];
    let length = 0;
    // Read up to one extra byte to detect growth after stat.
    for await (const chunk of file.createReadStream({ start: 0, end: chatGptMaxBytes, autoClose: false })) {
      length += chunk.length;
      if (length > chatGptMaxBytes) throw new Error('ChatGPT 导出文件不能超过 50 MB');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, length).toString('utf8');
  } finally {
    await file.close();
  }
}

function createLocalTerminals(resolveCwd, emit) {
  const sessions = new Map();
  const publish = (session, event) => emit({ type: 'terminal_event', ...session.identity, event });
  const snapshot = session => ({
    ...session.identity, cwd: session.cwd, ...session.dimensions,
    pid: session.child?.pid ?? null, status: session.status, history: session.history, buffer: session.history,
    exitCode: session.exitCode, exitSignal: session.exitSignal,
  });

  function start(session) {
    const child = spawn(
      windows ? (system32 ? path.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe') : '/bin/sh',
      windows ? ['-NoLogo', '-NoProfile', '-Command', '-'] : [],
      { cwd: session.cwd, windowsHide: true, detached: !windows, stdio: 'pipe' },
    );
    const done = Promise.withResolvers();
    Object.assign(session, { child, done: done.promise, status: 'running', exitCode: null, exitSignal: null });
    const onError = error => publish(session, { type: 'error', message: error.message });
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', data => {
        const buffer = Buffer.from(session.history + data);
        let offset = Math.max(0, buffer.length - 128 * 1024);
        while ((buffer[offset] & 0xc0) === 0x80) offset++;
        session.history = buffer.toString('utf8', offset);
        publish(session, { type: 'output', data });
      });
    }
    child.on('error', onError);
    child.stdin.on('error', onError);
    child.once('close', (exitCode, exitSignal) => {
      Object.assign(session, { status: 'exited', exitCode, exitSignal });
      done.resolve();
      publish(session, { type: 'exited', exitCode, exitSignal });
    });
  }

  async function terminate(session) {
    const pid = session.child.pid;
    if (pid) {
      try {
        if (windows && session.status === 'running') {
          const taskkill = path.join(system32, 'taskkill.exe');
          await execFileAsync(taskkill, ['/pid', String(pid), '/t', '/f'], { windowsHide: true, timeout: 15000 });
        } else if (!windows) {
          process.kill(-pid, 'SIGKILL');
        }
      } catch (error) {
        if (windows ? session.child.exitCode === null && session.child.signalCode === null : error.code !== 'ESRCH') throw error;
      }
    }
    await session.done;
  }

  function stop(session) {
    session.stopping ??= terminate(session).finally(() => { session.stopping = null; });
    return session.stopping;
  }

  function requireSession(input) {
    const session = sessions.get(terminalKey(terminalIdentity(input)));
    if (!session || session.closing) throw new Error('Terminal is not attached');
    return session;
  }

  function attach(input) {
    const identity = terminalIdentity(input);
    const key = terminalKey(identity);
    const cwd = resolveCwd(identity.threadId);
    let session = sessions.get(key);
    if (session?.closing) throw new Error('Terminal is closing');
    if (!session) {
      session = { identity, cwd, history: '' };
      sessions.set(key, session);
    }
    session.dimensions = terminalDimensions(input);
    if (session.status !== 'running' && !session.stopping) start(session);
    const state = snapshot(session);
    publish(session, { type: 'snapshot', snapshot: state });
    return { ok: true, snapshot: state };
  }

  async function write(input) {
    validateTerminalData(input.data);
    const session = requireSession(input);
    if (input.data.includes('\x03')) {
      const child = session.child;
      await stop(session);
      if (!session.closing && session.child === child) {
        start(session);
        publish(session, { type: 'snapshot', snapshot: snapshot(session) });
      }
    } else {
      if (session.status !== 'running' || session.stopping) throw new Error('Terminal is not running');
      const data = input.data.replace(/\r\n?/g, '\n');
      await new Promise((resolve, reject) => session.child.stdin.write(data, error => error ? reject(error) : resolve()));
    }
    return { ok: true };
  }

  function resize(input) {
    requireSession(input).dimensions = terminalDimensions(input);
    return { ok: true };
  }

  function clear(input) {
    const session = requireSession(input);
    session.history = '';
    publish(session, { type: 'cleared' });
    return { ok: true };
  }

  async function close(input) {
    const identity = terminalIdentity(input);
    const key = terminalKey(identity);
    const session = sessions.get(key);
    if (session) {
      session.closing = true;
      try {
        await stop(session);
        if (sessions.get(key) === session) sessions.delete(key);
      } catch (error) {
        session.closing = false;
        throw error;
      }
    }
    return { ok: true };
  }

  return {
    attach, write, resize, clear, close,
    closeAll: () => Promise.all([...sessions.values()].map(session => close(session.identity))),
  };
}

function firstMessageTitle(text) {
  const line = text.split(/\r\n?|\n/).find(part => part.trim())?.trim() ?? '';
  const label = line.replace(/^[#*\s]+/, '').replace(/^\/[\w-]+(?=\s|$)/, '')
    .replace(/^[#*\s]+|[#*\s]+$/g, '').replace(/\s+/g, ' ');
  const characters = Array.from(label);
  return characters.length > 28 ? characters.slice(0, 27).join('').trimEnd() + '…' : label;
}

function summarizeThread(messages, activities) {
  const users = messages.filter(message => message.role === 'user');
  const previous = messages[0]?.role === 'assistant' && messages[0].content.startsWith(summaryHeading)
    ? messages[0].content : '';
  if (previous && messages.length === 1) return previous;

  const files = new Set();
  for (const { kind, status, payload } of activities) {
    if (!['fileChange', 'edit', 'write'].includes(kind) || status !== 'completed') continue;
    const changes = payload.changes ?? payload.files ?? payload.locations ?? payload.content ?? [];
    for (const change of [payload, ...(Array.isArray(changes) ? changes : [])]) {
      const file = typeof change === 'string' ? change : change?.path ?? change?.diff?.path;
      if (typeof file === 'string' && file.trim()) files.add(file);
    }
  }
  const excerpt = (text, limit) => text.replace(/\s+/g, ' ').trim().slice(0, limit);
  const requests = users.filter(message => message.content.trim()).slice(-5)
    .map(message => '- ' + excerpt(message.content, 240));
  const conclusion = messages.findLast(message => message.role === 'assistant' && message.status === 'completed' &&
    message.content !== previous && message.content.trim());
  const modified = [...files].slice(0, 12).map(file => '- ' + excerpt(file, 200));
  return [
    summaryHeading, `- 本段对话轮次：${users.length}`,
    '', '### 修改的文件', ...(modified.length ? modified : ['- 未记录文件修改']),
    '', '### 关键用户请求', ...(requests.length ? requests : ['- 未记录文本请求']),
    '', '### 最近结论', conclusion ? excerpt(conclusion.content, 600) : '未记录助手结论。',
    ...(previous ? ['', '### 此前摘要', excerpt(previous.slice(summaryHeading.length), 600)] : []),
  ].join('\n');
}

function replayPrompt(thread, historyMessages, text) {
  if (thread.provider === 'openai' || !historyMessages.length) return text;
  const transcript = historyMessages.slice(-12).map(({ role, content }) => {
    const limit = role === 'assistant' && content.startsWith(summaryHeading) ? 5_000 : 500;
    return role + ': ' + content.replace(/\s+/g, ' ').trim().slice(0, limit);
  }).join('\n');
  return 'Previous conversation for context:\n' + transcript + '\n\nCurrent user message:\n' + text;
}

function createAgentRuntime({
  userDataPath, defaultCwd = process.cwd(), emitEvent, onNotify, shell, testOverrides = {},
  defaultBackendEngine = 'local', envBackendEngine = '', getSharedBaseDir, getIsolatedBaseDir,
}) {
  const store = createStore(userDataPath);
  const worktreesRoot = path.join(userDataPath, 'worktrees');
  const worktreeOperations = new Map();
  const removingWorktrees = new Set();
  const scriptRunner = createScriptRunner({ emitEvent: emit });
  const listeners = new Set(emitEvent ? [emitEvent] : []);
  const localTerminals = createLocalTerminals(threadId => {
    const project = store.getThread(threadId) ? null : store.listProjects().find(item => item.id === threadId);
    return project ? project.cwd : projectContext({ threadId }).cwd;
  }, emit);
  const turns = new Map();
  const queueManager = createQueueManager();
  const changingThreads = new Set();
  const requests = new Map();
  const delegations = new Map();
  const deletingProjects = new Set();
  const deletingThreads = new Set();
  let closed = false;
  let closing;
  let settings = store.getSettings();
  const engineOverride = backendEngines.has(envBackendEngine) ? envBackendEngine : '';
  const resolveEngine = () => engineOverride
    || (backendEngines.has(settings.backendEngine) && settings.backendEngine)
    || (backendEngines.has(defaultBackendEngine) ? defaultBackendEngine : 'local');
  let backendEngine = resolveEngine();
  let t3Bridge;
  let backendTransition = Promise.resolve();
  let adapters;
  let probing;
  let capabilities = {
    codex: { available: false, command: null, models: fallbackModels, error: null },
    acp: { available: false, command: null, args: [], models: [], error: null },
    openai: { available: false, baseUrl: '', hasApiKey: false, models: [], error: null },
  };

  store.initializeWorkspace(() => {
    if (!store.listProjects().length) {
      const cwd = path.resolve(defaultCwd);
      const project = store.createProject({ name: path.basename(cwd) || 'Workspace', cwd });
      store.createThread({ projectId: project.id, title: '新建会话' });
    }
  });

  function publish(event) {
    if (!t3Bridge?.activated) emit(event);
  }

  function emit(event) {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        process.emitWarning(error);
      }
    }
  }

  async function refreshLocalCapabilities() {
    if (closed) return capabilities;
    probing?.abort();
    const { signal } = probing = new AbortController();
    const previous = adapters;
    const current = adapters = {
      codex: createCodexAdapter({
        settings, spawnSpec: testOverrides.codexSpawnSpec ?? testOverrides.codex?.spawnSpec,
      }),
      acp: createAcpAdapter({
        settings, spawnSpec: testOverrides.acpSpawnSpec ?? testOverrides.acp?.spawnSpec,
      }),
      openai: createOpenAiAdapter({ settings }),
    };
    previous?.codex?.dispose?.();
    previous?.acp?.dispose?.();
    const results = await Promise.all(Object.entries(current).map(async ([provider, adapter]) =>
      [provider, await adapter.probe({ signal })]));
    if (!closed && adapters === current) {
      capabilities = Object.fromEntries(results);
      publish({ type: 'capabilities_updated', capabilities });
    }
    return capabilities;
  }

  function pendingRequests(threadId) {
    return [...requests.values()].map(entry => entry.request)
      .filter(request => threadId == null || request.threadId === threadId);
  }

  function getCapabilities() {
    return capabilities;
  }

  function getLocalBootstrap() {
    return {
      projects: store.listProjects(), threads: store.listThreads(), settings,
      capabilities: getCapabilities(), pendingRequests: pendingRequests(), queues: queueManager.listAll(),
    };
  }

  function failedConnection(mode, error) {
    // Only pass fixed diagnostics to the renderer. CLI errors can contain connection credentials.
    const message = String(error?.message || error || '');
    let reason = '无法连接 T3 Code Server';
    if (/ENOENT|MODULE_NOT_FOUND|not found|not installed|not recognized/i.test(message)) reason += ' · 缺少 T3 CLI 或服务组件';
    else if (/timed?\s*out|timeout/i.test(message)) reason += ' · 连接超时';
    else if (/unauthorized|forbidden|authentication|\b40[13]\b/i.test(message)) reason += ' · 认证失败';
    return { connected: false, mode, origin: '', managed: false, serverVersion: '', error: reason };
  }

  function ensureT3Bridge(mode, retry = false) {
    if (closed || mode === 'local' || mode !== backendEngine) return;
    const entry = t3Bridge ??= { mode };
    if (entry.pending) return entry.pending;
    if (entry.status && (!retry || entry.status.connected)) return entry;
    entry.pending = backendTransition.then(async () => {
      if (closed || t3Bridge !== entry) return;
      try {
        if (!entry.bridge) {
          const { createT3ServerBridge } = require('./t3-server-bridge');
          entry.bridge = createT3ServerBridge({
            mode, store, gitService, scriptRunner, getSharedBaseDir, getIsolatedBaseDir,
            notify: payload => {
              if (t3Bridge === entry && entry.activated && !closed) return onNotify?.(payload);
            },
            emit: event => {
              if (t3Bridge !== entry || !entry.activated || closed) return;
              if (event.type === 't3_connection_changed') {
                if (entry.pending) return;
                const status = entry.bridge.getConnectionStatus();
                entry.status = status.connected ? status : failedConnection(mode, status.error);
                emit({ type: event.type, backendEngine: mode, t3Status: entry.status });
                return;
              }
              emit(event);
            },
          });
        }
        const result = await entry.bridge.connect();
        const status = entry.bridge.getConnectionStatus();
        if (!result?.ok || !status.connected) throw new Error(result?.status?.error || status.error);
        await localTerminals.closeAll();
        entry.status = status;
        entry.activated = true;
      } catch (error) {
        entry.status = failedConnection(mode, error?.code === 'MODULE_NOT_FOUND' ? error.code : error);
      }
      return entry;
    }).finally(() => { entry.pending = null; });
    return entry.pending;
  }

  async function disposeT3Bridge(entry) {
    await entry?.pending;
    await entry?.bridge?.dispose();
  }

  function bootstrapWithBackend(snapshot, status) {
    return { ...snapshot, settings, backendEngine, envBackendEngine: engineOverride, t3Status: status ?? null };
  }

  async function getT3Bootstrap() {
    const mode = backendEngine;
    const entry = await ensureT3Bridge(mode);
    if (mode !== backendEngine || (entry && entry !== t3Bridge)) return getBootstrap();
    const snapshot = entry?.activated ? await entry.bridge.getBootstrap() : getLocalBootstrap();
    if (mode !== backendEngine || (entry && entry !== t3Bridge)) return getBootstrap();
    return bootstrapWithBackend(snapshot, entry?.status);
  }

  function getBootstrap() {
    return backendEngine === 'local' ? bootstrapWithBackend(getLocalBootstrap()) : getT3Bootstrap();
  }

  async function refreshCapabilities() {
    const mode = backendEngine;
    if (mode === 'local' || closed) return refreshLocalCapabilities();
    const wasConnected = t3Bridge?.status?.connected;
    const entry = await ensureT3Bridge(mode, true);
    if (closed || mode !== backendEngine || entry !== t3Bridge) return capabilities;
    if (!wasConnected) emit({ type: 't3_connection_changed', backendEngine: mode, t3Status: entry?.status });
    if (entry?.status?.connected) return entry.bridge.refreshCapabilities();
    return refreshLocalCapabilities();
  }

  function requireThread(threadId) {
    const thread = store.getThread(threadId);
    if (!thread) throw new Error('Thread not found: ' + threadId);
    return thread;
  }

  function checkAvailable(thread) {
    if (deletingProjects.has(thread.project_id) || deletingThreads.has(thread.id)) {
      throw new Error('Thread or project is being deleted');
    }
  }

  function availableThread(threadId) {
    if (closed) throw new Error('Agent runtime is closed');
    const thread = requireThread(threadId);
    checkAvailable(thread);
    return thread;
  }

  function requireProject(projectId) {
    const project = store.listProjects().find(item => item.id === projectId);
    if (!project) throw new Error('Project not found: ' + projectId);
    return project;
  }

  function resolveThreadCwd(thread) {
    return thread.worktree_path && fs.existsSync(thread.worktree_path)
      ? thread.worktree_path : requireProject(thread.project_id).cwd;
  }

  function projectContext({ projectId, threadId }) {
    const thread = threadId == null ? null : requireThread(threadId);
    if (thread && projectId != null && thread.project_id !== projectId) {
      throw new Error('Thread belongs to a different project');
    }
    const project = requireProject(thread?.project_id ?? projectId);
    return { project, thread, cwd: thread ? resolveThreadCwd(thread) : project.cwd };
  }

  function readThread(threadId) {
    let thread = requireThread(threadId);
    if (thread.unread) {
      thread = store.updateThread(threadId, { unread: false }, { touch: false });
      emitThread(thread);
    }
    return {
      thread,
      messages: store.listMessages(threadId),
      activities: store.listActivities(threadId),
      subagents: store.listThreads().filter(thread => thread.parent_thread_id === threadId),
      pendingRequests: pendingRequests(threadId), queue: queueManager.list(threadId),
    };
  }

  function emitThread(thread) {
    publish({ type: 'thread_updated', threadId: thread.id, thread });
  }

  function emitMessage(message) {
    publish({ type: 'message_upsert', threadId: message.thread_id, messageId: message.id, message });
  }

  function emitActivity(activity) {
    publish({ type: 'activity_upsert', threadId: activity.thread_id, activity });
  }

  function emitQueue(threadId, queue) {
    publish({ type: 'queue_updated', threadId, queue });
  }

  function clearQueue(threadId) {
    if (queueManager.list(threadId).length) emitQueue(threadId, queueManager.clear(threadId));
  }

  function emitThreadReloaded({ thread, messages, activities }) {
    publish({
      type: 'thread_reloaded', threadId: thread.id, thread, messages, activities,
      pendingRequests: pendingRequests(thread.id), queue: queueManager.list(thread.id),
    });
  }

  function updateDelegation(run, status) {
    const activity = delegations.get(run.threadId);
    if (!activity) return;
    const summary = run.output.replace(/\s+/g, ' ').trim().slice(-280);
    const updated = store.upsertActivity({
      id: activity.id, status, detail: summary, payload: { ...activity.payload, summary },
    });
    emitActivity(updated);
    const parent = store.getThread(activity.thread_id);
    if (parent) emitThread(parent);
  }

  function updateRunStatus(run) {
    const status = pendingRequests(run.threadId).length ? 'waiting' : 'running';
    const thread = requireThread(run.threadId);
    if (status !== thread.status) {
      emitThread(store.updateThread(run.threadId, { status }));
      updateDelegation(run, status);
    }
  }

  function visibleThread(thread) {
    return !thread.parent_thread_id && !thread.archived;
  }

  function notify(thread, kind, body) {
    if (closed || !onNotify || !visibleThread(thread)) return;
    try {
      Promise.resolve(onNotify({ kind, threadId: thread.id, title: thread.title, body })).catch(() => {});
    } catch {
      // Desktop notifications can fail independently of the turn.
    }
  }

  function handleEvent(run, event) {
    if (run.controller.signal.aborted) return;
    if (Object.hasOwn(deltaFields, event.type) && typeof event.delta === 'string') {
      const field = deltaFields[event.type];
      const message = event.replace
        ? store.updateMessage(run.messageId, { [field]: event.delta })
        : store.appendMessageDelta(run.messageId, field, event.delta);
      if (run.streamReply || event.type !== 'assistant_delta') {
        publish({ ...event, threadId: run.threadId, messageId: run.messageId, message });
      }
      if (event.type === 'assistant_delta') {
        run.output = (run.output + event.delta).slice(-500);
        updateDelegation(run, requireThread(run.threadId).status);
      }
    } else if (event.type === 'activity') {
      const item = event.activity;
      const activity = store.upsertActivity({
        ...item, id: run.messageId + ':' + item.id, threadId: run.threadId, messageId: run.messageId,
      });
      if (activity.status === 'running') run.activities.add(activity.id);
      else run.activities.delete(activity.id);
      emitActivity(activity);
    }
  }

  function handleRequest(run, details) {
    if (run.controller.signal.aborted) return Promise.resolve({ decision: 'cancel' });
    if (details.kind === 'approval') {
      const mode = store.getThread(run.threadId)?.runtime_mode || 'full-access';
      const isFileChange = details.method === 'item/fileChange/requestApproval' ||
        ['edit', 'write', 'fileChange'].includes(details.payload?.toolCall?.kind);
      if (mode === 'full-access' || (mode === 'auto-accept-edits' && isFileChange)) {
        const fullAccess = mode === 'full-access';
        const preferred = fullAccess ? 'allow_always' : 'allow_once';
        const alternate = fullAccess ? 'allow_once' : 'allow_always';
        const options = details.options ?? [];
        const option = options.find(option => option.kind === preferred) ??
          options.find(option => option.kind === alternate) ??
          options.find(option => typeof option.kind === 'string' && !option.kind.startsWith('reject'));
        const optionId = option?.optionId;
        return Promise.resolve({
          decision: fullAccess ? 'acceptForSession' : 'accept',
          ...(optionId ? { optionId } : {}),
        });
      }
    }
    const request = { ...details, id: randomUUID(), threadId: run.threadId, messageId: run.messageId };
    const answer = Promise.withResolvers();
    const activity = store.upsertActivity({
      id: request.id, threadId: request.threadId, messageId: request.messageId,
      kind: request.kind, title: request.title, detail: request.reason || request.command || '',
      status: 'waiting', payload: request,
    });
    requests.set(request.id, { request, resolve: answer.resolve, run });
    updateRunStatus(run);
    emitActivity(activity);
    if (requests.has(request.id)) {
      const thread = requireThread(run.threadId);
      const interactive = request.kind === 'approval' || request.kind === 'question';
      if (interactive && visibleThread(thread)) {
        emitThread(store.updateThread(run.threadId, { unread: true }, { touch: false }));
      }
      publish({ type: 'request_pending', threadId: run.threadId, request });
      if (interactive) notify(thread, 'request_pending', request.title ||
        (request.kind === 'approval' ? '等待批准' : '等待回答'));
    }
    return answer.promise;
  }

  function settleRequest(requestId, response, cancelled = false) {
    const entry = requests.get(requestId);
    if (!entry) return false;
    if (response?.dismiss === true) {
      response = { decision: 'cancel' };
      cancelled = true;
    } else if (response?.answers && typeof response.answers === 'object') {
      const answers = Object.fromEntries(Object.entries(response.answers).map(([id, value]) => {
        if (typeof value === 'string') return [id, { answers: value ? [value] : [] }];
        if (Array.isArray(value)) return [id, { answers: value }];
        return [id, value];
      }));
      response = { ...response, answers };
    }
    const activity = store.upsertActivity({ id: requestId, status: cancelled ? 'cancelled' : 'completed' });
    requests.delete(requestId);
    entry.resolve(response);
    emitActivity(activity);
    publish({ type: 'request_resolved', requestId, threadId: entry.request.threadId, status: activity.status });
    if (!cancelled) updateRunStatus(entry.run);
    return true;
  }

  function cancelRequests(threadId) {
    for (const request of pendingRequests(threadId)) {
      settleRequest(request.id, { decision: 'cancel' }, true);
    }
  }

  async function runTurn(run, adapter, thread, cwd, userMessage, historyMessages, text) {
    let result;
    try {
      result = await adapter.startTurn({
        thread, cwd, text, attachments: userMessage.attachments, historyMessages, currentMessageId: userMessage.id,
        signal: run.controller.signal,
        onStart: ({ providerThreadId }) => {
          if (!run.controller.signal.aborted) emitThread(store.updateThread(thread.id, { providerThreadId }));
        },
        onEvent: event => handleEvent(run, event),
        onServerRequest: details => handleRequest(run, details),
      });
    } catch (error) {
      result = { status: 'failed', error: error.message };
    }

    run.finished = true;
    cancelRequests(run.threadId);
    const status = run.controller.signal.aborted ? 'cancelled' : result.status;
    const final = store.transaction(() => ({
      message: store.updateMessage(run.messageId, {
        status, errorText: status === 'failed' ? result.error || 'Provider turn failed' : null,
      }),
      thread: store.updateThread(run.threadId, {
        status: status === 'failed' ? 'failed' : 'idle',
        unread: status !== 'cancelled' && visibleThread(requireThread(run.threadId)) ? true : undefined,
      }),
      activities: [...run.activities].map(id => store.upsertActivity({ id, status })),
    }));
    for (const activity of final.activities) emitActivity(activity);
    updateDelegation(run, status);
    delegations.delete(run.threadId);
    emitMessage(final.message);
    emitThread(final.thread);
    publish({ type: 'turn_completed', threadId: run.threadId, messageId: run.messageId, status });
    if (status !== 'cancelled') {
      notify(final.thread, 'turn_completed', status === 'failed' ? result.error || '会话运行失败' : '会话已完成');
    }
    const threadId = run.threadId;
    const canDrain = status === 'completed' && !closed && !changingThreads.has(threadId) &&
      !deletingThreads.has(threadId) && !deletingProjects.has(thread.project_id);
    const next = canDrain ? queueManager.shift(threadId) : null;
    if (next?.item) emitQueue(threadId, next.queue);
    turns.delete(threadId);
    if (next?.item && !closed && !deletingThreads.has(threadId) && !deletingProjects.has(thread.project_id)) {
      enqueueTurn(requireThread(threadId), next.item.text, next.item.attachments);
    }
  }

  function validateMessage(text, attachments) {
    if (typeof text !== 'string' || !Array.isArray(attachments) || (!text.trim() && !attachments.length)) {
      throw new Error('Enter a message or attach a file');
    }
  }

  function sendTurn({ threadId, text = '', attachments = [], mode = 'auto' }) {
    const thread = availableThread(threadId);
    if (!turns.has(threadId) && !changingThreads.has(threadId) && typeof text === 'string') {
      const shortcut = /^\s*\/delegate(?:\s+([\s\S]+))?\s*$/.exec(text);
      if (shortcut) return spawnSubagent({ parentThreadId: threadId, prompt: shortcut[1] });
    }
    validateMessage(text, attachments);
    if (turns.has(threadId) || changingThreads.has(threadId)) {
      if (mode === 'steer') return steerTurn({ threadId, text, attachments });
      const { item, queue } = queueManager.enqueue(threadId, { text, attachments });
      emitQueue(threadId, queue);
      return { queued: true, item, queue };
    }
    return enqueueTurn(thread, text, attachments);
  }

  async function changeThread(threadId, change) {
    availableThread(threadId);
    if (changingThreads.has(threadId)) throw new Error('Thread is already being changed');
    changingThreads.add(threadId);
    try {
      return await change();
    } finally {
      changingThreads.delete(threadId);
    }
  }

  function steerTurn({ threadId, text, attachments }) {
    return changeThread(threadId, async () => {
      await stopTurns([threadId]);
      return enqueueTurn(availableThread(threadId), text, attachments);
    });
  }

  function cancelQueuedMessage({ threadId, itemId }) {
    availableThread(threadId);
    const result = queueManager.remove(threadId, itemId);
    emitQueue(threadId, result.queue);
    return result;
  }

  function steerQueuedMessage({ threadId, itemId }) {
    return changeThread(threadId, async () => {
      const { item, queue } = queueManager.promote(threadId, itemId);
      emitQueue(threadId, queue);
      if (!item) return { steered: false, queue };
      await stopTurns([threadId]);
      return enqueueTurn(availableThread(threadId), item.text, item.attachments);
    });
  }

  function enqueueTurn(thread, text, attachments) {
    const threadId = thread.id;
    checkAvailable(thread);
    if (turns.has(threadId)) throw new Error('Thread already has an active turn');
    validateMessage(text, attachments);
    if (!Object.hasOwn(adapters, thread.provider)) throw new Error('Unknown provider: ' + thread.provider);
    const messages = store.listMessages(threadId);
    const historyMessages = completedHistory(messages);
    const title = defaultTitles.has(thread.title.trim()) && text.trim() &&
      !messages.some(message => message.role === 'user' && message.content.trim()) ? firstMessageTitle(text) : '';
    const started = store.transaction(() => ({
      userMessage: store.createMessage({ threadId, role: 'user', content: text, attachments }),
      assistantMessage: store.createMessage({ threadId, role: 'assistant', status: 'streaming' }),
      thread: store.updateThread(threadId, title ? { status: 'running', title } : { status: 'running' }),
    }));
    startRun(started, historyMessages, thread.provider_thread_id ? text : replayPrompt(thread, historyMessages, text));
    emitMessage(started.userMessage);
    emitMessage(started.assistantMessage);
    emitThread(started.thread);
    return started;
  }

  function completedHistory(messages) {
    return messages.filter(message => message.status === 'completed' &&
      (message.role === 'user' || message.role === 'assistant'));
  }

  function startRun({ thread, userMessage, assistantMessage }, historyMessages, text = userMessage.content) {
    const cwd = resolveThreadCwd(thread);
    const adapter = adapters[thread.provider];
    const run = {
      threadId: thread.id, messageId: assistantMessage.id, controller: new AbortController(),
      output: '', activities: new Set(), finished: false, streamReply: settings.responseStreamingMode !== 'turn',
    };
    turns.set(thread.id, run);
    run.done = Promise.resolve().then(() => runTurn(run, adapter, thread, cwd, userMessage, historyMessages, text));
    void run.done.catch(error => process.emitWarning(error));
  }

  function editAndResend(input, preserveContent = false) {
    return changeThread(input.threadId, () => replayTurn(input, preserveContent));
  }

  async function replayTurn({ threadId, messageId, text }, preserveContent) {
    if (!preserveContent && (typeof text !== 'string' || !text.trim())) throw new Error('请输入消息内容');
    await stopTurns([threadId]);
    const thread = availableThread(threadId);
    if (!Object.hasOwn(adapters, thread.provider)) throw new Error('Unknown provider: ' + thread.provider);
    const original = store.listMessages(threadId).find(message => message.id === messageId && message.role === 'user');
    if (!original) throw new Error('未找到要重发的用户消息');
    const started = store.transaction(() => {
      const userMessage = preserveContent ? original : store.updateMessage(messageId, { content: text.trim() });
      const { messages, activities } = store.truncateThreadAfter(threadId, messageId);
      const assistantMessage = store.createMessage({ threadId, role: 'assistant', status: 'streaming' });
      return {
        userMessage, assistantMessage, activities, messages: [...messages, assistantMessage],
        thread: store.updateThread(threadId, { providerThreadId: null, status: 'running' }),
      };
    });
    const historyMessages = completedHistory(started.messages.slice(0, -2));
    const prompt = replayPrompt(thread, historyMessages, started.userMessage.content);
    startRun(started, historyMessages, prompt);
    clearQueue(threadId);
    emitThreadReloaded(started);
    return started;
  }

  async function regenerateTurn({ threadId }) {
    if (closed) throw new Error('Agent runtime is closed');
    requireThread(threadId);
    const lastUser = store.listMessages(threadId).findLast(message => message.role === 'user');
    if (!lastUser) throw new Error('没有可重新生成的消息');
    return editAndResend({ threadId, messageId: lastUser.id, text: lastUser.content }, true);
  }

  function interruptTurn(input) {
    const threadId = typeof input === 'string' ? input : input.threadId;
    const run = turns.get(threadId);
    if (!run || run.finished) return false;
    run.controller.abort();
    cancelRequests(threadId);
    updateDelegation(run, 'cancelled');
    return true;
  }

  function spawnSubagent({ parentThreadId, title, role = 'implementation', provider, model, reasoningEffort, prompt }) {
    if (closed) throw new Error('Agent runtime is closed');
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Enter a prompt for the subagent');
    const parent = requireThread(parentThreadId);
    checkAvailable(parent);
    const agentProvider = provider || parent.provider;
    if (!Object.hasOwn(adapters, agentProvider)) throw new Error('Unknown provider: ' + agentProvider);
    const child = store.transaction(() => {
      const thread = store.createThread({
        projectId: parent.project_id, parentThreadId, provider: agentProvider, role: role || 'implementation',
        title: title || prompt.trim().replace(/\s+/g, ' ').slice(0, 72),
        model: model || (agentProvider === parent.provider ? parent.model : capabilities[agentProvider].models[0]?.id),
        reasoningEffort: reasoningEffort || parent.reasoning_effort,
        runtimeMode: parent.runtime_mode, interactionMode: parent.interaction_mode,
      });
      const activity = store.upsertActivity({
        threadId: parentThreadId, kind: 'subagent', title: thread.title,
        payload: { childThreadId: thread.id, role: thread.role, provider: thread.provider, model: thread.model, summary: '' },
      });
      return { thread, activity };
    });
    delegations.set(child.thread.id, child.activity);
    emitActivity(child.activity);
    emitThread(parent);
    const started = enqueueTurn(child.thread, prompt, []);
    return { thread: started.thread, childThreadId: child.thread.id, activity: child.activity };
  }

  function createProject({ name, cwd }) {
    if (typeof cwd !== 'string' || !cwd.trim()) throw new Error('A project folder is required');
    const directory = path.resolve(cwd);
    const samePath = candidate => process.platform === 'win32'
      ? candidate.toLowerCase() === directory.toLowerCase() : candidate === directory;
    return store.listProjects().find(project => samePath(path.resolve(project.cwd))) ||
      store.createProject({ name: name?.trim() || path.basename(directory) || 'Workspace', cwd: directory });
  }

  async function importChatGptJson({ projectId, rawText } = {}) {
    if (closed) throw new Error('Agent runtime is closed');
    const { conversations, skippedCount } = parseChatGptConversations(rawText);
    let projects = store.listProjects();
    let t3Project;
    if (projectId && !projects.some(project => project.id === projectId) && backendEngine !== 'local') {
      const snapshot = await getBootstrap();
      if (closed) throw new Error('Agent runtime is closed');
      t3Project = snapshot.projects.find(project => project.id === projectId);
      projects = store.listProjects();
    }
    const { targetProject, threads } = store.transaction(() => {
      const targetProject = projects.find(project => project.id === projectId)
        || (t3Project && createProject({ cwd: t3Project.cwd, name: t3Project.name }))
        || projects[0] || createProject({ cwd: defaultCwd });
      if (deletingProjects.has(targetProject.id)) throw new Error('Project is being deleted');
      const threads = conversations.map(({ title, messages }) => {
        const thread = store.createThread({ projectId: targetProject.id, provider: 'openai', title });
        for (const message of messages) store.createMessage({ ...message, threadId: thread.id });
        return thread;
      });
      return { targetProject, threads };
    });
    const target = backendEngine === 'local' ? 'local' : 'local-archive';
    if (target === 'local') {
      for (const thread of threads) emitThread(thread);
    }
    return { ok: true, importedCount: threads.length, skippedCount, target, projectId: targetProject.id };
  }

  function createThread(input) {
    const { branch, worktreePath, worktree_path, ...fields } = input;
    return insertThread(fields);
  }

  function insertThread(input) {
    if (deletingProjects.has(input.projectId)) throw new Error('Project is being deleted');
    const provider = input.provider || 'codex';
    if (!Object.hasOwn(adapters, provider)) throw new Error('Unknown provider: ' + provider);
    const thread = store.createThread({
      ...input, provider, runtimeMode: input.runtimeMode ?? settings.defaultRuntimeMode,
      title: input.title?.trim() || 'New thread',
    });
    emitThread(thread);
    return thread;
  }

  function updateThread(threadId, patch) {
    const existing = requireThread(threadId);
    const allowed = {};
    for (const [key, column] of Object.entries({
      title: 'title', provider: 'provider', model: 'model', reasoningEffort: 'reasoning_effort',
      serviceTier: 'service_tier',
      interactionMode: 'interaction_mode', runtimeMode: 'runtime_mode',
    })) {
      const value = patch[key] ?? patch[column];
      if (value !== undefined) allowed[key] = value;
    }
    for (const flag of ['pinned', 'archived', 'unread', 'settled']) {
      if (Object.hasOwn(patch, flag)) allowed[flag] = Boolean(patch[flag]);
    }
    if (allowed.provider && allowed.provider !== existing.provider) {
      if (!Object.hasOwn(adapters, allowed.provider)) throw new Error('Unknown provider: ' + allowed.provider);
      if (turns.has(threadId)) throw new Error('Cannot change provider during an active turn');
      allowed.providerThreadId = null;
    }
    const updated = store.updateThread(threadId, allowed);
    emitThread(updated);
    return updated;
  }

  function forkThread({ threadId, upToMessageId }) {
    availableThread(threadId);
    const result = store.forkThread(threadId, upToMessageId);
    emitThread(result.thread);
    return result;
  }

  function resetThreadHistory(threadId, reset) {
    return changeThread(threadId, async () => {
      await stopTurns([threadId]);
      availableThread(threadId);
      const result = reset();
      for (const [childId, activity] of delegations) {
        if (activity.thread_id === threadId) delegations.delete(childId);
      }
      clearQueue(threadId);
      emitThreadReloaded(result);
      return result;
    });
  }

  async function clearThread({ threadId }) {
    const { thread } = await resetThreadHistory(threadId, () => ({
      thread: store.clearThreadMessages(threadId), messages: [], activities: [],
    }));
    return { thread };
  }

  function compactThread({ threadId }) {
    return resetThreadHistory(threadId, () => {
      const summary = summarizeThread(store.listMessages(threadId), store.listActivities(threadId));
      return store.compactThread(threadId, summary);
    });
  }

  function searchProjectFiles({ projectId, threadId, query, limit }) {
    return listProjectFiles(projectContext({ projectId, threadId }).cwd, query, limit);
  }

  function withWorktreeOperation(projectId, operation) {
    const pending = operation().finally(() => worktreeOperations.delete(pending));
    worktreeOperations.set(pending, projectId);
    return pending;
  }

  async function createWorktreeThread({ projectId, title, branchName, baseRef, provider, model, reasoningEffort }) {
    if (closed) throw new Error('Agent runtime is closed');
    if (deletingProjects.has(projectId)) throw new Error('Project is being deleted');
    const project = requireProject(projectId);
    if (!Object.hasOwn(adapters, provider || 'codex')) throw new Error('Unknown provider: ' + provider);
    return withWorktreeOperation(projectId, async () => {
      const worktree = await gitService.createWorktree(project.cwd, {
        branchName, baseRef, worktreesRoot, branchNamePrefix: settings.branchNamePrefix,
        startFromOrigin: settings.newWorktreesStartFromOrigin,
      });
      try {
        if (closed) throw new Error('Agent runtime is closed');
        const thread = insertThread({ projectId, title, provider, model, reasoningEffort, ...worktree });
        return { thread, ...worktree };
      } catch (error) {
        try {
          await gitService.removeWorktree(project.cwd, worktree.worktreePath, { worktreesRoot });
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], 'Could not finish creating the worktree thread');
        }
        throw error;
      }
    });
  }

  async function removeWorktree({ threadId, force }) {
    const thread = availableThread(threadId);
    if (!thread.worktree_path) return thread;
    return withWorktreeOperation(thread.project_id, () => changeThread(threadId, async () => {
      removingWorktrees.add(threadId);
      try {
        await stopTurns([threadId]);
        const project = requireProject(thread.project_id);
        const runs = scriptRunner.list(project.id).filter(run =>
          run.status === 'running' && run.cwd === thread.worktree_path);
        await Promise.all(runs.map(run => scriptRunner.stop(run.id)));
        await gitService.removeWorktree(project.cwd, thread.worktree_path, { worktreesRoot, force });
        const updated = store.updateThread(threadId, { worktreePath: null, branch: null, providerThreadId: null });
        emitThread(updated);
        return updated;
      } finally {
        removingWorktrees.delete(threadId);
      }
    }));
  }

  function saveDraft({ threadId, text }) {
    availableThread(threadId);
    if (typeof text !== 'string') throw new TypeError('Draft text must be a string');
    return store.updateThread(threadId, { draftText: text }, { touch: false });
  }

  function listStashes(projectId) {
    requireProject(projectId);
    return store.listStashes(projectId);
  }

  function saveStash({ projectId, title, text }) {
    requireProject(projectId);
    if (typeof text !== 'string' || !text.trim()) throw new Error('Stash text is required');
    if (title != null && typeof title !== 'string') throw new TypeError('Stash title must be a string');
    const name = title?.trim() || text.trim().split(/\r?\n/, 1)[0];
    return store.createStash({ projectId, title: name.slice(0, 120), text });
  }

  function updateProjectScripts({ projectId, scripts }) {
    requireProject(projectId);
    if (!Array.isArray(scripts) || scripts.length > 12) throw new Error('Expected up to 12 project scripts');
    const readString = (value, field, max, optional = false) => {
      if (optional && value == null) return '';
      if (typeof value !== 'string' || value.length > max || value.includes('\0') || (!optional && !value.trim())) {
        throw new Error('Invalid script ' + field);
      }
      return value.trim();
    };
    const ids = new Set();
    const cleaned = scripts.map(script => {
      if (!script || typeof script !== 'object' || Array.isArray(script)) throw new Error('Invalid project script');
      const id = readString(script.id, 'id', 120);
      if (ids.has(id)) throw new Error('Duplicate script id');
      ids.add(id);
      return {
        id,
        name: readString(script.name, 'name', 120),
        command: readString(script.command, 'command', 8_000),
        previewUrl: readString(script.previewUrl, 'preview URL', 2_048, true),
      };
    });
    return store.updateProjectScripts(projectId, cleaned);
  }

  function runProjectScript({ projectId, scriptId, threadId }) {
    const { project, thread, cwd } = projectContext({ projectId, threadId });
    if (deletingProjects.has(project.id) || (thread && removingWorktrees.has(thread.id))) {
      throw new Error('Script working directory is being removed');
    }
    const script = project.scripts.find(item => item.id === scriptId);
    if (!script) throw new Error('Project script not found: ' + scriptId);
    return scriptRunner.start({ ...script, projectId: project.id, scriptId, cwd });
  }

  async function openProjectFile({ projectId, threadId, filePath, reveal = false }, fileShell = shell) {
    const resolved = resolveSafeProjectFile(projectContext({ projectId, threadId }).cwd, filePath);
    const revealed = Boolean(reveal || resolved.forceReveal);
    if (fileShell) {
      if (revealed) {
        fileShell.showItemInFolder(resolved.path);
      } else {
        const error = await fileShell.openPath(resolved.path);
        if (typeof error === 'string' && error) throw new Error(error);
      }
    }
    return { ok: true, path: resolved.path, relPath: resolved.relPath, revealed };
  }

  function updateSettings(patch) {
    if (Object.hasOwn(patch, 'defaultRuntimeMode') && !runtimeModes.has(patch.defaultRuntimeMode)) {
      throw new Error('运行权限模式无效');
    }
    if (Object.hasOwn(patch, 'branchNamePrefix') &&
        (typeof patch.branchNamePrefix !== 'string' ||
         !/^(?:[A-Za-z0-9_][A-Za-z0-9._/-]{0,119})?$/.test(patch.branchNamePrefix))) {
      throw new Error('分支名前缀无效');
    }
    if (Object.hasOwn(patch, 'newWorktreesStartFromOrigin') && typeof patch.newWorktreesStartFromOrigin !== 'boolean') {
      throw new Error('Worktree 起点设置无效');
    }
    if (Object.hasOwn(patch, 'responseStreamingMode') && !['paragraph', 'turn'].includes(patch.responseStreamingMode)) {
      throw new Error('响应输出模式无效');
    }
    settings = store.updateSettings(patch);
    const savedSettings = settings;
    const nextEngine = resolveEngine();
    void refreshLocalCapabilities();
    if (nextEngine === backendEngine) return savedSettings;
    const previous = t3Bridge;
    backendEngine = nextEngine;
    t3Bridge = undefined;
    backendTransition = Promise.allSettled([backendTransition, disposeT3Bridge(previous), localTerminals.closeAll()]);
    const transition = backendTransition;
    return transition.then(async () => {
      const entry = await ensureT3Bridge(nextEngine);
      if (!closed && transition === backendTransition) {
        emit({ type: 'backend_changed', backendEngine: nextEngine, t3Status: entry?.status ?? null });
      }
      return savedSettings;
    });
  }

  function descendants(threadId, threads) {
    const ids = [threadId];
    for (const thread of threads) {
      if (thread.parent_thread_id === threadId) ids.push(...descendants(thread.id, threads));
    }
    return ids;
  }

  async function stopTurns(ids) {
    const running = ids.map(id => turns.get(id)).filter(Boolean);
    for (const run of running) interruptTurn(run.threadId);
    await Promise.all(running.map(run => run.done));
  }

  async function deleteProject(projectId) {
    if (deletingProjects.has(projectId)) return false;
    deletingProjects.add(projectId);
    try {
      await Promise.allSettled([...worktreeOperations].filter(([, id]) => id === projectId).map(([pending]) => pending));
      const ids = store.listThreads(projectId).map(thread => thread.id);
      for (const id of ids) clearQueue(id);
      await stopTurns(ids);
      return store.deleteProject(projectId);
    } finally {
      deletingProjects.delete(projectId);
    }
  }

  async function deleteThread(threadId) {
    if (deletingThreads.has(threadId)) return false;
    const ids = descendants(threadId, store.listThreads());
    if (ids.some(id => deletingThreads.has(id) || removingWorktrees.has(id))) return false;
    for (const id of ids) deletingThreads.add(id);
    try {
      for (const id of ids) clearQueue(id);
      await stopTurns(ids);
      return store.transaction(() => {
        const parent = store.getThread(threadId)?.parent_thread_id;
        if (parent) store.deleteActivityForChild(parent, threadId);
        for (const id of ids.slice(1)) store.deleteThread(id);
        return store.deleteThread(threadId);
      });
    } finally {
      for (const id of ids) deletingThreads.delete(id);
    }
  }

  function close() {
    if (closing) return closing;
    closed = true;
    probing?.abort();
    closing = Promise.allSettled([
      stopTurns([...turns.keys()]), scriptRunner.dispose(),
      disposeT3Bridge(t3Bridge), localTerminals.closeAll(), backendTransition, ...worktreeOperations.keys(),
    ]).then(async ([turnsStopped, scriptsStopped, bridgeStopped, terminalsStopped]) => {
      await Promise.all([adapters?.codex?.dispose?.(), adapters?.acp?.dispose?.()]);
      store.close();
      if (turnsStopped.status === 'rejected') throw turnsStopped.reason;
      if (scriptsStopped.status === 'rejected') throw scriptsStopped.reason;
      if (bridgeStopped.status === 'rejected') throw bridgeStopped.reason;
      if (terminalsStopped.status === 'rejected') throw terminalsStopped.reason;
    });
    return closing;
  }

  async function getAttachmentPreview({ id, path: filePath, mimeType } = {}) {
    const unavailable = { ok: false };
    const declaredMime = typeof mimeType === 'string' ? mimeType.trim().toLowerCase() : '';
    if (declaredMime && declaredMime !== 'application/octet-stream' && !previewImageMimes.has(declaredMime)) return unavailable;
    const directory = path.resolve(userDataPath, 'studio-attachments');
    const inside = (root, candidate) => {
      const relative = path.relative(root, candidate);
      return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
    };
    try {
      const root = await fs.promises.realpath(directory);
      if (path.relative(path.join(await fs.promises.realpath(userDataPath), 'studio-attachments'), root)) return unavailable;
      let candidate;
      if (typeof filePath === 'string' && filePath) {
        candidate = path.resolve(filePath);
        if (!inside(directory, candidate)) return unavailable;
      } else {
        if (typeof id !== 'string' || !/^[a-z0-9_.-]{1,256}$(?![\s\S])/i.test(id) || id === '.' || id === '..') return unavailable;
        const entries = await fs.promises.readdir(root, { withFileTypes: true });
        const entry = entries.find(item => item.isFile() && item.name.startsWith(id + '-'));
        if (!entry) return unavailable;
        candidate = path.join(root, entry.name);
      }
      const resolved = await fs.promises.realpath(candidate);
      if (!inside(root, resolved)) return unavailable;
      const maxBytes = 8 * 1024 * 1024;
      const stats = await fs.promises.stat(resolved);
      if (!stats.isFile() || stats.size <= 0 || stats.size > maxBytes) return unavailable;
      const file = await fs.promises.open(resolved, 'r');
      try {
        const { buffer, bytesRead } = await file.read(Buffer.alloc(stats.size + 1), 0, stats.size + 1, 0);
        if (bytesRead !== stats.size) return unavailable;
        const bytes = buffer.subarray(0, bytesRead);
        const type = attachmentMime(declaredMime, bytes, resolved);
        if (!previewImageMimes.has(type) || /\.svgz?$/i.test(resolved)) return unavailable;
        return { ok: true, dataUrl: 'data:' + type + ';base64,' + bytes.toString('base64') };
      } finally {
        await file.close();
      }
    } catch {
      return unavailable;
    }
  }

  void refreshLocalCapabilities();
  const operations = {
    getCapabilities, readThread, createProject, deleteProject, createThread, updateThread, deleteThread,
    sendTurn, editAndResend, regenerateTurn, interruptTurn, respondRequest: settleRequest, spawnSubagent, getAttachmentPreview,
    cancelQueuedMessage, steerQueuedMessage, forkThread, clearThread, compactThread, searchProjectFiles, openProjectFile,
    readProjectFile: input => readSafeProjectFile(projectContext(input).cwd, input.filePath),
    listOpenInTargets,
    openProjectIn: (input, fileShell = shell) => openProjectIn(projectContext(input).cwd, input.target, fileShell),
    getGitInfo: input => gitService.getGitInfo(projectContext(input).cwd),
    getGitDiff: input => gitService.getGitDiff(projectContext(input).cwd),
    createWorktreeThread, removeWorktree, saveDraft, listStashes, saveStash, deleteStash: store.deleteStash,
    updateProjectScripts, runProjectScript, stopProjectScript: ({ runId }) => scriptRunner.stop(runId),
    listScriptRuns: projectId => scriptRunner.list(projectId),
    terminalAttach: localTerminals.attach, terminalWrite: localTerminals.write, terminalResize: localTerminals.resize,
    terminalClear: localTerminals.clear, terminalClose: localTerminals.close,
    listPullRequests: () => ({ ok: true, pullRequests: [], unavailableReason: t3Required }),
    listIssues: () => ({ ok: true, issues: [], unavailableReason: t3Required }),
    readIssue: requireT3, commentOnIssue: requireT3, setIssueState: requireT3, runGitAction: requireT3,
    listScheduledTasks: () => ({ ok: true, tasks: [], unavailableReason: t3Required }),
    upsertScheduledTask: requireT3, setScheduledTaskEnabled: requireT3, deleteScheduledTask: requireT3,
    runScheduledTaskNow: requireT3,
    getT3Settings: () => ({ ok: true, settings: null, providers: [], unavailableReason: t3Required }),
    updateT3Settings: () => { throw new Error('需连接 T3 Code Server 后才能修改 T3 服务设置'); },
    scanAgentSessions: () => ({ ok: true, candidates: [], unavailableReason: t3Required }),
    importAgentSession: requireT3ForHistoryImport,
    listAcpSessions: () => ({ ok: true, sessions: [], unavailableReason: t3Required }),
    importAcpSession: requireT3ForHistoryImport,
    cancelSubagent: childThreadId => interruptTurn(childThreadId),
  };
  for (const [name, localOperation] of Object.entries(operations)) {
    operations[name] = (...args) => {
      if (closed) throw new Error('Agent runtime is closed');
      if (backendEngine === 'local' || (t3Bridge?.status && !t3Bridge.pending && !t3Bridge.activated)) {
        return localOperation(...args);
      }
      const mode = backendEngine;
      return Promise.resolve(ensureT3Bridge(mode)).then(entry => {
        if (closed || mode !== backendEngine || entry !== t3Bridge) throw new Error('Agent backend changed');
        if (!entry?.activated) return localOperation(...args);
        if (name === 'getAttachmentPreview') {
          return Promise.resolve().then(() => entry.bridge[name](...args)).catch(() => null)
            .then(result => result?.ok ? result : localOperation(...args));
        }
        return entry.bridge[name](...args);
      });
    };
  }
  return {
    ...operations, getBootstrap, importChatGptJson,
    updateSettings, refreshCapabilities, saveAttachment: store.saveAttachment, close, dispose: close,
    fetchOpenAiModels: input => adapters.openai.fetchModels(input),
    launchAcpLogin: () => adapters.acp.launchAcpLogin(),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function registerAgentIpc({ ipcMain, dialog, shell, runtime, getMainWindow, isTrustedSender }) {
  function showDialog(options) {
    const win = getMainWindow?.();
    return win && !win.isDestroyed()
      ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options);
  }

  const workspaceHandlers = {
    'file-read': input => runtime.readProjectFile(input),
    'open-in-targets': () => runtime.listOpenInTargets(),
    'project-open-in': input => runtime.openProjectIn(input, shell),
    'git-info': input => runtime.getGitInfo(input),
    'git-diff': input => runtime.getGitDiff(input),
    'worktree-thread-create': input => runtime.createWorktreeThread(input),
    'worktree-remove': input => runtime.removeWorktree(input),
    'draft-save': input => runtime.saveDraft(input),
    'stash-list': projectId => runtime.listStashes(projectId),
    'stash-save': input => runtime.saveStash(input),
    'stash-delete': stashId => runtime.deleteStash(stashId),
    'project-scripts-update': input => runtime.updateProjectScripts(input),
    'script-run': input => runtime.runProjectScript(input),
    'script-stop': input => runtime.stopProjectScript(input),
    'script-runs-list': projectId => runtime.listScriptRuns(projectId),
    'terminal-attach': input => runtime.terminalAttach(input),
    'terminal-write': input => runtime.terminalWrite(input),
    'terminal-resize': input => runtime.terminalResize(input),
    'terminal-clear': input => runtime.terminalClear(input),
    'terminal-close': input => runtime.terminalClose(input),
    'pr-list': input => runtime.listPullRequests(input),
    'issues-list': input => runtime.listIssues(input),
    'issue-detail': input => runtime.readIssue(input),
    'issue-comment': input => runtime.commentOnIssue(input),
    'issue-set-state': input => runtime.setIssueState(input),
    'git-stacked-action': input => runtime.runGitAction(input),
    'scheduled-tasks-list': () => runtime.listScheduledTasks(),
    'scheduled-task-upsert': input => runtime.upsertScheduledTask(input),
    'scheduled-task-set-enabled': input => runtime.setScheduledTaskEnabled(input),
    'scheduled-task-delete': input => runtime.deleteScheduledTask(input),
    'scheduled-task-run-now': input => runtime.runScheduledTaskNow(input),
    't3-settings-get': () => runtime.getT3Settings(),
    't3-settings-update': patch => runtime.updateT3Settings(patch),
    'attachment-preview': input => runtime.getAttachmentPreview(input),
    'history-scan-agent': () => runtime.scanAgentSessions(),
    'history-import-agent': input => runtime.importAgentSession(input),
    'history-list-acp': input => runtime.listAcpSessions(input),
    'history-import-acp': input => runtime.importAcpSession(input),
    'history-import-chatgpt': async input => {
      const { canceled, filePaths } = await showDialog({
        properties: ['openFile'], filters: [{ name: 'ChatGPT Export JSON', extensions: ['json'] }],
      });
      if (canceled || !filePaths.length) return null;
      const projectId = typeof input?.projectId === 'string' ? input.projectId : undefined;
      const rawText = await readChatGptFile(filePaths[0]);
      return runtime.importChatGptJson({ projectId, rawText });
    },
  };
  const handlers = {
    ...workspaceHandlers,
    bootstrap: () => runtime.getBootstrap(),
    'project-pick-folder': async () => {
      const { canceled, filePaths } = await showDialog({ properties: ['openDirectory'] });
      return canceled || !filePaths.length ? null : runtime.createProject({ cwd: filePaths[0] });
    },
    'project-create': input => runtime.createProject(input),
    'project-delete': projectId => runtime.deleteProject(projectId),
    'thread-create': input => runtime.createThread(input),
    'thread-read': threadId => runtime.readThread(threadId),
    'thread-update': ({ threadId, patch }) => runtime.updateThread(threadId, patch),
    'thread-delete': threadId => runtime.deleteThread(threadId),
    'turn-send': input => runtime.sendTurn(input),
    'message-edit-resend': input => runtime.editAndResend(input),
    'turn-regenerate': ({ threadId }) => runtime.regenerateTurn({ threadId }),
    'turn-interrupt': ({ threadId }) => runtime.interruptTurn(threadId),
    'request-respond': ({ requestId, response }) => runtime.respondRequest(requestId, response),
    'subagent-spawn': input => runtime.spawnSubagent(input),
    'subagent-cancel': ({ threadId }) => runtime.cancelSubagent(threadId),
    'settings-update': patch => runtime.updateSettings(patch),
    'capabilities-refresh': () => runtime.refreshCapabilities(),
    'openai-fetch-models': input => runtime.fetchOpenAiModels(input),
    'acp-login': () => runtime.launchAcpLogin(),
    'attachment-pick': async () => {
      const { canceled, filePaths } = await showDialog({ properties: ['openFile', 'multiSelections'] });
      return canceled ? [] : filePaths.map(sourcePath => runtime.saveAttachment({ sourcePath }));
    },
    'attachment-save': input => runtime.saveAttachment({
      name: input?.name,
      mimeType: input?.mimeType,
      dataBase64: input?.dataBase64,
    }),
    'queue-cancel': input => runtime.cancelQueuedMessage(input),
    'queue-steer': input => runtime.steerQueuedMessage(input),
    'thread-fork': input => runtime.forkThread(input),
    'thread-clear': ({ threadId }) => runtime.clearThread({ threadId }),
    'thread-compact': ({ threadId }) => runtime.compactThread({ threadId }),
    'files-search': input => runtime.searchProjectFiles(input),
    'file-open': input => runtime.openProjectFile(input, shell),
  };

  for (const [name, handler] of Object.entries(handlers)) {
    ipcMain.handle('studio-agent:' + name, (event, input) => {
      if ((isTrustedSender || Object.hasOwn(workspaceHandlers, name)) && !isTrustedSender?.(event)) {
        throw new Error('Unauthorized studio-agent IPC sender');
      }
      return handler(input);
    });
  }
  const unsubscribe = runtime.subscribe(payload => {
    const win = getMainWindow?.();
    if (win && !win.isDestroyed()) win.webContents.send('studio-agent:event', payload);
  });
  return () => {
    unsubscribe();
    for (const name of Object.keys(handlers)) ipcMain.removeHandler('studio-agent:' + name);
  };
}

module.exports = { createAgentRuntime, registerAgentIpc, parseChatGptConversations };
