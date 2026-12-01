'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { createServer } = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { createStore, saveAttachment } = require('./store');
const { createJsonRpcStdio, parseWindowsProxyServer, resolveProxyEnv } = require('./jsonrpc-stdio');
const { createAgentRuntime, registerAgentIpc, parseChatGptConversations } = require('./index');
const { createAcpAdapter } = require('./acp-adapter');
const { createOpenAiAdapter } = require('./openai-adapter');
const { createQueueManager } = require('./queue-manager');
const { listProjectFiles, resolveSafeProjectFile, readSafeProjectFile } = require('./workspace-files');
const { sanitizeBranchName, getGitInfo, getGitDiff, createWorktree, removeWorktree } = require('./git-service');
const { createScriptRunner } = require('./script-runner');
const { parseDesignPickPayload } = require('../preview-drawer');

function mockServer(provider, runtimeMode) {
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const path = require('node:path');
  const { createInterface } = require('node:readline');
  const lines = createInterface({ input: process.stdin });
  const sessionId = 'acp-session';
  const threadId = 'codex-thread';
  let turnSeq = 0;
  let turnId = 'codex-turn';
  const question = {
    id: 'format', header: 'Format', question: 'Which format?', isOther: true, isSecret: false,
    options: [{ label: 'Plain text', description: 'Use plain text' }, { label: 'Markdown', description: 'Use Markdown' }],
  };
  const permissionOptions = [
    { optionId: 'allow-one', kind: 'allow_once', name: 'Allow once' },
    { optionId: 'allow-session', kind: 'allow_always', name: 'Allow always' },
    { optionId: 'reject-one', kind: 'reject_once', name: 'Reject' },
  ];
  const answers = { format: { answers: ['Markdown'] } };
  let interrupted = false;
  let requestCancelled = false;
  let interruptible = false;
  let promptId;
  let initialized = false;
  let resumed = false;
  let recorded = false;
  const config = [];

  function recordTurnProcess() {
    if (recorded) return;
    recorded = true;
    const log = path.join(__dirname, provider + '-turn-processes.txt');
    fs.appendFileSync(log, 'start ' + process.pid + '\n');
    process.once('exit', code => fs.appendFileSync(log, 'exit ' + process.pid + ' ' + code + '\n'));
  }

  function send(frame) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\r\n');
  }

  const reply = (id, result = {}) => send({ id, result });
  const notify = (method, params) => send({ method, params });
  const request = (id, method, params) => send({ id, method, params });
  const codexNotify = (method, params) => notify(method, { threadId, turnId, ...params });
  const acpUpdate = (sessionUpdate, params) => notify('session/update', { sessionId, update: { sessionUpdate, ...params } });
  const acpChunk = (kind, text) => acpUpdate(kind, { content: { type: 'text', text } });
  const finishCodex = status => codexNotify('turn/completed', { turn: { id: turnId, status } });
  const finishCancellation = () => {
    if (!interrupted || !requestCancelled) return;
    if (provider === 'codex') finishCodex('interrupted');
    else reply(promptId, { stopReason: 'cancelled' });
  };

  function codex({ id, method, params, result }) {
    switch (method) {
      case 'initialize':
        assert(!initialized);
        assert.equal(params.clientInfo.name, 'mineradio-studio');
        assert.equal(params.clientInfo.version, '2.2.0');
        assert.equal(params.capabilities.experimentalApi, true);
        reply(id);
        return;
      case 'initialized':
        initialized = true;
        return;
      case 'model/list':
        assert(initialized);
        reply(id, { data: [{
          id: 'model-codex', displayName: 'Mock Codex',
          supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }],
        }], nextCursor: null });
        return;
      case 'thread/resume':
        assert.equal(params.threadId, threadId);
        resumed = true;
        reply(id, { thread: { id: threadId } });
        notify('thread/tokenUsage/updated', { threadId, turnId });
        return;
      case 'thread/start':
        assert(initialized);
        resumed = false;
        assert(params.cwd);
        {
          const expected = path.join(__dirname, 'expected-cwd.txt');
          if (fs.existsSync(expected)) assert.equal(path.normalize(params.cwd), fs.readFileSync(expected, 'utf8'));
        }
        assert.equal(params.approvalPolicy, runtimeMode === 'full-access' ? 'never' : 'on-request');
        assert.equal(params.sandbox, runtimeMode === 'full-access' ? 'danger-full-access' : 'workspace-write');
        reply(id, { thread: { id: threadId } });
        return;
      case 'turn/start': {
        assert.equal(params.threadId, threadId);
        assert(params.effort);
        recordTurnProcess();
        turnId = 'codex-turn-' + (++turnSeq);
        const text = params.input[0].text;
        if (text.includes('warm second turn')) assert(resumed);
        if (text.includes('edited with context')) {
          assert(!resumed);
          assert.match(text, /user: earlier context/);
          assert.match(text, /assistant: Live progress and completed/);
          assert.match(text, /Current user message:\nedited with context/);
          assert.equal(params.input[1].type, 'localImage');
        }
        if (text.includes('confirm compacted context')) {
          assert(!resumed);
          assert.match(text, /assistant: ## 会话上下文压缩摘要/);
          assert.match(text, /Current user message:\nconfirm compacted context/);
        }
        interruptible = text.split('\n\nCurrent user message:\n').at(-1).includes('hold for cancel');
        if (interruptible) assert(resumed);
        if (text.includes('stream with attachments')) {
          assert(text.startsWith('[Plan Mode]'));
          assert.match(text, /\[Attached file: .*note\.txt\]/);
          assert.equal(params.input[1].type, 'localImage');
          assert.match(params.input[1].path, /picture\.png$/);
          assert.equal(params.model, 'model-codex');
          assert.equal(params.effort, 'high');
        }
        if (text.includes('retry connection')) {
          codexNotify('error', { willRetry: true, error: { message: 'Temporary disconnect' } });
        }
        const cmd = { id: 'command-1', type: 'commandExecution', command: 'echo demo' };
        codexNotify('item/started', { item: cmd });
        for (const type of ['userMessage', 'agentMessage', 'reasoning', 'plan', 'fileChange']) {
          const item = type === 'fileChange'
            ? { id: type, type, changes: [{ path: 'src/workspace.js' }] }
            : { id: type, type };
          codexNotify('item/started', { item });
          codexNotify('item/completed', { item });
        }
        codexNotify('item/agentMessage/delta', { delta: 'Live progress' });
        reply(id, { turn: { id: turnId } });
        codexNotify('item/reasoning/summaryTextDelta', { delta: 'Reasoning summary' });
        codexNotify('item/plan/delta', { delta: '- Verify output' });
        codexNotify('item/commandExecution/outputDelta', { itemId: cmd.id, delta: 'demo\n' });
        if (runtimeMode === 'auto-accept-edits') {
          request('file-approval', 'item/fileChange/requestApproval', { threadId, turnId, itemId: 'fileChange' });
        } else {
          request('approval', 'item/commandExecution/requestApproval', {
            threadId, turnId, itemId: cmd.id, command: cmd.command, cwd: params.cwd, reason: 'Run the check',
          });
        }
        return;
      }
      case 'turn/interrupt':
        assert.deepEqual(params, { threadId, turnId });
        interrupted = true;
        reply(id);
        finishCancellation();
        return;
      default:
        if (id === 'file-approval') {
          assert.deepEqual(result, { decision: 'accept' });
          request('approval', 'item/commandExecution/requestApproval', {
            threadId, turnId, itemId: 'command-1', command: 'echo demo', reason: 'Run the check',
          });
        } else if (id === 'approval') {
          if (result.decision === 'cancel') {
            assert(interruptible || interrupted);
            requestCancelled = true;
            finishCancellation();
          } else {
            assert.equal(result.decision, runtimeMode === 'full-access' ? 'acceptForSession' : 'accept');
            codexNotify('item/completed', {
              item: { id: 'command-1', type: 'commandExecution', status: 'completed', aggregatedOutput: 'demo\n' },
            });
            request('question', 'item/tool/requestUserInput', { threadId, turnId, questions: [question] });
          }
        } else if (id === 'question') {
          assert.deepEqual(result.answers, answers);
          codexNotify('item/agentMessage/delta', { delta: ' and completed' });
          finishCodex('completed');
        } else {
          throw new Error('Unexpected Codex message: ' + JSON.stringify({ id, method }));
        }
    }
  }

  function acp({ id, method, params, result }) {
    switch (method) {
      case 'initialize':
        assert(!initialized);
        assert.deepEqual(params, { protocolVersion: 1, clientCapabilities: {} });
        initialized = true;
        reply(id, {
          protocolVersion: 1, models: { availableModels: [{ modelId: 'model-acp', name: 'Mock ACP' }] },
          modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] },
        });
        return;
      case 'session/resume':
        assert.equal(params.sessionId, sessionId);
        resumed = true;
        reply(id);
        return;
      case 'session/new':
        assert(initialized);
        resumed = false;
        assert(params.cwd);
        assert.deepEqual(params.mcpServers, []);
        reply(id, { sessionId });
        return;
      case 'session/set_config_option':
        assert.equal(params.sessionId, sessionId);
        config.push([params.configId, params.value]);
        reply(id, { configOptions: [] });
        return;
      case 'session/prompt':
        promptId = id;
        recordTurnProcess();
        assert.equal(params.sessionId, sessionId);
        assert.deepEqual(config.splice(0), [['model', 'model-acp'], ['thought_level', 'low'], ['mode', 'default']]);
        if (params.prompt[0].text === 'warm second turn') assert(resumed);
        interruptible = params.prompt[0].text.includes('hold for cancel');
        if (interruptible) assert(resumed);
        if (!interruptible) {
          assert.equal(params.prompt[1].type, 'image');
          assert.equal(params.prompt[1].data, 'AQID');
          const resource = params.prompt[2];
          assert.equal(resource.type, 'resource');
          assert.match(resource.resource.uri, /note\.txt$/);
          assert.equal(resource.resource.blob, 'bm90ZXM=');
        }
        acpChunk('agent_message_chunk', 'Working');
        acpChunk('agent_thought_chunk', 'Thinking');
        acpUpdate('plan', { entries: [{ content: 'Check', status: 'pending' }] });
        acpUpdate('plan', { entries: [{ content: 'Check', status: 'completed' }] });
        acpUpdate('tool_call', { toolCallId: 'tool', title: 'Read notes', kind: 'read', status: 'pending' });
        request('permission', 'session/request_permission', {
          sessionId, toolCall: { toolCallId: 'tool', title: 'Read notes' }, options: permissionOptions,
        });
        return;
      case 'session/cancel':
        assert.equal(params.sessionId, sessionId);
        interrupted = true;
        finishCancellation();
        return;
      default:
        if (id === 'permission') {
          if (interruptible) {
            assert.deepEqual(result, { outcome: { outcome: 'cancelled' } });
            requestCancelled = true;
            finishCancellation();
          } else {
            assert.deepEqual(result, { outcome: { outcome: 'selected', optionId: 'allow-session' } });
            acpUpdate('tool_call_update', { toolCallId: 'tool', status: 'completed' });
            request('elicitation', 'elicitation/create', { sessionId, questions: [question] });
          }
        } else if (id === 'elicitation') {
          assert.deepEqual(result.answers, answers);
          acpChunk('agent_message_chunk', ' finished');
          reply(promptId, { stopReason: 'end_turn' });
        } else {
          throw new Error('Unexpected ACP message: ' + JSON.stringify({ id, method }));
        }
    }
  }

  process.stdout.write('Mock provider initialized on stdio\n');
  lines.on('line', line => (provider === 'codex' ? codex : acp)(JSON.parse(line)));
}

