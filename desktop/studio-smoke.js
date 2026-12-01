'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFile, execFileSync, spawn } = require('node:child_process');
const { computePreviewBounds, previewUrl } = require('./preview-drawer');

const root = path.resolve(__dirname, '..');
const newAgentMethods = [
  'cancelQueuedMessage', 'steerQueuedMessage', 'forkThread', 'clearThread', 'compactThread', 'searchProjectFiles', 'openProjectFile',
  'getGitInfo', 'getGitDiff', 'createWorktreeThread', 'removeWorktree', 'saveDraft', 'listStashes',
  'saveStash', 'deleteStash', 'updateProjectScripts', 'runProjectScript', 'stopProjectScript', 'listScriptRuns', 'onTypingCadence',
];
const newPreviewMethods = ['setDesignMode', 'onElementPicked'];

function testBounds() {
  const bounds = { x: 500, y: 60, width: 440, height: 641 };
  const windowBounds = { width: 1000, height: 720 };
  assert.deepEqual(computePreviewBounds(bounds, 'desktop', windowBounds), bounds);
  assert.deepEqual(computePreviewBounds(bounds, 'mobile', windowBounds), { ...bounds, x: 525, width: 390 });
  assert.deepEqual(computePreviewBounds(bounds, 'mobile', { width: 680, height: 600 }),
    { x: 500, y: 60, width: 180, height: 540 });
  assert.deepEqual(computePreviewBounds({ x: -7, y: 4.7, width: Infinity, height: 40.8 }, 'desktop', { width: 20, height: 24 }),
    { x: 0, y: 5, width: 0, height: 19 });
  assert.deepEqual(computePreviewBounds(bounds, 'mobile', { width: 0, height: 0 }),
    { x: 0, y: 0, width: 0, height: 0 });
  assert.deepEqual(computePreviewBounds(null, 'desktop'), { x: 0, y: 0, width: 0, height: 0 });

  assert.equal(previewUrl('localhost:8080/preview', true), 'http://localhost:8080/preview');
  assert.equal(previewUrl('127.0.0.1:3000', true), 'http://127.0.0.1:3000/');
  assert.equal(previewUrl('example.org', true), 'http://example.org/');
  assert.equal(previewUrl('https://example.org/app', true), 'https://example.org/app');
  for (const url of ['file:///C:/Users', 'javascript:alert(1)', 'data:text/html,hello', 'https://name:pass@example.org']) {
    assert.equal(previewUrl(url, true), '');
  }
  console.log('Preview geometry and URL validation passed.');
}

