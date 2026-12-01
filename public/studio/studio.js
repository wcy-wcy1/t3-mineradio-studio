import { button, icon, node, svgIcon } from './modules/icons.js';
import { isSubagentThread, updatedTimestamp, sidebarMarkup, worktreeMarkup, mountSidebar } from './modules/sidebar.js';
import { timelineMarkup, mountTimeline } from './modules/timeline.js';
import { musicMarkup, beamMarkup, mountMusic, mountStage } from './modules/music-dock.js';
import { availableProviders, composerMarkup, mountComposer } from './modules/composer.js';
import { settingsMarkup, mountSettings } from './modules/settings-modal.js';
import { previewMarkup, mountPreview } from './modules/preview-panel.js';
import { diffMarkup, mountDiff } from './modules/diff-panel.js';
import { paletteMarkup, mountPalette } from './modules/command-palette.js';
import { scriptsMarkup, mountScripts } from './modules/scripts-drawer.js';
import { stageAuraMarkup, agentPillMarkup, mountStageAura } from './modules/stage-aura.js';

if (window.desktopWindow?.isDesktop && window.studioAgent && window.studioPreview) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountStudio, { once: true });
  else mountStudio();
}

function upsert(list, item) {
  if (!item?.id) return;
  const index = list.findIndex(({ id }) => id === item.id);
  if (index < 0) list.push(item);
  else list[index] = item;
}

