import test from 'node:test';
import assert from 'node:assert/strict';

import { makeSystem, newScene, validateScene, boxStyle, BOX_DEFAULTS } from '../src/js/lib/scene.js';

const scene = box => {
  const s = newScene('t'); s.systems.push(makeSystem('a', 'a', ['Cu'], 1, [0, 0, 0], [10, 10, 10]));
  if(box !== undefined) s.box = box;
  return s;
};

test('a scene without a box style draws the old thin solid line', () => {
  assert.deepEqual(boxStyle(scene()), BOX_DEFAULTS);
  validateScene(scene());
});

test('box styles are checked', () => {
  validateScene(scene({ line: 'dotted', width: 0.2, color: '#d0342c' }));
  validateScene(scene({ line: 'hidden' }));
  assert.throws(() => validateScene(scene({ line: 'wavy' })), /box line/);
  assert.throws(() => validateScene(scene({ width: -1 })), /width/);
  assert.throws(() => validateScene(scene({ color: 'red' })), /color/);
  assert.throws(() => validateScene(scene('thick')), /box/);
});

test('dashes follow the box size, dots the line width', () => {
  const small = boxStyle(scene({ line: 'dashed' }), 10), big = boxStyle(scene({ line: 'dashed' }), 100);
  assert.ok(big.dash > small.dash && small.dash >= 0.4 && big.dash <= 4);
  assert.ok(small.gap < small.dash);
  const dots = boxStyle(scene({ line: 'dotted', width: 0.3 }), 20);
  assert.equal(dots.dash, 0.3);
  assert.ok(dots.gap >= 0.6);
  assert.ok(boxStyle(scene({ line: 'dotted' }), 20).dash > 0);
});
