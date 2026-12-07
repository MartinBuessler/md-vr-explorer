import test from 'node:test';
import assert from 'node:assert/strict';

import { findBonds, findHBonds, coordination, polyhedronCutoff, density, grid } from '../src/js/lib/geometry.js';
import { placePoint, sceneBounds, systemCentre, validateScene, makeSystem, newScene } from '../src/js/lib/scene.js';
import { elementMass, atomicNumber } from '../src/js/lib/elements.js';

const close = (a, b, eps = 1e-6) => a.every((v, k) => Math.abs(v - b[k]) < eps);

/* two water molecules, the second donating a hydrogen bond to the first */
const WATER2 = {
  symbols: ['O', 'H', 'H', 'O', 'H', 'H'],
  pos: Float32Array.from([
    0, 0, 0,   -0.24, -0.93, 0,   -0.24, 0.93, 0,      // acceptor: both its hydrogens point away
    2.9, 0, 0, 1.94, 0, 0,   3.2, 0.9, 0.2             // donor: its H at 1.94 points at the first O
  ])
};
const all = n => [...Array(n).keys()];

test('covalent bonds: O-H inside each molecule, nothing between them', () => {
  const b = findBonds(WATER2.pos, WATER2.symbols, all(6));
  const pairs = [];
  for(let k = 0; k < b.length; k += 2) pairs.push([b[k], b[k + 1]].sort().join('-'));
  assert.deepEqual(pairs.sort(), ['0-1', '0-2', '3-4', '3-5']);
});

test('hydrogen bond from the donor H to the acceptor O, at a straight angle', () => {
  const cov = findBonds(WATER2.pos, WATER2.symbols, all(6));
  assert.deepEqual(findHBonds(WATER2.pos, WATER2.symbols, all(6), cov), [4, 0]);
  /* bend it: move the acceptor off the line, the angle at H drops under 120 degrees */
  const bent = Float32Array.from(WATER2.pos);
  bent[0] = 1.94; bent[1] = 1.9; bent[3] = 2.9; bent[4] = 1.9; bent[6] = 1.7; bent[7] = 2.83;
  const cov2 = findBonds(bent, WATER2.symbols, all(6));
  assert.deepEqual(findHBonds(bent, WATER2.symbols, all(6), cov2), []);
});

test('metal bonds: none by default, metal-ligand only with "ligand", all with true', () => {
  const symbols = ['Fe', 'Fe', 'O'];
  const pos = Float32Array.from([0, 0, 0, 2.3, 0, 0, 0, 1.9, 0]);
  assert.deepEqual(findBonds(pos, symbols, all(3)), []);
  assert.deepEqual(findBonds(pos, symbols, all(3), { metals: 'ligand' }), [0, 2]);
  assert.equal(findBonds(pos, symbols, all(3), { metals: true }).length, 4);
});

test('coordination: an octahedron of oxygens around a silicon, a far one left out', () => {
  const d = 1.65, pts = [[0, 0, 0], [d, 0, 0], [-d, 0, 0], [0, d, 0], [0, -d, 0], [0, 0, d], [0, 0, -d], [4, 4, 4]];
  const pos = Float32Array.from(pts.flat());
  const cut = polyhedronCutoff('Si', 'O');
  assert.ok(cut > d && cut < 4);
  const shells = coordination(pos, [0], [1, 2, 3, 4, 5, 6, 7], cut);
  assert.equal(shells.length, 1);
  assert.deepEqual(shells[0].ligands.sort(), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(coordination(pos, [0], [1, 2, 3], cut), []);       // three ligands make no polyhedron
});

test('density: highest at the atom, tinted by its colour, zero far away', () => {
  const pos = Float32Array.from([0, 0, 0]);
  const color = Float32Array.from([1, 0, 0]), radius = Float32Array.from([1]);
  const res = 21, lo = [-5, -5, -5], hi = [5, 5, 5];
  const { field, palette } = density(pos, [0], radius, color, lo, hi, res, 1);
  const at = (x, y, z) => x + res * (y + res * z);
  const mid = at(10, 10, 10);
  assert.ok(Math.abs(field[mid] - 1) < 1e-6);
  assert.ok(field[at(12, 10, 10)] < field[at(11, 10, 10)]);
  assert.equal(field[at(0, 0, 0)], 0);
  assert.ok(close([...palette.slice(mid * 3, mid * 3 + 3)], [1, 0, 0]));
});

test('grid finds neighbours across cells and nothing beyond the 27 around', () => {
  const pos = Float32Array.from([0, 0, 0, 0.9, 0, 0, 5, 5, 5]);
  const g = grid(pos, [0, 1, 2], 1);
  const seen = [];
  g.near(0, j => seen.push(j));
  assert.deepEqual(seen.sort(), [0, 1]);
});

test('placePoint turns about the middle, then moves; bounds follow the turn', () => {
  const s = { lo: [0, 0, 0], span: [10, 2, 2], offset: [100, 0, 0] };
  assert.deepEqual(systemCentre(s), [5, 1, 1]);
  assert.ok(close(placePoint(s, [10, 1, 1]), [110, 1, 1]));
  s.rotation = [0, 0, 90];                                   // the long side now stands along y
  assert.ok(close(placePoint(s, [10, 1, 1]), [105, 6, 1], 1e-9));
  const scene = { systems: [s] };
  const { lo, hi } = sceneBounds(scene);
  assert.ok(close(lo, [104, -4, 0], 1e-9) && close(hi, [106, 6, 2], 1e-9));
});

test('the scene accepts representations, rotations and 3D objects, and refuses bad ones', () => {
  const scene = newScene('t');
  const sys = makeSystem('a', '', ['O', 'H', 'H'], 1, [0, 0, 0], [1, 1, 1]);
  sys.rotation = [0, 45, 0];
  scene.systems.push(sys);
  scene.styles.push({ match: { element: 'O' }, repr: 'surface', opacity: 0.3 });
  scene.objects = [{ id: 'x', file: 'obj-x.stl', format: 'stl', bytes: 684, p: [0, 0, 0], rot: [0, 0, 0], scale: 1 }];
  assert.doesNotThrow(() => validateScene(scene));
  scene.styles[0].repr = 'cartoon';
  assert.throws(() => validateScene(scene), /representation/);
  scene.styles[0].repr = 'polyhedra';
  scene.objects[0].format = 'obj';
  assert.throws(() => validateScene(scene), /format/);
  scene.objects[0].format = 'glb';
  sys.rotation = [0, 45];
  assert.throws(() => validateScene(scene), /rotation/);
});

test('atomic masses and numbers for the inspector', () => {
  assert.equal(elementMass('O'), 15.999);
  assert.equal(elementMass('Zn'), 65.38);
  assert.equal(atomicNumber('Fe'), 26);
  assert.equal(elementMass('Xx'), null);
});
