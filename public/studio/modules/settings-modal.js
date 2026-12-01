import { button, icon, node, options } from './icons.js';
import { availableProviders, isAllowedProvider } from './composer.js';

const localDefaultProviders = [['codex', 'Codex'], ['acp', 'Antigravity / ACP']];

export const settingsMarkup = `
      <dialog class="mr-modal-backdrop" data-ui="settings" aria-labelledby="mr-settings-title">
        <form class="mr-modal mr-glass" data-ui="settingsForm" autocomplete="off">
          <header class="mr-modal-header">
            <h2 id="mr-settings-title">Studio 设置</h2>
            <button class="mr-icon-button" type="button" data-ui="closeSettings" title="关闭设置" aria-label="关闭设置">${icon('x')}</button>
          </header>
          <div class="mr-modal-tabs" role="tablist" aria-label="设置类别" data-ui="settingsTabs">
            <button type="button" role="tab" id="mr-model-tab" aria-controls="mr-model-panel" data-ui="modelTab">模型与提供商</button>
            <button type="button" role="tab" id="mr-sandbox-tab" aria-controls="mr-sandbox-panel" data-ui="sandboxTab">沙盒与运行</button>
            <button type="button" role="tab" id="mr-display-tab" aria-controls="mr-display-panel" data-ui="displayTab">显示与可读性</button>
            <button type="button" role="tab" id="mr-schedules-tab" aria-controls="mr-schedules-panel" data-ui="schedulesTab">定时任务</button>
            <button type="button" role="tab" id="mr-import-tab" aria-controls="mr-import-panel" data-ui="importTab">导入记录</button>
          </div>
          <div class="mr-modal-body">
            <section role="tabpanel" id="mr-model-panel" aria-labelledby="mr-model-tab" data-ui="modelPanel">
              <section class="mr-settings-card">
                <header><h3 id="mr-backend-engine-title">会话后端引擎</h3><span class="mr-provider-status" data-ui="backendStatus" role="status"></span></header>
                <div class="mr-settings-fields">
                  <select class="mr-wide" data-ui="backendEngine" aria-labelledby="mr-backend-engine-title">
                    <option value="local">Studio 本地引擎（默认）</option>
                    <option value="t3-shared">T3 Code 兼容模式（共享工作台）</option>
                    <option value="t3-isolated">T3 Code 兼容模式（隔离实例）</option>
                  </select>
                </div>
              </section>
              <div class="mr-default-provider">
                <label>默认提供商<select data-ui="defaultProvider"></select></label>
                <button class="mr-btn" type="button" data-ui="refreshCapabilities">刷新探测状态</button>
              </div>
              <div class="mr-t3-providers" data-ui="t3ProvidersSection" hidden></div>
              <div class="mr-local-providers" data-ui="localProvidersSection">
              <section class="mr-settings-card">
                <header><h3>Codex（本机 CLI）</h3><span class="mr-provider-status" data-ui="codexStatus" role="status"></span></header>
                <div class="mr-settings-fields">
                  <label>Codex CLI 路径<input data-ui="codexPath" placeholder="codex" spellcheck="false"></label>
                  <label>额外模型 ID（逗号分隔，可选）<input data-ui="codexModels" spellcheck="false"></label>
                </div>
              </section>
              <section class="mr-settings-card">
                <header><h3>Antigravity / ACP</h3><span class="mr-provider-status" data-ui="acpStatus" role="status"></span></header>
                <div class="mr-settings-fields">
                  <label>ACP 命令<input data-ui="acpCommand" placeholder="agy" spellcheck="false"></label>
                  <label>自定义模型 ID（逗号分隔）<input data-ui="acpModels" spellcheck="false"></label>
                  <label class="mr-wide">ACP 参数（每行一个）<textarea data-ui="acpArgs" rows="2" spellcheck="false"></textarea><small>agy 默认自动附带 acp</small></label>
                </div>
                <div><button class="mr-btn" type="button" data-ui="acpLogin">Antigravity 登录</button></div>
              </section>
              <section class="mr-settings-card" hidden>
                <header><h3>自定义 OpenAI 兼容 API</h3><span class="mr-provider-status" data-ui="openaiStatus" role="status"></span></header>
                <small>支持 DeepSeek、OpenRouter、Gemini、Ollama 等</small>
                <div class="mr-settings-fields">
                  <label>API Base URL<input data-ui="baseUrl" placeholder="https://api.openai.com/v1" spellcheck="false"></label>
                  <label>API Key<input data-ui="apiKey" type="password" spellcheck="false"></label>
                  <label class="mr-wide">模型列表（每行一个模型 ID）<textarea data-ui="openaiModels" rows="3" spellcheck="false"></textarea></label>
                </div>
                <div><button class="mr-btn" type="button" data-ui="fetchModels">拉取模型列表</button></div>
              </section>
              </div>
            </section>
            <section role="tabpanel" id="mr-sandbox-panel" aria-labelledby="mr-sandbox-tab" data-ui="sandboxPanel" hidden>
              <p class="mr-panel-note" data-ui="sandboxSettingsNote" role="status"></p>
              <div class="mr-sandbox-cards" data-ui="sandboxFields"></div>
              <div><button class="mr-primary" type="button" data-ui="saveSandboxSettings">保存设置</button></div>
            </section>
            <section role="tabpanel" id="mr-display-panel" aria-labelledby="mr-display-tab" data-ui="displayPanel" hidden>
              <section class="mr-settings-card">
                <h3>一键视觉预设</h3>
                <div class="mr-actions" data-ui="appearancePresets">
                  <button class="mr-btn" type="button">护眼清晰（默认）</button>
                  <button class="mr-btn" type="button">暗夜微透</button>
                  <button class="mr-btn" type="button">极简通透</button>
                </div>
              </section>
              <section class="mr-settings-card mr-appearance-controls">
                <label><span>消息卡片底色深度 <output data-ui="messageOpacityValue"></output></span><input data-ui="messageOpacity" type="range" min=".35" max=".95" step=".01"></label>
                <label><span>对话区背景压暗 <output data-ui="dimValue"></output></span><input data-ui="dim" type="range" min="0" max=".92" step=".01"></label>
                <label><span>悬浮玻璃浓度 <output data-ui="glassValue"></output></span><input data-ui="glass" type="range" min=".16" max=".80" step=".01"></label>
                <label>融合模式背景歌词<select data-ui="lyrics"><option value="hidden">隐藏</option><option value="subtle">微弱（推荐）</option><option value="normal">标准</option></select></label>
                <label class="mr-cover-accent"><input type="checkbox" data-ui="accentFollowCover" checked>光束与高亮跟随封面色</label>
                <label class="mr-cover-accent"><input type="checkbox" data-ui="stageFollowsAgent" checked>舞台跟随 Agent</label>
                <label class="mr-cover-accent"><input type="checkbox" data-ui="stageFollowsTyping" checked>舞台跟随打字速度</label>
              </section>
            </section>
            <section role="tabpanel" id="mr-schedules-panel" aria-labelledby="mr-schedules-tab" data-ui="schedulesPanel" hidden>
              <small data-ui="scheduledTaskTimeZone"></small>
              <div class="mr-schedule-list" data-ui="scheduledTaskList" aria-busy="false"></div>
              <div class="mr-schedule-creator">
                <label>任务名称<input data-ui="scheduledTaskTitle"></label>
                <label>提示词<textarea rows="3" data-ui="scheduledTaskPrompt"></textarea></label>
                <div class="mr-schedule-fields">
                  <label>执行频率<select data-ui="scheduledTaskType">
                    <option value="interval">按间隔</option>
                    <option value="fixed_time">每日</option>
                    <option value="once">仅一次</option>
                  </select></label>
                  <label data-ui="scheduledTaskIntervalField">间隔（分钟）<input data-ui="scheduledTaskInterval" type="number" min="1" step="1" value="30"></label>
                  <label data-ui="scheduledTaskTimeField" hidden>每日时间<input data-ui="scheduledTaskTime" type="time" value="09:00"></label>
                  <label data-ui="scheduledTaskOnceField" hidden>执行时间（本地）<input data-ui="scheduledTaskOnce" type="datetime-local"></label>
                </div>
                <button class="mr-feature-primary" type="button" data-ui="createScheduledTask">创建定时任务</button>
              </div>
            </section>
            <section role="tabpanel" id="mr-import-panel" aria-labelledby="mr-import-tab" data-ui="importPanel" hidden>
              <section class="mr-settings-card" aria-labelledby="mr-import-agent-title">
                <h3 id="mr-import-agent-title">Codex 本机历史记录</h3>
                <div class="mr-import-actions">
                  <button class="mr-btn" type="button" data-ui="scanAgentHistory">扫描本机记录</button>
                  <button class="mr-feature-primary" type="button" data-ui="importAllAgentHistory">一键导入全部未导入</button>
                </div>
                <output class="mr-import-status" role="status" data-ui="agentHistoryStatus"></output>
                <ul class="mr-import-list" data-ui="agentHistoryList"></ul>
              </section>
              <section class="mr-settings-card" aria-labelledby="mr-import-acp-title">
                <h3 id="mr-import-acp-title">Antigravity（反重力）会话记录</h3>
                <div class="mr-import-actions">
                  <label>导入到项目<select data-ui="acpImportProject"></select></label>
                  <button class="mr-btn" type="button" data-ui="scanAcpHistory">扫描反重力记录</button>
                  <button class="mr-feature-primary" type="button" data-ui="importAllAcpHistory">一键导入全部</button>
                </div>
                <output class="mr-import-status" role="status" data-ui="acpHistoryStatus"></output>
                <ul class="mr-import-list" data-ui="acpHistoryList"></ul>
              </section>
              <section class="mr-settings-card" aria-labelledby="mr-import-chatgpt-title">
                <h3 id="mr-import-chatgpt-title">ChatGPT 导出记录（conversations.json）</h3>
                <p class="mr-import-note">从 ChatGPT 官网的「设置 → 数据控制 → 导出数据」获取 conversations.json，再选择文件将多轮对话导入本地历史库。</p>
                <div class="mr-import-actions">
                  <button class="mr-feature-primary" type="button" data-ui="importChatGptBtn">选择 conversations.json 导入</button>
                </div>
                <output class="mr-import-status" role="status" data-ui="chatGptImportStatus"></output>
              </section>
            </section>
          </div>
          <footer class="mr-modal-footer">
            <output data-ui="settingsFeedback" role="status"></output>
            <button class="mr-btn" type="button" data-ui="cancelSettings">取消</button>
            <button type="submit" class="mr-primary" data-ui="saveSettings">保存并应用</button>
          </footer>
        </form>
      </dialog>`;

