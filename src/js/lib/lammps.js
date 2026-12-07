/* LAMMPS dump reader (dump style atom or custom, text).

   Every frame is a set of ITEM sections:
       ITEM: TIMESTEP            one line
       ITEM: NUMBER OF ATOMS     one line
       ITEM: BOX BOUNDS [xy xz yz] pp pp pp
                                 three lines, "lo hi" or "lo hi tilt" for a triclinic box
       ITEM: ATOMS id type x y z ...
                                 one line per atom, columns as the header names them
   Other sections (TIME, UNITS) are skipped. LAMMPS writes atoms in whatever order the
   processors hold them, so they are put in order of their `id` when there is one.

   Coordinates may be wrapped (x), unwrapped (xu), scaled (xs) or both (xsu); wrapped
   ones are preferred, since they stay inside the box that is drawn. The element comes
   from an `element` column, or from the atom type and a map such as "1=Zn 2=O" (or
   "Zn O", type 1 first, like dump_modify element). */
import { inferSymbols } from './elements.js';

export class LammpsError extends Error {}

const clip = s => s.length > 40 ? s.slice(0, 40) + '…' : s;
const COORDS = [['x', 'y', 'z', false], ['xu', 'yu', 'zu', false], ['xs', 'ys', 'zs', true], ['xsu', 'ysu', 'zsu', true]];

/* "1=Zn 2=O", "1:Zn, 2:O" or "Zn O H" -> {1:'Zn', 2:'O'}; empty -> null */
export function parseTypeMap(text){
  const t = String(text || '').trim();
  if(!t) return null;
  const map = {};
  if(/[=:]/.test(t)){
    for(const part of t.split(/[,;]|\s+(?=\d+\s*[=:])/).map(s => s.trim()).filter(Boolean)){
      const m = /^(\d+)\s*[=:]\s*(\S+)$/.exec(part);
      if(!m) throw new LammpsError(`"${part}" is not a type and an element, like 1=Zn`);
      map[m[1]] = m[2];
    }
  }else t.split(/[\s,;]+/).filter(Boolean).forEach((p, k) => { map[String(k + 1)] = p; });
  return map;
}

/* the box as origin + three vectors, from the three BOX BOUNDS lines */
function boxOf(lines, triclinic){
  const v = lines.map(l => l.trim().split(/\s+/).map(Number));
  let [xlo, xhi, xy = 0] = v[0], [ylo, yhi, xz = 0] = v[1], [zlo, zhi, yz = 0] = v[2];
  if(!triclinic) xy = xz = yz = 0;
  /* a triclinic dump gives the bounding box; take the tilt back out */
  xlo -= Math.min(0, xy, xz, xy + xz); xhi -= Math.max(0, xy, xz, xy + xz);
  ylo -= Math.min(0, yz); yhi -= Math.max(0, yz);
  return { origin: [xlo, ylo, zlo], lattice: [xhi - xlo, 0, 0, xy, yhi - ylo, 0, xz, yz, zhi - zlo] };
}

