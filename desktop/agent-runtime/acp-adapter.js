'use strict';

const { spawn } = require('node:child_process');
const { access, readFile } = require('node:fs/promises');
const { win32 } = require('node:path');
const { pathToFileURL } = require('node:url');
const { createIdleClientPool, createJsonRpcStdio, findCommand, resolveProxyEnv } = require('./jsonrpc-stdio');
const { mergeCustomModels } = require('./codex-adapter');

const defaultAcpModels = [
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon', reasoningEfforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', reasoningEfforts: ['low', 'medium', 'high'] },
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon', reasoningEfforts: [] },
  { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', reasoningEfforts: ['low', 'medium', 'high'] },
];

function isAgy(command) {
  return /^agy(?:\.(?:exe|cmd))?$/i.test(win32.basename(command || ''));
}

async function authenticatedRequest(client, method, params, timeout) {
  try {
    return await client.request(method, params, timeout);
  } catch (error) {
    if (/Authentication required/i.test(error.message) || error.code === -32000) {
      throw new Error('Antigravity / ACP 尚未登录认证：请点击「设置 → 模型与提供商 → Antigravity 登录」或在终端运行 agy acp --login 完成登录。');
    }
    throw error;
  }
}

function availableOptions(optionState, direct, idField) {
  const options = direct || optionState || [];
  return options.flatMap(option => option.options || [option]).map(option => ({
    id: option[idField] || option.value || option.id,
    label: option.name || option.label || option[idField] || option.value || option.id,
  }));
}

function advertisedModels(info) {
  const config = info.configOptions?.find(option => option.category === 'model' || option.id === 'model');
  return availableOptions(config?.options, info.models?.availableModels || (Array.isArray(info.models) && info.models) ||
    info.availableModels, 'modelId').map(model => ({ ...model, reasoningEfforts: [] }));
}

async function promptBlocks(text, attachments) {
  const blocks = text ? [{ type: 'text', text }] : [];
  for (const attachment of attachments) {
    const mimeType = attachment.mimeType || 'application/octet-stream';
    const data = (await readFile(attachment.path)).toString('base64');
    if (attachment.isImage || /^image\//i.test(mimeType)) {
      blocks.push({ type: 'image', data, mimeType });
    } else {
      blocks.push({ type: 'resource', resource: { uri: pathToFileURL(attachment.path).href, mimeType, blob: data } });
    }
  }
  return blocks;
}

function toolActivity(tools, update) {
  const id = update.toolCallId;
  if (!id) return;
  const payload = { ...tools.get(id), ...update };
  tools.set(id, payload);
  const status = { pending: 'running', in_progress: 'running', completed: 'completed', failed: 'failed' };
  const content = payload.content?.flatMap(entry => {
    if (entry.type === 'diff') return [entry.path];
    return entry.content?.text ? [entry.content.text] : [];
  }).join('\n');
  return {
    id, kind: payload.kind || 'tool_call', title: payload.title || 'Tool call',
    status: status[payload.status] || 'running', detail: content || '', payload,
  };
}

function sessionUpdate(update, onEvent, tools) {
  const chunkTypes = { agent_message_chunk: 'assistant_delta', agent_thought_chunk: 'reasoning_delta' };
  const type = update.sessionUpdate;
  if (Object.hasOwn(chunkTypes, type)) {
    if (update.content?.type === 'text') onEvent?.({ type: chunkTypes[type], delta: update.content.text });
  } else if (type === 'plan') {
    const delta = (update.entries || []).map(entry => '- [' + (entry.status === 'completed' ? 'x' : ' ') +
      '] ' + entry.content).join('\n');
    onEvent?.({ type: 'plan_delta', delta, replace: true });
  } else if (type === 'tool_call' || type === 'tool_call_update') {
    const activity = toolActivity(tools, update);
    if (activity) onEvent?.({ type: 'activity', activity });
  }
}

function permissionOutcome(options, response) {
  const decision = typeof response === 'string' ? response : response?.decision;
  const optionId = response?.optionId || (typeof response === 'string' ? response : undefined);
  const kinds = { accept: 'allow_once', acceptForSession: 'allow_always', decline: 'reject_once' };
  const chosen = options.find(option => option.optionId === optionId) ||
    options.find(option => option.kind === kinds[decision] && Object.hasOwn(kinds, decision)) ||
    (decision === 'acceptForSession' && options.find(option => option.kind === 'allow_once')) ||
    ((decision === 'acceptForSession' || decision === 'accept') &&
      options.find(option => typeof option.kind === 'string' && !option.kind.startsWith('reject')));
  return { outcome: chosen ? { outcome: 'selected', optionId: chosen.optionId } : { outcome: 'cancelled' } };
}