const appearancePresets = [
  { backgroundDimness: .62, messageCardOpacity: .80, glassOpacity: .48, fusedLyricsMode: 'subtle' },
  { backgroundDimness: .45, messageCardOpacity: .66, glassOpacity: .38, fusedLyricsMode: 'subtle' },
  { backgroundDimness: .25, messageCardOpacity: .52, glassOpacity: .28, fusedLyricsMode: 'normal' },
];

const sandboxGroups = [
  ['默认运行权限', [
    ['defaultRuntimeMode', '新会话运行权限', [
      ['approval-required', '需审批'], ['auto-accept-edits', '自动编辑'],
      ['auto', '自动模式'], ['full-access', '完全权限'],
    ], 'full-access'],
  ]],
  ['本地引擎', [
    ['responseStreamingMode', '响应输出', [['paragraph', '流式输出'], ['turn', '整轮输出']], 'paragraph'],
  ]],
  ['Git Worktree', [
    ['branchNamePrefix', '自动生成分支名前缀', 'text', 'studio/'],
    ['newWorktreesStartFromOrigin', '新 Worktree 默认从 origin 起点创建', 'checkbox', false],
  ]],
];

function labeledControl(label, control) {
  const field = node('label', control.type === 'checkbox' ? 'mr-t3-check' : '');
  const text = node('span', '', label);
  if (control.type === 'checkbox') field.append(control, text);
  else field.append(text, control);
  return field;
}

function configureInput(type, value) {
  const input = node('input');
  input.type = type;
  if (type === 'checkbox') input.checked = Boolean(value);
  else input.value = value ?? '';
  input.spellcheck = false;
  return input;
}

