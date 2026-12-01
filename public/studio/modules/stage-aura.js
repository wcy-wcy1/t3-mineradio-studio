const phaseLabels = {
  idle: '就绪',
  thinking: '思考中',
  command: '执行命令',
  replying: '回复中',
  waiting: '等待确认',
  done: '已完成',
};

export const agentPillMarkup = '<button class="mr-agent-pill" type="button" data-ui="agentPill">'
  + '<span class="mr-agent-pill-dot" aria-hidden="true"></span><span data-ui="agentPhaseLabel" aria-live="polite">就绪</span></button>';

export const stageAuraMarkup = '<div class="mr-stage-aura" data-ui="stageAura" aria-hidden="true">'
  + Object.keys(phaseLabels).filter((phase) => phase !== 'idle')
    .map((phase) => '<span class="mr-stage-aura-layer mr-stage-aura-' + phase + '"></span>').join('')
  + '<span class="mr-stage-aura-layer mr-stage-aura-typing"></span>'
  + '</div>';

// Each pulse carries its own delay so the sweep and the paired pulses stay on the CSS rhythm.
const pulses = {
  thinking: [[0, 0, .52, .085, 4200]],
  command: [[-3.2, .1, .60, .10, 550], [0, .1, .49, .07, 550], [3.2, .1, .55, .08, 1100]],
  replying: [[0, -3.1, .58, .10, 490], [0, -1.5, .41, .06, 2710]],
  waiting: [[0, 0, .71, .13, 320], [0, 0, .48, .09, 1280]],
};

function between(min, max) {
  return min + Math.random() * (max - min);
}

function makeTrails(className, trailClass, size) {
  const layer = document.createElement('div');
  layer.className = className;
  layer.hidden = true;
  layer.setAttribute('aria-hidden', 'true');
  const trails = Array.from({ length: size }, () => {
    const trail = document.createElement('span');
    trail.className = trailClass;
    layer.append(trail);
    return trail;
  });
  return { layer, trails };
}

function animateTrail(trail, dx, dy, angle, peak, duration, startY = 0) {
  for (const animation of trail.getAnimations()) animation.cancel();
  const transform = (x, y) => 'translate3d(' + x + 'px, ' + y + 'px, 0) rotate(' + angle + 'deg)';
  trail.animate([
    { opacity: 0, transform: transform(0, startY) },
    { opacity: peak, transform: transform(dx * .22, startY + dy * .22), offset: .22 },
    { opacity: 0, transform: transform(dx, startY + dy) },
  ], { duration });
}