function tempDirectory(t, cleanup) {
  const rawDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'studio agent runtime '));
  const directory = process.platform === 'win32' ? fs.realpathSync.native(rawDirectory) : fs.realpathSync(rawDirectory);
  t.after(async () => {
    await cleanup?.();
    try {
      fs.rmSync(directory, { force: true, recursive: true });
    } catch (error) {
      if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
      // Git writes read-only objects, which Electron's Node can leave behind on Windows.
      for (const entry of fs.readdirSync(directory, { recursive: true, withFileTypes: true })) {
        if (entry.isFile()) fs.chmodSync(path.join(entry.parentPath, entry.name), 0o600);
      }
      fs.rmSync(directory, { force: true, recursive: true, maxRetries: 2 });
    }
  });
  return directory;
}

function makeRuntime(t, { runtimeMode = 'approval-required', ...options } = {}) {
  let runtime;
  const directory = tempDirectory(t, () => runtime?.close());
  const script = path.join(directory, 'mock-provider.cjs');
  fs.writeFileSync(script, '(' + mockServer.toString() + ')(process.argv[2], process.argv[3]);\n');
  const spec = provider => ({ command: process.execPath, args: [script, provider, runtimeMode] });
  const emitter = new EventEmitter();
  const events = [];
  runtime = createAgentRuntime({
    userDataPath: directory, defaultCwd: directory,
    ...options,
    emitEvent(event) {
      events.push(event);
      emitter.emit('event', event);
    },
    testOverrides: { codexSpawnSpec: spec('codex'), acpSpawnSpec: spec('acp') },
  });
  function waitFor(predicate, from = 0) {
    const found = events.slice(from).find(predicate);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        emitter.off('event', listener);
        const completions = events.filter(event => event.type === 'message_upsert' && event.message.status === 'failed');
        reject(new Error('Timed out waiting for event. ' + completions.map(event => event.message.error_text).join('\n')));
      }, 5_000);
      function listener(event) {
        if (!predicate(event)) return;
        clearTimeout(timer);
        emitter.off('event', listener);
        resolve(event);
      }
      emitter.on('event', listener);
    });
  }
  return { runtime, directory, events, waitFor };
}

function attachments(runtime) {
  return [
    runtime.saveAttachment({ name: 'picture.png', dataBase64: 'AQID' }),
    runtime.saveAttachment({ name: 'note.txt', mimeType: 'text/plain', dataBase64: 'bm90ZXM=' }),
  ];
}

function turnEvent(type, assistantMessage, kind) {
  return event => event.type === type && (event.request?.messageId ?? event.messageId) === assistantMessage.id &&
    (!kind || event.request?.kind === kind);
}

async function completeCodexTurn({ runtime, waitFor }, { assistantMessage }) {
  const approval = await waitFor(turnEvent('request_pending', assistantMessage, 'approval'));
  assert(runtime.respondRequest(approval.request.id, { decision: 'accept' }));
  await answerQuestionAndComplete({ runtime, waitFor }, assistantMessage);
}

async function answerQuestionAndComplete({ runtime, waitFor }, assistantMessage) {
  const question = await waitFor(turnEvent('request_pending', assistantMessage, 'question'));
  assert(runtime.respondRequest(question.request.id, { answers: { format: { answers: ['Markdown'] } } }));
  assert.equal((await waitFor(turnEvent('turn_completed', assistantMessage))).status, 'completed');
}

test('SQLite CRUD, atomic deltas, cascade, settings, and safe attachment filenames', t => {
  const directory = tempDirectory(t);
  const databasePath = path.join(directory, 'workspace');
  const store = createStore(databasePath);
  try {
    const project = store.createProject({ name: 'Project', cwd: directory });
    assert.deepEqual(store.listProjects().map(row => row.id), [project.id]);
    assert.throws(() => store.createThread({ projectId: 'missing', title: 'Orphan' }), /FOREIGN KEY/);
    const thread = store.createThread({ projectId: project.id, title: 'Thread' });
    assert.equal(thread.provider, 'codex');
    assert.equal(store.getThread(thread.id).runtime_mode, 'full-access');
    assert.equal(store.updateThread(thread.id, { title: 'Renamed', runtimeMode: 'approval-required' }).runtime_mode, 'approval-required');
    assert.equal(store.listThreads(project.id)[0].title, 'Renamed');

    const attachment = store.saveAttachment({ name: '..\\..\\bad:name.png', dataBase64: 'AQID' });
    assert.equal(attachment.name, 'bad:name.png');
    assert.equal(attachment.isImage, true);
    assert.equal(path.dirname(attachment.path), path.join(databasePath, 'studio-attachments'));
    assert.equal(path.basename(attachment.path), attachment.id + '-bad_name.png');
    assert.deepEqual(fs.readFileSync(attachment.path), Buffer.from([1, 2, 3]));
    const copied = saveAttachment(databasePath, { sourcePath: attachment.path });
    assert.deepEqual(fs.readFileSync(copied.path), Buffer.from([1, 2, 3]));
    assert.throws(() => store.saveAttachment({ name: 'bad.txt', dataBase64: 'a?' }), /Invalid base64/);

    const input = store.createMessage({ threadId: thread.id, role: 'user', attachments: [attachment] });
    const message = store.createMessage({ threadId: thread.id, role: 'assistant', status: 'streaming' });
    store.appendMessageDelta(message.id, 'content', 'Hello ');
    store.appendMessageDelta(message.id, 'content', 'world');
    store.appendMessageDelta(message.id, 'reasoning', 'Reason');
    store.appendMessageDelta(message.id, 'planText', 'Plan');
    assert.equal(store.updateMessage(message.id, { status: 'completed' }).content, 'Hello world');
    const messages = store.listMessages(thread.id);
    assert.deepEqual(messages.map(row => row.id), [input.id, message.id]);
    assert.equal(messages[0].attachments[0].path, attachment.path);
    assert.equal(messages[1].reasoning, 'Reason');
    assert.equal(messages[1].plan_text, 'Plan');
    const activity = store.upsertActivity({ threadId: thread.id, messageId: message.id, kind: 'tool', title: 'Tool', payload: { key: 'value' } });
    store.upsertActivity({ id: activity.id, status: 'completed' });
    assert.deepEqual(store.listActivities(thread.id)[0].payload, { key: 'value' });
    assert.deepEqual(store.updateSettings({ acpArgs: ['serve'], codexPath: 'default' }),
      { acpArgs: ['serve'], codexPath: 'default' });
    assert.deepEqual(store.updateSettings({ codexPath: null }), { acpArgs: ['serve'], codexPath: null });
    assert(store.deleteProject(project.id));
    assert.equal(store.getThread(thread.id), undefined);
    assert.deepEqual(store.listMessages(thread.id), []);
    assert.deepEqual(store.listActivities(thread.id), []);
  } finally {
    store.close();
  }
  assert(fs.existsSync(path.join(databasePath, 'studio-agent.sqlite')));
  const reopened = createStore(databasePath);
  try {
    assert.deepEqual(reopened.getSettings(), { acpArgs: ['serve'], codexPath: null });
  } finally {
    reopened.close();
  }
  const memory = createStore(':memory:');
  try {
    const project = memory.createProject({ name: 'Memory', cwd: directory });
    const thread = memory.createThread({ projectId: project.id, title: 'Temporary' });
    assert(memory.deleteThread(thread.id));
  } finally {
    memory.close();
  }
});

test('migrates v1 runtime modes once and defaults new threads to full access on the legacy schema', t => {
  const directory = tempDirectory(t);
  const initial = createStore(directory);
  const project = initial.createProject({ name: 'Legacy', cwd: directory });
  const original = initial.createThread({ projectId: project.id, title: 'Existing thread' });
  const edits = initial.createThread({ projectId: project.id, title: 'Edit approvals' });
  initial.close();

  const legacy = new DatabaseSync(path.join(directory, 'studio-agent.sqlite'));
  try {
    legacy.exec(`
      ALTER TABLE threads DROP COLUMN runtime_mode;
      ALTER TABLE threads ADD COLUMN runtime_mode TEXT NOT NULL DEFAULT 'approval-required';
      PRAGMA user_version = 1;
    `);
    legacy.prepare("UPDATE threads SET runtime_mode = 'auto-accept-edits' WHERE id = ?").run(edits.id);
  } finally {
    legacy.close();
  }

  const unexpectedSeed = () => assert.fail('Versioned workspaces should not be seeded again');
  const migrated = createStore(directory);
  try {
    assert.equal(migrated.getThread(original.id).runtime_mode, 'approval-required');
    migrated.initializeWorkspace(unexpectedSeed);
    assert.equal(migrated.getThread(original.id).runtime_mode, 'full-access');
    assert.equal(migrated.getThread(edits.id).runtime_mode, 'auto-accept-edits');
    assert.equal(migrated.createThread({ projectId: project.id, title: 'New thread' }).runtime_mode, 'full-access');
    migrated.updateThread(original.id, { runtimeMode: 'approval-required' });
  } finally {
    migrated.close();
  }

  const reopened = createStore(directory);
  try {
    reopened.initializeWorkspace(unexpectedSeed);
    assert.equal(reopened.getThread(original.id).runtime_mode, 'approval-required');
  } finally {
    reopened.close();
  }
});

test('parses Windows proxy endpoints and rejects malformed settings', () => {
  const both = { http: 'http://127.0.0.1:7897', https: 'http://127.0.0.1:7897' };
  assert.deepEqual(parseWindowsProxyServer('127.0.0.1:7897'), both);
  assert.deepEqual(parseWindowsProxyServer('http://127.0.0.1:7897'), both);
  assert.deepEqual(parseWindowsProxyServer('http=127.0.0.1:7897;https=https://proxy.example:7898'), {
    http: 'http://127.0.0.1:7897', https: 'https://proxy.example:7898',
  });
  assert.deepEqual(parseWindowsProxyServer('http=127.0.0.1:7897;https=127.0.0.1:7897;socks=127.0.0.1:7898;ftp=127.0.0.1:7897'), both);
  for (const raw of ['', ' localhost:7897', 'localhost:\t7897', 'localhost:99999', 'http=localhost:7897;https=bad']) {
    assert.deepEqual(parseWindowsProxyServer(raw), {});
  }
});

test('cleans the proxy environment and falls back to enabled Windows settings', async () => {
  const base = { KEEP: 'base', HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: ' ' };
  const extra = { KEEP: 'override', http_proxy: ' ', https_proxy: '\t', all_proxy: '' };
  const settings = { ProxyEnable: '0x1', ProxyServer: '127.0.0.1:7897', ProxyOverride: '<local>;*.example.test' };
  const readRegistry = () => settings;
  assert.deepEqual(await resolveProxyEnv(base, extra, { readRegistry }), {
    KEEP: 'override', HTTP_PROXY: 'http://127.0.0.1:7897', HTTPS_PROXY: 'http://127.0.0.1:7897',
    NO_PROXY: 'localhost,127.0.0.1,::1,*.example.test',
  });
  assert.deepEqual(await resolveProxyEnv(base, extra, {
    readRegistry: () => ({ ...settings, ProxyEnable: 0 }),
  }), { KEEP: 'override' });
  const unexpectedRead = () => assert.fail('queried registry');
  assert.deepEqual(await resolveProxyEnv(base, { ...extra, hTtPs_PrOxY: 'http://explicit:80' }, {
    readRegistry: unexpectedRead,
  }), { KEEP: 'override', hTtPs_PrOxY: 'http://explicit:80' });
  assert.deepEqual(await resolveProxyEnv(base, extra, { skipSystemLookup: true, readRegistry: unexpectedRead }), {
    KEEP: 'override',
  });
  const bypass = await resolveProxyEnv({ no_proxy: 'existing.test' }, {}, { readRegistry });
  assert.equal(bypass.no_proxy, 'existing.test');
  assert(!Object.hasOwn(bypass, 'NO_PROXY'));
  const emptyBypass = await resolveProxyEnv({ NO_PROXY: '' }, {}, { readRegistry });
  assert.equal(emptyBypass.NO_PROXY, 'localhost,127.0.0.1,::1,*.example.test');
});

