import { button, icon, iconButton, node } from './icons.js';
import { safeExternalUrl } from './markdown.js';
import { highlightCode } from './highlight.js';

export const diffMarkup = `
  <aside class="mr-diff mr-feature-glass" data-ui="diffDrawer" aria-label="代码 Diff 审阅" hidden>
    <header class="mr-feature-header">
      <div class="mr-drawer-tabs" role="group" aria-label="右侧抽屉视图">
        <button type="button" data-ui="diffModeTab" aria-pressed="true">代码 Diff</button>
        <button type="button" data-ui="ghModeTab" aria-pressed="false">PR &amp; Issue</button>
        <button type="button" data-ui="fileModeTab" aria-pressed="false" hidden>文件预览</button>
      </div>
      <span class="mr-branch-tag" data-ui="diffBranch" hidden></span>
      <span class="mr-feature-spacer"></span>
      <button class="mr-icon-button" type="button" data-ui="diffRefresh" title="刷新 Diff" aria-label="刷新 Diff">${icon('refreshCw')}</button>
      <button class="mr-icon-button" type="button" data-ui="diffClose" title="关闭 Diff" aria-label="关闭 Diff">${icon('x')}</button>
    </header>
    <div class="mr-diff-body" data-ui="diffBody"></div>
    <section class="mr-file-pane" data-ui="filePane" aria-label="文件预览" hidden>
      <header class="mr-file-header">
        <strong data-ui="fileViewerPath"></strong>
        <small data-ui="fileViewerTruncated" hidden>仅显示部分内容</small>
        <div class="mr-actions" data-ui="fileViewerActions"></div>
      </header>
      <div class="mr-file-body" data-ui="fileViewerBody" tabindex="0" aria-label="文件内容"></div>
    </section>
    <footer class="mr-feature-header" data-ui="diffNotes" hidden>
      <small data-ui="diffCount"></small>
      <span class="mr-feature-spacer"></span>
      <button class="mr-feature-primary" type="button" data-ui="diffSend">汇总批注发回 Agent</button>
    </footer>
  </aside>`;

