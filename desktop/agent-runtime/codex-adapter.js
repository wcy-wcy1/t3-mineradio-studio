'use strict';

const { createIdleClientPool, createJsonRpcStdio, findCommand, resolveProxyEnv } = require('./jsonrpc-stdio');

const efforts = ['low', 'medium', 'high', 'xhigh'];
const fallbackModels = [
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', reasoningEfforts: efforts },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', reasoningEfforts: efforts },
];

const deltaTypes = {
  'item/agentMessage/delta': 'assistant_delta',
  'item/reasoning/summaryTextDelta': 'reasoning_delta',
  'item/reasoning/textDelta': 'reasoning_delta',
  'item/plan/delta': 'plan_delta',
};

const activityTypes = {
  'item/commandExecution/outputDelta': ['commandExecution', 'Command output'],
  'item/fileChange/outputDelta': ['fileChange', 'File change'],
  'item/fileChange/patchUpdated': ['fileChange', 'File change'],
  'item/mcpToolCall/progress': ['mcpToolCall', 'Tool progress'],
};

const itemTitles = {
  commandExecution: 'Command execution', fileChange: 'File change', mcpToolCall: 'MCP tool call',
  dynamicToolCall: 'Tool call', webSearch: 'Web search', imageView: 'Image view',
  imageGeneration: 'Image generation', collabAgentToolCall: 'Agent tool call',
  enteredReviewMode: 'Review started', exitedReviewMode: 'Review finished',
  contextCompaction: 'Context compacted', hookPrompt: 'Hook prompt',
  userMessage: 'User message', agentMessage: 'Assistant message', plan: 'Plan', reasoning: 'Reasoning',
};

const ignoredItems = new Set(['userMessage', 'agentMessage', 'reasoning', 'plan']);

function createActivity(items, method, params) {
  const item = params.item;
  if (item && ignoredItems.has(item.type)) return;
  const id = item?.id ?? params.itemId;
  if (!id) return;
  const [kind, label] = item
    ? [item.type, itemTitles[item.type] || item.type]
    : activityTypes[method];
  const previous = items.get(id);
  const title = item?.command || item?.query || item?.tool || previous?.title || label;
  const output = item?.aggregatedOutput ?? (params.delta !== undefined
    ? (previous?.detail || '') + params.delta
    : params.message);
  const files = (item?.changes || params.changes)?.map(change => change.path).join('\n');
  const status = item?.status === 'declined' ? 'cancelled'
    : item?.status === 'failed' ? 'failed'
      : method === 'item/completed' ? 'completed' : previous?.status || 'running';
  const activity = {
    id, kind, title, status,
    detail: output ?? files ?? previous?.detail ?? '',
    payload: { ...previous?.payload, ...(item || params) },
  };
  items.set(id, activity);
  return activity;
}

function normalizeDecision(response) {
  const decision = typeof response === 'string' ? response : response?.decision;
  return ['accept', 'acceptForSession', 'decline', 'cancel'].includes(decision) ? decision : 'cancel';
}

async function serverRequest(method, params, onServerRequest) {
  if (method === 'item/tool/requestUserInput') {
    const response = await onServerRequest?.({
      kind: 'question', method, title: 'User input', questions: params.questions || [],
      itemId: params.itemId, payload: params,
    });
    return { answers: response?.answers ?? {} };
  }
  const titles = {
    'item/commandExecution/requestApproval': 'Approve command execution',
    'item/fileChange/requestApproval': 'Approve file changes',
    'item/permissions/requestApproval': 'Approve permissions',
  };
  if (Object.hasOwn(titles, method)) {
    const response = await onServerRequest?.({
      kind: 'approval', method, title: titles[method], itemId: params.itemId,
      command: params.command, cwd: params.cwd, reason: params.reason, grantRoot: params.grantRoot,
      files: params.files ?? params.changes, permissions: params.permissions, payload: params,
    });
    const decision = normalizeDecision(response);
    if (method === 'item/permissions/requestApproval') {
      // The app-server permission response requires a grant object and scope.
      const accepted = decision === 'accept' || decision === 'acceptForSession';
      return {
        permissions: response?.permissions ?? (accepted ? params.permissions : {}) ?? {},
        scope: response?.scope ?? (decision === 'acceptForSession' ? 'session' : 'turn'),
      };
    }
    return { decision };
  }
  throw Object.assign(new Error('Unsupported Codex request: ' + method), { code: -32601 });
}