function schemaQuestions(schema) {
  return Object.entries(schema?.properties || {}).map(([id, field]) => ({
    id, header: field.title || id, question: field.description || field.title || id,
    isOther: false, isSecret: field.format === 'password',
    options: field.enum?.map(value => ({ label: String(value), description: '' })) || null,
  }));
}

async function serverRequest(method, params, onServerRequest) {
  if (method === 'session/request_permission') {
    const options = params.options || [];
    const response = await onServerRequest?.({
      kind: 'approval', method, title: params.toolCall?.title || 'Approve tool call',
      itemId: params.toolCall?.toolCallId, options, payload: params,
    });
    return permissionOutcome(options, response);
  }
  if (method === 'elicitation/create') {
    const response = await onServerRequest?.({
      kind: 'question', method, title: params.message || 'User input',
      questions: params.questions || schemaQuestions(params.requestedSchema), payload: params,
    });
    if (params.requestedSchema) {
      if (!response?.answers || !Object.keys(response.answers).length) return { action: 'cancel' };
      const content = Object.fromEntries(Object.entries(response.answers).map(([id, value]) => {
        const answers = value.answers || [];
        const type = params.requestedSchema.properties?.[id]?.type;
        let answer = answers[0];
        if (type === 'array') answer = answers;
        if (type === 'boolean') answer = answer === 'true';
        if (type === 'number' || type === 'integer') answer = Number(answer);
        return [id, answer];
      }));
      return { action: 'accept', content };
    }
    return { answers: response?.answers ?? {} };
  }
  throw Object.assign(new Error('Unsupported ACP request: ' + method), { code: -32601 });
}

