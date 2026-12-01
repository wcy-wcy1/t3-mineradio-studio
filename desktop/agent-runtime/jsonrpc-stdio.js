'use strict';

const { spawn, execFile } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { createInterface } = require('node:readline');

let proxyRegistryCache;

function parseWindowsProxyServer(raw) {
  if (typeof raw !== 'string' || !raw || /[\s\p{Cc}]/u.test(raw)) return {};

  function endpoint(value) {
    if (!/^(?:https?:\/\/)?(?:\[[\da-f:.]+\]|[\w.-]+):\d+\/?$/i.test(value)) return;
    const url = /^https?:\/\//i.test(value) ? value : 'http://' + value;
    if (URL.canParse(url)) return url.replace(/\/$/, '');
  }

  if (!raw.includes('=')) {
    const url = endpoint(raw);
    return url ? { http: url, https: url } : {};
  }
  const proxies = {};
  for (const entry of raw.split(';')) {
    if (!entry) continue;
    if (/^(?:socks\d*|ftp)=/i.test(entry)) continue;
    const match = /^(https?)=(.+)$/i.exec(entry);
    if (!match) return {};
    const scheme = match[1].toLowerCase();
    const url = endpoint(match[2]);
    if (!url || Object.hasOwn(proxies, scheme)) return {};
    proxies[scheme] = url;
  }
  return proxies;
}

function readProxyRegistry() {
  if (proxyRegistryCache?.expiresAt > Date.now()) return proxyRegistryCache.result;
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
  const result = new Promise(resolve => {
    execFile('reg.exe', ['query', key], { windowsHide: true, timeout: 1_500 }, (error, stdout) => {
      const settings = {};
      if (!error) {
        for (const [, name, value] of stdout.matchAll(/^[ \t]+(ProxyEnable|ProxyServer|ProxyOverride)[ \t]+REG_\w+[ \t]+([^\r\n]*)/gm)) {
          settings[name] = value;
        }
      }
      resolve(settings);
    });
  });
  proxyRegistryCache = { expiresAt: Date.now() + 5_000, result };
  return result;
}

async function resolveProxyEnv(baseEnv = process.env, extraEnv = {}, options = {}) {
  const env = { ...baseEnv, ...extraEnv };
  for (const [name, value] of Object.entries(env)) {
    if (/^(?:http|https|all)_proxy$/i.test(name) && !String(value ?? '').trim()) delete env[name];
  }
  const names = Object.keys(env);
  if (names.some(name => /^https?_proxy$/i.test(name)) || options.skipSystemLookup ||
      (process.platform !== 'win32' && !options.readRegistry)) return env;

  const settings = await (options.readRegistry || readProxyRegistry)();
  if (!settings || Number(settings.ProxyEnable) !== 1) return env;
  const { http, https } = parseWindowsProxyServer(settings.ProxyServer);
  if (!http && !https) return env;
  if (http) env.HTTP_PROXY = http;
  if (https) env.HTTPS_PROXY = https;
  if (!names.some(name => /^no_proxy$/i.test(name) && String(env[name] ?? '').trim()) && settings.ProxyOverride) {
    for (const name of names) {
      if (/^no_proxy$/i.test(name)) delete env[name];
    }
    env.NO_PROXY = settings.ProxyOverride.split(';').map(entry => entry.trim()).filter(Boolean)
      .map(entry => /^<local>$/i.test(entry) ? 'localhost,127.0.0.1,::1' : entry).join(',');
  }
  return env;
}

function createIdleClientPool() {
  let idleEntry;
  let disposed = false;

  function takeIdle() {
    const entry = idleEntry;
    if (entry) {
      idleEntry = undefined;
      clearTimeout(entry.timer);
      entry.stopClose();
    }
    return entry;
  }

  function closeIdle() {
    return takeIdle()?.client.dispose();
  }

  return {
    lease(launch, env) {
      const key = JSON.stringify([launch.command, launch.args, launch.cwd, Object.entries(env).sort()]);
      const entry = takeIdle();
      if (entry?.key === key && entry.client.isAlive()) return { ...entry, reused: true };
      entry?.client.dispose();
      return { client: createJsonRpcStdio({ ...launch, env, replaceEnv: true }), key };
    },
    release({ client, info, key, completedTurns }) {
      if (disposed || idleEntry || !client.isAlive()) return client.dispose();
      const timer = setTimeout(closeIdle, 5 * 60_000).unref();
      const stopClose = client.onClose(() => { void closeIdle(); });
      idleEntry = { client, info, key, completedTurns, timer, stopClose };
    },
    dispose() {
      disposed = true;
      return closeIdle();
    },
  };
}

function findCommand(name) {
  const windows = process.platform === 'win32';
  return new Promise(resolve => {
    execFile(windows ? 'where.exe' : 'which', [name], { windowsHide: true, timeout: 3_000 }, (error, stdout) => {
      if (error) return resolve(undefined);
      const paths = stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      resolve(windows ? paths.find(file => /\.(?:exe|com|cmd|bat)$/i.test(file)) : paths[0]);
    });
  });
}

