/* VASP XDATCAR reader.

   An XDATCAR starts like a POSCAR: a comment, a scale factor, three lattice vectors,
   the element symbols (VASP 5 and later), and the number of atoms of each element.
   Then, for every ionic step, a line "Direct configuration=   N" followed by one line
   of fractional coordinates per atom (some writers put a blank line there instead).
   A run with a changing cell (ISIF = 3) repeats the whole header before every
   configuration.

   Positions are returned in Cartesian Å, as the XYZ reader returns them, together
   with the cell of the first kept frame. The interface is the XYZ reader's: fed text
   in chunks, then end().

   A POSCAR or CONTCAR (one structure) is read too: its coordinate line is a bare
   "Direct" or "Cartesian", perhaps after "Selective dynamics", and what follows the
   positions (velocities, predictor-corrector data) is ignored. */
import { inferSymbols } from './elements.js';

export class XDATCARError extends Error {}

const clip = s => s.length > 40 ? s.slice(0, 40) + '…' : s;
const numbers = text => text.trim().split(/\s+/).map(Number);
const isConfig = text => /^\s*(direct|cartesian|konfig)/i.test(text);
const isPoscarMode = text => /^\s*[dck]\S*\s*$/i.test(text);          // "Direct", "D", "Cartesian", "C"
const isSelective = text => /^\s*s/i.test(text);
const isCount = t => /^\d+$/.test(t);

/* "Zn_pv" and "O/1a2b3c" (POTCAR names, VASP 6 hashes) are Zn and O */
const bare = token => token.split(/[_/]/)[0];

