import { button, effortIcon, icon, iconButton, node, options, providers, setIcon, svgIcon, fileBasename } from './icons.js';

const dockProviders = [['codex', 'Codex'], ['acp', 'Antigravity']];
const pastedImageExtensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const rasterPreviewMime = /^image\/(?:png|jpeg|webp|gif|avif|bmp)$/i;
const providerIcons = new Map([
  ['codex', 'providerCodex'], ['acp', 'providerAntigravity'],
  ['antigravity', 'providerAntigravity'], ['claude', 'providerClaude'],
  ['claude-code', 'providerClaude'], ['openai', 'providerApi'],
  ['agy', 'providerAntigravity'], ['opencode', 'providerOpencode'],
]);
function providerIcon(id, label) {
  if (providerIcons.has(id)) return providerIcons.get(id);
  if (/opencode/i.test(label)) return 'providerOpencode';
  if (/codex/i.test(label)) return 'providerCodex';
  if (/antigravity/i.test(label)) return 'providerAntigravity';
  if (/claude/i.test(label)) return 'providerClaude';
  return 'providerApi';
}

export function isAllowedProvider(id, info = {}) {
  return [id, info.instanceId, info.driver].some((value) =>
    /^(?:codex|antigravity|acp|agy|opencode)$/i.test(String(value ?? '').trim()));
}

export function availableProviders(state, threadProvider) {
  const connected = ['t3-shared', 't3-isolated'].includes(state.backendEngine) && state.t3Status?.connected;
  const available = connected ? Object.entries(state.capabilities)
    .filter(([id, cap]) => (cap.available || cap.models?.length) && isAllowedProvider(id, cap))
    .map(([id, cap]) => [id, cap.label || providers[id] || id]) : dockProviders;
  const current = state.capabilities[threadProvider];
  if (threadProvider && !available.some(([id]) => id === threadProvider)
      && (!connected || !isAllowedProvider(threadProvider, current))) {
    return [...available, [threadProvider, current?.label || providers[threadProvider] || threadProvider]];
  }
  return available;
}

export const composerMarkup = `
            <form class="mr-composer" data-ui="composer">
              <div class="mr-queue-strip" data-ui="messageQueue" aria-label="排队消息" hidden></div>
              <section class="mr-dock-prompt" data-ui="dockPrompt" aria-label="等待 Agent 请求" hidden></section>
              <div class="mr-reply-banner" data-ui="replyBanner" hidden>
                ${icon('reply')}<span data-ui="replyCaption" aria-live="polite"></span>
                <button class="mr-icon-button" type="button" data-ui="clearReply" title="取消引用回复" aria-label="取消引用回复">${icon('x')}</button>
              </div>
              <div class="mr-actions mr-context-chips" data-ui="contextChips" aria-label="已引用文件" hidden></div>
              <div class="mr-actions mr-attachments-bar" data-ui="attachments" hidden></div>
              <textarea class="mr-prompt" rows="1" placeholder="给 Agent 发一条消息…" aria-label="消息" aria-keyshortcuts="/ Control+K Shift+Tab" aria-autocomplete="list" aria-controls="mr-composer-commands" data-ui="prompt"></textarea>
              <div class="mr-composer-request-bar" data-ui="requestBar" hidden></div>
              <div class="mr-composer-bar" data-ui="composerBar">
                <div class="mr-composer-left">
                  <button class="mr-icon-button" type="button" data-ui="unfold" title="展开音乐控制" aria-label="展开音乐控制" hidden>${icon('music')}</button>
                  <button class="mr-icon-button" type="button" data-ui="pickAttachments" title="附加文件" aria-label="附加文件">${icon('paperclip')}</button>
                  <button class="mr-icon-button" type="button" data-ui="stashToggle" title="提示词暂存箱" aria-label="提示词暂存箱" aria-expanded="false">${icon('bookmark')}</button>
                  <button class="mr-icon-button" type="button" data-ui="delegateToggle" title="启动子代理" aria-label="启动子代理" aria-expanded="false" aria-controls="mr-studio-delegate">${icon('sparkles')}</button>
                  <span class="mr-branch-tag" data-ui="composerBranch" hidden></span>
                </div>
                <div class="mr-composer-right">
                  <button class="mr-composer-pill mr-model-trigger" type="button" data-ui="modelPickerTrigger" aria-haspopup="dialog" aria-expanded="false" aria-controls="mr-model-picker">
                    <span class="mr-picker-truncate" data-ui="modelTriggerLabel"></span><span class="mr-effort-signal" data-ui="modelTriggerEffort"></span>
                    <span class="mr-speed-bolt" data-ui="modelTriggerSpeed" hidden>${icon('zap')}</span>
                  </button>
                  <button class="mr-composer-pill mr-mode-badge" type="button" data-ui="modeBadge" title="切换到常规模式" hidden>${icon('compass')}计划</button>
                  <button class="mr-composer-pill" type="button" data-ui="runtimeTrigger" aria-haspopup="menu" aria-expanded="false" aria-controls="mr-runtime-menu">
                    <span class="mr-runtime-label" data-ui="runtimeLabel"></span>
                  </button>
                  <button class="mr-icon-button mr-stop" type="button" data-ui="stop" title="中止当前回复" aria-label="中止当前回复" hidden>${icon('square')}</button>
                  <button class="mr-icon-button mr-send" type="submit" data-ui="send" title="发送消息" aria-label="发送消息">${icon('arrowUp')}</button>
                </div>
              </div>
            </form>
            <section class="mr-model-picker mr-popover mr-glass" data-ui="modelPicker" id="mr-model-picker" role="dialog" aria-label="模型与推理设置" hidden>
              <div class="mr-picker-columns">
                <div class="mr-picker-sidebar">
                  <div class="mr-picker-providers" data-ui="providerList" role="group" aria-label="提供商"></div>
                  <button class="mr-icon-button" type="button" data-ui="settingsDock" title="配置模型与 API" aria-label="配置模型与 API" aria-expanded="false" aria-haspopup="dialog">${icon('settings')}</button>
                </div>
                <div class="mr-picker-models">
                  <div class="mr-picker-search">
                    ${icon('search')}<input type="search" data-ui="modelSearch" role="combobox" aria-controls="mr-picker-model-list" aria-expanded="false" aria-autocomplete="list" placeholder="搜索模型…" aria-label="搜索模型">
                  </div>
                  <div class="mr-picker-list" id="mr-picker-model-list" data-ui="modelList" role="listbox" aria-label="模型"></div>
                </div>
                <div class="mr-picker-effort">
                  <div class="mr-picker-effort-head"><span>推理强度</span><span class="mr-picker-truncate" data-ui="effortModel"></span></div>
                  <div class="mr-picker-list" data-ui="effortList" role="radiogroup" aria-label="推理强度"></div>
                </div>
              </div>
              <div class="mr-picker-footer">
                <div class="mr-picker-modes" role="radiogroup" aria-label="交互模式">
                  <button type="button" role="radio" aria-checked="true" data-ui="modeDefault">常规</button>
                  <button type="button" role="radio" aria-checked="false" data-ui="modeToggle">计划</button>
                </div>
                <div class="mr-picker-modes mr-picker-speed" data-ui="speedToggleGroup" role="radiogroup" aria-label="响应速度" hidden>
                  <button type="button" role="radio" aria-checked="true" data-ui="speedStandard">标准</button>
                  <button type="button" role="radio" aria-checked="false" data-ui="speedFast">${icon('zap')}极速</button>
                </div>
                <button class="mr-composer-pill" type="button" data-ui="pickerRuntimeTrigger" aria-haspopup="menu" aria-expanded="false" aria-controls="mr-runtime-menu">
                  <span data-ui="pickerRuntimeLabel"></span>${icon('chevronDown')}
                </button>
              </div>
            </section>
            <div class="mr-runtime-menu mr-popover mr-glass" data-ui="runtimeMenu" id="mr-runtime-menu" role="menu" aria-label="运行权限" hidden></div>
            <section class="mr-stash mr-popover mr-feature-glass" data-ui="stash" aria-label="提示词暂存箱" hidden>
              <button class="mr-feature-primary" type="button" data-ui="stashSave">暂存当前草稿</button>
              <div class="mr-stash-list" data-ui="stashList"></div>
              <small class="mr-panel-note" data-ui="stashStatus" role="status" hidden></small>
            </section>
            <div class="mr-cmd-menu mr-popover mr-glass" data-ui="commands" id="mr-composer-commands" role="listbox" aria-label="输入建议" hidden></div>
            <form class="mr-popover mr-delegate mr-glass" id="mr-studio-delegate" data-ui="delegate" aria-label="启动子代理" hidden>
              <label>任务<textarea data-ui="delegatePrompt" rows="3" required></textarea></label>
              <label>角色<select data-ui="delegateRole"><option value="implementation">实现</option><option value="review">审查</option><option value="research">研究</option><option value="test">测试</option></select></label>
              <label>提供商<select data-ui="delegateProvider"></select></label>
              <label>模型<select data-ui="delegateModel"></select></label>
              <button class="mr-primary" type="submit">启动子代理</button>
            </form>`;

