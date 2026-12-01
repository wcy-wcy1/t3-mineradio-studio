import { icon, setIcon } from './icons.js';

export const previewMarkup = `
        <aside class="mr-preview mr-glass" id="mr-studio-preview" data-ui="previewDrawer" aria-label="网页预览">
          <form class="mr-preview-toolbar" data-ui="previewForm">
            <div role="group" aria-label="网页导航">
              <button class="mr-icon-button" type="button" data-ui="back" title="后退" aria-label="后退">${icon('arrowLeft')}</button>
              <button class="mr-icon-button" type="button" data-ui="forward" title="前进" aria-label="前进">${icon('arrowRight')}</button>
              <button class="mr-icon-button" type="button" data-ui="reload" title="重新加载" aria-label="重新加载">${icon('refreshCw')}</button>
            </div>
            <input class="mr-preview-address" data-ui="address" aria-label="预览网址" placeholder="localhost:3000" spellcheck="false">
            <div role="group" aria-label="预览选项">
              <button class="mr-icon-button" type="button" data-ui="viewportMode" title="桌面视口，切换为手机视口" aria-label="桌面视口，切换为手机视口">${icon('monitor')}</button>
              <button class="mr-icon-button" type="button" data-ui="designMode" title="Design Mode：点选页面元素发给 Agent" aria-label="拾取元素" aria-pressed="false">${icon('crosshair')}</button>
              <button class="mr-icon-button" type="button" data-ui="external" title="在浏览器打开" aria-label="在浏览器打开">${icon('externalLink')}</button>
              <button class="mr-icon-button" type="button" data-ui="previewClose" title="关闭预览" aria-label="关闭预览">${icon('x')}</button>
            </div>
          </form>
          <div class="mr-preview-hint" data-ui="previewHint" role="status" hidden></div>
          <div class="mr-preview-frame">
            <div class="mr-preview-viewport" data-ui="viewport"></div>
            <div class="mr-preview-empty" data-ui="previewEmpty">${icon('monitor')}<span>输入网址开始预览</span></div>
          </div>
        </aside>`;

