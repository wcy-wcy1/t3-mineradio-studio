'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { createStore } = require('./store');
const { createAgentRuntime, registerAgentIpc } = require('./index');
const {
  validateLoopbackOrigin, parsePairingOutput, redactTokens, resolveT3Cli, createT3RpcClient, LoopbackWebSocket,
} = require('./t3-rpc-client');
const {
  mapServerConfigToCapabilities, mapShellProject, mapShellThread, mapThreadProjection, createT3ServerBridge,
  mapServerProvidersSummary, sanitizeT3SettingsForRenderer, sanitizeT3SettingsPatch,
} = require('./t3-server-bridge');

const address = 'http://127.0.0.1:4000';
const pngData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL6EAAAAASUVORK5CYII=';
const model = (slug, id) => ({
  slug, name: 'Test model',
  capabilities: { optionDescriptors: [{ id, options: [{ id: 'low' }, { id: 'high' }] }] },
});
const provider = (instanceId, option) => ({
  instanceId, displayName: instanceId, driver: instanceId, enabled: true, installed: true,
  models: [model('test-model', option)],
});
const config = {
  environment: { serverVersion: '1.0.0' },
  providers: [
    provider('codex', 'reasoningEffort'), provider('antigravity', 'thought_level'), provider('claudeAgent', 'effort'),
    { instanceId: 'missing', enabled: true, installed: false, message: 'token=private-marker' },
    { instanceId: 'disabled', enabled: false },
  ],
};
const rawProject = { id: 'p1', title: 'Project', workspaceRoot: process.cwd(), pinnedAt: 'now', updatedAt: 'today' };
const rawThread = {
  id: 't1', projectId: 'p1', providerInstanceId: 'codex', modelSelection: {
    instanceId: 'codex', model: 'test-model', options: [{ id: 'reasoningEffort', value: 'high' }],
  },
};

test('loopback origins require a literal allowed host and an explicit valid HTTP port', () => {
  assert.equal(validateLoopbackOrigin(address), address);
  assert.equal(validateLoopbackOrigin('http://localhost:65535'), 'http://localhost:65535');
  for (const rejected of [
    'http://localhost', 'http://localhost:0', 'http://localhost:65536', 'http://localhost:80/',
    'http://localhost:80?x=1', 'http://localhost:80#x', 'http://localhost:80\n', 'http://localhost:80\\',
    'http://user@localhost:80', 'http://127.0.0.1.example.org:80', 'https://localhost:80',
    'http://127.1:80', 'http://[::1]:80', 'http://2130706433:80', 'http://localhost\\@example.org:80',
    'http://%6cocalhost:80', ' http://127.0.0.1:80', null,
  ]) assert.throws(() => validateLoopbackOrigin(rejected), /loopback origin/);
});

