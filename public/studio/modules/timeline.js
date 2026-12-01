import { button, copyButton, fileBasename, icon, iconButton, node, providers, statusLabels, svgIcon } from './icons.js';
import { markdown } from './markdown.js';

export const timelineMarkup = `
  <section class="mr-timeline" data-ui="timeline" aria-label="对话" tabindex="0"></section>
  <button class="mr-jump-latest" type="button" data-ui="jumpLatest" hidden>${icon('chevronDown')}回到最新</button>`;

const quietKinds = new Set(['userMessage', 'agentMessage', 'reasoning', 'plan']);
const emptyActivities = Object.freeze([]);
const placeholderTitles = new Set(['', 'welcome', '新建会话', 'new thread']);
const workLabels = {
  commandExecution: '执行命令', fileChange: '修改文件', mcpToolCall: '调用 MCP',
  dynamicToolCall: '调用工具', tool_call: '调用工具', webSearch: '搜索网页',
  imageView: '查看图片', imageGeneration: '生成图片', collabAgentToolCall: '调用子代理',
  contextCompaction: '压缩上下文', status: '状态更新',
};
const workIcons = {
  commandExecution: 'terminal', fileChange: 'file', webSearch: 'search',
  collabAgentToolCall: 'sparkles', plan: 'compass', reasoning: 'brain', todoList: 'squareCheck',
};
const runningStatuses = ['running', 'waiting', 'streaming', 'in_progress', 'inProgress'];

function thinkingEmblem(kind, providerId) {
  const emblem = node('span', 'mr-thinking-emblem');
  emblem.setAttribute('aria-hidden', 'true');
  if (providerId) emblem.dataset.provider = providerId;
  const iconName = Object.hasOwn(workIcons, kind) && kind !== 'todoList' ? workIcons[kind] : 'brain';
  emblem.append(node('span', 'mr-thinking-ping'), svgIcon(iconName));
  return emblem;
}

function formatElapsed(seconds) {
  if (seconds < 60) return seconds + 's';
  return Math.floor(seconds / 60) + 'm ' + String(seconds % 60).padStart(2, '0') + 's';
}

function hasWorkGroup(message, activities) {
  return Boolean(message.reasoning?.trim() || message.plan_text?.trim() || activities.length
    || (message.status === 'streaming' && message.content));
}

function excerpt(text, limit) {
  const chars = Array.from(String(text).trim());
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : chars.join('');
}

function planItems(activities, planText) {
  for (let index = activities.length - 1; index >= 0; index--) {
    const { kind, payload } = activities[index];
    if (!['todoList', 'plan'].includes(kind) || !payload) continue;
    const items = [payload.items, payload.steps, payload.todos, payload.plan].find(Array.isArray);
    if (!items) continue;
    return items.flatMap((item) => {
      const title = item?.step ?? item?.title ?? item?.text ?? item?.content;
      if (typeof title !== 'string' || !title.trim()) return [];
      const status = ['completed', 'done'].includes(item.status) ? 'completed'
        : ['in_progress', 'inProgress'].includes(item.status) ? 'in_progress' : 'pending';
      return [{ title: title.trim(), status }];
    });
  }
  return Array.from(String(planText || '').matchAll(/^\s*[-*+]\s+\[([ xX])\][ \t]+(.+)$/gm),
    ([, checked, title]) => ({ title: title.trim(), status: checked === ' ' ? 'pending' : 'completed' }))
    .filter(({ title }) => title);
}

function planCard(value, previous) {
  const items = JSON.parse(value);
  const card = node('details', 'mr-plan-card');
  card.dataset.ui = 'planCard';
  card.open = previous?.open ?? true;
  const complete = items.filter(({ status }) => status === 'completed').length;
  const header = node('summary', 'mr-plan-summary');
  const progress = node('progress', 'mr-plan-progress');
  progress.max = items.length;
  progress.value = complete;
  progress.setAttribute('aria-label', '计划进度');
  const arrow = svgIcon('chevronRight');
  arrow.classList.add('mr-work-chevron');
  header.append(svgIcon('compass'), node('strong', '', '计划进度'),
    node('span', 'mr-plan-count', complete + '/' + items.length), progress, arrow);
  const list = node('ol', 'mr-plan-steps');
  const icons = { completed: 'squareCheck', in_progress: 'loader', pending: 'square' };
  const labels = { completed: '已完成', in_progress: '进行中', pending: '待处理' };
  for (const { title, status } of items) {
    const row = node('li');
    const mark = node('span', 'mr-work-mark');
    mark.dataset.status = status;
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', labels[status]);
    mark.append(svgIcon(icons[status]));
    row.append(mark, node('span', '', title));
    list.append(row);
  }
  card.append(header, list);
  return card;
}

