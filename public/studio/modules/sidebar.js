import { button, icon, iconButton, node, options, providers, statusLabels, svgIcon } from './icons.js';

export const sidebarMarkup = `
        <aside class="mr-sidebar mr-glass" id="mr-studio-sidebar" data-ui="sidebar" aria-label="项目与会话">
          <div class="mr-sidebar-header">
            <label class="mr-project-select">
              <select data-ui="projects" aria-label="当前项目"></select>
              ${icon('chevronDown')}
            </label>
            <button class="mr-icon-button" type="button" data-ui="addProject" title="添加项目文件夹" aria-label="添加项目文件夹">${icon('folderPlus')}</button>
            <button class="mr-icon-button" type="button" data-ui="addThread" title="新建会话" aria-label="新建会话">${icon('squarePen')}</button>
            <button class="mr-icon-button" type="button" data-ui="addWorktreeThread" title="在独立 Git Worktree 分支新建会话" aria-label="在独立 Git Worktree 分支新建会话" aria-haspopup="dialog">${icon('gitBranch')}</button>
            <button class="mr-icon-button" type="button" data-ui="threadSearchToggle" title="搜索会话" aria-label="搜索会话" aria-controls="mr-thread-search" aria-expanded="false">${icon('search')}</button>
          </div>
          <div class="mr-thread-search" id="mr-thread-search" data-ui="threadSearchRow" hidden>
            <input type="search" data-ui="threadSearch" placeholder="搜索会话…" aria-label="搜索会话">
          </div>
          <div class="mr-thread-list" data-ui="threads"></div>
          <button class="mr-archive-filter" type="button" data-ui="archiveFilter" aria-pressed="false" hidden></button>
          <footer class="mr-sidebar-footer">
            <div class="mr-sidebar-shortcuts">
              <button class="mr-icon-button" type="button" data-ui="settingsSidebar" title="模型与提供商设置 (Ctrl+,)" aria-label="模型与提供商设置" aria-expanded="false" aria-haspopup="dialog" aria-keyshortcuts="Control+,">${icon('settings')}</button>
              <button class="mr-icon-button" type="button" data-ui="previewSidebar" title="网页预览抽屉 (Ctrl+Shift+P)" aria-label="网页预览抽屉" aria-controls="mr-studio-preview" aria-expanded="false" aria-keyshortcuts="Control+Shift+P">${icon('panelRight')}</button>
              <button class="mr-icon-button" type="button" data-ui="diffSidebar" title="代码 Diff 审阅" aria-label="代码 Diff 审阅" aria-expanded="false">${icon('fileDiff')}</button>
              <button class="mr-icon-button" type="button" data-ui="scriptsSidebar" title="项目脚本 (Ctrl+J)" aria-label="项目脚本" aria-expanded="false" aria-keyshortcuts="Control+J">${icon('terminal')}</button>
              <button class="mr-icon-button" type="button" data-ui="modeSidebar" title="纯音乐舞台 (M)" aria-label="纯音乐舞台" aria-keyshortcuts="M">${icon('disc')}</button>
              <button class="mr-icon-button" type="button" data-ui="displaySidebar" title="显示与护眼设置" aria-label="显示与护眼设置" aria-expanded="false" aria-haspopup="dialog">${icon('eye')}</button>
            </div>
          </footer>
        </aside>`;

export const worktreeMarkup = `
  <dialog class="mr-worktree mr-studio-dialog" data-ui="worktreeDialog" aria-labelledby="mr-worktree-title">
    <form data-ui="worktreeForm">
      <header class="mr-feature-header">
        <strong id="mr-worktree-title">新建 Worktree 分支会话</strong>
        <span class="mr-feature-spacer"></span>
        <button class="mr-icon-button" type="button" data-ui="worktreeCancel" title="关闭" aria-label="关闭">${icon('x')}</button>
      </header>
      <label>分支名称<input data-ui="worktreeBranch" placeholder="留空自动生成" spellcheck="false"></label>
      <label>基准引用<input data-ui="worktreeBase" placeholder="可选，例如 main" spellcheck="false"></label>
      <small class="mr-panel-note" data-ui="worktreeError" role="status" hidden></small>
      <button class="mr-feature-primary" type="submit" data-ui="worktreeSubmit">新建会话</button>
    </form>
  </dialog>`;