export function mountStageAura({ root, ui, on, openDisplay, revealTimeline }) {
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let phase;
  let ripplePhase = '';
  let rippleTimer;
  let completionTimer;
  const typingEdge = ui.stageAura.querySelector('.mr-stage-aura-typing');
  const { layer: typingSky, trails: meteors } = makeTrails('mr-typing-sky', 'mr-typing-meteor', 14);
  ui.stageAura.append(typingSky);
  let meteorIndex = 0;
  let lastMeteorAt = -Infinity;

  function typingEnabled() {
    return phase === 'idle' && root.dataset.stageTyping === 'on'
      && !root.inert && !document.hidden && !motion.matches;
  }

  function stopTyping() {
    typingEdge.style.opacity = '0';
    window.setMineradioTypingFlow?.(0);
    if (typingSky.hidden) return;
    for (const trail of meteors) {
      for (const animation of trail.getAnimations()) animation.cancel();
    }
    typingSky.hidden = true;
    lastMeteorAt = -Infinity;
  }

  function onTyping({ intensity, pulse }) {
    if (!typingEnabled()) return;
    const opacity = (0.16 + intensity * 0.44) * (pulse ? 1 : Math.min(1, intensity / 0.18));
    typingEdge.style.opacity = String(opacity);
    window.setMineradioTypingFlow?.(intensity);
    if (!pulse || intensity <= 0) return;
    if (typingSky.hidden) typingSky.hidden = false;

    const now = performance.now();
    if (now - lastMeteorAt < 95) return;
    lastMeteorAt = now;
    const meteorCount = intensity >= 0.48 ? 2 : 1;
    for (let i = 0; i < meteorCount; i++) {
      const meteor = meteors[meteorIndex];
      meteorIndex = (meteorIndex + 1) % meteors.length;
      meteor.style.left = between(16, 102).toFixed(2) + '%';
      meteor.style.top = between(-10, 44).toFixed(2) + '%';
      meteor.style.height = between(96, 185 + intensity * 35).toFixed(1) + 'px';
      const angle = between(28, 36);
      const radians = angle * Math.PI / 180;
      const distance = between(260, 450 + intensity * 80);
      animateTrail(meteor, -Math.sin(radians) * distance, Math.cos(radians) * distance,
        angle, between(.78, .98), between(1020, 1520));
    }
  }

  function stopRipples() {
    if (!ripplePhase) return;
    clearTimeout(rippleTimer);
    ripplePhase = '';
    window.triggerMineradioAgentRipple?.clear?.();
  }

  function sync(restart = false) {
    if (!typingEnabled()) stopTyping();
    const enabled = phase !== 'idle' && root.dataset.stageFollow === 'on'
      && !root.inert && !document.hidden && !motion.matches;
    if (!enabled) {
      stopRipples();
      return;
    }
    if (!restart && ripplePhase === phase) return;
    clearTimeout(rippleTimer);
    ripplePhase = phase;
    if (phase === 'done') {
      window.triggerMineradioAgentRipple?.(0, 0, 1.15, .24);
      return;
    }
    const sequence = pulses[phase];
    function emit(index) {
      const [x, y, strength, burst, delay] = sequence[index];
      window.triggerMineradioAgentRipple?.(x, y, strength, burst);
      rippleTimer = setTimeout(() => emit((index + 1) % sequence.length), delay);
    }
    emit(0);
  }

  function setPhase(next, tool = false, completed = false) {
    if (next !== phase || completed) {
      clearTimeout(completionTimer);
      if (phase === 'done' && next === 'done') {
        for (const animation of ui.stageAura.querySelector('.mr-stage-aura-done').getAnimations()) {
          animation.currentTime = 0;
        }
      }
      phase = next;
      root.dataset.agentPhase = phase;
      if (completed) completionTimer = setTimeout(() => setPhase('idle'), 2400);
    }
    const label = phase === 'command' && tool ? '调用工具' : phaseLabels[phase];
    if (ui.agentPhaseLabel.textContent !== label) ui.agentPhaseLabel.textContent = label;
    ui.agentPill.title = phase === 'waiting' ? '等待确认 · 点击定位待确认卡片'
      : phase === 'idle' || phase === 'done' ? '舞台跟随 Agent · 点击打开显示设置'
      : label + ' · 点击跳到最新消息';
    sync(completed);
  }

  on(ui.agentPill, 'click', () => phase === 'idle' || phase === 'done' ? openDisplay() : revealTimeline(phase));
  const syncVisibility = () => {
    ui.stageAura.hidden = document.hidden;
    sync();
  };
  document.addEventListener('visibilitychange', syncVisibility);
  motion.addEventListener('change', syncVisibility);
  const stageVisibility = new MutationObserver(syncVisibility);
  stageVisibility.observe(root, { attributes: true, attributeFilter: ['inert', 'data-stage-typing'] });
  setPhase('idle');
  syncVisibility();

  return {
    setPhase,
    sync,
    onTyping,
    isDone: () => phase === 'done',
    dispose() {
      clearTimeout(completionTimer);
      stopTyping();
      typingSky.remove();
      stopRipples();
      document.removeEventListener('visibilitychange', syncVisibility);
      motion.removeEventListener('change', syncVisibility);
      stageVisibility.disconnect();
    },
  };
}
