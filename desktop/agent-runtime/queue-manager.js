'use strict';

const { randomUUID } = require('node:crypto');

function createQueueManager() {
  const queues = new Map();
  const list = threadId => [...(queues.get(threadId) ?? [])];

  function promote(threadId, itemId) {
    const items = queues.get(threadId) ?? [];
    const index = items.findIndex(item => item.id === itemId);
    const [item] = index === -1 ? [] : items.splice(index, 1);
    if (!items.length) queues.delete(threadId);
    return { item, queue: [...items] };
  }

  return {
    enqueue(threadId, { text, attachments = [] }) {
      const items = queues.get(threadId) ?? [];
      if (items.length >= 20) throw new Error('每个会话最多可排队 20 条消息');
      const item = { id: randomUUID(), text, attachments, createdAt: Date.now() };
      items.push(item);
      queues.set(threadId, items);
      return { item, queue: [...items] };
    },
    list,
    listAll: () => Object.fromEntries([...queues].map(([threadId, items]) => [threadId, [...items]])),
    remove(threadId, itemId) {
      const { item, queue } = promote(threadId, itemId);
      return { removed: Boolean(item), queue };
    },
    promote,
    shift(threadId) {
      const items = queues.get(threadId) ?? [];
      const item = items.shift();
      if (!items.length) queues.delete(threadId);
      return { item, queue: [...items] };
    },
    clear(threadId) {
      queues.delete(threadId);
      return [];
    },
  };
}

module.exports = { createQueueManager };
