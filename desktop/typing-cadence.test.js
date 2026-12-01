'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  WINDOW_MS, IDLE_DELAY_MS, DECAY_INTERVAL_MS, DECAY_FACTOR, STOP_EPSILON,
  isTypingKeyInput, createTypingCadenceTracker,
} = require('./typing-cadence');

const letter = { type: 'keyDown', code: 'KeyA' };

function setup(t) {
  const clock = t.mock.timers;
  clock.enable({ apis: ['Date', 'setTimeout', 'setInterval'] });
  const updates = [];
  const tracker = createTypingCadenceTracker({ onUpdate: (payload) => updates.push(payload), now: Date.now });
  return { clock, tracker, updates, tap: () => tracker.recordInput(letter) };
}

test('typing classifier uses physical codes and accepts Shift and IME input', () => {
  const accepted = [
    'KeyA', 'KeyZ', 'Digit0', 'Digit9', 'Numpad0', 'Numpad9',
    'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'IntlBackslash',
    'Semicolon', 'Quote', 'Backquote', 'Comma', 'Period', 'Slash', 'NumpadDecimal',
    'NumpadAdd', 'NumpadSubtract', 'NumpadMultiply', 'NumpadDivide', 'Space', 'Enter',
    'NumpadEnter', 'Backspace',
  ];
  for (const code of accepted) {
    assert.equal(isTypingKeyInput({ type: 'keyDown', code }), true, code);
  }
  assert.equal(isTypingKeyInput({ ...letter, shift: true }), true);
  assert.equal(isTypingKeyInput({ ...letter, key: 'Process' }), true);
});

test('typing classifier rejects navigation, shortcuts, modifiers, repeat and malformed input', () => {
  const rejected = [
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab', 'Escape', 'Delete', 'Home',
    'End', 'PageUp', 'PageDown', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight',
    'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'CapsLock', 'Keya', 'KeyAA',
    'Digit10', 'Numpad10', 'Unidentified', ...Array.from({ length: 24 }, (_, i) => 'F' + (i + 1)),
  ];
  for (const code of rejected) {
    assert.equal(isTypingKeyInput({ type: 'keyDown', code, key: 'a' }), false, code);
  }
  for (const flag of ['isAutoRepeat', 'control', 'alt', 'meta']) {
    assert.equal(isTypingKeyInput({ ...letter, [flag]: 1 }), false, flag);
  }
  for (const input of [null, undefined, {}, { ...letter, type: 'keyUp' }, { ...letter, code: 1 }]) {
    assert.equal(isTypingKeyInput(input), false);
  }
});

test('keypress and decay expose only a bounded numeric intensity and a boolean pulse', (t) => {
  const { tracker, clock, updates } = setup(t);
  const input = { ...letter };
  for (const field of ['key', 'text', 'toJSON']) {
    Object.defineProperty(input, field, { get: () => assert.fail('Read private field ' + field) });
  }
  tracker.recordInput(input);
  input.code = 'ArrowLeft';
  tracker.recordInput(input);
  clock.tick(IDLE_DELAY_MS);
  clock.tick(DECAY_INTERVAL_MS);
  assert.equal(updates.length, 2);
  for (const payload of updates) {
    assert.deepEqual(Object.keys(payload).sort(), ['intensity', 'pulse']);
    assert.ok(Number.isFinite(payload.intensity) && payload.intensity >= 0 && payload.intensity <= 1);
    assert.equal(typeof payload.pulse, 'boolean');
  }
  assert.deepEqual(updates.map(({ pulse }) => pulse), [true, false]);
});

test('two quick taps use the minimum elapsed time', (t) => {
  const { clock, updates, tap } = setup(t);
  tap();
  clock.tick(50);
  tap();
  assert.deepEqual(updates, [{ intensity: 0.2083, pulse: true }, { intensity: 0.4167, pulse: true }]);
});

