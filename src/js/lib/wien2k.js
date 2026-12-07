/* WIEN2k case.struct reader.

   A fixed-format file:
     line 1   title
     line 2   lattice type (P, F, B, CXY, CYZ, CXZ, R or H) in columns 1-4, the number of
              inequivalent atoms in columns 28-30 (often run together with the space group)
     line 3   mode of calculation and, on some files, unit=bohr or unit=ang
     line 4   a, b, c (bohr) and α, β, γ (degrees), six fields of ten columns
   then for every inequivalent atom: "ATOM  -1: X=... Y=... Z=...", "MULT= n", n - 1
   further position lines, a name line ending in "Z: 30.0", and a three-line local
   rotation matrix. The symmetry operations that follow are not needed: the equivalent
   positions are all listed.

   Positions are fractional, with two conventions to get right:
   - a centred lattice (F, B, CXY, CYZ, CXZ) lists the atoms of the conventional cell
     but leaves out the copies made by the centring; they are added here, so the cell
     drawn is the conventional one (ASE instead returns the primitive cell);
   - an R lattice gives a, c of the hexagonal cell but positions in rhombohedral
     coordinates. WIEN2k's rhombohedral vectors are, in hexagonal fractions,
     (2/3, 1/3, 1/3), (-1/3, 1/3, 1/3) and (-1/3, -2/3, 1/3) (obverse setting, as ASE's
     read_struct has it); the atoms are carried into the hexagonal cell, which holds
     three times as many.
   H is the hexagonal lattice: α = β = 90°, γ = 120°, whatever the file says. */
import { SYMBOLS, toSymbol } from './elements.js';
import { BOHR, cellFromParameters, toCartesian, wrap, addUnique } from './crystal.js';

export class Wien2kError extends Error {}

const clip = s => s.length > 40 ? s.slice(0, 40) + '…' : s;

/* the translations that each lattice type adds to every listed atom */
const CENTRING = {
  P: [[0, 0, 0]],
  H: [[0, 0, 0]],
  B: [[0, 0, 0], [0.5, 0.5, 0.5]],
  F: [[0, 0, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]],
  CXY: [[0, 0, 0], [0.5, 0.5, 0]],
  CYZ: [[0, 0, 0], [0, 0.5, 0.5]],
  CXZ: [[0, 0, 0], [0.5, 0, 0.5]],
  R: [[0, 0, 0], [2 / 3, 1 / 3, 1 / 3], [1 / 3, 2 / 3, 2 / 3]]
};
const RHOMBOHEDRAL = [[2 / 3, 1 / 3, 1 / 3], [-1 / 3, 1 / 3, 1 / 3], [-1 / 3, -2 / 3, 1 / 3]];

const position = /X=\s*(-?[\d.]+)\s*Y=\s*(-?[\d.]+)\s*Z=\s*(-?[\d.]+)/;

/* the whole file is small: it is gathered, then read at end() */
export function createWien2kParser(){
  let text = '';
  return {
    kept(){ return { frames: 0, atoms: 0 }; },
    push(chunk){ text += chunk; },
    end(){ return readStruct(text); }
  };
}

