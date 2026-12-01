const { contextBridge, ipcRenderer, clipboard, webUtils } = require('electron');

contextBridge.exposeInMainWorld('desktopWindow', {
  isDesktop: true,
  minimize: () => ipcRenderer.invoke('desktop-window-minimize'),
  restore: () => ipcRenderer.invoke('desktop-window-restore'),
  toggleMaximize: () => ipcRenderer.invoke('desktop-window-toggle-maximize'),
  toggleFullscreen: () => ipcRenderer.invoke('desktop-window-toggle-fullscreen'),
  exitFullscreenWindowed: () => ipcRenderer.invoke('desktop-window-exit-fullscreen-windowed'),
  getState: () => ipcRenderer.invoke('desktop-window-get-state'),
  getGpuDiagnostics: () => ipcRenderer.invoke('mineradio-get-gpu-diagnostics'),
  getMemorySnapshot: () => ipcRenderer.invoke('mineradio-memory-get-snapshot'),
  configureMemoryReduct: (payload) => ipcRenderer.invoke('mineradio-memory-configure-auto', payload || {}),
  trimAppMemory: (payload) => ipcRenderer.invoke('mineradio-memory-trim-app', payload || {}),
  purgeSystemMemory: (payload) => ipcRenderer.invoke('mineradio-memory-purge-system', payload || {}),
  getCacheSettings: () => ipcRenderer.invoke('mineradio-cache-get-settings'),
  chooseCacheDirectory: () => ipcRenderer.invoke('mineradio-cache-choose-directory'),
  setCacheSettings: (payload) => ipcRenderer.invoke('mineradio-cache-set-settings', payload || {}),
  listWallpaperEngineProjects: (payload) => ipcRenderer.invoke('mineradio-wallpaper-engine-list', payload || {}),
  getWallpaperEngineProjectDetails: (id) => ipcRenderer.invoke('mineradio-wallpaper-engine-project-details', String(id || '')),
  openWallpaperEngineProjectDetails: (id, target) => ipcRenderer.invoke('mineradio-wallpaper-engine-open-project-details', {
    id: String(id || ''),
    target: target === 'workshop' ? 'workshop' : 'we',
  }),
  chooseWallpaperEngineDirectory: () => ipcRenderer.invoke('mineradio-wallpaper-engine-choose-directory'),
  chooseWallpaperEngineProjectFile: () => ipcRenderer.invoke('mineradio-wallpaper-engine-choose-project-file'),
  removeWallpaperEngineDirectory: (rootId) => ipcRenderer.invoke('mineradio-wallpaper-engine-remove-directory', String(rootId || '')),
  getWallpaperEngineRuntimeStatus: (payload) => ipcRenderer.invoke('mineradio-wallpaper-engine-runtime-status', payload || {}),
  startWallpaperEngineScene: (payload) => ipcRenderer.invoke('mineradio-wallpaper-engine-start-scene', payload || {}),
  reportWallpaperEngineCaptureResult: (payload) => ipcRenderer.invoke('mineradio-wallpaper-engine-capture-result', payload || {}),
  prepareWallpaperEngineGlassCapture: (payload) => ipcRenderer.invoke('mineradio-wallpaper-engine-prepare-glass-capture', payload || {}),
  activateWallpaperEngineDwmSurface: (payload) => ipcRenderer.invoke('mineradio-wallpaper-engine-activate-dwm-surface', payload || {}),
  updateWallpaperEngineGlassSurface: (payload) => ipcRenderer.send('mineradio-wallpaper-engine-glass-surface', payload || {}),
  updateWallpaperEngineVisualSettings: (payload) => ipcRenderer.send('mineradio-wallpaper-engine-visual-settings', payload || {}),
  reportWallpaperEnginePointerActivity: (payload) => ipcRenderer.send('mineradio-wallpaper-engine-pointer-activity', payload || {}),
  stopWallpaperEngineScene: (payload) => ipcRenderer.invoke('mineradio-wallpaper-engine-stop-scene', payload || {}),
  onWallpaperEngineHostBoundsChanged: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on('mineradio-wallpaper-engine-host-bounds-changed', listener);
    return () => ipcRenderer.removeListener('mineradio-wallpaper-engine-host-bounds-changed', listener);
  },
  listLocalMusicLibrary: () => ipcRenderer.invoke('mineradio-local-library-list'),
  readLocalMusicLyric: (localFileId) => ipcRenderer.invoke('mineradio-local-library-lyric', String(localFileId || '')),
  listBuiltInPlaylists: () => ipcRenderer.invoke('mineradio-built-in-playlists-list'),
  readBuiltInPlaylist: (id, options) => ipcRenderer.invoke('mineradio-built-in-playlist-page', String(id || ''), options || {}),
  createBuiltInPlaylist: (name) => ipcRenderer.invoke('mineradio-built-in-playlist-create', String(name || '')),
  renameBuiltInPlaylist: (id, name) => ipcRenderer.invoke('mineradio-built-in-playlist-rename', String(id || ''), String(name || '')),
  deleteBuiltInPlaylist: (id) => ipcRenderer.invoke('mineradio-built-in-playlist-delete', String(id || '')),
  addBuiltInPlaylistTrack: (id, track) => ipcRenderer.invoke('mineradio-built-in-playlist-add-track', String(id || ''), track || {}),
  removeBuiltInPlaylistTrack: (id, index) => ipcRenderer.invoke('mineradio-built-in-playlist-remove-track', String(id || ''), Number(index)),
  reorderBuiltInPlaylistTrack: (id, fromIndex, toIndex) => ipcRenderer.invoke('mineradio-built-in-playlist-reorder-track', String(id || ''), Number(fromIndex), Number(toIndex)),
  importLocalMusicFiles: async (files) => {
    const entries = [];
    for (const file of Array.from(files || [])) {
      let filePath = '';
      try {
        filePath = webUtils && typeof webUtils.getPathForFile === 'function' ? webUtils.getPathForFile(file) : '';
      } catch (_) {}
      if (!filePath) continue;
      entries.push({
        path: filePath,
        relativePath: String(file && (file.webkitRelativePath || file.name) || ''),
      });
    }
    if (!entries.length) return { ok: false, count: 0, tracks: [], error: 'NO_AUTHORIZED_LOCAL_AUDIO' };
    const authorization = await ipcRenderer.invoke('mineradio-local-library-authorize', { files: entries });
    if (!authorization || authorization.ok !== true || !authorization.token) return authorization;
    return ipcRenderer.invoke('mineradio-local-library-import', { token: authorization.token });
  },
  readLyricCache: (key) => ipcRenderer.invoke('mineradio-cache-read-lyric', key || ''),
  writeLyricCache: (key, payload) => ipcRenderer.invoke('mineradio-cache-write-lyric', key || '', payload || {}),
  close: (behavior) => ipcRenderer.invoke('desktop-window-close', behavior),
  getCloseBehavior: () => ipcRenderer.invoke('desktop-window-get-close-behavior'),
  setCloseBehavior: (behavior) => ipcRenderer.invoke('desktop-window-set-close-behavior', behavior),
  getLoginEasterEggStatus: () => ipcRenderer.invoke('mineradio-login-easter-egg-status'),
  unlockLoginEasterEgg: (value) => ipcRenderer.invoke('mineradio-login-easter-egg-unlock', String(value || '')),
  resetLoginEasterEgg: () => ipcRenderer.invoke('mineradio-login-easter-egg-reset'),
  openNeteaseMusicLogin: () => ipcRenderer.invoke('netease-music-open-login'),
  clearNeteaseMusicLogin: () => ipcRenderer.invoke('netease-music-clear-login'),
  openQQMusicLogin: (options) => ipcRenderer.invoke('qq-music-open-login', options || {}),
  clearQQMusicLogin: () => ipcRenderer.invoke('qq-music-clear-login'),
  openKugouMusicLogin: (options) => ipcRenderer.invoke('kugou-music-open-login', options || {}),
  clearKugouMusicLogin: () => ipcRenderer.invoke('kugou-music-clear-login'),
  clearQishuiMusicLogin: () => ipcRenderer.invoke('qishui-music-clear-login'),
  openUpdatePage: (url) => ipcRenderer.invoke('mineradio-open-update-page', String(url || '')),
  restartApp: () => ipcRenderer.invoke('mineradio-restart-app'),
  configureGlobalHotkeys: (bindings) => ipcRenderer.invoke('mineradio-hotkeys-configure-global', bindings || []),
  copyText: (text) => {
    clipboard.writeText(String(text || ''));
    return { ok: true };
  },
  readText: () => ({ ok: true, text: clipboard.readText() || '' }),
  exportJsonFile: (payload) => ipcRenderer.invoke('mineradio-export-json-file', payload || {}),
  exportLoginCookie: (provider) => ipcRenderer.invoke('mineradio-export-login-cookie', provider || ''),
  importJsonFile: () => ipcRenderer.invoke('mineradio-import-json-file'),
  readCurrentFxAutosaveSync: () => ipcRenderer.sendSync('mineradio-current-fx-autosave-read-sync'),
  saveCurrentFxAutosaveSync: (payload) => ipcRenderer.sendSync('mineradio-current-fx-autosave-save-sync', payload || {}),
  saveCurrentFxAutosave: (payload) => ipcRenderer.invoke('mineradio-current-fx-autosave-save', payload || {}),
  onGlobalHotkey: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on('mineradio-global-hotkey', listener);
    return () => ipcRenderer.removeListener('mineradio-global-hotkey', listener);
  },
  setDesktopLyricsEnabled: (enabled, payload) => ipcRenderer.invoke('mineradio-desktop-lyrics-set-enabled', !!enabled, payload || {}),
  updateDesktopLyrics: (payload) => ipcRenderer.invoke('mineradio-desktop-lyrics-update', payload || {}),
  onDesktopLyricsLockState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on('mineradio-desktop-lyrics-lock-state', listener);
    return () => ipcRenderer.removeListener('mineradio-desktop-lyrics-lock-state', listener);
  },
  onDesktopLyricsEnabledState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on('mineradio-desktop-lyrics-enabled-state', listener);
    return () => ipcRenderer.removeListener('mineradio-desktop-lyrics-enabled-state', listener);
  },
  setWallpaperMode: (enabled, payload) => ipcRenderer.invoke('mineradio-wallpaper-set-enabled', !!enabled, payload || {}),
  updateWallpaperMode: (payload) => ipcRenderer.invoke('mineradio-wallpaper-update', payload || {}),
  getWallpaperModeStatus: () => ipcRenderer.invoke('mineradio-wallpaper-get-status'),
  requestGestureCameraPermission: () => ipcRenderer.invoke('mineradio-gesture-camera-request-permission'),
  updateDesktopIconShields: (payload) => ipcRenderer.send('mineradio-full-desktop-icon-shields', payload || {}),
  setDesktopSoftwareLocked: (locked) => ipcRenderer.invoke('mineradio-full-desktop-set-software-lock', locked === true),
  setDesktopIconsVisible: (visible) => ipcRenderer.invoke('mineradio-full-desktop-set-icons-visible', visible !== false),
  requestDesktopKeyboardFocus: (reason) => ipcRenderer.invoke(
    'mineradio-full-desktop-request-keyboard-focus',
    String(reason || 'renderer-pointerdown').slice(0, 80)
  ),
  updateDesktopPointerRoute: (payload) => ipcRenderer.send('mineradio-full-desktop-pointer-route', {
    overSoftwareUi: payload && payload.overSoftwareUi === true,
    overDesktopControls: payload && payload.overDesktopControls === true,
  }),
  onWallpaperModeState: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload || {});
    ipcRenderer.on('mineradio-wallpaper-runtime-state', listener);
    return () => ipcRenderer.removeListener('mineradio-wallpaper-runtime-state', listener);
  },
  onStateChange: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('desktop-window-state', listener);
    return () => ipcRenderer.removeListener('desktop-window-state', listener);
  },
});

