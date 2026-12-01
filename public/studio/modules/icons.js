export const statusLabels = {
  idle: '空闲', running: '运行中', waiting: '待确认', completed: '已完成',
  failed: '已失败', cancelled: '已中止', streaming: '输出中',
};
export const providers = {
  codex: 'Codex', acp: 'Antigravity / ACP', antigravity: 'Antigravity', opencode: 'OpenCode', openai: '自定义 API',
};
const icons = {
  panelLeft: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/>',
  panelRight: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/>',
  folderPlus: '<path d="M20 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4l2 3h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2Z"/><path d="M12 10v6m-3-3h6"/>',
  squarePen: '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M16 4l4 4M8 16l1-4L18 3a2.8 2.8 0 0 1 4 4l-9 9-5 1Z"/>',
  settings: '<path d="M9.7 4.1a2.3 2.3 0 0 1 4.6 0 2.3 2.3 0 0 0 3.4 2 2.3 2.3 0 0 1 2.3 4 2.3 2.3 0 0 0 0 3.9 2.3 2.3 0 0 1-2.3 4 2.3 2.3 0 0 0-3.4 2 2.3 2.3 0 0 1-4.6 0 2.3 2.3 0 0 0-3.4-2 2.3 2.3 0 0 1-2.3-4 2.3 2.3 0 0 0 0-3.9 2.3 2.3 0 0 1 2.3-4 2.3 2.3 0 0 0 3.4-2Z"/><circle cx="12" cy="12" r="3"/>',
  disc: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
  audioLines: '<path d="M4 11v2m5-7v12m6-15v18m5-12v6"/>',
  eye: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/>',
  listMusic: '<path d="M3 6h14M3 10h14M3 14h8m7 4v-5l4-1"/><ellipse cx="16.5" cy="18.5" rx="1.5" ry="1.5"/>',
  sliders: '<path d="M4 7h4m4 0h8M4 12h10m4 0h2M4 17h3m4 0h9"/><circle cx="10" cy="7" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="9" cy="17" r="2"/>',
  paperclip: '<path d="M21.4 11.6l-8.7 8.7a5 5 0 0 1-7.1-7.1l9.2-9.2a3.5 3.5 0 0 1 5 5l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>',
  sparkles: '<path d="M9 3l1.9 5.1L16 10l-5.1 1.9L9 17l-1.9-5.1L2 10l5.1-1.9L9 3Zm9 9 1.1 2.9L22 16l-2.9 1.1L18 20l-1.1-2.9L14 16l2.9-1.1L18 12Zm0-9v5m-2.5-2.5h5"/>',
  arrowUp: '<path d="M12 19V5m-7 7 7-7 7 7"/>',
  square: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  skipBack: '<path d="M6 5v14m12-14L8 12l10 7V5Z"/>',
  play: '<path d="m8 5 12 7-12 7V5Z"/>',
  pause: '<path d="M9 5H6v14h3zm9 0h-3v14h3z"/>',
  skipForward: '<path d="M18 5v14M6 5l10 7-10 7V5Z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  providerCodex: '<rect x="3" y="4" width="18" height="16" rx="5"/><path d="m7 9 3 3-3 3m6 0h4"/>',
  providerAntigravity: '<path d="m3 19 6-12a3.4 3.4 0 0 1 6 0l6 12M7 15a13 13 0 0 1 10 0"/>',
  providerOpencode: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m9 9-3 3 3 3m6-6 3 3-3 3"/>',
  providerClaude: '<path d="M12 2v20M2 12h20M5 5l14 14M5 19 19 5M8 3l8 18M3 16l18-8"/>',
  providerApi: '<path d="m7 7-5 5 5 5m10-10 5 5-5 5m-3-13-4 16"/>',
  shield: '<path d="M12 22s7-3.5 7-9V5l-7-3-7 3v8c0 5.5 7 9 7 9Z"/>',
  shieldCheck: '<path d="M12 22s7-3.5 7-9V5l-7-3-7 3v8c0 5.5 7 9 7 9Z"/><path d="m9 12 2 2 4-4"/>',
  shieldAlert: '<path d="M12 22s7-3.5 7-9V5l-7-3-7 3v8c0 5.5 7 9 7 9Z"/><path d="M12 8v4m0 4h.01"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4m-4 4v2"/>',
  lockOpen: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.6-1.7"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="m16 8-2.5 5.5L8 16l2.5-5.5L16 8Z"/>',
  zap: '<path d="m13 2-9 12h7l-1 8 10-12h-7l1-8Z"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronRight: '<path d="m9 6 6 6-6 6"/>',
  loader: '<path d="M12 3a9 9 0 1 1-9 9"/>',
  music: '<path d="M9 18V5l12-2v13"/><ellipse cx="6" cy="18" rx="3" ry="2"/><ellipse cx="18" cy="16" rx="3" ry="2"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/>',
  pencil: '<path d="m15 5 4 4M4 20l4.5-1 12-12a2.8 2.8 0 0 0-4-4l-12 12L4 20Z"/>',
  rotateCcw: '<path d="M3 12a9 9 0 1 1 3 6.7M3 5v7h7"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  arrowLeft: '<path d="M19 12H5m7-7-7 7 7 7"/>',
  arrowRight: '<path d="M5 12h14m-7-7 7 7-7 7"/>',
  refreshCw: '<path d="M20 7a9 9 0 0 0-15-1L3 9m0 0V3m0 6h6m-5 8a9 9 0 0 0 15 1l2-3m0 0v6m0-6h-6"/>',
  smartphone: '<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M12 18h.01"/>',
  monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M12 17v4m-4 0h8"/>',
  externalLink: '<path d="M13 5h6v6m0-6-9 9m7-1v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h5"/>',
  cornerDownRight: '<path d="M4 5v4a4 4 0 0 0 4 4h11m-4-4 4 4-4 4"/>',
  pin: '<path d="M16 9V4l1-1H7l1 1v5l-3 4v2h14v-2zM12 15v7"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6"/>',
  folder: '<path d="M20 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4l2 3h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2Z"/>',
  gitBranch: '<circle cx="6" cy="5" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="6" cy="19" r="2"/><path d="M6 7v10m12-9a9 9 0 0 1-9 9H6"/>',
  quote: '<path d="M3 21c3 0 7-2 7-9V5H2v8h5c0 3-2 5-4 5zm12 0c3 0 7-2 7-9V5h-8v8h5c0 3-2 5-4 5z"/>',
  reply: '<path d="m9 5-6 6 6 6M3 11h11a6 6 0 0 1 6 6v2"/>',
  crosshair: '<circle cx="12" cy="12" r="8"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4"/><circle cx="12" cy="12" r="2"/>',
  fileDiff: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7zm-1 0v6h6M8 13h8m-4-3v6m-4 3h8"/>',
  terminal: '<path d="m4 17 6-5-6-5m8 12h8"/>',
  bookmark: '<path d="M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4z"/>',
  archive: '<rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8m-10 4h4"/>',
  archiveRestore: '<rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8m-8 10v-7m-3 3 3-3 3 3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  messageSquare: '<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  brain: '<path d="M12 18V5a3 3 0 1 0-5.9.8A4 4 0 0 0 4 12.5a4 4 0 0 0 2 6.4 3 3 0 0 0 6-1Zm0 0V5a3 3 0 1 1 5.9.8 4 4 0 0 1 2.1 6.7 4 4 0 0 1-2 6.4 3 3 0 0 1-6-1Z"/><path d="M6.1 5.8a3 3 0 0 0 1.4 2.1m10.4-2.1a3 3 0 0 1-1.4 2.1M4 12.5a4 4 0 0 1 3-1.4m13 1.4a4 4 0 0 0-3-1.4M6 18.9a3 3 0 0 1 1-2.9m11 2.9a3 3 0 0 0-1-2.9M12 10c0 2-1.4 3-3 3m3-3c0 2 1.4 3 3 3"/>',
  squareCheck: '<path d="m9 11 3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
};
export function icon(name) {
  return '<svg data-icon="' + name + '" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[name] + '</svg>';
}

