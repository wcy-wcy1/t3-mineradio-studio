import { button, icon, node, svgIcon } from './icons.js';

export const scriptsMarkup = `
  <section class="mr-scripts mr-feature-glass" data-ui="scriptsDrawer" aria-label="项目脚本" hidden>
    <header class="mr-feature-header">
      <div class="mr-drawer-tabs" role="group" aria-label="底部抽屉视图">
        <button type="button" data-ui="scriptsModeTab" aria-pressed="true">项目脚本</button>
        <button type="button" data-ui="terminalModeTab" aria-pressed="false">交互终端</button>
      </div>
      <span class="mr-feature-spacer"></span>
      <button type="button" data-ui="scriptPreview" hidden>打开预览</button>
      <button type="button" data-ui="scriptStop" hidden>停止</button>
      <button type="button" data-ui="scriptClear" hidden>清空</button>
      <button class="mr-icon-button" type="button" data-ui="scriptsClose" title="关闭项目脚本" aria-label="关闭项目脚本">${icon('x')}</button>
    </header>
    <div class="mr-script-pane" data-ui="scriptPane">
    <div class="mr-script-list" data-ui="scriptList"></div>
    <form class="mr-script-form" data-ui="scriptForm" hidden>
      <input data-ui="scriptName" aria-label="名称" placeholder="名称" required>
      <input data-ui="scriptCommand" aria-label="命令" placeholder="命令" required>
      <input data-ui="scriptUrl" aria-label="可选预览地址" placeholder="可选预览地址 http://localhost:5173">
      <button class="mr-feature-primary" type="submit">保存</button>
    </form>
    <small class="mr-script-status" data-ui="scriptStatus" role="status" hidden></small>
    <pre class="mr-script-output" data-ui="scriptOutput" aria-label="脚本输出" tabindex="0" hidden></pre>
    </div>
    <section class="mr-terminal-pane" data-ui="terminalPane" aria-label="交互终端" hidden>
      <div class="mr-feature-header">
        <small data-ui="terminalStatus" role="status"></small>
        <span class="mr-feature-spacer"></span>
        <button type="button" data-ui="terminalClear">清空</button>
        <button type="button" data-ui="terminalCtrlC">中断 Ctrl+C</button>
        <button type="button" data-ui="terminalRestart">重启</button>
      </div>
      <pre class="mr-terminal-output" data-ui="terminalOutput" aria-label="终端输出" tabindex="0"></pre>
      <form class="mr-terminal-input-row" data-ui="terminalForm">
        <input data-ui="terminalInput" aria-label="终端命令" placeholder="输入命令并回车，例如 git status…" autocomplete="off" spellcheck="false">
        <button class="mr-feature-primary" type="submit">发送</button>
      </form>
    </section>
  </section>`;

