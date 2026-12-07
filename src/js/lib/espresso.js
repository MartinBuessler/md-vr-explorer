/* Quantum ESPRESSO (pw.x) readers: the input file and the output file.

   Input (.in, .pwi): Fortran namelists (&control, &system, ...) and then cards.
   Read: ibrav, celldm(1..6) or A, B, C, cosAB, cosAC, cosBC, nat; ATOMIC_SPECIES (label,
   mass, pseudopotential file), CELL_PARAMETERS {alat | bohr | angstrom} and
   ATOMIC_POSITIONS {alat | bohr | angstrom | crystal}. The cell is either given
   (ibrav = 0) or built from one of the Bravais lattices of pw.x, with the vectors of
   its documentation (INPUT_PW); ibrav = 0 to 14 and the negative variants are known.
   One structure, one frame.

   Output (.out, .pwo, or any name if the text says "Program PWSCF"): the starting
   structure — "lattice parameter (alat)", "crystal axes" and the "site n. ... positions
   (alat units)" table — then every ATOMIC_POSITIONS block that a relax, vc-relax or md
   run prints, one frame each. The "Begin final coordinates" block repeats the last
   structure and is not counted again. A vc-relax prints CELL_PARAMETERS before each
   ATOMIC_POSITIONS: crystal coordinates are read in the cell of their own step, and
   the cell drawn is that of the last kept frame (the platform keeps one cell per
   trajectory). The output is read line by line as it arrives, keeping only the
   frames asked for, so a long md run never sits in memory as text.

   Species labels such as Fe1 or O_h become elements by their leading letters; when
   these are not an element, the pseudopotential's name, then the mass, decide.
   Positions end in Å, Cartesian. */
import { SYMBOLS, elementMass } from './elements.js';
import { BOHR, cellFromParameters, toCartesian } from './crystal.js';

export class EspressoError extends Error {}

const clip = s => s.length > 40 ? s.slice(0, 40) + '…' : s;

/* Fortran numbers: 24.D0, 1.0d-3; and the simple fractions pw.x accepts, 1/3 */
export function fnum(s){
  const t = String(s).trim().replace(/[dD]/, 'e');
  const frac = /^([-+]?[\d.]+(?:e[-+]?\d+)?)\/([\d.]+(?:e[-+]?\d+)?)$/i.exec(t);
  return frac ? +frac[1] / +frac[2] : (t === '' ? NaN : Number(t));
}

/* ---------- elements of species ---------- */
const isElement = s => SYMBOLS.includes(s);
function leading(token){
  const m = /^[A-Za-z]{1,2}/.exec(String(token).trim());
  if(!m) return null;
  const two = m[0][0].toUpperCase() + m[0].slice(1).toLowerCase();
  if(m[0].length === 2 && isElement(two)) return two;
  return isElement(two[0]) ? two[0] : null;
}

/* label, pseudopotential file and mass of one species -> {symbol, note} */
export function speciesElement(label, pseudo, mass){
  const byLabel = leading(label), byPseudo = pseudo ? leading(String(pseudo).replace(/^.*[\\/]/, '')) : null;
  if(byLabel){
    const note = byPseudo && byPseudo !== byLabel
      ? `Species ${label} is read as ${byLabel}, though its pseudopotential (${pseudo}) suggests ${byPseudo}.` : null;
    return { symbol: byLabel, note };
  }
  if(byPseudo) return { symbol: byPseudo, note: null };
  const m = fnum(mass);
  if(m > 0){
    let best = null, gap = Infinity;
    for(const s of SYMBOLS){ const d = Math.abs(elementMass(s) - m); if(d < gap){ gap = d; best = s; } }
    return { symbol: best, note: `Species ${label} is read as ${best}, from its mass.` };
  }
  return { symbol: label, note: `Species ${label} is no element the reader knows.` };
}