export function mountDiff({ root, ui, state, agent, on, run, closePreview, insertContext }) {
  const notesByContext = new Map();
  let contextKey = '';
  let revision = 0;
  let githubRevision = 0;
  let githubContext = '';
  let mode = 'diff';
  let fileRevision = 0;
  let fileContext;
  let gitBusy = false;
  let branch = '';
  let editor;
  const open = () => !ui.diffDrawer.hidden;
  const currentNotes = () => notesByContext.get(contextKey);
  const selectionKey = () => JSON.stringify([state.projectId, state.threadId]);
  const fileSelectionKey = () => JSON.stringify([state.backendEngine, state.projectId, state.threadId]);
  const errorText = (result) => result?.unavailableReason || result?.error;

  const githubPane = node('section', 'mr-gh-pane');
  githubPane.dataset.ui = 'ghPane';
  githubPane.hidden = true;
  githubPane.setAttribute('aria-label', 'PR & Issue');
  ui.diffDrawer.append(githubPane);

  const commitMessage = node('input');
  commitMessage.dataset.ui = 'gitCommitMsg';
  commitMessage.placeholder = '提交说明（可选）';
  commitMessage.setAttribute('aria-label', '提交说明');
  const gitActions = node('div', 'mr-feature-header mr-gh-actions');
  const gitStatus = node('small', 'mr-panel-note');
  gitStatus.setAttribute('role', 'status');
  gitStatus.hidden = true;
  const gitButtons = [
    ['提交', 'commit'], ['提交并推送', 'commit_push'], ['推送并建 PR', 'commit_push_pr'],
  ].map(([label, action]) => button(label, run(() => runGitAction(action))));
  gitActions.append(commitMessage, ...gitButtons);

  const filters = node('form', 'mr-feature-header mr-gh-filters');
  const stateFilter = node('select');
  stateFilter.setAttribute('aria-label', '状态筛选');
  for (const [value, label] of [['open', '未关闭'], ['all', '全部状态']]) {
    const option = node('option', '', label);
    option.value = value;
    stateFilter.append(option);
  }
  const query = node('input');
  query.type = 'search';
  query.placeholder = '搜索 PR 或 Issue';
  query.setAttribute('aria-label', query.placeholder);
  const reload = node('button', '', '刷新');
  reload.type = 'submit';
  filters.append(stateFilter, query, reload);
  filters.addEventListener('submit', (event) => {
    event.preventDefault();
    void run(refreshGitHub)();
  });
  on(stateFilter, 'change', refreshGitHub);
  on(query, 'search', refreshGitHub);
  const pullRequests = node('div', 'mr-gh-list');
  const issues = node('div', 'mr-gh-list');
  githubPane.append(gitActions, gitStatus, filters, node('h3', '', 'Pull Requests'), pullRequests,
    node('h3', '', 'Issues'), issues);

  function externalLink(value, label) {
    const href = safeExternalUrl(value);
    if (!href) return null;
    const link = node('a', 'mr-external-link', label);
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }

  function stateBadge(value) {
    return node('span', 'mr-gh-badge', value?.name || value || '未知状态');
  }

  function renderPullRequest(item) {
    const card = node('article', 'mr-gh-card');
    const heading = node('div', 'mr-feature-header');
    const title = '#' + item.number + ' ' + item.title;
    heading.append(externalLink(item.url || item.htmlUrl || item.html_url, title) || node('span', '', title), stateBadge(item.state));
    const branches = [item.headRefName || item.head?.ref || item.headBranch || item.branch,
      item.baseRefName || item.base?.ref || item.baseBranch].filter(Boolean);
    card.append(heading);
    if (branches.length) card.append(node('small', '', branches.join(' → ')));
    return card;
  }

  function renderIssue(item, projectId) {
    const card = node('details', 'mr-gh-card');
    const summary = node('summary');
    const badge = stateBadge(item.state);
    const key = item.displayKey || item.key || '#' + item.number;
    summary.append(node('span', '', key + ' ' + item.title), badge);
    const labels = (item.labels || []).map((label) => typeof label === 'string' ? label : label.name).filter(Boolean);
    if (labels.length) summary.append(node('small', '', labels.join(' · ')));
    const detail = node('div', 'mr-gh-detail');
    card.append(summary, detail);
    const { tracker, host, scope } = item;
    const ref = item.ref || { projectId: item.projectId || projectId, tracker, host, scope, key: item.key };
    const current = () => open() && mode === 'github' && state.projectId === projectId && card.isConnected;
    let loaded = false;
    let busy = false;
    let draft = '';

    async function load(force = false) {
      if (busy || (loaded && !force)) return;
      busy = true;
      detail.replaceChildren(node('small', 'mr-panel-note', '正在读取 Issue…'));
      try {
        if (!agent.readIssue) throw new Error('当前后端不支持 Issue 详情');
        const result = await agent.readIssue(ref);
        if (result?.ok === false || errorText(result)) throw new Error(errorText(result) || '无法读取 Issue');
        if (!current()) return;
        const issue = result?.issue || result;
        if (!issue) throw new Error('无法读取 Issue');
        const issueState = issue.state || item.state;
        badge.textContent = issueState?.name || issueState || '未知状态';
        const body = node('p', 'mr-gh-body', issue.body || '暂无描述');
        const link = externalLink(issue.url || item.url, '在浏览器中打开');
        const comments = (issue.comments || []).map((comment) => {
          const author = comment.author?.login || comment.author?.name || comment.author || '';
          const entry = node('div', 'mr-gh-comment');
          if (typeof author === 'string' && author) entry.append(node('small', '', author));
          entry.append(node('p', 'mr-gh-body', comment.body ?? comment.text ?? ''));
          return entry;
        });
        const form = node('form', 'mr-gh-detail');
        const comment = node('textarea');
        comment.rows = 2;
        comment.placeholder = '添加评论…';
        comment.setAttribute('aria-label', '评论');
        comment.value = draft;
        const actions = node('div', 'mr-feature-header');
        const send = node('button', 'mr-feature-primary', '发表评论');
        send.type = 'submit';
        const canComment = Boolean(agent.commentOnIssue) && issue.writable !== false && issue.viewerPermissions?.comment !== false;
        send.disabled = !canComment;
        const status = node('small', 'mr-panel-note');
        status.setAttribute('role', 'status');
        const isOpen = String(issueState?.category || issueState).toLowerCase() === 'open';
        const targetState = isOpen ? 'closed' : 'open';
        const transition = issue.states?.find((value) =>
          String(value?.category || value?.name || value).toLowerCase() === targetState);
        const canSetState = Boolean(agent.setIssueState) && issue.writable !== false
          && issue.viewerPermissions?.setState !== false && (!issue.states || Boolean(transition));
        const toggleState = button(isOpen ? '关闭 Issue' : '重新打开', run(() => mutate('setIssueState', {
          state: transition?.name ?? transition ?? targetState,
        })));
        toggleState.disabled = !canSetState;

        async function mutate(method, payload) {
          if (busy || !current() || !agent[method]) return;
          busy = true;
          draft = comment.value;
          send.disabled = toggleState.disabled = true;
          status.textContent = '';
          try {
            const result = await agent[method]({ ...ref, ...payload });
            if (result?.ok === false || errorText(result)) throw new Error(errorText(result) || 'Issue 操作失败');
            if (method === 'commentOnIssue') draft = '';
            busy = false;
            if (current()) await load(true);
          } catch (error) {
            status.textContent = error.message;
          } finally {
            busy = false;
            send.disabled = !canComment;
            toggleState.disabled = !canSetState;
          }
        }

        form.addEventListener('submit', (event) => {
          event.preventDefault();
          const body = comment.value.trim();
          if (body && canComment) void run(mutate)('commentOnIssue', { body });
        });
        actions.append(send, toggleState);
        form.append(comment, actions, status);
        detail.replaceChildren(body, ...(link ? [link] : []), ...comments, form);
        loaded = true;
      } catch (error) {
        loaded = false;
        if (current()) detail.replaceChildren(node('small', 'mr-panel-note', error.message),
          button('重试', run(() => load(true))));
      } finally {
        busy = false;
      }
    }
    on(card, 'toggle', () => { if (card.open) return load(); });
    return card;
  }

  function updateGitActions() {
    const enabled = state.projectId && agent.runGitAction && !gitBusy;
    for (const control of gitButtons) control.disabled = !enabled;
    commitMessage.disabled = !enabled;
  }

  async function refreshGitHub() {
    const request = ++githubRevision;
    const { projectId } = state;
    const params = { projectId, state: stateFilter.value, query: query.value.trim() };
    const context = selectionKey();
    if (githubContext !== context) {
      githubContext = context;
      gitStatus.hidden = true;
      commitMessage.value = '';
    }
    updateGitActions();
    const note = (list, value) => list.replaceChildren(node('p', 'mr-panel-note', value));
    const load = async (method, list, property, render, empty) => {
      note(list, projectId ? '正在读取…' : '请先选择项目');
      if (!projectId) return;
      try {
        if (!agent[method]) throw new Error('当前后端不支持此列表');
        const result = await agent[method](params);
        if (request !== githubRevision) return;
        if (result?.ok === false || errorText(result)) throw new Error(errorText(result) || '无法读取列表');
        const items = result?.[property] || [];
        if (items.length) list.replaceChildren(...items.map(render));
        else note(list, empty);
      } catch (error) {
        if (request === githubRevision) note(list, error.message);
      }
    };
    await Promise.all([
      load('listPullRequests', pullRequests, 'pullRequests', renderPullRequest, '没有匹配的 Pull Request'),
      load('listIssues', issues, 'issues', (item) => renderIssue(item, projectId), '没有匹配的 Issue'),
    ]);
  }

  async function runGitAction(action) {
    const { projectId, threadId } = state;
    if (!projectId || gitBusy || !agent.runGitAction) return;
    gitBusy = true;
    updateGitActions();
    gitStatus.hidden = false;
    gitStatus.textContent = '正在执行 Git 操作…';
    const context = selectionKey();
    const message = commitMessage.value.trim();
    try {
      const result = await agent.runGitAction({ projectId, threadId: threadId || undefined, action, commitMessage: message });
      if (result?.ok === false || errorText(result)) throw new Error(errorText(result) || 'Git 操作失败');
      if (context !== selectionKey()) return;
      const link = externalLink(result?.pr?.url || result?.pullRequest?.url || result?.prUrl, '打开 Pull Request');
      gitStatus.replaceChildren(result?.toast?.title || 'Git 操作已完成', ...(link ? [' · ', link] : []));
      commitMessage.value = '';
      contextKey = '';
      if (open() && mode === 'github') await refreshGitHub();
    } catch (error) {
      if (context === selectionKey()) gitStatus.textContent = error.message;
    } finally {
      gitBusy = false;
      updateGitActions();
    }
  }

  function renderNotes() {
    const count = currentNotes()?.size || 0;
    ui.diffNotes.hidden = mode !== 'diff' || !count;
    ui.diffCount.textContent = '已批注 ' + count + ' 处';
  }
  function closeEditor() {
    editor?.remove();
    editor = undefined;
  }
  function editLine(row, toggle, path, location, code) {
    const key = JSON.stringify([path, location]);
    const notes = currentNotes() || new Map();
    const existing = notes.get(key);
    closeEditor();
    const form = node('form', 'mr-diff-editor');
    const label = node('label', '', path + ':' + location);
    const field = node('textarea');
    field.rows = 2;
    field.placeholder = '批注…';
    field.value = existing?.text || '';
    label.append(field);
    const actions = node('div', 'mr-feature-header');
    const save = node('button', 'mr-feature-primary', '保存批注');
    save.type = 'submit';
    const finish = () => { closeEditor(); toggle.focus(); };
    const discard = () => {
      notes.delete(key);
      toggle.toggleAttribute('data-noted', false);
      toggle.setAttribute('aria-label', '添加批注');
      renderNotes();
      finish();
    };
    if (existing) actions.append(button('删除批注', discard));
    actions.append(button('取消', finish), save);
    form.append(label, actions);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const text = field.value.trim();
      if (!text) return;
      notes.set(key, { path, location, code, text });
      notesByContext.set(contextKey, notes);
      toggle.toggleAttribute('data-noted', true);
      toggle.setAttribute('aria-label', '编辑批注');
      renderNotes();
      finish();
    });
    row.after(form);
    editor = form;
    field.focus();
  }

  function renderFile(file) {
    const section = node('details', 'mr-diff-file');
    const path = file.path || file.relPath || file.file || '未知文件';
    const summary = node('summary');
    const totals = node('span', 'mr-diff-totals');
    totals.append(node('span', 'mr-diff-add', '+' + (file.additions ?? file.added ?? 0)),
      node('span', 'mr-diff-del', '−' + (file.deletions ?? file.deleted ?? 0)));
    const name = node('span', 'mr-diff-path', path);
    name.title = path;
    summary.append(name, totals);
    section.append(summary);
    const lines = node('div', 'mr-diff-lines');
    const patch = file.patch ?? file.diff ?? '';
    let before = 0;
    let after = 0;
    let inHunk = false;
    for (const [index, code] of patch.replace(/\r?\n$/, '').split(/\r?\n/).entries()) {
      if (!patch) break;
      const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(code);
      if (header) {
        before = Number(header[1]);
        after = Number(header[2]);
        inHunk = true;
      }
      const prefix = code[0];
      const kind = header ? 'hunk' : !inHunk ? 'meta' : prefix === '+' ? 'add' : prefix === '-' ? 'del' : 'context';
      const beforeLine = inHunk && !header && (prefix === ' ' || prefix === '-') ? before++ : '';
      const afterLine = inHunk && !header && (prefix === ' ' || prefix === '+') ? after++ : '';
      const location = afterLine || (beforeLine ? beforeLine + ' (旧)' : 'Diff ' + (index + 1));
      const row = node('div', 'mr-diff-line mr-diff-' + kind);
      const key = JSON.stringify([path, location]);
      const noted = currentNotes()?.has(key);
      const annotate = iconButton('plus', noted ? '编辑批注' : '添加批注', () => editLine(row, annotate, path, location, code));
      annotate.toggleAttribute('data-noted', Boolean(noted));
      row.append(annotate, node('span', 'mr-diff-num', beforeLine), node('span', 'mr-diff-num', afterLine), node('code', '', code));
      lines.append(row);
    }
    if (!patch) lines.append(node('p', 'mr-panel-note', '此文件没有可显示的文本 Diff'));
    section.append(lines);
    return section;
  }

  async function refreshDiff() {
    if (!open()) return;
    const request = ++revision;
    const { projectId, threadId } = state;
    contextKey = selectionKey();
    closeEditor();
    renderNotes();
    branch = '';
    ui.diffBranch.hidden = true;
    ui.diffBody.replaceChildren(node('p', 'mr-panel-note', projectId ? '正在读取 Git Diff…' : '请先选择项目'));
    if (!projectId) return;
    try {
      const result = await agent.getGitDiff({ projectId, threadId: threadId || undefined });
      if (request !== revision) return;
      if (result?.ok === false) throw new Error(result.error || '无法读取 Git Diff');
      branch = result?.branch || '';
      ui.diffBranch.textContent = branch;
      ui.diffBranch.hidden = mode !== 'diff' || !branch;
      const files = result?.files || [];
      ui.diffBody.replaceChildren(...files.map(renderFile));
      if (files.length) ui.diffBody.firstElementChild.open = true;
      else ui.diffBody.append(node('p', 'mr-panel-note', result?.isRepo === false ? '此项目没有 Git 仓库' : '没有待审阅的改动'));
    } catch (error) {
      if (request === revision) ui.diffBody.replaceChildren(node('p', 'mr-panel-note', error.message));
    }
  }
  function refresh() {
    if (fileContext && fileContext !== fileSelectionKey()) {
      clearFile();
      if (mode === 'file') selectMode('diff');
    }
    if (!open()) return;
    if (mode === 'file') return;
    if (mode === 'diff') return refreshDiff();
    contextKey = '';
    return refreshGitHub();
  }
  function selectMode(next) {
    mode = next;
    if (mode !== 'github') githubRevision++;
    for (const [tab, name] of [[ui.diffModeTab, 'diff'], [ui.ghModeTab, 'github'], [ui.fileModeTab, 'file']]) {
      tab.setAttribute('aria-pressed', String(mode === name));
    }
    ui.diffBody.hidden = ui.diffRefresh.hidden = mode !== 'diff';
    ui.diffBranch.hidden = mode !== 'diff' || !branch;
    githubPane.hidden = mode !== 'github';
    ui.filePane.hidden = mode !== 'file';
    renderNotes();
  }
  function clearFile() {
    fileRevision++;
    fileContext = undefined;
    ui.fileModeTab.hidden = true;
    ui.fileViewerPath.textContent = '';
    ui.fileViewerPath.removeAttribute('title');
    ui.fileViewerTruncated.hidden = true;
    ui.fileViewerActions.replaceChildren();
    ui.fileViewerBody.replaceChildren();
  }
  function renderViewer(content, ext, line, insertReference) {
    const lines = content ? content.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n') : [];
    const rows = document.createDocumentFragment();
    const quote = button('引用该行', () => insertReference(activeNumber), 'mr-file-quote');
    let activeRow;
    let activeNumber;
    function selectLine(row, number) {
      activeRow?.removeAttribute('data-active');
      activeRow?.firstElementChild.setAttribute('aria-pressed', 'false');
      activeRow = row;
      activeNumber = number;
      row.setAttribute('data-active', '');
      row.firstElementChild.setAttribute('aria-pressed', 'true');
      row.append(quote);
    }
    for (const [index, source] of lines.entries()) {
      const number = index + 1;
      const row = node('div', 'mr-file-line');
      const gutter = button(number, () => selectLine(row, number), 'mr-file-number');
      gutter.setAttribute('aria-label', '选择第 ' + number + ' 行');
      gutter.setAttribute('aria-pressed', 'false');
      const code = node('code');
      code.append(highlightCode(source, ext));
      row.append(gutter, code);
      rows.append(row);
      if (line === number) selectLine(row, number);
    }
    ui.fileViewerBody.replaceChildren(lines.length ? rows : node('p', 'mr-panel-note', '此文件为空'));
    ui.fileViewerBody.scrollTop = ui.fileViewerBody.scrollLeft = 0;
    if (activeRow && mode === 'file') {
      activeRow.scrollIntoView({
        block: 'center', inline: 'nearest',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    }
    return () => activeNumber;
  }
  async function openFile({ filePath, line }) {
    const selection = fileSelectionKey();
    const { projectId, threadId } = state;
    clearFile();
    const request = fileRevision;
    const current = () => request === fileRevision && selection === fileSelectionKey();
    await closePreview();
    if (!current()) return;
    fileContext = selection;
    ui.fileModeTab.hidden = false;
    ui.fileViewerPath.textContent = ui.fileViewerPath.title = filePath;
    ui.fileViewerBody.append(node('p', 'mr-panel-note', '正在读取文件…'));
    showDrawer('file');
    ui.fileModeTab.focus();
    const params = { projectId, threadId: threadId || undefined, filePath };
    let relPath = filePath;
    const external = (reveal) => agent.openProjectFile({ ...params, filePath: relPath, reveal });
    const externalButton = button('外部打开', run(() => external(false)), 'mr-btn');
    try {
      const result = await agent.readProjectFile(params);
      if (!current()) return;
      if (!result?.ok) throw new Error(errorText(result) || '无法读取此文件');
      const file = result.file ?? result;
      const content = file.content ?? file.text;
      if (typeof content !== 'string') throw new Error('无法读取此文件的文本内容');
      relPath = file.relPath || file.relativePath || file.path || filePath;
      ui.fileViewerPath.textContent = ui.fileViewerPath.title = relPath;
      ui.fileViewerTruncated.hidden = !file.truncated;
      const ext = relPath.match(/\.([^.\\/]+)$/)?.[1]?.toLowerCase() || '';
      const insertReference = (number) => insertContext('@' + relPath + (number ? ':' + number : '') + ' ');
      const selectedLine = renderViewer(content, ext, line, insertReference);
      ui.fileViewerActions.replaceChildren(
        button('引用到对话', () => insertReference(selectedLine()), 'mr-btn'),
        externalButton, button('定位文件', run(() => external(true)), 'mr-btn'),
      );
    } catch (error) {
      if (!current()) return;
      ui.fileViewerActions.replaceChildren(externalButton);
      const note = node('p', 'mr-panel-note', error.message || '无法读取此文件');
      note.setAttribute('role', 'status');
      ui.fileViewerBody.replaceChildren(note);
    }
  }
  function close(restoreFocus = false) {
    revision++;
    githubRevision++;
    closeEditor();
    clearFile();
    ui.diffDrawer.hidden = true;
    root.removeAttribute('data-diff');
    for (const trigger of [ui.diffToggle, ui.diffSidebar]) trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
      const trigger = root.hasAttribute('data-sidebar') ? ui.diffSidebar : ui.diffToggle;
      (trigger.getClientRects().length ? trigger : ui.sidebarToggle).focus();
    }
  }
  function showDrawer(next) {
    selectMode(next);
    ui.diffDrawer.hidden = false;
    root.setAttribute('data-diff', '');
    for (const trigger of [ui.diffToggle, ui.diffSidebar]) trigger.setAttribute('aria-expanded', 'true');
  }
  async function openDrawer(next) {
    await closePreview();
    showDrawer(next);
    queueMicrotask(() => { if (open() && mode === next) (next === 'github' ? ui.ghModeTab : ui.diffClose).focus(); });
    await (next === 'github' ? refreshGitHub() : refreshDiff());
  }
  const toggle = () => open() ? close(true) : openDrawer('diff');
  const openGitHub = () => {
    if (!open()) return openDrawer('github');
    selectMode('github');
    return refreshGitHub();
  };
  on(ui.diffToggle, 'click', toggle);
  on(ui.diffSidebar, 'click', toggle);
  on(ui.diffClose, 'click', () => close(true));
  on(ui.diffRefresh, 'click', refresh);
  on(ui.diffModeTab, 'click', () => {
    selectMode('diff');
    if (contextKey !== selectionKey()) return refreshDiff();
  });
  on(ui.ghModeTab, 'click', openGitHub);
  on(ui.fileModeTab, 'click', () => selectMode('file'));
  on(ui.diffSend, 'click', () => {
    const items = [...(currentNotes()?.values() || [])];
    if (!items.length) return;
    const format = ({ path, location, code, text }, i) => (i + 1) + '. ' + path + ':' + location
      + '\n   ' + code + '\n   ' + text.replaceAll('\n', '\n   ');
    insertContext('请处理以下代码审阅批注：\n\n' + items.map(format).join('\n\n'));
  });
  return { close, toggle, refresh, openGitHub, openFile };
}