function createAcpAdapter({ settings = {}, spawnSpec } = {}) {
  const pool = createIdleClientPool();
  let launchSpec;
  function spec() {
    return launchSpec ??= (async () => {
      const configured = settings.acpCommand;
      const command = spawnSpec ? spawnSpec.command : configured
        ? (/[\\/]/.test(configured) ? configured : (await findCommand(configured)) || configured)
        : (await findCommand('antigravity-acp')) || (await findCommand('agy'));
      const configuredArgs = spawnSpec?.args ?? settings.acpArgs;
      const args = Array.isArray(configuredArgs) ? configuredArgs : [];
      return { ...spawnSpec, command, args: isAgy(command) && !args.includes('acp') ? ['acp', ...args] : args };
    })();
  }

  function initialize(client) {
    return client.request('initialize', { protocolVersion: 1, clientCapabilities: {} }, 10_000);
  }

  async function probe({ signal } = {}) {
    let command;
    let args = [];
    let client;
    const cancel = () => client?.dispose();
    try {
      const launch = await spec();
      const env = await resolveProxyEnv(process.env, launch.env, { skipSystemLookup: Boolean(spawnSpec) });
      signal?.throwIfAborted();
      command = launch.command;
      args = launch.args || [];
      if (!command) throw new Error('ACP command not found');
      client = createJsonRpcStdio({ ...launch, env, replaceEnv: true });
      signal?.addEventListener('abort', cancel, { once: true });
      const info = await initialize(client);
      const models = advertisedModels(info);
      return {
        available: true, command, args,
        models: mergeCustomModels(models.length ? models : defaultAcpModels, settings.acpCustomModels),
        authMethods: info.authMethods || [], error: null,
      };
    } catch (error) {
      return { available: false, command: command ?? null, args, models: [], error: error.message };
    } finally {
      signal?.removeEventListener('abort', cancel);
      client?.dispose();
    }
  }

  async function ensureSession(thread, cwd, client, info) {
    if (!client) {
      const launch = await spec();
      if (!launch.command) throw new Error('ACP command not found');
      const connection = createJsonRpcStdio(launch);
      try {
        return await ensureSession(thread, cwd, connection, await initialize(connection));
      } finally {
        connection.dispose();
      }
    }
    const params = { cwd, mcpServers: [] };
    if (thread.provider_thread_id) {
      const sessionId = thread.provider_thread_id;
      try {
        const resumed = await client.request('session/resume', { ...params, sessionId });
        return { ...resumed, sessionId: resumed?.sessionId || sessionId };
      } catch (error) {
        if (!client.isAlive()) throw error;
      }
      if (info.agentCapabilities?.loadSession) {
        try {
          const loaded = await client.request('session/load', { ...params, sessionId });
          return { ...loaded, sessionId: loaded?.sessionId || sessionId };
        } catch (error) {
          if (!client.isAlive()) throw error;
        }
      }
    }
    return authenticatedRequest(client, 'session/new', params);
  }

  async function applyConfig(client, session, info, thread) {
    const config = session.configOptions ?? info.configOptions ?? [];
    const values = [
      ['model', thread.model], ['thought_level', thread.reasoning_effort], ['mode', thread.interaction_mode],
    ];
    for (const [category, value] of values) {
      if (!value) continue;
      const option = config.find(item => item.category === category || item.id === category);
      const requested = category === 'mode' && value === 'default'
        ? (session.modes?.currentModeId ?? info.modes?.currentModeId ?? value) : value;
      const choices = option?.options?.flatMap(item => item.options || [item]);
      if (choices?.length && !choices.some(choice => choice.value === requested)) continue;
      try {
        await client.request('session/set_config_option', {
          sessionId: session.sessionId, configId: option?.id || category, value: requested,
        }, 5_000);
      } catch (error) {
        // Older providers and providers without the requested config ID may reject this method.
        if (error.code === -32601) return;
        if (error.code !== -32602) throw error;
      }
    }
  }

  const active = new Map();

  function interruptTurn({ sessionId }, client = active.get(sessionId)) {
    return client?.notify('session/cancel', { sessionId });
  }

  async function startTurn({
    thread, cwd, text, attachments = [], onEvent, onServerRequest, onStart, signal,
  }) {
    const launch = await spec();
    if (!launch.command) throw new Error('ACP command not found');
    const env = await resolveProxyEnv(process.env, launch.env, { skipSystemLookup: Boolean(spawnSpec) });
    signal?.throwIfAborted();
    const lease = pool.lease(launch, env);
    const { client } = lease;
    const tools = new Map();
    let sessionId;
    let sentPrompt = false;
    let cancelTimer;
    let outcome;

    function cancel() {
      if (!sentPrompt) {
        client.dispose();
        return;
      }
      try {
        interruptTurn({ sessionId }, client);
        cancelTimer = setTimeout(() => client.dispose(), 3_500);
      } catch {
        client.dispose();
      }
    }

    signal?.addEventListener('abort', cancel, { once: true });
    const stopReq = client.onRequest((method, params) => serverRequest(method, params, onServerRequest));
    const stopNotif = client.onNotification((method, params) => {
      if (sentPrompt && method === 'session/update' && params?.sessionId === sessionId && params.update) {
        sessionUpdate(params.update, onEvent, tools);
      }
    });

    try {
      const info = lease.reused ? lease.info : await initialize(client);
      lease.info = info;
      const session = await ensureSession(thread, cwd, client, info);
      sessionId = session.sessionId;
      if (!sessionId) throw new Error('ACP returned no session ID');
      active.set(sessionId, client);
      onStart?.({ providerThreadId: sessionId, sessionId });
      await applyConfig(client, session, info, thread);
      const prompt = await promptBlocks(text, attachments);
      signal?.throwIfAborted();
      sentPrompt = true;
      const result = await authenticatedRequest(client, 'session/prompt', { sessionId, prompt }, 2_147_483_647);
      outcome = { status: result.stopReason === 'cancelled' ? 'cancelled' : 'completed' };
      return outcome;
    } finally {
      clearTimeout(cancelTimer);
      signal?.removeEventListener('abort', cancel);
      stopNotif();
      stopReq();
      if (active.get(sessionId) === client) active.delete(sessionId);
      if (!signal?.aborted && outcome?.status === 'completed') pool.release(lease);
      else client.dispose();
    }
  }

  async function launchAcpLogin() {
    const launch = await spec();
    let command = isAgy(launch.command) ? launch.command : await findCommand('agy');
    if (command && !/[\\/]/.test(command)) command = await findCommand(command);
    if (!command) throw new Error('未找到 agy，请先安装 Antigravity CLI。');
    await access(command);

    const options = { detached: true, stdio: 'ignore' };
    const loginArgs = [command, 'acp', '--login'];
    let child;
    if (process.platform === 'win32') {
      if (!win32.isAbsolute(command) || /["%!&|<>^()\u0000-\u001f]/.test(command)) {
        throw new Error('Unsupported character in agy command path');
      }
      child = spawn('cmd.exe', ['/d', '/c', 'start', '"Antigravity Login"', '"' + command + '"', 'acp', '--login'],
        { ...options, windowsVerbatimArguments: true, windowsHide: true });
    } else if (process.platform === 'darwin') {
      child = spawn('osascript', [
        '-e', 'on run argv',
        '-e', 'tell application "Terminal" to do script ((quoted form of item 1 of argv) & " acp --login")',
        '-e', 'tell application "Terminal" to activate',
        '-e', 'end run', command,
      ], options);
    } else {
      const terminal = await findCommand('x-terminal-emulator') || await findCommand('xterm');
      if (!terminal) throw new Error('未找到终端程序，请在终端运行 agy acp --login。');
      child = spawn(terminal, ['-e', ...loginArgs], options);
    }
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    child.unref();
    return { ok: true, command, message: '已打开 Antigravity 登录窗口，完成登录后点击「重新探测」即可使用。' };
  }

  return { probe, ensureSession, startTurn, interruptTurn, launchAcpLogin, dispose: pool.dispose };
}

module.exports = { createAcpAdapter };
