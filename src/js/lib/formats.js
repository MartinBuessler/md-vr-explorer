/* Which reader a structure or trajectory file needs: XYZ (plain or extended), VASP
   XDATCAR (and POSCAR / CONTCAR, as a single structure), LAMMPS dump, CIF (and mmCIF),
   Quantum ESPRESSO pw.x input or output, or WIEN2k struct. All share one interface —
   push(chunk), kept(), end() — and end() returns
   {atoms, frames, totalFrames, symbols, positions, lattice, origin, warnings, format?}.

   How the reader is chosen:
   1. The file name decides whenever it names a format: .xyz / .extxyz; XDATCAR,
      POSCAR, CONTCAR (anywhere in the name) or .vasp; .lammpstrj / .lammpsdump / .dump
      or dump.*; .cif / .mmcif; .struct; .pwi (pw.x input) and .pwo (pw.x output).
   2. A generic name (.in, .out, .log, .txt, .dat, no extension, or anything else) says
      nothing, so the first few kB are read: a LAMMPS "ITEM:" header, "Program PWSCF"
      (pw.x output), a Fortran namelist such as &control (pw.x input), a data_ block
      with _cell or _atom_site tags (CIF), a WIEN2k "LATTICE,NONEQUIV.ATOMS" line, an
      atom count on the first line (XYZ), a POSCAR-like header (XDATCAR); else XYZ. */
import { createXYZParser } from './xyz.js';
import { createXDATCARParser } from './xdatcar.js';
import { createLammpsParser } from './lammps.js';
import { createCIFParser } from './cif.js';
import { createEspressoInputParser, createEspressoOutputParser } from './espresso.js';
import { createWien2kParser } from './wien2k.js';

export const FORMAT_NAMES = { xyz: 'XYZ', xdatcar: 'XDATCAR', lammps: 'LAMMPS dump', cif: 'CIF',
                              'espresso-in': 'Quantum ESPRESSO input', 'espresso-out': 'Quantum ESPRESSO output',
                              wien2k: 'WIEN2k struct' };

/* the format a file name alone identifies, or null */
export function formatFromName(name){
  const base = String(name).split(/[\\/]/).pop();
  if(/\.(xyz|extxyz)$/i.test(base)) return 'xyz';
  if(/\.(cif|mmcif)$/i.test(base)) return 'cif';
  if(/\.struct$/i.test(base)) return 'wien2k';
  if(/\.pwi$/i.test(base)) return 'espresso-in';
  if(/\.pwo$/i.test(base)) return 'espresso-out';
  if(/\.(lammpstrj|lammpsdump|dump)$/i.test(base) || /^dump\./i.test(base)) return 'lammps';
  if(/xdatcar|poscar|contcar/i.test(base) || /\.vasp$/i.test(base)) return 'xdatcar';
  return null;
}

/* the format the first lines show, for a name that says nothing */
export function formatFromContent(head){
  const lines = head.replace(/\r/g, '').split('\n');
  if(/^\s*ITEM:/.test(head)) return 'lammps';
  if(/Program PWSCF/.test(head)) return 'espresso-out';
  const firstReal = lines.find(l => l.trim() && !/^\s*[!#]/.test(l)) || '';
  if(/^\s*&(control|system|electrons|ions|cell)\b/i.test(firstReal)) return 'espresso-in';
  if(/^\s*data_\S*/im.test(head) && /^\s*_(cell|atom_site|symmetry|space_group|chemical)[._]/im.test(head)) return 'cif';
  if(/LATTICE,\s*NONEQUIV\.?\s*ATOMS/i.test(lines[1] || '')) return 'wien2k';
  if(/^\s*\d+\s*$/.test(lines[0] || '')) return 'xyz';
  /* a POSCAR-like header: a scale, then three vectors, then "Direct configuration=" */
  const nums = k => (lines[k] || '').trim().split(/\s+/).filter(Boolean).map(Number);
  if(nums(1).length === 1 && [2, 3, 4].every(k => nums(k).length === 3 && nums(k).every(Number.isFinite)) &&
     /^\s*(direct|cartesian|konfig|[dck]\s*$)/im.test(lines.slice(5, 9).join('\n'))) return 'xdatcar';
  return 'xyz';
}

/* name: the file name; head: the first few kB of its text */
export function detectFormat(name, head){
  return formatFromName(name) || formatFromContent(head);
}

/* opts: first, last, stride; naming (XYZ, CIF labels); types (LAMMPS, e.g. "1=Zn 2=O") */
export function createParser(format, opts = {}){
  if(format === 'xdatcar') return createXDATCARParser(opts);
  if(format === 'lammps') return createLammpsParser(opts);
  if(format === 'cif') return createCIFParser(opts);
  if(format === 'espresso-in') return createEspressoInputParser(opts);
  if(format === 'espresso-out') return createEspressoOutputParser(opts);
  if(format === 'wien2k') return createWien2kParser(opts);
  return createXYZParser(opts);
}