export function isSubagentThread(item) {
  if (!item || item.relationship_to_parent === 'fork') return false;
  return item.relationship_to_parent === 'subagent' || Boolean(item.parent_thread_id)
    || (typeof item.id === 'string' && item.id.startsWith('thread:delegated-task:'));
}

export function updatedTimestamp(value) {
  const timestamp = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) ? timestamp : 0;
}

const attentionLabels = { waiting: '待确认', running: '运行中', failed: '失败', unread: '未读' };
const attentionStatuses = ['waiting', 'running', 'failed'];
const attentionPriority = [...attentionStatuses, 'unread'];
const orphanGroupId = '__orphans__';

function childAttention(child) {
  if (attentionStatuses.includes(child.status)) return child.status;
  return child.unread ? 'unread' : '';
}

function compareUpdated(left, right) {
  return updatedTimestamp(right.updated_at) - updatedTimestamp(left.updated_at);
}

export function relativeTime(timestamp) {
  const date = new Date(timestamp);
  if (!timestamp || Number.isNaN(date.getTime())) return '';
  const minutes = Math.floor(Math.max(0, Date.now() - date.getTime()) / 60000);
  if (!minutes) return '刚刚';
  if (minutes < 60) return minutes + ' 分钟前';
  if (minutes < 1440) return Math.floor(minutes / 60) + ' 小时前';
  return Math.floor(minutes / 1440) + ' 天前';
}