export function createXDATCARParser({ first = 0, last = Infinity, stride = 1 } = {}){
  let carry = '', lineNo = 0;
  let state = 'title';                  // title, scale, lattice, species, counts, config, atoms
  let title = '', scale = 1, rows = [], species = null, counts = null;
  let n = 0, i = 0, frame = -1, cur = null, cartesian = false, blanks = false;
  let cell = null, lattice = null, cellChanged = false, labels = null, poscar = false;
  const frames = [], warnings = [];

  /* the scaled lattice of the current header, as nine numbers a, b, c */
  function setCell(){
    let k = scale;
    if(k < 0){                          // a negative scale is the cell volume
      const [a, b, c] = rows;
      const vol = Math.abs(a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) +
                           a[2] * (b[0] * c[1] - b[1] * c[0]));
      k = Math.cbrt(-k / vol);
    }
    cell = rows.flat().map(v => v * k);
    if(lattice && cell.some((v, j) => Math.abs(v - lattice[j]) > 1e-4)) cellChanged = true;
  }

  function header(next){
    if(!counts) throw new XDATCARError(`line ${lineNo}: the atom counts are missing`);
    const labelsHere = [];
    if(!species){
      /* VASP 4 has no element line; the comment line often names them */
      const guess = title.trim().split(/\s+/).map(bare);
      if(guess.length === counts.length && inferSymbols(guess, 'elements').symbols.every(s => /^[A-Z][a-z]?$/.test(s)))
        species = guess;
      else throw new XDATCARError('This XDATCAR has no line of element symbols (VASP 4 format). ' +
                                  'Insert one after the lattice vectors, e.g. "Zn O H", and import again.');
    }
    counts.forEach((c, k) => { for(let j = 0; j < c; j++) labelsHere.push(species[k]); });
    if(labels && (labelsHere.length !== labels.length || labelsHere.some((l, j) => l !== labels[j])))
      throw new XDATCARError(`line ${lineNo}: the atoms change from one header to the next. ` +
                             'Every frame must hold the same atoms.');
    labels = labelsHere;
    n = labels.length;
    state = next;
  }

  function line(text){
    lineNo++;
    switch(state){
      case 'title':
        title = text;
        state = 'scale';
        return;
      case 'scale': {
        const v = numbers(text);
        if(v.length < 1 || !v.every(Number.isFinite))
          throw new XDATCARError(`line ${lineNo}: expected the scale factor, found "${clip(text.trim())}"`);
        scale = v[0];
        rows = [];
        state = 'lattice';
        return;
      }
      case 'lattice': {
        const v = numbers(text);
        if(v.length < 3 || !v.slice(0, 3).every(Number.isFinite))
          throw new XDATCARError(`line ${lineNo}: expected a lattice vector, found "${clip(text.trim())}"`);
        rows.push(v.slice(0, 3));
        if(rows.length === 3){ setCell(); state = 'species'; }
        return;
      }
      case 'species': {
        const tok = text.trim().split(/\s+/);
        if(tok.every(isCount)){ counts = tok.map(Number); header('config'); return; }
        species = tok.map(bare);
        state = 'counts';
        return;
      }
      case 'counts': {
        const tok = text.trim().split(/\s+/);
        if(!tok.every(isCount) || tok.length !== species.length)
          throw new XDATCARError(`line ${lineNo}: expected ${species.length} atom counts, found "${clip(text.trim())}"`);
        counts = tok.map(Number);
        header('config');
        return;
      }
      case 'config':
        if(frame < 0 && isSelective(text)) return;     // POSCAR: "Selective dynamics"
        if(frame < 0 && !/configuration/i.test(text) && isPoscarMode(text)){
          poscar = true;
          text = /^\s*[ck]/i.test(text) ? 'Cartesian' : 'Direct';
        }
        if(!text.trim()){                 // a blank line in place of "Direct configuration="
          if(frame >= 0 && !blanks) return;
          blanks = true;
        }else if(!isConfig(text))
          throw new XDATCARError(`line ${lineNo}: expected "Direct configuration=", found "${clip(text.trim())}"`);
        cartesian = /^\s*cartesian/i.test(text);
        frame++;
        if(frame >= first && frame <= last && (frame - first) % stride === 0){
          cur = new Float32Array(n * 3);
          if(!lattice) lattice = cell;
        }else cur = null;
        i = 0;
        state = 'atoms';
        return;
      case 'atoms':
        if(cur){
          const v = numbers(text);
          if(v.length < 3 || !v.slice(0, 3).every(Number.isFinite))
            throw new XDATCARError(`line ${lineNo}: expected three coordinates, found "${clip(text.trim())}"`);
          const o = i * 3;
          if(cartesian){
            const k = scale > 0 ? scale : 1;
            cur[o] = v[0] * k; cur[o + 1] = v[1] * k; cur[o + 2] = v[2] * k;
          }else for(let a = 0; a < 3; a++)
            cur[o + a] = v[0] * cell[a] + v[1] * cell[3 + a] + v[2] * cell[6 + a];
        }
        if(++i === n){
          if(cur) frames.push(cur);
          cur = null;
          state = poscar ? 'done' : 'between';
        }
        return;
      case 'done':                      // a POSCAR's velocities and the like
        return;
      case 'between':                   // the next configuration, or a whole new header
        if(!text.trim() && !blanks) return;
        if(isConfig(text) || !text.trim()){ state = 'config'; line(text); lineNo--; return; }
        title = text;
        state = 'scale';
        return;
    }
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
      if(state === 'atoms' && !(poscar && frames.length)){
        complete--;
        /* with blank separators, a blank last line opens no frame */
        if(i > 0 || !blanks) warnings.push(`The last frame is incomplete (${i} of ${n} atoms) and was left out.`);
      }
      if(!labels || complete < 1) throw new XDATCARError('No complete configuration found. Is this a POSCAR or XDATCAR file?');
      if(!frames.length)
        throw new XDATCARError(`The file has ${complete} frame${complete === 1 ? '' : 's'}; ` +
                               'the chosen range and stride select none of them.');
      if(cellChanged) warnings.push('The cell changes during the run; the box drawn is the cell of the first kept frame.');
      const read = inferSymbols(labels, 'elements');
      return { format: poscar ? 'POSCAR' : 'XDATCAR', atoms: n, frames: frames.length, totalFrames: complete, labels, symbols: read.symbols,
               naming: 'elements', positions: frames, lattice, origin: [0, 0, 0], warnings };
    }
  };
}

export function parseXDATCAR(text, opts){
  const p = createXDATCARParser(opts);
  p.push(text);
  return p.end();
}
