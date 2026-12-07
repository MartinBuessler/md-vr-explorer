/* The author's settings: corrected elements, the geometry thresholds, the upload limit. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { findBonds, findHBonds, polyhedronCutoff } from '../src/js/lib/geometry.js';
import { geometrySettings, setGeometry, GEOMETRY_DEFAULTS, validateScene, makeSystem, newScene,
         setElement, correctElement, speciesRows, resolveGroups, ensureElementStyles } from '../src/js/lib/scene.js';
import { elementStyle } from '../src/js/lib/elements.js';
import { HUB, uploadLimitMB } from '../src/js/hub-config.js';
import { suggestStride, MAX_BUFFER_BYTES } from '../src/js/lib/quantise.js';

const all = n => [...Array(n).keys()];
const pairs = b => { const out = []; for(let k = 0; k < b.length; k += 2) out.push([b[k], b[k + 1]].sort((x, y) => x - y).join('-')); return out.sort(); };
const scene = (symbols, extra = {}) => ({ ...newScene('t'), systems: [makeSystem('a', '', symbols, 1, [0, 0, 0], [1, 1, 1])], ...extra });

/* ---------- geometry settings ---------- */
test('geometry: the defaults when the scene has none, the scene\'s values where it has some', () => {
  assert.deepEqual(geometrySettings({}), { bondFactor: 1.2, metalBonds: false, polyFactor: 1.3,
                                           hbond: { maxHA: 2.5, minAngle: 120, elements: ['N', 'O', 'F'] } });
  const g = geometrySettings({ geometry: { bondFactor: 1.35, hbond: { elements: ['O', 'Cl'] } } });
  assert.equal(g.bondFactor, 1.35);
  assert.equal(g.polyFactor, 1.3);
  assert.equal(g.hbond.maxHA, 2.5);
  assert.deepEqual(g.hbond.elements, ['O', 'Cl']);
  g.hbond.elements.push('S');                                     // a copy: the defaults stay as they are
  assert.deepEqual(GEOMETRY_DEFAULTS.hbond.elements, ['N', 'O', 'F']);
});

test('geometry: the scene keeps only what differs from the defaults', () => {
  const s = scene(['O']);
  setGeometry(s, geometrySettings(s));
  assert.equal(s.geometry, undefined);
  const g = geometrySettings(s);
  g.metalBonds = true; g.hbond.minAngle = 140; g.hbond.elements = ['F', 'O', 'N'];   // same set, other order
  setGeometry(s, g);
  assert.deepEqual(s.geometry, { metalBonds: true, hbond: { minAngle: 140 } });
  setGeometry(s, { ...geometrySettings(s), metalBonds: false, hbond: { ...GEOMETRY_DEFAULTS.hbond } });
  assert.equal(s.geometry, undefined);
});

test('geometry: validateScene accepts the field, refuses nonsense, and old scenes without it', () => {
  assert.doesNotThrow(() => validateScene(scene(['O'])));
  assert.doesNotThrow(() => validateScene(scene(['O'], { hbonds: true, geometry: { bondFactor: 1.3, metalBonds: true, polyFactor: 1.5,
    hbond: { maxHA: 3, minAngle: 110, elements: ['O', 'Cl'] } } })));
  for(const bad of [{ bondFactor: 0 }, { bondFactor: 'big' }, { metalBonds: 1 }, { hbond: { minAngle: 200 } },
                    { hbond: { maxHA: -1 } }, { hbond: { elements: 'O' } }, []])
    assert.throws(() => validateScene(scene(['O'], { geometry: bad })), /geometry/);
});

/* ---------- bonds ---------- */
test('bonds: the factor scales the cutoff', () => {
  const pos = Float32Array.from([0, 0, 0, 1.25, 0, 0]);          // C-O at 1.25 Å; 1.2 x (0.77 + 0.73) = 1.8
  assert.deepEqual(findBonds(pos, ['C', 'O'], all(2)), [0, 1]);
  assert.deepEqual(findBonds(pos, ['C', 'O'], all(2), { factor: 0.8 }), []);
});