test('Windows batch launch preserves spaces and transports RPC', { skip: process.platform !== 'win32' }, async t => {
  const directory = tempDirectory(t);
  const script = path.join(directory, 'stdio echo.cjs');
  const launcher = path.join(directory, 'launch mock.cmd');
  fs.writeFileSync(script, [
    "require('node:readline').createInterface({ input: process.stdin }).on('line', line => {",
    '  const { id, params } = JSON.parse(line);',
    '  console.log(JSON.stringify({ id, result: { params, args: process.argv.slice(2) } }));',
    '});',
  ].join('\n'));
  fs.writeFileSync(launcher, '@echo off\r\n"' + process.execPath + '" %*\r\n');
  const client = createJsonRpcStdio({ command: launcher, args: [script, 'hello world'] });
  t.after(() => client.dispose());
  assert.deepEqual(await client.request('echo', { test: true }, 3_000), { params: { test: true }, args: ['hello world'] });
  assert.equal(client.isAlive(), true);
});

test('Codex models, streamed turn, approvals, questions, resume, and interrupt', { timeout: 20_000 }, async t => {
  const { runtime, events, waitFor } = makeRuntime(t);
  const { projects, threads } = runtime.getBootstrap();
  assert.equal(projects.length, 1);
  assert.equal(threads.length, 1);
  assert.deepEqual(runtime.readThread(threads[0].id).messages, []);
  await waitFor(event => event.type === 'capabilities_updated' && event.capabilities.codex.available);
  assert.deepEqual(runtime.getCapabilities().codex.models, [{
    id: 'model-codex', label: 'Mock Codex', reasoningEfforts: ['medium', 'high'],
  }]);
  const thread = runtime.createThread({
    projectId: projects[0].id, model: 'model-codex', reasoningEffort: 'high', interactionMode: 'plan',
    runtimeMode: 'approval-required',
  });
  const started = runtime.sendTurn({ threadId: thread.id, text: 'stream with attachments', attachments: attachments(runtime) });
  assert.equal(started.assistantMessage.status, 'streaming');
  const { request } = await waitFor(event => event.type === 'request_pending' && event.request.kind === 'approval');
  const waiting = runtime.readThread(thread.id);
  assert.equal(waiting.thread.status, 'waiting');
  assert.equal(waiting.thread.provider_thread_id, 'codex-thread');
  assert.equal(waiting.messages[1].content, 'Live progress');
  assert.equal(waiting.messages[1].reasoning, 'Reasoning summary');
  assert.equal(waiting.messages[1].plan_text, '- Verify output');
  assert.equal(request.command, 'echo demo');
  assert.equal(request.cwd, projects[0].cwd);
  assert.equal(runtime.getBootstrap().pendingRequests[0].id, request.id);
  assert(runtime.respondRequest(request.id, { decision: 'accept' }));
  assert.equal(runtime.respondRequest(request.id, { decision: 'accept' }), false);
  const question = (await waitFor(event => event.type === 'request_pending' && event.request.kind === 'question')).request;
  assert.deepEqual(question.questions[0].options.map(option => option.label), ['Plain text', 'Markdown']);
  assert(runtime.respondRequest(question.id, { answers: { format: 'Markdown' } }));
  assert.equal((await waitFor(event => event.type === 'turn_completed')).status, 'completed');
  const finished = runtime.readThread(thread.id);
  assert.equal(finished.thread.status, 'idle');
  assert.equal(finished.messages[1].content, 'Live progress and completed');
  assert.equal(finished.activities.find(item => item.kind === 'commandExecution').status, 'completed');
  assert.equal(finished.activities.find(item => item.kind === 'fileChange').status, 'completed');
  const ignored = new Set(['userMessage', 'agentMessage', 'reasoning', 'plan']);
  assert(!finished.activities.some(item => ignored.has(item.kind)));
  assert(!events.some(event => event.type === 'activity_upsert' && ignored.has(event.activity.kind)));
  assert.deepEqual(finished.pendingRequests, []);

  const from = events.length;
  runtime.sendTurn({ threadId: thread.id, text: 'hold for cancel' });
  await waitFor(event => event.type === 'request_pending', from);
  assert(runtime.interruptTurn({ threadId: thread.id }));
  assert.deepEqual(runtime.readThread(thread.id).pendingRequests, []);
  assert.equal((await waitFor(event => event.type === 'request_resolved', from)).status, 'cancelled');
  assert.equal((await waitFor(event => event.type === 'turn_completed', from)).status, 'cancelled');
  assert.equal(runtime.readThread(thread.id).messages.at(-1).status, 'cancelled');
});

test('ACP config, streaming, permission, elicitation, resume, and cancel', { timeout: 20_000 }, async t => {
  const { runtime, events, waitFor } = makeRuntime(t);
  await waitFor(event => event.type === 'capabilities_updated' && event.capabilities.acp.available);
  assert.equal(runtime.getCapabilities().acp.models[0].id, 'model-acp');
  const thread = runtime.createThread({
    projectId: runtime.getBootstrap().projects[0].id, provider: 'acp', model: 'model-acp', reasoningEffort: 'low',
    runtimeMode: 'approval-required',
  });
  runtime.sendTurn({ threadId: thread.id, text: 'stream with attachments', attachments: attachments(runtime) });
  const { request } = await waitFor(event => event.type === 'request_pending' && event.request.kind === 'approval');
  const waiting = runtime.readThread(thread.id);
  assert.equal(waiting.thread.provider_thread_id, 'acp-session');
  assert.equal(waiting.messages[1].content, 'Working');
  assert.equal(waiting.messages[1].reasoning, 'Thinking');
  assert.equal(waiting.messages[1].plan_text, '- [x] Check');
  assert.equal(waiting.activities.find(item => item.kind === 'read').status, 'running');
  assert(runtime.respondRequest(request.id, { decision: 'acceptForSession' }));
  const question = (await waitFor(event => event.type === 'request_pending' && event.request.kind === 'question')).request;
  assert(runtime.respondRequest(question.id, { answers: { format: ['Markdown'] } }));
  assert.equal((await waitFor(event => event.type === 'turn_completed')).status, 'completed');
  const completed = runtime.readThread(thread.id);
  assert.equal(completed.messages[1].content, 'Working finished');
  assert.equal(completed.activities.find(item => item.kind === 'read').status, 'completed');

  const from = events.length;
  runtime.sendTurn({ threadId: thread.id, text: 'hold for cancel' });
  await waitFor(event => event.type === 'request_pending', from);
  assert(runtime.interruptTurn(thread.id));
  assert.equal((await waitFor(event => event.type === 'turn_completed', from)).status, 'cancelled');
  assert.deepEqual(runtime.getBootstrap().pendingRequests, []);
});

test('Codex reports connection retry and recovery without failing the turn', { timeout: 20_000 }, async t => {
  const context = makeRuntime(t);
  const { runtime, events } = context;
  const thread = runtime.createThread({
    projectId: runtime.getBootstrap().projects[0].id, model: 'model-codex', reasoningEffort: 'high',
    runtimeMode: 'approval-required',
  });
  await completeCodexTurn(context, runtime.sendTurn({ threadId: thread.id, text: 'retry connection' }));
  const retries = events.filter(event => event.type === 'activity_upsert' && event.activity.kind === 'status')
    .map(({ activity: { id, title, status, detail } }) => ({ id, title, status, detail }));
  assert.equal(retries.length, 2);
  assert.match(retries[0].id, /:retry$/);
  assert.deepEqual(retries, [
    { id: retries[0].id, title: '连接重试中', status: 'running', detail: 'Temporary disconnect' },
    { id: retries[0].id, title: '连接已恢复', status: 'completed', detail: '' },
  ]);
});

for (const provider of ['codex', 'acp']) {
  test(provider + ' reuses its initialized turn process and closes it on shutdown', { timeout: 20_000 }, async t => {
    const context = makeRuntime(t);
    const { directory, runtime, waitFor } = context;
    const acp = provider === 'acp';
    const thread = runtime.createThread({
      projectId: runtime.getBootstrap().projects[0].id, provider, model: 'model-' + provider,
      reasoningEffort: acp ? 'low' : 'high', runtimeMode: 'approval-required',
    });
    for (const text of ['warm first turn', 'warm second turn']) {
      const turn = runtime.sendTurn({
        threadId: thread.id, text, attachments: acp ? attachments(runtime) : [],
      });
      if (acp) {
        const { request } = await waitFor(turnEvent('request_pending', turn.assistantMessage, 'approval'));
        assert(runtime.respondRequest(request.id, { decision: 'acceptForSession' }));
        await answerQuestionAndComplete(context, turn.assistantMessage);
      } else {
        await completeCodexTurn(context, turn);
      }
    }
    const log = path.join(directory, provider + '-turn-processes.txt');
    const beforeClose = fs.readFileSync(log, 'utf8');
    assert.match(beforeClose, /^start \d+\n$/);
    await runtime.close();
    const pid = beforeClose.trim().split(' ')[1];
    assert.equal(fs.readFileSync(log, 'utf8'), beforeClose + 'exit ' + pid + ' 0\n');
  });
}

test('full access auto-approves Codex and ACP requests and still waits for user questions', { timeout: 20_000 }, async t => {
  const fixture = makeRuntime(t, { runtimeMode: 'full-access' });
  const { runtime, events } = fixture;
  const [codex] = runtime.getBootstrap().threads;
  assert.equal(codex.title, '新建会话');
  const acp = runtime.createThread({
    projectId: codex.project_id, provider: 'acp', model: 'model-acp', reasoningEffort: 'low',
  });
  for (const thread of [codex, acp]) {
    assert.equal(thread.runtime_mode, 'full-access');
    const { assistantMessage } = runtime.sendTurn({
      threadId: thread.id, text: 'auto-approve with attachments', attachments: attachments(runtime),
    });
    await answerQuestionAndComplete(fixture, assistantMessage);
    assert(!events.some(turnEvent('request_pending', assistantMessage, 'approval')));
    assert.deepEqual(runtime.readThread(thread.id).pendingRequests, []);
  }
});

test('auto-accept-edits automatically approves Codex file changes and waits for command approval', { timeout: 20_000 }, async t => {
  const fixture = makeRuntime(t, { runtimeMode: 'auto-accept-edits' });
  const { runtime, events, waitFor } = fixture;
  const { id: threadId } = runtime.getBootstrap().threads[0];
  runtime.updateThread(threadId, { runtimeMode: 'auto-accept-edits' });
  const { assistantMessage } = runtime.sendTurn({ threadId, text: 'edit files, then run a command' });
  const isApproval = turnEvent('request_pending', assistantMessage, 'approval');
  const { request } = await waitFor(isApproval);
  assert.equal(request.method, 'item/commandExecution/requestApproval');
  assert(runtime.respondRequest(request.id, { decision: 'accept' }));
  await answerQuestionAndComplete(fixture, assistantMessage);
  assert.deepEqual(events.filter(isApproval).map(event => event.request.id), [request.id]);
});

test('subagent progress and waiting state reach the parent activity and cancellation clears requests', { timeout: 20_000 }, async t => {
  const { runtime, events, waitFor } = makeRuntime(t);
  const parent = runtime.updateThread(runtime.getBootstrap().threads[0].id, { runtimeMode: 'approval-required' });
  const { childThreadId, activity } = runtime.spawnSubagent({
    parentThreadId: parent.id, title: 'Read notes', role: 'research', prompt: 'delegated work',
  });
  const child = runtime.readThread(childThreadId).thread;
  assert.equal(child.project_id, parent.project_id);
  assert.equal(child.parent_thread_id, parent.id);
  assert.equal(child.role, 'research');
  assert.equal(activity.status, 'running');
  await waitFor(event => event.type === 'activity_upsert' && event.activity.id === activity.id &&
    event.activity.payload.summary === 'Live progress' && event.activity.status === 'running');
  const { request } = await waitFor(event => event.type === 'request_pending' && event.threadId === childThreadId);
  assert.equal(runtime.readThread(parent.id).activities[0].status, 'waiting');
  assert.equal(runtime.readThread(parent.id).subagents[0].id, childThreadId);
  assert(events.some(event => event.type === 'thread_updated' && event.threadId === parent.id));
  assert(runtime.cancelSubagent(childThreadId));
  assert.equal(runtime.respondRequest(request.id, { decision: 'accept' }), false);
  await waitFor(event => event.type === 'turn_completed' && event.threadId === childThreadId);
  const card = runtime.readThread(parent.id).activities[0];
  assert.equal(card.status, 'cancelled');
  assert.equal(card.payload.summary, 'Live progress');
  assert.deepEqual(runtime.getBootstrap().pendingRequests, []);
});