/* ---------- Bravais lattices of pw.x ---------- */
/* the three vectors (nine numbers) in units of alat, from celldm(1..6) */
export function bravais(ibrav, cd){
  const ba = cd[2], ca = cd[3];
  const s3 = Math.sqrt(3);
  switch(ibrav){
    case 1: return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    case 2: return [-0.5, 0, 0.5, 0, 0.5, 0.5, -0.5, 0.5, 0];
    case 3: return [0.5, 0.5, 0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5];
    case -3: return [-0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, -0.5];
    case 4: return [1, 0, 0, -0.5, s3 / 2, 0, 0, 0, ca];
    case 5: case -5: {
      const c = cd[4];
      const tx = Math.sqrt((1 - c) / 2), ty = Math.sqrt((1 - c) / 6), tz = Math.sqrt((1 + 2 * c) / 3);
      if(ibrav === 5) return [tx, -ty, tz, 0, 2 * ty, tz, -tx, -ty, tz];
      const u = (tz - 2 * Math.SQRT2 * ty) / s3, v = (tz + Math.SQRT2 * ty) / s3;
      return [u, v, v, v, u, v, v, v, u];
    }
    case 6: return [1, 0, 0, 0, 1, 0, 0, 0, ca];
    case 7: return [0.5, -0.5, ca / 2, 0.5, 0.5, ca / 2, -0.5, -0.5, ca / 2];
    case 8: return [1, 0, 0, 0, ba, 0, 0, 0, ca];
    case 9: return [0.5, ba / 2, 0, -0.5, ba / 2, 0, 0, 0, ca];
    case -9: return [0.5, -ba / 2, 0, 0.5, ba / 2, 0, 0, 0, ca];
    case 91: return [1, 0, 0, 0, ba / 2, -ca / 2, 0, ba / 2, ca / 2];
    case 10: return [0.5, 0, ca / 2, 0.5, ba / 2, 0, 0, ba / 2, ca / 2];
    case 11: return [0.5, ba / 2, ca / 2, -0.5, ba / 2, ca / 2, -0.5, -ba / 2, ca / 2];
    case 12: { const g = cd[4], sg = Math.sqrt(1 - g * g); return [1, 0, 0, ba * g, ba * sg, 0, 0, 0, ca]; }
    case -12: { const b = cd[5], sb = Math.sqrt(1 - b * b); return [1, 0, 0, 0, ba, 0, ca * b, 0, ca * sb]; }
    case 13: { const g = cd[4], sg = Math.sqrt(1 - g * g); return [0.5, 0, -ca / 2, ba * g, ba * sg, 0, 0.5, 0, ca / 2]; }
    case -13: { const b = cd[5], sb = Math.sqrt(1 - b * b); return [0.5, ba / 2, 0, -0.5, ba / 2, 0, ca * b, 0, ca * sb]; }
    case 14: {
      /* celldm(4..6) = cos α, cos β, cos γ: the usual triclinic setting, a along x */
      const deg = x => Math.acos(x) * 180 / Math.PI;
      return cellFromParameters(1, ba, ca, deg(cd[4]), deg(cd[5]), deg(cd[6]));
    }
    default: return null;
  }
}

