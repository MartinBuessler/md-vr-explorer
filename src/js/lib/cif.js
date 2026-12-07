/* CIF reader: crystal structures as the Crystallography Open Database, ICSD, VESTA,
   pymatgen and ASE write them.

   A CIF is a list of data_ blocks; each holds tags with values (`_cell_length_a 5.43`)
   and loops (`loop_`, then the tags of the columns, then the values row after row).
   A value may be quoted ('P 21/c'), or a text field between lines that start with ";".
   The cell comes from _cell_length_a/b/c and _cell_angle_alpha/beta/gamma (written
   with an uncertainty such as 5.4310(2), which is dropped); the atoms from the
   _atom_site_ loop, in fractional (fract_x) or Cartesian (Cartn_x) coordinates.

   A CIF usually lists only the atoms of the asymmetric unit. The symmetry operations
   (_symmetry_equiv_pos_as_xyz or _space_group_symop_operation_xyz, such as
   "-x+1/2,y,-z+1/4") are applied to every one of them to fill the unit cell; the
   copies are wrapped into the cell and those that land on the same spot (an atom on
   a mirror plane or an inversion centre) are kept once.

   Several data_ blocks with the same atoms in the same order are read as the frames
   of a trajectory; if they differ, only the first structure is read.

   An mmCIF / PDBx file (from the Protein Data Bank) is read too: _atom_site.Cartn_x
   with one frame per model, without symmetry, as the coordinates of the deposited
   molecules.

   The whole of a block is held in memory until its end, then reduced to positions:
   CIFs are small, and a file of many blocks never holds more than one at a time. */
import { toSymbol, inferSymbols } from './elements.js';
import { cellFromParameters, toCartesian, toFractional, wrap, addUnique } from './crystal.js';

export class CIFError extends Error {}

const clip = s => s.length > 40 ? s.slice(0, 40) + '…' : s;

/* "5.4310(2)" -> 5.431; "?" and "." (unknown, not applicable) -> NaN */
export const cifNumber = s => (s === undefined || s === '?' || s === '.') ? NaN : parseFloat(s.replace(/\(\d+\)\s*$/, ''));

/* "_atom_site.fract_x" (CIF 2, mmCIF) and "_atom_site_fract_x" (CIF 1) are one tag */
const norm = tag => tag.toLowerCase().replace(/\./g, '_');

/* "-x+1/2, y, -z+1/4" -> {R (3 rows of 3), t}; fractional x' = R x + t */
export function parseSymop(text){
  const parts = String(text).toLowerCase().replace(/\s+/g, '').split(',');
  if(parts.length !== 3) throw new CIFError(`the symmetry operation "${clip(String(text))}" cannot be read`);
  const R = [], t = [];
  for(const p of parts){
    const row = [0, 0, 0];
    let shift = 0;
    for(const term of p.replace(/-/g, '+-').split('+').filter(Boolean)){
      const m = /^(-?)(\d*\.?\d*(?:\/\d*\.?\d+)?)\*?([xyz]?)$/.exec(term);
      if(!m || (!m[2] && !m[3])) throw new CIFError(`the symmetry operation "${clip(String(text))}" cannot be read`);
      const sign = m[1] ? -1 : 1;
      let v = 1;
      if(m[2]){
        const [num, den] = m[2].split('/');
        v = den === undefined ? +num : +num / +den;
      }
      if(m[3]) row['xyz'.indexOf(m[3])] += sign * v;
      else shift += sign * v;
    }
    R.push(row);
    t.push(shift);
  }
  return { R, t };
}

const applySymop = ({ R, t }, f) => R.map((row, i) => row[0] * f[0] + row[1] * f[1] + row[2] * f[2] + t[i]);

const SYMOP_TAGS = ['_symmetry_equiv_pos_as_xyz', '_space_group_symop_operation_xyz'];

/* opts: first / last / stride select data blocks (or mmCIF models) as frames;
   naming is used when the elements must come from the atom labels */