function testSources() {
  const moduleDir = 'public/studio/modules';
  const studioSources = ['public/studio', moduleDir].flatMap((dir) => fs.readdirSync(path.join(root, dir))
    .filter((file) => file.endsWith('.js')).map((file) => dir + '/' + file));
  const entries = ['desktop/main.js', 'desktop/preload.js', 'desktop/preview-drawer.js', 'desktop/studio-smoke.js'];
  for (const file of [...entries, ...studioSources]) {
    execFileSync(process.execPath, ['--check', file], { cwd: root, stdio: 'inherit' });
  }
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  assert.match(read('public/index.html'), /<head>[\s\S]*?href="studio\/studio\.css"[\s\S]*?<\/head>/);
  assert.match(read('public/index.html'), /src="js\/index-loader\.js"><\/script>\s*<script type="module" src="studio\/studio\.js">/);
  const preload = read('desktop/preload.js');
  for (const name of ['desktopWindow', 'studioAgent', 'studioPreview']) {
    assert.ok(preload.includes("exposeInMainWorld('" + name + "'"));
  }
  const agentBridge = preload.split("exposeInMainWorld('studioAgent', {")[1].split('\n});')[0];
  for (const name of ['editAndResend', 'regenerateTurn', 'refreshCapabilities', 'fetchOpenAiModels', 'launchAcpLogin', ...newAgentMethods]) {
    assert.match(agentBridge, new RegExp('\\b' + name + ':'));
  }
  const previewBridge = preload.split("exposeInMainWorld('studioPreview', {")[1].split('\n});')[0];
  for (const name of newPreviewMethods) assert.match(previewBridge, new RegExp('\\b' + name + ':'));
  for (const name of ['diff-panel.js', 'scripts-drawer.js', 'markdown.js', 'command-palette.js', 'stage-aura.js', 'composer.js']) {
    assert.doesNotMatch(read(moduleDir + '/' + name), /\binnerHTML\b/);
  }
  const main = read('desktop/main.js');
  assert.match(main, /registerAgentIpc\(\{[^\n]*\bshell,\s*isTrustedSender: isTrustedMainWindowIpc/);
  assert.doesNotMatch(read(moduleDir + '/highlight.js'), /\binnerHTML\b/);
  assert.match(main, /getMineWebContents\(win\)\.on\('context-menu',/);
  assert.match(main, /preload: path\.join\(__dirname, 'preload\.js'\)/);
  assert.match(main, /frame: false,[\s\S]*?transparent: true,[\s\S]*?backgroundColor: '#00000000'/);
  assert.doesNotMatch(main, /studio-fusion|studio-shell-preload|studio-bar|mineView|t3-connect|new WebContentsView/);
  const styles = read('public/studio/studio.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(styles, /\bscrollbar-width\s*:/);
  assert.match(styles, /::-webkit-scrollbar-thumb\s*\{/);
  assert.match(styles, /(?:^|[\s{;])user-select:\s*text\b/);
  for (const role of ['assistant', 'user']) {
    const message = '\\.mr-message\\[data-role="' + role + '"\\]';
    assert.match(styles, new RegExp(message + '\\s*\\{[^}]*border:\\s*0\\b'));
    const mist = styles.match(new RegExp(message + '::before\\s*\\{([^}]*)\\}'))?.[1];
    assert.match(mist, /radial-gradient\([\s\S]*46%[\s\S]*76%[\s\S]*transparent 100%/);
    assert.doesNotMatch(mist, /filter\s*:/);
  }
  assert.match(styles, /\.mr-markdown\s+pre\s+code[\s\S]*?background:\s*transparent/);
  assert.doesNotMatch(styles, /\.mr-send\[data-busy\]|\.mr-thread-del/);
  const css = styles.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '');
  let depth = 0;
  for (const brace of css.matchAll(/[{}]/g)) {
    depth += brace[0] === '{' ? 1 : -1;
    assert.ok(depth >= 0, 'Studio CSS contains an unexpected closing brace');
  }
  assert.equal(depth, 0, 'Studio CSS contains an unclosed rule');
  console.log('JavaScript syntax, Studio CSS structure, and single-DOM source checks passed.');
}

async function checkTypingStage(web) {
  const thread = await web.executeJavaScript(`(async () => {
    const agent = window.studioAgent;
    const { projects } = await agent.bootstrap();
    const thread = await agent.createThread({ projectId: projects[0].id, title: 'Smoke typing stage' });
    const row = () => document.querySelector('[data-thread-id="' + CSS.escape(thread.id) + '"]');
    for (let i = 0; i < 60 && !row(); i++) await new Promise(requestAnimationFrame);
    row().querySelector('.mr-thread-main').click();
    for (let i = 0; i < 60 && row()?.getAttribute('aria-current') !== 'true'; i++) {
      await new Promise(requestAnimationFrame);
    }
    if (row()?.getAttribute('aria-current') !== 'true') throw new Error('Typing smoke thread was not selected');
    return thread;
  })()`);
  const tap = () => web.emit('before-input-event', { preventDefault() {} },
    { type: 'keyDown', code: 'KeyA', key: 'Process' });
  try {
    tap();
    const visible = await web.executeJavaScript(`(async () => {
      const root = document.getElementById('mr-studio-root');
      const layer = root.querySelector('.mr-stage-aura-typing');
      const meteors = [...root.querySelectorAll('.mr-stage-aura .mr-typing-sky .mr-typing-meteor')];
      if (root.querySelector('.mr-typing-dock-halo, .mr-typing-pulse-halo, .mr-typing-ember, .mr-typing-field, .mr-typing-drip')) return false;
      for (let i = 0; i < 45; i++) {
        const opacity = Number(getComputedStyle(layer).opacity);
        const flow = window.getMineradioTypingFlow?.();
        if (opacity > 0 && opacity <= 0.65 && flow?.target > 0
          && !getComputedStyle(root).getPropertyValue('--mr-typing-opacity').trim()
          && Number(layer.style.opacity) > 0
          && meteors.length === 14
          && meteors.some((trail) => trail.getAnimations().length > 0)) return true;
        await new Promise(requestAnimationFrame);
      }
      return false;
    })()`);
    assert.equal(visible, true, 'Idle typing should light the edge and animate sky meteors without dock trails or halos');
    if (process.env.T3MR_SMOKE_CAPTURE_TYPING_PATH) {
      for (let n = 0; n < 5; n++) {
        tap();
        await web.executeJavaScript('new Promise(r => setTimeout(r, 95))');
      }
      await web.executeJavaScript('new Promise(r => setTimeout(r, 120))');
      fs.writeFileSync(process.env.T3MR_SMOKE_CAPTURE_TYPING_PATH, (await web.capturePage()).toPNG());
    }
    web.send('studio-agent:event', {
      type: 'thread_updated', threadId: thread.id, thread: { ...thread, status: 'running' },
    });
    tap();
    const yielded = await web.executeJavaScript(`(async () => {
      const root = document.getElementById('mr-studio-root');
      for (let i = 0; i < 45 && root.dataset.agentPhase !== 'thinking'; i++) {
        await new Promise(requestAnimationFrame);
      }
      return root.dataset.agentPhase === 'thinking'
        && getComputedStyle(root.querySelector('.mr-stage-aura-typing')).opacity === '0'
        && root.querySelector('.mr-stage-aura-typing').style.opacity === '0'
        && !getComputedStyle(root).getPropertyValue('--mr-typing-opacity').trim()
        && (window.getMineradioTypingFlow?.()?.target ?? 0) === 0
        && getComputedStyle(root.querySelector('.mr-typing-sky')).display === 'none'
        && [...root.querySelectorAll('.mr-typing-meteor')].every((node) => !node.getAnimations().length);
    })()`);
    assert.equal(yielded, true, 'Thinking should immediately clear the typing glow and cancel sky meteors');
  } finally {
    web.send('studio-agent:event', { type: 'thread_updated', threadId: thread.id, thread });
    await web.executeJavaScript('window.studioAgent.deleteThread(' + JSON.stringify(thread.id) + ')');
  }
}

async function checkStudioRenderer(win) {
  const web = win.webContents;
  // BrowserWindow owns its primary WebContentsView. Additional views belong to the drawer.
  const initialChildren = win.contentView.children.length;
  const snapshot = await web.executeJavaScript('(' + (async (methods, previewMethods) => {
    const shell = document.getElementById('desktop-window-shell');
    const studio = document.getElementById('mr-studio-root');
    const media = document.getElementById('canvas-container');
    const styles = [...document.styleSheets].find((sheet) => sheet.href?.endsWith('/studio/studio.css'));
    const { markdown } = await import(new URL('modules/markdown.js', styles.href).href);
    const safe = markdown('[VISAPP 2027 官网首页](https://visapp.scitevents.org/)').querySelector('a');
    const unsafe = markdown('[bad](javascript:alert(1))');
    const compound = markdown('[**Wikipedia** ' + '\x60code\x60](https://en.wikipedia.org/wiki/Terminal_(macOS))').querySelector('a');
    const markdownLinksSafe = safe?.getAttribute('href') === 'https://visapp.scitevents.org/'
      && safe.textContent === 'VISAPP 2027 官网首页' && safe.target === '_blank' && safe.rel === 'noopener noreferrer'
      && !unsafe.querySelector('a') && unsafe.textContent === '[bad](javascript:alert(1))'
      && compound?.querySelector('strong')?.textContent === 'Wikipedia' && compound.querySelector('code')?.textContent === 'code'
      && compound.getAttribute('href') === 'https://en.wikipedia.org/wiki/Terminal_(macOS)';
    const bootstrap = await window.studioAgent.bootstrap();
    if (bootstrap.backendEngine !== 'local' || bootstrap.t3Status) {
      throw new Error('Studio must start on its local engine without a T3 connection');
    }
    const ui = (name) => studio.querySelector('[data-ui="' + name + '"]');
    const prompt = ui('prompt');
    const oldPrompt = prompt.value;
    prompt.focus();
    prompt.value = '/';
    prompt.dispatchEvent(new InputEvent('input', { bubbles: true, data: '/' }));
    const menu = ui('commands');
    const commandNames = [...menu.querySelectorAll('[role=option] > span')].map(({ textContent }) => textContent);
    const cmdMenuOpened = !menu.hidden && getComputedStyle(menu).display !== 'none'
      && commandNames.join(',') === '/plan,/fast,/delegate,/preview,/compact,/fork,/clear,/settings,/diff,/scripts,/worktree,/cmd'
      && menu.querySelectorAll('[role=option] > svg[data-icon]').length === commandNames.length;
    prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    const cmdMenuNavigates = menu.querySelector('[aria-selected=true] > span')?.textContent === '/fast';
    prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    const cmdMenuClosed = menu.hidden;
    prompt.value = oldPrompt;
    prompt.dispatchEvent(new InputEvent('input', { bubbles: true }));
    prompt.blur();
    const readOpacity = () => getComputedStyle(studio).getPropertyValue('--mr-msg-bg').trim();
    const savedOpacity = readOpacity();
    const click = async (name) => { ui(name).click(); await Promise.resolve(); };
    const waitFor = async (check, description) => {
      for (let n = 0; n < 100; n++) {
        if (check()) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Timed out waiting for ' + description);
    };
    const pill = ui('agentPill');
    const aura = ui('stageAura');
    const toggle = ui('stageFollowsAgent');
    const typingToggle = ui('stageFollowsTyping');
    const nativeLeft = () => Math.min(...[...document.querySelectorAll('#desktop-titlebar .desktop-window-controls button')]
      .filter((button) => button.getBoundingClientRect().width > 0).map((button) => button.getBoundingClientRect().left));
    const pillFitsHeader = () => {
      const rect = pill.getBoundingClientRect();
      return pill.previousElementSibling === ui('sidebarToggle')
        && pill.nextElementSibling.matches('.mr-header-shortcuts')
        && pill.parentElement.matches('.mr-header-controls')
        && rect.width > 0 && rect.height === 26 && rect.left >= 0 && rect.right <= nativeLeft()
        && rect.right <= ui('breadcrumb').getBoundingClientRect().left
        && pill.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    };
    const sidebarWasOpen = studio.hasAttribute('data-sidebar');
    if (sidebarWasOpen) await click('sidebarToggle');
    const pillWithSidebarClosed = pillFitsHeader();
    const stageDefaults = studio.dataset.agentPhase === 'idle' && toggle.checked
      && studio.dataset.stageFollow === 'on' && aura.parentElement === studio
      && aura.getAttribute('aria-hidden') === 'true' && getComputedStyle(aura).pointerEvents === 'none'
      && typeof window.triggerMineradioAgentRipple === 'function';
    const typingDefault = typingToggle.checked && studio.dataset.stageTyping === 'on';
    await click('agentPill');
    const pillOpensDisplay = ui('settings').open && !ui('displayPanel').hidden;
    await click('stageFollowsAgent');
    await click('stageFollowsTyping');
    const stageOffLive = studio.dataset.stageFollow === 'off' && !toggle.checked;
    const typingOffLive = studio.dataset.stageTyping === 'off' && !typingToggle.checked;
    ui('appearancePresets').firstElementChild.click();
    await Promise.resolve();
    const stagePresetPreserved = studio.dataset.stageFollow === 'off' && !toggle.checked;
    const typingPresetPreserved = studio.dataset.stageTyping === 'off' && !typingToggle.checked;
    await click('cancelSettings');
    const stageCancelRestored = studio.dataset.stageFollow === 'on' && toggle.checked;
    const typingCancelRestored = studio.dataset.stageTyping === 'on' && typingToggle.checked;
    await click('agentPill');
    await click('stageFollowsAgent');
    await click('stageFollowsTyping');
    await click('saveSettings');
    for (let i = 0; i < 30 && ui('settings').open; i++) await new Promise(requestAnimationFrame);
    const savedOff = (await window.studioAgent.bootstrap()).settings;
    const stageSaved = !ui('settings').open && savedOff.stageFollowsAgent === false;
    const typingSaved = !ui('settings').open && savedOff.stageFollowsTyping === false;
    await click('agentPill');
    const typingReopened = ui('settings').open && !typingToggle.checked && studio.dataset.stageTyping === 'off';
    await click('stageFollowsAgent');
    await click('stageFollowsTyping');
    await click('saveSettings');
    for (let i = 0; i < 30 && ui('settings').open; i++) await new Promise(requestAnimationFrame);
    const savedOn = (await window.studioAgent.bootstrap()).settings;
    const stageSavedEnabled = !ui('settings').open && savedOn.stageFollowsAgent === true;
    const typingSavedEnabled = !ui('settings').open && savedOn.stageFollowsTyping === true;
    const dock = ui('dock');
    dock.style.transition = 'none';
    const neutralBorder = getComputedStyle(dock).getPropertyValue('--mr-dock-rim');
    const neutralShadow = getComputedStyle(dock).boxShadow;
    const phaseStyles = [
      ['thinking', '#a9b8ff', 'mr-stage-breathe'],
      ['command', '#72f2c3', 'mr-stage-scan'],
      ['replying', '#7ee2ff', 'mr-stage-rise'],
      ['waiting', '#f7d996', 'mr-stage-pulse'],
      ['done', '#9cf7df', 'mr-stage-expand'],
    ];
    const phaseVisuals = phaseStyles.every(([phase, color, animation]) => {
      studio.dataset.agentPhase = phase;
      const layer = aura.querySelector('.mr-stage-aura-' + phase);
      const dockStyle = getComputedStyle(dock);
      return getComputedStyle(layer).animationName === animation
        && dockStyle.getPropertyValue('--mr-light').trim() === color
        && dockStyle.getPropertyValue('--mr-beam-core').trim() === color
        && dockStyle.getPropertyValue('--mr-beam-bloom').includes(color)
        && dockStyle.getPropertyValue('--mr-dock-rim') !== neutralBorder && dockStyle.boxShadow !== neutralShadow;
    });
    studio.dataset.stageFollow = 'off';
    const doneLayer = aura.querySelector('.mr-stage-aura-done');
    const stageOffStyles = getComputedStyle(doneLayer).animationName === 'none'
      && getComputedStyle(dock).getPropertyValue('--mr-beam-core') === getComputedStyle(studio).getPropertyValue('--mr-beam-core');
    studio.dataset.stageFollow = 'on';
    studio.dataset.agentPhase = 'idle';
    const stageIdleStyles = getComputedStyle(doneLayer).animationName === 'none'
      && getComputedStyle(dock).getPropertyValue('--mr-beam-core') === getComputedStyle(studio).getPropertyValue('--mr-beam-core');
    dock.style.removeProperty('transition');
    await click('settingsToggle');
    const headerSettingsOpened = ui('settings').open && !ui('modelPanel').hidden;
    await click('cancelSettings');
    await click('sidebarToggle');
    const pillWithSidebarOpen = pillFitsHeader();
    await click('settingsSidebar');
    const sidebarSettingsOpened = ui('settings').open && !ui('modelPanel').hidden;
    await click('cancelSettings');
    await click('displaySidebar');
    const displaySettingsOpened = ui('settings').open && !ui('displayPanel').hidden
      && ui('displaySidebar').getAttribute('aria-expanded') === 'true';
    await click('cancelSettings');
    await click('modeSidebar');
    const stageOpened = studio.inert && document.body.classList.contains('mr-studio-stage');
    document.getElementById('mr-stage-return').click();
    const stageReturned = !studio.inert && document.activeElement === ui('modeSidebar');
    if (!sidebarWasOpen) await click('sidebarToggle');
    const projectId = ui('projects').value || bootstrap.projects[0]?.id;
    const pickerThread = await window.studioAgent.createThread({
      projectId, title: 'Smoke composer picker', provider: 'codex',
      model: bootstrap.capabilities?.codex?.models?.[0]?.id || 'gpt-5',
    });
    const pickerThreadButton = () => ui('threads')
      .querySelector('[data-thread-id="' + CSS.escape(pickerThread.id) + '"] .mr-thread-main');
    await waitFor(pickerThreadButton, 'composer picker thread');
    pickerThreadButton().click();
    await waitFor(() => pickerThreadButton()?.closest('[data-thread-id]').getAttribute('aria-current') === 'true'
      && !ui('modelPickerTrigger').disabled, 'selected composer picker thread');
    prompt.focus();
    const shiftTab = () => !prompt.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Tab', shiftKey: true, bubbles: true, cancelable: true,
    }));
    const planShortcut = shiftTab();
    await waitFor(() => !ui('modeBadge').hidden && ui('modeToggle').getAttribute('aria-checked') === 'true', 'Shift+Tab Plan mode');
    const defaultShortcut = shiftTab();
    await waitFor(() => ui('modeBadge').hidden && ui('modeToggle').getAttribute('aria-checked') === 'false', 'Shift+Tab Default mode');
    const shiftTabTogglesPlan = planShortcut && defaultShortcut;
    await click('openInToggle');
    await waitFor(() => !ui('openInMenu').hidden && ui('openInMenu').querySelector('[role="menuitem"][data-target="explorer"]'), 'Open In explorer target');
    const openInExpanded = ui('openInToggle').getAttribute('aria-expanded') === 'true';
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await waitFor(() => ui('openInMenu').hidden, 'Escape closes Open In');
    const openInMenuWorks = openInExpanded && ui('openInToggle').getAttribute('aria-expanded') === 'false';
    const selectFreeComposer = !ui('composerBar').querySelector('select');
    await click('modelPickerTrigger');
    const selectedModel = ui('modelList').querySelector('[data-selected]');
    const modelPickerOpened = !ui('modelPicker').hidden && ui('modelPicker').getClientRects().length > 0
      && ui('modelPickerTrigger').getAttribute('aria-expanded') === 'true'
      && document.activeElement === ui('modelSearch')
      && [...ui('providerList').querySelectorAll('[data-provider]')].map(({ dataset }) => dataset.provider).join(',') === 'codex,acp'
      && Boolean(selectedModel?.querySelector('[data-icon="check"]'))
      && Boolean(ui('effortList').querySelector('[role="radio"][aria-checked="true"]'));
    ui('modelSearch').value = selectedModel?.title || 'gpt-5';
    ui('modelSearch').dispatchEvent(new Event('input', { bubbles: true }));
    const modelSearchWorked = Boolean(ui('modelList').querySelector('[data-highlighted] .mr-picker-provider-badge'))
      && Boolean(ui('modelSearch').getAttribute('aria-activedescendant'));
    ui('modelSearch').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await Promise.resolve();
    const modelSearchSelected = !ui('modelPicker').hidden && ui('modelSearch').value === ''
      && ui('modelList').querySelector('[data-selected]')?.title === selectedModel?.title;
    await click('settingsDock');
    const modelSettingsOpened = ui('settings').open && !ui('modelPanel').hidden
      && ui('modelPicker').hidden
      && [...ui('defaultProvider').options].map(({ value }) => value).join(',') === 'codex,acp'
      && ui('openaiStatus').closest('.mr-settings-card').hidden;
    await click('sandboxTab');
    const sandboxVisible = ui('sandboxTab').getAttribute('aria-selected') === 'true'
      && !ui('sandboxPanel').hidden && ui('modelPanel').hidden && ui('saveSettings').hidden
      && !ui('saveSandboxSettings').hidden && ui('defaultRuntimeMode').value === 'full-access';
    ui('sandboxTab').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    const sandboxOpened = sandboxVisible && document.activeElement === ui('displayTab');
    await click('displayTab');
    ui('appearancePresets').lastElementChild.click();
    await Promise.resolve();
    const appearancePreviewed = Number(readOpacity()) === .52 && document.body.dataset.fusedLyrics === 'normal';
    await click('schedulesTab');
    const schedulesOpened = ui('schedulesTab').getAttribute('aria-selected') === 'true'
      && !ui('schedulesPanel').hidden && ui('modelPanel').hidden && ui('displayPanel').hidden
      && ui('schedulesPanel').contains(ui('scheduledTaskList')) && ui('createScheduledTask').type === 'button';
    await click('importTab');
    const importOpened = ui('importTab').getAttribute('aria-selected') === 'true'
      && !ui('importPanel').hidden && ui('schedulesPanel').hidden && ui('saveSettings').hidden
      && ['agentHistoryList', 'acpHistoryList', 'importChatGptBtn'].every((name) => ui('importPanel').contains(ui(name)))
      && ui('scanAgentHistory').disabled && ui('agentHistoryStatus').textContent.includes('连接 T3 Server');
    await click('cancelSettings');
    const mentionPath = 'public/studio/modules/icons.js';
    async function pickContextFile() {
      prompt.focus();
      prompt.value = '@' + mentionPath;
      prompt.setSelectionRange(prompt.value.length, prompt.value.length);
      prompt.dispatchEvent(new InputEvent('input', { bubbles: true }));
      const suggestion = () => [...ui('commands').querySelectorAll('[role="option"]')]
        .find(row => row.querySelector('span')?.textContent === 'icons.js');
      await waitFor(() => !ui('commands').hidden && suggestion(), 'file mention suggestion');
      suggestion().click();
      await waitFor(() => ui('contextChips').querySelector('.mr-context-file') && !prompt.value, 'context file chip');
    }
    await pickContextFile();
    await pickContextFile();
    const contextChip = ui('contextChips').querySelector('.mr-context-chip');
    const contextChipVisible = !ui('contextChips').hidden && contextChip?.title === mentionPath
      && ui('contextChips').children.length === 1 && ui('send').disabled;
    contextChip.querySelector('.mr-context-file').click();
    const filePane = ui('filePane');
    await waitFor(() => filePane && !filePane.hidden && filePane.querySelector('.mr-file-line code'), 'file viewer code');
    const fileViewerWorks = filePane.querySelector('.mr-file-number')?.textContent.trim() === '1'
      && Boolean(filePane.querySelector('code [class^="mr-tok-"]'));
    await click('diffToggle');
    ui('contextChips').querySelector('[aria-label="移除 icons.js"]').click();
    const contextChipsWork = contextChipVisible && ui('contextChips').hidden;
    prompt.value = oldPrompt;
    prompt.dispatchEvent(new InputEvent('input', { bubbles: true }));
    const key = (code, options = {}) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', {
      code, bubbles: true, cancelable: true, ...options,
    }));
    await click('runtimeTrigger');
    const runtimeMenuOpened = !ui('runtimeMenu').hidden && ui('runtimeTrigger').getAttribute('aria-expanded') === 'true'
      && [...ui('runtimeMenu').querySelectorAll('[role="menuitemradio"]')].map(({ dataset }) => dataset.runtimeMode).join(',')
        === 'approval-required,auto-accept-edits,full-access'
      && Boolean(document.activeElement.closest('[data-ui="runtimeMenu"]'));
    key('Escape', { key: 'Escape' });
    await Promise.resolve();
    const runtimeMenuDismissed = ui('runtimeMenu').hidden && document.activeElement === ui('runtimeTrigger');
    key('KeyP', { key: 'p', ctrlKey: true });
    await waitFor(() => ui('palette').open, 'Ctrl+P palette');
    const paletteOpened = document.activeElement === ui('paletteQuery');
    ui('paletteQuery').value = '代Diff';
    ui('paletteQuery').dispatchEvent(new Event('input', { bubbles: true }));
    const paletteFiltered = ui('paletteResults').querySelector('[aria-selected=true]')?.textContent.includes('代码 Diff');
    key('Escape', { key: 'Escape' });
    const paletteClosed = !ui('palette').open;
    key('KeyP', { key: 'p', ctrlKey: true });
    await waitFor(() => ui('palette').open, 'history import command');
    ui('paletteQuery').value = '一键导入 Codex';
    ui('paletteQuery').dispatchEvent(new Event('input', { bubbles: true }));
    key('Enter', { key: 'Enter' });
    await waitFor(() => ui('settings').open, 'history import from palette');
    const paletteImportOpened = !ui('palette').open && !ui('importPanel').hidden
      && document.activeElement === ui('importTab');
    await click('cancelSettings');
    await click('diffToggle');
    await waitFor(() => studio.hasAttribute('data-diff'), 'Diff drawer');
    const diffOpened = !ui('diffDrawer').hidden && !studio.hasAttribute('data-preview');
    const diffRect = ui('diffClose').getBoundingClientRect();
    const diffClickable = ui('diffClose').contains(document.elementFromPoint(diffRect.x + diffRect.width / 2, diffRect.y + diffRect.height / 2));
    await click('ghModeTab');
    const githubOpened = ui('ghModeTab').getAttribute('aria-pressed') === 'true'
      && !ui('ghPane').hidden && ui('diffBody').hidden;
    await click('diffModeTab');
    const diffRestored = ui('ghPane').hidden && !ui('diffBody').hidden;
    await click('diffClose');
    const diffClosed = ui('diffDrawer').hidden && !studio.hasAttribute('data-diff');
    key('KeyJ', { key: 'j', ctrlKey: true });
    await waitFor(() => !ui('scriptsDrawer').hidden, 'scripts drawer');
    const scriptsOpened = ui('scriptsSidebar').getAttribute('aria-expanded') === 'true';
    await click('terminalModeTab');
    const terminalOpened = ui('terminalModeTab').getAttribute('aria-pressed') === 'true'
      && !ui('terminalPane').hidden && ui('scriptPane').hidden;
    await click('scriptsModeTab');
    const scriptsRestored = ui('terminalPane').hidden && !ui('scriptPane').hidden;
    await click('scriptsClose');
    const scriptsClosed = ui('scriptsDrawer').hidden && ui('scriptsSidebar').getAttribute('aria-expanded') === 'false';
    key('Backquote', { ctrlKey: true });
    await waitFor(() => !ui('scriptsDrawer').hidden && !ui('terminalPane').hidden, 'Ctrl+Backquote terminal');
    key('Backquote', { ctrlKey: true });
    await waitFor(() => ui('scriptsDrawer').hidden, 'Ctrl+Backquote terminal closes');

    const draft = 'Smoke stash <img src=x>';
    prompt.value = draft;
    prompt.dispatchEvent(new InputEvent('input', { bubbles: true }));
    await click('stashToggle');
    const stashOpened = !ui('stash').hidden;
    await click('stashSave');
    await waitFor(() => ui('stashList').querySelector('.mr-stash-row'), 'saved prompt stash');
    const stashRow = [...ui('stashList').querySelectorAll('.mr-stash-row')].find((row) => row.firstElementChild.title === draft);
    const stashSaved = prompt.value === '' && stashRow?.textContent === draft && !stashRow?.querySelector('img');
    stashRow?.firstElementChild.click();
    const stashRestored = ui('stash').hidden && prompt.value === draft && document.activeElement === prompt;
    for (const stash of await window.studioAgent.listStashes(projectId)) {
      if (stash.text === draft) await window.studioAgent.deleteStash(stash.id);
    }
    prompt.value = oldPrompt;
    prompt.dispatchEvent(new InputEvent('input', { bubbles: true }));

    const testThread = await window.studioAgent.createThread({ projectId, title: 'Smoke archive' });
    const rowFor = () => [...ui('threads').children].find((row) => row.dataset.threadId === testThread.id);
    await waitFor(rowFor, 'archive test thread');
    rowFor().querySelector('[aria-label="标记已结算"]').click();
    await waitFor(() => rowFor()?.hasAttribute('data-settled'), 'settled thread state');
    const settledIndicator = Boolean(rowFor().querySelector('.mr-thread-settled [data-icon="checkCircle"]'));
    rowFor().querySelector('[aria-label="取消已结算"]').click();
    await waitFor(() => rowFor() && !rowFor().hasAttribute('data-settled'), 'unsettled thread state');
    const settledToggleWorks = settledIndicator && !rowFor().querySelector('.mr-thread-settled');
    rowFor().querySelector('[aria-label="归档会话"]').click();
    await waitFor(() => !rowFor() && !ui('archiveFilter').hidden, 'archived filter');
    await click('archiveFilter');
    const archiveOpened = ui('archiveFilter').getAttribute('aria-pressed') === 'true' && Boolean(rowFor());
    rowFor()?.querySelector('[aria-label="取消归档"]').click();
    await waitFor(() => ui('archiveFilter').hidden && rowFor(), 'restored thread');
    const archiveRestored = ui('archiveFilter').getAttribute('aria-pressed') === 'false';
    await window.studioAgent.deleteThread(testThread.id);
    await window.studioAgent.deleteThread(pickerThread.id);
    const iconButtons = {
      sidebarToggle: 'panelLeft', addProject: 'folderPlus', addThread: 'squarePen', settingsSidebar: 'settings',
      previewSidebar: 'panelRight', modeSidebar: 'disc', displaySidebar: 'eye', settingsDock: 'settings',
      pickAttachments: 'paperclip', search: 'search', send: 'arrowUp', viewportMode: 'monitor',
      designMode: 'crosshair', diffToggle: 'fileDiff', scriptsSidebar: 'terminal', stashToggle: 'bookmark',
      addWorktreeThread: 'gitBranch', queue: 'listMusic', fx: 'sliders', stop: 'square',
    };
    const hasIcons = Object.entries(iconButtons).every(([control, icon]) =>
      ui(control).querySelector('svg[data-icon="' + icon + '"][stroke-width="1.7"][viewBox="0 0 24 24"]'));
    const ghostButtons = [ui('settingsSidebar'), ui('settingsDock'), ui('projects'), ui('breadcrumb')].every((control) => {
      const style = getComputedStyle(control);
      return style.borderTopWidth === '0px' && style.backgroundColor === 'rgba(0, 0, 0, 0)';
    });
    const send = getComputedStyle(ui('send'));
    const dragZone = ui('dragZone');
    const dragRect = dragZone.getBoundingClientRect();
    const nativeControls = [...document.querySelectorAll('#desktop-titlebar .desktop-window-controls button')]
      .filter((btn) => getComputedStyle(btn).display !== 'none' && btn.getBoundingClientRect().width > 0);
    const nativeControlsClickable = nativeControls.length >= 5 && nativeControls.every((btn) => {
      const r = btn.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return btn.contains(hit) && getComputedStyle(btn).webkitAppRegion === 'no-drag' && dragRect.right <= r.left + 1;
    }) && getComputedStyle(dragZone).webkitAppRegion === 'drag';
    return {
      sameShell: studio?.parentElement === shell && shell?.contains(media),
      fused: document.body.classList.contains('mr-studio-fused'),
      splashDismissed: document.getElementById('splash')?.classList.contains('hide'),
      cssParsed: styles?.cssRules.length > 0 && getComputedStyle(studio).display === 'grid',
      windowRadius: getComputedStyle(shell).borderTopLeftRadius + (getComputedStyle(shell).borderTopLeftRadius === '34px' ? '' : ' [' + document.body.className + ']'),
      agentReady: Array.isArray(bootstrap.projects),
      newAgentMethods: methods.every((method) => typeof window.studioAgent[method] === 'function'),
      newPreviewMethods: previewMethods.every((method) => typeof window.studioPreview[method] === 'function'),
      cmdMenuOpened, cmdMenuNavigates, cmdMenuClosed, paletteOpened, paletteFiltered, paletteClosed, paletteImportOpened,
      diffOpened, diffClickable, diffClosed, scriptsOpened, scriptsClosed,
      markdownLinksSafe, sandboxOpened, schedulesOpened, importOpened, githubOpened, diffRestored, terminalOpened, scriptsRestored,
      stashOpened, stashSaved, stashRestored, archiveOpened, archiveRestored,
      shiftTabTogglesPlan, openInMenuWorks, settledToggleWorks, fileViewerWorks, contextChipsWork,
      chatSelection: getComputedStyle(ui('timeline')).userSelect === 'text',
      darkScrollbars: getComputedStyle(ui('timeline'), '::-webkit-scrollbar').width === '5px'
        && getComputedStyle(ui('timeline'), '::-webkit-scrollbar-thumb').backgroundColor === 'rgba(255, 255, 255, 0.16)',
      sidebarSettingsOpened,
      headerSettingsOpened,
      displaySettingsOpened,
      pillWithSidebarOpen, pillWithSidebarClosed, stageDefaults, pillOpensDisplay, stageOffLive,
      stagePresetPreserved, stageCancelRestored, phaseVisuals, stageOffStyles, stageIdleStyles,
      stageSaved, stageSavedEnabled,
      typingDefault, typingOffLive, typingPresetPreserved, typingCancelRestored,
      typingSaved, typingReopened, typingSavedEnabled,
      stageOpened,
      stageReturned,
      hasIcons,
      ghostButtons,
      nativeControlsClickable,
      circularSend: ui('send').disabled && send.width === '32px' && send.height === '32px' && Number.parseFloat(send.borderRadius) >= 16,
      modelSettingsOpened,
      selectFreeComposer, modelPickerOpened, modelSearchWorked, modelSearchSelected, runtimeMenuOpened, runtimeMenuDismissed,
      appearancePreviewed,
      appearanceRestored: !ui('settings').open && Number(readOpacity()) === Number(savedOpacity),
      drawerClosed: !(await window.studioPreview.getState()).open,
    };
  }).toString() + ')(' + JSON.stringify(newAgentMethods) + ', ' + JSON.stringify(newPreviewMethods) + ')');
  assert.deepEqual(snapshot, {
    sameShell: true, fused: true, splashDismissed: true, cssParsed: true,
    windowRadius: '34px', agentReady: true, drawerClosed: true, newAgentMethods: true,
    newPreviewMethods: true, cmdMenuOpened: true, cmdMenuNavigates: true, cmdMenuClosed: true,
    paletteOpened: true, paletteFiltered: true, paletteClosed: true, paletteImportOpened: true,
    diffOpened: true, diffClickable: true, diffClosed: true, scriptsOpened: true, scriptsClosed: true,
    markdownLinksSafe: true, sandboxOpened: true, schedulesOpened: true, importOpened: true, githubOpened: true, diffRestored: true, terminalOpened: true, scriptsRestored: true,
    stashOpened: true, stashSaved: true, stashRestored: true, archiveOpened: true, archiveRestored: true,
    shiftTabTogglesPlan: true, openInMenuWorks: true, settledToggleWorks: true,
    fileViewerWorks: true, contextChipsWork: true,
    chatSelection: true, modelSettingsOpened: true, appearancePreviewed: true, appearanceRestored: true,
    selectFreeComposer: true, modelPickerOpened: true, modelSearchWorked: true, modelSearchSelected: true,
    runtimeMenuOpened: true, runtimeMenuDismissed: true,
    darkScrollbars: true, sidebarSettingsOpened: true, headerSettingsOpened: true, displaySettingsOpened: true,
    pillWithSidebarOpen: true, pillWithSidebarClosed: true, stageDefaults: true, pillOpensDisplay: true, stageOffLive: true,
    stagePresetPreserved: true, stageCancelRestored: true, phaseVisuals: true, stageOffStyles: true, stageIdleStyles: true,
    stageSaved: true, stageSavedEnabled: true,
    typingDefault: true, typingOffLive: true, typingPresetPreserved: true, typingCancelRestored: true,
    typingSaved: true, typingReopened: true, typingSavedEnabled: true,
    stageOpened: true, stageReturned: true, hasIcons: true, ghostButtons: true, nativeControlsClickable: true, circularSend: true,
  });
  const cdp = web.debugger;
  cdp.attach('1.3');
  try {
    await cdp.sendCommand('Emulation.setDeviceMetricsOverride', {
      width: 400, height: 680, deviceScaleFactor: 1, mobile: false,
    });
    const compact = await web.executeJavaScript(`(async () => {
      const studio = document.getElementById('mr-studio-root');
      const ui = (name) => studio.querySelector('[data-ui=' + name + ']');
      const frame = () => new Promise(requestAnimationFrame);
      const settle = async () => { await frame(); await frame(); };
      if (studio.hasAttribute('data-sidebar')) ui('sidebarToggle').click();
      await settle();
      const inside = (element) => {
        const rect = element.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= innerWidth + 1 && rect.width > 0;
      };
      const compactHeader = matchMedia('(max-width: 620px)').matches && inside(ui('breadcrumb')) && inside(ui('send'))
        && inside(ui('openInToggle')) && getComputedStyle(ui('openInToggle').querySelector('span')).display === 'none';
      ui('sidebarToggle').click();
      await settle();
      const sidebarOverlays = ui('main').inert && inside(ui('sidebar'));
      ui('previewSidebar').click();
      for (let i = 0; i < 30 && document.activeElement !== ui('address'); i++) await frame();
      const previewReplacesSidebar = !studio.hasAttribute('data-sidebar') && !ui('previewDrawer').inert && ui('main').inert;
      const previewFillsWindow = ui('viewport').clientWidth > 300;
      const previewFocusesAddress = document.activeElement === ui('address');
      ui('previewClose').click();
      for (let i = 0; i < 30 && ui('main').inert; i++) await frame();
      return { compactHeader, sidebarOverlays, previewReplacesSidebar, previewFillsWindow, previewFocusesAddress, restoredComposer: !ui('main').inert };
    })()`);
    assert.deepEqual(compact, {
      compactHeader: true, sidebarOverlays: true, previewReplacesSidebar: true,
      previewFillsWindow: true, previewFocusesAddress: true, restoredComposer: true,
    });
    const beamVisibility = await web.executeJavaScript(`(async () => {
      const original = window.audio;
      const fixture = new Audio();
      const dock = document.querySelector('[data-ui=dock]');
      const beam = document.querySelector('[data-ui=beam]');
      const groove = beam.querySelector('.mr-groove');
      const core = beam.querySelector('.mr-core');
      const tailGlow = beam.querySelector('.mr-tail-glow');
      const highlight = beam.querySelector('.mr-highlight');
      const photonHalo = beam.querySelector('.mr-photon-halo');
      const photon = beam.querySelector('.mr-photon');
      const hit = document.querySelector('[data-ui=beamHit]');
      window.audio = fixture;
      await new Promise(requestAnimationFrame);
      const idle = getComputedStyle(groove).visibility === 'visible' && getComputedStyle(core).visibility === 'hidden'
        && getComputedStyle(tailGlow).visibility === 'hidden' && getComputedStyle(highlight).visibility === 'hidden'
        && getComputedStyle(photonHalo).visibility === 'hidden' && getComputedStyle(photon).visibility === 'hidden'
        && getComputedStyle(hit).pointerEvents === 'none';
      Object.defineProperty(fixture, 'duration', { value: 80 });
      fixture.currentTime = 20;
      const seek = document.querySelector('[data-ui=seek]');
      seek.addEventListener('blur', () => { window.audio = original; }, { once: true });
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      seek.focus();
      const paused = getComputedStyle(tailGlow).visibility === 'visible' && getComputedStyle(highlight).visibility === 'visible'
        && getComputedStyle(photonHalo).visibility === 'visible' && getComputedStyle(photon).visibility === 'visible'
        && getComputedStyle(hit).pointerEvents === 'stroke';
      const hasInsetOutline = () => {
        const dockBounds = dock.getBoundingClientRect();
        const grooveBounds = groove.getBoundingClientRect();
        const insets = [grooveBounds.left - dockBounds.left, grooveBounds.top - dockBounds.top,
          dockBounds.right - grooveBounds.right, dockBounds.bottom - grooveBounds.bottom];
        return insets.every((inset) => Math.abs(inset - 0.5) <= .5);
      };
      for (let i = 0; i < 30 && !hasInsetOutline(); i++) await new Promise(requestAnimationFrame);
      const insetOutline = hasInsetOutline();
      const singleOutline = getComputedStyle(dock).borderTopWidth === '0px'
        && [core, tailGlow, highlight, hit].every((path) => path.getAttribute('d') === groove.getAttribute('d'));
      Object.defineProperty(fixture, 'paused', { value: false, configurable: true });
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const playing = beam.hasAttribute('data-progress')
        && getComputedStyle(core).visibility === 'visible'
        && getComputedStyle(tailGlow).visibility === 'visible'
        && getComputedStyle(highlight).visibility === 'visible'
        && getComputedStyle(photonHalo).visibility === 'visible'
        && getComputedStyle(photon).visibility === 'visible'
        && getComputedStyle(hit).pointerEvents === 'stroke';
      Reflect.deleteProperty(fixture, 'paused');
      return { idle, paused, insetOutline, singleOutline, playing };
    })()`);
    assert.deepEqual(beamVisibility, { idle: true, paused: true, insetOutline: true, singleOutline: true, playing: true });
    const arrow = { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 };
    await cdp.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', ...arrow });
    await cdp.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...arrow });
    assert.equal(await web.executeJavaScript(`(() => {
      const seek = document.querySelector('[data-ui=seek]');
      const changed = document.activeElement === seek && window.audio.currentTime > 20;
      seek.blur();
      return changed;
    })()`), true, 'The native seek slider updates playback on ArrowRight');
  } finally {
    await cdp.sendCommand('Emulation.clearDeviceMetricsOverride');
    cdp.detach();
  }
  const emptyCapture = process.env.T3MR_SMOKE_CAPTURE_PATH;
  const chatCapture = process.env.T3MR_SMOKE_CAPTURE_CHAT_PATH;
  const playingCapture = process.env.T3MR_SMOKE_CAPTURE_PLAYING_PATH;
  if (emptyCapture) fs.writeFileSync(emptyCapture, (await web.capturePage()).toPNG());
  if (playingCapture) {
    const dockBounds = await web.executeJavaScript(`(async () => {
      const original = window.audio;
      const fixture = new Audio();
      Object.defineProperties(fixture, { duration: { value: 220 }, paused: { value: false } });
      fixture.currentTime = 156;
      window.audio = fixture;
      const dock = document.querySelector('[data-ui=dock]');
      dock.addEventListener('studio-smoke-restore-audio', () => { window.audio = original; }, { once: true });
      const music = document.querySelector('[data-ui=music]');
      for (let i = 0; i < 60 && !music.hasAttribute('data-playing'); i++) await new Promise(requestAnimationFrame);
      if (!music.hasAttribute('data-playing')) throw new Error('Playback controls did not render');
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const { left, top, right, bottom } = dock.getBoundingClientRect();
      const x = Math.max(0, Math.floor(left - 16));
      const y = Math.max(0, Math.floor(top - 16));
      return { x, y, width: Math.ceil(Math.min(innerWidth, right + 16)) - x, height: Math.ceil(Math.min(innerHeight, bottom + 16)) - y };
    })()`);
    try {
      fs.writeFileSync(playingCapture, (await web.capturePage(dockBounds)).toPNG());
    } finally {
      await web.executeJavaScript('document.querySelector("[data-ui=dock]").dispatchEvent(new Event("studio-smoke-restore-audio"))');
    }
  }
  const disposeFixture = 'document.querySelector("[data-smoke-timeline]")?.dispatchEvent(new Event("smoke-dispose"))';
  try {
    const checkDockPrompt = async (state, dock, timeline, composerMarkup, mountComposer, connectReply) => {
      const template = document.createElement('template');
      template.innerHTML = composerMarkup;
      const fixture = document.createElement('div');
      fixture.append(template.content);
      dock.append(fixture);
      const ui = name => fixture.querySelector('[data-ui="' + name + '"]');
      const controls = Object.fromEntries([...fixture.querySelectorAll('[data-ui]')].map(element => [element.dataset.ui, element]));
      const responses = [];
      const report = error => { throw error; };
      const thread = { provider: 'codex', model: 'smoke-fast' };
      const composer = mountComposer({
        ui: { ...controls, dock: fixture, timeline }, state, active: () => false,
        agent: { respondRequest: async (...args) => { responses.push(args); return true; } },
        selectedThread: () => thread, run: action => action, report,
        patchThread: ({ serviceTier }) => {
          thread.service_tier = serviceTier;
          composer.render();
        },
        popover: (panel, toggle, open) => { panel.hidden = !open; },
        on: (element, name, action) => element.addEventListener(name, action),
        actions: {}, update: () => {},
      });
      try {
        connectReply(composer.setReplyTo);
        timeline.querySelector('button:has([data-icon="reply"])').click();
        const replyShown = !ui('replyBanner').hidden && ui('replyCaption').textContent.includes('帮我把窄屏下');
        ui('clearReply').click();
        const replyBannerWorks = replyShown && ui('replyBanner').hidden;
        ui('prompt').value = '保留普通消息草稿';
        composer.render();
        ui('modelPickerTrigger').click();
        const speedAvailable = !ui('modelPicker').hidden && !ui('speedToggleGroup').hidden && ui('modelTriggerSpeed').hidden;
        ui('speedFast').click();
        const fastEnabled = thread.service_tier === 'priority' && !ui('modelTriggerSpeed').hidden
          && ui('speedFast').getAttribute('aria-checked') === 'true' && ui('modelPickerTrigger').title.includes('极速');
        ui('speedStandard').click();
        const speedToggleWorks = speedAvailable && fastEnabled && thread.service_tier === 'flex'
          && ui('modelTriggerSpeed').hidden && ui('speedStandard').getAttribute('aria-checked') === 'true';
        ui('modelPickerTrigger').click();
        ui('prompt').focus();
        const style = getComputedStyle(ui('prompt'));
        const seamless = style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.borderTopWidth === '0px'
          && style.boxShadow === 'none' && style.outlineStyle === 'none' && style.minHeight === '44px';
        state.requests = [{
          id: 'fixture-question', kind: 'question', threadId: state.threadId, questions: [
            { id: 'format', question: '选择格式', options: [{ label: 'Markdown', description: '带格式的文本' }, { label: '纯文本' }] },
            { id: 'year', question: '输入年份' },
          ],
        }];
        composer.render();
        const options = ui('dockPrompt').querySelectorAll('.mr-dock-option');
        const submit = ui('requestBar').querySelector('.mr-dock-submit');
        const dockQuestion = !ui('dockPrompt').hidden && ui('dockPrompt').getClientRects().length > 0
          && !ui('requestBar').hidden && ui('composerBar').hidden && submit.disabled
          && ui('prompt').placeholder === '输入自定义回答，或留空使用上方所选项…'
          && options.length === 2 && options[0].textContent.includes('带格式的文本')
          && options[0].querySelector('.mr-dock-option-number').textContent === '1'
          && getComputedStyle(options[0]).display === 'grid';
        options[0].click();
        const optionSelected = options[0].getAttribute('aria-pressed') === 'true' && !submit.disabled;
        const enter = () => ui('prompt').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
        enter();
        const nextQuestion = ui('prompt').placeholder === '输入你的回答…';
        ui('prompt').value = '2026';
        ui('prompt').dispatchEvent(new InputEvent('input'));
        enter();
        await Promise.resolve();
        const nativeAnswers = JSON.stringify(responses[0]) === JSON.stringify([
          'fixture-question', { answers: { format: 'Markdown', year: '2026' } },
        ]);
        const draftRestored = ui('dockPrompt').hidden && ui('requestBar').hidden && !ui('composerBar').hidden
          && ui('prompt').value === '保留普通消息草稿';
        state.requests = [{ id: 'fixture-approval', kind: 'approval', title: '运行命令', options: [
          { decision: 'accept', label: '批准', warning: '运行命令' }, { decision: 'decline', label: '拒绝' },
        ] }];
        composer.render();
        const approval = ui('requestBar').querySelector('.mr-dock-submit');
        const approvalOptions = approval?.title === '运行命令' && !approval.disabled
          && ui('prompt').placeholder === '输入反馈以拒绝并引导 Agent…';
        ui('prompt').value = '请先检查配置';
        ui('prompt').dispatchEvent(new InputEvent('input'));
        enter();
        await Promise.resolve();
        const declineFeedback = JSON.stringify(responses[1]) === JSON.stringify([
          'fixture-approval', { decision: 'decline', feedback: '请先检查配置' },
        ]);
        return {
          seamless, dockQuestion, optionSelected, nextQuestion, nativeAnswers, draftRestored,
          approvalOptions, declineFeedback, replyBannerWorks, speedToggleWorks,
        };
      } finally {
        fixture.remove();
      }
    };
    const checkSidebar = (mountSidebar) => {
      const fixture = document.createElement('div');
      const ui = {};
      for (const key of [
        'sidebar', 'sidebarToggle', 'worktreeDialog', 'worktreeForm', 'addWorktreeThread', 'worktreeCancel',
        'archiveFilter', 'projects', 'breadcrumb', 'status', 'addProject', 'addThread', 'threadSearch',
        'threadSearchToggle', 'threads',
      ]) {
        const element = document.querySelector('[data-ui="' + key + '"]').cloneNode(false);
        element.removeAttribute('id');
        element.removeAttribute('data-ui');
        fixture.append(element);
        ui[key] = element;
      }
      const previousFocus = document.activeElement;
      document.querySelector('#mr-studio-root').append(fixture);
      try {
        const item = (id, title, fields = {}) => ({
          id, title, project_id: 'p', status: 'idle', updated_at: '2026-01-02T00:00:00Z', ...fields,
        });
        const parent = item('parent', '主任务');
        const child = item('child', '整理日志', { parent_thread_id: parent.id, relationship_to_parent: 'subagent' });
        const waiting = item('waiting', '检查构建', {
          parent_thread_id: child.id, status: 'waiting', updated_at: Date.UTC(2026, 0, 1),
        });
        const fork = item('fork', '独立分支', { parent_thread_id: parent.id, relationship_to_parent: 'fork' });
        const state = {
          projects: [{ id: 'p', name: 'Project' }], projectId: 'p', threads: [parent, child, waiting, fork],
          threadId: parent.id, ready: true,
        };
        const selected = [];
        const sidebar = mountSidebar({
          root: fixture, ui, state, selectedThread: () => state.threads.find((thread) => thread.id === state.threadId),
          run: (action) => action, on: (element, type, listener) => element.addEventListener(type, listener),
          selectThread: (id) => selected.push(id), scheduleBounds: () => {},
        });
        const row = (id) => [...ui.threads.children].find((element) => element.dataset.threadId === id);
        const toggle = () => row(parent.id)?.querySelector(':scope > .mr-thread-subtoggle');
        const childIds = () => [...ui.threads.querySelectorAll(':scope > .mr-thread[data-child]')].map((element) => element.dataset.threadId);
        sidebar.render();
        const subagentsCollapsed = toggle()?.getAttribute('aria-expanded') === 'false'
          && !row(child.id) && !row(waiting.id) && row(fork.id)?.hasAttribute('data-child') === false;
        const subagentAttention = toggle()?.dataset.attention === 'waiting' && toggle().textContent.includes('1 待确认');
        toggle().click();
        const subagentsExpanded = toggle()?.getAttribute('aria-expanded') === 'true'
          && childIds().join(',') === 'waiting,child' && row(waiting.id)?.dataset.parentId === parent.id && !selected.length;
        toggle().click();
        const subagentsRecollapsed = toggle()?.getAttribute('aria-expanded') === 'false' && !childIds().length;
        state.threadId = waiting.id;
        sidebar.render();
        const selectedSubagentVisible = toggle()?.getAttribute('aria-expanded') === 'true'
          && row(waiting.id)?.getAttribute('aria-current') === 'true';
        state.threadId = parent.id;
        ui.threadSearch.value = '整理日志';
        ui.threadSearch.dispatchEvent(new Event('input'));
        const subagentSearch = toggle()?.getAttribute('aria-expanded') === 'true'
          && childIds().join(',') === 'child' && !row(fork.id);
        toggle().click();
        const subagentSearchCollapsed = toggle()?.getAttribute('aria-expanded') === 'false' && !childIds().length;
        return { subagentsCollapsed, subagentAttention, subagentsExpanded, subagentsRecollapsed, selectedSubagentVisible, subagentSearch, subagentSearchCollapsed };
      } finally {
        fixture.remove();
        previousFocus?.focus({ preventScroll: true });
      }
    };
    const renderFixture = async (capture, mountTimeline, highlightCode, checkDockPrompt, composerMarkup, mountComposer) => {
      const productionTimeline = document.querySelector('[data-ui="timeline"]');
      const timeline = productionTimeline.cloneNode(false);
      const hadMessages = document.body.classList.contains('mr-studio-has-messages');
      timeline.setAttribute('data-smoke-timeline', '');
      productionTimeline.hidden = true;
      productionTimeline.after(timeline);
      const fence = String.fromCharCode(96).repeat(3);
      const code = [
        '.player {', '  display: grid;', '  grid-template-columns: minmax(0, 1fr) auto;', '  gap: 8px;', '}',
        '.player-progress { grid-column: 1 / -1; }',
      ];
      const activity = (id, item) => ({
        id, message_id: 'assistant-1', status: 'completed', ...item,
      });
      const assistant = {
        id: 'assistant-1', role: 'assistant', status: 'completed', reasoning: '检查窄屏下的播放控件。',
        content: '先给歌名留足空间。进度条单独成行，窗口缩小时仍可拖动。\n\n' + fence + 'css\n'
          + [...code, ...Array.from({ length: 14 }, (_, i) => '/* 布局检查 ' + (i + 1) + ' */')].join('\n')
          + '\n' + fence,
      };
      const state = {
        threadId: 'smoke', projectId: 'workspace', ready: true, switching: false, threads: [], requests: [],
        attachments: [], settings: {}, queue: [],
        capabilities: { codex: { models: [{
          id: 'smoke-fast', speedOption: {
            id: 'serviceTier', type: 'enum', values: ['flex', 'priority'], standardValue: 'flex', fastValue: 'priority',
          },
        }] } },
        messages: [
          { id: 'user-1', role: 'user', content: '帮我把窄屏下的播放控制和进度条排好。窗口缩小时也要能看清歌名。' },
          assistant,
          { id: 'user-2', role: 'user', content: '用键盘也能调整播放进度吗？' },
        ],
        activities: [
          activity('command', { kind: 'commandExecution', title: 'npm test', detail: '20 passing' }),
          activity('change', { kind: 'fileChange', title: '更新播放控件', payload: { changes: [
            { path: 'public/player.css' }, { path: 'public/player.css' },
          ] } }),
          activity('noise', { kind: 'agentMessage', title: 'Assistant message' }),
        ],
      };
      const report = (error) => { throw error; };
      let replyToMessage;
      const thread = { provider: 'codex', status: 'idle' };
      const controller = mountTimeline({
        ui: { timeline }, state, agent: window.studioAgent, active: () => false,
        selectedThread: () => thread,
        run: (action) => action, report, composerSending: () => false, onReplyTo: entry => replyToMessage(entry),
      });
      timeline.addEventListener('smoke-dispose', () => {
        controller.dispose();
        timeline.remove();
        productionTimeline.hidden = false;
        document.body.classList.toggle('mr-studio-has-messages', hadMessages);
      }, { once: true });
      const dock = document.querySelector('[data-ui="dock"]');
      controller.render();
      const dockChecks = await checkDockPrompt(state, dock, timeline, composerMarkup, mountComposer, handler => { replyToMessage = handler; });
      const group = timeline.querySelector('.mr-work-group');
      const summary = group.querySelector('.mr-work-summary');
      const trace = group.querySelector('.mr-work-trace');
      const workGroupCollapsed = summary.getAttribute('aria-expanded') === 'false' && trace.hidden
        && summary.textContent.includes('已工作 · 3 步') && !timeline.querySelector('.mr-card');
      summary.click();
      const workGroupExpanded = !trace.hidden && trace.children.length === 3
        && [...trace.querySelectorAll('pre')].some((output) => output.textContent === '20 passing');
      state.messages[1] = { ...assistant, content: assistant.content + '\n\n可以用方向键调整进度。' };
      controller.render();
      const newSummary = timeline.querySelector('.mr-work-summary');
      const workGroupPreserved = newSummary.getAttribute('aria-expanded') === 'true';
      newSummary.click();
      const highlighted = timeline.querySelector('code .mr-tok-attr')?.textContent === 'display';
      const block = timeline.querySelector('.mr-code');
      const fold = block.querySelector('.mr-code-toggle');
      const startsCollapsed = block.classList.contains('is-collapsed') && fold.textContent === '展开全部 20 行';
      fold.click();
      const expanded = !block.classList.contains('is-collapsed') && fold.textContent === '收起代码';
      fold.click();
      const codeFolded = startsCollapsed && expanded && block.classList.contains('is-collapsed');
      const filesVisible = timeline.querySelector('.mr-files-strip')?.textContent.includes('改动 1 个文件')
        && timeline.querySelector('.mr-file-chip')?.title === 'public/player.css';
      const ticks = [...timeline.parentElement.querySelectorAll('.mr-minimap-tick')];
      const minimapVisible = ticks.map((tick) => tick.dataset.messageId).join(',') === 'user-1,user-2'
        && ticks.some((tick) => tick.getAttribute('aria-current') === 'true');
      const htmlText = '<img src=x onerror=alert(1)>';
      const html = highlightCode(htmlText, 'html');
      const safeHighlight = html.textContent === htmlText && !html.querySelector('img') && !!html.querySelector('.mr-tok-type');
      thread.status = 'running';
      controller.render();
      const waiting = timeline.querySelector('[data-ui="thinkingRow"]');
      const thinkingRow = waiting === timeline.lastElementChild
        && !!waiting?.querySelector('.mr-thinking-emblem svg[data-icon="brain"]')
        && waiting.querySelector('.mr-live-shine')?.textContent === '正在思考…'
        && !!waiting.querySelector('.mr-work-duration')?.textContent;
      const streaming = { id: 'assistant-2', role: 'assistant', status: 'streaming', content: '', created_at: Date.now() - 65_000 };
      state.messages.push(streaming);
      controller.render();
      const waitingForFirstDelta = timeline.querySelector('[data-ui="thinkingRow"]') === waiting;
      state.messages[3] = { ...streaming, reasoning: '检查键盘事件。' };
      controller.render();
      const runningGroup = timeline.querySelector('.mr-work-group[data-running]');
      const thinkingGroup = !!runningGroup?.querySelector('.mr-thinking-emblem svg[data-icon="brain"]')
        && !!runningGroup.querySelector('.mr-live-shine')
        && runningGroup.querySelector('.mr-work-duration').textContent === '1m 05s'
        && !runningGroup.closest('.mr-message').textContent.includes('正在生成…')
        && !timeline.querySelector('[data-ui="thinkingRow"]');
      state.messages.pop();
      thread.status = 'idle';
      const originalMessages = state.messages;
      state.messages = [...Array.from({ length: 135 }, (_, index) => ({
        id: 'history-' + index, role: 'user', content: 'Earlier message ' + index,
      })), ...originalMessages];
      controller.render();
      const load = timeline.querySelector('[data-ui="loadEarlier"]');
      const cardCount = () => timeline.querySelectorAll('.mr-message').length;
      const tickCount = () => timeline.nextElementSibling.querySelectorAll('.mr-minimap-tick').length;
      const initialWindow = load === timeline.firstElementChild
        && load?.textContent.includes('88') && cardCount() === 50 && tickCount() === 40
        && timeline.querySelector('.mr-message')?.dataset.messageId === 'history-88';
      timeline.scrollTop = 0;
      const previousHeight = timeline.scrollHeight;
      load?.click();
      const historyExpanded = initialWindow && load?.textContent.includes('8')
        && cardCount() === 130 && tickCount() === 40
        && timeline.querySelector('.mr-message')?.dataset.messageId === 'history-8'
        && Math.abs(timeline.scrollTop - (timeline.scrollHeight - previousHeight)) <= 2;
      state.threadId = 'another-thread';
      controller.render();
      const historyReset = cardCount() === 50 && tickCount() === 40 && load?.textContent.includes('88');
      state.messages = originalMessages;
      state.threadId = 'smoke';
      controller.render();
      if (capture) {
        timeline.scrollTop = 0;
        document.activeElement?.blur();
      }
      return {
        ...dockChecks, workGroupCollapsed, workGroupExpanded, workGroupPreserved, highlighted,
        codeFolded, filesVisible, minimapVisible, safeHighlight, thinkingRow, waitingForFirstDelta, thinkingGroup,
        historyExpanded, historyReset,
      };
    };
    const fixtureScript = [
      "import { mountTimeline } from '/studio/modules/timeline.js';",
      "import { highlightCode } from '/studio/modules/highlight.js';",
      "import { composerMarkup, mountComposer } from '/studio/modules/composer.js';",
      "import { mountSidebar } from '/studio/modules/sidebar.js';",
      "const checkDockPrompt = " + checkDockPrompt.toString() + ";",
      "const checkSidebar = " + checkSidebar.toString() + ";",
      "const script = document.getElementById('mr-smoke-module');",
      "try {",
      "  const detail = await (" + renderFixture.toString() + ")(" + Boolean(chatCapture) + ", mountTimeline, highlightCode, checkDockPrompt, composerMarkup, mountComposer);",
      "  script.dispatchEvent(new CustomEvent('smoke-result', { detail: { ...detail, ...checkSidebar(mountSidebar) } }));",
      "} catch (error) {",
      "  script.dispatchEvent(new CustomEvent('smoke-result', { detail: { error: error.stack } }));",
      "}",
    ].join('\n');
    const fixture = await web.executeJavaScript('(' + ((source) => new Promise((resolve) => {
      const script = document.createElement('script');
      script.type = 'module';
      script.id = 'mr-smoke-module';
      script.textContent = source;
      function finish(result) {
        script.remove();
        resolve(result);
      }
      script.addEventListener('smoke-result', ({ detail }) => finish(detail), { once: true });
      script.addEventListener('error', () => finish({ error: 'Unable to load the smoke fixture module' }), { once: true });
      document.head.append(script);
    })).toString() + ')(' + JSON.stringify(fixtureScript) + ')');
    assert.deepEqual(fixture, {
      seamless: true, dockQuestion: true, optionSelected: true, nextQuestion: true,
      nativeAnswers: true, draftRestored: true, approvalOptions: true, declineFeedback: true,
      replyBannerWorks: true, speedToggleWorks: true,
      workGroupCollapsed: true, workGroupExpanded: true, workGroupPreserved: true, highlighted: true,
      codeFolded: true, filesVisible: true, minimapVisible: true, safeHighlight: true,
      thinkingRow: true, waitingForFirstDelta: true, thinkingGroup: true, historyExpanded: true, historyReset: true,
      subagentsCollapsed: true, subagentAttention: true, subagentsExpanded: true, subagentsRecollapsed: true,
      selectedSubagentVisible: true, subagentSearch: true, subagentSearchCollapsed: true,
    });
    if (chatCapture) {
      await new Promise((resolve) => setTimeout(resolve, 140));
      fs.writeFileSync(chatCapture, (await web.capturePage()).toPNG());
    }
  } finally {
    await web.executeJavaScript(disposeFixture);
  }
  const opened = await web.executeJavaScript("window.studioPreview.open({ viewport: 'mobile', bounds: { x: 10, y: 55, width: 500, height: 300 } })");
  assert.equal(opened.viewport, 'mobile');
  assert.equal(opened.open, true);
  assert.equal(win.contentView.children.length, initialChildren + 1);
  assert.equal(await web.executeJavaScript("document.querySelector('[data-ui=previewSidebar]').getAttribute('aria-expanded')"), 'true');
  const closed = await web.executeJavaScript('window.studioPreview.close()');
  assert.equal(closed.open, false);
  assert.equal(win.contentView.children.length, initialChildren);
  assert.equal(await web.executeJavaScript("document.querySelector('[data-ui=previewSidebar]').getAttribute('aria-expanded')"), 'false');
  await checkTypingStage(web);
}