function filesChanged(activities) {
  const paths = new Set();
  function add(value) {
    if (Array.isArray(value)) return value.forEach(add);
    const path = typeof value === 'string' ? value : value?.path ?? value?.filePath ?? value?.relPath ?? value?.uri;
    if (typeof path === 'string' && path.trim() && !/[\r\n]/.test(path)) paths.add(path.trim());
  }
  for (const activity of activities) {
    if (!['fileChange', 'tool_call'].includes(activity.kind)) continue;
    const { changes, files, locations } = activity.payload || {};
    [changes, files, locations].forEach(add);
    for (const line of String(activity.detail || '').split(/\r?\n/)) {
      const match = line.match(/^(?:\*\*\* (?:Add|Update|Delete) File:|[+-]{3}\s+[ab]\/|(?:path|file):)\s*(.+)$/i);
      if (match) add(match[1]);
      else if (activity.kind === 'fileChange' || !changes && !files && !locations) {
        const path = line.trim();
        const looksLikePath = /[/\\]|\.[\w-]+$|^(?:README|LICENSE|Makefile|Dockerfile)$/i.test(path);
        if (looksLikePath && /^(?:[\p{L}\p{N}_@.() -]+[/\\])*[\p{L}\p{N}_@.() -]+$/u.test(path)) add(path);
      }
    }
  }
  return [...paths];
}