test('loopback WebSocket receives large and fragmented messages and masks Pong', { timeout: 5000 }, async () => {
  const large = '0123456789abcdef'.repeat(200000);
  const fragmented = Buffer.from('第一段🎵' + 'b'.repeat(350) + '最后一段');
  const ping = Buffer.from([0, 0x50, 0xff]);
  const server = http.createServer();
  let peer;
  let ws;
  const pong = Buffer.alloc(6 + ping.length);
  let pongBytes = 0;

  server.on('upgrade', (request, socket) => {
    peer = socket;
    assert.equal(request.headers['sec-websocket-version'], '13');
    assert.equal(request.headers['sec-websocket-extensions'], undefined);
    const accept = createHash('sha1')
      .update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    const response = Buffer.from('HTTP/1.1 101 Switching Protocols\r\n' +
      'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    const largeHeader = Buffer.from([0x81, 127, 0, 0, 0, 0, 0, 0, 0, 0]);
    largeHeader.writeBigUInt64BE(BigInt(large.length), 2);
    // Start the first frame in the upgrade head and split a UTF-8 character across fragments.
    socket.write(Buffer.concat([response, largeHeader.subarray(0, 1)]));
    socket.write(largeHeader.subarray(1));
    socket.write(large);
    socket.write(Buffer.concat([
      Buffer.from([0x01, 10]), fragmented.subarray(0, 10),
      Buffer.from([0x89, ping.length]), ping,
      Buffer.from([0x80, 126, (fragmented.length - 10) >> 8, (fragmented.length - 10) & 0xff]),
      fragmented.subarray(10),
    ]));
    socket.on('data', chunk => {
      pongBytes += chunk.copy(pong, pongBytes);
      if (pongBytes === pong.length) server.emit('pong');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const gotPong = once(server, 'pong');
    ws = new LoopbackWebSocket('ws://localhost:' + server.address().port + '/ws');
    const messages = [];
    await Promise.all([gotPong, new Promise((resolve, reject) => {
      ws.addEventListener('close', () => reject(new Error('WebSocket closed before receiving both messages')), { once: true });
      ws.addEventListener('message', event => {
        messages.push(event.data);
        if (messages.length === 2) resolve();
      });
    })]);
    assert.ok(messages[0] === large, 'large text frame must arrive intact');
    assert.equal(messages[1], fragmented.toString());
    assert.equal(pong[0], 0x8a);
    assert.equal(pong[1], 0x80 | ping.length);
    assert.deepEqual(pong.subarray(6).map((byte, index) => byte ^ pong[2 + index % 4]), ping);
  } finally {
    ws?.close();
    peer?.destroy();
    await new Promise(resolve => server.close(resolve));
  }
});

test('pairing handles JSON and text without falling back to a non-loopback endpoint', () => {
  const expected = { origin: address, credential: 'sample-credential' };
  assert.deepEqual(parsePairingOutput(JSON.stringify({ credential: expected.credential, pairUrl: address + '/pair' })), expected);
  assert.deepEqual(parsePairingOutput('Found server (' + address + ').\n' +
    'Open ' + address + '/pair#token=sample%2Dcredential'), expected);
  assert.throws(() => parsePairingOutput('http://evil.test:4000/pair#token=secret'), /loopback origin/);
  assert.throws(() => parsePairingOutput(address + '/pair#token=%0d%0a'), /invalid pairing credential/);
  assert.throws(() => parsePairingOutput(address + '/pair#token=abc&more=def'), /invalid pairing URL/);
});

test('redaction removes URL tokens, websocket tickets, bearer authorization, and cookies', () => {
  const inputs = [
    '#token=private-marker', '?token=private-marker&x=1', 'token=private-marker', 'wsTicket=private-marker',
    'Authorization: Bearer private-marker', 'Cookie: t3=private-marker; another=value',
    'Set-Cookie: t3=private-marker; Path=/', '{"credential":"private-marker"}', '{"ticket":"private-marker"}',
  ];
  for (const value of inputs) {
    const redacted = redactTokens(value);
    assert.match(redacted, /\[REDACTED\]/);
    assert.doesNotMatch(redacted, /private-marker/);
  }
});

test('provider and shell mappers translate server model descriptors and activity status', () => {
  const capabilities = mapServerConfigToCapabilities(config);
  for (const [id, optionKey] of Object.entries({ codex: 'reasoningEffort', antigravity: 'thought_level', claudeAgent: 'effort' })) {
    assert.equal(capabilities[id].available, true);
    assert.deepEqual(capabilities[id].models[0], {
      id: 'test-model', label: 'Test model', shortName: 'Test model', optionKey, reasoningEfforts: ['low', 'high'],
      isDefault: false, isLegacy: false, isCustom: false, hidden: false, favorite: false,
      options: model('test-model', optionKey).capabilities.optionDescriptors, speedOption: null,
    });
  }
  assert.equal(capabilities.missing.available, false);
  assert.equal(capabilities.missing.error, 'token=[REDACTED]');
  assert.equal(capabilities.disabled, undefined);
  assert.deepEqual(mapShellProject(rawProject), {
    id: 'p1', name: 'Project', cwd: process.cwd(), scripts: [], archived: false, pinned: true,
    created_at: undefined, updated_at: 'today',
  });
  const thread = mapShellThread({ ...rawThread, activityRunStatus: 'starting', pinnedAt: 'now', hasUnread: true });
  assert.equal(thread.status, 'running');
  assert.equal(thread.reasoning_effort, 'high');
  assert.equal(thread.pinned, 1);
  assert.equal(thread.unread, 1);
  assert.equal(mapShellThread({ ...rawThread, pendingRuntimeRequest: {} }).status, 'waiting');
  const nested = mapShellThread({
    ...rawThread, lineage: { parentThreadId: 'parent', relationshipToParent: 'subagent' },
    parentThreadId: 'ignored-parent', relationshipToParent: 'fork', pendingRequestCount: 1,
    status: 'running',
  });
  assert.equal(nested.parent_thread_id, 'parent');
  assert.equal(nested.relationship_to_parent, 'subagent');
  assert.equal(nested.status, 'waiting');
  const flat = mapShellThread({
    ...rawThread, parentThreadId: 'parent', relationshipToParent: 'fork', status: 'failed',
  });
  assert.equal(flat.parent_thread_id, 'parent');
  assert.equal(flat.relationship_to_parent, 'fork');
  assert.equal(flat.status, 'failed');
});

test('provider models honor visibility, custom ordering, favorites and runtime modes', () => {
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  const effort = { id: 'reasoningEffort', options: efforts.map(id => ({ id })) };
  const tier = { id: 'serviceTier', options: [{ id: 'default' }, { id: 'priority' }] };
  const providerConfig = {
    providers: [
      {
        ...provider('codex', 'reasoningEffort'), installedVersion: '1.2.3', status: 'ready',
        supportedRuntimeModes: ['auto'],
        models: [
          model('unranked-first', 'reasoningEffort'),
          { ...model('advanced', 'reasoningEffort'), shortName: 'Advanced', isDefault: true, isCustom: true,
            capabilities: { optionDescriptors: [effort, tier] } },
          { ...model('hidden', 'reasoningEffort'), isLegacy: true },
          model('unranked-last', 'reasoningEffort'),
        ],
      },
      provider('claudeAgent', 'effort'),
      { ...provider('disabled', 'effort'), enabled: false },
    ],
    settings: {
      providerModelPreferences: {
        codex: { hiddenModels: ['hidden'], modelOrder: ['hidden', 'unknown', 'advanced'] },
        claudeAgent: { hiddenModels: ['test-model'] },
      },
      favorites: [{ provider: 'codex', model: 'advanced' }],
      providerInstances: { disabled: { config: { binaryPath: 'cli', environment: { apiKey: 'private-marker' } } } },
    },
  };
  const { codex, claudeAgent, disabled } = mapServerConfigToCapabilities(providerConfig);
  assert.deepEqual(codex.models.map(item => item.id), ['advanced', 'unranked-first', 'unranked-last']);
  assert.deepEqual(codex.allModels.map(item => item.id), ['hidden', 'advanced', 'unranked-first', 'unranked-last']);
  assert.equal(codex.allModels[0].hidden, true);
  assert.equal(codex.allModels[0].isLegacy, true);
  assert.deepEqual(codex.models[0], {
    id: 'advanced', label: 'Test model', shortName: 'Advanced', isDefault: true, isCustom: true, isLegacy: false,
    hidden: false, favorite: true, reasoningEfforts: efforts, optionKey: 'reasoningEffort', options: [effort, tier],
    speedOption: {
      id: 'serviceTier', type: 'select', values: ['default', 'priority'], standardValue: 'default', fastValue: 'priority',
    },
  });
  assert.deepEqual(codex.supportedRuntimeModes, ['auto']);
  assert.deepEqual(claudeAgent.supportedRuntimeModes, ['approval-required', 'auto-accept-edits', 'auto', 'full-access']);
  assert.equal(codex.version, '1.2.3');
  assert.equal(codex.status, 'ready');
  assert.equal(claudeAgent.models[0].hidden, true);
  assert.equal(disabled, undefined);
  const summaries = mapServerProvidersSummary(providerConfig);
  assert.equal(summaries.length, 3);
  assert.deepEqual(summaries[0].allModels, codex.allModels);
  assert.equal(summaries[2].enabled, false);
  assert.deepEqual(summaries[2].config, { binaryPath: 'cli' });
});

test('T3 settings reads omit private fields and restrict provider configurations', () => {
  assert.deepEqual(sanitizeT3SettingsForRenderer({
    defaultRuntimeMode: 'auto',
    cloudSpeechCredentials: { key: 'private-marker' },
    sourceControlHosts: { host: {} },
    secretProviders: ['private-marker'],
    observability: { endpoint: 'private-marker' },
    defaultModelSelection: { model: 'test-model', options: [{ id: 'effort', value: 'high', sessionToken: 'private-marker' }] },
    providerInstances: {
      codex: {
        driver: 'codex', displayName: 'Codex', enabled: true, metadata: 'extra',
        config: { binaryPath: 'cli', launchArgs: ['--verbose'], customModels: [{ slug: 'test-model', apiKey: 'private-marker' }],
          env: { PASSWORD: 'private-marker' } },
      },
    },
    backgroundActivity: { overrides: { git: 10, authorizationSecret: 'private-marker' } },
  }), {
    defaultRuntimeMode: 'auto',
    defaultModelSelection: { model: 'test-model', options: [{ id: 'effort', value: 'high' }] },
    providerInstances: {
      codex: { driver: 'codex', displayName: 'Codex', enabled: true,
        config: { binaryPath: 'cli', launchArgs: ['--verbose'], customModels: [{ slug: 'test-model' }] } },
    },
    backgroundActivity: { overrides: { git: 10 } },
  });
});

test('T3 settings patches allow only writable fields and validate enum values', () => {
  assert.deepEqual(sanitizeT3SettingsPatch({
    defaultRuntimeMode: 'full-access', idleCompaction: 'off', responseStreamingMode: 'paragraph',
    defaultAutoPull: false, defaultModelSelection: { model: 'other' }, favorites: [], providerModelPreferences: {},
    cloudSpeechCredentials: 'private-marker', sourceControlHosts: {}, secretProviders: {}, observability: {},
    arbitrary: 'extra', apiKey: 'private-marker',
    providerInstances: { codex: { enabled: false, token: 'private-marker', config: { homePath: 'test', password: 'private-marker' } } },
    storageCleanup: { logsAfterDays: 30, cookies: 'private-marker' },
    setModelsHidden: [{ provider: 'codex', model: 'test-model', hidden: true, secret: 'private-marker', extra: true }],
    setModelFavorites: [{ provider: 'codex', model: 'test-model', favorite: false, extra: true }],
  }), {
    defaultRuntimeMode: 'full-access', idleCompaction: 'off', responseStreamingMode: 'paragraph', defaultAutoPull: false,
    providerInstances: { codex: { enabled: false, config: { homePath: 'test' } } },
    storageCleanup: { logsAfterDays: 30 },
    setModelsHidden: [{ provider: 'codex', model: 'test-model', hidden: true }],
    setModelFavorites: [{ provider: 'codex', model: 'test-model', favorite: false }],
  });
  for (const key of ['defaultRuntimeMode', 'idleCompaction', 'responseStreamingMode']) {
    assert.throws(() => sanitizeT3SettingsPatch({ [key]: 'invalid' }), new RegExp('Invalid ' + key));
  }
});

test('thread projection reconstructs text, work groups and pending approval and question cards', () => {
  const changes = [{ path: 'example.txt', kind: 'modify' }];
  const questions = [{
    id: 'q1', header: 'Choice', question: 'Continue?', options: [{ label: 'Yes', description: 'Proceed' }],
    multiSelect: false, required: true, isOther: false, allowCustom: true, isSecret: true,
  }];
  const options = [{ decision: 'accept', label: 'Approve', warning: 'Runs a command' }];
  const locations = [{ path: 'example.txt' }];
  const runId = 'r1';
  const view = mapThreadProjection({
    thread: rawThread, runs: [{ id: runId, status: 'running' }],
    messages: [{ id: 'u', role: 'user', text: 'Hello', runId }, { id: 'a', role: 'assistant', text: 'Answer', runId }],
    turnItems: [
      { id: 'text', type: 'assistant_message', messageId: 'a', textOmitted: true },
      { id: 'r', type: 'reasoning', text: 'Thinking', runId },
      { id: 'cmd', type: 'command_execution', input: 'git status', status: 'running', runId },
      { id: 'change', type: 'file_change', changes, runId },
      { id: 'approval-card', type: 'approval_request', runtimeRequestId: 'ap', prompt: 'Approve this', requestKind: 'command',
        options, locations, supportsFeedback: false, cwd: 'workspace', grantRoot: 'workspace/root' },
      { id: 'question-card', type: 'user_input_request', requestId: 'qu', questions },
    ],
    runtimeRequests: [
      { id: 'ap', status: 'pending', runId }, { id: 'qu', status: 'pending', runId }, { id: 'old', status: 'completed' },
    ],
  }, 'draft');
  assert.equal(view.thread.status, 'waiting');
  assert.equal(view.thread.active_run_id, runId);
  assert.equal(view.messages.length, 2);
  assert.equal(view.messages[1].content, 'Answer');
  assert.equal(view.messages[1].reasoning, 'Thinking');
  assert.equal(view.activities[0].message_id, 'a');
  assert.equal(view.activities[0].kind, 'commandExecution');
  assert.equal(view.activities[0].detail, 'git status');
  assert.equal(view.activities[1].kind, 'fileChange');
  assert.deepEqual(view.activities[1].payload.changes, changes);
  assert.deepEqual(view.pendingRequests.map(request => request.kind), ['approval', 'question']);
  assert.equal(view.pendingRequests[0].prompt, 'Approve this');
  assert.deepEqual(view.pendingRequests[0].options, options);
  assert.deepEqual(view.pendingRequests[0].files, locations);
  assert.equal(view.pendingRequests[0].supportsFeedback, false);
  assert.equal(view.pendingRequests[0].cwd, 'workspace');
  assert.equal(view.pendingRequests[0].grantRoot, 'workspace/root');
  assert.equal(view.pendingRequests[1].supportsFeedback, true);
  assert.equal(view.pendingRequests[1].options, null);
  assert.deepEqual(view.pendingRequests[1].questions, questions);
  assert.deepEqual(view.queue, []);
  assert.equal(view.draft, 'draft');
});

test('bridge restarts a timed-out thread subscription once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  let stops = 0;
  let publishSnapshot;
  const client = {
    async connect() {},
    getStatus: () => ({ connected: true, origin: address }),
    async call() { return config; },
    subscribe(tag, payload, onValue) {
      if (tag.endsWith('subscribeShell')) {
        onValue({ kind: 'snapshot', snapshot: { projects: [rawProject], threads: [rawThread] } });
        return () => {};
      }
      attempts++;
      publishSnapshot = () => onValue({
        kind: 'snapshot', projection: { thread: { ...rawThread, id: payload.threadId } },
      });
      return () => { stops++; };
    },
    async dispose() {},
  };
  const bridge = createT3ServerBridge({
    mode: 't3-isolated', getIsolatedBaseDir: () => process.cwd(), rpcClientFactory: () => client,
  });
  try {
    assert.equal((await bridge.connect()).ok, true);
    const pending = bridge.readThread('t1');
    const sameThread = bridge.readThread('t1');
    const staleSnapshot = publishSnapshot;
    t.mock.timers.tick(10000);
    await new Promise(setImmediate);
    assert.equal(attempts, 2);
    assert.equal(stops, 1);
    staleSnapshot();
    publishSnapshot();
    assert.equal((await pending).thread.id, 't1');
    assert.equal((await sameThread).thread.id, 't1');
  } finally {
    await bridge.dispose();
  }
});

test('bridge updates model speed and settled state and opens files in the thread worktree', async t => {
  const scope = await fs.mkdtemp(path.join(os.tmpdir(), 'mineradio-parity-test-'));
  t.after(() => fs.rm(scope, { recursive: true, force: true }));
  const cwd = path.join(scope, 'worktree & quote');
  await fs.mkdir(cwd);
  await fs.writeFile(path.join(cwd, 'notes.md'), 'one\ntwo');
  const project = { ...rawProject, workspaceRoot: scope };
  const thread = { ...rawThread, worktreePath: cwd };
  const speedDescriptors = [
    { id: 'serviceTier', options: [{ id: 'default' }, { value: 'priority' }] },
    { key: 'fastMode', type: 'boolean' },
  ];
  const serverConfig = {
    ...config,
    providers: [{
      ...config.providers[0],
      models: speedDescriptors.map((descriptor, index) => ({
        ...model(index ? 'boolean-model' : 'test-model', 'reasoningEffort'),
        capabilities: { optionDescriptors: [
          { id: 'reasoningEffort', options: [{ id: 'low' }, { id: 'high' }] }, descriptor,
        ] },
      })),
    }],
  };
  const [selectModel, booleanModel] = mapServerConfigToCapabilities(serverConfig).codex.models;
  assert.deepEqual(selectModel.speedOption, {
    id: 'serviceTier', type: 'select', values: ['default', 'priority'], standardValue: 'default', fastValue: 'priority',
  });
  assert.deepEqual(booleanModel.speedOption, {
    id: 'fastMode', type: 'boolean', values: [], standardValue: false, fastValue: true,
  });
  assert.equal(mapShellThread({ ...thread, settledAt: 'now' }).settled, 1);
  assert.equal(mapShellThread({ ...thread, modelSelection: { options: { fastMode: false } } }).service_tier, 'default');
  const calls = [];
  let rejectSettle = false;
  const client = {
    async connect() {},
    getStatus: () => ({ connected: true, origin: address }),
    async call(tag, payload) {
      if (tag === 'server.getConfig') return serverConfig;
      assert.equal(tag, 'orchestration.dispatchCommand');
      calls.push(payload);
      if (rejectSettle && payload.type === 'thread.settle') throw new Error('Unsupported command');
      return {};
    },
    subscribe(tag, payload, onValue) {
      assert.equal(tag, 'orchestration.subscribeShell');
      onValue({ kind: 'snapshot', snapshot: { projects: [project], threads: [thread] } });
      return () => {};
    },
    async dispose() {},
  };
  const bridge = createT3ServerBridge({
    mode: 't3-isolated', getIsolatedBaseDir: () => scope, rpcClientFactory: () => client,
  });
  try {
    assert.equal((await bridge.connect()).ok, true);
    const updated = await bridge.updateThread('t1', { serviceTier: 'priority' });
    assert.equal(updated.service_tier, 'priority');
    assert.equal(calls.at(-1).type, 'thread.model-selection.set');
    assert.deepEqual(calls.at(-1).modelSelection.options,
      [{ id: 'reasoningEffort', value: 'high' }, { id: 'serviceTier', value: 'priority' }]);
    await bridge.updateThread('t1', { reasoningEffort: 'low' });
    assert.deepEqual(calls.at(-1).modelSelection.options,
      [{ id: 'reasoningEffort', value: 'low' }, { id: 'serviceTier', value: 'priority' }]);
    const standard = await bridge.updateThread('t1', { model: 'boolean-model', service_tier: 'default' });
    assert.equal(standard.service_tier, 'default');
    assert.deepEqual(calls.at(-1).modelSelection.options.at(-1), { id: 'fastMode', value: false });
    assert.equal((await bridge.updateThread('t1', { settled: true })).settled, 1);
    assert.equal(calls.at(-1).type, 'thread.settle');
    assert.equal((await bridge.updateThread('t1', { settled: false })).settled, 0);
    assert.equal(calls.at(-1).type, 'thread.unsettle');
    rejectSettle = true;
    await assert.rejects(bridge.updateThread('t1', { settled: true }), /无法更新会话完成状态/);
    assert.equal(bridge.getBootstrap().threads[0].settled, 0);

    assert.equal(bridge.readProjectFile({ threadId: 't1', filePath: 'notes.md' }).lineCount, 2);
    assert.deepEqual(bridge.listOpenInTargets().map(target => target.id), ['explorer', 'vscode', 'cursor', 'terminal']);
    const shell = { async openPath(dir) { assert.equal(dir, cwd); return ''; } };
    assert.deepEqual(await bridge.openProjectIn({ threadId: 't1', target: 'explorer' }, shell),
      { ok: true, target: 'explorer', path: cwd });
  } finally {
    await bridge.dispose();
  }
});

test('bridge emits incremental MineRadio updates and unsubscribes the previous thread', async () => {
  const events = [];
  const streams = new Map();
  const unsubscribed = [];
  const calls = [];
  const client = {
    async connect() {},
    getStatus: () => ({ connected: true, origin: address }),
    async call(tag, payload) { calls.push([tag, payload]); return tag === 'server.getConfig' ? config : {}; },
    subscribe(tag, payload, onValue) {
      const key = payload.threadId ?? 'shell';
      streams.set(key, onValue);
      const snapshot = tag.endsWith('subscribeShell')
        ? { snapshot: { projects: [rawProject], threads: [rawThread] } }
        : { projection: { thread: { ...rawThread, id: key }, messages: [], turnItems: [], runs: [], runtimeRequests: [] } };
      onValue({ kind: 'snapshot', ...snapshot });
      return () => { unsubscribed.push(key); streams.delete(key); };
    },
    async dispose() {},
  };
  const bridge = createT3ServerBridge({
    mode: 't3-isolated', getIsolatedBaseDir: () => process.cwd(), rpcClientFactory: () => client,
    emit: event => events.push(event),
  });
  try {
    assert.equal((await bridge.connect()).ok, true);
    await bridge.readThread('t1');
    const chunk = (type, payload) => streams.get('t1')({ kind: 'event', event: { type, payload } });
    chunk('run.created', { id: 'run', status: 'running' });
    chunk('message.updated', { id: 'assistant', role: 'assistant', runId: 'run', streaming: true, text: 'Hi' });
    chunk('message.updated', { id: 'assistant', role: 'assistant', runId: 'run', streaming: true, text: 'Hi there' });
    chunk('turn-item.updated', { id: 'r', type: 'reasoning', runId: 'run', text: 'Work' });
    chunk('turn-item.updated', { id: 'cmd', type: 'command_execution', runId: 'run', input: 'echo hi', status: 'running' });
    chunk('runtime-request.updated', { id: 'request', runId: 'run', status: 'pending' });
    assert.equal(await bridge.respondRequest('request', { decision: 'allow_session' }), true);
    const command = () => {
      const [tag, { commandId, createdAt, ...payload }] = calls.at(-1);
      assert.equal(tag, 'orchestration.dispatchCommand');
      assert.ok(commandId && createdAt);
      return payload;
    };
    assert.deepEqual(command(), {
      type: 'runtime-request.respond', threadId: 't1', requestId: 'request', decision: 'acceptForSession',
    });
    assert.equal(await bridge.respondRequest('request', { decision: 'decline', feedback: ' Try another command. ' }), true);
    assert.deepEqual(command(), {
      type: 'runtime-request.respond', threadId: 't1', requestId: 'request', decision: 'decline', feedback: 'Try another command.',
    });
    const questions = [{ id: 'text' }, { id: 'legacy' }, { id: 'multi', multiSelect: true },
      { id: 'empty', multiSelect: true, required: false }];
    chunk('runtime-request.updated', { id: 'question', kind: 'question', status: 'pending', questions });
    assert.equal(await bridge.respondRequest('question', { answers: {
      text: ' Markdown ', legacy: { answers: [' Plain ', ' ', ' HTML'] }, multi: [' A ', ' ', 'B'], empty: [],
    } }), true);
    assert.deepEqual(command(), {
      type: 'runtime-request.respond', threadId: 't1', requestId: 'question',
      answers: { text: 'Markdown', legacy: 'Plain, HTML', multi: ['A', 'B'], empty: [] },
    });
    assert.equal(await bridge.respondRequest('question', { dismiss: true }), true);
    assert.deepEqual(command(), { type: 'thread.user-input.dismiss', threadId: 't1', requestId: 'question' });
    chunk('runtime-request.updated', { id: 'question', status: 'completed' });
    assert.equal(await bridge.respondRequest('question', { dismiss: true }), false);
    chunk('runtime-request.updated', { id: 'request', status: 'completed' });
    chunk('run.updated', { id: 'run', status: 'completed' });
    assert.deepEqual(events.filter(event => event.type === 'assistant_delta').map(event => event.delta), ['Hi', ' there']);
    assert.equal(events.find(event => event.type === 'reasoning_delta').delta, 'Work');
    assert.equal(events.find(event => event.type === 'activity_upsert').activity.message_id, 'assistant');
    assert(events.some(event => event.type === 'request_pending' && event.request.id === 'request'));
    assert(events.some(event => event.type === 'request_resolved' && event.requestId === 'request'));
    assert(events.some(event => event.type === 'turn_completed' && event.messageId === 'assistant'));
    assert.equal((await bridge.readThread('t1')).thread.status, 'idle');
    await bridge.readThread('t2');
    assert.deepEqual(unsubscribed, ['t1']);
  } finally {
    await bridge.dispose();
  }
  assert.deepEqual(unsubscribed, ['t1', 'shell', 't2']);
});

async function eventually(assertion) {
  for (let attempt = 0; ; attempt += 1) {
    try { return await assertion(); } catch (error) {
      if (attempt === 39) throw error;
      await delay(100);
    }
  }
}

test('asset HTTP methods reject invalid paths and upload sizes before connecting', async t => {
  const client = createT3RpcClient({ mode: 't3-isolated' });
  t.after(() => client.dispose());
  const bytes = Buffer.from('data');
  for (const url of ['http://127.0.0.1:80/api/attachments/upload/1', '/api/attachments/upload/..',
    '/api/attachments/upload/../1', '/api/attachments/upload/%2e%2e', '/api/attachments/upload/1?x=1',
    '/api/attachments/upload/1\n']) {
    await assert.rejects(client.uploadAttachment(url, bytes), /Invalid T3 attachment upload URL/);
  }
  await assert.rejects(client.uploadAttachment('/api/attachments/upload/1', Buffer.alloc(0)), /upload size/);
  for (const url of ['https://example.com/api/assets/1/file', '/api/assets/../file', '/api/assets/1/..',
    '/api/assets/1/%2e%2e', '/api/assets/1/%252e%252e', '/api/assets/1/a%2Fb', '/api/assets/1/a%5Cb',
    '/api/assets/1/file?token=test', '/api/assets/1/file#fragment', '/api/assets/1/file\n']) {
    await assert.rejects(client.fetchAssetBytes(url), /Invalid T3 asset URL/);
  }
});

test('bridge persists images and uploads other files before dispatch, preserving attachment order', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mineradio-attachments-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const calls = [];
  const uploads = [];
  const client = {
    async connect() {},
    getStatus: () => ({ connected: true, origin: address }),
    async call(tag, payload) {
      calls.push([tag, payload]);
      if (tag === 'server.getConfig') return config;
      if (tag === 'assets.persistChatAttachments') {
        return { attachments: payload.attachments.map((image, index) => ({ ...image, id: 'image-' + index })) };
      }
      if (tag === 'attachments.createUploadUrl') {
        return { attachmentId: 'upload-' + payload.name, relativeUrl: '/upload/' + payload.name };
      }
      if (tag === 'assets.createUrl') return { relativeUrl: '/asset' };
      return {};
    },
    async uploadAttachment(url, buffer, mimeType) { uploads.push([url, buffer, mimeType]); },
    async fetchAssetBytes() { return { buffer: Buffer.from('<svg/>'), contentType: 'image/svg+xml' }; },
    subscribe(tag, _payload, onValue) {
      if (tag.endsWith('subscribeShell')) {
        onValue({ kind: 'snapshot', snapshot: { projects: [rawProject], threads: [rawThread] } });
      } else {
        onValue({ kind: 'snapshot', projection: {
          thread: rawThread, runtimeRequests: [{ id: 'question', kind: 'question', status: 'pending', questions: [{ id: 'file' }] }],
        } });
      }
      return () => {};
    },
    async dispose() {},
  };
  const bridge = createT3ServerBridge({
    mode: 't3-isolated', getIsolatedBaseDir: () => directory, rpcClientFactory: () => client,
  });
  t.after(() => bridge.dispose());
  assert.equal((await bridge.connect()).ok, true);
  const sources = [
    ['png', 'application/octet-stream', Buffer.from(pngData, 'base64')],
    ['txt', 'text/plain', Buffer.from('notes')],
    ['jpg', 'IMAGE/JPEG', Buffer.from([0xff, 0xd8, 0xff])],
    ['svg', 'image/svg+xml', Buffer.from('<svg/>')],
    ['gif', '', Buffer.from('GIF89a')],
    ['bmp', 'image/bmp', Buffer.from('BM')],
    ['webp', '', Buffer.from('RIFF....WEBP')],
    ['large.png', 'image/png', Buffer.alloc(10 * 1024 * 1024 + 1, 0xff)],
  ];
  const attachments = await Promise.all(sources.map(async ([ext, mimeType, bytes]) => {
    const name = 'test.' + ext;
    const source = path.join(directory, name);
    await fs.writeFile(source, bytes);
    return { path: source, name, mimeType };
  }));
  const reused = { id: 'previous', type: 'image', name: 'previous.png', mimeType: 'image/png', sizeBytes: 20 };
  attachments.splice(2, 0, { ...reused, dataUrl: 'ignored' });
  const { userMessage } = await bridge.sendTurn({ threadId: rawThread.id, text: 'attachments', attachments });
  const [dispatchTag, dispatch] = calls.at(-1);
  assert.equal(dispatchTag, 'orchestration.dispatchCommand');
  assert.equal(dispatch.type, 'message.dispatch');
  const batch = calls.find(([tag]) => tag === 'assets.persistChatAttachments')[1];
  assert.equal(batch.threadId, rawThread.id);
  assert.equal(batch.messageId, dispatch.messageId);
  assert.deepEqual(batch.attachments.map(image => image.mimeType), ['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
  for (const [index, source] of [0, 2, 4, 6].entries()) {
    const { mimeType, dataUrl } = batch.attachments[index];
    assert.equal(dataUrl, 'data:' + mimeType + ';base64,' + sources[source][2].toString('base64'));
  }
  const uploadRequests = calls.filter(([tag]) => tag === 'attachments.createUploadUrl').map(([, payload]) => payload);
  assert.deepEqual(uploadRequests.map(({ type, mimeType }) => [type, mimeType]),
    [['file', 'text/plain'], ['file', 'image/svg+xml'], ['file', 'image/bmp'], ['image', 'image/png']]);
  assert.deepEqual(uploads, [1, 3, 5, 7].map((source, index) => [
    '/upload/' + uploadRequests[index].name, sources[source][2], uploadRequests[index].mimeType,
  ]));
  assert.deepEqual(dispatch.attachments.map(({ id }) => id), [
    'image-0', 'upload-test.txt', 'previous', 'image-1', 'upload-test.svg', 'image-2',
    'upload-test.bmp', 'image-3', 'upload-test.large.png',
  ]);
  assert.deepEqual(dispatch.attachments[2], reused);
  for (const attachment of dispatch.attachments) {
    assert.deepEqual(Object.keys(attachment).sort(), ['id', 'mimeType', 'name', 'sizeBytes', 'type']);
  }
  assert.deepEqual(userMessage.attachments, dispatch.attachments);
  await bridge.readThread(rawThread.id);
  assert.equal(await bridge.respondRequest('question', {
    answers: { file: '' }, attachmentsByQuestionId: { file: [attachments[0], attachments.at(-1)], empty: [] },
  }), true);
  assert.equal(calls.at(-1)[0], 'orchestration.dispatchCommand');
  const { type, threadId, requestId, answers, attachmentsByQuestionId, response } = calls.at(-1)[1];
  assert.equal(type, 'runtime-request.respond');
  assert.equal(threadId, rawThread.id);
  assert.equal(requestId, 'question');
  assert.equal(response, undefined);
  assert.deepEqual(answers, {});
  assert.deepEqual(attachmentsByQuestionId.file, [dispatch.attachments[0], dispatch.attachments.at(-1)]);
  assert.deepEqual(Object.keys(attachmentsByQuestionId), ['file']);
  const [persist] = calls.filter(([tag]) => tag === 'assets.persistChatAttachments').slice(-1);
  assert.equal(persist[1].threadId, rawThread.id);
  assert.notEqual(persist[1].messageId, batch.messageId);
  assert.equal(persist[1].attachments.length, 1);
  assert.equal(uploads.at(-1)[0], '/upload/' + attachments.at(-1).name);
  assert.deepEqual(await bridge.getAttachmentPreview({ id: '../outside', mimeType: 'image/png' }), { ok: false });
  assert.deepEqual(await bridge.getAttachmentPreview({ id: 'valid', mimeType: 'image/svg+xml' }), { ok: false });
  assert.equal(calls.at(-1)[0], dispatchTag);
  assert.deepEqual(await bridge.getAttachmentPreview({ id: 'valid' }), { ok: false });
  assert.equal(calls.at(-1)[0], 'assets.createUrl');
});

test('tracker and stacked Git methods map RPC payloads, results and validation', async t => {
  const calls = [];
  const responses = new Map([
    ['server.getConfig', config],
    ['pullRequests.list', { items: [{ number: 11 }], providers: ['github'] }],
    ['issues.list', { issues: [{ number: 12 }], trackers: ['github'] }],
    ['issues.detail', { number: 12, title: 'Example' }],
  ]);
  const client = {
    async connect() {},
    async dispose() {},
    getStatus: () => ({ connected: true, origin: address }),
    async call(tag, payload, options) {
      calls.push({ tag, payload, options });
      const result = responses.get(tag);
      if (result instanceof Error) throw result;
      return result ?? { ok: true };
    },
    subscribe(_tag, _payload, onValue) {
      onValue({ kind: 'snapshot', snapshot: { projects: [rawProject], threads: [rawThread] } });
      return () => {};
    },
  };
  const bridge = createT3ServerBridge({
    mode: 't3-isolated', getIsolatedBaseDir: () => process.cwd(), rpcClientFactory: () => client,
  });
  t.after(() => bridge.dispose());
  assert.equal((await bridge.connect()).ok, true);
  assert.deepEqual(await bridge.listPullRequests({ projectId: 'p1', state: 'merged', query: '  ' + 'q'.repeat(210) + '  ' }),
    { ok: true, pullRequests: [{ number: 11 }], providers: ['github'], error: '' });
  assert.deepEqual(calls.at(-1), {
    tag: 'pullRequests.list', payload: { projectId: 'p1', state: 'merged', limit: 40, query: 'q'.repeat(200) },
    options: { timeoutMs: 20000 },
  });
  assert.deepEqual(await bridge.listIssues(), { ok: true, issues: [{ number: 12 }], trackers: ['github'], error: '' });
  assert.deepEqual(calls.at(-1), {
    tag: 'issues.list', payload: { state: 'open', limit: 40 }, options: { timeoutMs: 20000 },
  });
  for (const [tag, key, list] of [
    ['pullRequests.list', 'pullRequests', bridge.listPullRequests], ['issues.list', 'issues', bridge.listIssues],
  ]) {
    responses.set(tag, new Error('No tracker configured: token=private-marker'));
    assert.deepEqual(await list(), { ok: true, [key]: [], unavailableReason: 'No tracker configured: token=[REDACTED]' });
  }
  const ref = { projectId: 'p1', provider: 'github', number: 12 };
  assert.deepEqual(await bridge.readIssue(ref), { number: 12, title: 'Example' });
  assert.deepEqual(calls.at(-1), { tag: 'issues.detail', payload: ref, options: { timeoutMs: 15000 } });
  await bridge.commentOnIssue({ ...ref, body: ' Comment ' });
  assert.deepEqual(calls.at(-1), { tag: 'issues.comment', payload: { ...ref, body: ' Comment ' }, options: undefined });
  await bridge.setIssueState({ ...ref, state: 'closed' });
  assert.deepEqual(calls.at(-1), { tag: 'issues.setState', payload: { ...ref, state: 'closed' }, options: undefined });
  await bridge.runGitAction({ projectId: 'p1', threadId: 't1', action: 'commit', commitMessage: '  Update  ' });
  const { actionId, ...gitPayload } = calls.at(-1).payload;
  assert.match(actionId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(gitPayload, {
    cwd: process.cwd(), action: 'commit', commitMessage: 'Update', projectId: 'p1', threadId: 't1',
  });
  assert.equal(calls.at(-1).tag, 'git.runStackedAction');
  assert.deepEqual(calls.at(-1).options, { timeoutMs: 45000 });
  const validCalls = calls.length;
  await assert.rejects(bridge.listIssues({ state: 'merged' }), /Invalid .* state/);
  await assert.rejects(bridge.commentOnIssue({ ...ref, body: ' ' }), /comment body/);
  await assert.rejects(bridge.setIssueState({ ...ref, state: '' }), /Issue state/);
  await assert.rejects(bridge.runGitAction({ projectId: 'p1', action: 'push' }), /Invalid stacked Git action/);
  await assert.rejects(bridge.terminalWrite({ threadId: 't1', data: 'x'.repeat(65537) }), /65536/);
  assert.equal(calls.length, validCalls);
});

test('history bridge maps native and ACP RPCs, validates IDs and creates a missing project', async t => {
  const candidate = { path: path.join(process.cwd(), 'history-workspace') };
  const session = { sessionId: 'session-1', title: 'Previous session' };
  const calls = [];
  const responses = new Map([
    ['server.getConfig', config],
    ['agentSessions.scan', { candidates: [candidate], scannedAt: '2026-01-01T00:00:00Z', truncated: true }],
    ['agentSessions.import', { importedCount: 2, skippedCount: 1 }],
    ['server.listAcpRegistrySessions', { sessions: [session], nextCursor: 'next', canLoad: true }],
    ['server.importAcpRegistrySession', { threadId: 't1', imported: true }],
  ]);
  const client = {
    async connect() {},
    async dispose() {},
    getStatus: () => ({ connected: true, origin: address }),
    async call(tag, payload, options) {
      if (tag === 'projects.mutate') {
        assert.equal(payload.type, 'project.create');
        assert.equal(payload.workspaceRoot, candidate.path);
        assert.equal(payload.title, 'Native project');
        calls.push({ tag, projectId: payload.projectId });
        return { ...rawProject, id: payload.projectId, title: payload.title, workspaceRoot: payload.workspaceRoot };
      }
      calls.push({ tag, payload, options });
      return responses.get(tag);
    },
    subscribe(_tag, _payload, onValue) {
      onValue({ kind: 'snapshot', snapshot: { projects: [rawProject], threads: [] } });
      return () => {};
    },
  };
  const bridge = createT3ServerBridge({
    mode: 't3-isolated', getIsolatedBaseDir: () => process.cwd(), rpcClientFactory: () => client,
  });
  t.after(() => bridge.dispose());
  assert.equal((await bridge.connect()).ok, true);
  assert.deepEqual(await bridge.scanAgentSessions(), {
    ok: true, candidates: [candidate], scannedAt: '2026-01-01T00:00:00Z', truncated: true,
  });
  assert.deepEqual(calls.at(-1), { tag: 'agentSessions.scan', payload: {}, options: { timeoutMs: 25000 } });
  assert.deepEqual(await bridge.importAgentSession({ projectId: 'p1' }), {
    ok: true, projectId: 'p1', importedCount: 2, skippedCount: 1,
  });
  assert.deepEqual(calls.at(-1), {
    tag: 'agentSessions.import', payload: { projectId: 'p1' }, options: { timeoutMs: 45000 },
  });
  const imported = await bridge.importAgentSession({ path: candidate.path, title: 'Native project' });
  assert.deepEqual(calls.at(-2), { tag: 'projects.mutate', projectId: imported.projectId });
  assert.deepEqual(calls.at(-1), {
    tag: 'agentSessions.import',
    payload: { projectId: imported.projectId, expectedWorkspaceRoot: candidate.path },
    options: { timeoutMs: 45000 },
  });
  assert.deepEqual(imported, { ok: true, projectId: imported.projectId, importedCount: 2, skippedCount: 1 });
  assert.deepEqual(await bridge.listAcpSessions({ projectId: 'p1', cursor: 'current' }), {
    ok: true, sessions: [session], nextCursor: 'next', canLoad: true, canResume: false,
  });
  assert.deepEqual(calls.at(-1), {
    tag: 'server.listAcpRegistrySessions', payload: { instanceId: 'antigravity', projectId: 'p1', cursor: 'current' },
    options: { timeoutMs: 25000 },
  });
  assert.deepEqual(await bridge.importAcpSession({
    instanceId: 'custom', projectId: 'p1', sessionId: session.sessionId,
    title: 't'.repeat(1100), updatedAt: 'd'.repeat(130),
  }), { ok: true, threadId: 't1', imported: true });
  assert.deepEqual(calls.at(-1), {
    tag: 'server.importAcpRegistrySession', payload: {
      instanceId: 'custom', projectId: 'p1', sessionId: session.sessionId,
      title: 't'.repeat(1024), updatedAt: 'd'.repeat(128),
    }, options: { timeoutMs: 30000 },
  });
  const validCalls = calls.length;
  await assert.rejects(bridge.importAgentSession({ path: ' ' }), /project folder/);
  await assert.rejects(bridge.listAcpSessions({ projectId: '' }), /项目/);
  await assert.rejects(bridge.listAcpSessions({ projectId: 'p1', instanceId: ' ' }), /ACP 实例/);
  await assert.rejects(bridge.importAcpSession({ projectId: 'p1' }), /ACP 会话/);
  assert.equal(calls.length, validCalls);
});

test('new workspace IPC channels require a trusted sender and local shells echo and clean up', { timeout: 45000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mineradio-terminal-test-'));
  const events = [];
  const runtime = createAgentRuntime({ userDataPath: root, defaultCwd: root, emitEvent: event => events.push(event) });
  const handlers = new Map();
  const trusted = {};
  const detach = registerAgentIpc({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler), removeHandler: channel => handlers.delete(channel) },
    runtime, isTrustedSender: event => event === trusted,
  });
  try {
    const channels = [
      'terminal-attach', 'terminal-write', 'terminal-resize', 'terminal-clear', 'terminal-close',
      'pr-list', 'issues-list', 'issue-detail', 'issue-comment', 'issue-set-state', 'git-stacked-action',
      'scheduled-tasks-list', 'scheduled-task-upsert', 'scheduled-task-set-enabled',
      'scheduled-task-delete', 'scheduled-task-run-now',
      't3-settings-get', 't3-settings-update',
    ];
    for (const name of channels) {
      const handler = handlers.get('studio-agent:' + name);
      assert.equal(typeof handler, 'function', name);
      assert.throws(() => handler({}), /Unauthorized studio-agent IPC sender/, name);
    }
    const invoke = (name, input) => handlers.get('studio-agent:' + name)(trusted, input);
    assert.deepEqual(invoke('pr-list').pullRequests, []);
    assert.deepEqual(invoke('issues-list').issues, []);
    assert.deepEqual(invoke('scheduled-tasks-list').tasks, []);
    assert.throws(() => invoke('scheduled-task-run-now', { id: 'test' }), /T3 Code Server/);
    assert.deepEqual(invoke('t3-settings-get'), {
      ok: true, settings: null, providers: [], unavailableReason: '需连接 T3 Code Server',
    });
    assert.throws(() => invoke('t3-settings-update', {}), /需连接 T3 Code Server 后才能修改 T3 服务设置/);
    const { threads, projects } = runtime.getBootstrap();
    const input = { threadId: threads[0].id };
    const { snapshot } = invoke('terminal-attach', input);
    assert.equal(snapshot.cwd, root);
    assert(snapshot.pid > 0);
    await assert.rejects(invoke('terminal-write', { ...input, data: 'x'.repeat(65537) }), /65536/);
    await invoke('terminal-write', { ...input, data: 'echo LOCAL_TERM_OK\r\n' });
    await eventually(() => assert.match(events.filter(item => item.event?.type === 'output')
      .map(item => item.event.data).join(''), /LOCAL_TERM_OK/));
    assert.match(invoke('terminal-attach', input).snapshot.history, /LOCAL_TERM_OK/);
    await invoke('terminal-write', { ...input, data: '\x03' });
    assert.notEqual(invoke('terminal-attach', input).snapshot.pid, snapshot.pid);
    invoke('terminal-resize', { ...input, cols: 999, rows: 1 });
    invoke('terminal-clear', input);
    assert(events.some(item => item.event?.type === 'cleared'));
    const resized = invoke('terminal-attach', { ...input, cols: 999, rows: 1 }).snapshot;
    assert.deepEqual([resized.history, resized.cols, resized.rows], ['', 400, 5]);
    await invoke('terminal-close', input);
    assert.throws(() => process.kill(resized.pid, 0), { code: 'ESRCH' });
    const other = invoke('terminal-attach', { threadId: projects[0].id }).snapshot;
    await runtime.close();
    assert.throws(() => process.kill(other.pid, 0), { code: 'ESRCH' });
  } finally {
    detach();
    await runtime.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('live isolated T3 server pairs shared clients and accepts project, thread and dispatch commands', { timeout: 60000 }, async t => {
  if (!await resolveT3Cli()) return t.skip('T3 CLI is unavailable');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mineradio-t3-test-'));
  const baseDir = path.join(root, 't3');
  const workspace = path.join(root, 'workspace');
  const localDir = path.join(root, 'mineradio');
  await Promise.all([fs.mkdir(workspace), fs.mkdir(localDir)]);
  const store = createStore(localDir);
  const events = [];
  const sockets = [];
  class TrackedWebSocket extends LoopbackWebSocket {
    constructor(url) {
      super(url);
      sockets.push(this);
    }
  }
  const isolated = createT3ServerBridge({
    mode: 't3-isolated', getIsolatedBaseDir: () => baseDir, store, emit: event => events.push(event),
    rpcClientFactory: options => createT3RpcClient({ ...options, webSocketImpl: TrackedWebSocket }),
  });
  const shared = createT3ServerBridge({ mode: 't3-shared', getSharedBaseDir: () => baseDir });
  try {
    const result = await isolated.connect();
    assert.equal(result.ok, true, result.status.error);
    const status = isolated.getConnectionStatus();
    assert.equal(status.connected, true);
    assert.equal(status.managed, true);
    assert.match(status.serverVersion, /^\d+\.\d+\.\d+/);
    assert.deepEqual(Object.keys(status), ['connected', 'mode', 'origin', 'managed', 'serverVersion', 'error']);
    assert.doesNotMatch(JSON.stringify(status), /token|credential|ticket|cookie/i);

    await t.test('scans native session history on the isolated server', async () => {
      const scan = await isolated.scanAgentSessions();
      assert.equal(scan.ok, true);
      assert(Array.isArray(scan.candidates));
      assert.equal(typeof scan.scannedAt, 'string');
      assert.equal(typeof scan.truncated, 'boolean');
    });

    const { capabilities } = isolated.getBootstrap();
    const providerId = capabilities.codex?.models.length ? 'codex'
      : Object.keys(capabilities).find(id => capabilities[id].models.length);
    assert(providerId);
    const selected = capabilities[providerId].models[0];
    assert(selected.id && selected.label);
    if (providerId === 'codex') {
      assert.equal(selected.optionKey, 'reasoningEffort');
      assert(selected.reasoningEfforts.length);
    }

    const second = await shared.connect();
    assert.equal(second.ok, true, second.status.error);
    assert.equal(second.status.origin, status.origin);
    assert.equal(second.status.managed, false);
    await t.test('settings persist on the isolated server and refresh visible models immediately', async () => {
      const initial = await isolated.getT3Settings();
      assert.equal(initial.ok, true);
      assert.equal(typeof initial.settings.keepAwakeWhileAgentsWork, 'boolean');
      assert(initial.providers.some(item => item.instanceId === providerId && item.allModels.some(model => model.id === selected.id)));
      for (const key of ['cloudSpeechCredentials', 'sourceControlHosts', 'secretProviders', 'observability']) {
        assert.equal(Object.hasOwn(initial.settings, key), false);
      }
      const visibilityProvider = initial.providers.find(item => item.enabled && item.allModels.length > 1);
      assert(visibilityProvider);
      const visibilityId = visibilityProvider.instanceId;
      const hiddenModel = visibilityProvider.allModels[0].id;
      const firstEvent = events.length;
      const updated = await isolated.updateT3Settings({
        defaultRuntimeMode: 'approval-required', keepAwakeWhileAgentsWork: false,
        setModelsHidden: [{ provider: visibilityId, model: hiddenModel, hidden: true }],
      });
      assert.equal(updated.ok, true);
      assert.equal(updated.settings.defaultRuntimeMode, 'approval-required');
      assert.equal(updated.settings.keepAwakeWhileAgentsWork, false);
      assert.equal(isolated.getCapabilities(), updated.capabilities);
      assert(!updated.capabilities[visibilityId].models.some(model => model.id === hiddenModel));
      assert(updated.capabilities[visibilityId].allModels.find(model => model.id === hiddenModel).hidden);
      assert(events.slice(firstEvent).some(event => event.type === 'capabilities_updated' && event.capabilities === updated.capabilities));
      const persisted = await shared.getT3Settings();
      assert.equal(persisted.settings.defaultRuntimeMode, 'approval-required');
      assert.equal(persisted.settings.keepAwakeWhileAgentsWork, false);
      assert(persisted.settings.providerModelPreferences[visibilityId].hiddenModels.includes(hiddenModel));
    });
    const sessionUrl = status.origin + '/api/auth/session';
    await shared.dispose();
    assert.equal((await fetch(sessionUrl)).status, 200);

    const project = await isolated.createProject({ cwd: workspace, name: 'Isolated project' });
    assert.equal(project.name, 'Isolated project');
    const thread = await isolated.createThread({ projectId: project.id, title: 'Original', provider: providerId, model: selected.id });
    await t.test('terminal attaches, echoes, clears and closes', async () => {
      const input = { threadId: thread.id };
      const attached = await isolated.terminalAttach(input);
      try {
        assert.equal(attached.ok, true);
        assert.equal(attached.snapshot.cwd, workspace);
        assert.equal(typeof attached.snapshot.history, 'string');
        assert.equal((await isolated.terminalWrite({ ...input, data: 'echo T3_TERM_OK\r\n' })).ok, true);
        const terminalEvents = () => events.filter(item => item.type === 'terminal_event' && item.threadId === thread.id);
        await eventually(() => assert.match(terminalEvents().filter(item => item.event.type === 'output')
          .map(item => item.event.data).join(''), /T3_TERM_OK/));
        assert.equal((await isolated.terminalClear(input)).ok, true);
        await eventually(() => assert(terminalEvents().some(item => item.event.type === 'cleared')));
      } finally {
        assert.equal((await isolated.terminalClose(input)).ok, true);
      }
    });
    await t.test('scheduled task snapshots track creation, disabling and deletion', async () => {
      const initial = await isolated.listScheduledTasks();
      assert.deepEqual(initial.tasks, []);
      assert.equal(typeof initial.timeZone, 'string');
      await isolated.upsertScheduledTask({
        projectId: project.id, provider: providerId, model: selected.id, title: 'Isolated test task',
        prompt: 'Report the workspace name', schedule: { type: 'interval', everyMs: 60000 },
      });
      const task = await eventually(async () => {
        const item = (await isolated.listScheduledTasks()).tasks.find(task => task.title === 'Isolated test task');
        assert(item?.id);
        return item;
      });
      try {
        assert.equal(task.enabled, true);
        await isolated.setScheduledTaskEnabled({ id: task.id, enabled: false });
        await eventually(async () => {
          assert.equal((await isolated.listScheduledTasks()).tasks.find(item => item.id === task.id)?.enabled, false);
        });
      } finally {
        await isolated.deleteScheduledTask({ id: task.id });
      }
      await eventually(async () => assert(!(await isolated.listScheduledTasks()).tasks.some(item => item.id === task.id)));
      assert(events.some(event => event.type === 'scheduled_tasks_updated' && event.tasks.some(item => item.id === task.id)));
    });
    await isolated.readThread(thread.id);
    const reconnectEvents = events.length;
    sockets[0].close();
    await eventually(() => {
      const states = events.slice(reconnectEvents).filter(event => event.type === 't3_connection_changed');
      assert(states.some(event => !event.status.connected));
      assert(states.some(event => event.status.connected));
      assert(events.slice(reconnectEvents).some(event => event.type === 'thread_reloaded' && event.threadId === thread.id));
    });
    const pinned = await isolated.updateThread(thread.id, { title: 'Renamed', pinned: true });
    assert.equal(pinned.pinned, 1);
    await eventually(() => assert(events.some(event => event.type === 'thread_updated' && event.thread.title === 'Renamed')));
    const archived = await isolated.updateThread(thread.id, { archived: true });
    assert.equal(archived.archived, 1);
    await eventually(async () => {
      const projection = await isolated.readThread(thread.id);
      assert.equal(projection.thread.id, thread.id);
      assert.equal(projection.thread.title, 'Renamed');
      assert.equal(projection.thread.archived, 1);
      assert.deepEqual(projection.messages, []);
    });
    assert.equal(isolated.saveDraft({ threadId: thread.id, text: 'local draft' }).draft_text, 'local draft');
    assert.equal((await isolated.readThread(thread.id)).draft, 'local draft');
    const stash = isolated.saveStash({ projectId: project.id, text: 'local stash' });
    assert.equal(isolated.listStashes(project.id)[0].id, stash.id);
    isolated.deleteStash(stash.id);
    await isolated.updateThread(thread.id, { archived: false });
    const png = store.saveAttachment({ name: 'Tiny preview.png', dataBase64: pngData });
    const note = store.saveAttachment({ name: 'notes.txt', mimeType: 'text/plain', dataBase64: 'bm90ZXM=' });
    const sent = await isolated.sendTurn({ threadId: thread.id, text: 'Verification message',
      dispatchMode: { type: 'defer_start' }, attachments: [png, note] });
    const [image, file] = sent.userMessage.attachments;
    assert.equal(image.type, 'image');
    assert.equal(file.type, 'file');
    assert.deepEqual(await isolated.getAttachmentPreview(image), { ok: true, dataUrl: 'data:image/png;base64,' + pngData });
    assert.deepEqual(await isolated.getAttachmentPreview(file), { ok: false });
    await eventually(async () => {
      const projection = await isolated.readThread(thread.id);
      assert.equal(projection.messages.find(message => message.id === sent.userMessage.id)?.content, 'Verification message');
    });
    await isolated.deleteThread(thread.id);
    await isolated.deleteProject(project.id);
    assert.equal(isolated.getBootstrap().threads.some(item => item.id === thread.id), false);
    assert.equal(isolated.getBootstrap().projects.some(item => item.id === project.id), false);
    await isolated.dispose();
    await eventually(() => assert.rejects(fetch(sessionUrl), error => error.cause?.code === 'ECONNREFUSED'));
  } finally {
    try {
      await Promise.all([shared.dispose(), isolated.dispose()]);
    } finally {
      store.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    }
  }
});