test('ChatGPT parser follows the current branch, filters messages and stops on cycles', () => {
  const node = (parent, role, content) => ({ parent, message: { author: { role }, content } });
  const flat = { messages: [{ role: 'user', content: 'Flat question' }, { role: 'assistant', content: 'Flat answer' }] };
  const rawText = JSON.stringify({ conversations: [
    { title: ' Active branch ', current_node: 'answer', mapping: {
      root: node(null, 'system', { parts: ['skip'] }),
      question: node('root', 'user', { parts: ['First', ' ', { asset_pointer: 'file' }, 'second'] }),
      empty: node('question', 'assistant', { parts: [' '] }),
      answer: node('empty', 'assistant', { text: 'Selected answer' }),
      alternate: node('question', 'assistant', { text: 'Alternate answer' }),
    } },
    { title: 'Cycle', current_node: 'second', mapping: {
      first: node('second', 'user', { text: 'Cycle question' }),
      second: node('first', 'assistant', { parts: ['Cycle answer'] }),
    } },
    flat,
    { messages: [{ role: 'system', content: 'skip' }, { role: 'user', content: ' ' }] },
    null,
  ] });
  assert.deepEqual(parseChatGptConversations(rawText), {
    conversations: [
      { title: 'Active branch', messages: [
        { role: 'user', content: 'First\nsecond' }, { role: 'assistant', content: 'Selected answer' },
      ] },
      { title: 'Cycle', messages: [
        { role: 'user', content: 'Cycle question' }, { role: 'assistant', content: 'Cycle answer' },
      ] },
      { title: 'ChatGPT 会话', messages: flat.messages },
    ],
    skippedCount: 2,
  });
  const capped = parseChatGptConversations(JSON.stringify(Array(201).fill(flat)));
  assert.equal(capped.conversations.length, 200);
  assert.equal(capped.skippedCount, 1);
  assert.throws(() => parseChatGptConversations([]), /JSON 文本/);
  assert.throws(() => parseChatGptConversations('{"private example"'), /无效的 JSON/);
  assert.throws(() => parseChatGptConversations('{}'), /缺少会话数组/);
  assert.throws(() => parseChatGptConversations('界'.repeat(18 * 1024 * 1024)), /50 MB/);
});

test('ChatGPT import persists ordered multi-turn conversations in the selected SQLite project', async t => {
  const { runtime, directory } = makeRuntime(t);
  const project = runtime.createProject({ cwd: path.join(directory, 'other'), name: 'Other project' });
  const messages = [
    { role: 'user', content: 'Question' }, { role: 'assistant', content: 'Answer' },
    { role: 'user', content: 'Follow-up' }, { role: 'assistant', content: 'Follow-up answer' },
  ];
  const rawText = JSON.stringify([{ title: 'Imported chat', messages }, { title: 'Empty' }]);
  assert.deepEqual(await runtime.importChatGptJson({ projectId: project.id, rawText }), {
    ok: true, importedCount: 1, skippedCount: 1, target: 'local', projectId: project.id,
  });
  await runtime.close();
  const store = createStore(directory);
  try {
    const [thread] = store.listThreads(project.id);
    assert.equal(store.listThreads(project.id).length, 1);
    assert.equal(thread.title, 'Imported chat');
    assert.equal(thread.provider, 'openai');
    assert.deepEqual(store.listMessages(thread.id).map(({ role, content }) => ({ role, content })), messages);
  } finally {
    store.close();
  }
});

test('registers the exact IPC channels, forwards events, and seeds only on first boot', { timeout: 20_000 }, async t => {
  const { runtime } = makeRuntime(t);
  const handlers = new Map();
  const forwarded = [];
  const opened = [];
  const trustedEvent = { sender: {} };
  let destroyed = false;
  const detach = registerAgentIpc({
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), removeHandler: channel => handlers.delete(channel) },
    dialog: { showOpenDialog: async (_win, { properties }) => ({
      canceled: false, filePaths: properties[0] === 'openDirectory' ? [runtime.getBootstrap().projects[0].cwd] : [],
    }) },
    shell: { openPath: file => { opened.push(file); return ''; } },
    runtime,
    isTrustedSender: event => event === trustedEvent,
    getMainWindow: () => ({
      isDestroyed: () => destroyed,
      webContents: { send: (channel, payload) => forwarded.push({ channel, payload }) },
    }),
  });
  t.after(detach);
  assert.deepEqual([...handlers.keys()], [
    'file-read', 'open-in-targets', 'project-open-in',
    'git-info', 'git-diff', 'worktree-thread-create', 'worktree-remove', 'draft-save',
    'stash-list', 'stash-save', 'stash-delete', 'project-scripts-update', 'script-run', 'script-stop', 'script-runs-list',
    'terminal-attach', 'terminal-write', 'terminal-resize', 'terminal-clear', 'terminal-close',
    'pr-list', 'issues-list', 'issue-detail', 'issue-comment', 'issue-set-state', 'git-stacked-action',
    'scheduled-tasks-list', 'scheduled-task-upsert', 'scheduled-task-set-enabled', 'scheduled-task-delete', 'scheduled-task-run-now',
    't3-settings-get', 't3-settings-update',
    'attachment-preview',
    'history-scan-agent', 'history-import-agent', 'history-list-acp', 'history-import-acp', 'history-import-chatgpt',
    'bootstrap', 'project-pick-folder', 'project-create', 'project-delete',
    'thread-create', 'thread-read', 'thread-update', 'thread-delete', 'turn-send', 'message-edit-resend',
    'turn-regenerate', 'turn-interrupt', 'request-respond', 'subagent-spawn', 'subagent-cancel', 'settings-update',
    'capabilities-refresh', 'openai-fetch-models', 'acp-login', 'attachment-pick', 'attachment-save',
    'queue-cancel', 'queue-steer', 'thread-fork', 'thread-clear', 'thread-compact', 'files-search', 'file-open',
  ].map(name => 'studio-agent:' + name));
  for (const [channel, handler] of handlers) {
    assert.throws(() => handler({ sender: {} }), /Unauthorized studio-agent IPC sender/, channel);
  }
  const invoke = (name, input) => handlers.get('studio-agent:' + name)(trustedEvent, input);
  assert.deepEqual(invoke('history-scan-agent'), { ok: true, candidates: [], unavailableReason: '需连接 T3 Code Server' });
  assert.deepEqual(invoke('history-list-acp'), { ok: true, sessions: [], unavailableReason: '需连接 T3 Code Server' });
  for (const name of ['history-import-agent', 'history-import-acp']) {
    assert.throws(() => invoke(name), /需连接 T3 Code Server 后才能导入原生会话/);
  }
  const { projects } = invoke('bootstrap');
  const project = await invoke('project-pick-folder');
  assert.equal(project.id, projects[0].id);
  const note = path.join(project.cwd, 'note.md');
  fs.writeFileSync(note, 'notes');
  const fileInput = { projectId: project.id, filePath: 'note.md' };
  assert.deepEqual(invoke('files-search', { projectId: project.id, query: 'note' }),
    [{ relPath: 'note.md', name: 'note.md', ext: '.md' }]);
  const openedFile = await invoke('file-open', fileInput);
  assert.deepEqual(opened, [openedFile.path]);
  assert.equal(invoke('file-read', fileInput).content, 'notes');
  assert.deepEqual(invoke('open-in-targets')[0], { id: 'explorer', label: '文件资源管理器', available: true });
  assert.equal((await invoke('project-open-in', { projectId: project.id, target: 'explorer' })).path, project.cwd);
  assert.deepEqual(opened, [openedFile.path, project.cwd]);
  const created = invoke('thread-create', { projectId: project.id });
  assert(forwarded.some(event => event.channel === 'studio-agent:event' && event.payload.threadId === created.id));
  destroyed = true;
  const before = forwarded.length;
  invoke('thread-update', { threadId: created.id, patch: { title: 'Renamed' } });
  const updated = invoke('thread-update', { threadId: created.id, patch: { serviceTier: 'priority', settled: true } });
  assert.equal(updated.service_tier, 'priority');
  assert.equal(updated.settled, 1);
  assert.equal(forwarded.length, before);
  assert(await invoke('project-delete', project.id));
  await runtime.close();
  const reopened = createAgentRuntime({ userDataPath: project.cwd });
  try {
    assert.deepEqual(reopened.getBootstrap().projects, []);
  } finally {
    await reopened.close();
  }
});

test('ChatGPT file IPC uses the main-process dialog and enforces the file size limit', async t => {
  const { runtime, directory } = makeRuntime(t);
  const handlers = new Map();
  const projectId = runtime.getBootstrap().projects[0].id;
  const selectedPath = path.join(directory, 'conversations.json');
  fs.writeFileSync(selectedPath, JSON.stringify([{ title: 'Dialog file', messages: [{ role: 'user', content: 'Hi' }] }]));
  let canceled = true;
  const detach = registerAgentIpc({
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), removeHandler: channel => handlers.delete(channel) },
    dialog: { showOpenDialog: async options => {
      assert.deepEqual(options, { properties: ['openFile'], filters: [{ name: 'ChatGPT Export JSON', extensions: ['json'] }] });
      return { canceled, filePaths: canceled ? [] : [selectedPath] };
    } },
    runtime, isTrustedSender: () => true,
  });
  t.after(detach);
  const invoke = () => handlers.get('studio-agent:history-import-chatgpt')({}, {
    projectId, filePath: path.join(directory, 'renderer-only.json'), rawText: 'invalid',
  });
  assert.equal(await invoke(), null);
  canceled = false;
  assert.deepEqual(await invoke(), { ok: true, importedCount: 1, skippedCount: 0, target: 'local', projectId });
  assert(runtime.getBootstrap().threads.some(thread => thread.title === 'Dialog file'));
  fs.truncateSync(selectedPath, 50 * 1024 * 1024 + 1);
  await assert.rejects(invoke(), /50 MB/);
});

test('ACP injects acp for agy, merges preset models, and reports auth requirements', { timeout: 20_000 }, async t => {
  const directory = tempDirectory(t);
  const script = path.join(directory, 'acp-preset.cjs');
  const windows = process.platform === 'win32';
  const launcher = path.join(directory, windows ? 'agy.cmd' : 'agy.exe');
  const authMethods = [{ id: 'google', name: 'Google' }];
  fs.writeFileSync(script, [
    "require('node:assert/strict').deepEqual(process.argv.slice(2), ['acp', '--mock']);",
    "require('node:readline').createInterface({ input: process.stdin }).on('line', line => {",
    '  const { id, method } = JSON.parse(line);',
    '  const response = method === "initialize"',
    '    ? { result: { protocolVersion: 1, authMethods: ' + JSON.stringify(authMethods) + ' } }',
    '    : { error: { code: -32000, message: "Login needed" } };',
    '  console.log(JSON.stringify({ jsonrpc: "2.0", id, ...response }));',
    '});',
  ].join('\n'));
  fs.writeFileSync(launcher, windows
    ? '@echo off\r\n"' + process.execPath + '" "' + script + '" %*\r\n'
    : '#!/bin/sh\nexec "' + process.execPath + '" "' + script + '" "$@"\n', { mode: 0o755 });
  const adapter = createAcpAdapter({
    settings: { acpCommand: launcher, acpArgs: ['--mock'], acpCustomModels: ['custom-acp', 'gemini-4-neon'] },
  });
  const result = await adapter.probe();
  assert.equal(result.available, true, result.error);
  assert.deepEqual(result.args, ['acp', '--mock']);
  assert.deepEqual(result.authMethods, authMethods);
  assert.deepEqual(result.models.map(model => model.id), [
    'gemini-4-neon', 'gemini-4-carbon', 'gemini-4-argon', 'claude-sonnet-4-6', 'custom-acp',
  ]);
  assert.deepEqual(result.models[0].reasoningEfforts, ['low', 'medium', 'high', 'xhigh']);
  await assert.rejects(adapter.startTurn({ thread: {}, cwd: directory, text: 'test' }), /尚未登录认证/);
  if (windows) {
    const exe = createAcpAdapter({ settings: { acpCommand: path.join(directory, 'agy.exe') } });
    assert.deepEqual((await exe.probe()).args, ['acp']);
  }
});