async function checkT3BackendRenderer(win) {
  const web = win.webContents;
  const initialChildren = win.contentView.children.length;
  const projectDir = fs.mkdtempSync(path.join(process.env.MINERADIO_STARTUP_QA_USER_DATA, 'project-'));
  const snapshot = await web.executeJavaScript('(' + (async (cwd) => {
    const agent = window.studioAgent;
    const bootstrap = await agent.bootstrap();
    const hasCredentials = (value) => /token=|wsTicket=|set-cookie|cookie\s*:/i.test(value);
    const selectors = ['#mr-studio-root', '.mr-dock', '.mr-music', '.mr-composer', '.mr-timeline',
      '[data-ui="agentPill"]', '[data-ui="stageAura"]'];
    const hidden = selectors.filter(selector => {
      const element = document.querySelector(selector);
      return !element?.getClientRects().length || getComputedStyle(element).visibility !== 'visible';
    });
    const capabilities = Object.entries(bootstrap.capabilities || {});
    const provider = capabilities.find(([, cap]) => cap.available || cap.models?.length)?.[0];
    const status = bootstrap.t3Status;
    const studioHtml = () => document.getElementById('mr-studio-root')?.outerHTML || '';
    const clean = !hasCredentials(JSON.stringify(bootstrap)) && !hasCredentials(studioHtml());
    const connection = {
      connected: status?.connected, mode: status?.mode, backendEngine: bootstrap.backendEngine,
      origin: /^http:\/\/127\.0\.0\.1:\d+$/.test(status?.origin) ? status.origin : '',
    };
    if (!clean || !connection.connected || !provider) {
      return { ...connection, clean, hidden, providerPresent: Boolean(provider) };
    }

    const project = await agent.createProject({ cwd });
    const title = 'Isolated T3 smoke thread';
    const thread = await agent.createThread({ projectId: project.id, title, provider });
    const read = await agent.readThread(thread.id);
    const next = await agent.bootstrap();
    const projects = document.querySelector('[data-ui="projects"]');
    const waitFor = async (predicate, timeoutMs = 5000) => {
      const deadline = performance.now() + timeoutMs;
      while (!predicate()) {
        if (performance.now() >= deadline) return false;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      return true;
    };
    const hasSettingsCredentials = (data) => {
      if (typeof data === 'string') {
        const value = data.replace(/\[REDACTED\]/gi, '');
        return /(?:token|ticket|api[-_]?key|password|secret)\s*[=:]\s*[^\s&#]+|(?:bearer|basic)\s+[\w+/.-]+/i.test(value);
      }
      if (!data || typeof data !== 'object') return false;
      return Object.entries(data).some(([key, value]) =>
        (/^(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|ws[-_]?ticket|secret|password|authorization|cookie|set-cookie|env)$/i.test(key)
          && value != null && value !== '' && value !== '[REDACTED]')
        || hasSettingsCredentials(value));
    };
    const initialSettings = await agent.getT3Settings();
    const t3SettingsRead = Boolean(initialSettings.ok && !initialSettings.unavailableReason
      && initialSettings.settings?.defaultRuntimeMode && initialSettings.providers?.some((item) => item.allModels?.length));
    const updatedSettings = await agent.updateT3Settings({ defaultRuntimeMode: 'approval-required', keepAwakeWhileAgentsWork: false });
    const persistedSettings = await agent.getT3Settings();
    const matchesSettings = (result) => result.ok && result.settings?.defaultRuntimeMode === 'approval-required'
      && result.settings.keepAwakeWhileAgentsWork === false;
    const t3SettingsPersisted = matchesSettings(updatedSettings) && matchesSettings(persistedSettings);

    const ui = (name) => document.querySelector('[data-ui="' + name + '"]');
    ui('settingsToggle').click();
    await waitFor(() => ui('settings').open);
    ui('sandboxTab').click();
    ui('defaultRuntimeMode').value = 'auto-accept-edits';
    ui('saveSandboxSettings').click();
    await waitFor(() => !ui('saveSandboxSettings').disabled);
    const studioSandboxSaved = (await agent.bootstrap()).settings.defaultRuntimeMode === 'auto-accept-edits'
      && matchesSettings(await agent.getT3Settings());
    ui('modelTab').click();
    const t3ProvidersRendered = await waitFor(() => {
      const section = ui('t3ProvidersSection');
      const cards = [...section.querySelectorAll('[data-provider]')];
      const allowed = /^(?:codex|antigravity|acp|agy|opencode)$/i;
      const expected = persistedSettings.providers.filter(({ instanceId, driver }) =>
        [instanceId, driver].some((value) => allowed.test(String(value ?? '').trim())));
      return !section.hidden && cards.length > 0 && cards.length === expected.length
        && !cards.some(({ dataset }) => /^(?:claudeAgent|cursor|grok|fx|kiro|museCode|pi|openai)$/i.test(dataset.provider))
        && expected.every((item) => {
          const card = cards.find((entry) => entry.dataset.provider === item.instanceId);
          const checkboxes = [...card?.querySelectorAll('.mr-t3-model-grid input[type=checkbox]') || []];
          return checkboxes.length === item.allModels.length
            && checkboxes.every((input, index) => input.value === item.allModels[index].id && input.checked === !item.allModels[index].hidden);
        });
    });
    const t3SettingsClean = ![initialSettings, updatedSettings, persistedSettings].some(hasSettingsCredentials);
    const historyScan = await agent.scanAgentSessions();
    const t3HistoryScanned = historyScan.ok === true && Array.isArray(historyScan.candidates);
    ui('importTab').click();
    const t3ImportOpened = await waitFor(() => !ui('importPanel').hidden
      && ui('importTab').getAttribute('aria-selected') === 'true'
      && !ui('scanAgentHistory').disabled && /^(找到 \d+ 个项目|未找到本机历史记录)/.test(ui('agentHistoryStatus').textContent), 20000);
    ui('cancelSettings').click();
    await waitFor(() => !ui('settings').open);
    const projectRendered = await waitFor(() => [...projects.options].some(option => option.value === project.id));
    if (projectRendered) {
      projects.value = project.id;
      projects.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const threadSelected = projectRendered && await waitFor(() =>
      ui('breadcrumb').textContent.includes(title) && !ui('modelPickerTrigger').disabled);
    if (threadSelected) ui('modelPickerTrigger').click();
    const threadRendered = threadSelected && await waitFor(() => !ui('modelPicker').hidden
      && Boolean(ui('providerList').querySelector('[data-provider="' + CSS.escape(provider) + '"][aria-pressed="true"]')));
    if (threadSelected) ui('modelPickerTrigger').click();
    let terminalRoundTrip = null;
    if (['terminalAttach', 'terminalWrite', 'terminalClose'].every((method) => typeof agent[method] === 'function')) {
      const identity = { threadId: thread.id, terminalId: 'studio-smoke' };
      let output = '';
      const unsubscribe = agent.onEvent(({ type, threadId, terminalId, event }) => {
        if (type === 'terminal_event' && threadId === identity.threadId && terminalId === identity.terminalId && event.type === 'output') {
          output += event.data;
        }
      });
      let attached;
      let written;
      let echoed;
      let closed;
      try {
        attached = await agent.terminalAttach({ ...identity, cols: 80, rows: 24 });
        written = await agent.terminalWrite({ ...identity, data: 'echo T3_SMOKE_TERM\r\n' });
        echoed = await waitFor(() => /^\s*T3_SMOKE_TERM\s*$/m.test(
          output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r/g, ''),
        ));
      } finally {
        unsubscribe();
        if (attached?.ok) closed = await agent.terminalClose(identity);
      }
      terminalRoundTrip = Boolean(attached?.ok && attached.snapshot && written?.ok && echoed && closed?.ok);
    }
    let scheduledTaskRoundTrip = null;
    if (['listScheduledTasks', 'upsertScheduledTask', 'deleteScheduledTask'].every((method) => typeof agent[method] === 'function')) {
      const initial = await agent.listScheduledTasks();
      const taskTitle = 'Studio isolated smoke schedule ' + crypto.randomUUID();
      const result = await agent.upsertScheduledTask({
        title: taskTitle, prompt: 'Echo T3_SMOKE_SCHEDULE', enabled: false,
        schedule: { type: 'interval', everyMs: 60000 }, projectId: project.id, threadMode: 'new_thread', provider,
      });
      const task = result?.task || result;
      let listed = false;
      let deleted = false;
      if (task?.id) {
        const containsTask = async () => (await agent.listScheduledTasks()).tasks.some(({ id }) => id === task.id);
        try {
          const deadline = performance.now() + 5000;
          while (!(listed = await containsTask()) && performance.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 50));
          }
        } finally {
          const removal = await agent.deleteScheduledTask({ id: task.id });
          if (removal?.ok !== false) {
            const deadline = performance.now() + 5000;
            while (!(deleted = !await containsTask()) && performance.now() < deadline) {
              await new Promise(resolve => setTimeout(resolve, 50));
            }
          }
        }
      }
      scheduledTaskRoundTrip = Boolean(initial?.ok && Array.isArray(initial.tasks) && !initial.unavailableReason
        && result?.ok !== false && task?.title === taskTitle && listed && deleted);
    }
    return {
      ...connection, hidden, providerPresent: true, projectRendered, threadRendered,
      terminalRoundTrip, scheduledTaskRoundTrip,
      t3SettingsRead, t3SettingsPersisted, t3SettingsClean, studioSandboxSaved, t3ProvidersRendered,
      t3HistoryScanned, t3ImportOpened,
      clean: clean && !hasCredentials(JSON.stringify(next)) && !hasCredentials(studioHtml()),
      projectPersisted: next.projects.some(item => item.id === project.id),
      threadPersisted: next.threads.some(item => item.id === thread.id && item.project_id === project.id),
      threadRead: read.thread?.id === thread.id && read.thread.title === title,
    };
  }).toString() + ')(' + JSON.stringify(projectDir) + ')');
  assert.equal(snapshot.clean, true, 'T3 connection data exposed credentials');
  assert.deepEqual(snapshot.hidden, [], 'MineRadio Studio controls must be visible');
  assert.equal(snapshot.connected, true, 'Isolated T3 Code Server did not connect');
  assert.equal(snapshot.mode, 't3-isolated');
  assert.equal(snapshot.backendEngine, 't3-isolated');
  assert.match(snapshot.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(snapshot.providerPresent, true, 'T3 Code Server reported no usable providers');
  assert.equal(snapshot.t3SettingsRead, true, 'T3 Server settings or provider models missing');
  assert.equal(snapshot.t3SettingsPersisted, true, 'T3 Server settings updates did not persist');
  assert.equal(snapshot.t3SettingsClean, true, 'T3 Server settings exposed credentials');
  assert.equal(snapshot.studioSandboxSaved, true, 'Studio sandbox settings did not save independently of T3 settings');
  assert.equal(snapshot.t3ProvidersRendered, true, 'T3 provider model visibility controls did not match server settings');
  assert.equal(snapshot.t3HistoryScanned, true, 'T3 agent history API did not return a candidate array');
  assert.equal(snapshot.t3ImportOpened, true, 'T3 history import panel did not open and finish its automatic scan');
  assert.equal(snapshot.projectPersisted, true, 'T3 project missing from bootstrap');
  assert.equal(snapshot.threadPersisted, true, 'T3 thread missing from bootstrap');
  assert.equal(snapshot.threadRead, true, 'T3 thread could not be read');
  assert.equal(snapshot.projectRendered, true, 'T3 project missing from the Studio project picker');
  assert.equal(snapshot.threadRendered, true, 'T3 thread or provider missing from Studio');
  if (snapshot.terminalRoundTrip !== null) assert.equal(snapshot.terminalRoundTrip, true, 'T3 terminal attach/write/output/close did not round-trip');
  if (snapshot.scheduledTaskRoundTrip !== null) assert.equal(snapshot.scheduledTaskRoundTrip, true, 'T3 scheduled task create/list/delete did not round-trip');
  assert.equal(win.contentView.children.length, initialChildren);
  const capture = process.env.T3MR_SMOKE_CAPTURE_T3_PATH;
  if (capture) {
    await web.executeJavaScript(`(async () => {
      await new Promise(resolve => setTimeout(resolve, 300));
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    })()`);
    fs.writeFileSync(capture, (await web.capturePage()).toPNG());
  }
  return { t3ServerOrigin: snapshot.origin };
}

function runElectron(backendEngine) {
  const version = require('electron/package.json').version;
  assert.equal(version, '42.4.1');
  const userData = fs.mkdtempSync(path.join(root, '.studio-smoke-'));
  try {
    const env = {
      ...process.env,
      MINERADIO_STARTUP_QA_HIDDEN: '1',
      MINERADIO_STARTUP_QA_EXIT_MS: '2200',
      MINERADIO_STARTUP_QA_USER_DATA: userData,
      T3MR_SMOKE_VERIFY_RENDERER: '1',
      // Electron's dev-only warning calls new URL() on the legacy loader's relative sourceURL.
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    if (backendEngine === 'local') delete env.T3MR_BACKEND_ENGINE;
    else env.T3MR_BACKEND_ENGINE = backendEngine;
    return new Promise((resolve, reject) => {
      const child = spawn(require('electron'), ['--enable-logging=stderr', root], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let combined = '';
      const capture = (chunk) => { combined = (combined + chunk).slice(-16000); };
      child.stdout.setEncoding('utf8').on('data', capture);
      child.stderr.setEncoding('utf8').on('data', capture);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        if (process.platform !== 'win32' || !child.pid) return child.kill();
        const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
        execFile(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
      }, 55000);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('close', (code, signal) => {
        clearTimeout(timer);
        if (timedOut || code !== 0 || signal) {
          reject(new Error((timedOut ? 'Electron timed out' : 'Electron exited with ' + (signal || code)) + '\n' + combined));
        } else resolve(combined);
      });
    }).then(async (output) => {
      assert.doesNotMatch(output, /uncaught exception|unhandled promise rejection|unable to load preload script|render-process-gone|\[StartupWindow\] did-fail-load/i);
      const errorLog = path.join(userData, 'startup-error.log');
      if (fs.existsSync(errorLog)) throw new Error(fs.readFileSync(errorLog, 'utf8'));
      const state = JSON.parse(fs.readFileSync(path.join(userData, 'startup-state.json'), 'utf8'));
      assert.equal(state.phase, 'ready', state.error ? state.error + '\n' + output : undefined);
      const rendererErrors = output.split(/\r?\n/).filter((line) =>
        /ERROR:CONSOLE|CONSOLE.*(?:Uncaught|Error loading dynamically imported module|Failed to load module script)/i.test(line));
      assert.deepEqual(rendererErrors, []);
      assert.ok(state.readyAt);
      assert.equal(state.runtimeName, 'T3 MineRadio Studio');
      assert.equal(state.studioSingleDom, true);
      assert.ok(state.events.some(({ phase }) => phase === 'server-ready'));
      assert.match(state.url, /^http:\/\/(?:127\.0\.0\.1|localhost):\d+\//);
      if (backendEngine === 't3-isolated') {
        assert.ok(fs.statSync(path.join(userData, 't3-server-isolated')).isDirectory());
        assert.match(state.t3ServerOrigin, /^http:\/\/127\.0\.0\.1:\d+$/);
        await assert.rejects(() => fetch(state.t3ServerOrigin, { signal: AbortSignal.timeout(5000) }),
          (error) => error?.cause?.code === 'ECONNREFUSED');
        console.log('Electron ' + version + ' passed the isolated T3 renderer workflow and shut down the managed server.');
      } else {
        console.log('Electron ' + version + ' passed renderer workflow checks with zero renderer errors, attached and detached the native drawer, and exited with code 0.');
      }
    }).finally(() => {
      assert.equal(path.dirname(path.resolve(userData)), root);
      fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5 });
    });
  } catch (error) {
    assert.equal(path.dirname(path.resolve(userData)), root);
    fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5 });
    throw error;
  }
}

if (require.main === module) {
  (async () => {
    testBounds();
    testSources();
    await runElectron('local');
    await runElectron('t3-isolated');
  })().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { checkStudioRenderer, checkT3BackendRenderer, testSources };