function batchArguments(command, args) {
  // Quotes bind spaces and cmd metacharacters. Reject expansions and embedded quotes
  // that cmd can reinterpret when invoking a batch file.
  const quote = value => {
    if (typeof value !== 'string' || /["%!\u0000-\u001f]/.test(value)) {
      throw new Error('Unsupported character in Windows batch command or argument');
    }
    return '"' + value + '"';
  };
  return ['/d', '/s', '/c', '"' + [command, ...args].map(quote).join(' ') + '"'];
}

function createJsonRpcStdio({ command, args = [], env, cwd, replaceEnv = false }) {
  const batch = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command);
  const child = spawn(batch ? (process.env.ComSpec || 'cmd.exe') : command,
    batch ? batchArguments(command, args) : args, {
      cwd,
      env: env && !replaceEnv ? { ...process.env, ...env } : env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: batch,
    });

  const events = new EventEmitter();
  const pending = new Map();
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const exited = new Promise(resolve => child.once('close', () => resolve()));
  let handleRequest;
  let nextId = 0;
  let closed;
  let disposed = false;
  let stderr = '';

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-16_384); });

  function fail(error) {
    if (closed) return;
    closed = error;
    for (const rpc of pending.values()) {
      clearTimeout(rpc.timer);
      rpc.reject(error);
    }
    pending.clear();
    events.emit('closed', error);
  }

  child.on('error', fail);
  child.stdin.on('error', fail);
  child.on('close', (code, signal) => {
    const tail = stderr.trim();
    fail(new Error('JSON-RPC process closed (' + (signal || code) + ')' + (tail ? ': ' + tail : '')));
  });

  function send(frame, callback) {
    if (closed) throw closed;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n', callback);
  }

  async function answer({ id, method, params }) {
    try {
      if (!handleRequest) throw Object.assign(new Error('Unknown method: ' + method), { code: -32601 });
      const result = await handleRequest(method, params, id);
      if (!closed) send({ id, result: result ?? null });
    } catch (error) {
      if (!closed) send({ id, error: {
        code: Number.isInteger(error.code) ? error.code : -32603,
        message: error.message || String(error),
      } });
    }
  }

  lines.on('line', line => {
    let frame;
    try {
      frame = JSON.parse(line);
    } catch {
      return;
    }
    if (!frame || typeof frame !== 'object') return;
    if (typeof frame.method === 'string') {
      if (Object.hasOwn(frame, 'id')) {
        void answer(frame).catch(fail);
      } else {
        try {
          events.emit('notification', frame.method, frame.params);
        } catch (error) {
          fail(error);
        }
      }
      return;
    }
    const rpc = pending.get(frame.id);
    if (!rpc || (!Object.hasOwn(frame, 'result') && !frame.error)) return;
    pending.delete(frame.id);
    clearTimeout(rpc.timer);
    if (frame.error) {
      rpc.reject(Object.assign(new Error(frame.error.message || 'JSON-RPC request failed'), {
        code: frame.error.code, data: frame.error.data,
      }));
    } else {
      rpc.resolve(frame.result);
    }
  });

  function dispose() {
    if (disposed) return exited;
    disposed = true;
    fail(new Error('JSON-RPC client disposed'));
    lines.close();
    // Providers can shut down normally when stdin reaches EOF. Keep the tree
    // kill as a fallback for wrappers or providers that ignore it.
    child.stdin.end();
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return exited;
    const killTimer = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      if (process.platform === 'win32') {
        const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {
          stdio: 'ignore', windowsHide: true,
        });
        killer.on('error', () => child.kill());
        killer.on('exit', code => {
          if (code !== 0 && child.exitCode === null && child.signalCode === null) child.kill();
        });
      } else {
        child.kill();
      }
    }, 400);
    child.once('exit', () => clearTimeout(killTimer));
    return exited;
  }

  return {
    request(method, params, timeoutMs = 60_000) {
      return new Promise((resolve, reject) => {
        if (closed) return reject(closed);
        const id = ++nextId;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('JSON-RPC request timed out: ' + method));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try {
          send({ id, method, params }, error => {
            if (error) fail(error);
          });
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          reject(error);
        }
      });
    },
    notify: (method, params) => send({ method, params }),
    onNotification(listener) {
      events.on('notification', listener);
      return () => events.off('notification', listener);
    },
    onRequest(listener) {
      handleRequest = listener;
      return () => {
        if (handleRequest === listener) handleRequest = undefined;
      };
    },
    onClose(listener) {
      if (closed) listener(closed);
      else events.on('closed', listener);
      return () => events.off('closed', listener);
    },
    isAlive: () => !closed && child.exitCode === null && child.signalCode === null,
    getStderrTail: () => stderr,
    dispose,
  };
}

module.exports = { createIdleClientPool, createJsonRpcStdio, findCommand, parseWindowsProxyServer, resolveProxyEnv };