test('OpenAI lists models, streams chat and reasoning, and aborts a running turn', { timeout: 15_000 }, async t => {
  const requests = [];
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      requests.push({ url: request.url, authorization: request.headers.authorization });
      response.end(JSON.stringify({ data: [{ id: 'z-model' }, { id: 'a-model' }] }));
    } else if (request.url === '/v1/chat/completions') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks));
      requests.push({ url: request.url, input });
      if (input.model === 'bad-model') {
        response.writeHead(400).end('unknown model');
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const frame = Buffer.from('data: {"choices":[{"delta":{"reasoning_content":"分析","content":"回答"}}]}\r\n\r\n');
      const split = frame.indexOf(Buffer.from('分')) + 1;
      response.write(frame.subarray(0, split));
      setImmediate(() => {
        if (!response.destroyed) {
          response.write(frame.subarray(split));
          if (input.messages.at(-1).content !== 'wait') response.end('data: [DONE]');
        }
      });
    } else {
      requests.push({ url: request.url });
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const { runtime, waitFor } = makeRuntime(t);
  runtime.updateSettings({ openai: { baseUrl: baseUrl + '///', models: [{ id: 'a-model', label: 'Model A' }] } });
  const capabilities = await runtime.refreshCapabilities();
  assert.deepEqual(capabilities.openai, {
    available: true, baseUrl, hasApiKey: false, models: [{ id: 'a-model', label: 'Model A', reasoningEfforts: [] }],
    error: null,
  });
  assert.equal((await waitFor(event => event.type === 'capabilities_updated')).capabilities, capabilities);
  assert.deepEqual(await runtime.fetchOpenAiModels({ baseUrl, apiKey: 'mock-key' }), [
    { id: 'a-model', label: 'a-model', reasoningEfforts: [] },
    { id: 'z-model', label: 'z-model', reasoningEfforts: [] },
  ]);
  assert.deepEqual(requests.slice(0, 2), [{ url: '/models' }, { url: '/v1/models', authorization: 'Bearer mock-key' }]);

  const projectId = runtime.getBootstrap().projects[0].id;
  const thread = runtime.createThread({ projectId, provider: 'openai', interactionMode: 'plan', model: 'a-model' });
  const first = runtime.sendTurn({ threadId: thread.id, text: 'hello' });
  await waitFor(event => event.type === 'turn_completed' && event.messageId === first.assistantMessage.id);
  const second = runtime.sendTurn({ threadId: thread.id, text: 'look', attachments: attachments(runtime) });
  const done = await waitFor(event => event.type === 'turn_completed' && event.messageId === second.assistantMessage.id);
  assert.equal(done.status, 'completed');
  const message = runtime.readThread(thread.id).messages.at(-1);
  assert.equal(message.content, '回答');
  assert.equal(message.reasoning, '分析');
  const { model, messages, stream } = requests.at(-1).input;
  assert.equal(model, 'a-model');
  assert.equal(stream, true);
  assert.equal(messages[0].role, 'system');
  assert.deepEqual(messages.slice(1, -1), [
    { role: 'user', content: 'hello' }, { role: 'assistant', content: '回答' },
  ]);
  assert.equal(messages.at(-1).content[1].image_url.url, 'data:image/png;base64,AQID');
  assert.match(messages.at(-1).content[0].text, /\[Attached file: note\.txt \(/);
  assert.deepEqual(requests.slice(2).map(item => item.url), [
    '/chat/completions', '/v1/chat/completions', '/chat/completions', '/v1/chat/completions',
  ]);

  const adapter = createOpenAiAdapter({ settings: { openai: { baseUrl: baseUrl + '/v1' } } });
  const controller = new AbortController();
  assert.deepEqual(await adapter.startTurn({
    thread, text: 'wait', signal: controller.signal, onEvent: () => controller.abort(),
  }), { status: 'cancelled' });
  await assert.rejects(adapter.startTurn({ thread: { ...thread, model: 'bad-model' }, text: 'fail' }),
    /HTTP 400: unknown model/);
});

test('editing and regenerating replay the retained branch and preserve attachments', { timeout: 20_000 }, async t => {
  const { runtime, events, waitFor } = makeRuntime(t);
  const { id: threadId } = runtime.getBootstrap().threads[0];
  runtime.updateThread(threadId, { runtimeMode: 'approval-required' });
  runtime.updateSettings({ codexCustomModels: ['model-codex', '', ' custom-codex '] });
  const capabilities = await runtime.refreshCapabilities();
  assert.deepEqual(capabilities.codex.models.map(model => model.id), ['model-codex', 'custom-codex']);
  await assert.rejects(runtime.regenerateTurn({ threadId }), /没有可重新生成的消息/);

  const isEvent = (event, type, messageId) => event.type === type &&
    (event.messageId ?? event.request?.messageId) === messageId;
  async function complete({ assistantMessage }) {
    const approval = await waitFor(event => isEvent(event, 'request_pending', assistantMessage.id) &&
      event.request.kind === 'approval');
    runtime.respondRequest(approval.request.id, { decision: 'accept' });
    const question = await waitFor(event => isEvent(event, 'request_pending', assistantMessage.id) &&
      event.request.kind === 'question');
    runtime.respondRequest(question.request.id, { answers: { format: { answers: ['Markdown'] } } });
    assert.equal((await waitFor(event => isEvent(event, 'turn_completed', assistantMessage.id))).status, 'completed');
  }

  const saved = attachments(runtime);
  const earlier = runtime.sendTurn({ threadId, text: 'earlier context' });
  await complete(earlier);
  const target = runtime.sendTurn({ threadId, text: 'old text', attachments: saved });
  await complete(target);
  const downstream = runtime.sendTurn({ threadId, text: 'hold for cancel' });
  await waitFor(event => isEvent(event, 'request_pending', downstream.assistantMessage.id));
  assert(runtime.sendTurn({ threadId, text: 'discard on edit' }).queued);

  const edited = await runtime.editAndResend({ threadId, messageId: target.userMessage.id, text: ' edited with context ' });
  assert.equal((await waitFor(event => isEvent(event, 'turn_completed', downstream.assistantMessage.id))).status, 'cancelled');
  const reload = events.find(event => event.type === 'thread_reloaded');
  assert.equal(reload.thread.provider_thread_id, null);
  assert.equal(reload.thread.status, 'running');
  assert.deepEqual(reload.pendingRequests, []);
  assert.deepEqual(reload.queue, []);
  assert.deepEqual(reload.messages.map(message => message.id), [
    earlier.userMessage.id, earlier.assistantMessage.id, target.userMessage.id, edited.assistantMessage.id,
  ]);
  assert(reload.activities.length > 0);
  assert(reload.activities.every(activity => activity.message_id === earlier.assistantMessage.id));
  assert.equal(reload.messages[2].content, 'edited with context');
  assert.deepEqual(reload.messages[2].attachments, saved);
  await complete(edited);

  const regenerated = await runtime.regenerateTurn({ threadId });
  await complete(regenerated);
  const final = runtime.readThread(threadId);
  assert.equal(final.messages.length, 4);
  assert.equal(final.messages[2].id, target.userMessage.id);
  assert.deepEqual(final.messages[2].attachments, saved);
  assert.equal(final.messages[3].id, regenerated.assistantMessage.id);
  assert(!final.activities.some(activity => activity.message_id === edited.assistantMessage.id));
});

test('project file search ranks matches and safe open confines paths and reveals executables', { timeout: 20_000 }, async t => {
  const opens = [];
  const reveals = [];
  const { runtime } = makeRuntime(t, {
    shell: {
      async openPath(file) { opens.push(file); return ''; },
      showItemInFolder(file) { reveals.push(file); },
    },
  });
  const directory = tempDirectory(t);
  const root = path.join(directory, 'project');
  const outside = path.join(directory, 'project-neighbor');
  for (const file of [
    'readme.md', 'src/readme.md.bak', 'src/my-readme.md', 'readme.md-dir/notes.txt',
    'src/workspace-files.js', 'launch.BAT', 'launch.exe', 'module.mjs', 'legacy.JSE', 'style.css',
    'node_modules/ignored.js', '.git/ignored.js', '.studio-smoke-test/ignored.js',
  ]) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'fixture');
  }
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'private.txt'), 'fixture');
  fs.symlinkSync(outside, path.join(root, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
  const { id: projectId } = runtime.createProject({ cwd: root });

  assert.deepEqual(runtime.searchProjectFiles({ projectId, query: 'rEaDmE.md' }).map(file => file.relPath), [
    'readme.md', 'src/readme.md.bak', 'src/my-readme.md', 'readme.md-dir/notes.txt',
  ]);
  assert.deepEqual(runtime.searchProjectFiles({ projectId, query: 'wspfl', limit: 1 }), [
    { relPath: 'src/workspace-files.js', name: 'workspace-files.js', ext: '.js' },
  ]);
  assert.deepEqual(listProjectFiles(root, 'src\\workspace', 0), []);
  assert.deepEqual(listProjectFiles(root, 'ignored'), []);
  assert.deepEqual(listProjectFiles(root, 'private'), []);
  assert.deepEqual(listProjectFiles(path.join(root, 'missing')), []);
  assert.throws(() => runtime.searchProjectFiles({ projectId: 'missing' }), /Project not found/);

  for (const file of ['../project-neighbor/private.txt', 'external/private.txt', path.join(outside, 'private.txt')]) {
    await assert.rejects(runtime.openProjectFile({ projectId, filePath: file }), /路径超出当前项目目录范围/);
    assert.throws(() => runtime.readProjectFile({ projectId, filePath: file }), /路径超出当前项目目录范围/);
  }
  for (const file of ['', '  ', 'x\0.md', null, 3]) {
    assert.throws(() => resolveSafeProjectFile(root, file), /无效的项目文件路径/);
  }
  const expectedReveals = [];
  for (const file of ['src/workspace-files.js', 'launch.BAT', 'launch.exe', 'module.mjs', 'legacy.JSE', 'src']) {
    const result = await runtime.openProjectFile({ projectId, filePath: file });
    assert.deepEqual(result, { ok: true, path: fs.realpathSync.native(path.join(root, file)), relPath: file, revealed: true });
    expectedReveals.push(result.path);
  }
  const expectedOpens = [];
  for (const file of ['readme.md', 'readme.md-dir/notes.txt', 'style.css']) {
    const result = await runtime.openProjectFile({ projectId, filePath: path.join(root, file) });
    assert.deepEqual(result, { ok: true, path: fs.realpathSync.native(path.join(root, file)), relPath: file, revealed: false });
    expectedOpens.push(result.path);
  }
  const explicit = await runtime.openProjectFile({ projectId, filePath: 'readme.md', reveal: true });
  assert.equal(explicit.revealed, true);
  assert.deepEqual(opens, expectedOpens);
  assert.deepEqual(reveals, [...expectedReveals, explicit.path]);
});

