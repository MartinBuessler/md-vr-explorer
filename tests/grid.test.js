import test from 'node:test';
import assert from 'node:assert/strict';

import { makeSystem, newScene, gridLayout, footprint, naturalOrder, bufferSizes, systemData,
         checkBuffers, validateScene, sceneBounds } from '../src/js/lib/scene.js';
import { splitXYZ, parseXYZ } from '../src/js/lib/xyz.js';
import { parseXDATCAR } from '../src/js/lib/xdatcar.js';
import { detectFormat } from '../src/js/lib/formats.js';

/* a one-frame structure whose box is w x h x d Å, standing on y = 0 and centred, as quantise leaves it */
function box(id, w, h, d, name = id){
  return makeSystem(id, name, ['C'], 1, [-w / 2, 0, -d / 2], [w, h, d]);
}
const overlap = (a, b) => [0, 1, 2].every(k => a.lo[k] < b.hi[k] - 1e-9 && b.lo[k] < a.hi[k] - 1e-9);
const placed = s => sceneBounds({ systems: [s] });

test('grid: 51 structures, 7 to a row, make 8 rows, the last holding 2', () => {
  const scene = newScene('set');
  for(let k = 0; k < 51; k++) scene.systems.push(box('s' + k, 4, 4, 4));
  gridLayout(scene, { perRow: 7, mode: 'centre', dx: 10, dz: 12, tags: false });
  const xs = new Set(scene.systems.map(s => s.offset[0])), zs = scene.systems.map(s => s.offset[2]);
  assert.equal(xs.size, 7);
  assert.equal(new Set(zs).size, 8);
  assert.equal(zs.filter(z => z === Math.min(...zs)).length, 2);       // the back row
  assert.deepEqual(scene.systems[1].offset[0] - scene.systems[0].offset[0], 10);
  assert.deepEqual(scene.systems[0].offset[2] - scene.systems[7].offset[2], 12);
  /* the grid is centred across, the front row at z = 0 */
  assert.equal(scene.systems[0].offset[0] + scene.systems[6].offset[0], 0);
  assert.equal(scene.systems[0].offset[2], 0);
  assert.deepEqual(scene.grid, { perRow: 7, mode: 'centre', dx: 10, dz: 12, tags: false });
});

test('grid: edge to edge keeps very different structures apart by the gap', () => {
  const scene = newScene('set');
  const sizes = [[2, 2, 2], [30, 5, 8], [6, 20, 40], [3, 3, 3], [12, 2, 12], [1, 1, 1], [25, 9, 2]];
  sizes.forEach(([w, h, d], k) => scene.systems.push(box('s' + k, w, h, d)));
  gridLayout(scene, { perRow: 3, mode: 'edge', dx: 5, dz: 4, tags: false });
  const b = scene.systems.map(placed);
  for(let i = 0; i < b.length; i++) for(let j = i + 1; j < b.length; j++) assert.ok(!overlap(b[i], b[j]), `${i} and ${j} overlap`);
  /* the widest of column 0 (25 Å) and of column 1 (30 Å) are exactly the gap apart; so are the deepest of rows 0 and 1 */
  assert.ok(Math.abs(b[1].lo[0] - b[6].hi[0] - 5) < 1e-3);
  assert.ok(Math.abs(b[2].lo[2] - b[4].hi[2] - 4) < 1e-3);
  /* all stand on the floor */
  for(const x of b) assert.ok(Math.abs(x.lo[1]) < 1e-9);
});

test('grid: rows of different depth are spaced by their deepest structure', () => {
  const scene = newScene('set');
  scene.systems.push(box('a', 2, 2, 40), box('b', 2, 2, 2), box('c', 2, 2, 2), box('d', 2, 2, 2));
  gridLayout(scene, { perRow: 2, mode: 'edge', dx: 3, dz: 6 });
  const b = scene.systems.map(placed);
  assert.ok(Math.abs(b[0].lo[2] - b[2].hi[2] - 6) < 1e-3);
  assert.ok(Math.abs(b[0].hi[2]) < 1e-3, 'the front row starts at z = 0');
});

test('grid: name tags under each structure, which stands higher to make room', () => {
  const scene = newScene('set');
  scene.labels.push({ text: 'mine', p: [0, 0, 0], size: 2 });
  for(let k = 0; k < 5; k++) scene.systems.push(box('s' + k, 8, 8, 8, `struct_${k}`));
  const tags = gridLayout(scene, { perRow: 5, mode: 'edge', dx: 4, dz: 4, tags: true });
  assert.equal(tags.length, 5);
  assert.equal(scene.labels.length, 6);                  // the user's own label stays
  assert.deepEqual(tags.map(t => t.text), ['struct_0', 'struct_1', 'struct_2', 'struct_3', 'struct_4']);
  for(const [k, s] of scene.systems.entries()){
    const b = placed(s), t = tags[k];
    assert.equal(t.tag, s.id);
    assert.ok(Math.abs(t.p[0] - (b.lo[0] + b.hi[0]) / 2) < 1e-3, 'tag under the middle');
    assert.ok(t.p[1] + t.size * 0.8 < b.lo[1], 'tag below the structure');
    assert.ok(Math.abs(t.p[2] - b.hi[2]) < 1e-3, 'tag at the front edge');
  }
  /* arranging again replaces the tags, and without tags the structures stand on the floor */
  gridLayout(scene, { perRow: 5, tags: false });
  assert.equal(scene.labels.length, 1);
  assert.ok(Math.abs(placed(scene.systems[0]).lo[1]) < 1e-9);
  validateScene(scene);
});

