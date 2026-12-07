import test from 'node:test';
import assert from 'node:assert/strict';

import { parseXDATCAR, createXDATCARParser } from '../src/js/lib/xdatcar.js';
import { parseLammps, parseTypeMap } from '../src/js/lib/lammps.js';
import { detectFormat } from '../src/js/lib/formats.js';
import { parseXYZ } from '../src/js/lib/xyz.js';
import { quantise, dequantise, cellToViewer } from '../src/js/lib/quantise.js';
import { validateScene, makeSystem, newScene, sceneBounds } from '../src/js/lib/scene.js';

const close = (a, b, eps = 1e-5) => a.every((v, k) => Math.abs(v - b[k]) < eps);

/* ---------- XDATCAR ---------- */
const XDATCAR = `ZnO slab
           1
    10.000000    0.000000    0.000000
     0.000000   10.000000    0.000000
     0.000000    0.000000   20.000000
   Zn   O
    1   2
Direct configuration=     1
  0.10000000  0.20000000  0.30000000
  0.50000000  0.50000000  0.50000000
  0.00000000  0.00000000  0.10000000
Direct configuration=     2
  0.11000000  0.20000000  0.30000000
  0.50000000  0.50000000  0.55000000
  0.00000000  0.00000000  0.10000000
Direct configuration=     3
  0.12000000  0.20000000  0.30000000
  0.50000000  0.50000000  0.60000000
  0.00000000  0.00000000  0.10000000
`;

test('xdatcar: fractional coordinates become Å, symbols from the element line', () => {
  const r = parseXDATCAR(XDATCAR);
  assert.equal(r.atoms, 3);
  assert.equal(r.frames, 3);
  assert.deepEqual(r.symbols, ['Zn', 'O', 'O']);
  assert.ok(close([...r.positions[0].slice(0, 6)], [1, 2, 6, 5, 5, 10]));
  assert.ok(close([...r.positions[2].slice(3, 6)], [5, 5, 12]));
  assert.deepEqual(r.lattice, [10, 0, 0, 0, 10, 0, 0, 0, 20]);
  assert.deepEqual(r.warnings, []);
});

test('xdatcar: chunked input, stride and range', () => {
  const p = createXDATCARParser({ first: 1 });
  for(let k = 0; k < XDATCAR.length; k += 7) p.push(XDATCAR.slice(k, k + 7));
  const r = p.end();
  assert.equal(r.frames, 2);
  assert.equal(r.totalFrames, 3);
  assert.ok(Math.abs(r.positions[0][0] - 1.1) < 1e-5);
  assert.equal(parseXDATCAR(XDATCAR, { stride: 2 }).frames, 2);
});

test('xdatcar: a changing cell repeats the header; POTCAR names and a scale factor', () => {
  const block = (a, k) => `run\n   2.0\n ${a} 0 0\n 0 5 0\n 0 0 5\n Zn_pv\n 1\nDirect configuration=     ${k}\n 0.5 0.5 0.5\n`;
  const r = parseXDATCAR(block(5, 1) + block(6, 2));
  assert.deepEqual(r.symbols, ['Zn']);
  assert.ok(close([...r.positions[0]], [5, 5, 5]));
  assert.ok(close([...r.positions[1]], [6, 5, 5]));
  assert.deepEqual(r.lattice, [10, 0, 0, 0, 10, 0, 0, 0, 10]);
  assert.match(r.warnings.join(' '), /cell changes/);
});

test('xdatcar: a VASP 4 file takes the elements from the comment line, or says what is missing', () => {
  const v4 = title => `${title}\n1\n4 0 0\n0 4 0\n0 0 4\n1 1\nKonfig=1\n0 0 0\n0.5 0.5 0.5\n`;
  assert.deepEqual(parseXDATCAR(v4('Zn O')).symbols, ['Zn', 'O']);
  assert.throws(() => parseXDATCAR(v4('my run')), /no line of element symbols/);
});

test('xdatcar: a truncated last frame is dropped with a warning', () => {
  const r = parseXDATCAR(XDATCAR.split('\n').slice(0, -3).join('\n'));
  assert.equal(r.frames, 2);
  assert.match(r.warnings[0], /incomplete/);
});

/* ---------- LAMMPS dump ---------- */
const BOX = 'ITEM: BOX BOUNDS pp pp pp\n0 10\n0 10\n0 20';
const frame = (step, rows, bounds = BOX, cols = 'id type x y z') =>
  `ITEM: TIMESTEP\n${step}\nITEM: NUMBER OF ATOMS\n${rows.length}\n${bounds}\nITEM: ATOMS ${cols}\n${rows.join('\n')}\n`;

test('lammps: atoms are put in id order and types mapped to elements', () => {
  const text = frame(0, ['2 2 4 5 6', '1 1 1 2 3']) + frame(100, ['1 1 1.5 2 3', '2 2 4 5 6.5']);
  const r = parseLammps(text, { types: '1=Zn 2=O' });
  assert.equal(r.frames, 2);
  assert.deepEqual(r.symbols, ['Zn', 'O']);
  assert.deepEqual([...r.positions[0]], [1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...r.positions[1]], [1.5, 2, 3, 4, 5, 6.5]);
  assert.deepEqual(r.lattice, [10, 0, 0, 0, 10, 0, 0, 0, 20]);
  assert.deepEqual(r.origin, [0, 0, 0]);
});

