'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const IGNORED_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', '.next', '.nuxt', '.turbo',
  'target', '__pycache__', '.venv', 'venv', 'coverage', '.cache',
]);
const SHELL_EXEC_EXTS = new Set([
  '.js', '.jse', '.mjs', '.cjs', '.vbs', '.vbe', '.wsf', '.wsh', '.ps1', '.bat',
  '.cmd', '.exe', '.com', '.msi', '.scr', '.pif', '.lnk', '.hta', '.reg',
  '.url', '.cpl', '.scf', '.appref-ms', '.msix', '.appx', '.desktop',
]);
const CACHE_TTL = 15_000;
const MAX_FILES = 3_500;
const MAX_ENTRIES = 10_000;
const MAX_DEPTH = 8;
const fileCache = new Map();
const windows = process.platform === 'win32';
const openInLabels = {
  explorer: '文件资源管理器', vscode: 'VS Code', cursor: 'Cursor', terminal: '终端',
};

function relativePath(root, target) {
  return path.relative(root, target).split(path.sep).join('/');
}

function scanFiles(root) {
  const files = [];
  let entries = 0;

  function scan(directory, depth) {
    let dir;
    try {
      dir = fs.opendirSync(directory);
      while (files.length < MAX_FILES && entries < MAX_ENTRIES) {
        const entry = dir.readSync();
        if (!entry) break;
        entries++;
        const target = path.join(directory, entry.name);
        if (entry.isFile()) {
          files.push({ relPath: relativePath(root, target), name: entry.name, ext: path.extname(entry.name) });
        } else if (entry.isDirectory() && depth < MAX_DEPTH) {
          const name = entry.name.toLowerCase();
          if (!IGNORED_DIRS.has(name) && !name.startsWith('.studio-smoke-')) scan(target, depth + 1);
        }
      }
    } catch (error) {
      // A directory may disappear or become unreadable during the scan.
      if (!(error instanceof Error) || !error.code) throw error;
    } finally {
      dir?.closeSync();
    }
  }

  scan(root, 0);
  return files;
}

function matchScore(file, query) {
  if (!query) return 1;
  const name = file.name.toLowerCase();
  const relPath = file.relPath.toLowerCase();
  if (name === query) return 5;
  if (name.startsWith(query)) return 4;
  if (name.includes(query)) return 3;
  if (relPath.includes(query)) return 2;
  let matched = 0;
  for (let index = 0; index < relPath.length; index++) {
    if (relPath[index] === query[matched] && ++matched === query.length) return 1;
  }
  return 0;
}