export function mountComposer({ ui, state, agent, active, selectedThread, run, on, update, createThread, patchThread, popover, upsert, actions, report, openFile }) {
  function modelOptions(provider, current) {
    const models = new Map((state.capabilities[provider]?.models || []).map(({ id, label }) => [id, label || id]));
    if (state.t3Status?.connected) return [...models];
    const configured = provider === 'openai' ? state.settings.openai?.models
      : state.settings[provider + 'CustomModels']?.map((id) => ({ id }));
    for (const { id, label } of configured || []) {
      if (label || !models.has(id)) models.set(id, label || id);
    }
    if (current && !models.has(current)) models.set(current, current);
    return models.size ? [...models] : [['', '配置模型']];
  }
  const effortLabels = new Map([
    ['auto', '自动'], ['low', '轻度'], ['medium', '均衡'], ['high', '深度'],
    ['xhigh', '极深'], ['max', '极限'], ['ultra', '超深'], ['ultrathink', '超深'],
  ]);
  const effortLevels = new Map([['auto', 0], ['low', 1], ['medium', 2], ['high', 3],
    ['xhigh', 4], ['max', 5], ['ultra', 5], ['ultrathink', 5]]);
  function effortOptions(provider, modelId, current) {
    const model = (state.capabilities[provider]?.models || []).find(({ id }) => id === modelId);
    const list = model?.reasoningEfforts?.length ? [...model.reasoningEfforts] : ['low', 'medium', 'high', 'xhigh'];
    if (current && !list.includes(current)) list.push(current);
    return list.map((value) => [value, effortLabels.get(value) || value]);
  }
  function speedOptionFor(provider, modelId) {
    return state.capabilities[provider]?.models?.find(({ id }) => id === modelId)?.speedOption;
  }
  function isFastEnabled(thread, option) {
    return option?.fastValue != null && thread?.service_tier === option.fastValue;
  }
  const permissions = [
    ['approval-required', '需审批', 'shieldAlert', '在沙盒内运行，按需请求批准'],
    ['auto-accept-edits', '自动编辑', 'shieldCheck', '自动批准文件编辑'],
    ['auto', '自动模式', 'shield', '由后端自动处理运行审批'],
    ['full-access', '完全权限', 'lockOpen', '允许在完整权限下运行'],
  ];
  const localPermissions = permissions.filter(([mode]) => mode !== 'auto');
  let browsedProvider;
  let highlightedModel = -1;
  let runtimeOrigin;
  let pendingModel;
  const currentEffort = () => selectedThread()?.reasoning_effort || 'medium';
  let sending = false;
  let replyTo;
  let mentionedFiles = new Set();
  function clearReply() {
    replyTo = undefined;
    ui.replyBanner.hidden = true;
    ui.replyCaption.textContent = '';
    ui.replyCaption.removeAttribute('title');
  }
  function setReplyTo(entry) {
    if (!entry) return clearReply();
    replyTo = entry;
    const caption = '回复 ' + entry.label + '：' + (entry.excerpt.replace(/\s+/g, ' ').trim() || '附件消息');
    ui.replyCaption.textContent = ui.replyCaption.title = caption;
    ui.replyBanner.hidden = false;
    ui.prompt.focus();
  }
  on(ui.clearReply, 'click', () => {
    clearReply();
    ui.prompt.focus();
  });
  let renderedQueue;
  let renderedThread;
  const requestStates = new Map();
  const activeRequest = () => state.requests?.find(request => !request.threadId || request.threadId === state.threadId) ?? null;
  let requestView;
  let normalPrompt = '';

  function answerFor(question, reply) {
    const text = (reply.customTexts.get(question.id) || '').trim();
    const selected = [...(reply.selections.get(question.id) || [])];
    return question.multiSelect ? [...selected, ...(text ? [text] : [])] : text || selected[0] || '';
  }

  function isAnswered(question, reply) {
    return question.required === false || answerFor(question, reply).length > 0
      || Boolean(reply.questionAttachments.get(question.id)?.length);
  }

  function currentQuestion() {
    return requestView?.questions[requestView.reply.questionIndex];
  }

  function visibleAttachments() {
    const question = currentQuestion();
    if (question) return requestView.reply.questionAttachments.get(question.id) || [];
    return requestView ? [] : state.attachments;
  }

  function attachmentDestination() {
    const question = currentQuestion();
    if (!question) return requestView ? null : () => state.attachments;
    const { reply } = requestView;
    if (!reply.questionAttachments.has(question.id)) reply.questionAttachments.set(question.id, []);
    return () => reply.questionAttachments.get(question.id);
  }

  async function respond(view, response) {
    const { request, reply } = view;
    if (requestView?.reply !== reply || reply.submitting || state.switching || !state.ready) return;
    reply.submitting = true;
    updateRequestControls();
    try {
      const result = await agent.respondRequest(request.id, response);
      if (!result || result.ok === false) throw new Error(result?.error || '该请求已结束');
      state.requests = state.requests.filter(({ id }) => id !== request.id);
      requestStates.delete(request.id);
      const restoreFocus = requestView === view && ui.composer.contains(document.activeElement);
      renderComposer();
      if (restoreFocus) ui.prompt.focus();
      update('timeline', 'composer');
    } finally {
      reply.submitting = false;
      updateRequestControls();
    }
  }

  function showQuestion(view, index) {
    view.reply.questionIndex = index;
    renderRequest(view);
    ui.prompt.focus();
  }

  function advanceQuestion(view) {
    const { reply, questions } = view;
    if (reply.submitting || state.switching || !state.ready) return;
    const index = reply.questionIndex;
    if (!isAnswered(questions[index], reply)) return;
    if (index < questions.length - 1) return showQuestion(view, index + 1);
    const unanswered = questions.findIndex(question => !isAnswered(question, reply));
    if (unanswered !== -1) return showQuestion(view, unanswered);
    const answers = Object.fromEntries(questions.map(question => [question.id, answerFor(question, reply)]));
    const attachmentsByQuestionId = Object.fromEntries(questions.flatMap(({ id }) => {
      const items = reply.questionAttachments.get(id);
      return items?.length ? [[id, items.map(({ previewUrl, ...attachment }) => attachment)]] : [];
    }));
    return respond(view, {
      answers, ...(Object.keys(attachmentsByQuestionId).length ? { attachmentsByQuestionId } : {}),
    });
  }

  function approve(view, decision, optionId) {
    const feedback = decision === 'decline' && view.request.supportsFeedback !== false
      ? view.reply.feedbackText.trim() : '';
    return respond(view, { decision, ...(optionId ? { optionId } : {}), ...(feedback ? { feedback } : {}) });
  }

  function updateRequestControls() {
    if (!requestView) return;
    const { request, reply, questions, primary } = requestView;
    const disabled = reply.submitting || state.switching || !state.ready;
    const question = currentQuestion();
    const supportsFeedback = request.kind === 'approval' && request.supportsFeedback !== false;
    ui.prompt.hidden = !question && !supportsFeedback;
    ui.prompt.disabled = disabled;
    for (const control of ui.dockPrompt.querySelectorAll('button')) control.disabled = disabled;
    for (const control of ui.requestBar.querySelectorAll('button')) control.disabled = disabled;
    if (primary && question) {
      primary.disabled = disabled || !isAnswered(question, reply);
      primary.textContent = reply.submitting ? '提交中…'
        : reply.questionIndex === questions.length - 1 ? '提交回答' : '下一题';
    }
  }

  function renderRequest(view) {
    const { request, reply, questions } = view;
    const question = currentQuestion();
    const isQuestion = request.kind === 'question';
    const header = node('div', 'mr-dock-prompt-head');
    const badge = node('span', 'mr-dock-prompt-badge', isQuestion ? '等待回答' : '需要审批');
    const heading = isQuestion
      ? (questions.length > 1 ? '问题 ' + (reply.questionIndex + 1) + ' / ' + questions.length : question?.header)
      : request.title;
    const body = node('div', 'mr-dock-prompt-body');
    body.id = 'mr-dock-prompt-details';
    body.hidden = reply.collapsed;
    const toggle = button(reply.collapsed ? '展开' : '收起', () => {
      reply.collapsed = !reply.collapsed;
      body.hidden = reply.collapsed;
      toggle.textContent = reply.collapsed ? '展开' : '收起';
      toggle.setAttribute('aria-expanded', String(!reply.collapsed));
    }, 'mr-dock-ghost');
    toggle.setAttribute('aria-controls', body.id);
    toggle.setAttribute('aria-expanded', String(!reply.collapsed));
    header.append(badge, node('span', 'mr-dock-prompt-title', heading || ''), toggle);
    if (isQuestion) header.append(iconButton('x', '忽略问题', run(() => respond(view, { dismiss: true }))));

    const left = node('div', 'mr-composer-request-actions');
    const right = node('div', 'mr-composer-request-actions');
    view.primary = null;
    view.decline = null;
    ui.prompt.toggleAttribute('data-secret', Boolean(question?.isSecret));
    if (question?.isSecret) ui.prompt.spellcheck = false;
    else ui.prompt.removeAttribute('spellcheck');
    if (isQuestion) {
      body.append(node('p', 'mr-dock-prompt-question', question?.question || question?.header || request.prompt || request.title));
      if (question?.isSecret) body.append(node('small', 'mr-dock-prompt-hint', '回答将隐藏显示'));
      const choices = question?.options || [];
      if (choices.length) {
        const list = node('div', 'mr-dock-prompt-options');
        const selected = reply.selections.get(question.id) || new Set();
        reply.selections.set(question.id, selected);
        function markSelection() {
          for (const control of list.children) {
            const checked = selected.has(control.value);
            control.toggleAttribute('data-selected', checked);
            control.setAttribute('aria-pressed', String(checked));
          }
        }
        for (const [index, option] of choices.entries()) {
          const label = option.label ?? option.name ?? String(option);
          const value = String(option.value ?? label);
          const control = button('', () => {
            const checked = selected.has(value);
            if (!question.multiSelect) selected.clear();
            if (checked) selected.delete(value);
            else selected.add(value);
            markSelection();
            updateRequestControls();
          }, 'mr-dock-option');
          control.value = value;
          const copy = node('span', 'mr-dock-option-copy');
          copy.append(node('span', '', label));
          if (option.description) copy.append(node('small', '', option.description));
          const check = node('span', 'mr-dock-option-check', '✓');
          check.setAttribute('aria-hidden', 'true');
          control.append(node('span', 'mr-dock-option-number', String(index + 1)), copy, check);
          list.append(control);
        }
        list.addEventListener('keydown', event => {
          if (!event.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey && /^[1-9]$/.test(event.key)) {
            const option = list.children[Number(event.key) - 1];
            if (option) {
              event.preventDefault();
              option.click();
              option.focus();
            }
          }
        });
        markSelection();
        body.append(list);
      }
      ui.prompt.value = reply.customTexts.get(question?.id) || '';
      ui.prompt.placeholder = choices.length ? '输入自定义回答，或留空使用上方所选项…' : '输入你的回答…';
      ui.prompt.setAttribute('aria-label', '问题回答');
      if (question) {
        left.append(iconButton('paperclip', '附加文件', run(pickAttachments)));
        if (reply.questionIndex > 0) left.append(button('上一题', () => showQuestion(view, reply.questionIndex - 1), 'mr-dock-ghost'));
        left.append(node('small', 'mr-dock-prompt-hint', 'Enter 提交 · Shift+Enter 换行'));
        view.primary = button('', run(() => advanceQuestion(view)), 'mr-dock-submit');
        right.append(view.primary);
      }
    } else {
      if (request.reason) body.append(node('p', 'mr-dock-prompt-question', request.reason));
      const call = request.payload?.toolCall;
      const details = [
        request.command, request.files || call?.locations || request.permissions,
        request.cwd, request.grantRoot, request.rawInput ?? call?.rawInput ?? call?.content,
      ].filter(value => value != null && value !== '').map(value => typeof value === 'string' ? value : JSON.stringify(value, null, 2));
      if (details.length) body.append(node('pre', 'mr-dock-prompt-details', [...new Set(details)].join('\n')));
      ui.prompt.value = reply.feedbackText;
      ui.prompt.placeholder = '输入反馈以拒绝并引导 Agent…';
      ui.prompt.setAttribute('aria-label', '拒绝反馈');
      const acpDecisions = { allow_once: 'accept', allow_always: 'acceptForSession', reject_once: 'decline', reject_always: 'decline' };
      const labels = { accept: '批准', acceptForSession: '本会话允许', acceptAlways: '始终允许', decline: '拒绝', cancel: '取消' };
      const options = (request.options || []).flatMap(option => {
        const decision = option.decision ?? acpDecisions[option.kind];
        return decision ? [{ ...option, decision }] : [];
      });
      const approvalOptions = options.length ? options : ['decline', 'acceptForSession', 'accept'].map(decision => ({ decision }));
      for (const { decision, label, name, optionId, warning } of approvalOptions) {
        const style = decision === 'accept' ? 'mr-dock-submit'
          : decision === 'decline' ? 'mr-dock-ghost mr-dock-decline' : 'mr-dock-action';
        const control = button(label || name || labels[decision] || decision, run(() => approve(view, decision, optionId)), style);
        if (warning) control.title = warning;
        if (decision === 'decline' && !view.decline) view.decline = control;
        (decision === 'decline' ? left : right).append(control);
      }
    }
    ui.dockPrompt.replaceChildren(header, body);
    ui.requestBar.replaceChildren(left, right);
    renderAttachments();
    resizeComposer();
    updateRequestControls();
  }

  function syncRequest() {
    const request = activeRequest();
    for (const [id, reply] of requestStates) {
      if (!state.switching && reply.threadId === state.threadId && !state.requests.some(item => item.id === id)) requestStates.delete(id);
    }
    if (request === (requestView?.request ?? null)) return;
    if (request) {
      if (!requestView) normalPrompt = ui.prompt.value;
      closeMenus();
      const reply = requestStates.get(request.id) || {
        threadId: state.threadId, questionIndex: 0, collapsed: false,
        selections: new Map(), customTexts: new Map(), questionAttachments: new Map(),
        feedbackText: '', submitting: false,
      };
      requestStates.set(request.id, reply);
      const questions = request.kind === 'question' ? (request.questions || []).map((question, index) => {
        const id = question.id || String(index);
        const schema = request.payload?.requestedSchema?.properties?.[id];
        return {
          ...question, id,
          multiSelect: question.multiSelect ?? Boolean(question.allowMultiple || schema?.type === 'array'),
          options: question.options ?? schema?.items?.enum ?? schema?.enum ?? (schema?.type === 'boolean' ? ['true', 'false'] : []),
        };
      }) : [];
      reply.questionIndex = Math.min(reply.questionIndex, Math.max(0, questions.length - 1));
      requestView = { request, reply, questions };
      ui.dockPrompt.hidden = ui.requestBar.hidden = false;
      ui.composerBar.hidden = true;
      ui.prompt.setAttribute('autocomplete', 'off');
      renderRequest(requestView);
    } else {
      requestView = undefined;
      ui.dockPrompt.hidden = ui.requestBar.hidden = true;
      ui.dockPrompt.replaceChildren();
      ui.requestBar.replaceChildren();
      ui.composerBar.hidden = ui.prompt.hidden = false;
      ui.prompt.value = normalPrompt;
      ui.prompt.placeholder = '给 Agent 发一条消息…';
      ui.prompt.setAttribute('aria-label', '消息');
      ui.prompt.removeAttribute('autocomplete');
      ui.prompt.removeAttribute('spellcheck');
      ui.prompt.removeAttribute('data-secret');
      renderAttachments();
      resizeComposer();
    }
  }
  function renderQueue() {
    const { queue, threadId } = state;
    if (queue === renderedQueue && threadId === renderedThread) return;
    renderedQueue = queue;
    renderedThread = threadId;
    ui.messageQueue.hidden = !queue.length;
    ui.messageQueue.replaceChildren(...queue.map((item) => {
      const row = node('div', 'mr-queue-item');
      const text = item.text || (item.attachments?.length || 0) + ' 个附件';
      const preview = node('span', 'mr-queue-text', text);
      preview.title = text;
      const payload = { threadId, itemId: item.id ?? item.itemId };
      const act = (method) => run(async () => {
        steer.disabled = cancel.disabled = true;
        try {
          await method(payload);
        } finally {
          steer.disabled = cancel.disabled = false;
        }
      });
      const steer = iconButton('cornerDownRight', '立即插话', act(agent.steerQueuedMessage));
      const cancel = iconButton('x', '取消排队', act(agent.cancelQueuedMessage));
      row.append(node('small', '', '排队中'), preview, steer, cancel);
      return row;
    }));
  }
  function pickerSelection() {
    const thread = selectedThread();
    const pending = pendingModel?.threadId === state.threadId ? pendingModel : null;
    const providerChoices = availableProviders(state, thread?.provider);
    const preferred = pending?.provider || thread?.provider || state.settings.defaultProvider || 'codex';
    const [provider, providerLabel] = providerChoices.find(([id]) => id === preferred)
      || providerChoices[0] || [preferred, providers[preferred] || preferred];
    const model = pending?.model || thread?.model || modelOptions(provider)[0]?.[0] || '';
    const modelLabel = modelOptions(provider, model).find(([id]) => id === model)?.[1] || model || '选择模型';
    const effort = currentEffort();
    const runtime = thread?.runtime_mode || 'full-access';
    const supported = state.capabilities[provider]?.supportedRuntimeModes;
    const runtimeOptions = state.backendEngine === 'local' ? localPermissions
      : state.t3Status?.connected && supported?.length
        ? permissions.filter(([mode]) => supported.includes(mode) || mode === thread?.runtime_mode)
        : permissions;
    return {
      providerChoices, provider, providerLabel, model, modelLabel, effort, runtimeOptions,
      permission: runtimeOptions.find(([mode]) => mode === runtime) || runtimeOptions[0],
    };
  }

  const signal = effort => effortIcon(effortLevels.get(effort) ?? 0);
  let renderedPicker;
  let renderedSignal;
  function renderPicker() {
    const selection = pickerSelection();
    const { providerChoices, provider, providerLabel, model, modelLabel, effort, permission } = selection;
    const effortLabel = effortLabels.get(effort) || effort;
    const speedOption = speedOptionFor(provider, model);
    const fast = isFastEnabled(selectedThread(), speedOption);
    ui.speedToggleGroup.hidden = !speedOption;
    ui.speedStandard.setAttribute('aria-checked', String(!fast));
    ui.speedFast.setAttribute('aria-checked', String(fast));
    ui.modelTriggerSpeed.hidden = !fast;
    const title = [providerLabel, modelLabel, effortLabel];
    if (fast) title.push('极速');
    setIcon(ui.modelPickerTrigger, providerIcon(provider, providerLabel), title.join(' · '));
    ui.modelTriggerLabel.textContent = modelLabel;
    if (renderedSignal !== effort) {
      renderedSignal = effort;
      ui.modelTriggerEffort.replaceChildren(signal(effort));
    }
    const [, runtimeLabel, runtimeIcon] = permission;
    setIcon(ui.runtimeTrigger, runtimeIcon, runtimeLabel);
    setIcon(ui.pickerRuntimeTrigger, runtimeIcon, runtimeLabel);
    ui.runtimeLabel.textContent = runtimeLabel;
    ui.pickerRuntimeLabel.textContent = runtimeLabel;
    ui.effortModel.textContent = modelLabel;
    ui.effortModel.title = modelLabel;
    if (ui.modelPicker.hidden) return;

    if (!providerChoices.some(([id]) => id === browsedProvider)) browsedProvider = provider;
    const query = ui.modelSearch.value.trim().toLowerCase();
    const results = providerChoices.flatMap(([id, label]) => {
      if (!query && id !== browsedProvider) return [];
      return modelOptions(id, id === provider ? model : undefined)
        .filter(([value, name]) => value && (!query || [value, name, label].some(text => text.toLowerCase().includes(query))))
        .map(([value, name]) => ({ id, label, value, name }));
    });
    const efforts = effortOptions(provider, model, effort);
    const renderKey = JSON.stringify([providerChoices, provider, model, browsedProvider, query, results, efforts, effort]);
    if (renderKey === renderedPicker) return;
    renderedPicker = renderKey;
    const focused = document.activeElement;
    let restoreFocus;
    ui.providerList.replaceChildren(...providerChoices.map(([id, label]) => {
      const control = iconButton(providerIcon(id, label), label, () => {
        browsedProvider = id;
        ui.modelSearch.value = '';
        highlightedModel = -1;
        renderPicker();
      });
      control.dataset.provider = id;
      control.setAttribute('aria-pressed', String(id === browsedProvider));
      if (focused?.parentElement === ui.providerList && focused.dataset.provider === id) restoreFocus = control;
      return control;
    }));
    ui.modelList.replaceChildren(...results.map(({ id, label, value, name }, index) => {
      const control = button(null, run(() => selectModel(id, value)), 'mr-picker-row');
      const selected = id === provider && value === model;
      control.id = 'mr-picker-model-' + index;
      control.tabIndex = -1;
      control.setAttribute('role', 'option');
      control.setAttribute('aria-selected', String(selected));
      control.toggleAttribute('data-selected', selected);
      control.title = name;
      control.append(node('span', 'mr-picker-truncate', name));
      if (query) control.append(node('small', 'mr-picker-provider-badge mr-picker-truncate', label));
      if (selected) control.append(svgIcon('check'));
      return control;
    }));
    if (!results.length) ui.modelList.append(node('p', 'mr-picker-empty', query ? '没有匹配的模型' : '暂无可选模型'));
    markModel(highlightedModel < results.length ? highlightedModel : -1);

    ui.effortList.replaceChildren(...efforts.map(([value, label]) => {
      const control = button(null, run(() => !pendingModel && value !== currentEffort() && patchThread({ reasoningEffort: value })), 'mr-picker-row');
      control.value = value;
      control.setAttribute('role', 'radio');
      control.setAttribute('aria-checked', String(value === effort));
      control.append(signal(value), node('span', 'mr-picker-truncate', label));
      if (value === effort) control.append(svgIcon('check'));
      if (focused?.matches('[data-ui="effortList"] > button') && focused.value === value) restoreFocus = control;
      return control;
    }));
    if (restoreFocus) restoreFocus.focus({ preventScroll: true });
  }

  function markModel(index, scroll = false) {
    highlightedModel = index;
    for (const [position, row] of [...ui.modelList.children].entries()) row.toggleAttribute('data-highlighted', position === index);
    const row = ui.modelList.children[index];
    if (row?.id) {
      ui.modelSearch.setAttribute('aria-activedescendant', row.id);
      if (scroll) row.scrollIntoView({ block: 'nearest' });
    } else ui.modelSearch.removeAttribute('aria-activedescendant');
  }

  async function selectModel(provider, model) {
    if (ui.modelPickerTrigger.disabled || pendingModel) return;
    browsedProvider = provider;
    ui.modelSearch.value = '';
    highlightedModel = -1;
    ui.modelSearch.focus();
    const thread = selectedThread();
    if (thread?.provider === provider && thread.model === model) return renderPicker();
    pendingModel = { threadId: state.threadId, provider, model };
    renderPicker();
    try {
      await patchThread({ provider, model });
    } finally {
      pendingModel = null;
      renderPicker();
    }
  }

  function renderRuntimeMenu() {
    const { permission, runtimeOptions } = pickerSelection();
    ui.runtimeMenu.replaceChildren(...runtimeOptions.map(([mode, label, glyph, description]) => {
      const control = button(null, run(() => {
        closeRuntimeMenu(true);
        if (mode !== permission[0]) return patchThread({ runtimeMode: mode });
      }), 'mr-picker-row mr-runtime-option');
      const selected = mode === permission[0];
      control.dataset.runtimeMode = mode;
      control.setAttribute('role', 'menuitemradio');
      control.setAttribute('aria-checked', String(selected));
      control.tabIndex = -1;
      const copy = node('span', 'mr-runtime-copy');
      copy.append(node('span', '', mode === 'approval-required' ? '需审批（沙盒）' : label), node('small', 'mr-picker-truncate', description));
      control.append(svgIcon(glyph), copy);
      if (selected) control.append(svgIcon('check'));
      return control;
    }));
  }

  function syncPromptState() {
    const hasText = Boolean(ui.prompt.value.trim());
    ui.send.disabled = !state.ready || state.switching || sending || !(hasText || state.attachments.length);
    ui.stashSave.disabled = !hasText;
  }

  function renderComposer() {
    syncRequest();
    ui.contextChips.hidden = Boolean(requestView) || !mentionedFiles.size;
    const thread = selectedThread();
    const plan = thread?.interaction_mode === 'plan';
    ui.modeBadge.hidden = !plan;
    ui.modeDefault.setAttribute('aria-checked', String(!plan));
    ui.modeToggle.setAttribute('aria-checked', String(plan));
    const busy = active(thread);
    setIcon(ui.send, 'arrowUp', busy ? '加入队列 (Enter) · 立即插话 (Ctrl+Enter)' : '发送消息');
    ui.stop.hidden = !busy;
    ui.stop.disabled = state.switching;
    syncPromptState();
    renderQueue();
    ui.prompt.disabled = !state.ready;
    const disabled = !thread || busy || state.switching;
    for (const control of [ui.modelPickerTrigger, ui.runtimeTrigger, ui.pickerRuntimeTrigger,
      ui.modeDefault, ui.modeToggle, ui.modeBadge, ui.speedStandard, ui.speedFast, ui.delegateToggle]) control.disabled = disabled;
    if (disabled && (!ui.modelPicker.hidden || !ui.runtimeMenu.hidden || !ui.delegate.hidden)) dismissMenus();
    renderPicker();
    ui.pickAttachments.disabled = !state.ready;
    ui.stashToggle.disabled = !state.ready || !state.projectId;
    ui.composerBranch.textContent = thread?.branch || '';
    ui.composerBranch.title = thread?.worktree_path || thread?.branch || '';
    ui.composerBranch.hidden = !thread?.branch;
    updateRequestControls();
  }
  function renderAttachments() {
    const attachments = visibleAttachments();
    ui.attachments.replaceChildren(...attachments.map((attachment) => {
      const removeAttachment = () => {
        const index = attachments.indexOf(attachment);
        if (index !== -1) attachments.splice(index, 1);
        renderAttachments();
        renderComposer();
      };
      if (attachment.isImage && attachment.previewUrl) {
        const card = node('div', 'mr-attachment-card');
        card.title = attachment.name;
        const thumbnail = node('img', 'mr-attachment-preview');
        thumbnail.alt = attachment.name;
        thumbnail.addEventListener('error', () => {
          delete attachment.previewUrl;
          renderAttachments();
        }, { once: true });
        thumbnail.src = attachment.previewUrl;
        const remove = button('', removeAttachment, 'mr-attachment-remove');
        remove.append(svgIcon('x'));
        remove.title = '移除 ' + attachment.name;
        remove.setAttribute('aria-label', '移除 ' + attachment.name);
        card.append(thumbnail, remove);
        return card;
      }
      const chip = button('', removeAttachment, 'mr-attachment');
      chip.append(node('span', '', attachment.name));
      chip.append(svgIcon('x'));
      chip.title = '移除 ' + attachment.name;
      return chip;
    }));
    ui.attachments.hidden = !attachments.length;
  }
  function renderContextChips() {
    ui.contextChips.replaceChildren(...[...mentionedFiles].map((relPath) => {
      const chip = node('div', 'mr-context-chip');
      chip.title = relPath;
      const label = fileBasename(relPath);
      const name = openFile
        ? button(label, run(() => openFile(relPath)), 'mr-context-file')
        : node('span', 'mr-context-file', label);
      const remove = iconButton('x', '移除 ' + label, () => {
        mentionedFiles.delete(relPath);
        renderContextChips();
      });
      chip.append(svgIcon('file'), name, remove);
      return chip;
    }));
    ui.contextChips.hidden = Boolean(requestView) || !mentionedFiles.size;
  }
  function setSpeed(fast) {
    const { provider, model } = pickerSelection();
    const option = speedOptionFor(provider, model);
    if (!option) return report('当前模型不支持极速模式');
    const thread = selectedThread();
    if (thread && !active(thread) && !state.switching) {
      const serviceTier = (fast ?? !isFastEnabled(thread, option)) ? option.fastValue : option.standardValue;
      return patchThread({ serviceTier });
    }
  }
  on(ui.speedStandard, 'click', () => setSpeed(false));
  on(ui.speedFast, 'click', () => setSpeed(true));
  function setMode(mode) {
    const thread = selectedThread();
    if (thread && !active(thread) && !state.switching && mode !== (thread.interaction_mode || 'default')) {
      return patchThread({ interactionMode: mode });
    }
  }
  const togglePlan = () => setMode(selectedThread()?.interaction_mode === 'plan' ? 'default' : 'plan');
  on(ui.modeToggle, 'click', () => setMode('plan'));
  on(ui.modeDefault, 'click', () => setMode('default'));
  on(ui.modeBadge, 'click', async () => {
    await setMode('default');
    ui.modelPickerTrigger.focus();
  });
  on(ui.stop, 'click', () => {
    const thread = selectedThread();
    if (active(thread)) return agent.interruptTurn(thread.id);
  });
  let lastPromptValue = '';
  let lastPromptHeight = 0;
  function resizeComposer() {
    const { value, style } = ui.prompt;
    if (value.length < 40 && !value.includes('\n')) {
      if (lastPromptHeight) style.height = '';
      lastPromptHeight = 0;
    } else {
      const mayShrink = !value.startsWith(lastPromptValue);
      if (mayShrink && lastPromptHeight) style.height = 'auto';
      const height = ui.prompt.scrollHeight;
      if (height !== lastPromptHeight || (mayShrink && lastPromptHeight)) {
        style.height = height ? height + 'px' : '';
        lastPromptHeight = height;
      }
    }
    lastPromptValue = value;
  }
  const drafts = new Map();
  const draftWrites = new Map();
  let draftThread = '';
  let draftTimer;

  function saveDraft(threadId, text) {
    const cached = drafts.get(threadId);
    const write = draftWrites.get(threadId);
    if (!threadId || (write ? write.text === text : cached?.saved === text)) return;
    const previous = write?.pending;
    const pending = (previous || Promise.resolve()).catch(() => {}).then(async () => {
      const result = await agent.saveDraft({ threadId, text });
      if (result?.ok === false) throw new Error(result.error);
      const current = drafts.get(threadId);
      if (current) current.saved = text;
    });
    draftWrites.set(threadId, { text, pending });
    void pending.catch(report).finally(() => {
      if (draftWrites.get(threadId)?.pending === pending) draftWrites.delete(threadId);
    });
  }
  function flushDraft() {
    clearTimeout(draftTimer);
    if (!draftThread) return;
    const cached = drafts.get(draftThread);
    if (cached) saveDraft(draftThread, cached.text);
    return draftWrites.get(draftThread)?.pending;
  }
  function promptChanged() {
    if (requestView) {
      const question = currentQuestion();
      if (question) requestView.reply.customTexts.set(question.id, ui.prompt.value);
      else requestView.reply.feedbackText = ui.prompt.value;
      resizeComposer();
      updateRequestControls();
      return;
    }
    cacheDraft(ui.prompt.value);
    resizeComposer();
    syncPromptState();
  }
  function cacheDraft(text) {
    if (draftThread) {
      const cached = drafts.get(draftThread) || { saved: '' };
      cached.text = text;
      drafts.set(draftThread, cached);
      clearTimeout(draftTimer);
      draftTimer = setTimeout(flushDraft, 400);
    }
  }
  function setPrompt(text, focus = false) {
    if (requestView) {
      normalPrompt = text;
      cacheDraft(text);
      return;
    }
    ui.prompt.value = text;
    closeSuggestions();
    promptChanged();
    if (focus) {
      ui.prompt.focus();
      ui.prompt.setSelectionRange(text.length, text.length);
    }
  }
  function switchDraft(previousProject, thread, backendChanged) {
    const id = state.threadId;
    if (!backendChanged && id === draftThread && previousProject === state.projectId) return;
    clearReply();
    closeSuggestions();
    mentionedFiles = new Set();
    renderContextChips();
    if (backendChanged) clearTimeout(draftTimer);
    else flushDraft();
    draftThread = id;
    if (backendChanged) requestStates.clear();
    normalPrompt = drafts.get(id)?.text ?? thread?.draft_text ?? '';
    if (!requestView) ui.prompt.value = normalPrompt;
    resizeComposer();
  }
  function restoreDraft(thread) {
    if (thread?.id !== draftThread || drafts.has(draftThread)) return;
    const text = thread.draft_text || '';
    drafts.set(draftThread, { text, saved: text });
    if (requestView) normalPrompt = text;
    else {
      ui.prompt.value = text;
      resizeComposer();
    }
  }
  function insertContext(text) {
    const current = requestView ? normalPrompt : ui.prompt.value;
    const separator = current && !current.endsWith('\n\n') ? (current.endsWith('\n') ? '\n' : '\n\n') : '';
    setPrompt(current + separator + text, true);
  }

  let stashRevision = 0;
  function closeStash() {
    stashRevision++;
    popover(ui.stash, ui.stashToggle, false);
  }
  async function renderStashes() {
    const projectId = state.projectId;
    const revision = ++stashRevision;
    const result = await agent.listStashes(projectId);
    if (revision !== stashRevision || projectId !== state.projectId || ui.stash.hidden) return;
    if (result?.ok === false) throw new Error(result.error);
    const entries = Array.isArray(result) ? result : result?.stashes || [];
    ui.stashStatus.textContent = entries.length ? '' : '暂存箱为空';
    ui.stashStatus.hidden = Boolean(entries.length);
    ui.stashList.replaceChildren(...entries.map(({ id, title, text }) => {
      const row = node('div', 'mr-stash-row');
      const restore = button(title || text, () => {
        closeStash();
        setPrompt(text, true);
      });
      restore.title = text;
      const remove = iconButton('x', '删除暂存', run(async () => {
        const result = await agent.deleteStash(id);
        if (result?.ok === false) throw new Error(result.error);
        if (!ui.stash.hidden) await renderStashes();
      }));
      row.append(restore, remove);
      return row;
    }));
  }
  on(ui.stashToggle, 'click', async () => {
    if (!ui.stash.hidden) return closeStash();
    closeMenus();
    popover(ui.stash, ui.stashToggle, true);
    ui.stashList.replaceChildren();
    ui.stashStatus.textContent = '正在读取…';
    ui.stashStatus.hidden = false;
    try {
      await renderStashes();
    } catch (error) {
      if (!ui.stash.hidden) ui.stashStatus.textContent = error.message;
    }
  });
  on(ui.stashSave, 'click', async () => {
    const { projectId, threadId } = state;
    const text = ui.prompt.value;
    if (!text.trim() || ui.stashSave.disabled) return;
    ui.stashSave.disabled = true;
    try {
      const title = text.trim().split(/\r?\n/, 1)[0].slice(0, 64);
      const result = await agent.saveStash({ projectId, title, text });
      if (result?.ok === false) throw new Error(result.error);
      if (threadId === state.threadId && projectId === state.projectId && text === (requestView ? normalPrompt : ui.prompt.value)) {
        setPrompt('');
        flushDraft();
      }
      if (!ui.stash.hidden && projectId === state.projectId) await renderStashes();
    } finally {
      renderComposer();
    }
  });
  function closeModelPicker() {
    closeRuntimeMenu();
    popover(ui.modelPicker, ui.modelPickerTrigger, false);
    ui.modelSearch.setAttribute('aria-expanded', 'false');
    markModel(-1);
  }

  function closeRuntimeMenu(restoreFocus = false) {
    const origin = runtimeOrigin;
    ui.runtimeMenu.hidden = true;
    origin?.setAttribute('aria-expanded', 'false');
    runtimeOrigin = undefined;
    if (restoreFocus && origin) (origin.disabled ? ui.prompt : origin).focus();
  }

  on(ui.modelPickerTrigger, 'click', () => {
    if (!ui.modelPicker.hidden) {
      closeModelPicker();
      ui.modelPickerTrigger.focus();
      return;
    }
    closeMenus();
    browsedProvider = pickerSelection().provider;
    ui.modelSearch.value = '';
    popover(ui.modelPicker, ui.modelPickerTrigger, true);
    ui.modelSearch.setAttribute('aria-expanded', 'true');
    renderPicker();
    ui.modelList.scrollTop = 0;
    ui.modelSearch.focus();
  });
  ui.modelSearch.addEventListener('input', () => {
    highlightedModel = ui.modelSearch.value.trim() ? 0 : -1;
    renderPicker();
    markModel(ui.modelList.firstElementChild?.id ? highlightedModel : -1, true);
  });
  ui.modelSearch.addEventListener('keydown', event => {
    if (event.isComposing || !ui.modelList.firstElementChild?.id) return;
    const { key } = event;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      const count = ui.modelList.children.length;
      const next = highlightedModel < 0 ? (key === 'ArrowDown' ? 0 : count - 1)
        : (highlightedModel + count + (key === 'ArrowDown' ? 1 : -1)) % count;
      markModel(next, true);
    } else if (key === 'Enter' && highlightedModel >= 0) {
      event.preventDefault();
      ui.modelList.children[highlightedModel].click();
    }
  });
  ui.settingsDock.addEventListener('click', () => {
    closeModelPicker();
    ui.modelPickerTrigger.focus();
  });
  for (const trigger of [ui.runtimeTrigger, ui.pickerRuntimeTrigger]) {
    on(trigger, 'click', () => {
      if (runtimeOrigin === trigger) return closeRuntimeMenu(true);
      if (pendingModel) return;
      if (trigger === ui.runtimeTrigger) closeMenus();
      renderRuntimeMenu();
      runtimeOrigin = trigger;
      popover(ui.runtimeMenu, trigger, true);
      (ui.runtimeMenu.querySelector('[aria-checked="true"]') || ui.runtimeMenu.firstElementChild)?.focus();
    });
  }
  ui.runtimeMenu.addEventListener('keydown', event => {
    const { key } = event;
    if (key === 'Tab') return closeRuntimeMenu(true);
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    const controls = [...ui.runtimeMenu.children];
    const index = controls.indexOf(document.activeElement);
    const next = key === 'Home' ? 0 : key === 'End' ? controls.length - 1
      : (index + controls.length + (key === 'ArrowDown' ? 1 : -1)) % controls.length;
    controls[next]?.focus();
  });
  document.addEventListener('pointerdown', ({ target }) => {
    if (!ui.stash.hidden && !ui.stash.contains(target) && !ui.stashToggle.contains(target)) closeStash();
    if (!ui.delegate.hidden && !ui.delegate.contains(target) && !ui.delegateToggle.contains(target)) {
      popover(ui.delegate, ui.delegateToggle, false);
    }
    if (!ui.runtimeMenu.hidden && !ui.runtimeMenu.contains(target) && !runtimeOrigin?.contains(target)) closeRuntimeMenu();
    if (!ui.modelPicker.hidden && !ui.modelPicker.contains(target) && !ui.modelPickerTrigger.contains(target)
        && !ui.runtimeMenu.contains(target)) closeModelPicker();
  });

  const commands = [
    ['plan', '切换计划 / 常规模式', togglePlan, 'compass'],
    ['fast', '切换标准 / 极速模式', () => setSpeed(), 'zap'],
    ['delegate', '派发子代理任务', openDelegate, 'sparkles'],
    ['preview', '打开或关闭网页预览', actions.preview, 'panelRight'],
    ['compact', '压缩当前会话上下文', actions.compact, 'rotateCcw'],
    ['fork', '从当前进度分支新会话', actions.fork, 'gitBranch'],
    ['clear', '清空当前会话消息', actions.clear, 'x'],
    ['settings', '打开模型与界面设置', actions.settings, 'settings'],
    ['diff', '打开或关闭代码 Diff 审阅', actions.diff, 'fileDiff'],
    ['scripts', '打开或关闭项目脚本', actions.scripts, 'terminal'],
    ['worktree', '新建 Git Worktree 分支会话', actions.worktree, 'gitBranch'],
    ['cmd', '打开命令面板', actions.palette, 'search'],
  ];
  let choices = [];
  let menuIndex = 0;
  let searchTimer;
  let searchRevision = 0;

  function closeSuggestions() {
    searchRevision++;
    clearTimeout(searchTimer);
    choices = [];
    ui.commands.hidden = true;
    ui.prompt.removeAttribute('aria-activedescendant');
  }
  function closeMenus() {
    closeSuggestions();
    closeModelPicker();
    popover(ui.delegate, ui.delegateToggle, false);
    closeStash();
  }
  function dismissMenus() {
    if (!ui.runtimeMenu.hidden && !runtimeOrigin?.disabled) return closeRuntimeMenu(true);
    const trigger = !ui.modelPicker.hidden ? ui.modelPickerTrigger
      : !ui.delegate.hidden ? delegateOrigin : ui.stashToggle;
    closeMenus();
    (trigger?.isConnected && !trigger.disabled ? trigger : ui.prompt).focus();
  }
  function markChoice(index, scroll = false) {
    menuIndex = index;
    for (const [i, item] of [...ui.commands.children].entries()) {
      item.setAttribute('aria-selected', String(i === index));
    }
    const activeOption = ui.commands.children[index];
    if (activeOption) ui.prompt.setAttribute('aria-activedescendant', activeOption.id);
    if (scroll) activeOption?.scrollIntoView({ block: 'nearest' });
  }
  function showSuggestions(items) {
    choices = items;
    ui.commands.hidden = !items.length;
    ui.commands.replaceChildren(...items.map(({ label, hint, iconName }, index) => {
      const row = button('', () => choose(index), 'mr-cmd-option');
      row.id = 'mr-command-option-' + index;
      row.setAttribute('role', 'option');
      row.tabIndex = -1;
      row.addEventListener('pointerdown', (event) => event.preventDefault());
      if (iconName) row.append(svgIcon(iconName));
      row.append(node('span', '', label), node('small', '', hint));
      return row;
    }));
    markChoice(0);
  }
  function choose(index) {
    const choice = choices[index];
    if (!choice) return;
    closeSuggestions();
    void run(choice.action)();
  }
  function showCommands(query, clearPrompt) {
    showSuggestions(commands.filter(([name]) => name.startsWith(query)).map(([name, hint, action, iconName]) => ({
      label: '/' + name, hint, iconName,
      action: () => {
        if (clearPrompt) setPrompt('');
        return action();
      },
    })));
  }
  function suggestions() {
    closeSuggestions();
    if (requestView) return;
    const value = ui.prompt.value;
    if (/^\/[a-z]*$/i.test(value)) {
      showCommands(value.slice(1).toLowerCase(), true);
      return;
    }
    const end = ui.prompt.selectionEnd;
    if (ui.prompt.selectionStart !== end) return;
    const mention = value.slice(0, end).match(/(?:^|\s)@([^\s@]*)$/);
    if (!mention) return;
    const query = mention[1];
    const start = end - query.length - 1;
    const projectId = state.projectId;
    const items = [];
    if ('子代理'.startsWith(query) || 'delegate'.startsWith(query.toLowerCase())) {
      items.push({
        label: '@子代理', hint: '派发子代理任务', iconName: 'sparkles',
        action: () => {
          ui.prompt.setRangeText('', start, end, 'end');
          promptChanged();
          openDelegate();
        },
      });
    }
    showSuggestions(items);
    if (!projectId || query === '子代理') return;
    const revision = searchRevision;
    searchTimer = setTimeout(run(async () => {
      const files = await agent.searchProjectFiles({ projectId, threadId: state.threadId || undefined, query, limit: 20 });
      if (revision !== searchRevision || ui.prompt.value !== value || projectId !== state.projectId
          || ui.prompt.selectionStart !== end || ui.prompt.selectionEnd !== end) return;
      const matches = Array.isArray(files) ? files : files?.files || [];
      showSuggestions([...matches.filter(({ relPath }) => relPath).map(({ relPath }) => {
        const label = fileBasename(relPath);
        return {
          label, hint: relPath.slice(0, -label.length).replace(/[/\\]$/, ''), iconName: 'file',
          action: () => {
            ui.prompt.setRangeText('', start, end, 'end');
            mentionedFiles.add(relPath);
            renderContextChips();
            promptChanged();
            ui.prompt.focus();
          },
        };
      }), ...items]);
    }), 120);
  }

  function openSlash(showAll = false) {
    ui.prompt.focus();
    if (requestView) return;
    if (!ui.prompt.value) setPrompt('/');
    ui.prompt.setSelectionRange(ui.prompt.value.length, ui.prompt.value.length);
    if (showAll && !/^\/[a-z]*$/i.test(ui.prompt.value)) {
      closeSuggestions();
      showCommands('', false);
    } else {
      suggestions();
    }
  }
  function openMention() {
    if (requestView) return ui.prompt.focus();
    const value = ui.prompt.value;
    if (!/(?:^|\s)@$/.test(value)) setPrompt(value + (value && !/\s$/.test(value) ? ' ' : '') + '@', true);
    else {
      ui.prompt.focus();
      ui.prompt.setSelectionRange(value.length, value.length);
    }
    suggestions();
  }
  ui.prompt.addEventListener('input', (event) => {
    promptChanged();
    if (!event.isComposing) suggestions();
  });
  ui.prompt.addEventListener('compositionend', suggestions);
  ui.prompt.addEventListener('click', suggestions);
  ui.prompt.addEventListener('blur', closeSuggestions);
  ui.prompt.addEventListener('keyup', (event) => {
    if (!event.defaultPrevented && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) suggestions();
  });
  async function submit(steer = false) {
    if (activeRequest() || state.switching || sending || !state.ready) return;
    const thread = selectedThread();
    const value = ui.prompt.value;
    const text = value.trim();
    const attachments = state.attachments.map(({ previewUrl, ...attachment }) => attachment);
    if (!text && !attachments.length) return;
    const command = commands.find(([name]) => '/' + name === text.toLowerCase());
    if (command) {
      setPrompt('');
      return command[2]();
    }
    const mode = active(thread) ? (steer ? 'steer' : 'queue') : 'auto';
    const reply = replyTo;
    const mentionDraft = mentionedFiles;
    const sentFiles = [...mentionDraft];
    const references = sentFiles
      .map(path => '@' + path)
      .filter(ref => !new RegExp('(?:^|\\s)' + RegExp.escape(ref) + '(?=\\s|$)').test(text));
    const outgoingText = [
      references.join('\n'), reply && '> ' + ui.replyCaption.textContent, text,
    ].filter(Boolean).join('\n\n');
    sending = true;
    closeSuggestions();
    renderComposer();
    update('timeline');
    try {
      const threadId = thread?.id || await createThread();
      if (!thread && state.threadId === threadId && !(requestView ? normalPrompt : ui.prompt.value)) setPrompt(value);
      const result = await agent.sendTurn({ threadId, text: outgoingText, attachments, mode });
      if (result?.ok === false) throw new Error(result.error);
      if (mentionedFiles === mentionDraft) {
        for (const path of sentFiles) mentionedFiles.delete(path);
        renderContextChips();
      }
      if (reply && replyTo === reply) clearReply();
      upsert(state.threads, result?.thread);
      if (state.threadId === threadId && ui.prompt.value === value) {
        setPrompt('');
        flushDraft();
      } else if (state.threadId !== threadId && drafts.get(threadId)?.text === value) {
        drafts.get(threadId).text = '';
        saveDraft(threadId, '');
      }
      state.attachments = state.attachments.filter(({ id }) => !attachments.some((item) => item.id === id));
      resizeComposer();
    } finally {
      sending = false;
      renderAttachments();
      update('sidebar', 'timeline', 'composer');
    }
  }
  ui.composer.addEventListener('submit', (event) => {
    event.preventDefault();
    void run(submit)();
  });
  ui.prompt.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const { key } = event;
    if (requestView) {
      if (key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (currentQuestion()) void run(() => advanceQuestion(requestView))();
        else if (ui.prompt.value.trim()) requestView.decline?.click();
      }
      return;
    }
    if (key === 'Tab' && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && ui.commands.hidden) {
      event.preventDefault();
      void run(togglePlan)();
      return;
    }
    if (!ui.commands.hidden && ['Escape', 'ArrowUp', 'ArrowDown', 'Enter', 'Tab'].includes(key) && !event.shiftKey && !event.ctrlKey) {
      event.preventDefault();
      if (key === 'Escape') closeSuggestions();
      else if (key === 'ArrowUp' || key === 'ArrowDown') {
        markChoice((menuIndex + choices.length + (key === 'ArrowUp' ? -1 : 1)) % choices.length, true);
      } else choose(menuIndex);
    } else if (key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void run(submit)(event.ctrlKey);
    }
  });

  async function pickAttachments() {
    const destination = attachmentDestination();
    if (!destination) return;
    const picked = await agent.pickAttachments();
    destination().push(...picked);
    renderAttachments();
    renderComposer();
    if (!agent.getAttachmentPreview) return;
    for (const attachment of picked.filter(({ isImage }) => isImage)) {
      void agent.getAttachmentPreview({ id: attachment.id, mimeType: attachment.mimeType }).then(result => {
        if (result?.ok && destination().includes(attachment)) {
          attachment.previewUrl = result.dataUrl;
          renderAttachments();
        }
      }).catch(() => {});
    }
  }
  on(ui.pickAttachments, 'click', pickAttachments);
  async function attachFiles(files) {
    const destination = attachmentDestination();
    if (!destination) return;
    if (files.some(file => file.size > 50 * 1024 * 1024)) throw new Error('附件过大（单文件上限 50 MB）');
    for (const file of files) {
      const extension = pastedImageExtensions[file.type];
      const name = file.name.trim() || (extension ? 'image.' + extension : 'attachment');
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error);
        reader.onload = () => resolve(reader.result);
        reader.readAsDataURL(file);
      });
      const dataBase64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      const attachment = await agent.saveDroppedAttachment({ name, mimeType: file.type, dataBase64 });
      if (attachment.isImage && rasterPreviewMime.test(attachment.mimeType)) {
        attachment.previewUrl = 'data:' + attachment.mimeType + ';base64,' + dataBase64;
      }
      destination().push(attachment);
      renderAttachments();
      renderComposer();
    }
  }
  for (const target of [ui.dock, ui.timeline]) {
    target.addEventListener('dragover', (event) => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
      if (state.ready && (!requestView || currentQuestion())) ui.dock.setAttribute('data-drop', '');
    });
    target.addEventListener('dragleave', (event) => {
      if (!target.contains(event.relatedTarget)) ui.dock.removeAttribute('data-drop');
    });
    target.addEventListener('drop', (event) => {
      const files = [...(event.dataTransfer?.files || [])];
      ui.dock.removeAttribute('data-drop');
      if (!files.length && !event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
      if (state.ready && files.length) void run(attachFiles)(files);
    });
  }
  ui.composer.addEventListener('paste', (event) => {
    if (!state.ready || !event.clipboardData || (requestView && !currentQuestion())) return;
    const { files, items } = event.clipboardData;
    const images = new Map();
    const pastedFiles = [...(files || []), ...Array.from(items || [], item => item.kind === 'file' ? item.getAsFile() : null)];
    for (const file of pastedFiles) {
      if (file && (/^image\//i.test(file.type) || /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|tiff?|webp)$/i.test(file.name))) {
        const key = JSON.stringify([file.name, file.type, file.size]);
        if (!images.has(key)) images.set(key, file);
      }
    }
    if (!images.size) return;
    event.preventDefault();
    void run(attachFiles)([...images.values()]);
  });
  function updateDelegateModels(provider = ui.delegateProvider.value) {
    const thread = selectedThread();
    options(ui.delegateProvider, availableProviders(state, thread?.provider), provider);
    const model = ui.delegateProvider.value === thread?.provider ? thread.model : '';
    options(ui.delegateModel, modelOptions(ui.delegateProvider.value, model), model);
  }
  let delegateOrigin;
  updateDelegateModels('codex');
  function openDelegate() {
    if (ui.delegateToggle.disabled || requestView) return;
    closeMenus();
    delegateOrigin = document.activeElement;
    updateDelegateModels(selectedThread().provider || 'codex');
    popover(ui.delegate, ui.delegateToggle, true);
    ui.delegatePrompt.focus();
  }
  on(ui.delegateToggle, 'click', () => {
    if (ui.delegate.hidden) openDelegate();
    else dismissMenus();
  });
  ui.delegateProvider.addEventListener('change', () => updateDelegateModels());
  ui.delegate.addEventListener('submit', (event) => {
    event.preventDefault();
    const parentThreadId = state.threadId;
    const prompt = ui.delegatePrompt.value.trim();
    if (!parentThreadId || !prompt) return;
    const submit = ui.delegate.querySelector('[type="submit"]');
    submit.disabled = true;
    void run(async () => {
      try {
        await agent.spawnSubagent({
          parentThreadId, prompt, role: ui.delegateRole.value,
          provider: ui.delegateProvider.value, model: ui.delegateModel.value || undefined,
        });
        if (!ui.delegate.hidden && state.threadId === parentThreadId) dismissMenus();
        ui.delegatePrompt.value = '';
      } finally {
        submit.disabled = false;
      }
    })();
  });
  return { render: renderComposer, modelOptions, currentEffort, updateDelegateModels, closeMenus, dismissMenus, openSlash, openMention,
    switchDraft, restoreDraft, flushDraft, insertContext, setReplyTo, clearReply, get sending() { return sending; } };
}
