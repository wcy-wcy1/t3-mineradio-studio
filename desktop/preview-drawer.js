'use strict';

const { randomUUID } = require('node:crypto');

const MOBILE_WIDTH = 390;
const DESIGN_PICK_PREFIX = '__MR_DESIGN_PICK__:';
const MAX_DESIGN_PICK_BYTES = 8 * 1024;
const DESIGN_STYLE_KEYS = ['color', 'backgroundColor', 'fontSize', 'fontFamily', 'padding', 'borderRadius', 'display'];

function computePreviewBounds(bounds, viewport, windowBounds = {}) {
  const round = (value) => Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  const maximum = (value) => Number.isFinite(value) ? round(value) : Number.MAX_SAFE_INTEGER;
  const x = Math.min(round(bounds?.x), maximum(windowBounds.width));
  const y = Math.min(round(bounds?.y), maximum(windowBounds.height));
  const width = Math.min(round(bounds?.width), maximum(windowBounds.width) - x);
  const height = Math.min(round(bounds?.height), maximum(windowBounds.height) - y);

  if (viewport !== 'mobile') return { x, y, width, height };
  const mobileWidth = Math.min(MOBILE_WIDTH, width);
  return { x: x + Math.floor((width - mobileWidth) / 2), y, width: mobileWidth, height };
}

function previewUrl(value, allowBareHost = false) {
  if (typeof value !== 'string') return '';
  let input = value.trim();
  if (!input || /[\u0000-\u0020\\]/.test(input)) return '';
  if (allowBareHost && /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[\da-f:]+\])(?::\d+)?(?:[/?#]|$)/i.test(input)) {
    input = 'http://' + input;
  }
  if (!/^https?:\/\//i.test(input)) return '';
  try {
    const url = new URL(input);
    return url.username || url.password ? '' : url.href;
  } catch {
    return '';
  }
}

function parseDesignPickPayload(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_DESIGN_PICK_BYTES ||
      Buffer.byteLength(raw) > MAX_DESIGN_PICK_BYTES) return null;
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      typeof input.tag !== 'string' || !/^[a-z][a-z0-9:_-]{0,63}$/i.test(input.tag)) return null;

  const clean = (value, limit) => typeof value === 'string'
    ? value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ').slice(0, limit).trim() : '';
  const dimension = value => Number.isFinite(value) ? Math.min(10_000_000, Math.max(0, value)) : 0;
  const pageUrl = typeof input.pageUrl === 'string' && input.pageUrl.length <= 2048 ? previewUrl(input.pageUrl) : '';
  if (!pageUrl) return null;
  return {
    tag: input.tag.toLowerCase(),
    id: clean(input.id, 128),
    classes: Array.isArray(input.classes) ? input.classes.slice(0, 16).map(value => clean(value, 96)).filter(Boolean) : [],
    selector: clean(input.selector, 512),
    textSnippet: clean(input.textSnippet, 280),
    rect: { width: dimension(input.rect?.width), height: dimension(input.rect?.height) },
    styles: Object.fromEntries(DESIGN_STYLE_KEYS.map(key => [key, clean(input.styles?.[key], 256)])),
    htmlSnippet: clean(input.htmlSnippet, 600),
    pageUrl,
  };
}