function listProjectFiles(projectCwd, query = '', limit = 40) {
  let rootReal;
  try {
    rootReal = fs.realpathSync(projectCwd);
  } catch {
    return [];
  }
  const now = Date.now();
  let cached = fileCache.get(rootReal);
  if (!cached || cached.expires <= now) {
    cached = { files: scanFiles(rootReal), expires: now + CACHE_TTL };
    fileCache.delete(rootReal);
    fileCache.set(rootReal, cached);
    if (fileCache.size > 32) fileCache.delete(fileCache.keys().next().value);
  }

  const normalized = typeof query === 'string' ? query.trim().toLowerCase().replace(/\\/g, '/') : '';
  const count = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 40;
  return cached.files.map(file => ({ file, score: matchScore(file, normalized) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.file.relPath.localeCompare(b.file.relPath))
    .slice(0, count).map(({ file }) => ({ ...file }));
}

function resolveSafeProjectFile(projectCwd, candidatePath) {
  if (typeof candidatePath !== 'string' || !candidatePath.trim() || candidatePath.includes('\0')) {
    throw new Error('无效的项目文件路径');
  }
  // Resolve Windows aliases to their on-disk names before checking the extension.
  const realpath = windows ? fs.realpathSync.native : fs.realpathSync;
  const rootReal = realpath(projectCwd);
  const candidate = path.resolve(projectCwd, candidatePath);
  if (windows && candidate.slice(path.parse(candidate).root.length).includes(':')) {
    throw new Error('无效的项目文件路径');
  }
  const targetReal = realpath(candidate);
  const comparableRoot = windows ? rootReal.toLowerCase() : rootReal;
  const comparableTarget = windows ? targetReal.toLowerCase() : targetReal;
  const prefix = comparableRoot.endsWith(path.sep) ? comparableRoot : comparableRoot + path.sep;
  if (comparableTarget !== comparableRoot && !comparableTarget.startsWith(prefix)) {
    throw new Error('路径超出当前项目目录范围');
  }
  const stat = fs.statSync(targetReal);
  const isDirectory = stat.isDirectory();
  if (!isDirectory && !stat.isFile()) throw new Error('无效的项目文件路径');
  const ext = path.extname(targetReal.replace(/[. ]+$/, '')).toLowerCase();
  return {
    path: targetReal, relPath: relativePath(rootReal, targetReal), isDirectory, ext,
    forceReveal: isDirectory || SHELL_EXEC_EXTS.has(ext),
  };
}

function readSafeProjectFile(projectCwd, candidatePath, { maxBytes = 512 * 1024 } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 2 * 1024 * 1024) {
    throw new RangeError('无效的文件预览字节上限');
  }
  const resolved = resolveSafeProjectFile(projectCwd, candidatePath);
  if (resolved.isDirectory) throw new Error('无法读取目录内容');
  const fd = fs.openSync(resolved.path, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error('无效的项目文件路径');
    const confirmed = resolveSafeProjectFile(projectCwd, candidatePath);
    const current = fs.statSync(confirmed.path);
    if (confirmed.path !== resolved.path || current.dev !== stat.dev || current.ino !== stat.ino) {
      throw new Error('项目文件已更改，请重试');
    }
    const buffer = Buffer.alloc(Math.min(stat.size, Math.max(maxBytes, 8192)));
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const count = fs.readSync(fd, buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (!count) break;
      bytesRead += count;
    }
    if (buffer.subarray(0, Math.min(bytesRead, 8192)).includes(0)) {
      throw new Error('暂不支持预览二进制文件');
    }
    const truncated = stat.size > maxBytes;
    const content = new TextDecoder().decode(buffer.subarray(0, Math.min(bytesRead, maxBytes)), { stream: truncated });
    return {
      ok: true, path: resolved.path, relPath: resolved.relPath, name: path.basename(resolved.path),
      ext: resolved.ext, content, lineCount: content ? content.split(/\r\n|\n|\r/).length : 0,
      size: stat.size, truncated,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function executable(candidates) {
  return candidates.find(candidate => {
    if (!candidate || !path.isAbsolute(candidate)) return false;
    try {
      if (!fs.statSync(candidate).isFile()) return false;
      if (!windows) fs.accessSync(candidate, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

function pathEntries() {
  return (process.env.PATH || '').split(path.delimiter)
    .map(entry => entry.replace(/^"|"$/g, '')).filter(entry => path.isAbsolute(entry));
}

function findEditor(target) {
  const command = target === 'vscode' ? 'code' : 'cursor';
  const entries = pathEntries();
  if (!windows) return executable(entries.map(dir => path.join(dir, command)));
  const exe = target === 'vscode' ? 'Code.exe' : 'Cursor.exe';
  // The shipped batch shims live next to their application's installation tree.
  const fromPath = entries.flatMap(dir => {
    const candidates = [path.join(dir, exe)];
    if (path.basename(dir).toLowerCase() === 'bin' && fs.existsSync(path.join(dir, command + '.cmd'))) {
      candidates.push(path.resolve(dir, '..', exe));
      if (target === 'cursor') candidates.push(path.resolve(dir, '../../..', exe));
    }
    return candidates;
  });
  const local = process.env.LOCALAPPDATA;
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const installDir = target === 'vscode' ? 'Microsoft VS Code' : 'cursor';
  return executable([
    ...fromPath, local && path.join(local, 'Programs', installDir, exe), path.join(programFiles, installDir, exe),
  ]);
}

function openInCommand(target, dir) {
  if (target === 'vscode' || target === 'cursor') return { file: findEditor(target), args: [dir] };
  const entries = pathEntries();
  if (windows) {
    const wt = executable(entries.map(entry => path.join(entry, 'wt.exe')));
    if (wt) return { file: wt, args: ['-d', dir] };
    const systemRoot = process.env.SystemRoot;
    return {
      file: executable([
        systemRoot && path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ...entries.map(entry => path.join(entry, 'powershell.exe')),
      ]),
      args: ['-NoExit'],
    };
  }
  if (process.platform === 'darwin') {
    return { file: executable(['/usr/bin/open']), args: ['-a', 'Terminal', dir] };
  }
  const terminals = ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xfce4-terminal', 'xterm'];
  const terminal = executable(terminals.flatMap(name => entries.map(entry => path.join(entry, name))));
  if (terminal) return { file: terminal, args: [] };
  return { file: executable([process.env.SHELL, '/bin/sh']), args: ['-i'], inheritTerminal: true };
}

function listOpenInTargets() {
  return Object.entries(openInLabels).map(([id, label]) => ({
    id, label, available: id === 'explorer' || Boolean(openInCommand(id).file),
  }));
}

async function openProjectIn(dir, target, shell) {
  if (typeof target !== 'string' || !Object.hasOwn(openInLabels, target)) {
    throw new Error('无效的打开目标');
  }
  if (!path.isAbsolute(dir) || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('项目工作目录无效');
  }
  if (target === 'explorer') {
    if (!shell || await shell.openPath(dir)) throw new Error('无法在文件资源管理器中打开项目');
  } else {
    const { file, args, inheritTerminal } = openInCommand(target, dir);
    if (!file) throw new Error(openInLabels[target] + ' 不可用');
    await new Promise((resolve, reject) => {
      const child = spawn(file, args, {
        cwd: dir, detached: !inheritTerminal, stdio: inheritTerminal ? 'inherit' : 'ignore',
        windowsHide: target !== 'terminal',
      });
      child.once('error', () => reject(new Error('无法启动 ' + openInLabels[target])));
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
  }
  return { ok: true, target, path: dir };
}

module.exports = { listProjectFiles, resolveSafeProjectFile, readSafeProjectFile, listOpenInTargets, openProjectIn };