export function mountSidebar({
  root, ui, state, selectedThread, agent, run, on, selectThread, selectProject, upsert, update, report, scheduleBounds, createWorktreeThread,
}) {
  function setSidebar(open) {
    if (!open && ui.sidebar.contains(document.activeElement)) ui.sidebarToggle.focus();
    root.toggleAttribute('data-sidebar', open);
    ui.sidebar.inert = !open;
    ui.sidebarToggle.setAttribute('aria-expanded', String(open));
  }
  const overlay = matchMedia('(max-width: 860px)');
  setSidebar(!overlay.matches);

  let rename;
  let archived = false;
  let archiveProject;
  let renderedSelection;
  let selectionArchived;
  const expandedParents = new Set();
  const collapsedParents = new Set();
  function closeWorktree() {
    ui.worktreeDialog.close();
    scheduleBounds();
  }
  function openWorktree() {
    if (!state.projectId) { report('先添加项目文件夹'); return; }
    ui.worktreeForm.reset();
    ui.worktreeError.hidden = true;
    ui.worktreeDialog.showModal();
    scheduleBounds();
    ui.worktreeBranch.focus();
  }
  on(ui.addWorktreeThread, 'click', openWorktree);
  on(ui.worktreeCancel, 'click', closeWorktree);
  ui.worktreeDialog.addEventListener('close', scheduleBounds);
  ui.worktreeForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void run(async () => {
      if (ui.worktreeSubmit.disabled) return;
      ui.worktreeSubmit.disabled = true;
      ui.worktreeError.hidden = true;
      try {
        await createWorktreeThread(ui.worktreeBranch.value.trim(), ui.worktreeBase.value.trim());
        closeWorktree();
        ui.prompt.focus();
      } catch (error) {
        ui.worktreeError.textContent = error.message;
        ui.worktreeError.hidden = false;
      } finally {
        ui.worktreeSubmit.disabled = false;
      }
    })();
  });
  ui.archiveFilter.addEventListener('click', () => {
    archived = !archived;
    renderSidebar();
  });
  function startRename(item) {
    rename = { id: item.id, text: item.title };
    renderSidebar();
    const field = rename.field;
    field.focus();
    field.select();
  }
  function renameInput(item) {
    const draft = rename;
    if (draft.field) return draft.field;
    const field = node('input', 'mr-thread-rename');
    draft.field = field;
    field.value = draft.text;
    field.setAttribute('aria-label', '重命名会话');
    const finish = run(async (save) => {
      if (rename !== draft) return;
      rename = undefined;
      try {
        const title = field.value.trim();
        if (save && title && title !== item.title) {
          upsert(state.threads, await agent.updateThread(item.id, { title }));
        }
      } finally {
        renderSidebar();
      }
    });
    field.addEventListener('blur', () => { void finish(true); });
    field.addEventListener('keydown', (event) => {
      if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
      event.preventDefault();
      void finish(event.key === 'Enter');
    });
    return field;
  }
  function renderSidebar() {
    const project = state.projects.find(({ id }) => id === state.projectId);
    const thread = selectedThread();
    options(ui.projects, state.projects.length ? state.projects.map(({ id, name }) => [id, name]) : [['', '选择项目']], state.projectId);
    ui.projects.title = project?.cwd || '';
    ui.breadcrumb.textContent = [project?.name, thread?.title].filter(Boolean).join(' / ') || 'Studio';
    ui.breadcrumb.title = ui.breadcrumb.textContent + ' · 命令面板 (Ctrl+P)';
    ui.status.dataset.status = thread?.status || 'idle';
    ui.status.title = statusLabels[ui.status.dataset.status] || ui.status.dataset.status;
    ui.status.setAttribute('aria-label', ui.status.title);
    ui.addProject.disabled = !state.ready;
    ui.addThread.disabled = ui.addWorktreeThread.disabled = !project || !state.ready;
    const projectThreads = state.threads.filter(({ project_id }) => project_id === state.projectId);
    const byId = new Map(projectThreads.map((item) => [item.id, item]));
    const topLevel = [];
    const childrenByParent = new Map();
    const rootByChild = new Map();
    for (const item of projectThreads) {
      if (item.pinned || !isSubagentThread(item)) {
        topLevel.push(item);
        continue;
      }
      const seen = new Set([item.id]);
      let parent = byId.get(item.parent_thread_id);
      while (parent && !seen.has(parent.id) && !parent.pinned && isSubagentThread(parent)) {
        seen.add(parent.id);
        parent = byId.get(parent.parent_thread_id);
      }
      if (parent && seen.has(parent.id)) parent = undefined;
      if (parent) rootByChild.set(item.id, parent);
      const key = parent?.id ?? orphanGroupId;
      if (!childrenByParent.has(key)) childrenByParent.set(key, []);
      childrenByParent.get(key).push(item);
    }
    const archiveTarget = rootByChild.get(thread?.id) ?? thread;
    const targetArchived = Boolean(archiveTarget?.archived);
    if (archiveProject !== state.projectId || thread?.id !== renderedSelection || targetArchived !== selectionArchived) {
      archiveProject = state.projectId;
      archived = targetArchived;
    }
    renderedSelection = thread?.id;
    selectionArchived = targetArchived;
    const orphans = childrenByParent.get(orphanGroupId) ?? [];
    const archivedCount = [...topLevel, ...orphans].filter((item) => item.archived).length;
    if (!archivedCount) archived = false;
    ui.archiveFilter.hidden = !archivedCount;
    ui.archiveFilter.textContent = '已归档 (' + archivedCount + ')';
    ui.archiveFilter.setAttribute('aria-pressed', String(archived));
    const query = ui.threadSearch.value.trim().toLocaleLowerCase();
    const matches = (item) => (item.title || '').toLocaleLowerCase().includes(query);
    const inView = (item) => Boolean(item.archived) === archived;
    const focusedDraft = rename?.field === document.activeElement;
    const rows = [];
    function addRow(item, parentId) {
      const row = node('div', 'mr-thread');
      row.dataset.threadId = item.id;
      row.setAttribute('aria-current', String(item.id === state.threadId));
      row.toggleAttribute('data-child', Boolean(parentId));
      row.toggleAttribute('data-settled', Boolean(item.settled));
      if (parentId) row.dataset.parentId = parentId;
      const selectBtn = button('', run(() => {
        if (overlay.matches) setSidebar(false);
        return selectThread(item.id);
      }), 'mr-thread-main');
      selectBtn.title = item.title;
      const label = node('span', 'mr-thread-name', item.title);
      if (isSubagentThread(item)) label.prepend(svgIcon('cornerDownRight'));
      if (item.pinned) label.prepend(svgIcon('pin'));
      const dot = node('span', 'mr-dot');
      dot.dataset.status = item.status;
      dot.toggleAttribute('data-unread', Boolean(item.unread));
      dot.title = item.status === 'waiting' ? '待确认' : item.unread ? '未读' : statusLabels[item.status] || item.status;
      dot.setAttribute('aria-label', dot.title);
      const time = node('time', '', relativeTime(item.updated_at));
      if (time.textContent) time.dateTime = new Date(item.updated_at).toISOString();
      if (item.settled) {
        const settled = node('span', 'mr-thread-settled');
        settled.title = '已结算';
        settled.setAttribute('aria-label', settled.title);
        settled.append(svgIcon('checkCircle'));
        label.prepend(settled);
      }
      selectBtn.append(label, dot, node('small', '', providers[item.provider] || item.provider), time);
      if (item.branch) {
        const branch = node('small', 'mr-thread-branch', '⎇ ' + item.branch);
        branch.title = item.branch;
        selectBtn.append(branch);
      }
      const pin = iconButton('pin', item.pinned ? '取消置顶' : '置顶', run(async () => {
        upsert(state.threads, await agent.updateThread(item.id, { pinned: !item.pinned }));
        update('sidebar');
      }));
      const edit = iconButton('pencil', '重命名', () => startRename(item));
      const del = iconButton('x', '删除会话', (event) => {
        event.stopPropagation();
        void run(async () => {
          await agent.deleteThread(item.id);
          state.threads = state.threads.filter(({ id, parent_thread_id }) => id !== item.id && parent_thread_id !== item.id);
          if (state.threadId === item.id || !state.threads.some(({ id }) => id === state.threadId)) {
            await selectProject(state.projectId);
          } else {
            update('sidebar', 'timeline');
          }
        })();
      });
      del.setAttribute('aria-label', '删除会话 ' + item.title);
      if (rename?.id === item.id && !focusedDraft) row.append(renameInput(item));
      else if (rename?.id !== item.id) {
        const actions = node('div', 'mr-thread-actions');
        const settle = iconButton('checkCircle', item.settled ? '取消已结算' : '标记已结算', run(async () => {
          const result = await agent.updateThread(item.id, { settled: !item.settled });
          if (result?.ok === false) throw new Error(result.error);
          upsert(state.threads, result?.thread || result);
          update('sidebar');
        }));
        settle.setAttribute('aria-pressed', String(Boolean(item.settled)));
        const archive = iconButton(item.archived ? 'archiveRestore' : 'archive', item.archived ? '取消归档' : '归档会话', run(async () => {
          const result = await agent.updateThread(item.id, { archived: !item.archived });
          if (result?.ok === false) throw new Error(result.error);
          upsert(state.threads, result?.thread || result);
          update('sidebar');
        }));
        actions.append(pin, edit, settle, archive, del);
        if (item.worktree_path) {
          const cleanup = iconButton('gitBranch', '清理 Worktree', run(async () => {
            if (!window.confirm('清理此会话的 Worktree？')) return;
            const result = await agent.removeWorktree({ threadId: item.id, force: false });
            if (result?.ok === false) throw new Error(result.error);
            const refreshed = result?.thread || result;
            upsert(state.threads, refreshed);
            update('sidebar', 'composer');
          }));
          actions.prepend(cleanup);
        }
        row.append(selectBtn, actions);
      }
      rows.push(row);
      return row;
    }
    function addChildren(row, parentId, children, matchingChildren) {
      if (!children.length) return;
      const counts = { waiting: 0, running: 0, failed: 0, unread: 0 };
      for (const child of children) {
        const attention = childAttention(child);
        if (attention) counts[attention]++;
      }
      const attention = attentionPriority.find((status) => counts[status]);
      const hasSelectedChild = children.some((child) => child.id === state.threadId);
      const autoExpand = hasSelectedChild || Boolean(query && matchingChildren.length);
      if (!autoExpand) collapsedParents.delete(parentId);
      const hasRename = children.some((child) => child.id === rename?.id);
      const isExpanded = expandedParents.has(parentId) || (autoExpand && !collapsedParents.has(parentId)) || hasRename;
      row.toggleAttribute('data-has-children', true);
      if (attention) row.dataset.childAttention = attention;
      const subToggle = button('', (event) => {
        event.stopPropagation();
        if (isExpanded) {
          expandedParents.delete(parentId);
          if (autoExpand) collapsedParents.add(parentId);
        } else {
          expandedParents.add(parentId);
          collapsedParents.delete(parentId);
        }
        renderSidebar();
        [...ui.threads.querySelectorAll('.mr-thread-subtoggle')]
          .find((toggle) => toggle.dataset.parentId === parentId)?.focus();
      }, 'mr-thread-subtoggle');
      subToggle.dataset.parentId = parentId;
      subToggle.setAttribute('aria-expanded', String(isExpanded));
      subToggle.setAttribute('aria-label', (isExpanded ? '收起 ' : '展开 ') + children.length + ' 个子任务');
      const chevron = svgIcon('chevronRight');
      chevron.classList.add('mr-thread-subtoggle-chevron');
      subToggle.append(chevron, node('span', 'mr-thread-subtoggle-count', children.length + ' 个子任务'));
      if (attention) {
        subToggle.dataset.attention = attention;
        const badge = node('span', 'mr-thread-subtoggle-badge');
        const dot = node('span', 'mr-dot');
        if (attention === 'unread') dot.toggleAttribute('data-unread', true);
        else dot.dataset.status = attention;
        badge.append(dot, counts[attention] + ' ' + attentionLabels[attention]);
        subToggle.append(badge);
      }
      row.append(subToggle);
      if (!isExpanded) return;
      const priority = (child) => {
        const attention = childAttention(child);
        return attention ? attentionPriority.indexOf(attention) : attentionPriority.length;
      };
      const visibleChildren = query && matchingChildren.length
        ? children.filter((child) => matches(child) || child.id === rename?.id) : children;
      for (const child of [...visibleChildren].sort((a, b) => priority(a) - priority(b) || compareUpdated(a, b))) {
        addRow(child, parentId);
      }
    }
    const attentionFromArchive = archived ? [] : projectThreads.filter((item) =>
      rootByChild.get(item.id)?.archived && !item.archived
      && (item.id === state.threadId || item.status === 'waiting' || item.status === 'running'));
    for (const item of [...topLevel.filter((item) => inView(item) || item.id === rename?.id), ...attentionFromArchive]
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || compareUpdated(a, b))) {
      const children = (childrenByParent.get(item.id) ?? []).filter((child) =>
        archived || !child.archived || child.id === state.threadId || child.id === rename?.id);
      const matchingChildren = children.filter(matches);
      if (!matches(item) && !matchingChildren.length && item.id !== rename?.id && !children.some((child) => child.id === rename?.id)) continue;
      const row = addRow(item);
      if (item.id !== rename?.id) addChildren(row, item.id, children, matchingChildren);
    }
    const orphanChildren = orphans.filter((item) => inView(item) || item.id === rename?.id);
    const matchingOrphans = orphanChildren.filter(matches);
    if (matchingOrphans.length || orphanChildren.some((item) => item.id === rename?.id)) {
      const group = node('div', 'mr-thread mr-thread-orphan-group');
      group.append(node('span', 'mr-thread-orphan-title', '其他子任务'));
      rows.push(group);
      addChildren(group, orphanGroupId, orphanChildren, matchingOrphans);
    }
    if (!rows.length && state.ready && project && query) rows.push(node('p', 'mr-thread-empty', '没有匹配的会话'));
    if (focusedDraft && rename.field.isConnected) {
      const oldRow = rename.field.parentElement;
      const newIndex = rows.findIndex((row) => row.dataset.threadId === rename.id);
      if (newIndex >= 0) {
        rows[newIndex] = oldRow;
        for (const child of [...ui.threads.children]) if (child !== oldRow) child.remove();
        rows.slice(0, newIndex).forEach((row) => oldRow.before(row));
        rows.slice(newIndex + 1).reverse().forEach((row) => oldRow.after(row));
        return;
      }
    }
    ui.threads.replaceChildren(...rows);
  }

  function setSearch(open) {
    ui.threadSearchRow.hidden = !open;
    ui.threadSearchToggle.setAttribute('aria-expanded', String(open));
    if (open) ui.threadSearch.focus();
    else {
      ui.threadSearch.value = '';
      ui.threadSearchToggle.focus();
      renderSidebar();
    }
  }
  on(ui.threadSearchToggle, 'click', () => setSearch(ui.threadSearchRow.hidden));
  ui.threadSearch.addEventListener('input', renderSidebar);
  ui.threadSearch.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setSearch(false);
  });
  on(ui.sidebarToggle, 'click', () => setSidebar(!root.hasAttribute('data-sidebar')));
  on(ui.projects, 'change', () => selectProject(ui.projects.value));
  on(ui.addProject, 'click', async () => {
    const project = await agent.pickFolder();
    if (!project) return;
    upsert(state.projects, project);
    await selectProject(project.id);
  });
  return { render: renderSidebar, setOpen: setSidebar, openWorktree };
}
