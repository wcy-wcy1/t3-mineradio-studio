'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createT3RpcClient, redactTokens, validateLoopbackOrigin } = require('./t3-rpc-client');
const {
  listProjectFiles, resolveSafeProjectFile, readSafeProjectFile, listOpenInTargets, openProjectIn,
} = require('./workspace-files');
const { attachmentMime, SUPPORTED_T3_IMAGE_MIMES, previewImageMimes } = require('./store');

const running = new Set(['preparing', 'starting', 'running', 'queued', 'pending', 'in_progress']);
const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'stopped']);
const effortKeys = ['reasoningEffort', 'thought_level', 'effort'];
const speedKeys = ['serviceTier', 'fastMode', 'speed'];
const activityKinds = {
  command_execution: 'commandExecution', file_change: 'fileChange', file_search: 'fileSearch',
  web_search: 'webSearch', proposed_plan: 'plan', todo_list: 'todoList', subagent: 'subagent',
};
const requestKinds = { approval_request: 'approval', user_input_request: 'question' };
const author = { createdBy: 'user', creationSource: 'web' };
const stamp = () => new Date().toISOString();

const runtimeModes = ['approval-required', 'auto-accept-edits', 'auto', 'full-access'];
const writableT3Settings = [
  'defaultRuntimeMode', 'defaultAutoPull', 'newWorktreesStartFromOrigin', 'worktreesDirectory',
  'storageCleanup', 'responseStreamingMode', 'idleCompaction', 'keepAwakeWhileAgentsWork',
  'continueThreadsAfterServerUpdate', 'enableAgentBrowserAccess', 'enableAgentDeviceAccess', 'enablePreviewTunnel',
  'enableProviderUpdateChecks', 'promptSuggestionsEnabled', 'workflowsEnabled', 'linkedEnvironmentsEnabled',
  'requireConnectDeviceApproval', 'sidebarAutoSettleAfterDays', 'sidebarAutoSettleOnMerge', 'backgroundActivity',
  'branchNamePrefix', 'removeAgentCreditsOnMerge', 'sourceControlWritingStyle', 'providerInstances',
];
const readableT3Settings = [...writableT3Settings, 'defaultModelSelection', 'providerModelPreferences', 'favorites'];
const secretSettingKey = /token|secret|password|cookie|apiKey|credential/i;
const blockedSettingKeys = new Set(['sourceControlHosts', 'observability', '__proto__', 'constructor', 'prototype']);
const safeSettingKey = key => !secretSettingKey.test(key) && !blockedSettingKeys.has(key);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function stripPrivateSettings(value) {
  if (Array.isArray(value)) return value.map(stripPrivateSettings);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => safeSettingKey(key))
    .map(([key, item]) => [key, stripPrivateSettings(item)]));
}

function pickFields(value, keys) {
  if (!isRecord(value)) return {};
  return Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
}

function sanitizeInstanceConfig(config) {
  return stripPrivateSettings(pickFields(config, ['binaryPath', 'homePath', 'shadowHomePath', 'launchArgs', 'customModels']));
}

function sanitizeSettings(raw, keys) {
  const settings = pickFields(raw, keys);
  if (isRecord(settings.providerInstances)) {
    settings.providerInstances = Object.fromEntries(Object.entries(settings.providerInstances)
      .filter(([id]) => safeSettingKey(id))
      .map(([id, instance]) => {
        const clean = pickFields(instance, ['driver', 'displayName', 'enabled', 'config']);
        if (Object.hasOwn(clean, 'config')) clean.config = sanitizeInstanceConfig(clean.config);
        return [id, clean];
      }));
  } else {
    delete settings.providerInstances;
  }
  return stripPrivateSettings(settings);
}

function sanitizeT3SettingsForRenderer(raw) {
  return sanitizeSettings(raw, readableT3Settings);
}

function sanitizeT3SettingsPatch(patch) {
  const clean = sanitizeSettings(patch, [...writableT3Settings, 'setModelsHidden', 'setModelFavorites']);
  for (const [key, values] of [
    ['defaultRuntimeMode', runtimeModes],
    ['responseStreamingMode', ['turn', 'paragraph']],
    ['idleCompaction', ['onReturn', 'beforeCacheExpires', 'off']],
  ]) {
    if (Object.hasOwn(clean, key) && !values.includes(clean[key])) throw new Error('Invalid ' + key);
  }
  for (const [key, flag] of [['setModelsHidden', 'hidden'], ['setModelFavorites', 'favorite']]) {
    if (!Object.hasOwn(clean, key)) continue;
    if (!Array.isArray(clean[key])) throw new Error('Invalid ' + key);
    clean[key] = clean[key].map(item => pickFields(item, ['provider', 'model', flag]));
  }
  return clean;
}

function mapSpeedOption(descriptors) {
  const option = Array.isArray(descriptors)
    ? descriptors.find(item => speedKeys.includes(item.id ?? item.key))
    : null;
  const id = option?.id ?? option?.key ?? speedKeys.find(key => Object.hasOwn(descriptors, key));
  if (!id) return null;
  const descriptor = option ?? descriptors[id];
  const values = (descriptor?.options ?? descriptor?.values ?? [])
    .map(item => isRecord(item) ? item.id ?? item.value : item)
    .filter(value => typeof value === 'string' || typeof value === 'boolean');
  const type = descriptor?.type || (values.length ? 'select' : 'boolean');
  if (type === 'boolean') return { id, type, values, standardValue: false, fastValue: true };
  const standardValue = values.find(value => ['default', 'standard', 'normal'].includes(value)) ?? values[0];
  const fastValue = values.find(value => ['priority', 'fast', 'high'].includes(value)) ??
    values.find(value => value !== standardValue);
  return { id, type, values, standardValue, fastValue };
}

function mapServerProviderModels(provider, preferences, favorites, instanceId) {
  const hidden = new Set(preferences?.hiddenModels ?? []);
  const order = new Map((preferences?.modelOrder ?? []).map((id, index) => [id, index]));
  const models = (provider.models ?? []).map(model => {
    const id = model.slug || model.id || model.name;
    const label = model.name || model.label || id;
    const descriptors = model.capabilities?.optionDescriptors ?? model.optionDescriptors ?? model.options ?? [];
    const option = Array.isArray(descriptors) ? descriptors.find(item => effortKeys.includes(item.id ?? item.key)) : null;
    const optionKey = option?.id ?? option?.key ?? effortKeys.find(key => Object.hasOwn(descriptors, key));
    const efforts = option?.options ?? option?.values ?? descriptors[optionKey]?.options ??
      model.reasoningEfforts ?? model.supportedReasoningEfforts ?? [];
    return {
      id, label, shortName: model.shortName || label,
      isDefault: Boolean(model.isDefault), isLegacy: Boolean(model.isLegacy), isCustom: Boolean(model.isCustom),
      hidden: hidden.has(id), favorite: favorites.has(instanceId + ':' + id),
      reasoningEfforts: efforts.map(item => typeof item === 'string' ? item : item.id ?? item.value ?? item.reasoningEffort)
        .filter(Boolean),
      optionKey: optionKey ?? null, options: stripPrivateSettings(descriptors), speedOption: mapSpeedOption(descriptors),
    };
  });
  return order.size ? models.sort((a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size)) : models;
}

function mapServerProviders(config, sanitizeError) {
  const settings = config?.settings;
  const favorites = new Set((settings?.favorites ?? []).map(({ provider, model }) => provider + ':' + model));
  return Object.entries(config?.providers ?? {}).map(([key, provider]) => {
    const instanceId = provider.instanceId ?? key;
    const enabled = provider.enabled !== false;
    const installed = Boolean(provider.installed);
    return {
      instanceId, driver: provider.driver, displayName: provider.displayName || instanceId,
      enabled, installed, version: provider.version || provider.installedVersion || '', status: provider.status || '',
      available: enabled && installed && provider.availability !== 'unavailable' && provider.status !== 'error',
      error: sanitizeError(provider.unavailableReason || provider.message || provider.error),
      allModels: mapServerProviderModels(provider, settings?.providerModelPreferences?.[instanceId], favorites, instanceId),
      supportedRuntimeModes: Array.isArray(provider.supportedRuntimeModes) ? provider.supportedRuntimeModes : [...runtimeModes],
      config: sanitizeInstanceConfig(settings?.providerInstances?.[instanceId]?.config ?? provider.config),
    };
  });
}

function mapServerProvidersSummary(config, sanitizeError = redactTokens) {
  return mapServerProviders(config, sanitizeError).map(({ supportedRuntimeModes, ...provider }) => provider);
}

