'use strict';

const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { constants } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const maxPatchBytes = 256 * 1024;
const maxUntrackedFiles = 50;
const truncated = '\n[Patch truncated]\n';

async function git(cwd, ...args) {
  const { stdout } = await execFileAsync('git', args, {
    cwd, windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 15_000,
  });
  return stdout;
}

function sanitizeBranchName(raw, prefix = 'studio/') {
  const slug = String(raw ?? '').trim().replace(/^studio\//i, '').toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 72).replace(/-+$/, '');
  return prefix + (slug || 'worktree');
}

async function insideWorktree(cwd) {
  try {
    return (await git(cwd, 'rev-parse', '--is-inside-work-tree')).trim() === 'true';
  } catch (error) {
    if (typeof error.code === 'number' || error.code === 'ENOENT') return false;
    throw error;
  }
}

async function currentBranch(cwd) {
  try {
    return (await git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD')).trim();
  } catch (error) {
    if (error.code !== 128) throw error;
    return (await git(cwd, 'symbolic-ref', '--quiet', '--short', 'HEAD')).trim();
  }
}

async function listWorktrees(cwd) {
  const records = (await git(cwd, 'worktree', 'list', '--porcelain', '-z')).split('\0\0');
  return records.filter(Boolean).map((record, index) => {
    const fields = Object.fromEntries(record.split('\0').map(line => {
      const separator = line.indexOf(' ');
      return separator < 0 ? [line, ''] : [line.slice(0, separator), line.slice(separator + 1)];
    }));
    return {
      path: path.normalize(fields.worktree),
      branch: fields.branch?.replace(/^refs\/heads\//, '') ?? '',
      head: fields.HEAD ?? '',
      isMain: index === 0,
    };
  });
}

async function statusEntries(cwd) {
  const records = (await git(cwd, 'status', '--porcelain', '-z', '--untracked-files=all')).split('\0');
  const entries = [];
  for (let index = 0; records[index]; index++) {
    const record = records[index];
    const status = record.slice(0, 2);
    entries.push({ status, path: record.slice(3) });
    if (/[RC]/.test(status)) index++;
  }
  return entries;
}

async function getGitInfo(cwd) {
  if (!await insideWorktree(cwd)) {
    return { isRepo: false, branch: '', defaultBranch: '', worktreePath: null, dirtyCount: 0, worktrees: [] };
  }
  const [branch, topLevel, entries, worktrees, remoteHead] = await Promise.all([
    currentBranch(cwd),
    git(cwd, 'rev-parse', '--show-toplevel'),
    statusEntries(cwd),
    listWorktrees(cwd),
    git(cwd, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD')
      .catch(error => {
        if (error.code === 1) return '';
        throw error;
      }),
  ]);
  return {
    isRepo: true,
    branch,
    defaultBranch: remoteHead.trim().replace(/^origin\//, '') || branch,
    worktreePath: path.normalize(topLevel.replace(/\r?\n$/, '')),
    dirtyCount: entries.length,
    worktrees,
  };
}

function capPatch(patch) {
  if (Buffer.byteLength(patch) <= maxPatchBytes) return patch;
  return new StringDecoder('utf8').write(Buffer.from(patch).subarray(0, maxPatchBytes - Buffer.byteLength(truncated))) + truncated;
}

function parseTrackedDiff(output, omitted = false) {
  // Git emits NUL-delimited raw records in the same order as the unified patches.
  const boundary = output.indexOf('\0\0diff --git ');
  const records = (boundary < 0 ? output : output.slice(0, boundary)).split('\0');
  const patches = boundary < 0 ? [] : output.slice(boundary + 2).split(/(?<=\n)(?=diff --git )/);
  const files = [];
  for (let index = 0; records[index]; index++) {
    const code = records[index].split(' ').at(-1)[0];
    let file = records[++index];
    if (code === 'R' || code === 'C') file = records[++index];
    const status = ['A', 'D', 'R'].includes(code) ? code : code === 'C' ? 'A' : 'M';
    let patch = patches[files.length] || '';
    let additions = 0;
    let deletions = 0;
    if (/^Binary files .+ differ$/m.test(patch)) {
      patch = '[Binary file changed]';
    } else {
      let inHunk = false;
      for (const line of patch.split('\n')) {
        if (line.startsWith('@@ ')) inHunk = true;
        else if (inHunk && line.startsWith('+')) additions++;
        else if (inHunk && line.startsWith('-')) deletions++;
      }
    }
    files.push({ path: file, status, additions, deletions, patch: omitted ? truncated.trim() : capPatch(patch) });
  }
  return files;
}

async function trackedDiff(cwd, ...refs) {
  const options = ['--raw', '-z', '--find-renames', '--no-color', '--no-ext-diff', '--no-textconv', ...refs];
  try {
    return parseTrackedDiff(await git(cwd, 'diff', ...options, '--patch', '--unified=3', '--'));
  } catch (error) {
    if (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error;
    return parseTrackedDiff(await git(cwd, 'diff', ...options, '--'), true);
  }
}

async function untrackedDiff(root, file) {
  const target = path.join(root, file);
  const entry = { path: file, status: '?', additions: 0, deletions: 0, patch: '' };
  try {
    const stat = await fs.lstat(target, { bigint: true });
    let data;
    if (stat.isSymbolicLink()) {
      data = Buffer.from(await fs.readlink(target));
    } else if (stat.isFile()) {
      const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const opened = await handle.stat({ bigint: true });
        if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) {
          return { ...entry, patch: '[File unavailable]' };
        }
        data = Buffer.alloc(maxPatchBytes + 1);
        const { bytesRead } = await handle.read(data, 0, data.length, 0);
        data = data.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    } else {
      return entry;
    }
    if (data.subarray(0, 8000).includes(0)) {
      entry.patch = '[Binary file changed]';
    } else {
      const text = new StringDecoder('utf8').write(data.subarray(0, maxPatchBytes));
      const lines = text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : [];
      entry.additions = lines.length;
      const filename = JSON.stringify(file);
      const hunk = lines.length ? '@@ -0,0 +1,' + lines.length + ' @@\n+' + lines.join('\n+') + '\n' : '';
      entry.patch = capPatch('--- /dev/null\n+++ ' + filename + '\n' + hunk +
        (data.length > maxPatchBytes ? truncated : ''));
    }
  } catch (error) {
    if (!['ENOENT', 'EISDIR', 'ELOOP', 'EPERM', 'EACCES'].includes(error.code)) throw error;
    entry.patch = '[File unavailable]';
  }
  return entry;
}

async function getGitDiff(cwd) {
  if (!await insideWorktree(cwd)) return { isRepo: false, branch: '', files: [] };
  const root = (await git(cwd, 'rev-parse', '--show-toplevel')).replace(/\r?\n$/, '');
  const [branch, entries, files] = await Promise.all([
    currentBranch(root),
    statusEntries(root),
    trackedDiff(root, 'HEAD').catch(async error => {
      if (error.code !== 128 || !/ambiguous argument 'HEAD'|bad revision 'HEAD'/.test(error.stderr)) throw error;
      const [unstaged, staged] = await Promise.all([trackedDiff(root), trackedDiff(root, '--cached')]);
      const byPath = new Map(staged.map(file => [file.path, file]));
      for (const file of unstaged) {
        const initial = byPath.get(file.path);
        byPath.set(file.path, initial ? {
          ...initial,
          additions: initial.additions + file.additions,
          deletions: initial.deletions + file.deletions,
          patch: capPatch(initial.patch + file.patch),
        } : file);
      }
      return [...byPath.values()];
    }),
  ]);
  const untracked = entries.filter(entry => entry.status === '??').slice(0, maxUntrackedFiles);
  files.push(...await Promise.all(untracked.map(entry => untrackedDiff(root, entry.path))));
  return { isRepo: true, branch, files };
}

function assertInside(root, target) {
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Worktree path must be strictly inside worktreesRoot');
  }
}

async function resolveWorktreesRoot(root) {
  if (!(await fs.lstat(root)).isDirectory()) throw new Error('worktreesRoot must be a directory');
  return fs.realpath(root);
}

async function createWorktree(repoCwd, { branchName, baseRef, worktreesRoot, branchNamePrefix, startFromOrigin }) {
  const branch = branchName === undefined || branchName === ''
    ? sanitizeBranchName(Date.now().toString(36) + '-' + randomUUID().slice(0, 8),
      branchNamePrefix)
    : branchName;
  if (typeof branch !== 'string' || branch.length > 250 || !/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(branch)) {
    throw new Error('Invalid worktree branch name');
  }
  if (baseRef !== undefined && baseRef !== '' &&
      (typeof baseRef !== 'string' || baseRef.startsWith('-') || !/^[A-Za-z0-9._/@~^-]+$/.test(baseRef))) {
    throw new Error('Invalid worktree base ref');
  }
  const repo = (await git(repoCwd, 'rev-parse', '--show-toplevel')).replace(/\r?\n$/, '');
  if (!baseRef && startFromOrigin) {
    baseRef = (await git(repo, 'symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD')
      .catch(error => {
        if (error.code === 1) return '';
        throw error;
      })).trim();
  }
  try {
    await git(repo, 'check-ref-format', '--branch', branch);
  } catch {
    throw new Error('Invalid worktree branch name');
  }
  const root = path.resolve(worktreesRoot);
  await fs.mkdir(root, { recursive: true });
  const realRoot = await resolveWorktreesRoot(root);
  const repoName = path.basename(repo).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 48) || 'repo';
  const name = repoName + '-' + randomUUID().slice(0, 8);
  const target = path.resolve(root, name);
  const realTarget = path.resolve(realRoot, name);
  assertInside(root, target);
  assertInside(realRoot, realTarget);
  await git(repo, 'worktree', 'add', '-b', branch, realTarget, ...(baseRef ? [baseRef] : []));
  return { worktreePath: target, branch };
}

async function removeWorktree(repoCwd, worktreePath, { worktreesRoot, force = false }) {
  const root = path.resolve(worktreesRoot);
  const target = path.resolve(worktreePath);
  assertInside(root, target);
  const realRoot = await resolveWorktreesRoot(root);
  const realTarget = await fs.realpath(target).catch(async error => {
    if (error.code === 'ENOENT') return path.join(await fs.realpath(path.dirname(target)), path.basename(target));
    throw error;
  });
  assertInside(realRoot, realTarget);
  if (path.relative(path.resolve(realRoot, path.relative(root, target)), realTarget)) {
    throw new Error('Worktree path must not traverse a symlink');
  }
  const worktrees = await listWorktrees(repoCwd);
  const linked = worktrees.find(worktree => !path.relative(worktree.path, realTarget));
  if (!linked || linked.isMain) throw new Error('Path is not a linked worktree for this repository');
  await git(repoCwd, 'worktree', 'remove', ...(force === true ? ['--force'] : []), '--', linked.path);
  await git(repoCwd, 'worktree', 'prune').catch(error => process.emitWarning(error));
}

module.exports = { sanitizeBranchName, getGitInfo, getGitDiff, createWorktree, removeWorktree };