export function readStruct(text){
  const lines = text.replace(/\r/g, '').split('\n');
  const warnings = [];
  if(lines.length < 5) throw new Wien2kError('The file is too short for a WIEN2k struct file.');
  const type = lines[1].slice(0, 4).trim().toUpperCase();
  if(!CENTRING[type])
    throw new Wien2kError(`line 2: lattice type "${clip(lines[1].slice(0, 4).trim())}" is not one of P, F, B, CXY, CYZ, CXZ, R or H. ` +
                          'Is this a WIEN2k struct file?');
  let nat = parseInt(lines[1].slice(27, 30), 10);
  if(!Number.isFinite(nat)){
    const m = /NONEQUIV\.ATOMS:?\s*(\d+)/i.exec(lines[1]);
    nat = m ? +m[1] : NaN;
  }
  if(!(nat > 0)) throw new Wien2kError('line 2: the number of inequivalent atoms is missing.');
  const unit = /unit\s*=\s*ang/i.test(lines[2]) ? 1 : BOHR;

  /* six fields of ten columns; big numbers can touch ("90.000000120.000000") */
  let par = [0, 1, 2, 3, 4, 5].map(k => parseFloat(lines[3].slice(k * 10, k * 10 + 10)));
  if(!par.every(Number.isFinite)) par = lines[3].trim().split(/\s+/).map(Number);
  if(par.length < 6 || !par.slice(0, 6).every(Number.isFinite))
    throw new Wien2kError(`line 4: expected a, b, c, α, β, γ, found "${clip(lines[3].trim())}"`);
  let [a, b, c, alpha, beta, gamma] = par;
  if(type === 'H' || type === 'R'){ alpha = 90; beta = 90; gamma = 120; }
  let cell;
  try{ cell = cellFromParameters(a * unit, b * unit, c * unit, alpha, beta, gamma); }
  catch(err){ throw new Wien2kError(`line 4: ${err.message}`); }

  const labels = [], symbols = [], points = [];
  let k = 4;
  for(let atom = 0; atom < nat; atom++){
    const first = position.exec(lines[k] || '');
    if(!first) throw new Wien2kError(`line ${k + 1}: expected "ATOM ...: X=... Y=... Z=...", found "${clip((lines[k] || '').trim())}"`);
    const mult = /MULT\s*=\s*(\d+)/i.exec(lines[k + 1] || '');
    if(!mult) throw new Wien2kError(`line ${k + 2}: expected "MULT=", found "${clip((lines[k + 1] || '').trim())}"`);
    const listed = [first];
    for(let j = 1; j < +mult[1]; j++){
      const m = position.exec(lines[k + 1 + j] || '');
      if(!m) throw new Wien2kError(`line ${k + 2 + j}: expected position ${j + 1} of ${mult[1]} of atom ${atom + 1}`);
      listed.push(m);
    }
    k += 1 + +mult[1];
    const name = lines[k] || '';
    const label = name.slice(0, 10).trim();
    const z = /Z:\s*([\d.]+)/.exec(name);
    let symbol = z ? SYMBOLS[Math.round(+z[1]) - 1] : null;
    if(z && Math.abs(+z[1] - Math.round(+z[1])) > 1e-3)
      warnings.push(`${label} has a fractional nuclear charge (Z = ${+z[1]}); it is drawn as ${symbol}.`);
    if(!symbol) symbol = toSymbol(label);
    k += 4;                                              // the name line and the local rotation

    let fr = listed.map(m => [+m[1], +m[2], +m[3]]);
    if(type === 'R') fr = fr.map(p => [0, 1, 2].map(i => p[0] * RHOMBOHEDRAL[0][i] + p[1] * RHOMBOHEDRAL[1][i] + p[2] * RHOMBOHEDRAL[2][i]));
    const all = [];
    for(const t of CENTRING[type]) for(const p of fr) all.push([p[0] + t[0], p[1] + t[1], p[2] + t[2]].map(wrap));
    for(const p of addUnique(cell, [], all)){
      labels.push(label);
      symbols.push(symbol);
      points.push(p);
    }
  }
  const positions = new Float32Array(points.length * 3);
  points.forEach((p, j) => positions.set(toCartesian(cell, p[0], p[1], p[2]), j * 3));
  if(CENTRING[type].length > 1)
    warnings.push(`The ${type} lattice is shown as its conventional cell, with the ${CENTRING[type].length - 1 === 1 ? 'copy' : 'copies'} ` +
                  'the centring adds.');
  return { format: 'WIEN2k struct', atoms: labels.length, frames: 1, totalFrames: 1, labels, symbols, naming: 'elements',
           positions: [positions], lattice: cell, origin: [0, 0, 0], warnings };
}