function mapServerConfigToCapabilities(config, sanitizeError = redactTokens) {
  return Object.fromEntries(mapServerProviders(config, sanitizeError).filter(provider => provider.enabled)
    .map(({ instanceId, displayName, config: _config, allModels, ...provider }) => {
      const visibleModels = allModels.filter(model => !model.hidden);
      return [instanceId, {
        ...provider, label: displayName, allModels, models: visibleModels.length ? visibleModels : allModels,
      }];
    }));
}

function mapShellProject(project) {
  return {
    id: project.id, name: project.title, cwd: project.workspaceRoot, scripts: project.scripts ?? [],
    archived: Boolean(project.archivedAt), pinned: Boolean(project.pinnedAt),
    created_at: project.createdAt, updated_at: project.updatedAt,
  };
}

function effortValue(options) {
  if (Array.isArray(options)) return options.find(option => effortKeys.includes(option.id ?? option.key))?.value;
  return effortKeys.map(key => options?.[key]).find(Boolean);
}

function speedValue(options) {
  const value = Array.isArray(options)
    ? options.find(option => speedKeys.includes(option.id ?? option.key))?.value
    : speedKeys.map(key => options?.[key]).find(value => value !== undefined);
  if (typeof value === 'boolean') return value ? 'priority' : 'default';
  return typeof value === 'string' ? value : '';
}

function mapShellThread(thread) {
  const status = [thread.status, thread.activityRunStatus];
  return {
    id: thread.id, project_id: thread.projectId, title: thread.title || '新会话',
    provider: thread.providerInstanceId || thread.modelSelection?.instanceId || 'codex',
    model: thread.modelSelection?.model || '',
    reasoning_effort: effortValue(thread.modelSelection?.options) || 'medium',
    service_tier: speedValue(thread.modelSelection?.options),
    settled: Number(Boolean(thread.settled || thread.settledAt)),
    runtime_mode: thread.runtimeMode || 'full-access', interaction_mode: thread.interactionMode || 'default',
    branch: thread.branch || '', worktree_path: thread.worktreePath || '',
    status: status.includes('waiting') || thread.pendingRuntimeRequest || (thread.pendingRequestCount ?? 0) > 0 ? 'waiting'
      : status.some(value => running.has(value)) ? 'running'
      : status.includes('failed') ? 'failed' : 'idle',
    pinned: thread.pinnedAt ? 1 : 0, archived: thread.archivedAt ? 1 : 0,
    unread: thread.hasUnread ? 1 : 0, updated_at: thread.updatedAt,
    active_run_id: thread.activeRunId || null, latest_run_id: thread.latestRunId || null,
    parent_thread_id: thread.lineage?.parentThreadId ?? thread.parentThreadId ?? null,
    relationship_to_parent: thread.lineage?.relationshipToParent ?? thread.relationshipToParent ?? null,
  };
}

function itemStatus(status) {
  if (running.has(status) || status === 'streaming') return 'running';
  if (['interrupted', 'stopped', 'canceled'].includes(status)) return 'cancelled';
  return status || 'completed';
}

function mapThreadProjection(projection, localDraft = '') {
  const rawThread = projection.thread ?? projection;
  const runs = projection.runs ?? [];
  const requests = (projection.runtimeRequests ?? []).filter(request => request.status === 'pending');
  const active = runs.filter(run => running.has(run.status) || run.status === 'waiting')
    .findLast(run => run.status !== 'queued') ?? runs.findLast(run => running.has(run.status));
  const thread = mapShellThread({
    ...rawThread,
    activeRunId: active?.id ?? (runs.length ? null : rawThread.activeRunId),
    latestRunId: runs.at(-1)?.id ?? rawThread.latestRunId,
    status: active?.status ?? (runs.length ? 'idle' : rawThread.status),
    activityRunStatus: active?.status ?? (runs.length ? null : rawThread.activityRunStatus),
    pendingRuntimeRequest: requests[0] ?? (projection.runtimeRequests ? null : rawThread.pendingRuntimeRequest),
  });
  const items = projection.turnItems ?? projection.visibleTurnItems ?? [];
  const messages = new Map();
  const assistantByRun = new Map();

  function addMessage(source, role, id) {
    const existing = messages.get(id);
    const runId = source.runId ?? existing?.run_id;
    const content = (source.textOmitted ? undefined : source.text ?? source.content) ?? existing?.content ?? '';
    const status = source.streaming ? 'streaming' : source.status === undefined
      ? source.streaming === false ? 'completed' : existing?.status ?? 'completed'
      : running.has(source.status) ? 'streaming' : itemStatus(source.status);
    const message = {
      id, thread_id: source.threadId ?? thread.id, role, run_id: runId, content,
      reasoning: source.reasoning ?? existing?.reasoning ?? '', plan_text: source.planText ?? existing?.plan_text ?? '',
      attachments: source.attachments ?? existing?.attachments ?? [], status,
      created_at: source.createdAt ?? existing?.created_at ?? source.startedAt,
      updated_at: source.updatedAt ?? existing?.updated_at,
    };
    messages.set(id, message);
    if (role === 'assistant' && runId) assistantByRun.set(runId, message);
  }

  for (const message of projection.messages ?? []) addMessage(message, message.role, message.id ?? message.messageId);
  for (const item of items) {
    const type = item.type ?? item.kind;
    if (type === 'user_message' || type === 'assistant_message') {
      addMessage(item, type === 'user_message' ? 'user' : 'assistant', item.messageId ?? item.id);
    }
  }

  function assistantFor(item) {
    const explicit = messages.get(item.messageId ?? item.assistantMessageId);
    if (explicit?.role === 'assistant') return explicit;
    if (assistantByRun.has(item.runId)) return assistantByRun.get(item.runId);
    if (!item.runId) return [...messages.values()].findLast(message => message.role === 'assistant');
    const id = 't3-assistant:' + item.runId;
    const run = runs.find(run => run.id === item.runId);
    addMessage({ runId: item.runId, startedAt: item.startedAt, status: run?.status }, 'assistant', id);
    return messages.get(id);
  }

  const activities = [];
  const reasoning = new Map();
  const requestItems = new Map();
  for (const item of items) {
    const type = item.type ?? item.kind;
    if (Object.hasOwn(requestKinds, type)) {
      requestItems.set(item.requestId ?? item.runtimeRequestId ?? item.id, item);
      continue;
    }
    if (type === 'reasoning') {
      const message = assistantFor(item);
      const content = item.text ?? item.reasoning ?? item.summary ?? item.content;
      if (message && typeof content === 'string' && content) {
        reasoning.set(message.id, [...(reasoning.get(message.id) ?? []), content]);
      }
      continue;
    }
    const kind = Object.hasOwn(activityKinds, type) && activityKinds[type];
    if (!kind) continue;
    const input = item.input ?? item.command ?? item.query;
    const detail = item.detail ?? (typeof input === 'string' ? input : item.text ?? '');
    activities.push({
      id: item.id, thread_id: thread.id, message_id: assistantFor(item)?.id ?? null, kind,
      title: item.title || detail || kind, detail, status: itemStatus(item.status),
      payload: {
        ...item.payload,
        ...(kind === 'fileChange' ? { changes: item.changes ?? item.payload?.changes ?? [] } : {}),
        ...(kind === 'commandExecution' ? { command: input, output: item.output, exitCode: item.exitCode } : {}),
      },
      created_at: item.createdAt ?? item.startedAt, updated_at: item.updatedAt,
    });
  }
  for (const [id, lines] of reasoning) messages.get(id).reasoning = lines.join('\n');

  const pendingRequests = requests.map(request => {
    const item = requestItems.get(request.id) ?? {};
    const data = { ...request.payload, ...request, ...item };
    const kind = requestKinds[item.type ?? item.kind] ??
      (/question|user.input/i.test(data.kind ?? data.requestKind ?? data.type ?? '') ? 'question' : 'approval');
    return {
      id: request.id, threadId: thread.id, messageId: assistantFor(data)?.id ?? null, kind,
      title: data.title || (kind === 'approval' ? '等待批准' : '等待回答'),
      method: data.method ?? data.requestKind, requestKind: data.requestKind,
      prompt: data.prompt, reason: data.reason ?? data.prompt, command: data.command,
      options: Array.isArray(data.options) && data.options.length ? data.options : null,
      questions: data.questions ?? [], payload: data.payload ?? {},
      supportsFeedback: Boolean(data.supportsFeedback ?? true), files: data.files ?? data.locations,
      cwd: data.cwd, grantRoot: data.grantRoot, rawInput: data.rawInput,
    };
  });
  return { thread, messages: [...messages.values()], activities, pendingRequests, queue: [], draft: localDraft };
}