function mountHistoryImport({ ui, state, agent, on, refresh, formatTime }) {
  let connected = false;
  let autoScanned = false;
  let busy = false;
  let candidates = [];
  let sessions = [];
  let acpProject = '';
  let acpInstance = '';
  const sourceNames = new Map([['codex', 'Codex'], ['claude', 'Claude'], ['claudeagent', 'Claude'], ['pi', 'Pi']]);
  const countMessage = (imported, skipped) => '已导入 ' + imported + '，跳过 ' + skipped;
  const requireSuccess = (result) => {
    if (!result?.ok || result.unavailableReason) {
      throw new Error(result?.unavailableReason || result?.error || '操作失败，请重试。');
    }
    return result;
  };

  function row(title, detail, badges, importAction, disabled) {
    const item = node('li', 'mr-import-row');
    const content = node('div', 'mr-import-details');
    content.append(node('strong', '', title));
    if (detail) content.append(node('small', 'mr-import-meta', detail));
    if (badges) content.append(badges);
    const control = node('button', 'mr-btn', '导入');
    control.type = 'button';
    control.disabled = disabled;
    control.setAttribute('aria-label', '导入 ' + title);
    on(control, 'click', importAction);
    item.append(content, control);
    return item;
  }

  function render() {
    const isConnected = state.backendEngine !== 'local' && Boolean(state.t3Status?.connected);
    if (isConnected !== connected) {
      connected = isConnected;
      autoScanned = false;
      candidates = [];
      sessions = [];
      ui.agentHistoryStatus.textContent = '';
      ui.acpHistoryStatus.textContent = '';
    }
    const projects = state.projects.map(({ id, name, cwd }) => [id, name || cwd || id]);
    options(ui.acpImportProject, projects.length ? projects : [['', '暂无项目']], ui.acpImportProject.value || state.projectId);
    const projectId = ui.acpImportProject.value;
    const instanceId = Object.entries(state.capabilities)
      .find(([id, capability]) => /^(antigravity|agy)$/i.test(capability.driver || id))?.[0] || 'antigravity';
    if (projectId !== acpProject || instanceId !== acpInstance) {
      acpProject = projectId;
      acpInstance = instanceId;
      sessions = [];
      ui.acpHistoryStatus.textContent = '';
    }
    const canScanAgent = connected && Boolean(agent.scanAgentSessions);
    const canImportAgent = connected && Boolean(agent.importAgentSession);
    const canScanAcp = connected && Boolean(projectId && agent.listAcpSessions);
    const canImportAcp = connected && Boolean(projectId && agent.importAcpSession);
    ui.scanAgentHistory.disabled = busy || !canScanAgent;
    ui.importAllAgentHistory.disabled = busy || !canImportAgent || !candidates.some(({ alreadyImported }) => !alreadyImported);
    ui.acpImportProject.disabled = busy || !connected || !projectId;
    ui.scanAcpHistory.disabled = busy || !canScanAcp;
    ui.importAllAcpHistory.disabled = busy || !canImportAcp || !sessions.length;
    ui.importChatGptBtn.disabled = busy || !agent.importChatGptFile;
    if (!canScanAgent) ui.agentHistoryStatus.textContent = connected ? '当前版本不支持扫描本机记录。' : '连接 T3 Server 后可扫描本机记录。';
    if (!canScanAcp) ui.acpHistoryStatus.textContent = !connected ? '连接 T3 Server 后可扫描反重力记录。'
      : !projectId ? '添加项目后即可扫描反重力记录。' : '当前版本不支持扫描反重力记录。';
    if (!agent.importChatGptFile) ui.chatGptImportStatus.textContent = '当前版本不支持导入 ChatGPT 记录。';
    ui.agentHistoryList.replaceChildren(...candidates.map((candidate) => {
      const badges = node('span', 'mr-import-badges');
      for (const source of candidate.sources || []) {
        badges.append(node('span', 'mr-import-badge', sourceNames.get(String(source).toLowerCase()) || source));
      }
      badges.append(node('span', 'mr-import-meta', (candidate.threadCount ?? 0) + ' 条会话'));
      const status = node('span', 'mr-import-badge', candidate.alreadyImported ? '已导入' : '未导入');
      status.toggleAttribute('data-imported', Boolean(candidate.alreadyImported));
      badges.append(status);
      return row(candidate.title || candidate.path, candidate.path, badges, () => importAgent([candidate]),
        busy || !canImportAgent || candidate.alreadyImported);
    }));
    ui.acpHistoryList.replaceChildren(...sessions.map((session) =>
      row(session.title || session.sessionId, formatTime(session.updatedAt), null, () => importAcp([session]), busy || !canImportAcp)));
  }

  async function perform(status, progress, action) {
    if (busy) return;
    busy = true;
    render();
    status.textContent = progress;
    try {
      status.textContent = await action();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      update();
    }
  }

  function scanAgent() {
    if (ui.scanAgentHistory.disabled) return;
    autoScanned = true;
    return perform(ui.agentHistoryStatus, '正在扫描本机记录…', async () => {
      const result = requireSuccess(await agent.scanAgentSessions());
      if (!connected) return '';
      candidates = result.candidates;
      const summary = candidates.length ? '找到 ' + candidates.length + ' 个项目的本机记录。' : '未找到本机历史记录。';
      return result.truncated ? summary + '已达到扫描上限。' : summary;
    });
  }

  function scanAcp() {
    if (ui.scanAcpHistory.disabled) return;
    const projectId = acpProject;
    const instanceId = acpInstance;
    return perform(ui.acpHistoryStatus, '正在扫描反重力记录…', async () => {
      const found = new Map();
      const cursors = new Set();
      let cursor;
      do {
        const result = requireSuccess(await agent.listAcpSessions({ projectId, instanceId, cursor }));
        if (!connected || acpProject !== projectId || acpInstance !== instanceId) return '';
        for (const session of result.sessions) found.set(session.sessionId, session);
        cursor = result.nextCursor;
        if (cursor && cursors.has(cursor)) throw new Error('反重力返回了重复的分页位置，请重新扫描。');
        cursors.add(cursor);
      } while (cursor);
      sessions = [...found.values()];
      return sessions.length ? '找到 ' + sessions.length + ' 条反重力会话。' : '未找到反重力会话。';
    });
  }

  async function importBatch(items, apply) {
    let imported = 0;
    let skipped = 0;
    let failures = 0;
    let lastError = '';
    for (const item of items) {
      if (!connected) break;
      try {
        const result = await apply(item);
        imported += result.importedCount;
        skipped += result.skippedCount;
      } catch (error) {
        failures++;
        lastError = error.message;
      }
    }
    if (imported || skipped || (connected && failures < items.length)) await refresh?.();
    if (!connected) return countMessage(imported, skipped) + '。T3 Server 已断开。';
    return countMessage(imported, skipped) + (failures ? '，失败 ' + failures + '。' + lastError : '。');
  }

  function importAgent(items) {
    return perform(ui.agentHistoryStatus, '正在导入本机记录…', () => importBatch(items, async (candidate) => {
      const { projectId, path, title } = candidate;
      const result = requireSuccess(await agent.importAgentSession({ projectId, path, title }));
      candidates = candidates.map((entry) => entry === candidate ? { ...entry, alreadyImported: true } : entry);
      return result;
    }));
  }

  function importAcp(items) {
    const projectId = acpProject;
    const instanceId = acpInstance;
    return perform(ui.acpHistoryStatus, '正在导入反重力会话…', () => importBatch(items, async ({ sessionId, title, updatedAt }) => {
      const result = requireSuccess(await agent.importAcpSession({ projectId, instanceId, sessionId, title, updatedAt }));
      if (acpProject === projectId && acpInstance === instanceId) sessions = sessions.filter((session) => session.sessionId !== sessionId);
      return { importedCount: result.imported ? 1 : 0, skippedCount: result.imported ? 0 : 1 };
    }));
  }

  on(ui.scanAgentHistory, 'click', scanAgent);
  on(ui.scanAcpHistory, 'click', scanAcp);
  on(ui.acpImportProject, 'change', render);
  on(ui.importAllAgentHistory, 'click', () => importAgent(candidates.filter(({ alreadyImported }) => !alreadyImported)));
  on(ui.importAllAcpHistory, 'click', () => importAcp(sessions));
  on(ui.importChatGptBtn, 'click', () => perform(ui.chatGptImportStatus, '正在准备导入 ChatGPT 记录…', async () => {
    const result = await agent.importChatGptFile({ projectId: state.projectId || undefined });
    if (!result || result.canceled) return '已取消选择文件。';
    requireSuccess(result);
    await refresh?.();
    const message = countMessage(result.importedCount, result.skippedCount) + '。';
    return result.target === 'local-archive'
      ? message + '记录已保存到本地历史库。切换到「本地内置引擎」即可查看。' : message;
  }));

  function update() {
    render();
    if (!ui.importPanel.hidden && !autoScanned && !ui.scanAgentHistory.disabled) void scanAgent();
  }
  return { update };
}

