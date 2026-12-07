/* XYZ trajectory reader.

   Plain XYZ repeats, for every frame: an atom count, a comment line, then one line
   per atom — a species followed by x y z. Extended XYZ puts key=value pairs in the
   comment; `Properties=` says which columns hold what and `Lattice=` gives the cell.

   The reader is fed text in chunks so a large file never has to sit in memory as one
   string. The viewer draws a fixed set of atoms, so every frame must list the same
   atoms in the same order; a file that does not is refused with the frame named. */
import { inferSymbols } from './elements.js';

export class XYZError extends Error {}

const clip = s => s.length > 40 ? s.slice(0, 40) + '…' : s;

/* opts: first / last (0-based frame numbers, inclusive) and stride select the frames
   that are kept; the others are skipped without being parsed. naming says how the
   first column is to be read: 'auto', 'elements' or 'names' (see inferSymbols). */
export function createXYZParser({ first = 0, last = Infinity, stride = 1, naming = 'auto' } = {}){
  let carry = '', lineNo = 0;
  let phase = 0;                               // 0 atom count, 1 comment, 2 atom lines
  let n = 0, i = 0, frame = -1, cur = null, started = null;
  let labels = null, lattice = null, origin = [0, 0, 0];
  let speciesCol = 0, posCol = 1;
  const frames = [], warnings = [];

  function header(text){
    const lat = /Lattice\s*=\s*"([^"]*)"/i.exec(text);
    if(lat){
      const v = lat[1].trim().split(/\s+/).map(Number);
      if(v.length === 9 && v.every(Number.isFinite)) lattice = v;
    }
    const org = /Origin\s*=\s*"([^"]*)"/i.exec(text);
    if(org){
      const v = org[1].trim().split(/\s+/).map(Number);
      if(v.length === 3 && v.every(Number.isFinite)) origin = v;
    }
    const props = /Properties\s*=\s*"?([^\s"]+)/i.exec(text);
    if(!props) return;
    const f = props[1].split(':');
    let col = 0, sCol = -1, pCol = -1;
    for(let k = 0; k + 2 < f.length; k += 3){
      const name = f[k].toLowerCase(), width = +f[k + 2] || 1;
      if(sCol < 0 && (name === 'species' || name === 'element' || name === 'z')) sCol = col;
      if(pCol < 0 && name === 'pos' && width === 3) pCol = col;
      col += width;
    }
    if(sCol >= 0 && pCol >= 0){ speciesCol = sCol; posCol = pCol; }
  }

  function line(text){
    lineNo++;
    if(phase === 0){
      const t = text.trim();
      if(!t) return;                           // blank lines between frames are harmless
      if(!/^\d+$/.test(t) || +t === 0)
        throw new XYZError(`line ${lineNo}: expected an atom count, found "${clip(t)}"`);
      n = +t;
      frame++;
      if(labels && n !== labels.length)
        throw new XYZError(`frame ${frame + 1} has ${n} atoms but the first frame has ` +
                           `${labels.length}. Every frame must hold the same atoms.`);
      phase = 1;
      return;
    }
    if(phase === 1){
      if(frame === 0) header(text);
      const keep = frame >= first && frame <= last && (frame - first) % stride === 0;
      cur = keep ? new Float32Array(n * 3) : null;
      if(!labels) started = new Array(n);
      i = 0;
      phase = 2;
      return;
    }
    if(cur || started){
      const tok = text.trim().split(/\s+/);
      const label = tok[speciesCol];
      if(started) started[i] = label;
      else if(label !== labels[i])
        throw new XYZError(`frame ${frame + 1}, atom ${i + 1} is "${clip(String(label))}" but was ` +
                           `"${labels[i]}" in the first frame. Atoms must keep their order.`);
      if(cur) for(let a = 0; a < 3; a++){
        const raw = tok[posCol + a];
        let v = Number(raw);
        if(Number.isNaN(v) && raw !== undefined) v = Number(raw.replace(/[dD]/, 'e'));   // Fortran exponents
        if(raw === undefined || !Number.isFinite(v))
          throw new XYZError(`line ${lineNo}: expected "species x y z", found "${clip(text.trim())}"`);
        cur[i * 3 + a] = v;
      }
    }
    if(++i === n){
      if(started){ labels = started; started = null; }
      if(cur) frames.push(cur);
      cur = null;
      phase = 0;
    }
  }

  return {
    kept(){ return { frames: frames.length, atoms: labels ? labels.length : n }; },
    push(chunk){
      const parts = (carry + chunk).split('\n');
      carry = parts.pop();
      for(const p of parts) line(p);
    },
    end(){
      if(carry){ const rest = carry; carry = ''; line(rest); }
      let complete = frame + 1;
      if(phase !== 0){                         // the file stops in the middle of a frame
        complete--;
        warnings.push(`The last frame is incomplete (${phase === 2 ? i : 0} of ${n} atoms) and was left out.`);
      }
      if(!labels) throw new XYZError('No complete frame found. Is this an XYZ file?');
      if(!frames.length)
        throw new XYZError(`The file has ${complete} frame${complete === 1 ? '' : 's'}; ` +
                           'the chosen range and stride select none of them.');
      const read = inferSymbols(labels, naming);
      warnings.push(...read.notes);
      return { atoms: labels.length, frames: frames.length, totalFrames: complete, labels,
               symbols: read.symbols, naming: read.convention, positions: frames, lattice, origin, warnings };
    }
  };
}

export function parseXYZ(text, opts){
  const p = createXYZParser(opts);
  p.push(text);
  return p.end();
}

/* An XYZ file holding many separate structures (as ASE writes a data set), cut into
   one text per frame, so that each can be read as a structure of its own. Frames may
   have different atoms. Returns [{text, comment}]; an incomplete last frame is dropped. */
export function splitXYZ(text){
  const lines = text.replace(/\r/g, '').split('\n'), out = [];
  for(let k = 0; k < lines.length;){
    const t = lines[k].trim();
    if(!t){ k++; continue; }
    if(!/^\d+$/.test(t) || +t === 0) throw new XYZError(`line ${k + 1}: expected an atom count, found "${clip(t)}"`);
    const n = +t;
    if(k + n + 2 > lines.length || lines.slice(k + 2, k + 2 + n).some(l => !l.trim())) break;
    out.push({ text: lines.slice(k, k + n + 2).join('\n') + '\n', comment: lines[k + 1].trim() });
    k += n + 2;
  }
  if(!out.length) throw new XYZError('No complete frame found. Is this an XYZ file?');
  return out;
}