test('grid: a long name is drawn smaller so that it fits its column', () => {
  const scene = newScene('set');
  scene.systems.push(box('a', 5, 5, 5, 'x'), box('b', 5, 5, 5, 'a_really_long_file_name_from_the_ml_workflow_0042'));
  const [short, long] = gridLayout(scene, { perRow: 2, mode: 'centre', dx: 8, dz: 8, tags: true });
  assert.ok(long.size < short.size);
  const width = 1.6 * long.size * (37 * long.text.length + 32) / 96;
  assert.ok(width <= 8 * 0.92 + 1e-6 || long.size === 0.3);
});

test('grid: the footprint counts a drawn cell, and turns with the structure', () => {
  const s = box('a', 2, 2, 2);
  s.cell = { origin: [-5, 0, -5], vectors: [[10, 0, 0], [0, 10, 0], [0, 0, 10]], visible: true };
  assert.deepEqual(footprint(s).lo, [-5, 0, -5]);
  s.cell.visible = false;
  assert.deepEqual(footprint(s).lo, [-1, 0, -1]);
  const t = box('t', 10, 2, 2);
  t.rotation = [0, 90, 0];
  const f = footprint(t);
  assert.ok(Math.abs((f.hi[2] - f.lo[2]) - 10) < 1e-9);
});

test('natural order puts struct_2 before struct_10', () => {
  assert.deepEqual(['s_10', 's_2', 'S_1', 's_100'].sort(naturalOrder), ['S_1', 's_2', 's_10', 's_100']);
});

test('shared buffers: systems at offsets in one buffer', () => {
  const scene = newScene('set');
  const a = makeSystem('a', 'a', ['H', 'H'], 1, [0, 0, 0], [1, 1, 1]);
  const b = makeSystem('b', 'b', ['O'], 2, [0, 0, 0], [1, 1, 1]);
  a.file = b.file = 'traj-pack.bin';
  b.at = 6;
  scene.systems.push(a, b);
  validateScene(scene);
  assert.deepEqual([...bufferSizes(scene)], [['traj-pack.bin', 12]]);
  const buf = Int16Array.from({ length: 12 }, (_, k) => k);
  assert.deepEqual([...systemData(b, { 'traj-pack.bin': buf })], [6, 7, 8, 9, 10, 11]);
  assert.deepEqual([...systemData(a, { 'traj-pack.bin': buf })], [0, 1, 2, 3, 4, 5]);
  checkBuffers(scene, { 'traj-pack.bin': buf });
  assert.throws(() => checkBuffers(scene, { 'traj-pack.bin': buf.subarray(0, 11) }), /need 12/);
  b.at = -1;
  assert.throws(() => validateScene(scene), /at must be/);
});

test('splitXYZ: a data set of structures with different atoms', () => {
  const text = '2\nconfig=a energy=-1\nH 0 0 0\nH 0 0 0.74\n\n3\nconfig=b\nO 0 0 0\nH 0.96 0 0\nH -0.24 0.93 0\n1\nlast\nHe 0 0 0\n';
  const parts = splitXYZ(text);
  assert.equal(parts.length, 3);
  assert.equal(parts[1].comment, 'config=b');
  assert.deepEqual(parseXYZ(parts[1].text).symbols, ['O', 'H', 'H']);
  assert.throws(() => parseXYZ(text), /Every frame must hold the same atoms/);
  assert.equal(splitXYZ('1\nx\nH 0 0 0\n').length, 1);
});

test('splitXYZ: an incomplete last frame is dropped', () => {
  assert.equal(splitXYZ('1\na\nH 0 0 0\n2\nb\nH 0 0 0\n').length, 1);
  assert.throws(() => splitXYZ('hello\n'), /atom count/);
});

/* ---------- POSCAR / CONTCAR ---------- */
const POSCAR = `Si8 relaxed
1.0
  5.43 0 0
  0 5.43 0
  0 0 5.43
Si O
1 2
Selective dynamics
Direct
  0.0 0.0 0.0 T T T
  0.5 0.5 0.0 F F F
  0.25 0.25 0.25 T T F

  0.01 0.0 0.0
  0.0 0.0 0.0
  0.0 0.0 0.0
`;

test('poscar: selective dynamics, velocities after the positions, one frame', () => {
  assert.equal(detectFormat('POSCAR', POSCAR), 'xdatcar');
  assert.equal(detectFormat('struct_01.vasp', POSCAR), 'xdatcar');
  assert.equal(detectFormat('anything', POSCAR), 'xdatcar');
  const r = parseXDATCAR(POSCAR);
  assert.equal(r.format, 'POSCAR');
  assert.equal(r.frames, 1);
  assert.deepEqual(r.symbols, ['Si', 'O', 'O']);
  assert.ok(Math.abs(r.positions[0][3] - 2.715) < 1e-4);
  assert.deepEqual(r.warnings, []);
});

test('poscar: cartesian coordinates and the one-letter mode line', () => {
  const text = 'H2\n2.0\n5 0 0\n0 5 0\n0 0 5\nH\n2\nC\n0 0 0\n0 0 0.37\n';
  assert.equal(detectFormat('CONTCAR', text), 'xdatcar');
  const r = parseXDATCAR(text);
  assert.ok(Math.abs(r.positions[0][5] - 0.74) < 1e-6);
  const d = parseXDATCAR('H2\n1\n5 0 0\n0 5 0\n0 0 5\nH\n2\nd\n0 0 0\n0 0 0.5\n');
  assert.ok(Math.abs(d.positions[0][5] - 2.5) < 1e-6);
});

test('xdatcar is still read as a trajectory', () => {
  const x = 'run\n1\n5 0 0\n0 5 0\n0 0 5\nH\n1\nDirect configuration=     1\n 0 0 0\nDirect configuration=     2\n 0.1 0 0\n';
  const r = parseXDATCAR(x);
  assert.equal(r.frames, 2);
  assert.equal(r.format, 'XDATCAR');
});