test('file previews bound reads, preserve text lines and reject binary data and directories', t => {
  const root = tempDirectory(t);
  const content = '第一行\r\nsecond\nthird';
  const note = path.join(root, 'preview.MD');
  fs.writeFileSync(note, content);
  assert.deepEqual(readSafeProjectFile(root, 'preview.MD'), {
    ok: true, path: fs.realpathSync.native(note), relPath: 'preview.MD', name: 'preview.MD', ext: '.md',
    content, lineCount: 3, size: Buffer.byteLength(content), truncated: false,
  });
  fs.writeFileSync(path.join(root, 'large.txt'), 'x'.repeat(512 * 1024 + 1));
  const large = readSafeProjectFile(root, 'large.txt');
  assert.deepEqual([large.content.length, large.size, large.truncated], [512 * 1024, 512 * 1024 + 1, true]);
  assert.equal(readSafeProjectFile(root, 'preview.MD', { maxBytes: 4 }).content, '第');
  fs.writeFileSync(path.join(root, 'binary'), Buffer.from([65, 66, 0, 67]));
  assert.throws(() => readSafeProjectFile(root, 'binary', { maxBytes: 1 }), /暂不支持预览二进制文件/);
  assert.throws(() => readSafeProjectFile(root, '.'), /无法读取目录内容/);
  if (process.platform === 'win32') {
    assert.throws(() => readSafeProjectFile(root, 'preview.MD:stream'), /无效的项目文件路径/);
  }
});

test('external tools expose only supported targets and validate project directories', async t => {
  const { runtime } = makeRuntime(t);
  const root = tempDirectory(t);
  const { id: projectId } = runtime.createProject({ cwd: root });
  const targets = runtime.listOpenInTargets();
  assert.deepEqual(targets.map(target => target.id), ['explorer', 'vscode', 'cursor', 'terminal']);
  assert(targets.every(target => typeof target.available === 'boolean'));
  await assert.rejects(runtime.openProjectIn({ projectId, target: '__proto__' }), /无效的打开目标/);
  await assert.rejects(runtime.openProjectIn({ projectId, target: 'code.exe' }), /无效的打开目标/);
  const paths = [];
  const shell = { openPath: async dir => { paths.push(dir); return ''; } };
  assert.deepEqual(await runtime.openProjectIn({ projectId, target: 'explorer', cwd: 'ignored' }, shell),
    { ok: true, target: 'explorer', path: root });
  assert.deepEqual(paths, [root]);
  const file = path.join(root, 'not-a-directory');
  fs.writeFileSync(file, '');
  const invalid = runtime.createProject({ cwd: file });
  await assert.rejects(runtime.openProjectIn({ projectId: invalid.id, target: 'explorer' }, shell), /项目工作目录无效/);
  assert.deepEqual(paths, [root]);
});

test('migrates thread flags and speed settings while preserving existing threads', t => {
  const directory = tempDirectory(t);
  const store = createStore(directory);
  const project = store.createProject({ name: 'Legacy', cwd: directory });
  const original = store.createThread({ projectId: project.id, title: 'Existing thread' });
  store.close();
  const legacy = new DatabaseSync(path.join(directory, 'studio-agent.sqlite'));
  legacy.exec('ALTER TABLE threads DROP COLUMN pinned; ALTER TABLE threads DROP COLUMN service_tier; ALTER TABLE threads DROP COLUMN settled');
  legacy.close();

  const migrated = createStore(directory);
  try {
    assert.deepEqual({ ...migrated.getThread(original.id) }, { ...original, pinned: 0, service_tier: '', settled: 0 });
    migrated.updateThread(original.id, { serviceTier: 'priority', settled: true });
    assert.equal(migrated.getThread(original.id).service_tier, 'priority');
    assert.equal(migrated.getThread(original.id).settled, 1);
    const reset = migrated.updateThread(original.id, { service_tier: false, settled: false });
    assert.equal(reset.service_tier, 'default');
    assert.equal(reset.settled, 0);
    assert.equal(migrated.updateThread(original.id, { pinned: true }).pinned, 1);
    const newer = migrated.createThread({ projectId: project.id, title: 'Newer' });
    assert.deepEqual(migrated.listThreads(project.id).map(thread => thread.id), [original.id, newer.id]);
    assert.equal(migrated.updateThread(original.id, { pinned: false }).pinned, 0);
  } finally {
    migrated.close();
  }
});

test('titles and pins threads, forks a snapshot, compacts context, and clears active history', { timeout: 20_000 }, async t => {
  const fixture = makeRuntime(t);
  const { runtime, events, waitFor } = fixture;
  const { id: threadId, project_id: projectId } = runtime.getBootstrap().threads[0];
  runtime.updateThread(threadId, { runtimeMode: 'approval-required' });
  const prompt = '\n /review **Inspect   the workspace file search and shell integration**\nsecond line';
  const saved = attachments(runtime);
  const first = runtime.sendTurn({ threadId, text: prompt, attachments: saved });
  const expectedTitle = 'Inspect the workspace file…';
  assert.equal(first.thread.title, expectedTitle);
  assert.equal(runtime.updateThread(threadId, { pinned: true }).pinned, 1);
  const other = runtime.createThread({ projectId, title: 'Custom title', runtimeMode: 'approval-required' });
  const otherTurn = runtime.sendTurn({ threadId: other.id, text: 'leave the custom title' });
  assert.equal(otherTurn.thread.title, 'Custom title');
  await completeCodexTurn(fixture, otherTurn);
  assert.equal(runtime.getBootstrap().threads[0].id, threadId);
  assert.throws(() => runtime.forkThread({ threadId, upToMessageId: otherTurn.userMessage.id }), /Message not found/);

  await waitFor(turnEvent('request_pending', first.assistantMessage, 'approval'));
  const cutoff = runtime.forkThread({ threadId, upToMessageId: first.userMessage.id });
  assert.equal(cutoff.messages.length, 1);
  assert.notEqual(cutoff.messages[0].id, first.userMessage.id);
  assert.deepEqual(cutoff.messages[0].attachments, saved);
  assert.deepEqual(cutoff.activities, []);
  const snapshot = runtime.forkThread({ threadId });
  assert.equal(snapshot.thread.title, '[分支] ' + expectedTitle);
  assert.equal(snapshot.thread.provider_thread_id, null);
  assert.equal(snapshot.thread.status, 'idle');
  assert.equal(snapshot.thread.pinned, 0);
  assert.equal(snapshot.messages[1].status, 'completed');
  assert.equal(snapshot.messages[1].content, 'Live progress');
  assert.notEqual(snapshot.messages[1].id, first.assistantMessage.id);
  assert.deepEqual(snapshot.activities.map(item => item.kind), ['fileChange']);
  assert.equal(snapshot.activities[0].message_id, snapshot.messages[1].id);
  assert.notEqual(snapshot.activities[0].id, runtime.readThread(threadId).activities.find(item => item.kind === 'fileChange').id);
  assert(events.some(event => event.type === 'thread_updated' && event.threadId === snapshot.thread.id));
  await completeCodexTurn(fixture, first);

  const running = runtime.sendTurn({ threadId, text: 'hold for cancel before compact' });
  await waitFor(turnEvent('request_pending', running.assistantMessage));
  assert(runtime.sendTurn({ threadId, text: 'discard on compact' }).queued);
  const compacted = await runtime.compactThread({ threadId });
  assert.equal((await waitFor(turnEvent('turn_completed', running.assistantMessage))).status, 'cancelled');
  assert.equal(compacted.thread.provider_thread_id, null);
  assert.equal(compacted.thread.status, 'idle');
  assert.equal(compacted.thread.title, expectedTitle);
  assert.deepEqual(compacted.activities, []);
  assert.equal(compacted.messages.length, 1);
  const [summary] = compacted.messages;
  assert.equal(summary.role, 'assistant');
  assert.equal(summary.status, 'completed');
  assert.match(summary.content, /^## 会话上下文压缩摘要/);
  assert.match(summary.content, /对话轮次：2/);
  assert.match(summary.content, /src\/workspace\.js/);
  assert.match(summary.content, /Inspect the workspace file search/);
  assert.match(summary.content, /Live progress and completed/);
  assert.deepEqual(runtime.readThread(threadId).queue, []);
  const followup = runtime.sendTurn({ threadId, text: 'confirm compacted context' });
  await completeCodexTurn(fixture, followup);

  const clearing = runtime.sendTurn({ threadId, text: 'hold for cancel before clearing' });
  await waitFor(turnEvent('request_pending', clearing.assistantMessage));
  assert(runtime.sendTurn({ threadId, text: 'discard on clear' }).queued);
  const { thread } = await runtime.clearThread({ threadId });
  assert.equal((await waitFor(turnEvent('turn_completed', clearing.assistantMessage))).status, 'cancelled');
  assert.equal(thread.provider_thread_id, null);
  assert.equal(thread.status, 'idle');
  assert.equal(thread.pinned, 1);
  assert.deepEqual(events.filter(event => event.type === 'thread_reloaded' && event.threadId === threadId).at(-1), {
    type: 'thread_reloaded', threadId, thread, messages: [], activities: [], pendingRequests: [], queue: [],
  });
  assert.deepEqual(runtime.readThread(threadId).messages, []);
  assert.deepEqual(runtime.readThread(threadId).activities, []);
});

test('queue manager isolates thread queues, caps their size, and returns array snapshots', () => {
  const manager = createQueueManager();
  const first = manager.enqueue('one', { text: 'first' });
  const second = manager.enqueue('one', { text: 'second' });
  const other = manager.enqueue('__proto__', { text: 'other' }).item;
  first.queue.length = 0;
  manager.listAll().one.length = 0;
  assert.deepEqual(manager.list('one'), [first.item, second.item]);
  assert.deepEqual(manager.listAll().__proto__, [other]);
  assert.deepEqual(manager.remove('one', 'missing'), { removed: false, queue: [first.item, second.item] });
  assert.deepEqual(manager.promote('one', second.item.id), { item: second.item, queue: [first.item] });
  assert.deepEqual(manager.shift('one'), { item: first.item, queue: [] });
  assert(!Object.hasOwn(manager.listAll(), 'one'));
  for (let index = 0; index < 19; index++) manager.enqueue('__proto__', { text: String(index) });
  assert.throws(() => manager.enqueue('__proto__', { text: 'over capacity' }), /20/);
  assert.equal(manager.list('__proto__').length, 20);
  assert.deepEqual(manager.clear('__proto__'), []);
  assert.deepEqual(manager.listAll(), {});
});

test('queues and drains turns, cancels queued messages, and prioritizes steered turns', { timeout: 20_000 }, async t => {
  const fixture = makeRuntime(t);
  const { runtime, waitFor } = fixture;
  const { id: threadId } = runtime.getBootstrap().threads[0];
  runtime.updateThread(threadId, { runtimeMode: 'approval-required' });
  const first = runtime.sendTurn({ threadId, text: 'first turn' });
  await waitFor(turnEvent('request_pending', first.assistantMessage, 'approval'));
  assert.throws(() => runtime.sendTurn({ threadId, text: '  ' }), /Enter a message/);
  const saved = attachments(runtime);
  const queued = runtime.sendTurn({ threadId, text: 'hold for cancel while queued', attachments: saved });
  const cancelled = runtime.sendTurn({ threadId, text: 'cancel this queued message', mode: 'queue' });
  assert.equal(queued.queued, true);
  assert.deepEqual(cancelled.queue, [queued.item, cancelled.item]);
  assert.deepEqual(runtime.getBootstrap().queues[threadId], cancelled.queue);
  assert.deepEqual(runtime.readThread(threadId).queue, cancelled.queue);
  assert.deepEqual(runtime.cancelQueuedMessage({ threadId, itemId: cancelled.item.id }), { removed: true, queue: [queued.item] });
  await completeCodexTurn(fixture, first);
  const drained = runtime.readThread(threadId);
  const assistantMessage = drained.messages.at(-1);
  const drainedUser = drained.messages.at(-2);
  assert.equal(drainedUser.content, queued.item.text);
  assert.deepEqual(drainedUser.attachments, saved);
  assert.deepEqual(drained.queue, []);
  await waitFor(turnEvent('request_pending', assistantMessage, 'approval'));

  const last = runtime.sendTurn({ threadId, text: 'drain last' }).item;
  const prioritized = runtime.sendTurn({ threadId, text: 'hold for cancel after promotion' }).item;
  const steered = await runtime.steerQueuedMessage({ threadId, itemId: prioritized.id });
  assert.equal(steered.userMessage.content, prioritized.text);
  assert.equal((await waitFor(turnEvent('turn_completed', assistantMessage))).status, 'cancelled');
  assert.deepEqual(runtime.readThread(threadId).queue, [last]);
  await waitFor(turnEvent('request_pending', steered.assistantMessage, 'approval'));
  const direct = await runtime.sendTurn({ threadId, text: 'steer directly', mode: 'steer' });
  assert.equal((await waitFor(turnEvent('turn_completed', steered.assistantMessage))).status, 'cancelled');
  assert.equal(direct.userMessage.content, 'steer directly');
  await completeCodexTurn(fixture, direct);
  const remaining = runtime.readThread(threadId);
  assert.equal(remaining.messages.at(-2).content, last.text);
  assert.deepEqual(remaining.queue, []);
  await completeCodexTurn(fixture, { assistantMessage: remaining.messages.at(-1) });
  assert.deepEqual(runtime.getBootstrap().queues, {});
});

test('attachment-save IPC rejects arbitrary sourcePath from renderer', async t => {
  const { runtime } = makeRuntime(t);
  const handlers = new Map();
  const cleanup = registerAgentIpc({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), removeHandler: name => handlers.delete(name) },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    runtime,
    getMainWindow: () => null,
    isTrustedSender: () => true,
  });
  t.after(cleanup);
  assert.throws(
    () => handlers.get('studio-agent:attachment-save')({}, { name: 'secret.txt', sourcePath: __filename }),
    /Attachment data is required/,
  );
});

