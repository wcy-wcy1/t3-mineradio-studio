'use strict';

const { spawn, execFile } = require('node:child_process');
const { isUtf8 } = require('node:buffer');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { findCommand, resolveProxyEnv } = require('./jsonrpc-stdio');

const execFileAsync = promisify(execFile);
const unavailable = /NoRunningServerError|no (?:running|active) (?:T3(?: Code)? )?server|no (?:T3(?: Code)? )?server (?:is )?running/i;

function validateLoopbackOrigin(rawUrl) {
  const match = typeof rawUrl === 'string' && /^http:\/\/(127\.0\.0\.1|localhost):([1-9]\d{0,4})$/.exec(rawUrl);
  if (!match || match[0] !== rawUrl || Number(match[2]) > 65535) {
    throw new Error('Expected an HTTP loopback origin with an explicit port');
  }
  return rawUrl;
}

function parsePairingOutput(raw) {
  let data;
  try { data = JSON.parse(raw); } catch { /* Older CLI versions return text. */ }
  const pairUrl = data?.pairUrl ?? /(?:^|[\s"'(])(http:\/\/[^\s"'<>]+\/pair#token=[^\s"'<>]+)/.exec(raw)?.[1];
  const match = typeof pairUrl === 'string' && /^(http:\/\/[^/]+)\/pair(?:#token=([^&#\s]+))?$/.exec(pairUrl);
  if (!match || match[0] !== pairUrl) throw new Error('T3 returned an invalid pairing URL');
  const origin = validateLoopbackOrigin(match[1]);
  let credential;
  try { credential = data?.credential ?? decodeURIComponent(match[2] || ''); } catch { /* Invalid encoding. */ }
  if (typeof credential !== 'string' || !credential || /[\u0000-\u0020\u007f]/.test(credential)) {
    throw new Error('T3 returned an invalid pairing credential');
  }
  return { origin, credential };
}

function redactTokens(value) {
  return String(value ?? '')
    .replace(/((?:set-cookie|cookie)\s*:\s*)[^\r\n]*/gi, '$1[REDACTED]')
    .replace(/(authorization\s*:\s*bearer[ \t]+)[^\s"',;]+/gi, '$1[REDACTED]')
    .replace(/(\b(?:token|credential|wsTicket|ticket)=)[^&#\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/("(?:token|credential|wsTicket|ticket|cookie|set-cookie|authorization)"\s*:\s*)"(?:\\.|[^"\\])*"/gi,
      '$1"[REDACTED]"');
}

async function resolveT3Cli(env = process.env) {
  if (env.T3CODE_CLI_PATH && fs.existsSync(env.T3CODE_CLI_PATH)) return env.T3CODE_CLI_PATH;
  const fromPath = await findCommand('t3');
  if (fromPath) return fromPath;
  const binName = process.platform === 'win32' ? 't3.cmd' : 't3';
  const candidates = [];
  if (env.T3CODE_HOME) candidates.push(path.join(env.T3CODE_HOME, 'bin', binName));
  candidates.push(path.join(os.homedir(), '.t3', 'bin', binName));
  return candidates.find(candidate => fs.existsSync(candidate)) || null;
}

function launchSpec(command, args) {
  if (process.platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(command)) return [command, args, {}];
  const quoted = [command, ...args].map(arg => {
    if (/["%!\u0000-\u001f\u007f]/.test(arg)) throw new Error('Unsafe character in T3 CLI argument');
    return '"' + arg + '"';
  });
  return ['cmd.exe', ['/d', '/s', '/c', '"' + quoted.join(' ') + '"'], { windowsVerbatimArguments: true }];
}

async function allocatePort() {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

function loopbackRequest(origin, pathname, { body, cookie, signal } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const request = http.request({
      hostname: '127.0.0.1',
      port: Number(origin.slice(origin.lastIndexOf(':') + 1)),
      path: pathname, method: payload !== null || cookie ? 'POST' : 'GET',
      agent: false, signal,
      headers: {
        ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
    }, response => {
      let size = 0;
      const chunks = [];
      response.on('error', reject);
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 64 * 1024) {
          request.destroy(new Error('T3 auth response exceeded the size limit'));
        } else {
          chunks.push(chunk);
        }
      });
      response.on('end', () => resolve({
        status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString(),
      }));
    });
    request.on('error', reject);
    request.setTimeout(2500, () => request.destroy(new Error('T3 auth request timed out')));
    request.end(payload ?? undefined);
  });
}

const websocketGuid = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const maxPayloadBytes = 64 * 1024 * 1024;
const maxPayloadLength = BigInt(maxPayloadBytes);

class LoopbackWebSocket extends EventTarget {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  readyState = LoopbackWebSocket.CONNECTING;
  #request;
  #socket;
  #closeTimer;
  #closeCode = 1006;
  #chunks = [];
  #chunkIndex = 0;
  #bufferedBytes = 0;
  #frame;
  #message;

  constructor(url) {
    super();
    const match = typeof url === 'string' &&
      /^ws:\/\/(?:127\.0\.0\.1|localhost):([1-9]\d{0,4})(?=[/?]|$)/.exec(url);
    if (!match || Number(match[1]) > 65535 || /[\\#\s\p{Cc}]/u.test(url)) {
      throw new Error('Expected a WebSocket loopback URL with an explicit port');
    }
    const { pathname, search } = new URL(url);
    const key = randomBytes(16).toString('base64');
    const accept = createHash('sha1').update(key + websocketGuid).digest('base64');
    const request = this.#request = http.request({
      hostname: '127.0.0.1', port: Number(match[1]), path: pathname + search, agent: false,
      headers: {
        Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key,
      },
    });
    request.once('response', response => {
      response.destroy();
      this.#fail();
    });
    request.once('error', () => this.#fail());
    request.once('upgrade', (response, socket, head) => {
      this.#request = null;
      if (this.readyState !== LoopbackWebSocket.CONNECTING) {
        socket.destroy();
        return;
      }
      this.#socket = socket;
      socket.on('error', () => this.#fail());
      socket.once('close', () => this.#finish());
      socket.once('end', () => {
        if (this.readyState === LoopbackWebSocket.OPEN) socket.destroy();
      });
      if (response.statusCode !== 101 || response.headers['sec-websocket-accept'] !== accept ||
          response.headers.upgrade?.toLowerCase() !== 'websocket' ||
          !response.headers.connection?.split(',').some(value => value.trim().toLowerCase() === 'upgrade') ||
          response.headers['sec-websocket-extensions'] !== undefined ||
          response.headers['sec-websocket-protocol'] !== undefined) {
        this.#fail();
        return;
      }
      socket.on('data', chunk => this.#receive(chunk));
      this.readyState = LoopbackWebSocket.OPEN;
      this.dispatchEvent(new Event('open'));
      this.#receive(head);
    });
    request.end();
  }

  #take(length) {
    if (!length) return Buffer.alloc(0);
    this.#bufferedBytes -= length;
    const parts = [];
    while (length > 0) {
      const chunk = this.#chunks[this.#chunkIndex];
      const size = Math.min(length, chunk.length);
      parts.push(chunk.subarray(0, size));
      length -= size;
      if (size === chunk.length) {
        this.#chunks[this.#chunkIndex++] = undefined;
      } else {
        this.#chunks[this.#chunkIndex] = chunk.subarray(size);
      }
    }
    if (!this.#bufferedBytes) {
      this.#chunks = [];
      this.#chunkIndex = 0;
    } else if (this.#chunkIndex >= 1024 && this.#chunkIndex * 2 >= this.#chunks.length) {
      this.#chunks = this.#chunks.slice(this.#chunkIndex);
      this.#chunkIndex = 0;
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts);
  }

  #receive(chunk) {
    if (!chunk.length || this.readyState !== LoopbackWebSocket.OPEN) return;
    this.#chunks.push(chunk);
    this.#bufferedBytes += chunk.length;
    while (this.readyState === LoopbackWebSocket.OPEN) {
      if (!this.#frame) {
        if (this.#bufferedBytes < 2) return;
        const [flags, lengthByte] = this.#take(2);
        const final = Boolean(flags & 0x80);
        const opcode = flags & 0x0f;
        const lengthCode = lengthByte & 0x7f;
        if (flags & 0x70 || lengthByte & 0x80 || ![0, 1, 2, 8, 9, 10].includes(opcode) ||
            (opcode >= 8 && (!final || lengthCode > 125)) ||
            (opcode < 8 && (opcode === 0) !== Boolean(this.#message))) {
          return this.#rejectFrame(1002);
        }
        this.#frame = {
          opcode, final, length: lengthCode < 126 ? lengthCode : null, extended: lengthCode === 126 ? 2 : 8,
        };
      }
      const frame = this.#frame;
      if (frame.length === null) {
        if (this.#bufferedBytes < frame.extended) return;
        const extended = this.#take(frame.extended);
        const length = frame.extended === 2 ? BigInt(extended.readUInt16BE()) : extended.readBigUInt64BE();
        if (length > maxPayloadLength || length < (frame.extended === 2 ? 126n : 65536n)) {
          return this.#rejectFrame(1009);
        }
        frame.length = Number(length);
      }
      if (frame.opcode === 0 && this.#message.length + frame.length > maxPayloadBytes) {
        return this.#rejectFrame(1009);
      }
      if (this.#bufferedBytes < frame.length) return;
      const payload = this.#take(frame.length);
      this.#frame = null;
      this.#handleFrame(frame, payload);
    }
  }

  #handleFrame({ opcode, final }, payload) {
    if (opcode === 8) {
      if (payload.length === 1) return this.#rejectFrame(1002);
      const code = payload.length ? payload.readUInt16BE() : 1005;
      if (payload.length && !((code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
          (code >= 3000 && code <= 4999))) return this.#rejectFrame(1002);
      const reason = payload.subarray(2);
      if (!isUtf8(reason)) return this.#rejectFrame(1007);
      // T3 does not use remote close reasons. Keep server text out of transport events.
      this.#end(payload, code);
      return;
    }
    if (opcode === 9) {
      this.#socket.write(this.#encodeFrame(10, payload));
      return;
    }
    if (opcode === 10) return;
    if (!final || opcode === 0) {
      const message = this.#message ??= { opcode, parts: [], length: 0 };
      if (payload.length) message.parts.push(payload);
      message.length += payload.length;
      if (!final) return;
      this.#message = null;
      opcode = message.opcode;
      payload = Buffer.concat(message.parts, message.length);
    }
    if (opcode === 1 && !isUtf8(payload)) return this.#rejectFrame(1007);
    this.dispatchEvent(new MessageEvent('message', { data: opcode === 1 ? payload.toString() : payload }));
  }

  #encodeFrame(opcode, payload) {
    const length = payload.length;
    const extended = length < 126 ? 0 : length <= 0xffff ? 2 : 8;
    const maskOffset = 2 + extended;
    const frame = Buffer.allocUnsafe(maskOffset + 4 + length);
    frame[0] = 0x80 | opcode;
    frame[1] = 0x80 | (extended === 0 ? length : extended === 2 ? 126 : 127);
    if (extended === 2) frame.writeUInt16BE(length, 2);
    if (extended === 8) frame.writeBigUInt64BE(BigInt(length), 2);
    const mask = randomBytes(4);
    mask.copy(frame, maskOffset);
    for (let i = 0; i < length; i++) frame[maskOffset + 4 + i] = payload[i] ^ mask[i % 4];
    return frame;
  }

  send(text) {
    if (this.readyState !== LoopbackWebSocket.OPEN) throw new Error('Loopback WebSocket is disconnected');
    this.#socket.write(this.#encodeFrame(1, Buffer.from(text, 'utf8')));
  }

  close() {
    if (this.readyState === LoopbackWebSocket.CONNECTING) {
      this.readyState = LoopbackWebSocket.CLOSING;
      this.#request.destroy();
      this.#finish();
    } else if (this.readyState === LoopbackWebSocket.OPEN) {
      this.#end(Buffer.from([0x03, 0xe8]), 1000);
    }
  }

  #rejectFrame(code) {
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code);
    this.#end(payload, code);
  }

  #end(payload, code) {
    this.readyState = LoopbackWebSocket.CLOSING;
    this.#closeCode = code;
    const socket = this.#socket;
    this.#closeTimer = setTimeout(() => socket.destroy(), 1000);
    this.#closeTimer.unref();
    socket.end(this.#encodeFrame(8, payload), () => socket.destroy());
  }

  #fail() {
    if (this.readyState >= LoopbackWebSocket.CLOSING) return;
    this.readyState = LoopbackWebSocket.CLOSING;
    this.#request?.destroy();
    this.#socket?.destroy();
    this.dispatchEvent(new Event('error'));
    this.#finish();
  }

  #finish() {
    if (this.readyState === LoopbackWebSocket.CLOSED) return;
    this.readyState = LoopbackWebSocket.CLOSED;
    clearTimeout(this.#closeTimer);
    this.#request = null;
    this.#socket = null;
    this.#chunks = [];
    this.#chunkIndex = 0;
    this.#bufferedBytes = 0;
    this.#frame = null;
    this.#message = null;
    const event = new Event('close');
    Object.defineProperties(event, {
      code: { value: this.#closeCode }, reason: { value: '' },
    });
    this.dispatchEvent(event);
  }
}

const initialReconnectDelay = 500;

function createT3RpcClient({ mode, baseDir, webSocketImpl = LoopbackWebSocket }) {
  if (!['t3-isolated', 't3-shared'].includes(mode)) throw new Error('Invalid T3 connection mode');
  let origin = null;
  let managed = null;
  let socket = null;
  let opening = null;
  let closing = null;
  let reconnect = null;
  let reconnectDelay = initialReconnectDelay;
  let cookie = null;
  let serverVersion = null;
  let lastError = null;
  let sequence = 0;
  const lifetime = new AbortController();
  const pending = new Map();
  const subscriptions = new Set();
  const stateListeners = new Set();
  const secrets = new Set();

  function scrub(value) {
    let result = redactTokens(value);
    for (const secret of secrets) {
      result = result.replaceAll(secret, '[REDACTED]');
      result = result.replaceAll(encodeURIComponent(secret), '[REDACTED]');
    }
    return result;
  }

  function getStatus() {
    return {
      connected: socket?.readyState === webSocketImpl.OPEN,
      mode, origin, managed: Boolean(managed), serverVersion, error: lastError,
    };
  }

  function publishStatus() {
    for (const listener of stateListeners) {
      try { listener(getStatus()); } catch { /* Status consumers cannot interrupt transport. */ }
    }
  }

  function send(frame) {
    if (!getStatus().connected) throw new Error('T3 RPC is disconnected');
    socket.send(JSON.stringify(frame));
  }

  function submit(entry) {
    const id = String(++sequence);
    send({ _tag: 'Request', id, tag: entry.tag, payload: entry.payload, headers: [] });
    entry.id = id;
    pending.set(id, entry);
  }

  function finish(entry, error, value) {
    pending.delete(entry.id);
    entry.id = null;
    if (entry.onValue) subscriptions.delete(entry);
    try { error ? entry.reject(error) : entry.resolve(value); } catch { /* Consumer callback. */ }
  }

  function onMessage(event) {
    if (event.target !== socket) return;
    let frame;
    try { frame = JSON.parse(event.data); } catch { return; }
    if (frame?._tag === 'Ping') {
      send({ _tag: 'Pong' });
      return;
    }
    const entry = pending.get(String(frame?.requestId));
    if (!entry) return;
    if (frame._tag === 'Chunk') {
      send({ _tag: 'Ack', requestId: frame.requestId });
      for (const value of frame.values ?? []) {
        if (!entry.id) break;
        try { entry.onValue?.(value); } catch {
          finish(entry, new Error('T3 stream consumer failed'));
          send({ _tag: 'Interrupt', requestId: frame.requestId });
        }
      }
    }
    if (frame._tag === 'Exit') {
      if (frame.exit?._tag === 'Success') {
        const value = frame.exit.value;
        if (entry.tag === 'server.getConfig') {
          const version = value?.environment?.serverVersion ?? value?.serverVersion ?? value?.version;
          if (typeof version === 'string') serverVersion = scrub(version);
        }
        finish(entry, entry.onValue ? new Error('T3 RPC stream ended') : null, value);
      } else {
        finish(entry, new Error(scrub(JSON.stringify(frame.exit) ?? 'T3 RPC failed')));
      }
    }
  }

  async function cliEnvironment() {
    const env = await resolveProxyEnv(process.env);
    const overrides = {
      T3CODE_HOME: baseDir, T3CODE_OTEL_SDK_DISABLED: 'true', T3CODE_TELEMETRY_ENABLED: 'false',
    };
    const stripped = new Set(['T3CODE_LAN', 'T3CODE_TAILSCALE_SERVE', 'T3CODE_DEV_URL', 'VITE_DEV_SERVER_URL',
      ...Object.keys(overrides)]);
    for (const key of Object.keys(env)) {
      if (stripped.has(key.toUpperCase())) delete env[key];
    }
    return { ...env, ...overrides };
  }

  async function endpoint() {
    const command = await resolveT3Cli();
    if (!command) throw new Error('T3 CLI was not found');
    const env = await cliEnvironment();
    const options = { env, windowsHide: true };
    const runPair = async (json = true) => {
      const spec = launchSpec(command, ['pair', '--base-dir', baseDir, '--label', 'MineRadio Studio', '--ttl', '5m',
        ...(json ? ['--json'] : [])]);
      try {
        const { stdout } = await execFileAsync(spec[0], spec[1], {
          ...options, ...spec[2], signal: lifetime.signal, timeout: 8000,
        });
        return parsePairingOutput(stdout);
      } catch (error) {
        if (json && /unrecognized flag:\s*--json/i.test(error.stderr ?? '')) return runPair(false);
        if (unavailable.test(error.stderr ?? '') || unavailable.test(error.stdout ?? '')) return null;
        // CLI output can contain a raw, unlabeled credential.
        throw new Error('T3 pairing command failed');
      }
    };

    if (mode === 't3-shared' && !managed) {
      const pair = await runPair();
      if (pair) return pair;
    }
    if (!managed) {
      const port = await allocatePort();
      const spec = launchSpec(command, ['serve', '--mode', 'web', '--host', '127.0.0.1', '--port',
        String(port), '--base-dir', baseDir, '--no-browser']);
      lifetime.signal.throwIfAborted();
      const child = managed = spawn(spec[0], spec[1], { ...options, ...spec[2], stdio: 'ignore' });
      const stopped = () => { if (managed === child) managed = null; };
      child.once('exit', stopped);
      child.once('error', stopped);
      origin = 'http://127.0.0.1:' + port;
    }
    const expectedOrigin = origin;
    const deadline = Date.now() + 20000;
    do {
      lifetime.signal.throwIfAborted();
      if (!managed) throw new Error('Managed T3 server stopped during startup');
      if (await ready(expectedOrigin)) {
        const pair = await runPair();
        if (pair) {
          if (pair.origin.slice(pair.origin.lastIndexOf(':')) !== expectedOrigin.slice(expectedOrigin.lastIndexOf(':'))) {
            throw new Error('Pairing returned a different port than the managed T3 server');
          }
          return pair;
        }
      }
      await delay(200, undefined, { signal: lifetime.signal });
    } while (Date.now() < deadline);
    throw new Error('Managed T3 server did not become ready');
  }

  async function ready(candidate) {
    try {
      return (await loopbackRequest(candidate, '/api/auth/session', { signal: lifetime.signal })).status === 200;
    } catch { return false; }
  }

  async function open() {
    const request = (pathname, options) => loopbackRequest(origin, pathname, { ...options, signal: lifetime.signal });
    if (!cookie || (!managed && mode === 't3-isolated')) {
      const pair = await endpoint();
      origin = pair.origin;
      secrets.add(pair.credential);
      const deadline = Date.now() + 10000;
      while (!await ready(origin)) {
        if (Date.now() >= deadline) throw new Error('T3 auth endpoint did not become ready');
        await delay(200, undefined, { signal: lifetime.signal });
      }
      const session = await request('/api/auth/browser-session', { body: { credential: pair.credential } });
      const sessionCookie = session.headers['set-cookie']?.map(header => header.split(';', 1)[0]).join('; ');
      if (session.status !== 200 || !sessionCookie) throw new Error('T3 browser session authentication failed');
      cookie = sessionCookie;
      for (const part of cookie.split('; ')) {
        const value = part.slice(part.indexOf('=') + 1);
        if (value) secrets.add(value);
      }
    }
    const response = await request('/api/auth/websocket-ticket/rpc', { cookie });
    if (response.status !== 200) {
      cookie = null;
      throw new Error('T3 websocket ticket authentication failed');
    }
    let ticket;
    try { ({ ticket } = JSON.parse(response.text)); } catch { /* Use a fixed error below. */ }
    if (typeof ticket !== 'string' || !ticket || !/^[\x21-\x7e]+$/.test(ticket)) {
      throw new Error('T3 websocket ticket was invalid');
    }
    secrets.add(ticket);
    lifetime.signal.throwIfAborted();
    const port = origin.slice(origin.lastIndexOf(':') + 1);
    const ws = socket = new webSocketImpl('ws://127.0.0.1:' + port +
      '/ws?orchestrationProtocol=2&wsTicket=' + encodeURIComponent(ticket));
    let openedAt;
    ws.addEventListener('message', onMessage);
    ws.addEventListener('close', () => {
      if (socket !== ws) return;
      if (openedAt !== undefined && performance.now() - openedAt >= 5000) {
        reconnectDelay = initialReconnectDelay;
      }
      socket = null;
      for (const entry of pending.values()) {
        if (entry.onValue) {
          pending.delete(entry.id);
          entry.id = null;
        } else {
          finish(entry, new Error('T3 RPC disconnected before completion'));
        }
      }
      if (!lifetime.signal.aborted) {
        lastError = 'T3 RPC disconnected';
        publishStatus();
        scheduleReconnect();
      }
    }, { once: true });

    await new Promise((resolve, reject) => {
      const fail = () => {
        ws.close();
        reject(new Error('Unable to open T3 websocket'));
      };
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(8000)]);
      signal.addEventListener('abort', fail, { once: true });
      ws.addEventListener('close', fail, { once: true });
      ws.addEventListener('error', fail, { once: true });
      ws.addEventListener('open', () => {
        openedAt = performance.now();
        signal.removeEventListener('abort', fail);
        ws.removeEventListener('close', fail);
        ws.removeEventListener('error', fail);
        resolve();
      }, { once: true });
    });
    for (const entry of subscriptions) {
      if (!entry.id) submit(entry);
    }
    lastError = null;
    publishStatus();
    return getStatus();
  }

  function connect() {
    if (lifetime.signal.aborted) return Promise.reject(new Error('T3 RPC client is disposed'));
    if (opening) return opening;
    if (getStatus().connected) return Promise.resolve(getStatus());
    opening = open().catch(error => {
      lastError = scrub(error.message);
      if (!lifetime.signal.aborted) publishStatus();
      throw new Error(lastError);
    }).finally(() => { opening = null; });
    return opening;
  }

  function scheduleReconnect() {
    if (reconnect || lifetime.signal.aborted) return;
    reconnect = setTimeout(async () => {
      reconnect = null;
      try {
        await connect();
      } catch {
        cookie = null;
        scheduleReconnect();
      }
    }, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 4000);
    reconnect.unref();
  }

  async function call(tag, payload = {}, { timeoutMs = 10000, signal } = {}) {
    signal?.throwIfAborted();
    await connect();
    const timeout = AbortSignal.timeout(timeoutMs);
    const cancellation = signal ? AbortSignal.any([timeout, signal]) : timeout;
    return new Promise((resolve, reject) => {
      const cancel = () => {
        if (entry.id && getStatus().connected) send({ _tag: 'Interrupt', requestId: entry.id });
        finish(entry, new Error('T3 RPC request timed out or was cancelled'));
      };
      const entry = {
        tag, payload,
        resolve(value) { cancellation.removeEventListener('abort', cancel); resolve(value); },
        reject(error) { cancellation.removeEventListener('abort', cancel); reject(error); },
      };
      if (cancellation.aborted) return cancel();
      submit(entry);
      cancellation.addEventListener('abort', cancel, { once: true });
    });
  }

  async function requestAttachment(pathname, { body, contentType, maxBytes, timeoutMs }) {
    try {
      await connect();
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeoutMs)]);
      return await new Promise((resolve, reject) => {
        const request = http.request({
          hostname: '127.0.0.1',
          port: Number(origin.slice(origin.lastIndexOf(':') + 1)),
          path: pathname, method: body ? 'POST' : 'GET', agent: false, signal,
          headers: {
            ...(body ? { 'Content-Type': contentType, 'Content-Length': body.length } : {}),
            ...(cookie ? { Cookie: cookie } : {}),
          },
        }, response => {
          response.on('error', reject);
          if (response.statusCode !== 200 && !(body && response.statusCode === 204)) {
            reject(new Error('T3 attachment request failed (HTTP ' + response.statusCode + ')'));
            response.destroy();
            return;
          }
          if (body) {
            response.on('end', resolve);
            response.resume();
            return;
          }
          const chunks = [];
          let size = 0;
          response.on('data', chunk => {
            size += chunk.length;
            if (size > maxBytes) request.destroy(new Error('T3 asset exceeded the size limit'));
            else chunks.push(chunk);
          });
          response.on('end', () => resolve({
            buffer: Buffer.concat(chunks), contentType: response.headers['content-type'],
          }));
        });
        request.on('error', reject);
        request.end(body);
      });
    } catch (error) {
      throw new Error(scrub(error.message));
    }
  }

  async function uploadAttachment(relativeUrl, buffer, contentType = 'application/octet-stream', { timeoutMs = 30000 } = {}) {
    if (typeof relativeUrl !== 'string' || !/^\/api\/attachments\/upload\/[\w.-]+$(?![\s\S])/.test(relativeUrl) ||
        /\/\.{1,2}$/.test(relativeUrl)) throw new Error(scrub('Invalid T3 attachment upload URL'));
    if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > 50 * 1024 * 1024) {
      throw new Error(scrub('Invalid T3 attachment upload size'));
    }
    await requestAttachment(relativeUrl, { body: buffer, contentType, timeoutMs });
  }

  async function fetchAssetBytes(relativeUrl, { maxBytes = 8 * 1024 * 1024, timeoutMs = 10000 } = {}) {
    try {
      if (typeof relativeUrl !== 'string' || !/^\/api\/assets\/[\w.-]+\/[^/\\?#\s]+$(?![\s\S])/.test(relativeUrl)) {
        throw new Error('Invalid T3 asset URL');
      }
      const segments = relativeUrl.slice('/api/assets/'.length).split('/').map(decodeURIComponent);
      if (segments.some(segment => /^\.{1,2}$|[/\\\p{Cc}]|%[\da-f]{2}/iu.test(segment))) {
        throw new Error('Invalid T3 asset URL');
      }
      if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error('Invalid T3 asset size limit');
    } catch (error) {
      throw new Error(scrub(error instanceof URIError ? 'Invalid T3 asset URL' : error.message));
    }
    return requestAttachment(relativeUrl, { maxBytes, timeoutMs });
  }

  function subscribe(tag, payload, onValue, onError = () => {}) {
    if (lifetime.signal.aborted) throw new Error('T3 RPC client is disposed');
    const entry = { tag, payload, onValue, resolve() {}, reject: onError };
    subscriptions.add(entry);
    if (getStatus().connected) submit(entry);
    else void connect().catch(error => { if (subscriptions.has(entry) && !reconnect) finish(entry, error); });
    return () => {
      if (!subscriptions.delete(entry)) return;
      if (entry.id && getStatus().connected) send({ _tag: 'Interrupt', requestId: entry.id });
      pending.delete(entry.id);
      entry.id = null;
    };
  }

  function dispose() {
    if (closing) return closing;
    lifetime.abort();
    clearTimeout(reconnect);
    closing = (async () => {
      socket?.close();
      socket = null;
      for (const entry of pending.values()) {
        if (!entry.onValue) finish(entry, new Error('T3 RPC client is disposed'));
      }
      pending.clear();
      subscriptions.clear();
      stateListeners.clear();
      await opening?.catch(() => {});
      const child = managed;
      if (child?.pid) {
        if (process.platform === 'win32') {
          try {
            await execFileAsync('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
          } catch {
            if (child.exitCode === null) throw new Error('Unable to stop managed T3 server');
          }
        } else {
          child.kill();
        }
      }
      managed = null;
      cookie = null;
      secrets.clear();
    })();
    return closing;
  }

  return {
    connect, call, uploadAttachment, fetchAssetBytes, subscribe, getStatus, dispose, sanitizeError: scrub,
    onStatusChange(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
  };
}

module.exports = { validateLoopbackOrigin, parsePairingOutput, redactTokens, resolveT3Cli, createT3RpcClient, LoopbackWebSocket };