function startParams(thread, cwd) {
  const hasFullAccess = thread.runtime_mode === 'full-access';
  return {
    cwd,
    model: thread.model,
    approvalPolicy: hasFullAccess ? 'never' : 'on-request',
    sandbox: hasFullAccess ? 'danger-full-access' : 'workspace-write',
  };
}

function turnInput(thread, text, attachments) {
  const parts = [];
  if (thread.interaction_mode === 'plan') {
    parts.push('[Plan Mode]\nProduce a structured plan before editing files. Wait for explicit approval to edit.');
  }
  if (text) parts.push(text);
  const images = [];
  for (const attachment of attachments) {
    if (attachment.isImage || /^image\//i.test(attachment.mimeType || '')) {
      images.push({ type: 'localImage', path: attachment.path });
    } else {
      parts.push('[Attached file: ' + attachment.path + ']');
    }
  }
  return [{ type: 'text', text: parts.join('\n\n') }, ...images];
}

function createCodexAdapter({ settings = {}, spawnSpec } = {}) {
  const pool = createIdleClientPool();
  let launchSpec;
  function spec() {
    return launchSpec ??= (async () => {
      if (spawnSpec) return spawnSpec;
      const configured = settings.codexPath;
      const command = configured && /[\\/]/.test(configured)
        ? configured : (await findCommand(configured || 'codex')) || configured || 'codex';
      return { command, args: ['app-server'] };
    })();
  }

  async function initialize(client) {
    await client.request('initialize', {
      clientInfo: { name: 'mineradio-studio', version: '2.2.0' },
      capabilities: { experimentalApi: true },
    }, 10_000);
    client.notify('initialized', {});
  }

  async function models(client) {
    const result = [];
    let cursor = null;
    do {
      const page = await client.request('model/list', cursor ? { cursor } : {}, 5_000);
      for (const model of page.data || []) {
        if (model.hidden) continue;
        result.push({
          id: model.id || model.model,
          label: model.displayName || model.label || model.id || model.model,
          reasoningEfforts: model.supportedReasoningEfforts?.length
            ? model.supportedReasoningEfforts.map(option => option.reasoningEffort ?? option)
            : efforts,
        });
      }
      if (cursor === page.nextCursor) break;
      cursor = page.nextCursor;
    } while (cursor);
    return result.length ? result : fallbackModels;
  }

  async function probe({ signal } = {}) {
    let command;
    let client;
    const cancel = () => client?.dispose();
    try {
      const launch = await spec();
      const env = await resolveProxyEnv(process.env, launch.env, { skipSystemLookup: Boolean(spawnSpec) });
      signal?.throwIfAborted();
      command = launch.command;
      client = createJsonRpcStdio({ ...launch, env, replaceEnv: true });
      signal?.addEventListener('abort', cancel, { once: true });
      await initialize(client);
      return { available: true, command, models: mergeCustomModels(
        await models(client).catch(() => fallbackModels), settings.codexCustomModels), error: null };
    } catch (error) {
      return { available: false, command: command ?? null, models: mergeCustomModels(
        fallbackModels, settings.codexCustomModels), error: error.message };
    } finally {
      signal?.removeEventListener('abort', cancel);
      client?.dispose();
    }
  }

  async function ensureThread(thread, cwd, client) {
    if (!client) {
      const connection = createJsonRpcStdio(await spec());
      try {
        await initialize(connection);
        return await ensureThread(thread, cwd, connection);
      } finally {
        connection.dispose();
      }
    }
    const params = startParams(thread, cwd);
    if (thread.provider_thread_id) {
      try {
        const result = await client.request('thread/resume', { ...params, threadId: thread.provider_thread_id });
        return result.thread.id;
      } catch (error) {
        if (!client.isAlive()) throw error;
      }
    }
    const result = await client.request('thread/start', params);
    return result.thread.id;
  }

  const active = new Map();

  function interruptTurn({ providerThreadId, turnId }, client = active.get(providerThreadId)) {
    return client?.request('turn/interrupt', { threadId: providerThreadId, turnId }, 3_000);
  }

  async function startTurn({
    thread, cwd, text, attachments = [], onEvent, onServerRequest, onStart, signal,
  }) {
    const launch = await spec();
    const env = await resolveProxyEnv(process.env, launch.env, { skipSystemLookup: Boolean(spawnSpec) });
    signal?.throwIfAborted();
    const lease = pool.lease(launch, env);
    const { client } = lease;
    const completedTurns = lease.completedTurns ??= new Set();
    const items = new Map();
    const completed = Promise.withResolvers();
    let providerThreadId;
    let turnId;
    let sentTurn = false;
    let interruptSent = false;
    let cancelTimer;
    let retrying = false;
    let outcome;

    function cancel() {
      if (!sentTurn) {
        client.dispose();
        return;
      }
      cancelTimer ??= setTimeout(() => client.dispose(), 3_500);
      if (!turnId || interruptSent) return;
      interruptSent = true;
      void Promise.resolve(interruptTurn({ providerThreadId, turnId }, client)).catch(() => client.dispose());
    }

    const stopClose = client.onClose(error => completed.resolve({ status: 'failed', error: error.message }));
    signal?.addEventListener('abort', cancel, { once: true });
    const stopReq = client.onRequest((method, params) => serverRequest(method, params, onServerRequest));
    const stopNotif = client.onNotification((method, params = {}) => {
      if (!sentTurn || (params.threadId && params.threadId !== providerThreadId)) return;
      const notificationTurn = params.turnId || params.turn?.id;
      if (notificationTurn && completedTurns.has(notificationTurn)) return;
      if (turnId && notificationTurn && turnId !== notificationTurn) return;
      const isDelta = Object.hasOwn(deltaTypes, method);
      const isActivity = method === 'item/started' || method === 'item/completed' || Object.hasOwn(activityTypes, method);
      const isCompletion = method === 'turn/completed';
      const isTurnBody = method === 'turn/started' || isDelta || isActivity || isCompletion || method === 'error';
      if (!isTurnBody) return;
      if (!turnId && notificationTurn) {
        turnId = notificationTurn;
        if (signal?.aborted) cancel();
      }
      if (retrying && (isDelta || isActivity || isCompletion)) {
        retrying = false;
        onEvent?.({ type: 'activity', activity: {
          id: 'retry', kind: 'status', title: '连接已恢复', status: 'completed', detail: '', payload: {},
        } });
      }
      if (isDelta) {
        onEvent?.({ type: deltaTypes[method], delta: params.delta });
      } else if (isActivity) {
        const activity = createActivity(items, method, params);
        if (activity) onEvent?.({ type: 'activity', activity });
      } else if (isCompletion) {
        const turn = params.turn || {};
        const status = turn.status === 'interrupted' || turn.status === 'cancelled'
          ? 'cancelled' : turn.status === 'failed' ? 'failed' : 'completed';
        completed.resolve({ status, error: turn.error?.message });
      } else if (method === 'error') {
        if (params.willRetry) {
          retrying = true;
          onEvent?.({ type: 'activity', activity: {
            id: 'retry', kind: 'status', title: '连接重试中', status: 'running',
            detail: params.error?.message || '连接中断，正在自动重连…', payload: params,
          } });
        } else {
          completed.resolve({ status: 'failed', error: params.error?.message || 'Codex turn failed' });
        }
      }
    });

    try {
      if (!lease.reused) await initialize(client);
      providerThreadId = await ensureThread(thread, cwd, client);
      active.set(providerThreadId, client);
      onStart?.({ providerThreadId });
      signal?.throwIfAborted();
      sentTurn = true;
      const started = client.request('turn/start', {
        threadId: providerThreadId, input: turnInput(thread, text, attachments),
        model: thread.model, effort: thread.reasoning_effort, cwd,
      }).then(result => {
        if (result?.turn?.id) turnId = result.turn.id;
        if (sentTurn && signal?.aborted) cancel();
        return completed.promise;
      });
      outcome = await Promise.race([started, completed.promise]);
      return outcome;
    } finally {
      sentTurn = false;
      if (turnId) completedTurns.add(turnId);
      clearTimeout(cancelTimer);
      signal?.removeEventListener('abort', cancel);
      stopNotif();
      stopReq();
      stopClose();
      if (active.get(providerThreadId) === client) active.delete(providerThreadId);
      if (!signal?.aborted && outcome?.status === 'completed') pool.release(lease);
      else client.dispose();
    }
  }

  return { probe, listModels: async () => (await probe()).models, ensureThread, startTurn, interruptTurn, dispose: pool.dispose };
}

function mergeCustomModels(models, customModels) {
  const merged = new Map(models.map(model => [model.id, model]));
  for (const value of Array.isArray(customModels) ? customModels : []) {
    const id = typeof value === 'string' ? value.trim() : '';
    if (id && !merged.has(id)) merged.set(id, { id, label: id, reasoningEfforts: [] });
  }
  return [...merged.values()];
}

module.exports = { createCodexAdapter, fallbackModels, mergeCustomModels };