test('local attachment previews infer raster MIME and reject unsafe files and paths', async t => {
  const { runtime, directory } = makeRuntime(t);
  const imageData = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');
  const image = runtime.saveAttachment({ name: '  ', mimeType: 'application/octet-stream', dataBase64: imageData });
  assert.equal(image.name, 'image.png');
  assert.equal(image.mimeType, 'image/png');
  assert.equal(image.sizeBytes, 8);
  const expected = { ok: true, dataUrl: 'data:image/png;base64,' + imageData };
  assert.deepEqual(await runtime.getAttachmentPreview({ id: image.id }), expected);
  assert.deepEqual(await runtime.getAttachmentPreview({ path: image.path }), expected);
  const source = path.join(directory, 'no-extension');
  fs.writeFileSync(source, Buffer.from(imageData, 'base64'));
  const copy = runtime.saveAttachment({ sourcePath: source });
  assert.equal(copy.mimeType, 'image/png');
  assert.equal(copy.sizeBytes, 8);
  assert.deepEqual(await runtime.getAttachmentPreview({ id: copy.id }), expected);
  assert.deepEqual(await runtime.getAttachmentPreview({ path: source, mimeType: 'image/png' }), { ok: false });
  assert.deepEqual(await runtime.getAttachmentPreview({
    path: path.dirname(image.path) + path.sep + '..' + path.sep + 'no-extension', mimeType: 'image/png',
  }), { ok: false });
  assert.deepEqual(await runtime.getAttachmentPreview({ id: '../no-extension' }), { ok: false });
  const svg = runtime.saveAttachment({ name: 'script.svg', dataBase64: Buffer.from('<svg/>').toString('base64') });
  assert.deepEqual(await runtime.getAttachmentPreview({ id: svg.id }), { ok: false });
  assert.deepEqual(await runtime.getAttachmentPreview({ path: svg.path, mimeType: 'image/png' }), { ok: false });
  fs.truncateSync(image.path, 8 * 1024 * 1024 + 1);
  assert.deepEqual(await runtime.getAttachmentPreview({ id: image.id, mimeType: 'image/png' }), { ok: false });
});

function initGitRepo(root, commit = true) {
  fs.mkdirSync(root, { recursive: true });
  const git = (...args) => execFileSync('git', args, {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  }).toString().trim();
  git('init', '-b', 'main');
  if (commit) {
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'one\nold\nthree\n');
    fs.writeFileSync(path.join(root, 'rename me.txt'), 'unique contents for rename\n');
    fs.writeFileSync(path.join(root, 'tracked.bin'), Buffer.from([0, 1]));
    git('add', '.');
    git('-c', 'user.name=Studio Test', '-c', 'user.email=studio@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '-m', 'Initial');
  }
  return git;
}

test('Git info and diffs cover renames, binaries, untracked limits and unborn HEAD', { timeout: 20_000 }, async t => {
  const directory = tempDirectory(t);
  assert.deepEqual(await getGitInfo(directory), {
    isRepo: false, branch: '', defaultBranch: '', worktreePath: null, dirtyCount: 0, worktrees: [],
  });
  assert.deepEqual(await getGitDiff(directory), { isRepo: false, branch: '', files: [] });

  const root = path.join(directory, 'workspace');
  const git = initGitRepo(root);
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
  git('mv', 'rename me.txt', 'renamed ü.txt');
  fs.writeFileSync(path.join(root, 'tracked.txt'), 'one\nnew\nthree\n');
  fs.writeFileSync(path.join(root, 'tracked.bin'), Buffer.from([0, 9]));
  fs.writeFileSync(path.join(root, '00 untracked.txt'), 'a\nb\n');
  fs.writeFileSync(path.join(root, '01 binary.bin'), Buffer.alloc(512 * 1024));
  fs.writeFileSync(path.join(root, '02 large.txt'), '物'.repeat(150_000));
  for (let index = 0; index < 50; index++) fs.writeFileSync(path.join(root, 'extra-' + index), '');

  assert.deepEqual(await getGitInfo(root), {
    isRepo: true, branch: 'main', defaultBranch: 'trunk', worktreePath: root, dirtyCount: 56,
    worktrees: [{ path: root, branch: 'main', head: git('rev-parse', 'HEAD'), isMain: true }],
  });
  const diff = await getGitDiff(root);
  assert.equal(diff.isRepo, true);
  assert.equal(diff.branch, 'main');
  assert.equal(diff.files.filter(file => file.status === '?').length, 50);
  const file = name => diff.files.find(file => file.path === name);
  assert.deepEqual([file('tracked.txt').status, file('tracked.txt').additions, file('tracked.txt').deletions], ['M', 1, 1]);
  assert.match(file('tracked.txt').patch, /-old\r?\n\+new/);
  assert.equal(file('renamed ü.txt').status, 'R');
  assert.match(file('renamed ü.txt').patch, /rename from rename me.txt/);
  assert.equal(file('tracked.bin').patch, '[Binary file changed]');
  assert.equal(file('00 untracked.txt').additions, 2);
  assert.match(file('00 untracked.txt').patch, /\+a\n\+b\n$/);
  assert.equal(file('01 binary.bin').patch, '[Binary file changed]');
  assert.match(file('02 large.txt').patch, /\[Patch truncated\]/);
  assert(Buffer.byteLength(file('02 large.txt').patch) <= 256 * 1024);
  assert(!file('02 large.txt').patch.includes('\ufffd'));

  const empty = path.join(directory, 'empty');
  const emptyGit = initGitRepo(empty, false);
  fs.writeFileSync(path.join(empty, 'staged.txt'), 'initial\n');
  emptyGit('add', 'staged.txt');
  const initial = await getGitDiff(empty);
  assert.equal(initial.branch, 'main');
  assert.equal(initial.files[0].status, 'A');
  assert.equal(initial.files[0].additions, 1);
});

test('parallel Git worktree creation and removal keep other checkouts safe', { timeout: 20_000 }, async t => {
  const directory = tempDirectory(t);
  const root = path.join(directory, 'worktrees');
  const repo = path.join(root, 'main checkout');
  const git = initGitRepo(repo);
  assert.equal(sanitizeBranchName(' -Feature .. @{ab}\\ test\t'), 'studio/feature-ab-test');
  for (const branchName of ['-bad', 'bad..name', 'topic/.invalid', 'bad branch']) {
    await assert.rejects(createWorktree(repo, { branchName, worktreesRoot: root }), /Invalid worktree branch/);
  }
  for (const baseRef of ['--force', 'main; whoami', 'main:new']) {
    await assert.rejects(createWorktree(repo, { branchName: 'studio/test', baseRef, worktreesRoot: root }),
      /Invalid worktree base ref/);
  }

  const [explicit, generated] = await Promise.all([
    createWorktree(repo, { branchName: 'studio/parallel', baseRef: 'HEAD', worktreesRoot: root }),
    createWorktree(repo, { worktreesRoot: root }),
  ]);
  assert.match(generated.branch, /^studio\/[a-z0-9-]+$/);
  assert.notEqual(explicit.worktreePath, generated.worktreePath);
  for (const linked of [explicit, generated]) {
    assert.equal(path.dirname(linked.worktreePath), root);
    assert.equal((await getGitInfo(linked.worktreePath)).branch, linked.branch);
  }

  const outside = path.join(directory, 'outside');
  git('worktree', 'add', '-b', 'outside', outside);
  const alias = path.join(root, 'alias');
  fs.symlinkSync(outside, alias, process.platform === 'win32' ? 'junction' : 'dir');
  for (const target of [outside, alias, root]) {
    await assert.rejects(removeWorktree(repo, target, { worktreesRoot: root, force: true }), /strictly inside/);
  }
  await assert.rejects(removeWorktree(repo, repo, { worktreesRoot: root, force: true }), /not a linked worktree/);
  assert(fs.existsSync(outside));

  fs.writeFileSync(path.join(explicit.worktreePath, 'dirty.txt'), 'save me');
  await assert.rejects(removeWorktree(repo, explicit.worktreePath, { worktreesRoot: root }), /untracked|modified/);
  assert(fs.existsSync(path.join(explicit.worktreePath, 'dirty.txt')));
  await removeWorktree(repo, explicit.worktreePath, { worktreesRoot: root, force: true });
  await removeWorktree(repo, generated.worktreePath, { worktreesRoot: root });
  assert(!fs.existsSync(explicit.worktreePath));
  assert(!fs.existsSync(generated.worktreePath));
  assert.deepEqual((await getGitInfo(repo)).worktrees.map(item => item.branch), ['main', 'outside']);
});