/* ---------- input ---------- */
const CARDS = /^\s*(ATOMIC_SPECIES|ATOMIC_POSITIONS|CELL_PARAMETERS|K_POINTS|CONSTRAINTS|OCCUPATIONS|ATOMIC_FORCES|ATOMIC_VELOCITIES|ADDITIONAL_K_POINTS|SOLVENTS|HUBBARD)\b(.*)$/i;
const option = rest => (/^[\s({]*([A-Za-z_]+)/.exec(rest || '') || [])[1]?.toLowerCase() || '';

/* the text after "!" is a comment, unless the "!" is inside quotes */
function stripComment(line){
  let q = null;
  for(let k = 0; k < line.length; k++){
    const c = line[k];
    if(q){ if(c === q) q = null; }
    else if(c === "'" || c === '"') q = c;
    else if(c === '!' || c === '#') return line.slice(0, k);
  }
  return line;
}

export function readEspressoInput(text){
  const lines = text.replace(/\r/g, '').split('\n').map(stripComment);
  const params = {}, cards = {}, warnings = [];
  let k = 0;
  /* namelists: &name ... / */
  for(; k < lines.length; k++){
    const t = lines[k].trim();
    if(!t) continue;
    if(t[0] !== '&') break;
    let body = t.slice(1).replace(/^\w+/, '');
    while(!/(^|[\s,])\/\s*$/.test(body) && !/^\/\s*$/.test(lines[k].trim()) && k + 1 < lines.length) body += '\n' + lines[++k];
    const re = /([A-Za-z_]\w*(?:\(\s*\d+\s*(?:,\s*\d+\s*)*\))?)\s*=\s*('[^']*'|"[^"]*"|[^,\s/]+)/g;
    for(let m; (m = re.exec(body));) params[m[1].toLowerCase().replace(/\s+/g, '')] = m[2].replace(/^['"]|['"]$/g, '');
  }
  /* cards */
  let card = null;
  for(; k < lines.length; k++){
    const m = CARDS.exec(lines[k]);
    if(m){ card = { name: m[1].toUpperCase(), option: option(m[2]), lines: [] }; cards[card.name] = card; continue; }
    if(card && lines[k].trim()) card.lines.push(lines[k].trim());
  }

  const nat = parseInt(params.nat, 10);
  const positions = cards.ATOMIC_POSITIONS;
  if(!positions) throw new EspressoError('No ATOMIC_POSITIONS card found. Is this a pw.x input file?');
  if(!(nat > 0)) throw new EspressoError('The &system namelist gives no nat (number of atoms).');
  if(positions.lines.length < nat) throw new EspressoError(`ATOMIC_POSITIONS lists ${positions.lines.length} atoms, but nat = ${nat}.`);
  if(positions.option === 'crystal_sg')
    throw new EspressoError('ATOMIC_POSITIONS {crystal_sg} (positions by space group) is not supported; ' +
                            'write the positions out with ibrav = 0, or as crystal coordinates.');

  /* celldm(1..6), from celldm or from A, B, C (Å) and the cosines */
  const ibrav = parseInt(params.ibrav ?? '0', 10);
  const cd = [0, 1, 2, 3, 4, 5, 6].map(j => fnum(params[`celldm(${j})`] ?? '0'));
  if(params.a !== undefined){
    const A = fnum(params.a);
    cd[1] = A / BOHR;
    if(params.b !== undefined) cd[2] = fnum(params.b) / A;
    if(params.c !== undefined) cd[3] = fnum(params.c) / A;
    const ab = fnum(params.cosab ?? '0'), ac = fnum(params.cosac ?? '0'), bc = fnum(params.cosbc ?? '0');
    if(ibrav === 14){ cd[4] = bc; cd[5] = ac; cd[6] = ab; }
    else if(ibrav === -12 || ibrav === -13) cd[5] = ac;
    else cd[4] = ab;
  }
  let alat = cd[1] * BOHR;                             // Å
  let cell;
  if(ibrav === 0){
    const cp = cards.CELL_PARAMETERS;
    if(!cp || cp.lines.length < 3) throw new EspressoError('ibrav = 0 but no CELL_PARAMETERS card with three vectors.');
    const rows = cp.lines.slice(0, 3).map(l => l.split(/\s+/).slice(0, 3).map(fnum));
    if(!rows.flat().every(Number.isFinite)) throw new EspressoError('CELL_PARAMETERS: three numbers per line expected.');
    let unit = cp.option || (cd[1] > 0 ? 'alat' : 'bohr');
    if(unit === 'alat' && !(alat > 0)) throw new EspressoError('CELL_PARAMETERS {alat} but neither celldm(1) nor A is given.');
    const scale = unit === 'alat' ? alat : unit === 'bohr' ? BOHR : unit === 'angstrom' ? 1 : NaN;
    if(!Number.isFinite(scale)) throw new EspressoError(`CELL_PARAMETERS {${unit}}: unknown unit.`);
    cell = rows.flat().map(v => v * scale);
    if(unit !== 'alat') alat = Math.hypot(cell[0], cell[1], cell[2]);   // as pw.x sets it
  }else{
    if(!(alat > 0)) throw new EspressoError(`ibrav = ${ibrav} needs celldm(1) or A.`);
    const v = bravais(ibrav, cd);
    if(!v) throw new EspressoError(`ibrav = ${ibrav} is not a Bravais lattice this reader knows; ` +
                                   'write the cell out with ibrav = 0 and CELL_PARAMETERS.');
    if(!v.every(Number.isFinite)) throw new EspressoError(`ibrav = ${ibrav}: the celldm values give no cell.`);
    cell = v.map(x => x * alat);
  }

  /* species */
  const species = new Map();
  for(const l of (cards.ATOMIC_SPECIES ? cards.ATOMIC_SPECIES.lines : [])){
    const [label, mass, pseudo] = l.split(/\s+/);
    const e = speciesElement(label, pseudo, mass);
    species.set(label, e.symbol);
    if(e.note) warnings.push(e.note);
  }

  const unit = positions.option || 'alat';
  const scale = { alat, bohr: BOHR, angstrom: 1, crystal: 1 }[unit];
  if(scale === undefined) throw new EspressoError(`ATOMIC_POSITIONS {${unit}}: unknown unit.`);
  const labels = [], symbols = [], xyz = new Float32Array(nat * 3);
  for(let j = 0; j < nat; j++){
    const tok = positions.lines[j].split(/\s+/);
    const v = tok.slice(1, 4).map(fnum);
    if(v.length < 3 || !v.every(Number.isFinite)) throw new EspressoError(`ATOMIC_POSITIONS, atom ${j + 1}: expected "label x y z", found "${clip(positions.lines[j])}"`);
    labels.push(tok[0]);
    if(!species.has(tok[0])){
      const e = speciesElement(tok[0]);
      species.set(tok[0], e.symbol);
      if(cards.ATOMIC_SPECIES) warnings.push(`Species ${tok[0]} is not in ATOMIC_SPECIES.`);
    }
    symbols.push(species.get(tok[0]));
    xyz.set(unit === 'crystal' ? toCartesian(cell, v[0], v[1], v[2]) : v.map(x => x * scale), j * 3);
  }
  return { format: 'Quantum ESPRESSO input', atoms: nat, frames: 1, totalFrames: 1, labels, symbols, naming: 'elements',
           positions: [xyz], lattice: cell, origin: [0, 0, 0], warnings };
}

export function createEspressoInputParser(){
  let text = '';
  return {
    kept(){ return { frames: 0, atoms: 0 }; },
    push(chunk){ text += chunk; },
    end(){ return readEspressoInput(text); }
  };
}

/* ---------- output ---------- */
const sameCell = (p, q) => p.every((v, j) => Math.abs(v - q[j]) < 1e-4);

export function createEspressoOutputParser({ first = 0, last = Infinity, stride = 1 } = {}){
  let carry = '', lineNo = 0;
  let pwscf = false, otherProgram = null;
  let alat = NaN, nat = 0, cell = null;               // alat in bohr; cell in Å, the current one
  const species = new Map(), warnings = [], frames = [];
  let labels = null, symbols = null;
  let block = null;                                    // {kind, rows, need, unit, scale}
  let frame = -1, final = false, previous = null;
  let keptCell = null, firstKeptCell = null, cellChanged = false;

  const keep = f => f >= first && f <= last && (f - first) % stride === 0;

  function addFrame(xyz){
    /* the final coordinates repeat the last step */
    if(final && previous && xyz.every((v, j) => Math.abs(v - previous[j]) < 1e-4)) return;
    previous = xyz;
    frame++;
    if(!keep(frame)) return;
    frames.push(xyz);
    keptCell = cell;
    if(!firstKeptCell) firstKeptCell = cell;
    else if(cell && !sameCell(cell, firstKeptCell)) cellChanged = true;
  }

  function symbolOf(label){
    if(!species.has(label)){
      const e = speciesElement(label);
      species.set(label, e.symbol);
    }
    return species.get(label);
  }

  function blockLine(text){
    const t = text.trim();
    const b = block;
    if(b.kind === 'species'){
      if(!t){ if(b.rows.length) block = null; return; }
      const tok = t.split(/\s+/);
      const e = speciesElement(tok[0], tok.slice(3).join(''), tok[2]);
      species.set(tok[0], e.symbol);
      if(e.note) warnings.push(e.note);
      b.rows.push(tok[0]);
      return;
    }
    if(b.kind === 'axes'){
      const m = /a\(\d\)\s*=\s*\(\s*(\S+)\s+(\S+)\s+(\S+)/.exec(t);
      if(!m) throw new EspressoError(`line ${lineNo}: expected a crystal axis, found "${clip(t)}"`);
      b.rows.push(+m[1], +m[2], +m[3]);
      if(b.rows.length === 9){ if(!cell) cell = b.rows.map(v => v * alat * BOHR); block = null; }
      return;
    }
    if(b.kind === 'cell'){
      if(!t) return;
      const v = t.split(/\s+/).slice(0, 3).map(fnum);
      if(v.length < 3 || !v.every(Number.isFinite)) throw new EspressoError(`line ${lineNo}: expected a cell vector, found "${clip(t)}"`);
      b.rows.push(...v);
      if(b.rows.length === 9){ cell = b.rows.map(x => x * b.scale); block = null; }
      return;
    }
    /* 'sites' (the starting table, alat units) or 'positions' (an ATOMIC_POSITIONS block) */
    if(!t) return;
    let label, v;
    if(b.kind === 'sites'){
      const m = /^\d+\s+(\S+)\s+tau\(\s*\d+\)\s*=\s*\(\s*(\S+)\s+(\S+)\s+(\S+)/.exec(t);
      if(!m) throw new EspressoError(`line ${lineNo}: expected "n  atom  tau(n) = ( x y z )", found "${clip(t)}"`);
      label = m[1]; v = [+m[2], +m[3], +m[4]];
    }else{
      const tok = t.split(/\s+/);
      label = tok[0]; v = tok.slice(1, 4).map(fnum);
      if(v.length < 3 || !v.every(Number.isFinite)) throw new EspressoError(`line ${lineNo}: expected "label x y z", found "${clip(t)}"`);
    }
    const j = b.rows.length;
    if(labels && label !== labels[j])
      throw new EspressoError(`line ${lineNo}: atom ${j + 1} is ${label} but was ${labels[j]} at the start. Every frame must hold the same atoms.`);
    b.rows.push(label);
    if(b.unit === 'crystal'){
      if(!cell) throw new EspressoError(`line ${lineNo}: crystal coordinates before any cell is known`);
      b.xyz.set(toCartesian(cell, v[0], v[1], v[2]), j * 3);
    }else b.xyz.set(v.map(x => x * b.scale), j * 3);
    if(b.rows.length === b.need){
      if(!labels){ labels = b.rows; symbols = labels.map(symbolOf); }
      block = null;
      addFrame(b.xyz);
    }
  }

  function line(text){
    lineNo++;
    if(block) return blockLine(text);
    let m;
    if(/Program PWSCF/.test(text)){ pwscf = true; return; }
    if(!pwscf && (m = /^\s*Program\s+(\S+)/.exec(text))){ otherProgram = otherProgram || m[1]; return; }
    if(!labels && (m = /celldm\(1\)\s*=\s*([\d.]+)/.exec(text))){ alat = +m[1]; return; }
    if(Number.isNaN(alat) && (m = /lattice parameter \(alat\)\s*=\s*([\d.]+)/.exec(text))){ alat = +m[1]; return; }
    if(!nat && (m = /number of atoms\/cell\s*=\s*(\d+)/.exec(text))){ nat = +m[1]; return; }
    if(/crystal axes: \(cart\. coord\. in units of alat\)/.test(text)){
      if(!cell){
        if(!(alat > 0)) throw new EspressoError(`line ${lineNo}: crystal axes before the lattice parameter`);
        block = { kind: 'axes', rows: [] };
      }
      return;
    }
    if(/atomic species\s+valence\s+mass\s+pseudopotential/.test(text)){ if(!species.size) block = { kind: 'species', rows: [] }; return; }
    if(/site n\.\s+atom\s+positions \(alat units\)/.test(text)){
      if(labels) return;                               // a vc-relax repeats it for its final scf
      if(!nat || !cell) throw new EspressoError(`line ${lineNo}: the atom table comes before the cell and the number of atoms`);
      block = { kind: 'sites', rows: [], need: nat, unit: 'alat', scale: alat * BOHR, xyz: new Float32Array(nat * 3) };
      return;
    }
    if(/Begin final coordinates/.test(text)){ final = true; return; }
    if(/End final coordinates/.test(text)){ final = false; return; }
    if((m = /^\s*CELL_PARAMETERS\s*[({]?\s*(alat\s*=\s*([\d.]+)|bohr|angstrom|alat)/i.exec(text))){
      const u = m[1].toLowerCase();
      const scale = m[2] ? +m[2] * BOHR : u === 'bohr' ? BOHR : u === 'angstrom' ? 1 : alat * BOHR;
      block = { kind: 'cell', rows: [], scale };
      return;
    }
    if((m = /^\s*ATOMIC_POSITIONS\s*[({]?\s*(\w+)/i.exec(text))){
      if(!labels) throw new EspressoError(`line ${lineNo}: ATOMIC_POSITIONS before the starting structure`);
      const unit = m[1].toLowerCase();
      const scale = { alat: alat * BOHR, bohr: BOHR, angstrom: 1, crystal: 1 }[unit];
      if(scale === undefined) throw new EspressoError(`line ${lineNo}: ATOMIC_POSITIONS {${unit}}: unknown unit`);
      block = { kind: 'positions', rows: [], need: nat, unit, scale, xyz: new Float32Array(nat * 3) };
    }
  }

  return {
    kept(){ return { frames: frames.length, atoms: nat }; },
    push(chunk){
      const parts = (carry + chunk).split('\n');
      carry = parts.pop();
      for(const p of parts) line(p.replace(/\r$/, ''));
    },
    end(){
      if(carry){ const rest = carry; carry = ''; line(rest.replace(/\r$/, '')); }
      if(!pwscf && otherProgram) throw new EspressoError(`This is the output of ${otherProgram}; only pw.x (PWSCF) outputs are read.`);
      if(!pwscf) throw new EspressoError('No "Program PWSCF" line found. Is this a pw.x output file?');
      if(!labels) throw new EspressoError('The output holds no starting structure (the "site n. atom positions" table).');
      const complete = frame + 1;
      if(block && (block.kind === 'positions'))
        warnings.push(`The last ATOMIC_POSITIONS block is incomplete (${block.rows.length} of ${nat} atoms) and was left out.`);
      if(!frames.length)
        throw new EspressoError(`The file has ${complete} frame${complete === 1 ? '' : 's'}; ` +
                                'the chosen range and stride select none of them.');
      if(cellChanged) warnings.push('The cell changes during the run (vc-relax or vc-md); the box drawn is the cell of the last kept frame.');
      return { format: 'Quantum ESPRESSO output', atoms: nat, frames: frames.length, totalFrames: complete, labels, symbols,
               naming: 'elements', positions: frames, lattice: keptCell, origin: [0, 0, 0], warnings };
    }
  };
}

export function parseEspressoOutput(text, opts){
  const p = createEspressoOutputParser(opts);
  p.push(text);
  return p.end();
}
