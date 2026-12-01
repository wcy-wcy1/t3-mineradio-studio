import { button, icon, node, svgIcon } from './icons.js';
import { isSubagentThread, relativeTime, updatedTimestamp } from './sidebar.js';

export const paletteMarkup = `
  <dialog class="mr-palette mr-studio-dialog" data-ui="palette" aria-label="命令面板">
    <div class="mr-palette-search">${icon('search')}
      <input type="search" data-ui="paletteQuery" placeholder="搜索命令、会话或项目…" aria-label="搜索命令、会话或项目" aria-controls="mr-palette-results" aria-autocomplete="list">
      <kbd>Esc</kbd>
    </div>
    <div class="mr-palette-results" id="mr-palette-results" data-ui="paletteResults" role="listbox" aria-label="搜索结果"></div>
  </dialog>`;

function match(query, text) {
  const label = text.toLocaleLowerCase();
  const contiguous = label.indexOf(query);
  if (contiguous >= 0) return contiguous;
  let next = 0;
  for (const char of query) {
    const position = label.indexOf(char, next);
    if (position < 0) return Infinity;
    next = position + 1;
  }
  return 100 + next;
}

export function mountPalette({ ui, state, on, run, actions, scheduleBounds, selectThread, selectProject }) {
  let choices = [];
  let index = 0;
  let opener;

  function highlight(next, scroll = false) {
    if (!choices.length) {
      ui.paletteQuery.removeAttribute('aria-activedescendant');
      return;
    }
    index = (next + choices.length) % choices.length;
    for (const [i, row] of choices.entries()) row.element.setAttribute('aria-selected', String(i === index));
    const row = choices[index].element;
    ui.paletteQuery.setAttribute('aria-activedescendant', row.id);
    if (scroll) row.scrollIntoView({ block: 'nearest' });
  }
  function close(restoreFocus = true) {
    if (!ui.palette.open) return;
    ui.palette.close();
    scheduleBounds();
    if (restoreFocus) opener?.focus();
  }
  function choose(action) {
    close();
    void run(action)();
  }
  function render() {
    const query = ui.paletteQuery.value.trim().toLocaleLowerCase();
    const projects = new Map(state.projects.map((project) => [project.id, project]));
    const groups = [
      ['操作', actions()],
      ['会话', state.threads
        .filter((thread) => query || !isSubagentThread(thread) || thread.id === state.threadId || thread.status === 'waiting')
        .sort((a, b) => updatedTimestamp(b.updated_at) - updatedTimestamp(a.updated_at))
        .map((thread) => {
          const project = projects.get(thread.project_id)?.name || '';
          const subagent = isSubagentThread(thread);
          const label = [thread.title, subagent && '[子任务]', thread.archived && '[已归档]'].filter(Boolean).join(' ');
          return { label, hint: [project, relativeTime(thread.updated_at)].filter(Boolean).join(' · '),
            glyph: subagent ? 'cornerDownRight' : 'messageSquare', action: () => selectThread(thread.id) };
        })],
      ['项目', state.projects.map((project) => ({
        label: project.name, hint: project.cwd, glyph: 'folder', action: () => selectProject(project.id),
      }))],
    ];
    choices = [];
    const content = document.createDocumentFragment();
    for (const [title, items] of groups) {
      const matches = items.map((item) => ({ ...item, score: match(query, item.label + ' ' + (item.hint || '')) }))
        .filter(({ score }) => Number.isFinite(score)).sort((a, b) => a.score - b.score);
      if (!matches.length) continue;
      const group = node('div', 'mr-palette-group');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', title);
      group.append(node('small', 'mr-palette-label', title));
      for (const { label, hint, glyph, action } of matches) {
        const row = button(null, () => choose(action), 'mr-palette-row');
        row.id = 'mr-palette-option-' + choices.length;
        row.tabIndex = -1;
        row.setAttribute('role', 'option');
        row.addEventListener('pointerdown', (event) => event.preventDefault());
        row.append(svgIcon(glyph), node('span', '', label));
        if (hint) row.append(node('small', '', hint));
        group.append(row);
        choices.push({ element: row, action });
      }
      content.append(group);
    }
    if (!choices.length) content.append(node('p', 'mr-panel-note', '没有匹配的结果'));
    ui.paletteResults.replaceChildren(content);
    ui.paletteResults.scrollTop = 0;
    highlight(0);
  }
  function open() {
    if (ui.palette.open) return;
    opener = document.activeElement;
    ui.paletteQuery.value = '';
    render();
    ui.palette.showModal();
    ui.paletteQuery.focus();
    scheduleBounds();
  }
  ui.paletteQuery.addEventListener('input', render);
  ui.palette.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    const { key } = event;
    if (!['ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(key)) return;
    event.preventDefault();
    if (key === 'Escape') close();
    if (key === 'ArrowUp' || key === 'ArrowDown') highlight(index + (key === 'ArrowUp' ? -1 : 1), true);
    if (key === 'Enter' && choices[index]) choose(choices[index].action);
  });
  ui.palette.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  ui.palette.addEventListener('click', (event) => { if (event.target === ui.palette) close(); });
  on(ui.breadcrumb, 'click', open);
  return { toggle: () => ui.palette.open ? close() : open() };
}