export function mountSettings({
  root, ui, state, agent, run, on, report, update, refreshDelegateModels, scheduleBounds, onAppearanceChange,
  beforeBackendChange, onBackendChange,
}) {
  options(ui.defaultProvider, localDefaultProviders, 'codex');
  const sliders = [
    ['messageCardOpacity', ui.messageOpacity, ui.messageOpacityValue, '--mr-msg-bg'],
    ['backgroundDimness', ui.dim, ui.dimValue, '--mr-mist'],
    ['glassOpacity', ui.glass, ui.glassValue, '--mr-glass'],
  ];
  const presetButtons = [...ui.appearancePresets.querySelectorAll('button')];
  const settingsTriggers = [ui.settingsToggle, ui.settingsSidebar, ui.settingsDock];
  let settingsSession = 0;
  let openaiModelLabels;
  let fetchingModels = false;
  let savingSettings = false;
  const settingsTabs = [
    [ui.modelTab, ui.modelPanel], [ui.sandboxTab, ui.sandboxPanel],
    [ui.displayTab, ui.displayPanel], [ui.schedulesTab, ui.schedulesPanel],
    [ui.importTab, ui.importPanel],
  ];
  const historyImport = mountHistoryImport({
    ui, state, agent, on, refresh: () => onBackendChange?.(true), formatTime: formatRunTime,
  });
  let t3SettingsData;
  let t3Request = 0;
  let savingT3 = false;
  let loadedT3Session = -1;
  const sandboxControls = new Map();
  for (const [heading, fields] of sandboxGroups) {
    const card = node('section', 'mr-settings-card');
    const grid = node('div', 'mr-sandbox-grid');
    for (const [key, label, fieldType, fallback] of fields) {
      const control = Array.isArray(fieldType) ? node('select') : configureInput(fieldType);
      control.dataset.ui = key;
      sandboxControls.set(key, { control, fallback, choices: Array.isArray(fieldType) ? fieldType : null });
      grid.append(labeledControl(label, control));
    }
    card.append(node('h3', '', heading), grid);
    ui.sandboxFields.append(card);
  }
  const taskActions = new Set();
  let scheduleRevision = 0;
  let schedulesAvailable = false;
  let creatingSchedule = false;

  function showScheduleFields() {
    const type = ui.scheduledTaskType.value;
    for (const [key, field, control] of [
      ['interval', ui.scheduledTaskIntervalField, ui.scheduledTaskInterval],
      ['fixed_time', ui.scheduledTaskTimeField, ui.scheduledTaskTime],
      ['once', ui.scheduledTaskOnceField, ui.scheduledTaskOnce],
    ]) field.hidden = control.disabled = type !== key;
  }
  function updateScheduleCreator() {
    ui.createScheduledTask.disabled = !schedulesAvailable || creatingSchedule || !agent.upsertScheduledTask;
    showScheduleFields();
  }
  on(ui.scheduledTaskType, 'change', showScheduleFields);
  updateScheduleCreator();

  function formatRunTime(value, timeZone) {
    if (value == null || !Number.isFinite(new Date(value).valueOf())) return '';
    const date = new Date(value);
    const format = { dateStyle: 'medium', timeStyle: 'short' };
    try {
      return new Intl.DateTimeFormat('zh-CN', { ...format, timeZone: timeZone || undefined }).format(date);
    } catch {
      return new Intl.DateTimeFormat('zh-CN', format).format(date);
    }
  }
  function renderScheduledTask(task, timeZone) {
    const card = node('article', 'mr-schedule-card');
    const { schedule = {}, id, enabled } = task;
    let summary = '未知频率';
    if (schedule.type === 'interval') summary = '每 ' + schedule.everyMs / 60000 + ' 分钟';
    if (schedule.type === 'fixed_time') summary = '每日 ' + schedule.timeOfDay;
    if (schedule.type === 'once') summary = '仅一次 · ' + formatRunTime(schedule.runAt, timeZone);
    const next = formatRunTime(task.nextRunAt, timeZone) || '未安排';
    const last = formatRunTime(task.lastRunAt, timeZone) || '暂无记录';
    const status = task.lastRunStatus || task.lastStatus || task.lastRun?.status;
    const actions = node('div', 'mr-feature-header');
    for (const [label, method, payload] of [
      ['立即运行', 'runScheduledTaskNow', { id }],
      [enabled ? '暂停' : '启用', 'setScheduledTaskEnabled', { id, enabled: !enabled }],
      ['删除', 'deleteScheduledTask', { id }],
    ]) {
      const control = button(label, run(async () => {
        if (taskActions.has(id)) return;
        taskActions.add(id);
        for (const sibling of actions.children) sibling.disabled = true;
        ui.settingsFeedback.textContent = '';
        try {
          const result = await agent[method](payload);
          if (result?.ok === false || result?.unavailableReason) {
            throw new Error(result.error || result.unavailableReason || '定时任务操作失败');
          }
        } finally {
          taskActions.delete(id);
          for (const sibling of actions.children) sibling.disabled = !agent[sibling.dataset.method];
        }
        await refreshScheduledTasks();
      }));
      control.dataset.method = method;
      control.disabled = !agent[method] || taskActions.has(id);
      actions.append(control);
    }
    card.append(node('strong', '', task.title), node('small', '', summary + (enabled ? ' · 已启用' : ' · 已暂停')),
      node('small', '', '下次 ' + next + ' · 上次 ' + last + (status ? ' · ' + status : '')), actions);
    return card;
  }
  function setScheduledTasks({ tasks = [], timeZone, unavailableReason, ok, error }) {
    scheduleRevision++;
    const reason = unavailableReason || (ok === false && (error || '无法读取定时任务'));
    schedulesAvailable = !reason;
    updateScheduleCreator();
    ui.scheduledTaskList.setAttribute('aria-busy', 'false');
    ui.scheduledTaskTimeZone.textContent = timeZone ? '调度时区 ' + timeZone : '';
    ui.scheduledTaskTimeZone.hidden = !timeZone;
    const content = !reason && tasks.length ? tasks.map((task) => renderScheduledTask(task, timeZone))
      : [node('p', 'mr-panel-note', reason || '暂无定时任务')];
    ui.scheduledTaskList.replaceChildren(...content);
  }
  async function refreshScheduledTasks() {
    const request = ++scheduleRevision;
    ui.scheduledTaskList.setAttribute('aria-busy', 'true');
    try {
      if (!agent.listScheduledTasks) throw new Error('当前后端不支持定时任务');
      const result = await agent.listScheduledTasks();
      if (request === scheduleRevision) setScheduledTasks(result);
    } catch (error) {
      if (request === scheduleRevision) setScheduledTasks({ ok: false, error: error.message });
    }
  }
  on(ui.createScheduledTask, 'click', async () => {
    if (creatingSchedule || !schedulesAvailable) return;
    const { projectId } = state;
    const title = ui.scheduledTaskTitle.value.trim();
    const prompt = ui.scheduledTaskPrompt.value.trim();
    if (!projectId) throw new Error('请先选择定时任务的项目');
    if (!title || !prompt) throw new Error('请填写任务名称和提示词');
    const type = ui.scheduledTaskType.value;
    let schedule;
    if (type === 'interval') {
      const minutes = ui.scheduledTaskInterval.valueAsNumber;
      if (!Number.isSafeInteger(minutes * 60000) || !Number.isInteger(minutes) || minutes < 1) {
        throw new Error('请输入大于零的整分钟间隔');
      }
      schedule = { type, everyMs: minutes * 60000 };
    } else if (type === 'fixed_time') {
      const timeOfDay = ui.scheduledTaskTime.value;
      if (!timeOfDay) throw new Error('请选择每日执行时间');
      schedule = { type, timeOfDay };
    } else {
      const date = new Date(ui.scheduledTaskOnce.value);
      if (!Number.isFinite(date.valueOf())) throw new Error('请选择执行日期和时间');
      schedule = { type, runAt: date.toISOString() };
    }
    const session = settingsSession;
    creatingSchedule = true;
    updateScheduleCreator();
    ui.settingsFeedback.textContent = '';
    try {
      const thread = state.threads.find(({ id }) => id === state.threadId);
      const candidates = [thread?.provider, state.settings.defaultProvider, ...Object.keys(state.capabilities)];
      const provider = candidates.find((key) => key && state.capabilities[key]?.models?.length);
      const model = provider === thread?.provider && thread?.model || state.capabilities[provider]?.models?.[0]?.id;
      const result = await agent.upsertScheduledTask({
        title, prompt, enabled: true, schedule, projectId, threadMode: 'new_thread',
        ...(provider ? { provider, model } : {}),
      });
      if (result?.ok === false || result?.unavailableReason) {
        throw new Error(result.error || result.unavailableReason || '无法创建定时任务');
      }
      if (session === settingsSession) {
        if (ui.scheduledTaskTitle.value.trim() === title) ui.scheduledTaskTitle.value = '';
        if (ui.scheduledTaskPrompt.value.trim() === prompt) ui.scheduledTaskPrompt.value = '';
        if (!ui.schedulesPanel.hidden) ui.settingsFeedback.textContent = '已创建定时任务';
      }
      await refreshScheduledTasks();
    } finally {
      creatingSchedule = false;
      updateScheduleCreator();
    }
  });
  function applyAppearance(settings = state.settings) {
    const defaults = appearancePresets[0];
    for (const [key, input, output, property] of sliders) {
      input.value = settings[key] ?? defaults[key];
      output.value = Math.round(Number(input.value) * 100) + '%';
      root.style.setProperty(property, input.value);
    }
    ui.lyrics.value = settings.fusedLyricsMode || defaults.fusedLyricsMode;
    if (!ui.lyrics.value) ui.lyrics.value = defaults.fusedLyricsMode;
    ui.accentFollowCover.checked = settings.accentFollowCover !== false;
    ui.stageFollowsAgent.checked = settings.stageFollowsAgent !== false;
    root.dataset.stageFollow = ui.stageFollowsAgent.checked ? 'on' : 'off';
    ui.stageFollowsTyping.checked = settings.stageFollowsTyping !== false;
    root.dataset.stageTyping = ui.stageFollowsTyping.checked ? 'on' : 'off';
    document.body.dataset.fusedLyrics = ui.lyrics.value;
    presetButtons.forEach((pill, index) => {
      const preset = appearancePresets[index];
      const selected = ui.lyrics.value === preset.fusedLyricsMode
        && sliders.every(([key, input]) => Number(input.value) === preset[key]);
      pill.setAttribute('aria-pressed', String(selected));
    });
    onAppearanceChange?.();
  }
  function appearanceDraft() {
    return {
      ...Object.fromEntries(sliders.map(([key, input]) => [key, Number(input.value)])),
      fusedLyricsMode: ui.lyrics.value,
      accentFollowCover: ui.accentFollowCover.checked,
      stageFollowsAgent: ui.stageFollowsAgent.checked,
      stageFollowsTyping: ui.stageFollowsTyping.checked,
    };
  }
  for (const [, input] of sliders) input.addEventListener('input', () => applyAppearance(appearanceDraft()));
  ui.lyrics.addEventListener('change', () => applyAppearance(appearanceDraft()));
  ui.stageFollowsAgent.addEventListener('change', () => applyAppearance(appearanceDraft()));
  ui.stageFollowsTyping.addEventListener('change', () => applyAppearance(appearanceDraft()));
  presetButtons.forEach((pill, index) => on(pill, 'click', () => applyAppearance({
    ...appearancePresets[index], accentFollowCover: ui.accentFollowCover.checked, stageFollowsAgent: ui.stageFollowsAgent.checked,
    stageFollowsTyping: ui.stageFollowsTyping.checked,
  })));

  function renderProviderStatus() {
    for (const provider of ['codex', 'acp', 'openai']) {
      const badge = ui[provider + 'Status'];
      const cap = state.capabilities[provider];
      const count = cap?.models?.length || 0;
      let label = '等待探测';
      if (cap?.available) {
        label = provider === 'openai' ? '已配置 · ' + count + ' 个模型' : '已连接';
        if (provider === 'codex') label += ' · ' + count + ' 个模型';
      } else if (provider === 'acp' && cap?.error) {
        if (/auth|login|sign.?in|登录/i.test(cap.error)) label = '需登录';
        else label = cap.command ? '连接失败' : '未找到';
      } else if (cap?.error) {
        label = provider === 'openai' ? '待配置' : '探测失败';
      }
      badge.textContent = label;
      badge.title = cap?.error || '';
      badge.toggleAttribute('data-connected', Boolean(cap?.available));
      if (cap?.error) badge.textContent += ' · ' + cap.error;
    }
  }
  function renderBackendStatus() {
    const { backendEngine, t3Status } = state;
    let label = '正在连接 T3 Server';
    if (backendEngine === 'local') label = 'Studio 本地运行';
    else if (t3Status?.connected) label = '已连接 T3 Server · ' + (t3Status.origin?.replace(/^https?:\/\//, '') || '');
    else if (t3Status?.error) label = t3Status.error;
    ui.backendStatus.textContent = label;
    ui.backendStatus.toggleAttribute('data-connected', Boolean(t3Status?.connected));
    ui.backendStatus.title = state.envBackendEngine ? '当前引擎由 T3MR_BACKEND_ENGINE 指定' : '';
  }
  function renderDefaultProviders(selected) {
    const choices = state.t3Status?.connected ? availableProviders(state) : localDefaultProviders;
    options(ui.defaultProvider, choices, selected || 'codex');
  }
  function renderT3Providers(list) {
    const previous = new Map([...ui.t3ProvidersSection.children].map((card) => [card.dataset.provider, card]));
    const cards = list.filter((p) => isAllowedProvider(p.instanceId, p)).map((provider) => {
      const { instanceId, enabled, installed, available, status, version, error, config } = provider;
      const previousCard = previous.get(instanceId);
      const card = node('section', 'mr-settings-card');
      card.dataset.provider = instanceId;
      const header = node('header');
      const ready = enabled && available;
      const statusText = !enabled ? '已禁用' : ready ? '已就绪' : installed ? '不可用' : '未安装';
      const badge = node('span', 'mr-provider-status', statusText + (version ? ' ' + version : ''));
      badge.toggleAttribute('data-connected', ready);
      badge.title = error || status || '';
      const toggle = configureInput('checkbox', enabled);
      on(toggle, 'change', async () => {
        const saved = await saveT3Settings({ providerInstances: { [instanceId]: { enabled: toggle.checked } } }, '已同步提供商状态');
        if (!saved) toggle.checked = enabled;
      });
      header.append(node('h3', '', provider.displayName || instanceId), badge, labeledControl('启用', toggle));
      card.append(header);

      const models = node('details');
      models.dataset.section = 'models';
      models.open = previousCard?.querySelector('[data-section="models"]')?.open ?? false;
      const grid = node('div', 'mr-t3-model-grid');
      for (const model of provider.allModels || []) {
        const checkbox = configureInput('checkbox', !model.hidden);
        checkbox.value = model.id;
        const label = labeledControl(model.label || model.id, checkbox);
        label.title = model.id;
        on(checkbox, 'change', async () => {
          const saved = await saveT3Settings({
            setModelsHidden: [{ provider: instanceId, model: model.id, hidden: !checkbox.checked }],
          }, '已同步模型显示设置');
          if (!saved) checkbox.checked = !model.hidden;
        });
        grid.append(label);
      }
      models.append(node('summary', '', '模型显示管理（隐藏/显示）'),
        grid.childElementCount ? grid : node('p', 'mr-panel-note', '暂无模型'));
      card.append(models);

      if (installed || (config && Object.keys(config).length)) {
        const details = node('details');
        details.dataset.section = 'config';
        details.open = previousCard?.querySelector('[data-section="config"]')?.open ?? false;
        const fields = node('div', 'mr-settings-fields');
        const configControls = [
          ['binaryPath', 'CLI 路径', configureInput('text', config?.binaryPath)],
          ['homePath', '配置目录', configureInput('text', config?.homePath)],
          ['launchArgs', '启动参数（每行一个）', node('textarea')],
        ];
        const launchArgs = configControls[2][2];
        launchArgs.rows = 2;
        launchArgs.spellcheck = false;
        launchArgs.value = (config?.launchArgs || []).join('\n');
        for (const [key, label, control] of configControls) {
          control.dataset.config = key;
          control.defaultValue = control.value;
          const previousInput = previousCard?.querySelector('[data-config="' + key + '"]');
          if (previousInput && previousInput.value !== previousInput.defaultValue) control.value = previousInput.value;
          const field = labeledControl(label, control);
          if (key === 'launchArgs') field.classList.add('mr-wide');
          fields.append(field);
        }
        const save = button('保存提供商配置', run(async () => {
          const updates = {};
          for (const [key, , control] of configControls) {
            if (control.value === control.defaultValue) continue;
            updates[key] = key === 'launchArgs' ? control.value.split(/\r?\n/).filter((arg) => arg.trim()) : control.value.trim();
          }
          if (Object.keys(updates).length) {
            await saveT3Settings({ providerInstances: { [instanceId]: { config: updates } } }, '已保存提供商配置', () => {
              for (const [, , control] of configControls) control.defaultValue = control.value;
            });
          }
        }), 'mr-btn');
        details.append(node('summary', '', '路径与启动参数'), fields, save);
        card.append(details);
      }
      return card;
    });
    ui.t3ProvidersSection.replaceChildren(...(cards.length ? cards : [node('p', 'mr-panel-note', 'T3 Server 暂无提供商')]));
  }
  function loadSandboxSettings() {
    for (const [key, { control, choices, fallback }] of sandboxControls) {
      const value = state.settings[key] ?? fallback;
      if (choices) options(control, choices, value);
      else if (control.type === 'checkbox') control.checked = Boolean(value);
      else control.value = value;
    }
    ui.sandboxSettingsNote.textContent = '设置保存在 Studio 本机，从新建会话起生效。';
  }
  function renderT3Settings() {
    const data = state.t3Status?.connected && t3SettingsData;
    ui.t3ProvidersSection.hidden = !data;
    ui.localProvidersSection.toggleAttribute('data-t3-connected', Boolean(data));
    if (data) renderT3Providers(data.providers);
    else ui.t3ProvidersSection.replaceChildren();
  }
  function acceptT3Settings(result) {
    if (!result?.ok || result.unavailableReason || !result.settings || !Array.isArray(result.providers)) {
      throw new Error(result?.unavailableReason || result?.error || '无法读取 T3 Server 设置');
    }
    t3SettingsData = result;
    setCapabilities(result.capabilities);
    renderT3Settings();
  }
  async function refreshT3Settings() {
    if (savingT3) return;
    const request = ++t3Request;
    if (!state.t3Status?.connected) {
      t3SettingsData = null;
      renderT3Settings();
      return;
    }
    try {
      if (!agent.getT3Settings) throw new Error('当前后端不支持 T3 Server 设置');
      const result = await agent.getT3Settings();
      if (request === t3Request && ui.settings.open && state.t3Status?.connected) acceptT3Settings(result);
    } catch (error) {
      if (request === t3Request && ui.settings.open) {
        loadedT3Session = -1;
        if (!ui.modelPanel.hidden) report(error);
      }
    }
  }
  async function saveT3Settings(patch, message, onSaved) {
    if (savingT3 || !t3SettingsData || !state.t3Status?.connected) return false;
    savingT3 = true;
    const request = ++t3Request;
    ui.t3ProvidersSection.inert = true;
    ui.settingsFeedback.textContent = '';
    try {
      const result = await agent.updateT3Settings(patch);
      if (request !== t3Request || !state.t3Status?.connected) return false;
      if (result?.ok && !result.unavailableReason) onSaved?.();
      acceptT3Settings(result);
      ui.settingsFeedback.textContent = message;
      return true;
    } catch (error) {
      if (request === t3Request) report(error);
      return false;
    } finally {
      savingT3 = false;
      ui.t3ProvidersSection.inert = false;
    }
  }
  on(ui.saveSandboxSettings, 'click', async () => {
    const patch = {};
    for (const [key, { control }] of sandboxControls) {
      patch[key] = control.type === 'checkbox' ? control.checked : control.value.trim();
    }
    ui.saveSandboxSettings.disabled = true;
    ui.sandboxSettingsNote.textContent = '';
    try {
      state.settings = await agent.updateSettings(patch);
      ui.sandboxSettingsNote.textContent = '已保存到 Studio 本机';
    } catch (error) {
      ui.sandboxSettingsNote.textContent = error.message;
    } finally {
      ui.saveSandboxSettings.disabled = false;
    }
  });
  function setCapabilities(next) {
    if (!next) return;
    state.capabilities = next;
    renderProviderStatus();
    renderDefaultProviders(ui.settings.open ? ui.defaultProvider.value : state.settings.defaultProvider);
    renderBackendStatus();
    if (ui.settings.open && !ui.importPanel.hidden) historyImport.update();
    if (!state.t3Status?.connected && t3SettingsData) {
      t3Request++;
      t3SettingsData = null;
      renderT3Settings();
    }
    if (!ui.delegate.hidden) refreshDelegateModels();
    update('composer');
  }
  function selectSettingsTab(index) {
    for (const [offset, [tab, panel]] of settingsTabs.entries()) {
      const selected = index === offset;
      panel.hidden = !selected;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    const [, panel] = settingsTabs[index];
    for (const trigger of settingsTriggers) trigger.setAttribute('aria-expanded', String(panel === ui.modelPanel));
    ui.displaySidebar.setAttribute('aria-expanded', String(panel === ui.displayPanel));
    ui.saveSettings.hidden = panel === ui.sandboxPanel || panel === ui.schedulesPanel || panel === ui.importPanel;
    ui.modelPanel.parentElement.scrollTop = 0;
    if (panel === ui.schedulesPanel) void refreshScheduledTasks();
    if (panel === ui.importPanel) historyImport.update();
    if (panel === ui.modelPanel && loadedT3Session !== settingsSession) {
      loadedT3Session = settingsSession;
      void refreshT3Settings();
    }
  }
  function openSettings(tab = true) {
    const index = ({ sandbox: 1, display: 2, schedules: 3, import: 4 })[tab === false ? 'display' : tab] || 0;
    if (ui.settings.open) {
      selectSettingsTab(index);
      settingsTabs[index][0].focus();
      return;
    }
    const settings = state.settings;
    settingsSession++;
    t3SettingsData = null;
    loadSandboxSettings();
    renderT3Settings();
    ui.codexPath.value = settings.codexPath || '';
    ui.codexModels.value = (settings.codexCustomModels || []).join(', ');
    ui.acpCommand.value = settings.acpCommand || '';
    ui.acpArgs.value = (settings.acpArgs || []).join('\n');
    ui.acpModels.value = (settings.acpCustomModels || []).join(', ');
    ui.baseUrl.value = settings.openai?.baseUrl || '';
    ui.apiKey.value = settings.openai?.apiKey || '';
    const models = settings.openai?.models || [];
    openaiModelLabels = new Map(models.map(({ id, label }) => [id, label]));
    ui.openaiModels.value = models.map(({ id }) => id).join('\n');
    ui.backendEngine.value = settings.backendEngine || state.backendEngine || 'local';
    if (!ui.backendEngine.value) ui.backendEngine.value = state.backendEngine;
    renderDefaultProviders(settings.defaultProvider);
    renderBackendStatus();
    ui.settingsFeedback.textContent = '';
    renderProviderStatus();
    applyAppearance();
    selectSettingsTab(index);
    ui.settings.showModal();
    settingsTabs[index][0].focus();
    scheduleBounds();
  }
  function closeSettings() {
    if (!ui.settings.open || savingSettings || savingT3) return;
    t3Request++;
    ui.settings.close();
    ui.apiKey.value = '';
    applyAppearance();
    for (const trigger of settingsTriggers) trigger.setAttribute('aria-expanded', 'false');
    ui.displaySidebar.setAttribute('aria-expanded', 'false');
    scheduleBounds();
  }
  for (const trigger of settingsTriggers) on(trigger, 'click', () => openSettings());
  on(ui.displaySidebar, 'click', () => openSettings(false));
  settingsTabs.forEach(([tab], index) => on(tab, 'click', () => selectSettingsTab(index)));
  ui.settingsTabs.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const current = settingsTabs.findIndex(([tab]) => tab === event.target);
    const count = settingsTabs.length;
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1
      : (current + count + (event.key === 'ArrowLeft' ? -1 : 1)) % count;
    selectSettingsTab(index);
    settingsTabs[index][0].focus();
  });
  on(ui.closeSettings, 'click', closeSettings);
  on(ui.cancelSettings, 'click', closeSettings);
  ui.settings.addEventListener('cancel', (event) => { event.preventDefault(); closeSettings(); });
  on(ui.settings, 'click', (event) => { if (event.target === ui.settings) closeSettings(); });

  function settingsAction(control, action) {
    on(control, 'click', async () => {
      if (control.disabled || savingSettings) return;
      const session = settingsSession;
      const current = () => ui.settings.open && session === settingsSession;
      control.disabled = true;
      ui.settingsFeedback.textContent = '';
      try {
        await action(current);
      } catch (error) {
        if (current()) report(error);
      } finally {
        control.disabled = false;
      }
    });
  }
  settingsAction(ui.refreshCapabilities, async (current) => {
    if (!state.t3Status?.connected && state.backendEngine !== 'local') await beforeBackendChange?.();
    setCapabilities(await agent.refreshCapabilities());
    if (current() && state.t3Status?.connected) await refreshT3Settings();
    if (current()) ui.settingsFeedback.textContent = '已刷新探测状态';
  });
  settingsAction(ui.acpLogin, async (current) => {
    await agent.launchAcpLogin();
    if (current()) ui.settingsFeedback.textContent = '已启动 Antigravity 登录，登录后请刷新探测状态';
  });
  const openaiConnection = () => ({ baseUrl: ui.baseUrl.value.trim(), apiKey: ui.apiKey.value.trim() });
  settingsAction(ui.fetchModels, async (current) => {
    const connection = openaiConnection();
    const draft = ui.openaiModels.value;
    fetchingModels = true;
    ui.saveSettings.disabled = true;
    try {
      const result = await agent.fetchOpenAiModels(connection);
      if (!current()) return;
      const latest = openaiConnection();
      if (latest.baseUrl !== connection.baseUrl || latest.apiKey !== connection.apiKey || ui.openaiModels.value !== draft) return;
      const models = Array.isArray(result) ? result : result.models;
      openaiModelLabels = new Map(models.map(({ id, label }) => [id, label]));
      ui.openaiModels.value = [...openaiModelLabels.keys()].join('\n');
      ui.settingsFeedback.textContent = '已拉取 ' + models.length + ' 个模型';
    } finally {
      fetchingModels = false;
      ui.saveSettings.disabled = false;
    }
  });
  const splitList = (value, separator) => [...new Set(value.split(separator).map((item) => item.trim()).filter(Boolean))];
  ui.settingsForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!state.ready || savingSettings || savingT3 || fetchingModels || ui.saveSettings.hidden) return;
    const patch = {
      codexPath: ui.codexPath.value.trim(),
      codexCustomModels: splitList(ui.codexModels.value, /[,，]/),
      acpCommand: ui.acpCommand.value.trim(),
      acpArgs: ui.acpArgs.value.split(/\r?\n/).filter((arg) => arg.trim()),
      acpCustomModels: splitList(ui.acpModels.value, /[,，]/),
      openai: {
        ...openaiConnection(),
        models: splitList(ui.openaiModels.value, /\r?\n/).map((id) => ({ id, label: openaiModelLabels.get(id) || id })),
      },
      defaultProvider: ui.defaultProvider.value,
      ...appearanceDraft(),
    };
    const backendChanged = ui.backendEngine.value !== (state.settings.backendEngine || state.backendEngine);
    if (backendChanged) patch.backendEngine = ui.backendEngine.value;
    savingSettings = true;
    ui.saveSettings.disabled = true;
    void run(async () => {
      try {
        if (backendChanged && !state.envBackendEngine) await beforeBackendChange?.();
        state.settings = await agent.updateSettings(patch);
      } finally {
        savingSettings = false;
        ui.saveSettings.disabled = false;
      }
      closeSettings();
      if (backendChanged) await onBackendChange?.();
      update('composer');
      if (!ui.delegate.hidden) refreshDelegateModels();
    })();
  });
  return { open: openSettings, close: closeSettings, applyAppearance, setCapabilities, renderBackendStatus, setScheduledTasks };
}