test('lammps: without a type map it names the types it needs', () => {
  const text = frame(0, ['1 1 0 0 0', '2 3 1 1 1']);
  assert.throws(() => parseLammps(text), /types \(1, 3\) but no elements/);
  assert.deepEqual(parseLammps(text, { types: 'Zn O H' }).symbols, ['Zn', 'H']);
});

test('lammps: an element column, scaled coordinates and a triclinic box', () => {
  const tri = 'ITEM: BOX BOUNDS xy xz yz pp pp pp\n0 12 2\n0 10 0\n0 10 0';
  const r = parseLammps(frame(0, ['1 Zn 0.5 0.5 0'], tri, 'id element xs ys zs'));
  assert.deepEqual(r.symbols, ['Zn']);
  assert.deepEqual(r.lattice, [10, 0, 0, 2, 10, 0, 0, 0, 10]);
  assert.ok(close([...r.positions[0]], [6, 5, 0]));
});

test('lammps: wrapped coordinates are preferred over unwrapped ones', () => {
  const cols = 'id type xu yu zu x y z';
  assert.equal(parseLammps(frame(0, ['1 1 19 1 1 9 1 1'], BOX, cols), { types: '1=O' }).positions[0][0], 9);
});

test('lammps: atoms that change between frames are refused', () => {
  const text = frame(0, ['1 1 0 0 0', '2 1 1 1 1']) + frame(1, ['1 1 0 0 0', '3 1 1 1 1']);
  assert.throws(() => parseLammps(text, { types: '1=O' }), /atom id 3 is not in the first frame/);
});

test('type maps in the forms people write them', () => {
  assert.deepEqual(parseTypeMap('1=Zn 2=O'), { 1: 'Zn', 2: 'O' });
  assert.deepEqual(parseTypeMap('1: Zn, 2: O'), { 1: 'Zn', 2: 'O' });
  assert.deepEqual(parseTypeMap('Zn O H'), { 1: 'Zn', 2: 'O', 3: 'H' });
  assert.equal(parseTypeMap('  '), null);
});

/* ---------- format detection ---------- */
test('the reader is chosen from the name and the first lines', () => {
  assert.equal(detectFormat('run.xyz', '3\nframe\nO 0 0 0\n'), 'xyz');
  assert.equal(detectFormat('XDATCAR', XDATCAR), 'xdatcar');
  assert.equal(detectFormat('upload.txt', XDATCAR), 'xdatcar');
  assert.equal(detectFormat('anything', 'ITEM: TIMESTEP\n0\n'), 'lammps');
  assert.equal(detectFormat('dump.water', ''), 'lammps');
});

/* ---------- the cell in the viewer's frame ---------- */
test('the cell moves with the atoms into the viewer frame', () => {
  for(const up of ['z', 'y']){
    const r = parseXDATCAR(XDATCAR);
    const q = quantise(r.positions, r.atoms, up);
    const cell = cellToViewer(r.lattice, r.origin, up, q.centre);
    /* atom 2 sits at fractional (0.5, 0.5, 0.5) in frame 1: the middle of the box */
    const atom = [0, 1, 2].map(a => dequantise(q.data[3 + a], q.lo, q.span, a));
    const mid = [0, 1, 2].map(a => cell.origin[a] + (cell.vectors[0][a] + cell.vectors[1][a] + cell.vectors[2][a]) / 2);
    assert.ok(close(atom, mid, 1e-3), `${up}-up: ${atom} vs ${mid}`);
  }
});

test('extended xyz origin, and a scene with a cell validates', () => {
  const r = parseXYZ('1\nLattice="4 0 0 0 4 0 0 0 4" Origin="-2 -2 -2"\nZn 0 0 0\n');
  assert.deepEqual(r.origin, [-2, -2, -2]);
  const scene = newScene('t');
  const sys = makeSystem('a', '', ['Zn'], 1, [0, 0, 0], [1, 1, 1]);
  sys.cell = { origin: [0, 0, 0], vectors: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], visible: true };
  scene.systems.push(sys);
  assert.doesNotThrow(() => validateScene(scene));
  sys.cell = { origin: [0, 0, 0], vectors: [[1, 0, 0]] };
  assert.throws(() => validateScene(scene), /cell/);
});

test('a drawn cell widens the scene bounds; a hidden one does not', () => {
  const scene = newScene('t');
  const sys = makeSystem('a', '', ['Zn'], 1, [0, 0, 0], [1, 1, 1]);
  sys.cell = { origin: [-2, 0, -2], vectors: [[5, 0, 0], [0, 5, 0], [0, 0, 5]], visible: true };
  scene.systems.push(sys);
  assert.deepEqual(sceneBounds(scene), { lo: [-2, 0, -2], hi: [3, 5, 3] });
  sys.cell.visible = false;
  assert.deepEqual(sceneBounds(scene), { lo: [0, 0, 0], hi: [1, 1, 1] });
});