test('managed script runs stream UTF-8, cap output and terminate descendants', { timeout: 20_000 }, async t => {
  const emitter = new EventEmitter();
  const events = [];
  const runner = createScriptRunner({ emitEvent(event) { events.push(event); emitter.emit('event', event); } });
  const cwd = tempDirectory(t, () => runner.dispose());
  const waitFor = predicate => {
    const past = events.find(predicate);
    if (past) return Promise.resolve(past);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        emitter.off('event', listener);
        reject(new Error('Timed out waiting for script event'));
      }, 5000);
      function listener(event) {
        if (!predicate(event)) return;
        clearTimeout(timeout);
        emitter.off('event', listener);
        resolve(event);
      }
      emitter.on('event', listener);
    });
  };
  const start = command => runner.start({ projectId: 'project', scriptId: 'script', name: 'Run', command, cwd });
  const finish = run => waitFor(event => event.type === 'script_updated' && event.run.id === run.id &&
    event.run.status !== 'running').then(event => event.run);
  const node = code => '"' + process.execPath + '" -e "' + code + '"';
  assert.throws(() => start(' '), /non-empty/);
  assert.throws(() => runner.start({ command: 'echo', cwd: path.join(cwd, 'missing') }), /existing directory/);

  const output = start(node("const b=Buffer.from([0xe4,0xb8,0xad]);process.stdout.write(b.subarray(0,1));" +
    "setTimeout(()=>{process.stdout.write(b.subarray(1));process.stderr.write(' stderr');},40)"));
  assert.equal(output.status, 'running');
  assert.equal((await finish(output)).status, 'completed');
  const streamed = events.filter(event => event.type === 'script_output' && event.runId === output.id)
    .map(event => event.chunk).join('');
  assert(streamed.includes('中'));
  assert(streamed.includes('stderr'));
  assert(!streamed.includes('\ufffd'));

  const large = await finish(start(node("process.stdout.write(String.fromCodePoint(0x7269).repeat(40000))")));
  assert(Buffer.byteLength(large.output) <= 64 * 1024);
  assert(large.output.endsWith('物'));
  assert(!large.output.includes('\ufffd'));
  assert.equal((await finish(start(node('process.exitCode=3')))).exitCode, 3);
  await Promise.all(Array.from({ length: 10 }, () => finish(start(node('process.exitCode=0')))));
  assert.equal(runner.list('project').length, 12);
  assert(!runner.list('project').some(run => run.id === output.id));
  assert.deepEqual(runner.list('other'), []);

  fs.writeFileSync(path.join(cwd, 'tree.cjs'), [
    "const { spawn } = require('node:child_process');",
    "const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });",
    "child.on('spawn', () => console.log('child=' + child.pid));",
    "process.on('SIGTERM', () => {});",
    "child.on('exit', () => process.exit());",
  ].join('\n'));
  const tree = start('"' + process.execPath + '" tree.cjs');
  const childEvent = await waitFor(event => event.type === 'script_output' && event.runId === tree.id &&
    /child=\d+/.test(event.chunk));
  const childPid = Number(/child=(\d+)/.exec(childEvent.chunk)[1]);
  process.kill(childPid, 0);
  assert.equal((await runner.stop(tree.id)).status, 'stopped');
  assert.equal((await finish(tree)).status, 'stopped');
  assert.throws(() => process.kill(childPid, 0), { code: 'ESRCH' });
  assert.throws(() => process.kill(tree.pid, 0), { code: 'ESRCH' });

  const live = start(node("console.log('ready');setInterval(()=>{},1000)"));
  await waitFor(event => event.type === 'script_output' && event.runId === live.id);
  await runner.dispose();
  assert.equal(runner.list('project').find(run => run.id === live.id).status, 'stopped');
  assert.throws(() => start('echo closed'), /closed/);
});

test('older SQLite workspaces gain defaults while preserving data and cascading stashes', t => {
  const directory = tempDirectory(t);
  const before = createStore(directory);
  const project = before.createProject({ name: 'Legacy', cwd: directory });
  const thread = before.createThread({ projectId: project.id, title: 'Existing' });
  const message = before.createMessage({ threadId: thread.id, role: 'user', content: 'retained' });
  before.close();

  const legacy = new DatabaseSync(path.join(directory, 'studio-agent.sqlite'));
  for (const column of ['archived', 'unread', 'branch', 'worktree_path', 'draft_text']) {
    legacy.exec('ALTER TABLE threads DROP COLUMN ' + column);
  }
  legacy.exec('ALTER TABLE projects DROP COLUMN scripts_json; DROP TABLE stashes');
  legacy.close();

  const store = createStore(directory);
  try {
    assert.deepEqual({ ...store.getThread(thread.id) }, { ...thread });
    assert.deepEqual(store.listMessages(thread.id), [message]);
    assert.deepEqual(store.listProjects(), [project]);
    const stash = store.createStash({ projectId: project.id, title: 'Saved', text: 'original' });
    assert.deepEqual(store.listStashes(project.id), [stash]);
    assert(store.deleteProject(project.id));
    assert.deepEqual(store.listStashes(project.id), []);
  } finally {
    store.close();
  }
});

test('runtime persists drafts, stashes, scripts and archive flags while keeping draft order', t => {
  const { runtime, directory } = makeRuntime(t);
  const { id: threadId, project_id: projectId } = runtime.getBootstrap().threads[0];
  const flagged = runtime.updateThread(threadId, { archived: true, unread: true });
  assert.equal(flagged.archived, 1);
  assert.equal(flagged.unread, 1);
  const read = runtime.readThread(threadId).thread;
  assert.equal(read.unread, 0);
  assert.equal(read.updated_at, flagged.updated_at);
  assert.equal(runtime.updateThread(threadId, { archived: false }).archived, 0);

  const newer = runtime.createThread({ projectId, title: 'Newer' });
  const draft = runtime.saveDraft({ threadId, text: '  preserved\n  ' });
  assert.equal(draft.draft_text, '  preserved\n  ');
  assert.equal(runtime.getBootstrap().threads[0].id, newer.id);
  assert.equal(runtime.readThread(threadId).thread.draft_text, draft.draft_text);
  const stash = runtime.saveStash({ projectId, title: ' Snapshot ', text: draft.draft_text });
  assert.equal(stash.title, 'Snapshot');
  assert.equal(stash.text, draft.draft_text);
  assert.deepEqual(runtime.listStashes(projectId), [stash]);
  assert.deepEqual(runtime.listStashes(runtime.createProject({ cwd: path.join(directory, 'other') }).id), []);
  assert.equal(runtime.deleteStash(stash.id), true);
  assert.equal(runtime.deleteStash(stash.id), false);
  assert.deepEqual(runtime.listStashes(projectId), []);

  assert.throws(() => runtime.updateProjectScripts({ projectId, scripts: Array(13).fill({}) }), /12/);
  assert.throws(() => runtime.updateProjectScripts({ projectId, scripts: [{ id: 'one', name: 'Run', command: ' ' }] }),
    /Invalid script command/);
  const script = { id: 'check', name: 'Check', command: 'echo ok', previewUrl: 'http://localhost:4321/' };
  assert.deepEqual(runtime.updateProjectScripts({ projectId, scripts: [{ ...script, name: ' Check ' }] }).scripts, [script]);
  assert.deepEqual(runtime.getBootstrap().projects[0].scripts, [script]);
  assert.equal(runtime.createThread({ projectId, branch: 'unsafe', worktreePath: directory }).worktree_path, null);
});

test('worktree cwd routes turns, edits, Git, search and scripts and triggers notifications', { timeout: 20_000 }, async t => {
  const notifications = [];
  const fixture = makeRuntime(t, { onNotify: notification => {
    notifications.push(notification);
    if (notification.kind === 'request_pending') throw new Error('notification unavailable');
    return Promise.reject(new Error('notification unavailable asynchronously'));
  } });
  const { runtime, directory, events, waitFor } = fixture;
  const repo = path.join(directory, 'repository');
  initGitRepo(repo);
  const { id: projectId } = runtime.createProject({ cwd: repo });
  const { thread, branch, worktreePath } = await runtime.createWorktreeThread({
    projectId, title: 'Parallel workspace', branchName: 'studio/runtime',
  });
  runtime.updateThread(thread.id, { runtimeMode: 'approval-required' });
  assert.equal(thread.branch, branch);
  assert.equal(thread.worktree_path, worktreePath);
  fs.writeFileSync(path.join(directory, 'expected-cwd.txt'), worktreePath);
  fs.writeFileSync(path.join(worktreePath, 'branch-only.txt'), 'only here\n');
  assert.equal((await runtime.getGitInfo({ projectId, threadId: thread.id })).branch, branch);
  assert.equal((await runtime.getGitDiff({ projectId, threadId: thread.id })).files[0].path, 'branch-only.txt');
  assert.equal(runtime.searchProjectFiles({ projectId, threadId: thread.id, query: 'branch-only' })[0].relPath, 'branch-only.txt');
  assert.deepEqual(runtime.searchProjectFiles({ projectId, query: 'branch-only' }), []);
  assert.throws(() => runtime.searchProjectFiles({ projectId: 'wrong', threadId: thread.id }), /different project/);
  runtime.updateProjectScripts({ projectId, scripts: [{
    id: 'cwd', name: 'Working directory', command: '"' + process.execPath + '" -e "console.log(process.cwd())"',
  }] });
  const script = runtime.runProjectScript({ projectId, scriptId: 'cwd', threadId: thread.id });
  const scriptDone = await waitFor(event => event.type === 'script_updated' && event.run.id === script.id &&
    event.run.status !== 'running');
  assert.equal(scriptDone.run.status, 'completed');
  assert.equal(path.normalize(scriptDone.run.output.trim()), worktreePath);
  assert.equal(runtime.listScriptRuns(projectId)[0].id, script.id);

  const first = runtime.sendTurn({ threadId: thread.id, text: 'test cwd' });
  await waitFor(turnEvent('request_pending', first.assistantMessage, 'approval'));
  assert.deepEqual(notifications.map(item => item.kind), ['request_pending']);
  assert.equal(notifications[0].title, thread.title);
  assert.equal(notifications[0].threadId, thread.id);
  assert.equal(runtime.getBootstrap().threads.find(item => item.id === thread.id).unread, 1);
  assert.equal(runtime.readThread(thread.id).thread.unread, 0);
  await completeCodexTurn(fixture, first);
  assert.deepEqual(notifications.map(item => item.kind), ['request_pending', 'request_pending', 'turn_completed']);
  assert.equal(runtime.getBootstrap().threads.find(item => item.id === thread.id).unread, 1);
  assert.equal(runtime.readThread(thread.id).thread.unread, 0);
  assert(events.some(event => event.type === 'thread_updated' && event.thread.id === thread.id && event.thread.unread));

  runtime.updateThread(thread.id, { archived: true });
  const edited = await runtime.editAndResend({ threadId: thread.id, messageId: first.userMessage.id, text: 'replay cwd' });
  await completeCodexTurn(fixture, edited);
  assert.equal(notifications.length, 3);
  assert.equal(runtime.getBootstrap().threads.find(item => item.id === thread.id).unread, 0);

  const pending = runtime.sendTurn({ threadId: thread.id, text: 'hold for cancel before removing' });
  await waitFor(turnEvent('request_pending', pending.assistantMessage));
  const removed = await runtime.removeWorktree({ threadId: thread.id, force: true });
  assert.equal((await waitFor(turnEvent('turn_completed', pending.assistantMessage))).status, 'cancelled');
  assert.equal(removed.worktree_path, null);
  assert.equal(removed.branch, null);
  assert(!fs.existsSync(worktreePath));
  assert.equal((await runtime.getGitInfo({ projectId, threadId: thread.id })).branch, 'main');
});

test('preview design picks sanitize types, fields, controls and enforce the UTF-8 byte limit', () => {
  const pick = {
    tag: 'BUTTON', id: ' foo\u0000bar ', classes: [' primary ', 2, 'compact'],
    selector: '#foo\\ bar', textSnippet: 'one\ntwo\u202e', rect: { width: 120.25, height: -36, x: 5 },
    styles: { color: ' red ', padding: 12, arbitrary: 'ignored' },
    htmlSnippet: '<button>plain text</button>', pageUrl: 'https://example.test/preview', ignored: {},
  };
  assert.deepEqual(parseDesignPickPayload(JSON.stringify(pick)), {
    tag: 'button', id: 'foo bar', classes: ['primary', 'compact'], selector: '#foo\\ bar', textSnippet: 'one two',
    rect: { width: 120.25, height: 0 },
    styles: { color: 'red', backgroundColor: '', fontSize: '', fontFamily: '', padding: '', borderRadius: '', display: '' },
    htmlSnippet: '<button>plain text</button>', pageUrl: 'https://example.test/preview',
  });
  const long = parseDesignPickPayload(JSON.stringify({
    ...pick, htmlSnippet: 'x'.repeat(1000), classes: Array(20).fill('class'),
  }));
  assert.equal(long.htmlSnippet.length, 600);
  assert.equal(long.classes.length, 16);
  for (const raw of [null, 'null', '[]', '{bad', '{"tag":17}', JSON.stringify({ ...pick, tag: '<button>' }),
    JSON.stringify({ ...pick, pageUrl: 'javascript:alert(1)' }),
    JSON.stringify({ ...pick, pageUrl: 'https://user:password@example.test/' }),
    JSON.stringify({ ...pick, ignored: '物'.repeat(3000) })]) {
    assert.equal(parseDesignPickPayload(raw), null);
  }
  const raw = JSON.stringify(pick);
  const exact = raw.padEnd(8192 - (Buffer.byteLength(raw) - raw.length));
  assert(parseDesignPickPayload(exact));
  assert.equal(parseDesignPickPayload(exact + ' '), null);
});