export function mountTimeline({ ui, state, agent, active, selectedThread, selectThread, forkThread, run, report, update, composerSending, insertContext, openFile, onReplyTo, emptyAction, emptyHints }) {
  const { timeline, jumpLatest } = ui;
  const markdownOptions = { onOpenFile: openFile ? run(openFile) : undefined };
  const citeBar = node('div', 'mr-cite-bar mr-feature-glass');
  citeBar.hidden = true;
  citeBar.setAttribute('aria-label', '选中文字');
  citeBar.setAttribute('role', 'toolbar');
  timeline.closest('#mr-studio-root')?.append(citeBar);
  let selectionFrame;
  let dragging = false;
  function dismissCitation() {
    cancelAnimationFrame(selectionFrame);
    selectionFrame = 0;
    citeBar.hidden = true;
  }
  function showCitation() {
    selectionFrame = 0;
    const selection = window.getSelection();
    const text = selection?.toString().trim() || '';
    if (text.length < 2 || selection.rangeCount !== 1 || !insertContext) return dismissCitation();
    const range = selection.getRangeAt(0);
    const markdownAt = (container) => (container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement)
      ?.closest('.mr-message[data-role="assistant"] .mr-markdown');
    const start = markdownAt(range.startContainer);
    if (!timeline.contains(start) || start !== markdownAt(range.endContainer)) return dismissCitation();
    const rect = range.getBoundingClientRect();
    const bounds = timeline.getBoundingClientRect();
    if (!rect.width || rect.bottom < bounds.top || rect.top > bounds.bottom) return dismissCitation();
    const quote = button('引用追问', () => {
      selection.removeAllRanges();
      dismissCitation();
      insertContext(text.split(/\r?\n/).map((line) => '> ' + line).join('\n') + '\n\n');
    }, 'mr-cite-action');
    quote.prepend(svgIcon('quote'));
    const copy = copyButton(text, report, true);
    copy.className = 'mr-cite-action';
    copy.addEventListener('click', () => { selection.removeAllRanges(); dismissCitation(); });
    citeBar.replaceChildren(quote, copy);
    citeBar.hidden = false;
    citeBar.style.left = Math.max(8, Math.min(window.innerWidth - citeBar.offsetWidth - 8,
      rect.left + (rect.width - citeBar.offsetWidth) / 2)) + 'px';
    citeBar.style.top = (rect.top - citeBar.offsetHeight - 7 >= bounds.top
      ? rect.top - citeBar.offsetHeight - 7 : Math.min(bounds.bottom - citeBar.offsetHeight, rect.bottom + 7)) + 'px';
  }
  function scheduleCitation() {
    if (!dragging && !selectionFrame) selectionFrame = requestAnimationFrame(showCitation);
  }
  function startSelection(event) {
    if (citeBar.contains(event.target)) { event.preventDefault(); return; }
    dismissCitation();
    dragging = timeline.contains(event.target);
  }
  function endSelection() {
    if (!dragging) return;
    dragging = false;
    scheduleCitation();
  }
  function dismissOnEscape(event) {
    if (event.key === 'Escape' && !citeBar.hidden) dismissCitation();
  }
  document.addEventListener('selectionchange', scheduleCitation);
  document.addEventListener('pointerdown', startSelection);
  document.addEventListener('pointerup', endSelection);
  document.addEventListener('pointercancel', endSelection);
  document.addEventListener('keydown', dismissOnEscape);
  timeline.addEventListener('scroll', dismissCitation, { passive: true });
  window.addEventListener('resize', dismissCitation);
  const minimap = node('nav', 'mr-minimap');
  minimap.setAttribute('aria-label', '对话定位');
  minimap.hidden = true;
  timeline.after(minimap);
  const workExpanded = new Map();
  const elapsed = new Map();
  let clock;
  let turnBusy = false;
  function describe(value) {
    if (value == null || value === '') return '';
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  }
  function detail(card, value, asCode) {
    if (value != null && value !== '') card.append(node(asCode ? 'pre' : 'p', '', describe(value)));
  }
  function activityCard(activity) {
    const card = node('article', 'mr-card mr-subagent');
    const payload = activity.payload || {};
    const copy = node('div', 'mr-subagent-copy');
    copy.append(node('strong', '', activity.title), ' ', node('small', '', statusLabels[activity.status] || activity.status));
    detail(copy, [payload.role, providers[payload.provider], payload.model].filter(Boolean).join(' · '));
    detail(copy, payload.summary || activity.detail);
    card.append(copy);
    const actions = node('div', 'mr-actions');
    const inspect = button('查看详情', () => run(selectThread)(payload.childThreadId), 'mr-btn');
    inspect.disabled = !state.threads.some(({ id }) => id === payload.childThreadId);
    actions.append(inspect);
    if (activity.status === 'running' || activity.status === 'waiting') {
      actions.append(button('中止', run(() => agent.cancelSubagent(payload.childThreadId)), 'mr-btn mr-danger'));
    }
    card.append(actions);
    return card;
  }
  let editing;
  async function rewriteTurn(action) {
    if (turnBusy || composerSending() || state.switching || active(selectedThread())) return;
    turnBusy = true;
    update('timeline', 'composer');
    try {
      await action();
    } finally {
      turnBusy = false;
      update('timeline', 'composer');
    }
  }
  function messageEditor(message) {
    const draft = editing;
    const form = node('form', 'mr-message-edit');
    const field = node('textarea');
    field.value = draft.text;
    field.setAttribute('aria-label', '编辑消息');
    field.disabled = turnBusy;
    field.addEventListener('input', () => {
      draft.text = field.value;
      save.disabled = !field.value.trim();
    });
    const actions = node('div', 'mr-actions');
    const save = node('button', 'mr-primary', '保存并重发');
    save.type = 'submit';
    save.disabled = turnBusy || !field.value.trim();
    const cancel = button('取消', () => { editing = undefined; update('timeline'); }, 'mr-btn');
    cancel.disabled = turnBusy;
    actions.append(save, cancel);
    form.append(field, actions);
    field.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || !event.ctrlKey || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      form.requestSubmit();
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const threadId = state.threadId;
      const text = field.value;
      if (editing !== draft || !text.trim()) return;
      void run(() => rewriteTurn(async () => {
        await agent.editAndResend({ threadId, messageId: message.id, text });
        if (editing === draft) editing = undefined;
      }))();
    });
    return form;
  }
  function filesStrip(paths) {
    const strip = node('div', 'mr-files-strip');
    strip.append(node('small', '', '改动 ' + paths.length + ' 个文件'));
    for (const filePath of paths) {
      const projectId = state.projectId;
      const threadId = state.threadId || undefined;
      const open = (reveal) => agent.openProjectFile({ projectId, threadId, filePath, reveal });
      const chip = node('span', 'mr-file-chip');
      chip.title = filePath;
      const file = button('', run((event) => event.shiftKey || !openFile ? open(event.shiftKey) : openFile({ filePath })));
      file.append(svgIcon('file'), node('span', '', fileBasename(filePath)));
      file.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        void run(() => open(true))();
      });
      chip.append(file, iconButton('folder', '在资源管理器中定位 ' + fileBasename(filePath), run(() => open(true))));
      strip.append(chip);
    }
    return strip;
  }

  function trackElapsed(key, duration, start) {
    const started = start || elapsed.get(key)?.started || Date.now();
    elapsed.set(key, { started, duration });
    duration.textContent = formatElapsed(Math.floor(Math.max(0, Date.now() - started) / 1000));
  }

  function workingRow(providerId) {
    const row = node('div', 'mr-working-row');
    row.dataset.ui = 'thinkingRow';
    const duration = node('span', 'mr-work-duration');
    row.append(thinkingEmblem('reasoning', providerId), node('span', 'mr-working-label mr-live-shine', '正在思考…'), duration);
    trackElapsed('thinking:' + state.threadId, duration);
    return row;
  }

  function workGroup(message, activities, paths, previous) {
    if (!hasWorkGroup(message, activities)) return;
    const steps = [];
    const running = message.status === 'streaming';
    if (message.reasoning?.trim()) steps.push({ id: 'reasoning', kind: 'reasoning', title: '思考', detail: message.reasoning });
    if (message.plan_text?.trim()) steps.push({ id: 'plan', kind: 'plan', title: '计划', detail: message.plan_text });
    steps.push(...activities.map((item) => ({
      id: item.id, title: item.title || workLabels[item.kind] || '工具调用',
      status: item.status, kind: item.kind,
      detail: item.detail || item.payload?.output || item.payload?.result,
      changes: item.payload?.changes,
    })));
    const group = node('section', 'mr-work-group');
    group.toggleAttribute('data-running', running);
    const activeSteps = running
      ? steps.filter(({ status }) => runningStatuses.includes(status))
      : [];
    const current = activeSteps.findLast(({ kind }) => kind === 'status') ??
      activeSteps.findLast(({ kind }) => kind === 'commandExecution') ?? activeSteps.at(-1);
    const commands = steps.filter(({ kind }) => kind === 'commandExecution').length;
    const summary = [
      '已工作', steps.length + ' 步', message.reasoning?.trim() && '思考', message.plan_text?.trim() && '计划',
      paths.length && '修改 ' + paths.length + ' 个文件', commands && '执行 ' + commands + ' 次命令',
    ].filter(Boolean);
    let text = '正在思考…';
    if (current?.kind === 'status') text = '正在重连 · ' + excerpt(current.detail || current.title, 56);
    else if (current?.kind === 'commandExecution') text = '正在执行 · ' + current.title;
    else if (current?.kind) text = '正在处理 · ' + current.title;
    else if (message.plan_text?.trim() &&
      (!message.reasoning?.trim() || (state.latestThought?.id === message.id && state.latestThought.type === 'plan_delta'))) {
      text = '正在制定计划…';
    } else if (message.reasoning?.trim()) {
      const lastLine = message.reasoning.trim().split(/\r?\n/).at(-1);
      text = '正在思考 · ' + excerpt(lastLine, 52);
    }
    const header = button('', () => setOpen(!workExpanded.get(message.id)), 'mr-work-summary');
    const caption = node('span', 'mr-work-caption', running ? text : summary.join(' · '));
    caption.title = caption.textContent;
    const duration = node('span', 'mr-work-duration');
    const arrow = svgIcon('chevronRight');
    arrow.classList.add('mr-work-chevron');
    if (running) {
      const kind = current?.kind || (message.plan_text?.trim() && !message.reasoning?.trim() ? 'plan' : 'reasoning');
      header.append(thinkingEmblem(kind, selectedThread()?.provider));
      caption.classList.add('mr-live-shine');
    }
    header.append(caption);
    if (running && steps.length) header.append(node('span', '', steps.length + ' 步'));
    header.append(duration, arrow);

    const trace = node('ol', 'mr-work-trace');
    const expanded = new Set([...previous?.querySelectorAll('.mr-work-step details[open]') || []]
      .map((item) => item.closest('.mr-work-step').dataset.stepId));
    for (const step of steps) {
      const row = node('li', 'mr-work-step');
      row.dataset.stepId = step.id;
      const status = step.status || 'completed';
      const glyph = ['failed', 'cancelled', 'declined'].includes(status) ? 'x'
        : runningStatuses.includes(status) ? 'loader' : 'check';
      const mark = node('span', 'mr-work-mark');
      mark.append(svgIcon(glyph));
      mark.dataset.status = status;
      mark.title = statusLabels[status] || status;
      mark.setAttribute('role', 'img');
      mark.setAttribute('aria-label', mark.title);
      const kindIcon = svgIcon(workIcons[step.kind] || 'sparkles');
      kindIcon.classList.add('mr-work-kind');
      row.append(kindIcon, mark);
      const patches = Array.isArray(step.changes) ? step.changes.map(({ diff, patch }) => diff || patch).filter(Boolean) : [];
      const output = [describe(step.detail), ...patches].filter(Boolean).join('\n\n');
      if (output) {
        const more = node('details');
        more.open = expanded.has(step.id);
        const summary = node('summary', '', step.title);
        const arrow = svgIcon('chevronRight');
        arrow.classList.add('mr-work-chevron');
        summary.prepend(arrow);
        more.append(summary, node('pre', '', output));
        row.append(more);
      } else row.append(node('span', '', step.title));
      trace.append(row);
    }
    group.append(header, trace);
    function setOpen(open) {
      workExpanded.set(message.id, open);
      header.setAttribute('aria-expanded', String(open));
      trace.hidden = !open;
    }
    header.setAttribute('aria-expanded', String(Boolean(workExpanded.get(message.id))));
    trace.hidden = !workExpanded.get(message.id);
    const start = Number(message.created_at);
    const end = Number(message.updated_at);
    if (running) trackElapsed(message.id, duration, start);
    else {
      const started = start || elapsed.get(message.id)?.started;
      if (started && end >= started) duration.textContent = formatElapsed(Math.floor((end - started) / 1000));
      elapsed.delete(message.id);
    }
    return group;
  }

  const attachmentPreviews = new Map();
  function attachmentsStrip(attachments) {
    const strip = node('div', 'mr-msg-attachments');
    strip.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:6px';
    for (const { id, name, type, isImage, mimeType } of attachments) {
      const card = node('div');
      const filename = name || '附件';
      const pill = node('span');
      pill.style.cssText = 'display:inline-flex;align-items:center;gap:5px;padding:3px 7px;border-radius:8px;background:rgb(255 255 255 / .07);font-size:12px;overflow-wrap:anywhere';
      const fileIcon = svgIcon('file');
      fileIcon.style.cssText = 'width:13px;height:13px;flex:none';
      pill.append(fileIcon, node('span', '', filename));
      card.append(pill);
      strip.append(card);
      if (!id || !(type === 'image' || isImage || /^image\//i.test(mimeType || ''))) continue;
      const key = JSON.stringify([state.backendEngine, id, name, mimeType]);
      if (!attachmentPreviews.has(key)) {
        if (attachmentPreviews.size >= 32) attachmentPreviews.delete(attachmentPreviews.keys().next().value);
        const preview = Promise.resolve().then(() => agent.getAttachmentPreview?.({ id, name, mimeType }))
          .then(result => result?.ok ? result.dataUrl : null).catch(() => null);
        attachmentPreviews.set(key, preview);
      }
      void attachmentPreviews.get(key).then(dataUrl => {
        if (!dataUrl) return;
        const thumbnail = node('img');
        thumbnail.alt = filename;
        thumbnail.loading = 'lazy';
        thumbnail.style.cssText = 'max-width:180px;max-height:130px;border-radius:10px;object-fit:cover;display:block;border:1px solid rgb(255 255 255 / .12)';
        thumbnail.addEventListener('error', () => card.replaceChildren(pill), { once: true });
        thumbnail.src = dataUrl;
        const caption = node('small', '', filename);
        caption.style.cssText = 'display:block;max-width:180px;opacity:.7;overflow-wrap:anywhere';
        card.replaceChildren(thumbnail, caption);
      });
    }
    return strip;
  }

  function messageCard(message, previous, action, activities) {
    const card = node('article', 'mr-message');
    card.dataset.role = message.role;
    card.dataset.messageId = message.id;
    const label = message.role === 'user' ? '你' : providers[selectedThread()?.provider] || 'Agent';
    const head = node('header', 'mr-message-head');
    const actions = node('div', 'mr-message-actions');
    actions.append(copyButton(message.content || '', report));
    if (onReplyTo) actions.append(iconButton('reply', '引用回复', () => onReplyTo({
      messageId: message.id, role: message.role, label, excerpt: excerpt(message.content || '附件消息', 96),
    })));
    actions.append(iconButton('gitBranch', '分支会话', run(() => forkThread(message.id))));
    if (action === 'edit') {
      actions.append(iconButton('pencil', '编辑', () => {
        if (turnBusy || composerSending() || state.switching || active(selectedThread())) return;
        editing = { id: message.id, text: message.content || '', focus: true };
        renderTimeline();
      }));
    }
    if (action === 'regenerate') {
      actions.append(iconButton('rotateCcw', '重生成', run(() => rewriteTurn(() => agent.regenerateTurn(state.threadId)))));
    }
    head.append(node('small', 'mr-message-label', label), actions);
    card.append(head);
    const paths = filesChanged(activities);
    if (message.role === 'assistant') {
      const group = workGroup(message, activities, paths, previous);
      if (group) card.append(group);
    }
    if (action === 'editing' || action === 'saving') card.append(messageEditor(message));
    else if (message.content) {
      const content = markdown(message.content, report, 0, markdownOptions);
      const oldBlocks = [...previous?.querySelectorAll('.mr-code') || []];
      for (const [index, block] of [...content.querySelectorAll('.mr-code')].entries()) {
        const old = oldBlocks[index];
        if (old?.querySelector('.mr-code-toggle[aria-expanded="true"]')) block.querySelector('.mr-code-toggle')?.click();
      }
      card.append(content);
    }
    if (paths.length) card.append(filesStrip(paths));
    if (message.attachments?.length) card.append(attachmentsStrip(message.attachments));
    if (message.error_text) detail(card, message.error_text);
    else if (message.role !== 'assistant' && message.status === 'streaming' && !message.content) {
      card.append(node('small', '', '正在生成…'));
    }
    else if (message.status === 'cancelled') card.append(node('small', '', '已中止'));
    return card;
  }

  const timelineItems = new Map();
  const minimapItems = new Map();
  const intersection = new IntersectionObserver(markCurrentTurn, { root: timeline, threshold: [0, .5, 1] });
  let minimapFrame;
  let renderedThread;
  let windowSize = 50;
  const distanceToEnd = () => timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight;
  function updateJump() {
    if (jumpLatest) jumpLatest.hidden = timeline.hasAttribute('data-empty') || distanceToEnd() < 100;
  }
  jumpLatest?.addEventListener('click', () => {
    timeline.focus({ preventScroll: true });
    timeline.scrollTo({ top: timeline.scrollHeight,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  });
  const timelineSize = new ResizeObserver(updateJump);
  if (jumpLatest) timelineSize.observe(timeline);
  function trackScroll() {
    if (minimapFrame) return;
    minimapFrame = requestAnimationFrame(() => {
      minimapFrame = undefined;
      updateJump();
      if (minimapItems.size) markCurrentTurn();
    });
  }
  timeline.addEventListener('scroll', trackScroll, { passive: true });
  function markCurrentTurn() {
    const bounds = timeline.getBoundingClientRect();
    const anchor = bounds.top + Math.min(115, bounds.height / 3);
    let current = minimapItems.values().next().value;
    for (const item of minimapItems.values()) {
      if (item.element.getBoundingClientRect().top > anchor) break;
      current = item;
    }
    for (const item of minimapItems.values()) item.tick.setAttribute('aria-current', String(item === current));
  }
  function renderMinimap(messages) {
    const userTurns = messages.filter(({ role }) => role === 'user');
    const turns = userTurns.length <= 40 ? userTurns : Array.from({ length: 40 }, (_, index) =>
      userTurns[Math.round(index * (userTurns.length - 1) / 39)]);
    if (turns.length > 1 && turns.length === minimapItems.size &&
        turns.every(({ id }) => minimapItems.get(id)?.element === timelineItems.get('message:' + id)?.element)) return;
    intersection.disconnect();
    minimapItems.clear();
    minimap.replaceChildren();
    minimap.hidden = turns.length < 2;
    if (minimap.hidden) return;
    for (const message of turns) {
      const element = timelineItems.get('message:' + message.id).element;
      const full = message.content?.replace(/\s+/g, ' ').trim() || '附件消息';
      const preview = full.length > 68 ? full.slice(0, 68) + '…' : full;
      const tick = button('', () => {
        const offset = element.getBoundingClientRect().top - timeline.getBoundingClientRect().top;
        timeline.scrollTo({ top: timeline.scrollTop + offset - 28,
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      }, 'mr-minimap-tick');
      tick.dataset.messageId = message.id;
      tick.setAttribute('aria-label', preview);
      tick.append(node('span', 'mr-minimap-tooltip', preview));
      minimap.append(tick);
      minimapItems.set(message.id, { tick, element });
      intersection.observe(element);
    }
    markCurrentTurn();
  }

  function renderTimeline() {
    document.body.classList.toggle('mr-studio-has-messages', state.messages.length > 0);
    const threadChanged = renderedThread !== state.threadId;
    const follow = threadChanged || distanceToEnd() < 75;
    if (threadChanged) windowSize = 50;
    renderedThread = state.threadId;
    const hiddenCount = Math.max(0, state.messages.length - windowSize);
    const messages = hiddenCount ? state.messages.slice(-windowSize) : state.messages;
    const hiddenIds = new Set(state.messages.slice(0, hiddenCount).map(({ id }) => id));
    let position = timeline.firstChild;
    const entries = [];
    if (hiddenCount) {
      entries.push(['loadEarlier', hiddenCount, (count, existing) => {
        const load = existing || button('', () => {
          const prevHeight = timeline.scrollHeight;
          const prevTop = timeline.scrollTop;
          windowSize += 80;
          renderTimeline();
          timeline.scrollTop = prevTop + (timeline.scrollHeight - prevHeight);
          updateJump();
          if (minimapItems.size) markCurrentTurn();
        }, 'mr-load-earlier');
        load.dataset.ui = 'loadEarlier';
        load.textContent = '加载更早消息（还有 ' + count + ' 条）';
        return load;
      }]);
    }
    const pendingIds = new Set(state.requests.map(({ id }) => id));
    const activities = new Map();
    const subagents = new Map();
    const unattachedSubagents = [];
    const renderedIds = new Set(messages.map(({ id }) => id));
    const latest = state.messages.findLast(({ role }) => role === 'assistant');
    for (const item of state.activities) {
      const { id, kind, title, detail, status } = item;
      if (kind === 'subagent') {
        const parent = item.message_id || item.messageId;
        if (renderedIds.has(parent)) {
          if (!subagents.has(parent)) subagents.set(parent, []);
          subagents.get(parent).push(item);
        } else if (!hiddenIds.has(parent)) unattachedSubagents.push(item);
        continue;
      }
      if (pendingIds.has(id) || (status === 'waiting' && ['question', 'approval'].includes(kind))
          || quietKinds.has(kind) || (!String(detail ?? '').trim() && /^(User message|Assistant message|Reasoning|Plan)$/i.test(title?.trim()))) continue;
      const parent = item.message_id || item.messageId || latest?.id;
      if (!activities.has(parent)) activities.set(parent, []);
      activities.get(parent).push(item);
    }
    const thread = selectedThread();
    const canEdit = !active(thread) && !state.switching && !turnBusy && !composerSending();
    const latestAssistant = canEdit && ['idle', 'failed', 'cancelled'].includes(thread?.status) ? latest : undefined;
    for (const message of messages) {
      let action;
      if (message.role === 'user') {
        if (editing?.id === message.id && !active(thread)) action = turnBusy ? 'saving' : 'editing';
        else if (canEdit) action = 'edit';
      } else if (message === latestAssistant) action = 'regenerate';
      entries.push(['message:' + message.id, message, messageCard, action, thread?.provider, activities.get(message.id) || emptyActivities]);
      for (const activity of subagents.get(message.id) || emptyActivities) {
        entries.push(['activity:' + activity.id, activity, activityCard]);
      }
    }
    for (const activity of unattachedSubagents) {
      entries.push(['activity:' + activity.id, activity, activityCard]);
    }
    const checklist = planItems(state.activities, latest?.plan_text);
    if (checklist.length) entries.push(['plan:' + state.threadId, JSON.stringify(checklist), planCard]);
    const lastTurn = state.messages.findLast(({ role }) => role === 'assistant' || role === 'user');
    const endsWithRunningGroup = lastTurn?.role === 'assistant' && lastTurn.status === 'streaming'
      && hasWorkGroup(lastTurn, activities.get(lastTurn.id) || emptyActivities);
    if (thread?.status === 'running' && !endsWithRunningGroup) {
      entries.push(['thinking:' + state.threadId, thread.provider || '', workingRow]);
    }
    timeline.toggleAttribute('data-empty', !entries.length);
    if (!entries.length) {
      const hasProject = Boolean(state.projectId);
      const ready = state.ready && !state.switching && !state.startupFailed;
      const canStart = ready && !state.threadId && emptyAction;
      const threadTitle = thread?.title?.trim() || '';
      const isPlaceholder = placeholderTitles.has(threadTitle.toLowerCase());
      const title = state.startupFailed ? 'Agent 服务不可用'
        : state.switching ? '正在载入会话…' : isPlaceholder ? 'MineRadio Studio' : threadTitle;
      const text = state.startupFailed || state.switching ? ''
        : !state.ready ? '正在连接 Agent…'
        : !state.threadId ? '新建会话开始工作' : isPlaceholder ? '听一首歌，开始今天的工作' : '发送消息开始对话';
      entries.push(['empty', [title, text, ready, Boolean(canStart), hasProject].join('\n'), () => {
        const empty = node('div', 'mr-empty');
        empty.append(node('strong', '', title));
        if (text) empty.append(node('span', '', text));
        if (canStart) {
          const action = button(hasProject ? '新建会话' : '添加项目文件夹', () => emptyAction(hasProject), 'mr-empty-action');
          action.prepend(svgIcon(hasProject ? 'squarePen' : 'folderPlus'));
          empty.append(action);
        }
        if (ready && emptyHints) {
          const hints = node('div', 'mr-empty-hints');
          for (const [shortcut, label, open] of emptyHints) {
            const hint = button(label, open, 'mr-btn');
            hint.prepend(node('kbd', '', shortcut));
            hints.append(hint);
          }
          empty.append(hints);
        }
        return empty;
      }]);
    }
    const keys = new Set(entries.map(([key]) => key));
    for (const [key, entry] of timelineItems) {
      if (keys.has(key)) continue;
      if (position === entry.element) position = position.nextSibling;
      entry.element.remove();
      timelineItems.delete(key);
    }
    for (const [key, item, render, action, provider, work = emptyActivities] of entries) {
      let entry = timelineItems.get(key);
      if (entry?.item !== item || entry.action !== action || entry.provider !== provider
          || entry.work.length !== work.length || entry.work.some((item, index) => item !== work[index])) {
        const element = render(item, entry?.element, action, work);
        if (entry && entry.element !== element) {
          if (position === entry.element) position = position.nextSibling;
          entry.element.remove();
        }
        entry = { item, element, action, provider, work };
        timelineItems.set(key, entry);
      }
      if (position === entry.element) position = position.nextSibling;
      else timeline.insertBefore(entry.element, position);
    }
    if (follow) timeline.scrollTop = timeline.scrollHeight;
    updateJump();
    renderMinimap(messages);
    for (const [id, item] of elapsed) if (!item.duration.isConnected) elapsed.delete(id);
    if (elapsed.size && !clock) {
      clock = setInterval(() => {
        for (const { started, duration } of elapsed.values()) {
          duration.textContent = formatElapsed(Math.floor(Math.max(0, Date.now() - started) / 1000));
        }
      }, 1000);
    } else if (!elapsed.size && clock) {
      clearInterval(clock);
      clock = undefined;
    }
    if (editing?.focus) {
      editing.focus = false;
      const field = timelineItems.get('message:' + editing.id)?.element.querySelector('textarea');
      field?.focus({ preventScroll: true });
      field?.setSelectionRange(field.value.length, field.value.length);
    }
  }

  return {
    render: renderTimeline,
    resetEditor: () => { editing = undefined; dismissCitation(); },
    dispose() {
      clearInterval(clock);
      intersection.disconnect();
      timelineSize.disconnect();
      timeline.removeEventListener('scroll', trackScroll);
      cancelAnimationFrame(minimapFrame);
      minimap.remove();
      dismissCitation();
      citeBar.remove();
      document.removeEventListener('selectionchange', scheduleCitation);
      document.removeEventListener('pointerdown', startSelection);
      document.removeEventListener('pointerup', endSelection);
      document.removeEventListener('pointercancel', endSelection);
      document.removeEventListener('keydown', dismissOnEscape);
      timeline.removeEventListener('scroll', dismissCitation);
      window.removeEventListener('resize', dismissCitation);
    },
  };
}
