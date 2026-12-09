import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../assets/ds.js', import.meta.url), 'utf8');
function run(text, { reduced = false, top = 1000 } = {}) {
  const classes = new Set();
  const frames = [];
  let callback;
  let observations = 0;
  const element = {
    textContent: text,
    hasAttribute: () => true,
    classList: { add: name => classes.add(name), remove: name => classes.delete(name) },
    getBoundingClientRect: () => ({ top, bottom: top + 100 }),
  };
  const context = {
    document: {
      documentElement: { classList: { add() {} } },
      querySelectorAll: () => [element],
    },
    matchMedia: () => ({ matches: reduced }),
    performance: { now: () => 100 },
    requestAnimationFrame: tick => frames.push(tick),
    IntersectionObserver: class {
      constructor(cb) { callback = cb; }
      observe() { observations++; }
      unobserve() {}
    },
    innerHeight: 844,
  };
  context.window = context;
  vm.runInNewContext(source, context);
  return { element, frames, classes, observations, intersect() {
    callback([{ isIntersecting: true, target: element }]);
  } };
}

for (const [text, half] of [['12', '6'], ['12.5', '6.3'], ['\n  12.50\n  ', '6.25']]) {
  test(`count preserves precision and exact original: ${JSON.stringify(text)}`, () => {
    const state = run(text);
    state.intersect();
    state.frames.shift()(90); // A frame timestamp can precede performance.now().
    assert.ok(!state.element.textContent.startsWith('-'));
    state.frames.shift()(500);
    assert.equal(state.element.textContent, half);
    state.frames.shift()(1000);
    assert.equal(state.element.textContent, text);
    assert.equal(state.frames.length, 0);
  });
}
for (const text of ['1,234', '£12.50', '12%', 'Unavailable', '', '  ']) {
  test(`formatted or non-numeric text is untouched: ${JSON.stringify(text)}`, () => {
    const state = run(text);
    state.intersect();
    assert.equal(state.element.textContent, text);
    assert.equal(state.frames.length, 0);
  });
}
test('reduced motion opts out of observation, hiding and counting', () => {
  const state = run('12.5', { reduced: true });
  assert.equal(state.observations, 0);
  assert.equal(state.classes.size, 0);
  assert.equal(state.frames.length, 0);
  assert.equal(state.element.textContent, '12.5');
});
test('initial viewport stays visible without animation; offscreen reveal starts hidden', () => {
  const visible = run('12', { top: 20 });
  assert.equal(visible.observations, 0);
  assert.equal(visible.classes.size, 0);
  const offscreen = run('12');
  assert.ok(offscreen.classes.has('ds-pending'));
  offscreen.intersect();
  assert.ok(!offscreen.classes.has('ds-pending'));
  assert.ok(offscreen.classes.has('ds-revealing'));
});

const css = await readFile(new URL('../assets/ds.css', import.meta.url), 'utf8');
test('shared CSS selectors resist reformatter damage', () => {
  assert.doesNotMatch(css, /:\s+(hover|focus|active|visited)\b|\S>\s*\*|\*\/\s*\{/);
});
test('every shared CSS token reference is defined', () => {
  const defined = new Set([...css.matchAll(/(--ds-[\w-]+)\s*:/g)].map(match => match[1]));
  for (const [, token] of css.matchAll(/var\(\s*(--ds-[\w-]+)/g)) {
    assert.ok(defined.has(token), `Undefined token: ${token}`);
  }
});