export function mountPreview({ root, ui, preview, on, run, report, beforeOpen, insertContext }) {
  let previewState = { open: false, url: '', viewport: 'desktop' };
  let previewBusy;
  let addressEdited = false;
  let sentBounds;
  let boundsFrame;
  let alignUntil = 0;
  const blockedPreview = [
    '#search-area.peek', '#fx-panel.show', '#fx-panel.peek', '#diy-panel.show', '#diy-panel.peek',
    '#playlist-panel.show', '#playlist-panel.peek', '.modal-mask.show', 'body.visual-guide-active',
  ].join(', ');
  function syncBounds(time) {
    boundsFrame = 0;
    if (!previewState.open) return;
    const rect = ui.viewport.getBoundingClientRect();
    const suppressed = !previewState.url || ui.previewDrawer.inert || ui.settings.open || ui.palette.open || ui.worktreeDialog.open || Boolean(document.querySelector(blockedPreview));
    const bounds = { x: rect.x, y: rect.y, width: suppressed ? 0 : rect.width, height: suppressed ? 0 : rect.height };
    const key = Object.values(bounds).map(Math.round).join(',');
    if (key !== sentBounds) {
      sentBounds = key;
      void preview.setBounds(bounds).catch(report);
    }
    if (time < alignUntil) scheduleBounds();
  }
  function scheduleBounds() {
    if (previewState.open && !boundsFrame) boundsFrame = requestAnimationFrame(syncBounds);
  }
  function showPreview(next) {
    const wasOpen = previewState.open;
    if (!next || typeof next.open !== 'boolean') return;
    previewState = next;
    const open = next.open && !root.inert;
    if (open) beforeOpen();
    if (next.open && root.inert) { void run(closePreview)(); return; }
    root.toggleAttribute('data-preview', open);
    ui.previewEmpty.hidden = Boolean(next.url);
    ui.previewToggle.setAttribute('aria-expanded', String(open));
    ui.previewSidebar.setAttribute('aria-expanded', String(open));
    if (!addressEdited) ui.address.value = next.url || '';
    ui.back.disabled = !next.canGoBack;
    ui.forward.disabled = !next.canGoForward;
    ui.reload.disabled = !next.url;
    ui.external.disabled = !next.url;
    ui.designMode.disabled = !next.url;
    ui.designMode.setAttribute('aria-pressed', String(Boolean(next.designMode)));
    const mobile = next.viewport === 'mobile';
    setIcon(ui.viewportMode, mobile ? 'smartphone' : 'monitor', mobile ? '手机视口，切换为桌面视口' : '桌面视口，切换为手机视口');
    ui.viewportMode.setAttribute('aria-pressed', String(mobile));
    ui.previewHint.textContent = next.error || (next.loading ? '正在加载…' : next.title) || '';
    ui.previewHint.hidden = !ui.previewHint.textContent;
    if (next.open !== wasOpen) {
      sentBounds = undefined;
      alignUntil = performance.now() + 340;
    }
    scheduleBounds();
  }
  async function closePreview(restoreFocus = true) {
    if (previewBusy) await previewBusy;
    if (!previewState.open) return;
    showPreview(await preview.close());
    if (restoreFocus && !root.inert) (root.hasAttribute('data-sidebar') ? ui.previewSidebar : ui.previewToggle).focus();
  }
  async function openPreview(url) {
    if (previewBusy) await previewBusy;
    beforeOpen();
    if (previewState.open) {
      if (url) showPreview(await preview.navigate(url));
      return;
    }
    previewBusy = preview.open({ url, bounds: { x: 0, y: 0, width: 0, height: 0 } });
    try {
      showPreview(await previewBusy);
      queueMicrotask(() => { if (previewState.open && !root.inert) ui.address.focus(); });
    } finally {
      previewBusy = undefined;
    }
  }
  const togglePreview = () => previewState.open ? closePreview() : openPreview();
  const unsubscribePreview = preview.onState(showPreview);
  const unsubscribePick = preview.onElementPicked((element) => {
    if (!element?.rect || !element?.styles) return;
    const { selector, rect, styles, htmlSnippet } = element;
    insertContext('[预览元素拾取] ' + selector + ' (' + Math.round(rect.width) + '×' + Math.round(rect.height) + ')'
      + '\n样式: color=' + styles.color + ', bg=' + styles.backgroundColor + ', font=' + styles.fontSize
      + ', radius=' + styles.borderRadius + '\nHTML: `' + (htmlSnippet || '').slice(0, 260) + '`');
    report('已拾取元素并填入输入框');
  });
  ui.previewDrawer.inert = true;
  on(ui.previewToggle, 'click', togglePreview);
  on(ui.previewSidebar, 'click', togglePreview);
  on(ui.previewClose, 'click', () => closePreview());
  on(ui.designMode, 'click', async () => {
    const enabled = !previewState.designMode;
    ui.designMode.disabled = true;
    try {
      showPreview(await preview.setDesignMode(enabled));
    } finally {
      ui.designMode.disabled = !previewState.url;
    }
  });
  on(ui.back, 'click', () => preview.goBack());
  on(ui.forward, 'click', () => preview.goForward());
  on(ui.reload, 'click', () => preview.reload());
  on(ui.external, 'click', () => preview.openExternal());
  on(ui.viewportMode, 'click', () => preview.setViewport(previewState.viewport === 'mobile' ? 'desktop' : 'mobile'));
  ui.address.addEventListener('input', () => { addressEdited = true; });
  ui.address.addEventListener('blur', () => { addressEdited = false; ui.address.value = previewState.url || ''; });
  ui.previewForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const url = ui.address.value.trim();
    if (!url) return;
    addressEdited = false;
    void run(() => preview.navigate(url))();
  });
  const viewportObserver = new ResizeObserver(scheduleBounds);
  viewportObserver.observe(ui.viewport);
  const nativeUiObserver = new MutationObserver(scheduleBounds);
  for (const element of document.querySelectorAll('body, #search-area, #playlist-panel, #fx-panel, #diy-panel, .modal-mask')) {
    nativeUiObserver.observe(element, { attributes: true, attributeFilter: ['class', 'style'] });
  }
  window.addEventListener('resize', scheduleBounds);
  ui.layout.addEventListener('transitionrun', () => {
    alignUntil = performance.now() + 340;
    scheduleBounds();
  });
  void run(async () => { showPreview(await preview.getState()); })();


  function dispose() {
    unsubscribePreview();
    unsubscribePick();
    viewportObserver.disconnect();
    nativeUiObserver.disconnect();
    window.removeEventListener('resize', scheduleBounds);
    cancelAnimationFrame(boundsFrame);
  }

  return { openUrl: openPreview, close: closePreview, toggle: togglePreview, get open() { return previewState.open; }, scheduleBounds, dispose };
}