export function mountScripts({ ui, state, agent, on, run, openPreview, beforeOpen, upsert }) {
  const runs = new Map();
  const selectedRuns = new Map();
  const clearedOutput = new Map();
  let context;
  let loadRevision = 0;
  let running = false;
  const terminalId = 'default';
  const terminalContext = () => state.threadId || state.projectId || '';
  const outputLimit = 128 * 1024;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const histories = new Map();
  let terminal;
  let historyIndex = 0;
  let historyDraft = '';
  let terminalMode = false;
  const terminalVisible = () => terminalMode && !ui.scriptsDrawer.hidden;

  function writeOutput(session, data, replace = false) {
    // Retain a partial control sequence when the PTY splits it across events.
    const controls = /(?:\x1b\[|\x9b)[0-?]*[ -/]*(?:[@-~]|($))|(?:\x1b[\]PX^_]|\x9d)[^\x07\x1b]*(?:\x07|\x1b\\|(\x1b?$))|\x1b[ -]*(?:[0-~]|($))|[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f]/g;
    let pending = '';
    const plain = ((replace ? '' : session.pending) + data).replace(controls, (match, ...parts) => {
      if (parts.slice(0, 3).includes('')) pending = match.slice(0, 4096);
      return '';
    });
    session.pending = pending;
    let output = (replace ? '' : session.output) + plain;
    if (output.length > outputLimit / 3) {
      const bytes = encoder.encode(output);
      if (bytes.length > outputLimit) {
        let start = bytes.length - outputLimit;
        while ((bytes[start] & 0xc0) === 0x80) start++;
        output = decoder.decode(bytes.subarray(start));
      }
    }
    session.output = output;
  }

  function renderTerminal() {
    const current = terminal?.threadId === terminalContext() ? terminal : null;
    const element = ui.terminalOutput;
    const follow = element.scrollHeight - element.scrollTop - element.clientHeight < 32;
    const output = current?.output || '';
    if (element.textContent !== output) element.textContent = output;
    if (follow) element.scrollTop = element.scrollHeight;
    ui.terminalStatus.textContent = current?.status || (terminalContext() ? '正在连接…' : '请先选择项目');
    ui.terminalInput.disabled = !current?.ready;
    ui.terminalForm.querySelector('button').disabled = !current?.ready;
    ui.terminalClear.disabled = !current?.ready;
    ui.terminalCtrlC.disabled = !current?.ready;
    ui.terminalRestart.disabled = !current || current.busy || !agent.terminalAttach || !agent.terminalClose;
  }

  function snapshotOutput(session, snapshot) {
    const chunks = snapshot?.history ?? snapshot?.buffer ?? snapshot?.output ?? snapshot?.data ?? snapshot?.scrollback ?? snapshot;
    const content = Array.isArray(chunks) ? chunks.map((chunk) => chunk?.text ?? chunk?.data ?? chunk).join('') : chunks;
    if (typeof content === 'string') writeOutput(session, content, true);
  }

  const measure = document.createElement('canvas').getContext('2d');
  function terminalSize() {
    const output = ui.terminalOutput;
    const style = getComputedStyle(output);
    measure.font = style.font;
    const width = output.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const height = output.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    return {
      cols: Math.max(20, Math.floor(width / measure.measureText('M').width) || 80),
      rows: Math.max(4, Math.floor(height / parseFloat(style.lineHeight)) || 12),
    };
  }

  async function attachTerminal(force = false) {
    const threadId = terminalContext();
    if (!threadId) {
      terminal = null;
      renderTerminal();
      return;
    }
    if (!force && terminal?.threadId === threadId) {
      renderTerminal();
      return;
    }
    const session = { threadId, output: '', pending: '', status: '正在连接…', revision: 0, busy: true };
    terminal = session;
    historyIndex = histories.get(threadId)?.length || 0;
    historyDraft = ui.terminalInput.value = '';
    renderTerminal();
    try {
      if (!agent.terminalAttach) throw new Error('当前后端不支持交互终端');
      session.size = terminalSize();
      const result = await agent.terminalAttach({ threadId, terminalId, ...session.size });
      if (result?.ok === false) throw new Error(result.unavailableReason || result.error || '终端连接失败');
      if (!session.revision) {
        snapshotOutput(session, result?.snapshot);
        session.ready = true;
        session.status = '已连接';
      }
    } catch (error) {
      session.ready = false;
      session.status = error.message;
    } finally {
      session.busy = false;
      if (session === terminal && terminalVisible()) renderTerminal();
    }
  }

  function applyTerminalEvent({ threadId, terminalId: id, event }) {
    const session = terminal;
    if (!session || threadId !== session.threadId || id !== terminalId || !event) return;
    session.revision++;
    if (event.type === 'snapshot') snapshotOutput(session, event.snapshot);
    if (event.type === 'output') writeOutput(session, event.data ?? '');
    if (event.type === 'cleared') writeOutput(session, '', true);
    if (event.type === 'snapshot' || event.type === 'output') {
      session.ready = true;
      session.status = '已连接';
    }
    if (event.type === 'exited' || event.type === 'error') {
      session.ready = false;
      session.status = event.type === 'exited' ? '终端已退出 · ' + (event.exitCode ?? '未知退出码') : event.message || '终端出错';
    }
    if (terminalVisible()) renderTerminal();
  }

  async function terminalAction(method, data = {}, requireReady = true) {
    const session = terminal;
    if (!session || session.threadId !== terminalContext() || (requireReady && !session.ready) || !agent[method]) return false;
    try {
      const result = await agent[method]({ threadId: session.threadId, terminalId, ...data });
      if (result?.ok === false) throw new Error(result.unavailableReason || result.error || '终端操作失败');
      return true;
    } catch (error) {
      session.status = error.message;
      if (session === terminal && terminalVisible()) renderTerminal();
      return false;
    }
  }

  function resizeTerminal() {
    if (!terminalVisible() || !terminal?.ready || terminal.threadId !== terminalContext()) return;
    const size = terminalSize();
    if (size.cols === terminal.size?.cols && size.rows === terminal.size?.rows) return;
    terminal.size = size;
    void terminalAction('terminalResize', size);
  }
  new ResizeObserver(resizeTerminal).observe(ui.terminalOutput);

  on(ui.terminalClear, 'click', async () => {
    const session = terminal;
    const revision = session?.revision;
    if (await terminalAction('terminalClear') && session === terminal && revision === session.revision) {
      writeOutput(session, '', true);
      renderTerminal();
    }
  });
  on(ui.terminalCtrlC, 'click', () => terminalAction('terminalWrite', { data: '\x03' }));
  on(ui.terminalRestart, 'click', async () => {
    const session = terminal;
    if (!session || session.busy) return;
    session.busy = true;
    renderTerminal();
    const closed = await terminalAction('terminalClose', {}, false);
    session.busy = false;
    if (session !== terminal || session.threadId !== terminalContext()) return;
    if (closed) await attachTerminal(true);
    else renderTerminal();
  });
  const submitTerminalCommand = run(async () => {
    const session = terminal;
    const input = ui.terminalInput;
    const value = input.value;
    if (!session?.ready || !value.trim()) return;
    const history = histories.get(session.threadId) || [];
    if (history.at(-1) !== value) history.push(value);
    if (history.length > 100) history.shift();
    histories.set(session.threadId, history);
    historyIndex = history.length;
    historyDraft = input.value = '';
    if (!await terminalAction('terminalWrite', { data: value + '\r\n' }) && session === terminal && !input.value) input.value = value;
  });
  ui.terminalForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void submitTerminalCommand();
  });
  ui.terminalInput.addEventListener('keydown', (event) => {
    if (event.isComposing || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const history = histories.get(terminalContext()) || [];
    if (!history.length) return;
    event.preventDefault();
    if (historyIndex === history.length) historyDraft = ui.terminalInput.value;
    historyIndex = Math.max(0, Math.min(history.length, historyIndex + (event.key === 'ArrowUp' ? -1 : 1)));
    ui.terminalInput.value = history[historyIndex] ?? historyDraft;
  });

  const selectedProject = () => state.projects.find(({ id }) => id === state.projectId);
  const scripts = () => {
    const project = selectedProject();
    if (Array.isArray(project?.scripts)) return project.scripts;
    if (typeof project?.scripts === 'string') {
      try { return JSON.parse(project.scripts) || []; } catch { return []; }
    }
    return [];
  };
  const chosen = () => runs.get(selectedRuns.get(state.projectId));
  const live = (item) => ['running', 'starting', 'stopping'].includes(item?.status);
  const outputOf = (item) => Array.isArray(item?.output) ? item.output.map((chunk) => chunk.text ?? chunk.data ?? chunk).join('') : item?.output || '';

  function showRun() {
    const item = chosen();
    const url = item?.previewUrl || scripts().find(({ id }) => id === item?.scriptId)?.previewUrl;
    const stopped = item?.exitCode != null ? '退出码 ' + item.exitCode : '';
    const status = { running: '运行中', starting: '正在启动…', stopping: '正在停止…',
      completed: '已完成', failed: '运行失败', stopped: '已停止', cancelled: '已停止' }[item?.status];
    ui.scriptStatus.textContent = [item?.name, status, stopped, item?.error].filter(Boolean).join(' · ');
    ui.scriptStatus.hidden = !ui.scriptStatus.textContent;
    ui.scriptPreview.hidden = terminalMode || !url;
    ui.scriptStop.hidden = terminalMode || !live(item);
    const fullOutput = outputOf(item);
    const clearedAt = clearedOutput.get(item?.id) || 0;
    if (item && fullOutput.length < clearedAt) clearedOutput.delete(item.id);
    const output = fullOutput.slice(clearedOutput.get(item?.id) || 0);
    const element = ui.scriptOutput;
    const follow = element.scrollHeight - element.scrollTop - element.clientHeight < 32;
    element.hidden = !item;
    if (element.textContent !== output) element.textContent = output;
    if (follow) element.scrollTop = element.scrollHeight;
    ui.scriptClear.hidden = terminalMode || !output;
  }
  function renderList() {
    const project = selectedProject();
    const controls = scripts().map((script) => {
      const control = button(script.name, run(async () => {
        if (running) return;
        const { projectId, threadId } = state;
        running = true;
        try {
          const result = await agent.runProjectScript({ projectId, scriptId: script.id, threadId: threadId || undefined });
          if (result?.ok === false) throw new Error(result.error);
          const item = result?.run || result;
          const id = item?.id || item?.runId;
          if (!id) throw new Error('无法启动项目脚本');
          runs.set(id, { ...item, name: script.name, previewUrl: script.previewUrl, scriptId: script.id,
            projectId, ...runs.get(id), id });
          selectedRuns.set(projectId, id);
          showRun();
        } finally {
          running = false;
        }
      }), 'mr-script-action');
      control.prepend(svgIcon('play'));
      control.title = script.command;
      return control;
    });
    const add = button('添加脚本', () => {
      ui.scriptForm.hidden = !ui.scriptForm.hidden;
      if (!ui.scriptForm.hidden) ui.scriptName.focus();
    }, 'mr-script-action');
    add.prepend(svgIcon('plus'));
    if (project) controls.push(add);
    else controls.push(node('small', 'mr-panel-note', '请先选择项目'));
    ui.scriptList.replaceChildren(...controls);
  }
  async function refreshScripts() {
    if (ui.scriptsDrawer.hidden) return;
    const projectId = state.projectId;
    if (context !== projectId) {
      ui.scriptForm.reset();
      ui.scriptForm.hidden = true;
      context = projectId;
    }
    renderList();
    showRun();
    if (!projectId) return;
    const revision = ++loadRevision;
    try {
      const result = await agent.listScriptRuns(projectId);
      if (revision !== loadRevision || projectId !== state.projectId || ui.scriptsDrawer.hidden) return;
      const list = Array.isArray(result) ? result : result?.runs || [];
      for (const item of list) {
        const id = item.id || item.runId;
        const prior = runs.get(id);
        const output = outputOf(prior).length > outputOf(item).length ? prior.output : item.output;
        runs.set(id, { ...prior, ...item, output, id, projectId });
      }
      if (!selectedRuns.has(projectId) && list.length) {
        const latest = list.find(live) || list[0];
        selectedRuns.set(projectId, latest.id || latest.runId);
      }
      showRun();
    } catch (error) {
      if (revision !== loadRevision || projectId !== state.projectId || ui.scriptsDrawer.hidden) return;
      ui.scriptStatus.hidden = false;
      ui.scriptStatus.textContent = error.message;
    }
  }
  function refresh({ threadOnly = false, backendChanged = false } = {}) {
    if (backendChanged) terminal = null;
    if (ui.scriptsDrawer.hidden) return;
    if (terminalMode) return attachTerminal();
    if (!threadOnly) return refreshScripts();
  }
  function selectMode(useTerminal) {
    terminalMode = useTerminal;
    ui.scriptsModeTab.setAttribute('aria-pressed', String(!useTerminal));
    ui.terminalModeTab.setAttribute('aria-pressed', String(useTerminal));
    ui.scriptPane.hidden = useTerminal;
    ui.terminalPane.hidden = !useTerminal;
    showRun();
  }
  async function setOpen(open) {
    if (open) await beforeOpen?.();
    ui.scriptsDrawer.hidden = !open;
    ui.scriptsSidebar.setAttribute('aria-expanded', String(open));
    if (open) return refresh();
    loadRevision++;
  }
  const toggle = async () => {
    if (!ui.scriptsDrawer.hidden) return setOpen(false);
    selectMode(false);
    return setOpen(true);
  };
  async function openTerminal() {
    selectMode(true);
    if (ui.scriptsDrawer.hidden) await setOpen(true);
    else await refresh();
    if (terminalVisible() && !ui.terminalInput.disabled) ui.terminalInput.focus();
  }
  const toggleTerminal = () => terminalVisible() ? setOpen(false) : openTerminal();
  on(ui.scriptsModeTab, 'click', () => { selectMode(false); return refresh(); });
  on(ui.terminalModeTab, 'click', openTerminal);
  on(ui.scriptsSidebar, 'click', toggle);
  on(ui.scriptsClose, 'click', () => setOpen(false));
  on(ui.scriptStop, 'click', async () => {
    const item = chosen();
    if (!live(item)) return;
    ui.scriptStop.disabled = true;
    try {
      const result = await agent.stopProjectScript({ runId: item.id });
      if (result?.ok === false) throw new Error(result.error);
    } finally {
      ui.scriptStop.disabled = false;
    }
  });
  on(ui.scriptClear, 'click', () => {
    const item = chosen();
    if (!item) return;
    clearedOutput.set(item.id, outputOf(item).length);
    showRun();
  });
  on(ui.scriptPreview, 'click', () => {
    const item = chosen();
    const url = item?.previewUrl || scripts().find(({ id }) => id === item?.scriptId)?.previewUrl;
    if (url) return openPreview(url);
  });
  ui.scriptForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void run(async () => {
      const projectId = state.projectId;
      const name = ui.scriptName.value.trim();
      const command = ui.scriptCommand.value.trim();
      const previewUrl = ui.scriptUrl.value.trim();
      if (!projectId || !name || !command) return;
      const submit = event.submitter;
      if (submit) submit.disabled = true;
      try {
        const next = [...scripts(), { id: crypto.randomUUID(), name, command, ...(previewUrl ? { previewUrl } : {}) }];
        const result = await agent.updateProjectScripts({ projectId, scripts: next });
        if (result?.ok === false) throw new Error(result.error);
        const project = state.projects.find(({ id }) => id === projectId);
        if (project) upsert(state.projects, { ...project, ...result });
        if (projectId === state.projectId) {
          ui.scriptForm.reset();
          ui.scriptForm.hidden = true;
          renderList();
        }
      } finally {
        if (submit) submit.disabled = false;
      }
    })();
  });

  function applyEvent(event) {
    if (event.type === 'terminal_event') return applyTerminalEvent(event);
    if (!event.type?.startsWith('script_')) return;
    const item = event.run || {};
    const id = event.runId || item.id || item.runId;
    if (!id) return;
    const prior = runs.get(id);
    const projectId = event.projectId || item.projectId || prior?.projectId;
    const next = { ...prior, ...item, id, projectId };
    const chunk = event.chunk ?? event.text ?? event.data;
    if (event.type === 'script_output' && typeof chunk === 'string' && item.output == null) next.output = outputOf(prior) + chunk;
    if (event.status) next.status = event.status;
    if (event.exitCode != null) next.exitCode = event.exitCode;
    if (event.error) next.error = event.error;
    runs.set(id, next);
    if (projectId && !selectedRuns.has(projectId)) selectedRuns.set(projectId, id);
    if (!ui.scriptsDrawer.hidden && id === chosen()?.id) showRun();
  }

  return { toggle, openTerminal, toggleTerminal, refresh, applyEvent };
}