function mountStudio() {
  const shell = document.getElementById('desktop-window-shell');
  if (!shell) return;
  const agent = window.studioAgent;
  const root = node('div');
  root.id = 'mr-studio-root';
  // Only built-in templates and icons are parsed here.
  root.innerHTML = `
      ${stageAuraMarkup}
      <header class="mr-header mr-topbar">
        <div class="mr-drag-zone" data-ui="dragZone" aria-hidden="true"></div>
        <div class="mr-header-controls">
          <button class="mr-icon-button" type="button" data-ui="sidebarToggle" title="切换侧栏 (B)" aria-label="切换侧栏" aria-controls="mr-studio-sidebar" aria-keyshortcuts="B">${icon('panelLeft')}</button>
          ${agentPillMarkup}
          <div class="mr-header-shortcuts">
            <button class="mr-icon-button" type="button" data-ui="mode" title="纯音乐舞台 (M)" aria-label="纯音乐舞台" aria-keyshortcuts="M">${icon('disc')}</button>
            <button class="mr-icon-button" type="button" data-ui="previewToggle" title="网页预览抽屉 (Ctrl+Shift+P)" aria-label="网页预览抽屉" aria-controls="mr-studio-preview" aria-expanded="false" aria-keyshortcuts="Control+Shift+P">${icon('panelRight')}</button>
            <button class="mr-icon-button" type="button" data-ui="diffToggle" title="代码 Diff 审阅" aria-label="代码 Diff 审阅" aria-expanded="false">${icon('fileDiff')}</button>
            <button class="mr-icon-button" type="button" data-ui="settingsToggle" title="模型与提供商设置 (Ctrl+,)" aria-label="模型与提供商设置" aria-expanded="false" aria-haspopup="dialog" aria-keyshortcuts="Control+,">${icon('settings')}</button>
          </div>
        </div>
        <div class="mr-breadcrumb">
          <button type="button" data-ui="breadcrumb" title="命令面板 (Ctrl+P)" aria-haspopup="dialog">Studio</button>
          <span class="mr-dot" data-ui="status" role="status" aria-label="空闲"></span>
          <div class="mr-open-in">
            <button class="mr-open-in-trigger" type="button" data-ui="openInToggle" title="在外部工具中打开项目" aria-label="打开方式" aria-haspopup="menu" aria-expanded="false" aria-controls="mr-open-in-menu" hidden>${icon('externalLink')}<span>打开</span>${icon('chevronDown')}</button>
            <div class="mr-open-in-menu mr-popover mr-glass" id="mr-open-in-menu" data-ui="openInMenu" role="menu" aria-label="外部打开方式" hidden></div>
          </div>
        </div>
      </header>
    <div class="mr-layout" data-ui="layout">
      ${sidebarMarkup}
      <main class="mr-main mr-stage" data-ui="main">
        ${timelineMarkup}
        ${scriptsMarkup}
        <section class="mr-dock mr-glass" data-ui="dock" aria-label="播放和会话控制">
          ${musicMarkup}
          ${composerMarkup}
          ${beamMarkup}
        </section>
      </main>
      ${previewMarkup}
      ${diffMarkup}
    </div>
    ${settingsMarkup}
    ${paletteMarkup}
    ${worktreeMarkup}
    <output class="mr-toast" data-ui="toast" role="status" hidden></output>`;
  const ui = Object.fromEntries([...root.querySelectorAll('[data-ui]')].map((element) => [element.dataset.ui, element]));
  shell.append(root);

  const state = {
    projects: [], threads: [], messages: [], activities: [], requests: [], queue: [],
    settings: {}, capabilities: {}, projectId: '', threadId: '', attachments: [], ready: false, switching: false,
    backendEngine: 'local', envBackendEngine: '', t3Status: null,
  };
  const queues = new Map();
  const selectedThread = () => state.threads.find(({ id }) => id === state.threadId);
  const active = (thread) => thread?.status === 'running' || thread?.status === 'waiting';
  let toastTimer;
  function report(error) {
    const message = error?.message || String(error);
    if (ui.settings.open) {
      ui.settingsFeedback.textContent = message;
      return;
    }
    ui.toast.textContent = message;
    ui.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { ui.toast.hidden = true; }, 6500);
  }
  const run = (action) => (...args) => Promise.resolve().then(() => action(...args)).catch(report);
  const on = (element, event, action) => element.addEventListener(event, run(action));
  function popover(content, trigger, open) {
    content.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
  }
  let openInTargets;
  function closeOpenIn(restoreFocus = false) {
    popover(ui.openInMenu, ui.openInToggle, false);
    if (restoreFocus) ui.openInToggle.focus();
  }
  on(ui.openInToggle, 'click', async () => {
    if (!ui.openInMenu.hidden) return closeOpenIn(true);
    popover(ui.openInMenu, ui.openInToggle, true);
    if (!openInTargets) {
      ui.openInMenu.replaceChildren(node('span', '', '正在读取…'));
      openInTargets = Promise.resolve().then(() => agent.listOpenInTargets()).then(result => {
        if (result?.ok === false) throw new Error(result.error || '无法读取外部工具');
        return Array.isArray(result) ? result : result?.targets || [];
      }).catch(error => {
        openInTargets = undefined;
        closeOpenIn();
        throw error;
      });
    }
    const targets = await openInTargets;
    if (ui.openInMenu.hidden) return;
    const items = targets.map(item => {
      const control = button('', run(async () => {
        closeOpenIn(true);
        const result = await agent.openProjectIn({
          projectId: state.projectId, threadId: state.threadId || undefined, target: item.id,
        });
        if (result?.ok === false) throw new Error(result.error || '无法打开项目');
      }), 'mr-open-in-item');
      control.append(svgIcon(item.id === 'explorer' ? 'folder' : 'externalLink'), node('span', '', item.label));
      control.dataset.target = item.id;
      control.setAttribute('role', 'menuitem');
      control.disabled = item.available === false;
      return control;
    });
    ui.openInMenu.replaceChildren(...(items.length ? items : [node('span', '', '没有可用的外部工具')]));
    ui.openInMenu.querySelector('button:enabled')?.focus();
  });
  document.addEventListener('pointerdown', ({ target }) => {
    if (!ui.openInMenu.hidden && !ui.openInMenu.contains(target) && !ui.openInToggle.contains(target)) closeOpenIn();
  });
  ui.openInMenu.addEventListener('focusout', ({ relatedTarget }) => {
    if (relatedTarget && !ui.openInMenu.contains(relatedTarget) && !ui.openInToggle.contains(relatedTarget)) closeOpenIn();
  });
  ui.openInMenu.addEventListener('keydown', (event) => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const items = [...ui.openInMenu.querySelectorAll('button:enabled')];
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (index + items.length + (event.key === 'ArrowDown' ? 1 : -1)) % items.length;
    items[next].focus();
  });
  const shared = { root, ui, shell, state, agent, selectedThread, active, run, on, report, update, selectThread, selectProject, upsert };
  const narrow = matchMedia('(max-width: 620px)');
  async function revealComposer() {
    if (!narrow.matches || !ui.main.inert) return;
    sidebar.setOpen(false);
    diff.close();
    await preview.close(false);
    syncPanels();
  }
  const insertContext = (text) => {
    composer.insertContext(text);
    if (ui.main.inert) void run(async () => { await revealComposer(); ui.prompt.focus(); })();
  };
  const preview = mountPreview({ ...shared, preview: window.studioPreview, beforeOpen: () => diff.close(), insertContext });
  const diff = mountDiff({ ...shared, closePreview: () => preview.close(false), insertContext });
  const scripts = mountScripts({ ...shared, openPreview: preview.openUrl, beforeOpen: revealComposer });
  const composer = mountComposer({
    ...shared, createThread, patchThread, popover, openFile: filePath => diff.openFile({ filePath }),
    actions: {
      preview: preview.toggle, fork: () => forkThread(), settings: () => settings.open(),
      compact: () => mutateThread(agent.compactThread), clear: () => mutateThread(agent.clearThread),
      diff: diff.toggle, scripts: scripts.toggle, worktree: () => sidebar.openWorktree(), palette: () => palette.toggle(),
    },
  });
  const settings = mountSettings({
    ...shared, refreshDelegateModels: composer.updateDelegateModels, scheduleBounds: syncPanels,
    onAppearanceChange: () => stageAura.sync(),
    beforeBackendChange: () => composer.flushDraft()?.catch(() => {}), onBackendChange: (refresh) => bootstrap(refresh),
  });
  const timeline = mountTimeline({
    ...shared, forkThread, composerSending: () => composer.sending, insertContext,
    openFile: diff.openFile, onReplyTo: composer.setReplyTo,
    emptyAction: (hasProject) => (hasProject ? ui.addThread : ui.addProject).click(),
    emptyHints: [
      ['/plan', '规划任务', () => composer.openSlash(true)],
      ['@', '引用文件', composer.openMention],
      ['M', '音乐舞台', () => setStage(true)],
    ],
  });
  const sidebar = mountSidebar({ ...shared, scheduleBounds: preview.scheduleBounds, createWorktreeThread });
  const music = mountMusic(shared);
  const setStage = mountStage({ ...shared, composer, settings, preview });
  new MutationObserver(() => {
    if (root.inert) closeOpenIn();
  }).observe(root, { attributes: true, attributeFilter: ['inert'] });
  const stageAura = mountStageAura({
    root, ui, on, openDisplay: () => settings.open(false),
    async revealTimeline(phase) {
      await revealComposer();
      if (phase === 'waiting') {
        ui.dock?.scrollIntoView({ block: 'end' });
        ui.prompt?.focus();
      } else {
        ui.jumpLatest?.click();
        ui.timeline.scrollTop = ui.timeline.scrollHeight;
      }
    },
  });
  function syncPanels() {
    const sidebarOpen = root.hasAttribute('data-sidebar');
    const previewOpen = root.hasAttribute('data-preview');
    const sidePanelOpen = previewOpen || root.hasAttribute('data-diff');
    ui.main.inert = narrow.matches && (sidebarOpen || sidePanelOpen);
    ui.previewDrawer.inert = !previewOpen || (narrow.matches && sidebarOpen);
    ui.diffDrawer.inert = narrow.matches && sidebarOpen;
    preview.scheduleBounds();
  }
  const panels = new MutationObserver((changes) => {
    if (narrow.matches && changes.some(({ attributeName }) =>
      attributeName !== 'data-sidebar' && root.hasAttribute(attributeName))) sidebar.setOpen(false);
    syncPanels();
  });
  panels.observe(root, { attributes: true, attributeFilter: ['data-sidebar', 'data-preview', 'data-diff'] });
  narrow.addEventListener('change', syncPanels);
  syncPanels();
  const palette = mountPalette({
    ...shared, scheduleBounds: preview.scheduleBounds,
    actions: () => [
      ['squarePen', '新建会话', startThread],
      ['gitBranch', '新建 Git Worktree 分支会话', sidebar.openWorktree],
      ['disc', '切换纯音乐舞台 (M)', () => setStage(true)],
      ['panelRight', '打开/关闭网页预览', preview.toggle],
      ['fileDiff', '打开/关闭代码 Diff 审阅', diff.toggle],
      ['terminal', '打开/关闭项目脚本', scripts.toggle],
      ['terminal', '打开交互终端 (Ctrl+`)', scripts.openTerminal],
      ['gitBranch', '打开 PR & Issue 面板', diff.openGitHub],
      ['settings', '打开设置', settings.open],
      ['settings', '沙盒与运行设置', () => settings.open('sandbox')],
      ['settings', '管理定时任务', () => settings.open('schedules')],
      ['folderPlus', '一键导入 Codex / 反重力 / ChatGPT 记录', () => settings.open('import')],
      ['rotateCcw', '压缩当前会话 (/compact)', () => mutateThread(agent.compactThread)],
      ['gitBranch', '分支当前会话 (/fork)', () => forkThread()],
    ].map(([glyph, label, action]) => ({ glyph, label, action })),
  });

  const sections = { sidebar, timeline, composer };
  const dirty = new Set();
  let renderFrame;
  function update(...names) {
    names.forEach((name) => dirty.add(name));
    if (renderFrame) return;
    renderFrame = requestAnimationFrame(() => {
      renderFrame = 0;
      for (const name of dirty) sections[name].render();
      dirty.clear();
    });
  }

  let selection = 0;
  let pendingSelection;
  function replaceTimeline(snapshot) {
    state.messages = snapshot.messages || [];
    state.latestThought = null;
    state.activities = snapshot.activities || [];
    state.requests = snapshot.pendingRequests || [];
    if (Array.isArray(snapshot.queue)) queues.set(state.threadId, snapshot.queue);
    state.queue = queues.get(state.threadId) || [];
  }
  function selectProject(projectId, backendChanged) {
    const [thread] = state.threads
      .filter((item) => item.project_id === projectId && !isSubagentThread(item) && !item.archived)
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || updatedTimestamp(b.updated_at) - updatedTimestamp(a.updated_at));
    return selectThread(thread?.id, projectId, backendChanged);
  }
  async function selectThread(id, projectId = state.projectId, backendChanged = false) {
    const revision = ++selection;
    const previousProject = state.projectId;
    const previousThread = state.threadId;
    pendingSelection = id ? [] : null;
    state.threadId = id || '';
    const thread = selectedThread();
    state.projectId = thread?.project_id || projectId;
    ui.openInToggle.hidden = !state.projectId || !agent.openProjectIn;
    if (previousProject !== state.projectId) closeOpenIn();
    composer.switchDraft(previousProject, thread, backendChanged);
    if (backendChanged || previousProject !== state.projectId || previousThread !== state.threadId) {
      void run(diff.refresh)();
      void run(scripts.refresh)({ threadOnly: !backendChanged && previousProject === state.projectId, backendChanged });
    }
    replaceTimeline({});
    state.switching = Boolean(id);
    syncAgentPhase(null, true);
    timeline.resetEditor();
    composer.closeMenus();
    update('sidebar', 'timeline', 'composer');
    if (!id) return;
    try {
      const snapshot = await agent.readThread(id);
      if (revision !== selection) return;
      upsert(state.threads, snapshot.thread);
      composer.restoreDraft(snapshot.thread);
      for (const child of snapshot.subagents || []) upsert(state.threads, child);
      replaceTimeline(snapshot);
      syncAgentPhase(null, true);
      for (const event of pendingSelection) applyThreadEvent(event);
    } catch (error) {
      if (revision === selection) throw error;
    } finally {
      if (revision === selection) {
        pendingSelection = null;
        state.switching = false;
        update('sidebar', 'timeline', 'composer');
      }
    }
  }
  function syncAgentPhase(event, reset = false) {
    const { type, activity } = event || {};
    const status = selectedThread()?.status;
    const pending = state.requests.length || (status === 'waiting' && type !== 'request_resolved');
    if (pending) return stageAura.setPhase('waiting');
    if (type === 'turn_completed') {
      const completed = event.status === 'completed';
      return stageAura.setPhase(completed ? 'done' : 'idle', false, completed);
    }
    if (!active(selectedThread())) {
      if (reset || !stageAura.isDone()) stageAura.setPhase('idle');
      return;
    }
    if (type === 'assistant_delta') return stageAura.setPhase('replying');
    if (type === 'reasoning_delta' || type === 'plan_delta') return stageAura.setPhase('thinking');
    const isInProgress = ({ status }) => ['running', 'inProgress', 'in_progress', 'streaming', 'pending'].includes(status);
    const nonToolKinds = new Set(['userMessage', 'agentMessage', 'reasoning', 'plan', 'approval', 'question', 'status']);
    const isTool = (item) => item && isInProgress(item) && !nonToolKinds.has(item.kind);
    const assistant = state.messages.findLast(({ role }) => role === 'assistant');
    const activeTool = isTool(activity) ? activity : state.activities.findLast(isTool);
    if (activeTool) return stageAura.setPhase('command', activeTool.kind !== 'commandExecution');
    if (assistant && isInProgress(assistant) && (assistant.content || assistant.text)) {
      return stageAura.setPhase('replying');
    }
    stageAura.setPhase('thinking');
  }
  function applyThreadEvent(event) {
    upsert(state.threads, event.thread);
    if (event.type === 'thread_reloaded') {
      timeline.resetEditor();
      replaceTimeline(event);
    }
    if (event.type === 'queue_updated') {
      state.queue = event.queue || [];
      queues.set(event.threadId, state.queue);
    }
    if (event.message) upsert(state.messages, event.message);
    if (event.type === 'reasoning_delta' || event.type === 'plan_delta') {
      state.latestThought = { id: event.messageId, type: event.type };
    }
    if (event.activity) upsert(state.activities, event.activity);
    if (['request_pending', 'request_created'].includes(event.type)) upsert(state.requests, event.request);
    if (event.type === 'thread_updated' && Array.isArray(event.pendingRequests)) state.requests = event.pendingRequests;
    if (event.type === 'request_resolved') state.requests = state.requests.filter(({ id }) => id !== event.requestId);
    if (event.thread || ['thread_reloaded', 'reasoning_delta', 'plan_delta', 'assistant_delta',
      'activity_upsert', 'request_pending', 'request_created', 'request_resolved', 'turn_completed'].includes(event.type)) {
      syncAgentPhase(event, event.type === 'thread_reloaded');
    }
  }
  let notificationThreadId;
  let bootstrapping;
  const unsubscribeTyping = agent.onTypingCadence?.((payload) => stageAura.onTyping(payload));
  const unsubscribeAgent = agent.onEvent((event) => {
    if (event.type === 'backend_changed' || event.type === 't3_connection_changed') {
      const sameBackend = state.backendEngine === event.backendEngine;
      const stillConnected = state.ready && state.t3Status?.connected && event.t3Status?.connected;
      if (event.type === 't3_connection_changed' && sameBackend && (stillConnected || !event.t3Status?.connected)) {
        state.t3Status = event.t3Status;
        if (!event.t3Status?.connected) settings.setCapabilities(state.capabilities);
      } else {
        void bootstrap(true);
      }
      return;
    }
    if (event.type === 'focus_thread') {
      if (state.ready) void run(selectThread)(event.threadId);
      else notificationThreadId = event.threadId;
      return;
    }
    scripts.applyEvent(event);
    if (event.type === 'scheduled_tasks_updated') settings.setScheduledTasks?.(event);
    if (Array.isArray(event.projects)) {
      state.projects = event.projects;
      update('sidebar', 'composer');
    } else if (event.project) {
      upsert(state.projects, event.project);
      update('sidebar', 'composer');
    }
    if (event.type === 'thread_deleted' && event.threadId) {
      state.threads = state.threads.filter(({ id }) => id !== event.threadId);
      update('sidebar', 'composer');
    }
    if (event.capabilities) settings.setCapabilities(event.capabilities);
    if (event.thread) {
      upsert(state.threads, event.thread);
      if (event.thread.unread && event.thread.id === state.threadId && document.hasFocus() && !root.inert) {
        void agent.updateThread(event.thread.id, { unread: false }).catch(() => {});
      }
      update('sidebar', 'composer');
    }
    if (event.type === 'queue_updated') queues.set(event.threadId, event.queue || []);
    if (event.threadId !== state.threadId) return;
    if (pendingSelection) pendingSelection.push(event);
    else applyThreadEvent(event);
    update('timeline', 'composer');
  });

  function bootstrap(refresh = false) {
    if (bootstrapping && !refresh) return bootstrapping;
    const pending = readBootstrap().finally(() => {
      if (bootstrapping === pending) bootstrapping = null;
    });
    bootstrapping = pending;
    return pending;
  }

  let bootstrapRevision = 0;
  async function readBootstrap() {
    const revision = ++bootstrapRevision;
    try {
      const result = await agent.bootstrap();
      if (revision !== bootstrapRevision) return;
      const backendEngine = result.backendEngine || 'local';
      const backendChanged = state.backendEngine !== backendEngine
        || Boolean(state.t3Status?.connected) !== Boolean(result.t3Status?.connected);
      state.backendEngine = backendEngine;
      state.envBackendEngine = result.envBackendEngine || '';
      state.t3Status = result.t3Status || null;
      state.projects = result.projects || [];
      state.threads = result.threads || [];
      state.settings = result.settings || {};
      if (backendChanged) queues.clear();
      for (const [id, queue] of Object.entries(result.queues || {})) {
        if (Array.isArray(queue)) queues.set(id, queue);
      }
      state.ready = true;
      state.startupFailed = false;
      settings.setCapabilities(result.capabilities || {});
      settings.applyAppearance();
      const threadId = notificationThreadId || state.threadId;
      notificationThreadId = null;
      if (state.threads.some(({ id, project_id }) => id === threadId && state.projects.some(project => project.id === project_id))) {
        await selectThread(threadId, state.projectId, backendChanged);
      } else {
        const project = state.projects.find(({ id }) => id === state.projectId) || state.projects[0];
        await selectProject(project?.id || '', backendChanged);
      }
    } catch (error) {
      if (revision !== bootstrapRevision) return;
      report(error);
      state.startupFailed = !state.ready;
      update('timeline');
    }
  }
  async function createThread() {
    if (!state.projectId) throw new Error('先添加项目文件夹');
    const choices = availableProviders(state);
    const preferred = state.settings.defaultProvider || 'codex';
    const provider = choices.some(([id]) => id === preferred) ? preferred : choices[0]?.[0] || preferred;
    const model = composer.modelOptions(provider)[0][0];
    const thread = await agent.createThread({ projectId: state.projectId, title: '新建会话', provider, ...(model ? { model } : {}) });
    upsert(state.threads, thread);
    await selectThread(thread.id);
    return thread.id;
  }
  async function createWorktreeThread(branchName, baseRef) {
    if (!state.projectId) throw new Error('先添加项目文件夹');
    const thread = selectedThread();
    const provider = thread?.provider || state.settings.defaultProvider || 'codex';
    const model = thread?.model || composer.modelOptions(provider)[0][0];
    const result = await agent.createWorktreeThread({
      projectId: state.projectId, title: branchName || '新建 Worktree 会话', branchName, baseRef,
      provider, model, reasoningEffort: composer.currentEffort(),
    });
    const created = result?.thread || result;
    if (result?.ok === false || !created?.id) throw new Error(result?.error || '无法创建 Worktree 会话');
    upsert(state.threads, created);
    await selectThread(created.id);
    await revealComposer();
  }
  async function patchThread(patch) {
    try {
      if (state.threadId) upsert(state.threads, await agent.updateThread(state.threadId, patch));
    } finally {
      update('composer', 'sidebar', 'timeline');
    }
  }
  async function forkThread(upToMessageId) {
    const threadId = state.threadId;
    if (!threadId || state.switching) return;
    const result = await agent.forkThread({ threadId, upToMessageId });
    const fork = result?.thread || result;
    if (!fork?.id) throw new Error(result?.error || '无法分支此会话');
    upsert(state.threads, fork);
    await selectThread(fork.id);
  }
  async function mutateThread(action) {
    const id = state.threadId;
    if (!id || state.switching) return;
    const result = await action(id);
    if (result?.ok === false) throw new Error(result.error);
    if (state.threadId === id) await selectThread(id);
  }

  async function startThread() {
    await createThread();
    await revealComposer();
    ui.prompt.focus();
  }
  on(ui.addThread, 'click', startThread);
  document.addEventListener('keydown', (event) => {
    if (event.isComposing || event.defaultPrevented) return;
    const typing = event.target.closest?.('input, textarea, select, [contenteditable="true"]');
    const stage = root.inert;
    let action;
    if (!stage && !ui.settings.open && !ui.worktreeDialog.open && event.ctrlKey && !event.altKey
        && ((!event.shiftKey && event.code === 'KeyP') || (event.shiftKey && event.code === 'KeyK'))) {
      action = palette.toggle;
    } else if (ui.palette.open || ui.worktreeDialog.open) {
      return;
    } else if (!stage && event.ctrlKey && !event.altKey && !event.shiftKey && event.code === 'Comma') {
      action = () => ui.settings.open ? settings.close() : settings.open();
    } else if (ui.settings.open) {
      return;
    } else if (!typing && !event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyM') {
      action = () => setStage(!stage);
    } else if (!stage && event.shiftKey && event.ctrlKey && event.code === 'KeyP') {
      action = preview.toggle;
    } else if (!stage && event.ctrlKey && !event.altKey && !event.shiftKey && event.code === 'KeyJ') {
      action = scripts.toggle;
    } else if (!stage && event.ctrlKey && !event.altKey && !event.shiftKey && event.code === 'Backquote') {
      action = scripts.toggleTerminal;
    } else if (!stage && !ui.main.inert && !typing && event.key === '/') {
      action = composer.openSlash;
    } else if (!stage && !ui.main.inert && !typing && (event.ctrlKey || event.metaKey) && event.code === 'KeyK') {
      action = () => ui.prompt.focus();
    } else if (!stage && !typing && event.code === 'KeyB' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      action = () => sidebar.setOpen(!root.hasAttribute('data-sidebar'));
    } else if (!stage && event.key === 'Escape' && !ui.openInMenu.hidden) {
      action = () => closeOpenIn(true);
    } else if (!stage && event.key === 'Escape'
        && (!ui.modelPicker.hidden || !ui.runtimeMenu.hidden || !ui.delegate.hidden || !ui.stash.hidden)) {
      action = composer.dismissMenus;
    } else if (!stage && narrow.matches && !typing && event.key === 'Escape') {
      if (root.hasAttribute('data-sidebar') && ui.threadSearchRow.hidden) action = () => sidebar.setOpen(false);
      else if (root.hasAttribute('data-diff')) action = () => diff.close(true);
      else if (preview.open) action = () => preview.close();
    }
    if (!action) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) void run(action)();
  }, true);
  const clearFocusedUnread = () => {
    const thread = selectedThread();
    if (thread?.unread && !root.inert) {
      void agent.updateThread(thread.id, { unread: false }).catch(() => {});
    }
  };
  window.addEventListener('focus', clearFocusedUnread);
  window.addEventListener('pagehide', () => {
    window.removeEventListener('focus', clearFocusedUnread);
    unsubscribeAgent();
    unsubscribeTyping?.();
    preview.dispose();
    music.dispose();
    stageAura.dispose();
    timeline.dispose();
    composer.flushDraft();
    composer.closeMenus();
    panels.disconnect();
    narrow.removeEventListener('change', syncPanels);
    cancelAnimationFrame(renderFrame);
  }, { once: true });
  settings.applyAppearance();
  update('sidebar', 'composer', 'timeline');
  void bootstrap();
}
