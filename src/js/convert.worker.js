/* Trajectory or structure file (XYZ, XDATCAR / POSCAR, LAMMPS dump, CIF, Quantum ESPRESSO
   pw.x input or output, WIEN2k struct; see lib/formats.js) -> int16 buffer, off the main thread.
   in:  {file, opts:{first, last, stride, up, naming, types, maxMB}}
   out: {type:'progress', fraction} ... then {type:'done', result} or {type:'error', message} */
import { detectFormat, createParser, FORMAT_NAMES } from './lib/formats.js';
import { quantise, cellToViewer, suggestStride, MAX_BUFFER_BYTES } from './lib/quantise.js';

const mb = bytes => (bytes / 1e6).toFixed(0) + ' MB';

onmessage = async e => {
  const { file, opts } = e.data;
  try{
    const stride = opts.stride || 1;
    /* the hub's limit (hub-config.js), or the larger one the admin gave this member */
    const limit = opts.maxMB > 0 ? opts.maxMB * 1e6 : MAX_BUFFER_BYTES;
    const tooBig = n => `the limit of this hub is ${mb(limit)}; ask its administrator for a larger limit, or keep one frame in ${n}.`;
    const format = detectFormat(file.name, await file.slice(0, 4096).text());
    const parser = createParser(format, { first: opts.first || 0, last: opts.last ?? Infinity, stride,
                                          naming: opts.naming, types: opts.types });
    const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
    let read = 0, told = 0;
    for(;;){
      const { done, value } = await reader.read();
      if(done) break;
      parser.push(value);
      read += value.length;                              // characters, close enough to bytes for a bar
      const { frames, atoms } = parser.kept();
      if(frames * atoms * 6 > limit * 2){                // hopeless: stop before memory runs out
        const total = Math.ceil(frames * file.size / read);
        throw new Error(`This trajectory is far too large to share as it is: ` + tooBig(`${suggestStride(total, atoms, stride, limit)} or more`));
      }
      if(read - told > 2e6){ told = read; postMessage({ type: 'progress', fraction: Math.min(1, read / file.size) }); }
    }
    const r = parser.end();
    const bytes = r.frames * r.atoms * 6;
    if(bytes > limit)
      throw new Error(`${r.frames} frames of ${r.atoms} atoms make ${mb(bytes)}; ` + tooBig(suggestStride(r.frames, r.atoms, stride, limit)));
    const q = quantise(r.positions, r.atoms, opts.up);
    const cell = r.lattice ? cellToViewer(r.lattice, r.origin, opts.up, q.centre) : null;
    postMessage({ type: 'done', result: { format: r.format || FORMAT_NAMES[format], atoms: r.atoms, frames: r.frames,
                                         totalFrames: r.totalFrames, symbols: r.symbols, cell, warnings: r.warnings,
                                         lo: q.lo, span: q.span, data: q.data } }, [q.data.buffer]);
  }catch(err){
    postMessage({ type: 'error', message: err.message });
  }
};