test('metal-metal bonds: two different metals by the same rule, factor x (r_A + r_B)', () => {
  const rFe = elementStyle('Fe').radius, rNi = elementStyle('Ni').radius, cut = 1.2 * (rFe + rNi);
  const at = d => Float32Array.from([0, 0, 0, d, 0, 0]);
  assert.deepEqual(findBonds(at(cut - 0.05), ['Fe', 'Ni'], all(2), { metals: true }), [0, 1]);
  assert.deepEqual(findBonds(at(cut + 0.05), ['Fe', 'Ni'], all(2), { metals: true }), []);
  assert.deepEqual(findBonds(at(cut + 0.05), ['Fe', 'Ni'], all(2), { metals: true, factor: 1.3 }), [0, 1]);
  /* the same rule as for one metal: Fe-Fe at the Fe-Fe cutoff */
  const cutFe = 1.2 * 2 * rFe;
  assert.deepEqual(findBonds(at(cutFe - 0.05), ['Fe', 'Fe'], all(2), { metals: true }), [0, 1]);
  assert.deepEqual(findBonds(at(cutFe + 0.05), ['Fe', 'Fe'], all(2), { metals: true }), []);
});

test('ball and stick with metal-metal bonds off ("ligand"): metal to non-metal only, as before', () => {
  const symbols = ['Fe', 'Ni', 'O'], pos = Float32Array.from([0, 0, 0, 2.4, 0, 0, 0, 1.9, 0]);
  assert.deepEqual(pairs(findBonds(pos, symbols, all(3), { metals: 'ligand' })), ['0-2']);
  assert.deepEqual(pairs(findBonds(pos, symbols, all(3), { metals: true })), ['0-1', '0-2']);
});

/* a bcc-like block of iron: with metal bonds every atom bonds its 8 neighbours at 2.48 Å */
test('metal-metal bonds reveal the lattice of a block of iron', () => {
  const a = 2.866, pos = [], symbols = [];
  for(let i = 0; i < 3; i++) for(let j = 0; j < 3; j++) for(let k = 0; k < 3; k++){
    pos.push(i * a, j * a, k * a); symbols.push('Fe');
    if(i < 2 && j < 2 && k < 2){ pos.push((i + 0.5) * a, (j + 0.5) * a, (k + 0.5) * a); symbols.push('Fe'); }
  }
  const P = Float32Array.from(pos), n = symbols.length;
  assert.equal(findBonds(P, symbols, all(n), { metals: 'ligand' }).length, 0);
  const b = findBonds(P, symbols, all(n), { metals: true });
  const centre = 1;                                                  // the first body centre, at (0.5, 0.5, 0.5) a
  assert.equal(pairs(b).filter(p => p.split('-').includes(String(centre))).length, 8);
});

/* ---------- hydrogen bonds ---------- */
const OHCL = { symbols: ['O', 'H', 'Cl'], pos: Float32Array.from([0, 0, 0, 0.97, 0, 0, 3.1, 0, 0]) };   // O-H...Cl, H...Cl 2.13 Å

test('hydrogen bonds: Cl only counts when the author adds it', () => {
  const cov = findBonds(OHCL.pos, OHCL.symbols, all(3));
  assert.deepEqual(findHBonds(OHCL.pos, OHCL.symbols, all(3), cov), []);
  assert.deepEqual(findHBonds(OHCL.pos, OHCL.symbols, all(3), cov, { ...geometrySettings({}).hbond, elements: ['O', 'Cl'] }), [1, 2]);
});

test('hydrogen bonds: the distance and the angle are the author\'s', () => {
  const cov = findBonds(OHCL.pos, OHCL.symbols, all(3));
  const hb = o => findHBonds(OHCL.pos, OHCL.symbols, all(3), cov, { maxHA: 2.5, minAngle: 120, elements: ['O', 'Cl'], ...o });
  assert.deepEqual(hb({ maxHA: 2.0 }), []);                       // 2.13 Å is too far now
  const bent = Float32Array.from(OHCL.pos); bent[6] = 0.97 + 2.0 * Math.cos(1); bent[7] = 2.0 * Math.sin(1);   // 123 degrees at H
  const cov2 = findBonds(bent, OHCL.symbols, all(3));
  const hb2 = o => findHBonds(bent, OHCL.symbols, all(3), cov2, { maxHA: 2.5, minAngle: 120, elements: ['O', 'Cl'], ...o });
  assert.deepEqual(hb2({}), [1, 2]);
  assert.deepEqual(hb2({ minAngle: 150 }), []);
});

