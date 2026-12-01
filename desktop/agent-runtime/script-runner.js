'use strict';

const { execFile, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const maxOutputBytes = 64 * 1024;
const maxRuns = 12;
const windows = process.platform === 'win32';

function systemExecutable(filename) {
  const root = process.env.SystemRoot;
  return root ? path.join(root, 'System32', filename) : filename;
}

function retainOutput(previous, chunk) {
  const output = Buffer.from(previous + chunk);
  let start = Math.max(0, output.length - maxOutputBytes);
  while ((output[start] & 0xc0) === 0x80) start++;
  return output.toString('utf8', start);
}

function createScriptRunner({ emitEvent = () => {} } = {}) {
  const runs = new Map();
  let disposed = false;
  let disposing;

  function snapshot(run) {
    return { ...run.state };
  }

  function updated(run) {
    emitEvent({ type: 'script_updated', run: snapshot(run) });
  }

  function flush(run) {
    clearTimeout(run.timer);
    run.timer = undefined;
    if (!run.pending) return;
    const chunk = run.pending;
    run.pending = '';
    const { id: runId, projectId } = run.state;
    emitEvent({ type: 'script_output', runId, projectId, chunk });
  }

  function append(run, chunk) {
    run.state.output = retainOutput(run.state.output, chunk);
    run.pending += chunk;
    if (run.pending.length >= maxOutputBytes) flush(run);
    else run.timer ??= setTimeout(() => flush(run), 16);
  }

  function start({ projectId, scriptId, name, command, cwd, previewUrl }) {
    if (disposed) throw new Error('Script runner is closed');
    if (typeof command !== 'string' || !command.trim() || command.includes('\0')) {
      throw new Error('A non-empty script command is required');
    }
    if (typeof cwd !== 'string' || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('Script working directory must be an existing directory');
    }

    const existing = [...runs.values()].filter(run => run.state.projectId === projectId);
    if (existing.length >= maxRuns) {
      const oldestFinished = existing.find(run => run.state.status !== 'running');
      if (!oldestFinished) throw new Error('Project already has 12 active script runs');
      runs.delete(oldestFinished.state.id);
    }

    const executable = windows ? systemExecutable('cmd.exe') : '/bin/sh';
    const args = windows ? ['/d', '/s', '/c', '"' + command + '"'] : ['-c', command];
    const child = spawn(executable, args, {
      cwd,
      windowsHide: true,
      windowsVerbatimArguments: windows,
      detached: !windows,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, FORCE_COLOR: '0' },
    });
    const done = Promise.withResolvers();
    const id = randomUUID();
    const run = {
      state: {
        id, projectId, scriptId, name, command, cwd, previewUrl, pid: child.pid ?? null,
        status: 'running', output: '', startedAt: Date.now(), endedAt: null, exitCode: null, signal: null,
      },
      child, done: done.promise, pending: '', timer: undefined, stopping: null,
    };
    runs.set(id, run);
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', chunk => append(run, chunk));
    }
    child.on('error', error => append(run, error.message + '\n'));
    child.once('close', (code, signal) => {
      flush(run);
      const status = run.stopping ? 'stopped' : code === 0 ? 'completed' : 'failed';
      Object.assign(run.state, { status, exitCode: code, signal, endedAt: Date.now() });
      done.resolve(snapshot(run));
      updated(run);
    });
    updated(run);
    return snapshot(run);
  }

  function signalGroup(pid, signal) {
    try {
      process.kill(-pid, signal);
      return true;
    } catch (error) {
      if (error.code === 'ESRCH') return false;
      throw error;
    }
  }

  async function terminate(run) {
    const pid = run.child.pid;
    if (!pid) return run.done;
    if (windows) {
      try {
        await execFileAsync(systemExecutable('taskkill.exe'), ['/pid', String(pid), '/t', '/f'], {
          windowsHide: true, timeout: 15_000,
        });
      } catch (error) {
        if (run.child.exitCode === null && run.child.signalCode === null) throw error;
      }
    } else if (signalGroup(pid, 'SIGTERM')) {
      // Descendants may outlive the shell or ignore SIGTERM.
      const delay = 400;
      const deadline = Date.now() + delay;
      let timer;
      await Promise.race([run.done, new Promise(resolve => { timer = setTimeout(resolve, delay); })]);
      clearTimeout(timer);
      if (Date.now() >= deadline || signalGroup(pid, 0)) signalGroup(pid, 'SIGKILL');
    }
    return run.done;
  }

  function stop(runId) {
    const run = runs.get(runId);
    if (!run) return Promise.resolve(null);
    if (run.stopping) return run.stopping;
    if (run.state.status !== 'running') return Promise.resolve(snapshot(run));
    run.stopping = terminate(run).catch(error => {
      run.stopping = null;
      throw error;
    });
    return run.stopping;
  }

  function list(projectId) {
    return [...runs.values()].reverse().filter(run => run.state.projectId === projectId).map(snapshot);
  }

  function dispose() {
    if (!disposing) {
      disposed = true;
      disposing = Promise.allSettled([...runs.keys()].map(stop)).then(results => {
        const failures = results.filter(result => result.status === 'rejected');
        if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Could not stop project scripts');
      });
    }
    return disposing;
  }

  return { start, stop, list, dispose };
}

module.exports = { createScriptRunner };