function subscribeStudioEvent(channel, callback) {
  if (typeof callback !== 'function') throw new TypeError('Expected a callback');
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('studioAgent', {
  scanAgentSessions: () => ipcRenderer.invoke('studio-agent:history-scan-agent'),
  importAgentSession: (payload) => ipcRenderer.invoke('studio-agent:history-import-agent', payload),
  listAcpSessions: (payload) => ipcRenderer.invoke('studio-agent:history-list-acp', payload),
  importAcpSession: (payload) => ipcRenderer.invoke('studio-agent:history-import-acp', payload),
  importChatGptFile: (payload) => ipcRenderer.invoke('studio-agent:history-import-chatgpt', payload),
  bootstrap: () => ipcRenderer.invoke('studio-agent:bootstrap'),
  pickFolder: () => ipcRenderer.invoke('studio-agent:project-pick-folder'),
  createProject: (payload) => ipcRenderer.invoke('studio-agent:project-create', payload),
  deleteProject: (projectId) => ipcRenderer.invoke('studio-agent:project-delete', projectId),
  createThread: (payload) => ipcRenderer.invoke('studio-agent:thread-create', payload),
  readThread: (threadId) => ipcRenderer.invoke('studio-agent:thread-read', threadId),
  updateThread: (threadId, patch) => ipcRenderer.invoke('studio-agent:thread-update', { threadId, patch }),
  deleteThread: (threadId) => ipcRenderer.invoke('studio-agent:thread-delete', threadId),
  sendTurn: (payload) => ipcRenderer.invoke('studio-agent:turn-send', payload),
  editAndResend: (payload) => ipcRenderer.invoke('studio-agent:message-edit-resend', payload),
  regenerateTurn: (threadId) => ipcRenderer.invoke('studio-agent:turn-regenerate', { threadId }),
  interruptTurn: (threadId) => ipcRenderer.invoke('studio-agent:turn-interrupt', { threadId }),
  respondRequest: (requestId, response) => ipcRenderer.invoke('studio-agent:request-respond', { requestId, response }),
  spawnSubagent: (payload) => ipcRenderer.invoke('studio-agent:subagent-spawn', payload),
  cancelSubagent: (threadId) => ipcRenderer.invoke('studio-agent:subagent-cancel', { threadId }),
  updateSettings: (patch) => ipcRenderer.invoke('studio-agent:settings-update', patch),
  refreshCapabilities: () => ipcRenderer.invoke('studio-agent:capabilities-refresh'),
  fetchOpenAiModels: (payload) => ipcRenderer.invoke('studio-agent:openai-fetch-models', payload),
  launchAcpLogin: () => ipcRenderer.invoke('studio-agent:acp-login'),
  pickAttachments: () => ipcRenderer.invoke('studio-agent:attachment-pick'),
  saveDroppedAttachment: (payload) => ipcRenderer.invoke('studio-agent:attachment-save', payload),
  getAttachmentPreview: (payload) => ipcRenderer.invoke('studio-agent:attachment-preview', payload),
  cancelQueuedMessage: (payload) => ipcRenderer.invoke('studio-agent:queue-cancel', payload),
  steerQueuedMessage: (payload) => ipcRenderer.invoke('studio-agent:queue-steer', payload),
  forkThread: (payload) => ipcRenderer.invoke('studio-agent:thread-fork', payload),
  clearThread: (threadId) => ipcRenderer.invoke('studio-agent:thread-clear', { threadId }),
  compactThread: (threadId) => ipcRenderer.invoke('studio-agent:thread-compact', { threadId }),
  searchProjectFiles: (payload) => ipcRenderer.invoke('studio-agent:files-search', payload),
  openProjectFile: (payload) => ipcRenderer.invoke('studio-agent:file-open', payload),
  readProjectFile: (payload) => ipcRenderer.invoke('studio-agent:file-read', payload),
  listOpenInTargets: () => ipcRenderer.invoke('studio-agent:open-in-targets'),
  openProjectIn: (payload) => ipcRenderer.invoke('studio-agent:project-open-in', payload),
  getGitInfo: (payload) => ipcRenderer.invoke('studio-agent:git-info', payload),
  getGitDiff: (payload) => ipcRenderer.invoke('studio-agent:git-diff', payload),
  createWorktreeThread: (payload) => ipcRenderer.invoke('studio-agent:worktree-thread-create', payload),
  removeWorktree: (payload) => ipcRenderer.invoke('studio-agent:worktree-remove', payload),
  saveDraft: (payload) => ipcRenderer.invoke('studio-agent:draft-save', payload),
  listStashes: (projectId) => ipcRenderer.invoke('studio-agent:stash-list', projectId),
  saveStash: (payload) => ipcRenderer.invoke('studio-agent:stash-save', payload),
  deleteStash: (stashId) => ipcRenderer.invoke('studio-agent:stash-delete', stashId),
  updateProjectScripts: (payload) => ipcRenderer.invoke('studio-agent:project-scripts-update', payload),
  runProjectScript: (payload) => ipcRenderer.invoke('studio-agent:script-run', payload),
  stopProjectScript: (payload) => ipcRenderer.invoke('studio-agent:script-stop', payload),
  listScriptRuns: (projectId) => ipcRenderer.invoke('studio-agent:script-runs-list', projectId),
  terminalAttach: (payload) => ipcRenderer.invoke('studio-agent:terminal-attach', payload),
  terminalWrite: (payload) => ipcRenderer.invoke('studio-agent:terminal-write', payload),
  terminalResize: (payload) => ipcRenderer.invoke('studio-agent:terminal-resize', payload),
  terminalClear: (payload) => ipcRenderer.invoke('studio-agent:terminal-clear', payload),
  terminalClose: (payload) => ipcRenderer.invoke('studio-agent:terminal-close', payload),
  listPullRequests: (payload) => ipcRenderer.invoke('studio-agent:pr-list', payload),
  listIssues: (payload) => ipcRenderer.invoke('studio-agent:issues-list', payload),
  readIssue: (payload) => ipcRenderer.invoke('studio-agent:issue-detail', payload),
  commentOnIssue: (payload) => ipcRenderer.invoke('studio-agent:issue-comment', payload),
  setIssueState: (payload) => ipcRenderer.invoke('studio-agent:issue-set-state', payload),
  runGitAction: (payload) => ipcRenderer.invoke('studio-agent:git-stacked-action', payload),
  listScheduledTasks: () => ipcRenderer.invoke('studio-agent:scheduled-tasks-list'),
  upsertScheduledTask: (payload) => ipcRenderer.invoke('studio-agent:scheduled-task-upsert', payload),
  setScheduledTaskEnabled: (payload) => ipcRenderer.invoke('studio-agent:scheduled-task-set-enabled', payload),
  deleteScheduledTask: (payload) => ipcRenderer.invoke('studio-agent:scheduled-task-delete', payload),
  runScheduledTaskNow: (payload) => ipcRenderer.invoke('studio-agent:scheduled-task-run-now', payload),
  getT3Settings: () => ipcRenderer.invoke('studio-agent:t3-settings-get'),
  updateT3Settings: (patch) => ipcRenderer.invoke('studio-agent:t3-settings-update', patch),
  onEvent: (callback) => subscribeStudioEvent('studio-agent:event', callback),
  onTypingCadence: (callback) => subscribeStudioEvent('studio-typing:cadence', callback),
});

contextBridge.exposeInMainWorld('studioPreview', {
  open: (options) => ipcRenderer.invoke('studio-preview:open', options),
  close: () => ipcRenderer.invoke('studio-preview:close'),
  setBounds: (bounds) => ipcRenderer.invoke('studio-preview:set-bounds', bounds),
  navigate: (url) => ipcRenderer.invoke('studio-preview:navigate', url),
  reload: () => ipcRenderer.invoke('studio-preview:reload'),
  goBack: () => ipcRenderer.invoke('studio-preview:go-back'),
  goForward: () => ipcRenderer.invoke('studio-preview:go-forward'),
  setViewport: (viewport) => ipcRenderer.invoke('studio-preview:set-viewport', viewport),
  openExternal: () => ipcRenderer.invoke('studio-preview:open-external'),
  getState: () => ipcRenderer.invoke('studio-preview:get-state'),
  setDesignMode: (enabled) => ipcRenderer.invoke('studio-preview:design-mode', Boolean(enabled)),
  onElementPicked: (callback) => subscribeStudioEvent('studio-preview:element-picked', callback),
  onState: (callback) => subscribeStudioEvent('studio-preview:state', callback),
});

window.addEventListener('DOMContentLoaded', () => {
  document.documentElement.classList.add('desktop-shell-root');
  document.body.classList.add('desktop-shell');
});