// Serialized into the preview page. Keep all DOM code independent of the main process.
function installDesignPicker(messagePrefix, styleKeys, maxBytes) {
  const cleanupKey = '__mrDesignPickerCleanup';
  if (typeof window[cleanupKey] === 'function') window[cleanupKey]();
  if (!messagePrefix || !document.documentElement) return;

  const overlay = document.createElement('div');
  const label = document.createElement('div');
  overlay.id = '__mr_design_hl';
  Object.assign(overlay.style, {
    position: 'fixed', pointerEvents: 'none', zIndex: '2147483647', border: '2px solid #6366f1',
    background: 'rgb(99 102 241 / 14%)', boxSizing: 'border-box', display: 'none',
  });
  Object.assign(label.style, {
    position: 'absolute', left: '0', padding: '3px 6px', borderRadius: '4px', pointerEvents: 'none',
    background: '#4338ca', color: '#fff', font: '12px/16px sans-serif', whiteSpace: 'nowrap',
  });
  overlay.append(label);
  document.documentElement.append(overlay);

  const tagOf = element => element.localName.toLowerCase();
  const selectorFor = element => {
    if (element.id) return '#' + CSS.escape(element.id);
    const parts = [];
    for (let current = element; current && parts.length < 8; current = current.parentElement) {
      if (current.id) {
        parts.unshift('#' + CSS.escape(current.id));
        break;
      }
      const tag = CSS.escape(tagOf(current));
      const classes = [...current.classList].slice(0, 4).map(name => '.' + CSS.escape(name)).join('');
      const selector = tag + classes;
      if (current.getRootNode().querySelectorAll(selector).length === 1) {
        parts.unshift(selector);
        break;
      }
      let position = 1;
      for (let sibling = current.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        if (sibling.localName === current.localName) position++;
      }
      parts.unshift(selector + ':nth-of-type(' + position + ')');
    }
    return parts.join(' > ').slice(0, 512);
  };
  const targetOf = event => event.isTrusted && event.composedPath().find(node => node instanceof Element);

  function move(event) {
    const element = targetOf(event);
    if (!element || overlay.contains(element)) return;
    const { top, left, width, height } = element.getBoundingClientRect();
    Object.assign(overlay.style, {
      top: top + 'px', left: left + 'px', width: width + 'px', height: height + 'px', display: 'block',
    });
    const primaryClass = element.classList[0];
    label.textContent = (tagOf(element) + (primaryClass ? '.' + primaryClass : '')).slice(0, 80) +
      ' · ' + Math.round(width) + '×' + Math.round(height);
    label.style.top = top >= 24 ? '-24px' : '0';
  }

  function pick(event) {
    const element = targetOf(event);
    if (!element || overlay.contains(element)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const { width, height } = element.getBoundingClientRect();
    const computed = getComputedStyle(element);
    const payload = {
      tag: tagOf(element),
      id: element.id.slice(0, 128),
      classes: [...element.classList].slice(0, 16).map(name => name.slice(0, 96)),
      selector: selectorFor(element),
      textSnippet: (element.textContent || '').slice(0, 600).replace(/\s+/g, ' ').trim().slice(0, 280),
      rect: { width, height },
      styles: Object.fromEntries(styleKeys.map(key => [key, computed[key].slice(0, 256)])),
      htmlSnippet: element.outerHTML.slice(0, 600),
      pageUrl: location.href,
    };
    let raw = JSON.stringify(payload);
    if (new TextEncoder().encode(raw).length > maxBytes) {
      for (const key of ['classes', 'styles', 'htmlSnippet', 'textSnippet']) delete payload[key];
      raw = JSON.stringify(payload);
    }
    cleanup();
    console.info(messagePrefix + raw);
  }

  function cleanup() {
    window.removeEventListener('mousemove', move, true);
    window.removeEventListener('click', pick, true);
    overlay.remove();
    delete window[cleanupKey];
  }
  window[cleanupKey] = cleanup;
  window.addEventListener('mousemove', move, true);
  window.addEventListener('click', pick, true);
}

function createPreviewDrawer({ win, ipcMain, shell, isTrustedSender }) {
  const { WebContentsView } = require('electron');
  let view;
  let bounds;
  let navigation = 0;
  let open = false;
  let viewport = 'desktop';
  let url = '';
  let title = '';
  let error = '';
  let designMode = false;
  let designPickToken = '';
  const handlers = [];

  function contents() {
    return view && !view.webContents.isDestroyed() ? view.webContents : null;
  }

  function state() {
    const web = contents();
    return {
      open, url, title, viewport, error, designMode,
      loading: Boolean(web?.isLoadingMainFrame()),
      canGoBack: Boolean(web?.navigationHistory.canGoBack()),
      canGoForward: Boolean(web?.navigationHistory.canGoForward()),
    };
  }

  function publish() {
    const current = state();
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('studio-preview:state', current);
    return current;
  }

  function layout() {
    if (!open || !view || win.isDestroyed()) return;
    const next = computePreviewBounds(bounds, viewport, win.getContentBounds());
    if (next.width && next.height) view.setBounds(next);
    view.setVisible(Boolean(next.width && next.height));
  }

  function runDesignPicker(web, messagePrefix = '') {
    const script = '(' + installDesignPicker.toString() + ')(' + JSON.stringify(messagePrefix) + ', ' +
      JSON.stringify(DESIGN_STYLE_KEYS) + ', ' + MAX_DESIGN_PICK_BYTES + ')';
    void web.executeJavaScript(script).catch(() => {});
  }

  function armDesignPicker(web) {
    designPickToken = DESIGN_PICK_PREFIX + randomUUID() + ':';
    runDesignPicker(web, designPickToken);
  }

  function onDesignMessage(details, _level, legacyMessage) {
    const web = contents();
    const message = details.message ?? legacyMessage;
    if (!web || !designMode || !designPickToken || (details.frame && details.frame !== web.mainFrame) ||
        typeof message !== 'string' || !message.startsWith(designPickToken)) return;
    if (message.length > designPickToken.length + MAX_DESIGN_PICK_BYTES) return;
    const payload = parseDesignPickPayload(message.slice(designPickToken.length));
    if (!payload || payload.pageUrl !== previewUrl(web.getURL())) return;
    setDesignMode(false);
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('studio-preview:element-picked', payload);
    }
  }

  function setDesignMode(enabled) {
    const web = contents();
    const next = Boolean(enabled && open && web);
    if (designMode !== next) {
      designMode = next;
      if (next) {
        web.on('console-message', onDesignMessage);
        armDesignPicker(web);
      } else {
        designPickToken = '';
        web?.removeListener('console-message', onDesignMessage);
        if (web) runDesignPicker(web);
      }
    }
    return publish();
  }

  function close() {
    if (open) {
      open = false;
      if (!win.isDestroyed()) win.contentView.removeChildView(view);
    }
    return setDesignMode(false);
  }

  function ensureView() {
    if (contents()) return view.webContents;
    const attached = open;
    if (attached && view) win.contentView.removeChildView(view);
    view = new WebContentsView({
      webPreferences: {
        partition: 'persist:studio-preview',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    if (attached) win.contentView.addChildView(view);
    const web = view.webContents;
    if (designMode) web.on('console-message', onDesignMessage);
    view.setBackgroundColor('#ffffff');
    web.session.setPermissionCheckHandler(() => false);
    web.session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    web.setWindowOpenHandler(() => ({ action: 'deny' }));
    function guardNavigation(event, target) {
      if (!previewUrl(event.url || target)) event.preventDefault();
    }
    web.on('will-navigate', guardNavigation);
    web.on('will-redirect', guardNavigation);
    web.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.control && input.shift && input.code === 'KeyP') {
        event.preventDefault();
        close();
      }
    });
    web.on('did-start-navigation', (event, target, inPage, mainFrame) => {
      if (!(event.isMainFrame ?? mainFrame) || (event.isSameDocument ?? inPage)) return;
      designPickToken = '';
      error = '';
      url = previewUrl(event.url || target) || url;
      title = '';
      publish();
    });
    function commitNavigation(target) {
      url = previewUrl(target) || url;
      error = '';
      title = web.getTitle();
      publish();
    }
    web.on('did-navigate', (_event, target) => commitNavigation(target));
    web.on('did-navigate-in-page', (_event, target, mainFrame) => {
      if (mainFrame) commitNavigation(target);
    });
    web.on('page-title-updated', (_event, nextTitle) => {
      title = nextTitle;
      publish();
    });
    web.on('did-start-loading', publish);
    web.on('did-stop-loading', publish);
    web.on('did-finish-load', () => {
      if (designMode && web === contents()) armDesignPicker(web);
    });
    web.on('did-fail-load', (_event, code, description, _target, mainFrame) => {
      if (!mainFrame || code === -3) return;
      error = description;
      publish();
    });
    web.on('render-process-gone', (_event, details) => {
      error = details.reason;
      publish();
    });
    return web;
  }

  function navigate(input) {
    const nextUrl = previewUrl(input, true);
    if (!nextUrl) throw new Error('请输入有效的 HTTP 或 HTTPS 地址');
    const web = ensureView();
    const attempt = ++navigation;
    url = nextUrl;
    title = '';
    error = '';
    web.loadURL(nextUrl).catch((loadError) => {
      if (navigation !== attempt || web.isDestroyed() || /ERR_ABORTED/.test(loadError.message)) return;
      error ||= loadError.code || loadError.message;
      publish();
    });
    return publish();
  }

  function setViewport(value) {
    if (value !== 'desktop' && value !== 'mobile') throw new Error('无效的预览视口');
    viewport = value;
    layout();
    return publish();
  }

  const actions = {
    open(options = {}) {
      if (options.url && !previewUrl(options.url, true)) throw new Error('请输入有效的 HTTP 或 HTTPS 地址');
      if (options.viewport !== undefined) setViewport(options.viewport);
      if (options.bounds) bounds = options.bounds;
      ensureView();
      if (!open) {
        win.contentView.addChildView(view);
        open = true;
      }
      layout();
      return options.url ? navigate(options.url) : publish();
    },
    close,
    'set-bounds': (value) => { bounds = value; layout(); return true; },
    navigate,
    reload() {
      if (error && url) return navigate(url);
      contents()?.reload();
      return state();
    },
    'go-back'() {
      const history = contents()?.navigationHistory;
      if (history?.canGoBack()) history.goBack();
      return state();
    },
    'go-forward'() {
      const history = contents()?.navigationHistory;
      if (history?.canGoForward()) history.goForward();
      return state();
    },
    'set-viewport': setViewport,
    'design-mode': enabled => setDesignMode(Boolean(enabled)),
    'open-external': () => {
      const target = previewUrl(url);
      return target ? shell.openExternal(target) : undefined;
    },
    'get-state': state,
  };

  for (const [action, handle] of Object.entries(actions)) {
    const channel = 'studio-preview:' + action;
    ipcMain.handle(channel, (event, value) => {
      if (win.isDestroyed() || event.sender !== win.webContents || !event.senderFrame ||
          event.senderFrame !== win.webContents.mainFrame || (isTrustedSender && !isTrustedSender(event))) {
        throw new Error('Unauthorized preview IPC sender');
      }
      return handle(value);
    });
    handlers.push(channel);
  }
  win.on('resize', layout);

  return {
    close,
    dispose() {
      close();
      win.removeListener('resize', layout);
      for (const channel of handlers) ipcMain.removeHandler(channel);
      contents()?.close();
      view = null;
    },
  };
}

module.exports = { computePreviewBounds, createPreviewDrawer, previewUrl, parseDesignPickPayload };