export function createLammpsParser({ first = 0, last = Infinity, stride = 1, types = null } = {}){
  const typeMap = typeof types === 'string' ? parseTypeMap(types) : types;
  let carry = '', lineNo = 0;
  let section = null, need = 0;          // the ITEM being read and how many lines it has left
  let n = 0, frame = -1, i = 0, cur = null;
  let boxLines = [], triclinic = false, box = null, firstBox = null, boxChanged = false;
  let col = null, slotOf = null, labels = null, firstIds = null, rawLabels = null;
  const frames = [], warnings = [];

  function atomsHeader(text){
    const names = text.replace(/^ITEM:\s*ATOMS/i, '').trim().split(/\s+/);
    const at = name => names.indexOf(name);
    const c = COORDS.find(([x, y, z]) => at(x) >= 0 && at(y) >= 0 && at(z) >= 0);
    if(!c) throw new LammpsError(`line ${lineNo}: the ATOMS section has no x y z columns (found: ${clip(names.join(' '))})`);
    col = { id: at('id'), type: at('type'), element: at('element'),
            pos: [at(c[0]), at(c[1]), at(c[2])], scaled: c[3], name: c[0] };
    if(col.element < 0 && col.type < 0)
      throw new LammpsError(`line ${lineNo}: the ATOMS section has neither an element nor a type column`);
  }

  function startFrame(){
    frame++;
    if(!n) throw new LammpsError(`line ${lineNo}: ATOMS before NUMBER OF ATOMS`);
    if(labels && n !== labels.length)
      throw new LammpsError(`frame ${frame + 1} has ${n} atoms but the first frame has ${labels.length}. ` +
                            'Every frame must hold the same atoms.');
    const keep = frame >= first && frame <= last && (frame - first) % stride === 0;
    cur = keep ? new Float32Array(n * 3) : null;
    if(keep){
      if(!firstBox) firstBox = box;
      else if(box && box.lattice.some((v, j) => Math.abs(v - firstBox.lattice[j]) > 1e-4)) boxChanged = true;
    }
    if(frame === 0){ firstIds = new Array(n); rawLabels = new Array(n); }
    i = 0;
    need = n;
  }

  function atomLine(text){
    const tok = text.trim().split(/\s+/);
    if(frame === 0){
      firstIds[i] = col.id >= 0 ? +tok[col.id] : i;
      rawLabels[i] = col.element >= 0 ? tok[col.element] : 'type ' + tok[col.type];
    }
    if(!cur) return;
    /* before the first frame is complete, slots follow file order and are sorted at its end */
    const slot = frame === 0 ? i : (col.id >= 0 ? slotOf.get(+tok[col.id]) : i);
    if(slot === undefined)
      throw new LammpsError(`line ${lineNo}: atom id ${tok[col.id]} is not in the first frame`);
    const p = col.pos.map(k => Number(tok[k]));
    if(!p.every(Number.isFinite))
      throw new LammpsError(`line ${lineNo}: expected numbers in the ${col.name} columns, found "${clip(text.trim())}"`);
    const o = slot * 3;
    if(col.scaled){
      const { origin: or, lattice: L } = box;
      for(let a = 0; a < 3; a++) cur[o + a] = or[a] + p[0] * L[a] + p[1] * L[3 + a] + p[2] * L[6 + a];
    }else{ cur[o] = p[0]; cur[o + 1] = p[1]; cur[o + 2] = p[2]; }
  }

  /* after the first frame: fix the atom order (by id) and the labels */
  function settleFirst(){
    const order = firstIds.map((id, k) => k).sort((a, b) => firstIds[a] - firstIds[b]);
    slotOf = new Map(order.map((k, s) => [firstIds[k], s]));
    if(slotOf.size !== n) throw new LammpsError('Atom ids repeat within the first frame.');
    labels = order.map(k => rawLabels[k]);
    if(cur && col.id >= 0){                       // re-place the first frame in id order
      const sorted = new Float32Array(n * 3);
      order.forEach((k, s) => sorted.set(cur.subarray(k * 3, k * 3 + 3), s * 3));
      cur = sorted;
    }
  }

  function endFrame(){
    if(frame === 0) settleFirst();
    if(cur) frames.push(cur);
    cur = null;
    section = null;
  }

  function line(text){
    lineNo++;
    if(/^ITEM:/i.test(text)){
      if(section === 'ATOMS' && need > 0) throw new LammpsError(`line ${lineNo}: frame ${frame + 1} stops after ${i} of ${n} atoms`);
      const what = text.slice(5).trim().toUpperCase();
      if(what.startsWith('TIMESTEP') || what.startsWith('NUMBER OF ATOMS')){ section = what.startsWith('T') ? 'TIMESTEP' : 'NUMBER'; need = 1; }
      else if(what.startsWith('BOX BOUNDS')){ section = 'BOX'; need = 3; boxLines = []; triclinic = /XY\s+XZ\s+YZ/.test(what); }
      else if(what.startsWith('ATOMS')){ section = 'ATOMS'; atomsHeader(text); startFrame(); if(!need) endFrame(); }
      else { section = 'OTHER'; need = Infinity; }
      return;
    }
    if(!section){
      if(!text.trim()) return;
      throw new LammpsError(`line ${lineNo}: expected an "ITEM:" line, found "${clip(text.trim())}"`);
    }
    if(need <= 0 || section === 'OTHER') return;
    if(section === 'NUMBER'){
      const t = text.trim();
      if(!/^\d+$/.test(t)) throw new LammpsError(`line ${lineNo}: expected the number of atoms, found "${clip(t)}"`);
      n = +t;
    }else if(section === 'BOX'){
      boxLines.push(text);
      if(boxLines.length === 3) box = boxOf(boxLines, triclinic);
    }else if(section === 'ATOMS'){
      if(!text.trim()) return;
      atomLine(text);
      i++;
      if(--need === 0){ endFrame(); return; }
      return;
    }
    need--;
  }

  return {
    kept(){ return { frames: frames.length, atoms: n }; },
    push(chunk){
      const parts = (carry + chunk).split('\n');
      carry = parts.pop();
      for(const p of parts) line(p.replace(/\r$/, ''));
    },
    end(){
      if(carry){ const rest = carry; carry = ''; line(rest.replace(/\r$/, '')); }
      let complete = frame + 1;
      if(section === 'ATOMS' && need > 0){
        if(frame === 0) throw new LammpsError(`The first frame stops after ${i} of ${n} atoms.`);
        complete--;
        warnings.push(`The last frame is incomplete (${i} of ${n} atoms) and was left out.`);
      }
      if(!labels) throw new LammpsError('No complete frame found. Is this a LAMMPS dump file?');
      if(!frames.length)
        throw new LammpsError(`The file has ${complete} frame${complete === 1 ? '' : 's'}; ` +
                              'the chosen range and stride select none of them.');
      let names = labels, naming = 'auto';
      if(col.element < 0){
        const typesSeen = [...new Set(labels.map(l => l.slice(5)))].sort((a, b) => a - b);
        const missing = typesSeen.filter(t => !typeMap || !typeMap[t]);
        if(missing.length)
          throw new LammpsError(`This dump gives atom types (${typesSeen.join(', ')}) but no elements. ` +
                                `Say which element each type is under "LAMMPS types", e.g. ` +
                                `"${typesSeen.map((t, k) => `${t}=${['Zn', 'O', 'H', 'C'][k] || 'X'}`).join(' ')}".`);
        names = labels.map(l => typeMap[l.slice(5)]);
        naming = 'elements';
      }
      if(boxChanged) warnings.push('The box changes during the run; the box drawn is the one of the first kept frame.');
      const read = inferSymbols(names, naming);
      warnings.push(...read.notes);
      return { atoms: n, frames: frames.length, totalFrames: complete, labels: names, symbols: read.symbols,
               naming: read.convention, positions: frames,
               lattice: firstBox ? firstBox.lattice : null, origin: firstBox ? firstBox.origin : [0, 0, 0], warnings };
    }
  };
}

export function parseLammps(text, opts){
  const p = createLammpsParser(opts);
  p.push(text);
  return p.end();
}