class SnapshotTimeoutError extends Error {}

function initialSnapshot(client, tag, payload, onValue, onError, {
  isSnapshot = value => (value.kind ?? value._tag) === 'snapshot', timeoutMs = 10000,
} = {}) {
  const initial = Promise.withResolvers();
  const timer = setTimeout(() => initial.reject(new SnapshotTimeoutError('Timed out waiting for the T3 snapshot')), timeoutMs);
  const promise = initial.promise.finally(() => clearTimeout(timer));
  let unsubscribe;
  let stopped = false;
  try {
    unsubscribe = client.subscribe(tag, payload, value => {
      if (stopped) return;
      const result = onValue(value);
      if (isSnapshot(value)) initial.resolve(result);
    }, error => {
      if (stopped) return;
      initial.reject(error);
      onError?.(error);
    });
  } catch (error) {
    initial.reject(error);
  }
  return {
    promise,
    stop() {
      if (stopped) return;
      stopped = true;
      initial.reject(new Error('T3 subscription closed'));
      unsubscribe?.();
    },
  };
}

function terminalIdentity({ threadId, terminalId = 'default' }) {
  if (typeof threadId !== 'string' || !threadId.trim() || typeof terminalId !== 'string' || !terminalId.trim()) {
    throw new Error('Thread and terminal identifiers are required');
  }
  return { threadId, terminalId };
}

function terminalDimensions({ cols = 100, rows = 28 }) {
  const clamp = (value, min, max, fallback) =>
    Number.isFinite(value) ? Math.max(min, Math.min(max, Math.trunc(value))) : fallback;
  return { cols: clamp(cols, 20, 400, 100), rows: clamp(rows, 5, 200, 28) };
}

function validateTerminalData(data) {
  if (typeof data !== 'string' || !data.length || data.length > 65536) {
    throw new Error('Terminal input must contain 1 to 65536 characters');
  }
}

function terminalKey({ threadId, terminalId }) {
  return JSON.stringify([threadId, terminalId]);
}