export function createCIFParser({ first = 0, last = Infinity, stride = 1, naming = 'auto' } = {}){
  let carry = '', lineNo = 0;
  let text = null;                       // the lines of a ;-text field being read
  let block = null, mode = 'idle', loop = null, pending = null;
  let count = 0, labels = null, symbols = null, lattice = null, mm = false;
  let differ = 0, cellDiffers = false;
  const frames = [], warnings = [], told = new Set();
  const warn = msg => { if(!told.has(msg)){ told.add(msg); warnings.push(msg); } };

  /* ---------- tokens ---------- */
  function value(v, quoted){
    if(!quoted){
      const lower = v.toLowerCase();
      if(lower.startsWith('data_')){ finish(); block = { name: v.slice(5), tags: new Map(), loops: [] }; mode = 'idle'; return; }
      if(lower === 'loop_'){ loop = { tags: [], values: [] }; if(block) block.loops.push(loop); mode = 'loopTags'; return; }
      if(lower.startsWith('save_') || lower === 'global_' || lower === 'stop_'){ mode = 'idle'; return; }
      if(v[0] === '_'){
        if(mode === 'loopTags'){ loop.tags.push(norm(v)); return; }
        pending = norm(v);
        mode = 'value';
        return;
      }
    }
    if(!block) return;                   // anything before the first data_ line
    if(mode === 'loopTags') mode = 'loopValues';
    if(mode === 'loopValues') loop.values.push(v);
    else if(mode === 'value'){ block.tags.set(pending, v); mode = 'idle'; }
  }

  function line(raw){
    lineNo++;
    if(text){
      if(raw[0] === ';'){ value(text.join('\n'), true); text = null; raw = raw.slice(1); }
      else{ text.push(raw); return; }
    }else if(raw[0] === ';'){ text = [raw.slice(1)]; return; }
    const n = raw.length;
    for(let k = 0; k < n;){
      const c = raw[k];
      if(c === ' ' || c === '\t'){ k++; continue; }
      if(c === '#') return;
      if(c === "'" || c === '"'){
        /* a quote closes only where whitespace (or the end of the line) follows */
        let e = k + 1;
        while(e < n && !(raw[e] === c && (e + 1 === n || raw[e + 1] === ' ' || raw[e + 1] === '\t'))) e++;
        value(raw.slice(k + 1, e), true);
        k = e + 1;
        continue;
      }
      let e = k;
      while(e < n && raw[e] !== ' ' && raw[e] !== '\t') e++;
      value(raw.slice(k, e), false);
      k = e;
    }
  }

  /* ---------- a finished block -> a frame ---------- */
  const column = (lp, tag) => lp.tags.indexOf(tag);

  function finish(){
    if(!block) return;
    const b = block;
    block = null;
    loop = null;
    const sites = b.loops.find(l => l.tags.includes('_atom_site_fract_x') || l.tags.includes('_atom_site_cartn_x'));
    if(!sites) return;
    if(sites.values.length % sites.tags.length)
      throw new CIFError(`data_${b.name}: the _atom_site_ loop has ${sites.values.length} values, ` +
                         `which is not a whole number of rows of ${sites.tags.length}`);
    const isMM = ['_atom_site_group_pdb', '_atom_site_label_atom_id', '_atom_site_pdbx_pdb_model_num']
      .some(t => sites.tags.includes(t));
    if(isMM) return finishMM(b, sites);
    const got = structure(b, sites);
    if(!got) return;
    const index = count++;
    if(!labels){ labels = got.labels; symbols = got.symbols; }
    else if(got.symbols.length !== symbols.length || got.symbols.some((s, j) => s !== symbols[j])){
      differ++;
      return;
    }
    if(index >= first && index <= last && (index - first) % stride === 0){
      if(!lattice) lattice = got.cell;
      else if(got.cell && got.cell.some((v, j) => Math.abs(v - lattice[j]) > 1e-4)) cellDiffers = true;
      frames.push(got.positions);
    }
  }

  function cellOf(b){
    const p = ['a', 'b', 'c'].map(k => cifNumber(b.tags.get('_cell_length_' + k)));
    const q = ['alpha', 'beta', 'gamma'].map(k => cifNumber(b.tags.get('_cell_angle_' + k)));
    if(!p.every(Number.isFinite)) return null;
    for(let k = 0; k < 3; k++) if(!Number.isFinite(q[k])) q[k] = 90;
    try{ return cellFromParameters(p[0], p[1], p[2], q[0], q[1], q[2]); }
    catch(err){ throw new CIFError(`data_${b.name}: ${err.message}`); }
  }

  function symops(b){
    for(const tag of SYMOP_TAGS){
      const lp = b.loops.find(l => l.tags.includes(tag));
      if(lp){
        const k = column(lp, tag), w = lp.tags.length, out = [];
        for(let r = k; r < lp.values.length; r += w) out.push(parseSymop(lp.values[r]));
        return out;
      }
      if(b.tags.has(tag)) return [parseSymop(b.tags.get(tag))];
    }
    return null;
  }

  /* a small-molecule or inorganic CIF: the asymmetric unit, filled by symmetry */
  function structure(b, sites){
    const cell = cellOf(b);
    const w = sites.tags.length, rows = sites.values.length / w;
    const col = tag => column(sites, tag);
    const frac = col('_atom_site_fract_x') >= 0;
    const xyz = (frac ? ['fract_x', 'fract_y', 'fract_z'] : ['cartn_x', 'cartn_y', 'cartn_z']).map(t => col('_atom_site_' + t));
    if(xyz.some(k => k < 0)) throw new CIFError(`data_${b.name}: the _atom_site_ loop lacks one of x, y and z`);
    if(frac && !cell) throw new CIFError(`data_${b.name}: fractional coordinates but no cell (_cell_length_a, b, c)`);
    const cLabel = col('_atom_site_label'), cType = col('_atom_site_type_symbol');
    const cOcc = col('_atom_site_occupancy'), cFlag = col('_atom_site_calc_flag');
    let ops = cell ? symops(b) : null;
    if(cell && !ops){
      const group = b.tags.get('_symmetry_space_group_name_h-m') || b.tags.get('_space_group_name_h-m_alt') || '';
      if(group && !/^p\s*1$/i.test(group.trim()))
        warn(`The file names the space group ${group.trim()} but lists no symmetry operations; only the atoms listed are shown.`);
      ops = [parseSymop('x,y,z')];
    }

    const typed = [], named = [], points = [];
    const partly = [];
    let skipped = 0;
    for(let r = 0; r < rows; r++){
      const at = k => k >= 0 ? sites.values[r * w + k] : undefined;
      if(cFlag >= 0 && /^dum/i.test(at(cFlag) || '')) continue;      // dummy atoms: centroids and the like
      const c = xyz.map(k => cifNumber(at(k)));
      if(!c.every(Number.isFinite)){ skipped++; continue; }
      const label = at(cLabel) ?? at(cType) ?? '?';
      const type = at(cType);
      const occ = cifNumber(at(cOcc));
      if(occ < 0.999) partly.push(`${label} ${occ}`);
      let f = c;
      if(!frac) f = cell ? toFractional(cell, c[0], c[1], c[2]) : null;
      const images = f ? addUnique(cell, [], ops.map(op => applySymop(op, f).map(wrap))) : [c];
      for(const p of images){
        named.push(label);
        typed.push(type && type !== '?' && type !== '.' ? toSymbol(type.replace(/\d*[+-]$/, '')) : null);
        points.push(p);
      }
    }
    if(skipped) warn(`${skipped} atom site${skipped === 1 ? ' has' : 's have'} no coordinates and ${skipped === 1 ? 'was' : 'were'} left out.`);
    if(!points.length) return null;
    if(partly.length)
      warn(`${partly.length} site${partly.length === 1 ? ' is' : 's are'} only partly occupied (${partly.slice(0, 3).join(', ')}` +
           `${partly.length > 3 ? ', …' : ''}); every one is drawn as a whole atom, so some may overlap.`);

    /* elements from _atom_site_type_symbol, else from the labels (Zn1 -> Zn, OW -> O) */
    let symbolsHere = typed;
    if(typed.some(s => !s)){
      const read = inferSymbols(named, naming);
      symbolsHere = typed.map((s, j) => s || read.symbols[j]);
      for(const n of read.notes) warn(n);
    }
    const positions = new Float32Array(points.length * 3);
    points.forEach((p, j) => {
      const v = frac || cell ? toCartesian(cell, p[0], p[1], p[2]) : p;
      positions.set(v, j * 3);
    });
    return { labels: named, symbols: symbolsHere, positions, cell };
  }

  /* an mmCIF: Cartesian coordinates, one frame per model */
  function finishMM(b, sites){
    mm = true;
    const w = sites.tags.length, rows = sites.values.length / w;
    const col = tag => column(sites, tag);
    const xyz = ['cartn_x', 'cartn_y', 'cartn_z'].map(t => col('_atom_site_' + t));
    if(xyz.some(k => k < 0)) throw new CIFError('This mmCIF file has no Cartesian coordinates (_atom_site.Cartn_x).');
    const cModel = col('_atom_site_pdbx_pdb_model_num'), cAlt = col('_atom_site_label_alt_id');
    const cType = col('_atom_site_type_symbol'), cName = col('_atom_site_label_atom_id');
    const cOcc = col('_atom_site_occupancy');
    const cell = cellOf(b);
    /* a PDB entry without a crystal (NMR, cryo-EM) gives a cell of 1 × 1 × 1 Å */
    if(cell && cell[0] > 2) lattice = lattice || cell;
    let model = null, cur = null, alt = null, dropped = 0, partly = 0;
    const flush = () => {
      if(!cur) return;
      const index = count++;
      if(!labels){ labels = cur.labels; symbols = cur.symbols; }
      else if(cur.labels.length !== labels.length || cur.labels.some((l, j) => l !== labels[j]))
        throw new CIFError(`model ${model} does not hold the same atoms as the first model. Every frame must hold the same atoms.`);
      if(index >= first && index <= last && (index - first) % stride === 0) frames.push(new Float32Array(cur.xyz));
      cur = null;
    };
    for(let r = 0; r < rows; r++){
      const at = k => k >= 0 ? sites.values[r * w + k] : undefined;
      const m = at(cModel) ?? '1';
      if(m !== model){ flush(); model = m; cur = { labels: [], symbols: [], xyz: [] }; alt = null; }
      /* alternative conformations: only the first one listed */
      const a = at(cAlt);
      if(a !== undefined && a !== '.' && a !== '?'){
        if(alt === null) alt = a;
        if(a !== alt){ dropped++; continue; }
      }
      if(cifNumber(at(cOcc)) < 0.999) partly++;
      const name = at(cName) ?? at(cType) ?? '?';
      const type = at(cType);
      cur.labels.push(name);
      cur.symbols.push(type && type !== '?' && type !== '.' ? toSymbol(type) : null);
      cur.xyz.push(...xyz.map(k => cifNumber(at(k))));
    }
    flush();
    if(dropped) warn(`${dropped} atoms of alternative conformations were left out; the first conformation is shown.`);
    if(partly) warn(`${partly} atoms are only partly occupied; they are drawn as whole atoms.`);
    if(symbols.some(s => !s)){
      const read = inferSymbols(labels, naming === 'auto' ? 'names' : naming);
      symbols = symbols.map((s, j) => s || read.symbols[j]);
    }
  }

  return {
    kept(){ return { frames: frames.length, atoms: labels ? labels.length : 0 }; },
    push(chunk){
      const parts = (carry + chunk).split('\n');
      carry = parts.pop();
      for(const p of parts) line(p.replace(/\r$/, ''));
    },
    end(){
      if(carry){ const rest = carry; carry = ''; line(rest.replace(/\r$/, '')); }
      if(text) throw new CIFError('The file ends inside a text field (a line starting with ";" is not closed).');
      finish();
      if(!labels) throw new CIFError('No atom positions found (no _atom_site_ loop with coordinates). Is this a CIF of a structure?');
      if(!frames.length)
        throw new CIFError(`The file has ${count} structure${count === 1 ? '' : 's'}; ` +
                           'the chosen range and stride select none of them.');
      let total = count;
      if(differ){
        /* not one trajectory but a collection: the first structure alone */
        warnings.push(`The file holds ${count + differ} structures that do not all have the same atoms; only the first is read.`);
        frames.length = 1;
        total = 1;
        cellDiffers = false;
      }
      if(cellDiffers) warnings.push('The cell differs from one structure to the next; the box drawn is the cell of the first kept frame.');
      return { format: mm ? 'mmCIF' : 'CIF', atoms: labels.length, frames: frames.length, totalFrames: total, labels,
               symbols, naming: 'elements', positions: frames, lattice, origin: [0, 0, 0], warnings };
    }
  };
}

export function parseCIF(text, opts){
  const p = createCIFParser(opts);
  p.push(text);
  return p.end();
}