test('twelve taps over the inclusive 1.5-second window reach full intensity', (t) => {
  const { clock, updates, tap } = setup(t);
  tap();
  for (let i = 1; i <= 11; i++) {
    clock.tick(Math.round(i * WINDOW_MS / 11) - Date.now());
    tap();
  }
  assert.deepEqual(updates.at(-1), { intensity: 1, pulse: true });
});

test('timestamps older than the window are pruned', (t) => {
  const { clock, updates, tap } = setup(t);
  tap();
  for (const delay of [300, 300, 300, 300, 301]) {
    clock.tick(delay);
    tap();
  }
  assert.deepEqual(updates.at(-1), { intensity: 0.5204, pulse: true });
});

test('decay waits for idle, scales each tick, and stops below the threshold', (t) => {
  const { clock, updates, tap } = setup(t);
  tap();
  clock.tick(IDLE_DELAY_MS - 1);
  assert.equal(updates.length, 1);
  clock.tick(1);
  clock.tick(DECAY_INTERVAL_MS - 1);
  assert.equal(updates.length, 1);
  clock.tick(1);
  assert.deepEqual(updates.at(-1), { intensity: 0.1667, pulse: false });

  let intensity = (1 / 0.6 / 8) * DECAY_FACTOR;
  while (intensity >= STOP_EPSILON) {
    intensity *= DECAY_FACTOR;
    clock.tick(DECAY_INTERVAL_MS);
    const expected = intensity < STOP_EPSILON ? 0 : Number(intensity.toFixed(4));
    assert.deepEqual(updates.at(-1), { intensity: expected, pulse: false });
  }
  const emitted = updates.length;
  clock.tick(DECAY_INTERVAL_MS * 20);
  assert.equal(updates.length, emitted);
});

test('accepted keys restart the idle timer and interrupt active decay', (t) => {
  const { clock, updates, tap } = setup(t);
  tap();
  clock.tick(IDLE_DELAY_MS - 1);
  tap();
  clock.tick(IDLE_DELAY_MS);
  clock.tick(DECAY_INTERVAL_MS - 1);
  assert.equal(updates.length, 2);
  clock.tick(1);
  assert.equal(updates.at(-1).pulse, false);
  tap();
  clock.tick(IDLE_DELAY_MS);
  clock.tick(DECAY_INTERVAL_MS - 1);
  assert.equal(updates.length, 4);
  clock.tick(1);
  assert.equal(updates.at(-1).pulse, false);
});

test('reset emits one zero, clears cadence and cancels pending or active timers', (t) => {
  const { tracker, clock, updates, tap } = setup(t);
  for (const duringDecay of [false, true]) {
    tap();
    assert.deepEqual(updates.at(-1), { intensity: 0.2083, pulse: true });
    if (duringDecay) {
      clock.tick(IDLE_DELAY_MS);
      clock.tick(DECAY_INTERVAL_MS);
    }
    tracker.reset();
    assert.deepEqual(updates.at(-1), { intensity: 0, pulse: false });
    const emitted = updates.length;
    tracker.reset();
    clock.tick(IDLE_DELAY_MS + DECAY_INTERVAL_MS * 3);
    assert.equal(updates.length, emitted);
  }
});

test('dispose is silent, cancels pending or active timers, and ignores later input', (t) => {
  const clock = t.mock.timers;
  clock.enable({ apis: ['setTimeout', 'setInterval'] });
  for (const duringDecay of [false, true]) {
    const updates = [];
    const tracker = createTypingCadenceTracker({ onUpdate: (payload) => updates.push(payload) });
    tracker.recordInput(letter);
    if (duringDecay) {
      clock.tick(IDLE_DELAY_MS);
      clock.tick(DECAY_INTERVAL_MS);
    }
    const emitted = updates.length;
    tracker.dispose();
    tracker.dispose();
    tracker.recordInput(letter);
    tracker.reset();
    clock.tick(IDLE_DELAY_MS + DECAY_INTERVAL_MS * 3);
    assert.equal(updates.length, emitted);
  }
});