test('polyhedra: the factor scales the default cutoff', () => {
  assert.equal(polyhedronCutoff('Si', 'O'), 1.3 * (elementStyle('Si').radius + elementStyle('O').radius));
  assert.ok(Math.abs(polyhedronCutoff('Si', 'O', 1.5) - 1.5 / 1.3 * polyhedronCutoff('Si', 'O')) < 1e-12);
});

/* ---------- correcting an element ---------- */
test('a corrected element: the atoms take its defaults, the rules apply on top, and it can be undone', () => {
  const s = scene(['Ca', 'O', 'Ca']);                             // say "CA" was a carbon, read as calcium
  s.styles = [{ name: 'big', match: { indices: [0] }, radius: 3 }];
  ensureElementStyles(s);
  const sys = s.systems[0];
  correctElement(s.systems, 'Ca', 'C');
  assert.deepEqual(sys.species, ['C', 'O']);
  assert.deepEqual(sys.detected, ['Ca', 'O']);
  assert.doesNotThrow(() => validateScene(s));
  ensureElementStyles(s);
  const groups = resolveGroups(s);
  const atom0 = groups.find(g => g.idx.includes(0)), atom2 = groups.find(g => g.idx.includes(2));
  assert.equal(atom2.symbol, 'C');
  assert.equal(atom2.style.color, elementStyle('C').color);       // the carbon's defaults
  assert.equal(atom0.style.radius, 3);                            // the later rule still wins
  assert.deepEqual(speciesRows(s.systems), [{ read: 'Ca', now: 'C', count: 2 }, { read: 'O', now: 'O', count: 1 }]);
  correctElement(s.systems, 'Ca', 'Ca');                          // back to what was read
  assert.deepEqual(sys.species, ['Ca', 'O']);
  assert.equal(sys.detected, undefined);
});

test('a corrected element across a set of structures, and the gallery\'s element list', () => {
  const s = { ...newScene('set'), systems: [makeSystem('a', '', ['Zn', 'O'], 1, [0, 0, 0], [1, 1, 1]),
                                            makeSystem('b', '', ['O', 'Zn', 'H'], 1, [0, 0, 0], [1, 1, 1])] };
  correctElement(s.systems, 'Zn', 'Cu');
  assert.deepEqual(s.systems.map(x => x.species), [['Cu', 'O'], ['O', 'Cu', 'H']]);
  assert.deepEqual([...new Set(s.systems.flatMap(x => x.species))].sort(), ['Cu', 'H', 'O']);   // what store.js writes
  assert.deepEqual(speciesRows(s.systems).find(r => r.read === 'Zn'), { read: 'Zn', now: 'Cu', count: 2 });
  setElement(s.systems[1], 1, 'Zn');
  assert.equal(s.systems[1].detected, undefined);
  assert.throws(() => validateScene({ ...s, systems: [{ ...s.systems[0], detected: ['Zn'] }] }), /detected/);
});

/* ---------- the upload limit ---------- */
test('upload limit: the hub\'s default, or the larger one the admin gave a member', () => {
  assert.equal(HUB.maxBufferMB, 20);
  assert.equal(MAX_BUFFER_BYTES, 20e6);
  assert.equal(uploadLimitMB(null), 20);
  assert.equal(uploadLimitMB({ role: 'member' }), 20);
  assert.equal(uploadLimitMB({ maxMB: 120 }), 120);
  assert.equal(uploadLimitMB({ maxMB: 1e6 }), HUB.maxRaisedMB);
  const frames = 3000, atoms = 2000;                              // 36 MB
  assert.equal(suggestStride(frames, atoms), 2);
  assert.equal(suggestStride(frames, atoms, 1, 100e6), 1);
});