// Only built-in icon markup is parsed.
export function svgIcon(name) {
  const template = document.createElement('template');
  template.innerHTML = icon(name);
  return template.content.firstElementChild;
}

export function effortIcon(count) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  svg.setAttribute('viewBox', '0 0 18 16');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  for (let index = 0; index < 5; index++) {
    const bar = document.createElementNS(namespace, 'rect');
    const height = 4 + index * 2;
    bar.setAttribute('x', String(index * 4));
    bar.setAttribute('y', String(14 - height));
    bar.setAttribute('width', '2');
    bar.setAttribute('height', String(height));
    bar.setAttribute('rx', '1');
    bar.setAttribute('opacity', index < count ? '1' : '.35');
    svg.append(bar);
  }
  return svg;
}

export function fileBasename(path) {
  return path.split(/[/\\]/).at(-1);
}

export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const node = (tag, className, text) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
};
export function button(label, action, className) {
  const element = node('button', className, label);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}
export function setIcon(control, name, label) {
  const current = control.firstElementChild;
  if (current?.dataset.icon !== name) {
    const svg = svgIcon(name);
    if (current?.hasAttribute('data-icon')) current.replaceWith(svg);
    else control.prepend(svg);
  }
  control.title = label;
  control.setAttribute('aria-label', label);
}
export function iconButton(name, label, action, className = '') {
  const control = button(null, action, ('mr-icon-button ' + className).trim());
  setIcon(control, name, label);
  return control;
}
export function options(select, values, selected) {
  const unchanged = select.options.length === values.length &&
    values.every(([value, label], index) => {
      const option = select.options[index];
      return option.value === value && option.text === label;
    });
  if (!unchanged) select.replaceChildren(...values.map(([value, label]) => new Option(label, value)));
  const index = values.findIndex(([value]) => value === selected);
  const nextIndex = index >= 0 ? index : values.length ? 0 : -1;
  if (select.selectedIndex !== nextIndex) select.selectedIndex = nextIndex;
}
export function copyButton(text, report, showLabel = false) {
  let reset;
  const copy = iconButton('copy', '复制', async () => {
    try {
      const desktopCopy = window.desktopWindow?.copyText;
      if (!desktopCopy || !desktopCopy(text)?.ok) {
        if (!navigator.clipboard?.writeText) throw new Error('剪贴板不可用');
        await navigator.clipboard.writeText(text);
      }
      feedback(true);
      clearTimeout(reset);
      reset = setTimeout(() => feedback(false), 1500);
    } catch (error) {
      report(error);
    }
  }, showLabel ? 'mr-copy-code' : '');
  const caption = showLabel ? node('span', '', '复制') : null;
  if (caption) copy.append(caption);
  function feedback(copied) {
    const label = copied ? '已复制' : '复制';
    setIcon(copy, copied ? 'check' : 'copy', label);
    if (caption) caption.textContent = label;
  }
  return copy;
}
