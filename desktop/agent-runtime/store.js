'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const schema = `
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, cwd TEXT NOT NULL,
    created_at INTEGER, updated_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS threads (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'codex', provider_thread_id TEXT,
    model TEXT NOT NULL DEFAULT 'gpt-6.2-sol', reasoning_effort TEXT NOT NULL DEFAULT 'medium',
    service_tier TEXT NOT NULL DEFAULT '', settled INTEGER NOT NULL DEFAULT 0,
    interaction_mode TEXT NOT NULL DEFAULT 'default',
    runtime_mode TEXT NOT NULL DEFAULT 'full-access', status TEXT NOT NULL DEFAULT 'idle',
    parent_thread_id TEXT, role TEXT, created_at INTEGER, updated_at INTEGER,
    pinned INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    role TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', reasoning TEXT NOT NULL DEFAULT '',
    plan_text TEXT NOT NULL DEFAULT '', attachments_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'completed', error_text TEXT, created_at INTEGER, updated_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS activities (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    message_id TEXT, kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'running', payload_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER, updated_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS stashes (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS stashes_project ON stashes(project_id);
  CREATE INDEX IF NOT EXISTS threads_project ON threads(project_id);
  CREATE INDEX IF NOT EXISTS threads_parent ON threads(parent_thread_id);
  CREATE INDEX IF NOT EXISTS messages_thread ON messages(thread_id);
  CREATE INDEX IF NOT EXISTS activities_thread ON activities(thread_id);
`;

const threadFields = {
  project_id: 'projectId',
  title: 'title',
  provider: 'provider',
  provider_thread_id: 'providerThreadId',
  model: 'model',
  reasoning_effort: 'reasoningEffort',
  service_tier: 'serviceTier',
  settled: 'settled',
  interaction_mode: 'interactionMode',
  runtime_mode: 'runtimeMode',
  status: 'status',
  parent_thread_id: 'parentThreadId',
  role: 'role',
  pinned: 'pinned',
  archived: 'archived',
  unread: 'unread',
  branch: 'branch',
  worktree_path: 'worktreePath',
  draft_text: 'draftText',
};

const migrations = {
  threads: {
    service_tier: "TEXT NOT NULL DEFAULT ''",
    settled: 'INTEGER NOT NULL DEFAULT 0',
    pinned: 'INTEGER NOT NULL DEFAULT 0',
    archived: 'INTEGER NOT NULL DEFAULT 0',
    unread: 'INTEGER NOT NULL DEFAULT 0',
    branch: 'TEXT',
    worktree_path: 'TEXT',
    draft_text: "TEXT NOT NULL DEFAULT ''",
  },
  projects: { scripts_json: "TEXT NOT NULL DEFAULT '[]'" },
};

const messageFields = {
  thread_id: 'threadId',
  role: 'role',
  content: 'content',
  reasoning: 'reasoning',
  plan_text: 'planText',
  status: 'status',
  error_text: 'errorText',
};

function fields(input, names) {
  const result = {};
  for (const [column, key] of Object.entries(names)) {
    const value = Object.hasOwn(input, key) ? input[key] : input[column];
    if (value !== undefined) result[column] = value;
  }
  return result;
}

function threadValues(input) {
  const values = fields(input, threadFields);
  for (const field of ['pinned', 'archived', 'unread', 'settled']) {
    if (Object.hasOwn(values, field)) values[field] = values[field] ? 1 : 0;
  }
  if (typeof values.service_tier === 'boolean') values.service_tier = values.service_tier ? 'priority' : 'default';
  if (Object.hasOwn(values, 'service_tier') && typeof values.service_tier !== 'string') {
    throw new TypeError('Invalid service tier');
  }
  return values;
}

function project(row) {
  return row && { ...row, scripts: JSON.parse(row.scripts_json || '[]') };
}

function message(row) {
  return row && { ...row, attachments: JSON.parse(row.attachments_json) };
}

function activity(row) {
  return row && { ...row, payload: JSON.parse(row.payload_json) };
}

const imageTypes = {
  '.apng': 'image/apng', '.avif': 'image/avif', '.bmp': 'image/bmp',
  '.gif': 'image/gif', '.ico': 'image/x-icon', '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.tif': 'image/tiff', '.tiff': 'image/tiff', '.webp': 'image/webp',
};

const SUPPORTED_T3_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const previewImageMimes = new Set([...SUPPORTED_T3_IMAGE_MIMES, 'image/avif', 'image/bmp']);
const imageExtensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

function attachmentMime(mimeType, header, filename = '') {
  const type = mimeType?.trim().toLowerCase();
  if (type && type !== 'application/octet-stream') return type;
  if (header.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'image/png';
  if (header.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (header.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  if (header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return imageTypes[path.extname(filename).toLowerCase()] || 'application/octet-stream';
}

function saveAttachment(userDataPath, { name, mimeType, dataBase64, sourcePath }) {
  const id = randomUUID();
  const sourceName = path.win32.basename(sourcePath || '');
  const suppliedName = path.win32.basename(name?.trim() || '');
  let data, header, sizeBytes;
  if (sourcePath) {
    const stats = fs.statSync(sourcePath);
    if (!stats.isFile()) throw new Error('Attachment source must be a file');
    sizeBytes = stats.size;
    const file = fs.openSync(sourcePath, 'r');
    try {
      const bytes = Buffer.alloc(12);
      header = bytes.subarray(0, fs.readSync(file, bytes, 0, bytes.length, 0));
    } finally {
      fs.closeSync(file);
    }
  } else {
    if (typeof dataBase64 !== 'string') throw new TypeError('Attachment data is required');
    const encoded = dataBase64.replace(/\s/g, '');
    if (!/^[A-Za-z\d+/]*={0,2}$/.test(encoded) || encoded.length % 4 === 1 ||
        (encoded.includes('=') && encoded.length % 4 !== 0)) {
      throw new Error('Invalid base64 attachment');
    }
    data = header = Buffer.from(encoded, 'base64');
    sizeBytes = data.length;
  }
  const type = attachmentMime(mimeType, header, suppliedName || sourceName);
  const extension = imageExtensions[type] || Object.keys(imageTypes).find(ext => imageTypes[ext] === type)?.slice(1);
  const filename = suppliedName || sourceName || (extension ? 'image.' + extension : 'attachment');
  const safeName = Array.from(filename.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_'))
    .slice(0, 60).join('').replace(/[. ]+$/, '') || 'attachment';
  const directory = path.join(userDataPath, 'studio-attachments');
  const destination = path.join(directory, id + '-' + safeName);
  fs.mkdirSync(directory, { recursive: true });
  if (sourcePath) {
    fs.copyFileSync(sourcePath, destination, fs.constants.COPYFILE_EXCL);
  } else {
    fs.writeFileSync(destination, data, { flag: 'wx' });
  }
  return { id, name: filename, mimeType: type, sizeBytes, path: destination, isImage: /^image\//i.test(type) };
}

function createStore(userDataPath) {
  if (userDataPath !== ':memory:') fs.mkdirSync(userDataPath, { recursive: true });
  const db = new DatabaseSync(userDataPath === ':memory:'
    ? userDataPath : path.join(userDataPath, 'studio-agent.sqlite'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(schema);
  transaction(() => {
    for (const [table, additions] of Object.entries(migrations)) {
      const existing = new Set(db.prepare('PRAGMA table_info(' + table + ')').all().map(column => column.name));
      for (const [column, definition] of Object.entries(additions)) {
        if (!existing.has(column)) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition);
      }
    }
  });

  function get(table, id) {
    return db.prepare('SELECT * FROM ' + table + ' WHERE id = ?').get(id);
  }

  function insert(table, id, values) {
    const now = Date.now();
    const row = { id, created_at: now, updated_at: now, ...values };
    const columns = Object.keys(row);
    db.prepare('INSERT INTO ' + table + ' (' + columns.join(', ') + ') VALUES (' +
      columns.map(() => '?').join(', ') + ')').run(...Object.values(row));
    return get(table, id);
  }

  function update(table, id, values, { touch = true } = {}) {
    if (!Object.keys(values).length) return get(table, id);
    const row = touch ? { ...values, updated_at: Date.now() } : values;
    db.prepare('UPDATE ' + table + ' SET ' + Object.keys(row).map(key => key + ' = ?').join(', ') +
      ' WHERE id = ?').run(...Object.values(row), id);
    return get(table, id);
  }

  function remove(table, id) {
    return db.prepare('DELETE FROM ' + table + ' WHERE id = ?').run(id).changes > 0;
  }

  function messageValues(input) {
    const values = fields(input, messageFields);
    if (input.attachments !== undefined) values.attachments_json = JSON.stringify(input.attachments);
    return values;
  }

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function getSettings() {
    return Object.fromEntries(db.prepare('SELECT key, value_json FROM settings').all()
      .map(row => [row.key, JSON.parse(row.value_json)]));
  }

  function listMessages(threadId) {
    return db.prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY rowid').all(threadId).map(message);
  }

  function listActivities(threadId) {
    return db.prepare('SELECT * FROM activities WHERE thread_id = ? ORDER BY created_at, rowid')
      .all(threadId).map(activity);
  }

  function forkThread(sourceThreadId, upToMessageId) {
    return transaction(() => {
      const source = get('threads', sourceThreadId);
      if (!source) throw new Error('Thread not found: ' + sourceThreadId);
      let originals;
      if (upToMessageId == null) {
        originals = db.prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY rowid').all(sourceThreadId);
      } else {
        const target = db.prepare('SELECT rowid FROM messages WHERE thread_id = ? AND id = ?')
          .get(sourceThreadId, upToMessageId);
        if (!target) throw new Error('Message not found: ' + upToMessageId);
        originals = db.prepare('SELECT * FROM messages WHERE thread_id = ? AND rowid <= ? ORDER BY rowid')
          .all(sourceThreadId, target.rowid);
      }

      const thread = insert('threads', randomUUID(), {
        project_id: source.project_id, provider: source.provider, model: source.model,
        reasoning_effort: source.reasoning_effort, service_tier: source.service_tier, interaction_mode: source.interaction_mode,
        runtime_mode: source.runtime_mode, title: '[分支] ' + source.title.replace(/^\[分支\]\s*/, '').slice(0, 48),
        provider_thread_id: null, status: 'idle', pinned: 0,
      });
      const messageIds = new Map();
      const messages = originals.map(({ id, thread_id, status, ...values }) => {
        const newId = randomUUID();
        messageIds.set(id, newId);
        return message(insert('messages', newId, {
          ...values, thread_id: thread.id, status: status === 'streaming' ? 'completed' : status,
        }));
      });
      const completedActivities = db.prepare(`
        SELECT * FROM activities WHERE thread_id = ? AND status NOT IN ('pending', 'waiting', 'running')
        ORDER BY created_at, rowid
      `).all(sourceThreadId);
      const activities = completedActivities.filter(row => messageIds.has(row.message_id))
        .map(({ id, thread_id, message_id, ...values }) => activity(insert('activities', randomUUID(), {
          ...values, thread_id: thread.id, message_id: messageIds.get(message_id),
        })));
      return { thread, messages, activities };
    });
  }

  function resetThread(threadId) {
    const thread = update('threads', threadId, { provider_thread_id: null, status: 'idle' });
    if (!thread) throw new Error('Thread not found: ' + threadId);
    db.prepare('DELETE FROM activities WHERE thread_id = ?').run(threadId);
    db.prepare('DELETE FROM messages WHERE thread_id = ?').run(threadId);
    return thread;
  }

  function truncateThreadAfter(threadId, messageId) {
    db.exec('SAVEPOINT truncate_thread');
    try {
      const target = db.prepare('SELECT rowid, created_at FROM messages WHERE thread_id = ? AND id = ?')
        .get(threadId, messageId);
      if (!target) throw new Error('Message not found: ' + messageId);
      db.prepare('DELETE FROM messages WHERE thread_id = ? AND rowid > ?').run(threadId, target.rowid);
      db.prepare(`
        DELETE FROM activities WHERE thread_id = ? AND (
          (message_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM messages WHERE messages.id = activities.message_id
              AND messages.thread_id = activities.thread_id
          )) OR (message_id IS NULL AND kind != 'subagent' AND created_at > ?)
        )
      `).run(threadId, target.created_at);
      const result = { messages: listMessages(threadId), activities: listActivities(threadId) };
      db.exec('RELEASE truncate_thread');
      return result;
    } catch (error) {
      db.exec('ROLLBACK TO truncate_thread; RELEASE truncate_thread');
      throw error;
    }
  }

  return {
    transaction,
    initializeWorkspace(seed) {
      transaction(() => {
        const { user_version: version } = db.prepare('PRAGMA user_version').get();
        if (version === 0) {
          seed();
          db.exec('PRAGMA user_version = 1');
        }
        if (version < 2) {
          db.exec(`
            UPDATE threads SET runtime_mode = 'full-access' WHERE runtime_mode = 'approval-required';
            PRAGMA user_version = 2;
          `);
        }
        db.exec(`
          UPDATE messages SET status = 'cancelled', updated_at = unixepoch() * 1000
            WHERE status = 'streaming';
          UPDATE activities SET status = 'cancelled', updated_at = unixepoch() * 1000
            WHERE status IN ('waiting', 'running');
          UPDATE threads SET status = 'idle', updated_at = unixepoch() * 1000
            WHERE status IN ('waiting', 'running');
        `);
      });
    },
    listProjects: () => db.prepare('SELECT * FROM projects ORDER BY created_at, rowid').all().map(project),
    createProject: ({ id = randomUUID(), name, cwd, scripts = [] }) =>
      project(insert('projects', id, { name, cwd, scripts_json: JSON.stringify(scripts) })),
    updateProjectScripts: (id, scripts) =>
      project(update('projects', id, { scripts_json: JSON.stringify(scripts) })),
    deleteProject: id => remove('projects', id),
    listStashes: projectId => db.prepare(
      'SELECT * FROM stashes WHERE project_id = ? ORDER BY created_at DESC, rowid DESC').all(projectId),
    createStash({ projectId, title, text }) {
      const id = randomUUID();
      db.prepare('INSERT INTO stashes (id, project_id, title, text, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, projectId, title, text, Date.now());
      return get('stashes', id);
    },
    deleteStash: id => remove('stashes', id),
    listThreads(projectId) {
      const order = ' ORDER BY pinned DESC, updated_at DESC, rowid DESC';
      return projectId == null
        ? db.prepare('SELECT * FROM threads' + order).all()
        : db.prepare('SELECT * FROM threads WHERE project_id = ?' + order).all(projectId);
    },
    getThread: id => get('threads', id),
    createThread: input => insert('threads', input.id ?? randomUUID(),
      threadValues({ ...input, runtimeMode: input.runtimeMode ?? 'full-access' })),
    updateThread: (id, patch, options) => update('threads', id, threadValues(patch), options),
    deleteThread: id => remove('threads', id),
    forkThread,
    clearThreadMessages: threadId => transaction(() => resetThread(threadId)),
    compactThread: (threadId, summaryText) => transaction(() => {
      const thread = resetThread(threadId);
      const summary = message(insert('messages', randomUUID(), {
        thread_id: threadId, role: 'assistant', content: summaryText, status: 'completed',
      }));
      return { thread, messages: [summary], activities: [] };
    }),
    listMessages,
    truncateThreadAfter,
    createMessage: input => message(insert('messages', input.id ?? randomUUID(), messageValues(input))),
    updateMessage: (id, patch) => message(update('messages', id, messageValues(patch))),
    appendMessageDelta(id, field, delta) {
      const column = { content: 'content', reasoning: 'reasoning', planText: 'plan_text', plan_text: 'plan_text' };
      if (!Object.hasOwn(column, field)) throw new Error('Unknown message delta field: ' + field);
      db.prepare('UPDATE messages SET ' + column[field] + ' = ' + column[field] +
        ' || ?, updated_at = ? WHERE id = ?').run(delta, Date.now(), id);
      return message(get('messages', id));
    },
    listActivities,
    deleteActivityForChild(threadId, childThreadId) {
      db.prepare("DELETE FROM activities WHERE thread_id = ? AND kind = 'subagent' " +
        "AND json_extract(payload_json, '$.childThreadId') = ?").run(threadId, childThreadId);
    },
    upsertActivity(input) {
      const id = input.id ?? randomUUID();
      const values = fields(input, {
        thread_id: 'threadId', message_id: 'messageId', kind: 'kind', title: 'title',
        detail: 'detail', status: 'status',
      });
      if (input.payload !== undefined) values.payload_json = JSON.stringify(input.payload);
      const existing = get('activities', id);
      if (existing && values.thread_id && existing.thread_id !== values.thread_id) {
        throw new Error('Activity belongs to a different thread');
      }
      return activity(existing ? update('activities', id, values) : insert('activities', id, values));
    },
    getSettings,
    updateSettings(patch) {
      const statement = db.prepare(
        'INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json');
      return transaction(() => {
        for (const [key, value] of Object.entries(patch)) statement.run(key, JSON.stringify(value));
        return getSettings();
      });
    },
    saveAttachment: input => saveAttachment(userDataPath, input),
    close: () => db.close(),
  };
}

module.exports = { createStore, saveAttachment, attachmentMime, SUPPORTED_T3_IMAGE_MIMES, previewImageMimes };