function createT3ServerBridge({
  mode, store, gitService = require('./git-service'), scriptRunner, emit = () => {}, notify, shell,
  getSharedBaseDir, getIsolatedBaseDir, worktreesRoot, rpcClientFactory = createT3RpcClient,
}) {
  const baseDir = mode === 't3-shared'
    ? getSharedBaseDir?.() || process.env.T3CODE_HOME || path.join(os.homedir(), '.t3')
    : getIsolatedBaseDir?.();
  let client;
  let capabilities = {};
  let connected = false;
  let opening;
  let closing;
  let shellStream;
  const terminalStreams = new Map();
  let scheduledStream;
  let scheduledSnapshot;
  let threadStream;
  let stopStatusListener;
  let bridgeError = null;
  let serverVersion = null;
  const projects = new Map();
  const threads = new Map();
  const projections = new Map();
  const sequences = new Map();
  const settings = () => store?.getSettings?.() ?? {};
  const draftKey = 't3Drafts:' + mode;
  const draft = id => settings()[draftKey]?.[id] ?? '';
  const withDraft = thread => ({ ...thread, draft_text: draft(thread.id) });

  function getConnectionStatus() {
    const status = client?.getStatus() ?? {};
    let origin = null;
    try { if (status.origin) origin = validateLoopbackOrigin(status.origin); } catch { /* Keep invalid origins private. */ }
    return {
      connected: Boolean(connected && status.connected && !closing), mode, origin, managed: Boolean(status.managed),
      serverVersion: status.serverVersion ? redactTokens(status.serverVersion) : serverVersion,
      error: bridgeError || (status.error ? redactTokens(status.error) : null),
    };
  }

  const publishStatus = () => emit({ type: 't3_connection_changed', status: getConnectionStatus() });

  function getThread(id) {
    const thread = threads.get(id) ?? projections.get(id)?.thread;
    if (!thread) throw new Error('Thread not found');
    return thread;
  }

  function getProject(id) {
    const project = projects.get(id);
    if (!project) throw new Error('Project not found');
    return project;
  }

  function saveShellThread(raw, sequence) {
    if (!raw?.id || (sequences.get(raw.id) ?? -1) > sequence) return;
    sequences.set(raw.id, sequence);
    const thread = mapShellThread(raw);
    const previous = threads.get(thread.id);
    threads.set(thread.id, thread);
    if (JSON.stringify(thread) !== JSON.stringify(previous)) {
      emit({ type: 'thread_updated', threadId: thread.id, thread: withDraft(thread) });
    }
  }

  function removeThreadFromCache(threadId) {
    threads.delete(threadId);
    projections.delete(threadId);
    if (threadStream?.id === threadId) {
      threadStream.stop();
      threadStream = null;
    }
  }

  function onShell(chunk) {
    const kind = chunk.kind ?? chunk._tag;
    if (kind === 'snapshot') {
      const snapshot = chunk.snapshot ?? chunk;
      const sequence = snapshot.snapshotSequence ?? 0;
      if (!chunk.resolvedRepositoryIdentityRoots) {
        const ids = new Set([...(snapshot.threads ?? []), ...(snapshot.archivedThreads ?? [])].map(thread => thread.id));
        for (const id of threads.keys()) {
          if (!ids.has(id) && (sequences.get(id) ?? -1) <= sequence) threads.delete(id);
        }
        projects.clear();
      }
      for (const project of snapshot.projects ?? []) projects.set(project.id, mapShellProject(project));
      for (const thread of [...(snapshot.threads ?? []), ...(snapshot.archivedThreads ?? [])]) saveShellThread(thread, sequence);
      emit({ type: 'projects_updated', projects: [...projects.values()] });
    } else if (kind === 'thread.updated') {
      saveShellThread(chunk.thread, chunk.sequence ?? 0);
    } else if (kind === 'thread.removed') {
      const thread = threads.get(chunk.threadId);
      if ((sequences.get(chunk.threadId) ?? -1) <= (chunk.sequence ?? 0) &&
          (chunk.location !== 'active' || !thread?.archived)) {
        threads.delete(chunk.threadId);
        emit({ type: 'thread_deleted', threadId: chunk.threadId });
      }
    } else if (kind === 'project.updated' || kind === 'project.removed') {
      const mapped = chunk.project ? mapShellProject(chunk.project) : null;
      if (mapped) projects.set(mapped.id, mapped);
      else projects.delete(chunk.projectId);
      emit(mapped
        ? { type: 'project_updated', project: mapped, projects: [...projects.values()] }
        : { type: 'projects_updated', projects: [...projects.values()] });
    }
  }

  function updateCapabilities(config) {
    capabilities = mapServerConfigToCapabilities(config, client.sanitizeError);
    emit({ type: 'capabilities_updated', capabilities });
    return capabilities;
  }

  async function refreshCapabilities() {
    const result = await client.call('server.refreshProviders', {}, { timeoutMs: 20000 });
    return updateCapabilities(result?.providers && result.settings ? result : await client.call('server.getConfig', {}));
  }

  async function getT3Settings() {
    let config;
    let freshSettings;
    try {
      [config, freshSettings] = await Promise.all([
        client.call('server.getConfig', {}),
        client.call('server.getSettings', {}),
      ]);
    } catch {
      throw new Error('无法读取 T3 服务设置');
    }
    config = { ...config, settings: freshSettings };
    return {
      ok: true, settings: sanitizeT3SettingsForRenderer(freshSettings),
      providers: mapServerProvidersSummary(config, client.sanitizeError), capabilities: updateCapabilities(config),
    };
  }

  async function updateT3Settings(patch) {
    const cleanPatch = sanitizeT3SettingsPatch(patch);
    try {
      await client.call('server.updateSettings', { patch: cleanPatch }, { timeoutMs: 15000 });
    } catch {
      throw new Error('无法修改 T3 服务设置');
    }
    return getT3Settings();
  }

  function connect() {
    if (closing) return Promise.resolve({ ok: false, status: getConnectionStatus() });
    if (opening) return opening;
    if (getConnectionStatus().connected) return Promise.resolve({ ok: true, status: getConnectionStatus() });
    opening = (async () => {
      try {
        bridgeError = null;
        if (!baseDir) throw new Error('T3 base directory is required');
        if (!client) {
          client = rpcClientFactory({ mode, baseDir });
          stopStatusListener = client.onStatusChange?.(status => {
            if (!status.connected) {
              connected = false;
              publishStatus();
            }
          });
        }
        await client.connect();
        const config = await client.call('server.getConfig', {});
        const version = config.environment?.serverVersion ?? config.serverVersion ?? config.version;
        serverVersion = typeof version === 'string' ? (client.sanitizeError ?? redactTokens)(version) : null;
        if (closing) throw new Error('T3 server bridge is disposed');
        shellStream?.stop();
        shellStream = initialSnapshot(client, 'orchestration.subscribeShell', { includeArchivedThreads: true }, chunk => {
          onShell(chunk);
          if ((chunk.kind ?? chunk._tag) === 'snapshot' && !connected && !closing) {
            connected = true;
            bridgeError = null;
            if (!opening) publishStatus();
          }
        }, error => {
          connected = false;
          bridgeError = redactTokens(error.message);
          publishStatus();
        });
        await shellStream.promise;
        if (closing) throw new Error('T3 server bridge is disposed');
        updateCapabilities(config);
        publishStatus();
        return { ok: true, status: getConnectionStatus() };
      } catch (error) {
        shellStream?.stop();
        shellStream = null;
        connected = false;
        bridgeError = redactTokens(error.message);
        publishStatus();
        return { ok: false, status: getConnectionStatus() };
      }
    })().finally(() => { opening = null; });
    return opening;
  }

  function reloadThread(next) {
    const { thread, messages, activities, pendingRequests } = next;
    emit({ type: 'thread_reloaded', threadId: thread.id, thread: withDraft(thread), messages, activities, pendingRequests,
      queue: [], subagents: [] });
  }

  function publishProjection(previous, next, event) {
    const { id: threadId } = next.thread;
    if (JSON.stringify(previous.thread) !== JSON.stringify(next.thread)) {
      emit({ type: 'thread_updated', threadId, thread: withDraft(next.thread) });
    }
    const oldMessages = new Map(previous.messages.map(message => [message.id, message]));
    const newIds = new Set(next.messages.map(message => message.id));
    if (previous.messages.some(message => !newIds.has(message.id))) reloadThread(next);
    for (const message of next.messages) {
      const old = oldMessages.get(message.id);
      if (JSON.stringify(old) === JSON.stringify(message)) continue;
      emit({ type: 'message_upsert', threadId, messageId: message.id, message });
      if (message.role !== 'assistant') continue;
      for (const [field, type] of [['content', 'assistant_delta'], ['reasoning', 'reasoning_delta']]) {
        const before = old?.[field] ?? '';
        const current = message[field];
        if (current === before) continue;
        const replace = !current.startsWith(before);
        emit({ type, threadId, messageId: message.id, message, replace,
          delta: replace ? current : current.slice(before.length) });
      }
    }
    const oldActivities = new Map(previous.activities.map(activity => [activity.id, activity]));
    for (const activity of next.activities) {
      if (JSON.stringify(oldActivities.get(activity.id)) !== JSON.stringify(activity)) {
        emit({ type: 'activity_upsert', threadId, activity });
      }
    }
    const oldRequests = new Map(previous.pendingRequests.map(request => [request.id, request]));
    const newRequests = new Set(next.pendingRequests.map(request => request.id));
    for (const request of next.pendingRequests) {
      if (JSON.stringify(oldRequests.get(request.id)) === JSON.stringify(request)) continue;
      emit({ type: 'request_pending', threadId, request });
      if (oldRequests.has(request.id)) continue;
      emit({ type: 'request_created', threadId, request });
      if (!next.thread.archived && !next.thread.parent_thread_id) {
        Promise.resolve().then(() => notify?.({ kind: 'request_pending', threadId, title: next.thread.title,
          body: request.title })).catch(() => {});
      }
    }
    for (const requestId of oldRequests.keys()) {
      if (!newRequests.has(requestId)) {
        const status = event?.payload?.status === 'cancelled' ? 'cancelled' : 'completed';
        emit({ type: 'request_resolved', threadId, requestId, status });
      }
    }
    const run = event?.payload?.run ?? event?.payload;
    if (event?.type === 'run.updated' && terminal.has(run?.status) && run.id !== undefined &&
        !terminal.has(event.previousRunStatus)) {
      const messageId = next.messages.findLast(message => message.role === 'assistant' && message.run_id === run.id)?.id;
      const status = itemStatus(run.status);
      emit({ type: 'turn_completed', threadId, messageId, status });
      if (!next.thread.archived && !next.thread.parent_thread_id) {
        Promise.resolve().then(() => notify?.({ kind: 'turn_completed', threadId,
          title: next.thread.title, body: status === 'failed' ? '会话运行失败' : '会话已完成' })).catch(() => {});
      }
    }
  }

  function mapStreamProjection(id, raw) {
    const shell = threads.get(id);
    return mapThreadProjection({
      ...raw, thread: {
        ...raw.thread, hasUnread: raw.thread?.hasUnread ?? shell?.unread,
        pinnedAt: Object.hasOwn(raw.thread ?? {}, 'pinnedAt') ? raw.thread.pinnedAt : shell?.pinned,
      },
    }, draft(id));
  }

  function onThread(id, stream, chunk) {
    const kind = chunk.kind ?? chunk._tag;
    if (kind === 'snapshot') {
      const raw = chunk.projection ?? chunk.snapshot?.projection ?? chunk.snapshot;
      const previous = projections.get(id);
      stream.raw = raw;
      stream.sequence = chunk.snapshotSequence;
      const next = mapStreamProjection(id, raw);
      projections.set(id, next);
      if (previous) {
        reloadThread(next);
        publishProjection(previous, next);
      }
      return next;
    }
    const event = chunk.event;
    if (!stream.raw || !event || (chunk.sequence !== undefined && chunk.sequence <= stream.sequence)) return;
    stream.sequence = chunk.sequence;
    const raw = stream.raw;
    const type = event.type;
    const payload = event.payload ?? {};
    let previousRunStatus;
    const collection = {
      'message.updated': ['messages', 'message'], 'turn-item.updated': ['turnItems', 'turnItem'],
      'run.created': ['runs', 'run'], 'run.updated': ['runs', 'run'],
      'runtime-request.updated': ['runtimeRequests', 'runtimeRequest'],
      'runtime-request.created': ['runtimeRequests', 'runtimeRequest'],
      'provider-thread.updated': ['providerThreads', 'providerThread'],
      'provider-session.updated': ['providerSessions', 'providerSession'],
    }[type];
    if (collection) {
      const [key, field] = collection;
      const value = payload[field] ?? payload;
      const list = raw[key] ??= [];
      const itemId = value.id ?? value.messageId ?? value.requestId;
      if (!itemId) return;
      const index = list.findIndex(item => item.id === itemId);
      if (key === 'runs') previousRunStatus = list[index]?.status;
      if (index === -1) list.push(value);
      else list[index] = { ...list[index], ...value };
    } else if (type?.startsWith('thread.')) {
      raw.thread = { ...raw.thread, ...(payload.thread ?? payload) };
    } else return;
    const previous = projections.get(id);
    const next = mapStreamProjection(id, raw);
    projections.set(id, next);
    if (!raw.thread.deletedAt && (chunk.sequence ?? 0) >= (sequences.get(id) ?? -1)) {
      threads.set(id, next.thread);
      sequences.set(id, chunk.sequence ?? 0);
    }
    if (previous) publishProjection(previous, next, { ...event, previousRunStatus });
  }

  async function readThread(threadId) {
    if (threadStream?.id !== threadId) {
      threadStream?.stop();
      const stream = { id: threadId };
      threadStream = stream;
      let subscription;
      stream.stop = () => subscription?.stop();
      const subscribe = () => {
        subscription = initialSnapshot(client, 'orchestration.subscribeThread', { threadId }, chunk => {
          if (threadStream === stream) return onThread(threadId, stream, chunk);
        }, () => {
          if (threadStream === stream) threadStream = null;
        });
        return subscription.promise;
      };
      stream.promise = (async () => {
        try {
          await subscribe();
        } catch (error) {
          if (!(error instanceof SnapshotTimeoutError) || threadStream !== stream) throw error;
          stream.stop();
          await subscribe();
        }
      })();
    }
    const stream = threadStream;
    try {
      await stream.promise;
    } catch (error) {
      if (threadStream === stream) {
        threadStream = null;
        stream.stop();
      }
      if (error instanceof SnapshotTimeoutError) throw new Error('T3 会话快照加载超时，请重新打开会话');
      throw error;
    }
    const next = projections.get(threadId);
    return { ...next, thread: withDraft(next.thread), draft: draft(threadId) };
  }

  function dispatch(type, fields) {
    return client.call('orchestration.dispatchCommand', { type, commandId: randomUUID(), createdAt: stamp(), ...fields });
  }

  function mutateProject(type, fields) {
    return client.call('projects.mutate', { type, commandId: randomUUID(), ...fields });
  }

  function modelSelection(input, thread) {
    const instanceId = input.provider || thread?.provider || 'codex';
    const provider = Object.hasOwn(capabilities, instanceId) ? capabilities[instanceId] : null;
    const models = provider?.models ?? [];
    const model = input.model || (instanceId === thread?.provider && thread.model) || models[0]?.id;
    if (!model) throw new Error('Select a T3 provider model');
    const { optionKey, speedOption } = (provider?.allModels ?? models).find(entry => entry.id === model) ?? {};
    const sameModel = instanceId === thread?.provider && model === thread?.model;
    const current = threadStream?.raw?.thread;
    const options = current?.id === thread?.id ? current?.modelSelection?.options : null;
    const selected = Array.isArray(options) && sameModel
      ? [...options] : [];
    const value = input.reasoningEffort ?? (instanceId === thread?.provider ? thread.reasoning_effort : null);
    if (optionKey && value) {
      const index = selected.findIndex(option => option.id === optionKey);
      const option = { id: optionKey, value };
      if (index < 0) selected.push(option);
      else selected[index] = option;
    }
    const explicitSpeed = input.serviceTier ?? input.service_tier;
    const tier = explicitSpeed ?? (sameModel ? thread.service_tier : undefined);
    if (speedOption && tier !== undefined) {
      const index = selected.findIndex(option => (option.id ?? option.key) === speedOption.id);
      if (tier === '') {
        if (index >= 0) selected.splice(index, 1);
      } else {
        const { id, fastValue, standardValue, values } = speedOption;
        const value = values.includes(tier) ? tier
          : tier === true || tier === 'priority' ? fastValue
          : tier === false || tier === 'default' ? standardValue : undefined;
        if (value === undefined) throw new Error('无效的速度选项');
        const option = { id, value };
        if (index < 0) selected.push(option);
        else selected[index] = option;
      }
    }
    return { instanceId, model, options: selected };
  }

  async function createProject({ cwd, name }) {
    if (typeof cwd !== 'string' || !cwd.trim()) throw new Error('A project folder is required');
    const directory = path.resolve(cwd);
    const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value;
    const existing = [...projects.values()].find(project => normalize(path.resolve(project.cwd)) === normalize(directory));
    if (existing) return existing;
    const project = mapShellProject(await mutateProject('project.create', {
      projectId: randomUUID(), title: name?.trim() || path.basename(directory) || 'Workspace', workspaceRoot: directory,
      createdAt: stamp(),
    }));
    projects.set(project.id, project);
    emit({ type: 'project_updated', project, projects: [...projects.values()] });
    return project;
  }

  async function deleteProject(projectId) {
    await mutateProject('project.delete', { projectId, force: true, createdAt: stamp() });
    projects.delete(projectId);
    for (const thread of threads.values()) {
      if (thread.project_id === projectId) removeThreadFromCache(thread.id);
    }
    return { ok: true };
  }

  async function scanAgentSessions() {
    const result = await client.call('agentSessions.scan', {}, { timeoutMs: 25000 });
    return {
      ok: true, candidates: result?.candidates || [], scannedAt: result?.scannedAt || '',
      truncated: Boolean(result?.truncated),
    };
  }

  async function importAgentSession({ projectId, path: workspacePath, title } = {}) {
    if (!projectId) {
      const project = await createProject({ cwd: workspacePath, name: title });
      projectId = project.id;
    }
    const result = await client.call('agentSessions.import', {
      projectId, ...(workspacePath ? { expectedWorkspaceRoot: workspacePath } : {}),
    }, { timeoutMs: 45000 });
    return {
      ok: true, projectId, importedCount: result?.importedCount ?? 0, skippedCount: result?.skippedCount ?? 0,
    };
  }

  function validateAcpSessionIds({ instanceId, projectId }) {
    if (typeof instanceId !== 'string' || !instanceId.trim()) throw new Error('请选择 ACP 实例');
    if (typeof projectId !== 'string' || !projectId.trim()) throw new Error('请选择项目');
  }

  async function listAcpSessions({ instanceId = 'antigravity', projectId, cursor } = {}) {
    validateAcpSessionIds({ instanceId, projectId });
    const result = await client.call('server.listAcpRegistrySessions', {
      instanceId, projectId, ...(cursor ? { cursor } : {}),
    }, { timeoutMs: 25000 });
    return {
      ok: true, sessions: result?.sessions || [], nextCursor: result?.nextCursor ?? null,
      canLoad: Boolean(result?.canLoad), canResume: Boolean(result?.canResume),
    };
  }

  async function importAcpSession({ instanceId = 'antigravity', projectId, sessionId, title, updatedAt } = {}) {
    validateAcpSessionIds({ instanceId, projectId });
    if (typeof sessionId !== 'string' || !sessionId.trim()) throw new Error('请选择 ACP 会话');
    const result = await client.call('server.importAcpRegistrySession', {
      instanceId, projectId, sessionId,
      ...(title ? { title: String(title).slice(0, 1024) } : {}),
      ...(updatedAt ? { updatedAt: String(updatedAt).slice(0, 128) } : {}),
    }, { timeoutMs: 30000 });
    return { ok: true, threadId: result?.threadId || '', imported: Boolean(result?.imported) };
  }

  async function createThread(input) {
    const raw = {
      id: randomUUID(), projectId: input.projectId, title: input.title?.trim() || '新会话',
      modelSelection: modelSelection(input), runtimeMode: input.runtimeMode ?? settings().defaultRuntimeMode ?? 'full-access',
      interactionMode: input.interactionMode ?? 'default', branch: input.branch || null,
      worktreePath: input.worktreePath || null, createdAt: stamp(),
    };
    const { id: threadId, ...fields } = raw;
    const result = await dispatch('thread.create', { ...author, threadId, ...fields });
    if ((sequences.get(threadId) ?? -1) < (result?.sequence ?? 0)) {
      saveShellThread({ ...raw, updatedAt: raw.createdAt }, result?.sequence ?? 0);
    }
    return withDraft(getThread(threadId));
  }

  async function updateThread(threadId, patch) {
    let thread = getThread(threadId);
    async function update(type, fields, mapped) {
      const result = await dispatch(type, { threadId, ...fields });
      const seq = result?.sequence ?? (sequences.get(threadId) ?? 0);
      thread = { ...thread, ...threads.get(threadId), ...mapped, updated_at: stamp() };
      if ((sequences.get(threadId) ?? -1) <= seq) {
        threads.set(threadId, thread);
        sequences.set(threadId, seq);
        emit({ type: 'thread_updated', threadId, thread: withDraft(thread) });
      }
    }
    const metadata = {};
    const mapped = {};
    for (const [key, column] of [['title', 'title'], ['branch', 'branch'], ['worktreePath', 'worktree_path']]) {
      if (Object.hasOwn(patch, key) || Object.hasOwn(patch, column)) {
        metadata[key] = Object.hasOwn(patch, key) ? patch[key] : patch[column];
        mapped[column] = metadata[key] ?? '';
      }
    }
    if (Object.keys(metadata).length) await update('thread.metadata.update', { ...metadata, updatedAt: stamp() }, mapped);
    for (const [flag, set, unset] of [
      ['pinned', 'thread.pin', 'thread.unpin'], ['archived', 'thread.archive', 'thread.unarchive'],
      ['unread', 'thread.mark-unread', 'thread.visit'], ['settled', 'thread.settle', 'thread.unsettle'],
    ]) {
      if (Object.hasOwn(patch, flag)) {
        try {
          await update(patch[flag] ? set : unset, flag === 'unread' && !patch[flag] ? { visitedAt: stamp() } : {},
            { [flag]: Number(Boolean(patch[flag])) });
        } catch (error) {
          if (flag !== 'settled') throw error;
          throw new Error('T3 服务无法更新会话完成状态');
        }
      }
    }
    for (const [key, column, command] of [
      ['runtimeMode', 'runtime_mode', 'thread.runtime-mode.set'],
      ['interactionMode', 'interaction_mode', 'thread.interaction-mode.set'],
    ]) {
      const value = patch[key] ?? patch[column];
      if (value) await update(command, { [key]: value }, { [column]: value });
    }
    if (patch.model || patch.provider || patch.reasoningEffort || patch.reasoning_effort ||
        Object.hasOwn(patch, 'serviceTier') || Object.hasOwn(patch, 'service_tier')) {
      const selection = modelSelection({ ...patch, reasoningEffort: patch.reasoningEffort ?? patch.reasoning_effort }, thread);
      await update('thread.model-selection.set', { modelSelection: selection }, {
        provider: selection.instanceId, model: selection.model, reasoning_effort: effortValue(selection.options) ?? 'medium',
        service_tier: speedValue(selection.options),
      });
    }
    return withDraft(threads.get(threadId) ?? thread);
  }

  async function deleteThread(threadId) {
    const result = await dispatch('thread.delete', { threadId });
    sequences.set(threadId, result?.sequence ?? sequences.get(threadId) ?? 0);
    removeThreadFromCache(threadId);
    return { ok: true };
  }

  function attachmentMetadata({ type, id, name, mimeType, sizeBytes }) {
    return { type, id, name, mimeType, sizeBytes };
  }

  async function prepareAttachments(threadId, messageId, attachments) {
    const prepared = [];
    const batchImages = [];
    const batchSlots = [];
    for (const [index, attachment] of attachments.entries()) {
      const { path: source, id, type } = attachment;
      if (!source) {
        if (!id || !['image', 'file'].includes(type) || typeof attachment.name !== 'string' ||
            typeof attachment.mimeType !== 'string' || !Number.isSafeInteger(attachment.sizeBytes)) {
          throw new Error('Invalid persisted T3 attachment');
        }
        prepared[index] = attachmentMetadata(attachment);
        continue;
      }
      const maxBytes = 50 * 1024 * 1024;
      const stats = await fs.stat(source);
      if (!stats.isFile() || stats.size <= 0 || stats.size > maxBytes) throw new Error('Invalid T3 attachment size');
      const buffer = await fs.readFile(source);
      if (buffer.length !== stats.size) throw new Error('T3 attachment size changed while reading');
      const name = (attachment.name?.trim() || path.basename(source) || 'attachment').slice(0, 255);
      const mimeType = attachmentMime(attachment.mimeType, buffer, name);
      const sizeBytes = buffer.length;
      const isSupportedImage = SUPPORTED_T3_IMAGE_MIMES.has(mimeType);
      if (isSupportedImage && sizeBytes <= 10 * 1024 * 1024) {
        batchSlots.push(index);
        batchImages.push({ type: 'image', name, mimeType, sizeBytes,
          dataUrl: 'data:' + mimeType + ';base64,' + buffer.toString('base64') });
        continue;
      }
      const uploadType = isSupportedImage ? 'image' : 'file';
      const { attachmentId, relativeUrl } = await client.call('attachments.createUploadUrl',
        { type: uploadType, name, mimeType, sizeBytes }, { timeoutMs: 15000 });
      await client.uploadAttachment(relativeUrl, buffer, mimeType);
      prepared[index] = { type: uploadType, id: attachmentId, name, mimeType, sizeBytes };
    }
    if (batchImages.length) {
      const persisted = await client.call('assets.persistChatAttachments',
        { threadId, messageId, attachments: batchImages }, { timeoutMs: 30000 });
      if (persisted?.attachments?.length !== batchSlots.length) throw new Error('T3 did not persist all images');
      for (const [index, slot] of batchSlots.entries()) {
        prepared[slot] = attachmentMetadata(persisted.attachments[index]);
      }
    }
    return prepared;
  }

  async function getAttachmentPreview({ id, name, mimeType } = {}) {
    if (typeof id !== 'string' || id.length > 256 || !/^[a-z0-9_.-]+$(?![\s\S])/i.test(id) ||
        id === '.' || id === '..' || (mimeType && !/^image\//i.test(mimeType))) return { ok: false };
    if (/^image\/svg\+xml(?:\s*;|$)/i.test(mimeType || '')) return { ok: false };
    const { relativeUrl } = await client.call('assets.createUrl', { resource: {
      _tag: 'attachment', attachmentId: id,
      ...(name ? { fileName: String(name).slice(0, 255) } : {}),
      ...(mimeType ? { mimeType: String(mimeType).slice(0, 100) } : {}),
      disposition: 'inline',
    } }, { timeoutMs: 10000 });
    const { buffer, contentType } = await client.fetchAssetBytes(relativeUrl, { maxBytes: 8 * 1024 * 1024 });
    const safeMime = contentType?.split(';', 1)[0].trim().toLowerCase();
    if (!previewImageMimes.has(safeMime)) return { ok: false };
    return { ok: true, dataUrl: 'data:' + safeMime + ';base64,' + buffer.toString('base64') };
  }

  async function sendTurn(input) {
    const { threadId, content = input.text ?? '', attachments = [], mode: sendMode } = input;
    const thread = getThread(threadId);
    const active = Boolean(thread.active_run_id || thread.status === 'running' || thread.status === 'waiting');
    const dispatchMode = input.dispatchMode ?? { type: sendMode === 'steer' ? 'steer_active'
      : sendMode === 'queue' || active ? 'queue_after_active' : 'start_immediately' };
    if (typeof content !== 'string' || (!content.trim() && !attachments.length)) throw new Error('A message is required');
    const messageId = randomUUID();
    const preparedAttachments = attachments.length ? await prepareAttachments(threadId, messageId, attachments) : [];
    const result = await dispatch('message.dispatch', {
      ...author, threadId, messageId, text: content, attachments: preparedAttachments,
      modelSelection: modelSelection(input, thread), dispatchMode,
      interactionMode: input.interactionMode ?? thread.interaction_mode,
      runtimeMode: input.runtimeMode ?? thread.runtime_mode,
    });
    const userMessage = { id: messageId, thread_id: threadId, role: 'user', content,
      attachments: preparedAttachments, status: 'completed' };
    return { ...result, thread: withDraft(getThread(threadId)), userMessage, queued: false };
  }

  async function interruptTurn(input) {
    const threadId = typeof input === 'string' ? input : input.threadId;
    const runId = getThread(threadId).active_run_id || projections.get(threadId)?.thread.active_run_id;
    if (runId) await dispatch('run.interrupt', { threadId, runId });
    else await dispatch('thread.stop', { threadId });
    return { interrupted: true };
  }

  function pendingRequests() {
    return [...projections.values()].flatMap(projection => projection.pendingRequests);
  }

  async function respondRequest(id, response) {
    const requestId = typeof id === 'string' ? id : id.requestId;
    const value = typeof id === 'string' ? response : id.response ?? id;
    const request = pendingRequests().find(entry => entry.id === requestId);
    if (!request) return false;
    const identity = { threadId: request.threadId, requestId };
    if (value?.dismiss === true) {
      await dispatch('thread.user-input.dismiss', identity);
      return true;
    }
    if (value?.answers && typeof value.answers === 'object') {
      const answers = Object.create(null);
      for (const [questionId, input] of Object.entries(value.answers)) {
        const question = request.questions.find(item => item.id === questionId);
        const raw = Array.isArray(input?.answers) ? input.answers : input;
        const values = Array.isArray(raw) ? raw.map(item => String(item).trim()).filter(Boolean) : null;
        if (question?.multiSelect === true) {
          const selected = values ?? (typeof raw === 'string' && raw.trim() ? [raw.trim()] : []);
          if (selected.length || question.required !== true) answers[questionId] = selected;
        } else {
          const answer = values ? values.join(', ') : String(raw ?? '').trim();
          if (answer) answers[questionId] = answer;
        }
      }
      const attachmentsByQuestionId = Object.create(null);
      if (value.attachmentsByQuestionId && typeof value.attachmentsByQuestionId === 'object') {
        for (const [questionId, items] of Object.entries(value.attachmentsByQuestionId)) {
          if (Array.isArray(items) && items.length) {
            attachmentsByQuestionId[questionId] = await prepareAttachments(request.threadId, randomUUID(), items);
          }
        }
      }
      await dispatch('runtime-request.respond', {
        ...identity, answers: { ...answers },
        ...(Object.keys(attachmentsByQuestionId).length ? { attachmentsByQuestionId: { ...attachmentsByQuestionId } } : {}),
      });
      return true;
    }
    const decisions = { allow: 'accept', accept: 'accept', allow_session: 'acceptForSession',
      acceptForSession: 'acceptForSession', acceptAlways: 'acceptAlways', deny: 'decline', decline: 'decline', cancel: 'cancel' };
    const key = value?.decision ?? value;
    const decision = Object.hasOwn(decisions, key) ? decisions[key] : null;
    if (!decision) throw new Error('Invalid T3 request response');
    const feedback = typeof value?.feedback === 'string' ? value.feedback.trim() : '';
    await dispatch('runtime-request.respond', { ...identity, decision, ...(feedback ? { feedback } : {}) });
    return true;
  }

  async function forkThread({ threadId, upToMessageId, relationshipToParent }) {
    const targetThreadId = randomUUID();
    let sourcePoint = { type: 'latest_stable' };
    if (upToMessageId) {
      const snapshot = await readThread(threadId);
      const message = snapshot.messages.find(message => message.id === upToMessageId);
      if (!message?.run_id) throw new Error('The selected message has no T3 run');
      sourcePoint = { type: 'run', runId: message.run_id };
    }
    const result = await dispatch('thread.fork', {
      ...author, sourceThreadId: threadId, targetThreadId, sourcePoint, relationshipToParent,
    });
    const { thread } = await readThread(targetThreadId);
    threads.set(thread.id, thread);
    sequences.set(thread.id, result?.sequence ?? 0);
    return thread;
  }

  async function clearThread({ threadId }) {
    await readThread(threadId);
    if (threadStream?.id !== threadId) throw new Error('The active thread changed');
    const raw = threadStream.raw;
    const active = raw.providerThreads?.find(item => item.id === raw.thread.activeProviderThreadId);
    if (active?.providerSessionId) {
      await dispatch('provider-session.detach', { threadId, providerSessionId: active.providerSessionId });
    }
    return { thread: withDraft(getThread(threadId)) };
  }

  function context({ projectId, threadId }) {
    const thread = threadId == null ? null : getThread(threadId);
    if (thread && projectId != null && thread.project_id !== projectId) throw new Error('Thread belongs to a different project');
    const project = getProject(thread?.project_id ?? projectId);
    return { project, thread, cwd: thread?.worktree_path || project.cwd };
  }

  async function terminalAttach(input) {
    const identity = terminalIdentity(input);
    const { threadId } = identity;
    const { cwd, thread } = !threads.has(threadId) && !projections.has(threadId) && projects.has(threadId)
      ? context({ projectId: threadId }) : context({ threadId });
    const key = terminalKey(identity);
    terminalStreams.get(key)?.stop();
    let stream;
    stream = initialSnapshot(client, 'terminal.attach', {
      ...identity, cwd, worktreePath: thread?.worktree_path || null,
      ...terminalDimensions(input), restartIfNotRunning: true,
    }, event => {
      emit({ type: 'terminal_event', ...identity, event });
      return event.snapshot;
    }, error => {
      if (!stream || terminalStreams.get(key) !== stream) return;
      terminalStreams.delete(key);
      emit({ type: 'terminal_event', ...identity, event: { type: 'error', message: redactTokens(error.message) } });
    }, { isSnapshot: event => event.type === 'snapshot', timeoutMs: 8000 });
    terminalStreams.set(key, stream);
    try {
      return { ok: true, snapshot: await stream.promise };
    } catch (error) {
      stream.stop();
      if (terminalStreams.get(key) === stream) terminalStreams.delete(key);
      throw error;
    }
  }

  async function terminalCommand(command, payload) {
    await client.call('terminal.' + command, payload);
    return { ok: true };
  }

  async function terminalWrite(input) {
    validateTerminalData(input.data);
    return terminalCommand('write', { ...terminalIdentity(input), data: input.data });
  }

  async function terminalClose(input) {
    const identity = terminalIdentity(input);
    const key = terminalKey(identity);
    terminalStreams.get(key)?.stop();
    terminalStreams.delete(key);
    return terminalCommand('close', identity);
  }

  async function listTrackedItems(tag, key, sources, states, { projectId, state = 'open', query } = {}) {
    if (!states.includes(state)) throw new Error('Invalid ' + key + ' state');
    const search = typeof query === 'string' ? query.trim().slice(0, 200) : '';
    try {
      const result = await client.call(tag, {
        state, ...(projectId ? { projectId } : {}), limit: 40, ...(search ? { query: search } : {}),
      }, { timeoutMs: 20000 });
      return {
        ok: true,
        [key]: result?.[key] || result?.entries || result?.items || [],
        [sources]: result?.[sources] || [],
        error: '',
      };
    } catch (error) {
      const message = redactTokens(error.message);
      if (/not configured|no (?:.{0,60} )?(?:tracker|provider|integration|repository|remote)\b/i.test(message)) {
        return { ok: true, [key]: [], unavailableReason: message };
      }
      throw error;
    }
  }

  async function commentOnIssue({ body, ...ref }) {
    if (typeof body !== 'string' || !body.trim() || body.length > 65536) throw new Error('Invalid issue comment body');
    return client.call('issues.comment', { ...ref, body });
  }

  async function setIssueState({ state, ...ref }) {
    if (typeof state !== 'string' || !state.trim()) throw new Error('Issue state is required');
    return client.call('issues.setState', { ...ref, state });
  }

  async function runGitAction({ projectId, threadId, action, commitMessage }) {
    if (!['commit', 'commit_push', 'commit_push_pr'].includes(action)) throw new Error('Invalid stacked Git action');
    const { cwd } = context({ projectId, threadId });
    const message = typeof commitMessage === 'string' ? commitMessage.trim().slice(0, 10000) : '';
    return client.call('git.runStackedAction', {
      actionId: randomUUID(), cwd, action, ...(message ? { commitMessage: message } : {}),
      ...(threadId ? { threadId } : {}), ...(projectId ? { projectId } : {}),
    }, { timeoutMs: 45000 });
  }

  async function listScheduledTasks() {
    if (scheduledSnapshot) return scheduledSnapshot;
    if (!scheduledStream) {
      const isSnapshot = chunk => Array.isArray(chunk.tasks) && typeof chunk.timeZone === 'string';
      scheduledStream = initialSnapshot(client, 'scheduledTasks.subscribe', {}, chunk => {
        if (!isSnapshot(chunk)) return;
        const { tasks, timeZone } = chunk;
        scheduledSnapshot = { ok: true, tasks, timeZone };
        emit({ type: 'scheduled_tasks_updated', tasks, timeZone });
        return scheduledSnapshot;
      }, () => {
        scheduledSnapshot = null;
        scheduledStream = null;
      }, { isSnapshot });
    }
    const stream = scheduledStream;
    try {
      return await stream.promise;
    } catch (error) {
      stream.stop();
      if (scheduledStream === stream) scheduledStream = null;
      throw error;
    }
  }

  async function upsertScheduledTask(input) {
    const { id, projectId, schedule } = input;
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
    if (!title || !prompt) throw new Error('Scheduled task title and prompt are required');
    getProject(projectId);
    const validSchedule = (
      schedule?.type === 'interval' && Number.isInteger(schedule.everyMs) && schedule.everyMs >= 60000
      || schedule?.type === 'fixed_time' && typeof schedule.timeOfDay === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(schedule.timeOfDay)
      || schedule?.type === 'once' && typeof schedule.runAt === 'string' && Number.isFinite(Date.parse(schedule.runAt))
    );
    if (!validSchedule) throw new Error('Invalid scheduled task schedule');
    return client.call('scheduledTasks.upsert', {
      ...(id != null ? { id } : {}), title, prompt, projectId, schedule,
      ...(input.threadId != null ? { threadId: input.threadId } : {}),
      modelSelection: modelSelection(input), workspaceStrategy: input.workspaceStrategy || { type: 'root' },
      runtimeMode: input.runtimeMode || 'full-access', interactionMode: input.interactionMode || 'default',
      threadMode: input.threadMode || 'new_thread', enabled: input.enabled !== false, ...author,
    }, { timeoutMs: 15000 });
  }

  const worktreeDirectory = worktreesRoot ?? (baseDir ? path.join(baseDir, 'mineradio-worktrees') : null);

  async function createWorktreeThread(input) {
    const project = getProject(input.projectId);
    const options = settings();
    const worktree = await gitService.createWorktree(project.cwd, {
      branchName: input.branchName, baseRef: input.baseRef, worktreesRoot: worktreeDirectory,
      branchNamePrefix: options.branchNamePrefix, startFromOrigin: options.newWorktreesStartFromOrigin,
    });
    try {
      return { thread: await createThread({ ...input, ...worktree }), ...worktree };
    } catch (error) {
      try {
        await gitService.removeWorktree(project.cwd, worktree.worktreePath, { worktreesRoot: worktreeDirectory });
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Could not finish creating the worktree thread');
      }
      throw error;
    }
  }

  async function removeWorktree({ threadId, force }) {
    const { project, thread } = context({ threadId });
    if (!thread.worktree_path) return withDraft(thread);
    if (thread.status !== 'idle') await interruptTurn(threadId);
    const runs = scriptRunner?.list(project.id).filter(run => run.status === 'running' && run.cwd === thread.worktree_path) ?? [];
    await Promise.all(runs.map(run => scriptRunner.stop(run.id)));
    await gitService.removeWorktree(project.cwd, thread.worktree_path, { worktreesRoot: worktreeDirectory, force });
    return updateThread(threadId, { worktreePath: null, branch: null });
  }

  async function updateProjectScripts({ projectId, scripts }) {
    getProject(projectId);
    if (!Array.isArray(scripts) || scripts.length > 12) throw new Error('Expected up to 12 project scripts');
    const ids = new Set();
    const clean = scripts.map(script => {
      const values = Object.fromEntries(Object.entries({ id: 120, name: 120, command: 8000, previewUrl: 2048 })
        .map(([field, max]) => {
          const value = field === 'previewUrl' ? script?.[field] ?? '' : script?.[field];
          if (typeof value !== 'string' || value.includes('\0') || value.length > max ||
              (!value.trim() && field !== 'previewUrl')) throw new Error('Invalid script ' + field);
          return [field, value.trim()];
        }));
      if (ids.has(values.id)) throw new Error('Duplicate script id');
      ids.add(values.id);
      return values;
    });
    const project = mapShellProject(await mutateProject('project.update', { projectId, scripts: clean, updatedAt: stamp() }));
    projects.set(project.id, project);
    return project;
  }

  function runProjectScript({ projectId, scriptId, threadId }) {
    const { project, cwd } = context({ projectId, threadId });
    const script = project.scripts.find(item => item.id === scriptId);
    if (!script) throw new Error('Project script not found');
    return scriptRunner.start({ ...script, projectId: project.id, scriptId, cwd });
  }

  async function openProjectFile(input, fileShell = shell) {
    const file = resolveSafeProjectFile(context(input).cwd, input.filePath);
    const revealed = Boolean(input.reveal || file.forceReveal);
    if (fileShell) {
      if (revealed) fileShell.showItemInFolder(file.path);
      else {
        const error = await fileShell.openPath(file.path);
        if (error) throw new Error(redactTokens(error));
      }
    }
    return { ok: true, path: file.path, relPath: file.relPath, revealed };
  }

  function saveDraft({ threadId, text }) {
    const thread = getThread(threadId);
    if (typeof text !== 'string') throw new TypeError('Draft text must be a string');
    store.updateSettings({ [draftKey]: { ...settings()[draftKey], [threadId]: text } });
    return withDraft(thread);
  }

  function saveStash({ projectId, title, text }) {
    const project = getProject(projectId);
    if (typeof text !== 'string' || !text.trim()) throw new Error('Stash text is required');
    if (title != null && typeof title !== 'string') throw new TypeError('Stash title must be a string');
    // The stash table references local project rows.
    if (store.listProjects && !store.listProjects().some(item => item.id === projectId)) {
      store.createProject({ id: project.id, name: project.name, cwd: project.cwd });
    }
    return store.createStash({ projectId, title: (title?.trim() || text.trim().split(/\r?\n/, 1)[0]).slice(0, 120), text });
  }

  async function editAndResend({ threadId, messageId, content, attachments }) {
    const snapshot = await readThread(threadId);
    const target = messageId ? snapshot.messages.find(message => message.id === messageId) : null;
    const text = typeof content === 'string' && content.trim() ? content : target?.content || '';
    if (!text.trim() && !attachments?.length) throw new Error('Message content is required');
    return sendTurn({ threadId, content: text, attachments: attachments ?? target?.attachments });
  }

  async function regenerateTurn({ threadId }) {
    const snapshot = await readThread(threadId);
    const lastUser = snapshot.messages.findLast(message => message.role === 'user');
    if (!lastUser) throw new Error('No user message available to regenerate');
    return sendTurn({ threadId, content: lastUser.content, attachments: lastUser.attachments });
  }

  async function spawnSubagent({ parentThreadId, prompt, role, provider, model }) {
    const parent = getThread(parentThreadId);
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Subagent prompt is required');
    const title = (role ? `[${role}] ` : '') + prompt.trim().split(/\r?\n/, 1)[0].slice(0, 60);
    const child = await createThread({
      projectId: parent.project_id, title,
      provider: provider || parent.provider, model: model || parent.model,
      runtimeMode: parent.runtime_mode, interactionMode: parent.interaction_mode,
      branch: parent.branch || null, worktreePath: parent.worktree_path || null,
    });
    await sendTurn({ threadId: child.id, content: prompt, provider: child.provider, model: child.model });
    return child;
  }

  async function cancelQueuedMessage({ threadId, itemId }) {
    const thread = getThread(threadId);
    if (itemId) await dispatch('run.interrupt', { threadId: thread.id, runId: itemId });
    return { ok: true };
  }

  async function steerQueuedMessage({ threadId, itemId }) {
    const thread = getThread(threadId);
    if (!itemId || !thread.active_run_id) return { ok: false };
    await dispatch('queued-message.promote-to-steer', {
      threadId: thread.id, queuedRunId: itemId, targetRunId: thread.active_run_id,
    });
    return { ok: true };
  }

  function dispose() {
    if (closing) return closing;
    connected = false;
    shellStream?.stop();
    threadStream?.stop();
    for (const stream of terminalStreams.values()) stream.stop();
    terminalStreams.clear();
    scheduledStream?.stop();
    scheduledStream = null;
    scheduledSnapshot = null;
    stopStatusListener?.();
    closing = Promise.resolve(client?.dispose());
    return closing;
  }

  return {
    connect, getConnectionStatus, refreshCapabilities, getCapabilities: () => capabilities, getT3Settings, updateT3Settings,
    getBootstrap: () => ({
      projects: [...projects.values()], threads: [...threads.values()].map(withDraft),
      capabilities, settings: Object.fromEntries(Object.entries(settings()).filter(([key]) => !key.startsWith('t3Drafts:'))),
      pendingRequests: pendingRequests(), queues: {},
    }),
    readThread, createProject, deleteProject, createThread, updateThread, deleteThread,
    scanAgentSessions, importAgentSession, listAcpSessions, importAcpSession,
    sendTurn, editAndResend, regenerateTurn, interruptTurn, respondRequest, spawnSubagent, getAttachmentPreview,
    cancelSubagent: childThreadId => interruptTurn(childThreadId),
    cancelQueuedMessage, steerQueuedMessage,
    forkThread, clearThread, compactThread: ({ threadId }) => sendTurn({ threadId, text: '/compact' }),
    getGitInfo: input => gitService.getGitInfo(context(input).cwd),
    getGitDiff: input => gitService.getGitDiff(context(input).cwd),
    searchProjectFiles: input => listProjectFiles(context(input).cwd, input.query, input.limit),
    openProjectFile, createWorktreeThread, removeWorktree, updateProjectScripts, runProjectScript,
    readProjectFile: input => readSafeProjectFile(context(input).cwd, input.filePath),
    listOpenInTargets,
    openProjectIn: (input, fileShell = shell) => openProjectIn(context(input).cwd, input.target, fileShell),
    terminalAttach, terminalWrite, terminalClose,
    terminalResize: input => terminalCommand('resize', { ...terminalIdentity(input), ...terminalDimensions(input) }),
    terminalClear: input => terminalCommand('clear', terminalIdentity(input)),
    listPullRequests: input => listTrackedItems('pullRequests.list', 'pullRequests', 'providers', ['open', 'closed', 'merged', 'all'], input),
    listIssues: input => listTrackedItems('issues.list', 'issues', 'trackers', ['open', 'closed', 'all'], input),
    readIssue: ref => client.call('issues.detail', ref, { timeoutMs: 15000 }),
    commentOnIssue, setIssueState, runGitAction,
    listScheduledTasks, upsertScheduledTask,
    setScheduledTaskEnabled: ({ id, enabled }) => client.call('scheduledTasks.setEnabled', { id, enabled: Boolean(enabled) }),
    deleteScheduledTask: ({ id }) => client.call('scheduledTasks.delete', { id }),
    runScheduledTaskNow: ({ id }) => client.call('scheduledTasks.runNow', { id }),
    stopProjectScript: ({ runId }) => scriptRunner.stop(runId),
    listScriptRuns: projectId => scriptRunner?.list(projectId) ?? [],
    saveDraft, listStashes: projectId => { getProject(projectId); return store.listStashes(projectId); },
    saveStash, deleteStash: id => store.deleteStash(id),
    updateSettings: patch => store.updateSettings(patch), saveAttachment: input => store.saveAttachment(input),
    dispose, close: dispose,
  };
}

module.exports = {
  mapServerConfigToCapabilities, mapShellProject, mapShellThread, mapThreadProjection, createT3ServerBridge,
  mapServerProvidersSummary, sanitizeT3SettingsForRenderer, sanitizeT3SettingsPatch,
  terminalIdentity, terminalKey, terminalDimensions, validateTerminalData,
};
