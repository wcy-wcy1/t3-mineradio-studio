'use strict';

const WINDOW_MS = 1500;
const MIN_ELAPSED_MS = 600;
const MAX_KPS = 8;
const IDLE_DELAY_MS = 400;
const DECAY_INTERVAL_MS = 120;
const DECAY_FACTOR = 0.8;
const STOP_EPSILON = 0.015;

const typingCodes = new Set([
  'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'IntlBackslash',
  'Semicolon', 'Quote', 'Backquote', 'Comma', 'Period', 'Slash', 'NumpadDecimal',
  'NumpadAdd', 'NumpadSubtract', 'NumpadMultiply', 'NumpadDivide',
  'Space', 'Enter', 'NumpadEnter', 'Backspace',
]);

function isTypingKeyInput(input) {
  if (input?.type !== 'keyDown' || input.isAutoRepeat || input.control || input.alt || input.meta) return false;
  const { code } = input;
  return typeof code === 'string' && (/^(Key[A-Z]|Digit[0-9]|Numpad[0-9])$/.test(code) || typingCodes.has(code));
}

function createTypingCadenceTracker({
  onUpdate,
  now = () => performance.now(),
  setTimeout = globalThis.setTimeout,
  clearTimeout = globalThis.clearTimeout,
  setInterval = globalThis.setInterval,
  clearInterval = globalThis.clearInterval,
}) {
  let timestamps = [];
  let intensity = 0;
  let idleTimer;
  let decayTimer;
  let disposed = false;

  function clearTimers() {
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    if (decayTimer !== undefined) clearInterval(decayTimer);
    idleTimer = decayTimer = undefined;
  }

  function emit(pulse) {
    onUpdate({ intensity: Math.round(intensity * 10000) / 10000, pulse });
  }

  function clearCadence() {
    clearTimers();
    timestamps.length = 0;
    intensity = 0;
  }

  function startDecay() {
    idleTimer = undefined;
    decayTimer = setInterval(() => {
      intensity *= DECAY_FACTOR;
      if (intensity < STOP_EPSILON) clearCadence();
      emit(false);
    }, DECAY_INTERVAL_MS);
  }

  return {
    recordInput(input) {
      if (disposed || !isTypingKeyInput(input)) return;
      const timestamp = now();
      if (!Number.isFinite(timestamp)) return;
      timestamps = timestamps.filter((entry) => entry >= timestamp - WINDOW_MS);
      timestamps.push(timestamp);
      const elapsedMs = Math.max(MIN_ELAPSED_MS, timestamp - timestamps[0]);
      const kps = timestamps.length / (elapsedMs / 1000);
      intensity = Math.min(1, Math.max(0, kps / MAX_KPS));
      clearTimers();
      emit(true);
      if (intensity > 0 && idleTimer === undefined) idleTimer = setTimeout(startDecay, IDLE_DELAY_MS);
    },
    reset() {
      const wasActive = intensity > 0;
      clearCadence();
      if (wasActive) emit(false);
    },
    dispose() {
      disposed = true;
      clearCadence();
    },
  };
}

module.exports = {
  WINDOW_MS, MIN_ELAPSED_MS, MAX_KPS, IDLE_DELAY_MS, DECAY_INTERVAL_MS, DECAY_FACTOR, STOP_EPSILON,
  isTypingKeyInput, createTypingCadenceTracker,
};
