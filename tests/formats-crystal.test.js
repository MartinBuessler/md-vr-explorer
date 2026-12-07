import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

import { parseCIF, createCIFParser, parseSymop, cifNumber } from '../src/js/lib/cif.js';
import { readEspressoInput, parseEspressoOutput, createEspressoOutputParser, speciesElement } from '../src/js/lib/espresso.js';
import { readStruct } from '../src/js/lib/wien2k.js';
import { BOHR, cellFromParameters } from '../src/js/lib/crystal.js';
import { detectFormat, createParser, FORMAT_NAMES } from '../src/js/lib/formats.js';

const close = (a, b, eps = 1e-4) => a.length === b.length && a.every((v, k) => Math.abs(v - b[k]) < eps);
const atom = (r, j, f = 0) => [...r.positions[f].slice(j * 3, j * 3 + 3)];

/* ---------- crystal helpers ---------- */
test('cell parameters: a along x, b in the xy plane', () => {
  assert.deepEqual(cellFromParameters(5, 6, 7, 90, 90, 90), [5, 0, 0, 0, 6, 0, 0, 0, 7]);
  const mono = cellFromParameters(5, 6, 7, 90, 100, 90);
  const b = 100 * Math.PI / 180;
  assert.ok(close(mono, [5, 0, 0, 0, 6, 0, 7 * Math.cos(b), 0, 7 * Math.sin(b)], 1e-9));
  const hex = cellFromParameters(3, 3, 5, 90, 90, 120);
  assert.ok(close(hex, [3, 0, 0, -1.5, 3 * Math.sqrt(3) / 2, 0, 0, 0, 5], 1e-9));
  assert.throws(() => cellFromParameters(1, 1, 1, 10, 10, 170), /make no cell/);
});

/* ---------- CIF ---------- */
test('cif: uncertainties, symmetry operations and the forms they are written in', () => {
  assert.equal(cifNumber('5.4310(2)'), 5.431);
  assert.ok(Number.isNaN(cifNumber('?')));
  const op = parseSymop('-x+1/2, y-x, 1/4-z');
  assert.deepEqual(op.R, [[-1, 0, 0], [-1, 1, 0], [0, 0, -1]]);
  assert.deepEqual(op.t, [0.5, 0, 0.25]);
  assert.deepEqual(parseSymop('X+0.5,+Y,Z').t, [0.5, 0, 0]);
  assert.throws(() => parseSymop('x,y'), /cannot be read/);
});

const P1BAR = `# a comment
data_test
_publ_section_title
;
 A title with 'quotes', a # and loop_ inside a text field
;
_journal_name_full 'Don't Panic'
_cell_length_a   10.000(2)
_cell_length_b   10.0
_cell_length_c   10.0
_cell_angle_alpha 90
_cell_angle_beta  90.00(1)
_cell_angle_gamma 90
_symmetry_space_group_name_H-M 'P -1'
loop_
_symmetry_equiv_pos_site_id
_symmetry_equiv_pos_as_xyz
1 'x, y, z'
2 '-x, -y, -z'
loop_
_atom_site_label
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
_atom_site_occupancy
Zn1 0.0 0.0 0.0 1.0     # on the inversion centre: kept once
OW  0.5 0.5
    0.0 1.0             # a row over two lines
O2  0.1 0.2 0.3 0.5(1)  # general position, half occupied
`;

test('cif: the asymmetric unit filled by symmetry, special positions kept once', () => {
  const r = parseCIF(P1BAR);
  assert.equal(r.format, 'CIF');
  assert.equal(r.atoms, 4);
  assert.deepEqual(r.labels, ['Zn1', 'OW', 'O2', 'O2']);
  assert.deepEqual(r.symbols, ['Zn', 'O', 'O', 'O']);
  assert.ok(close(atom(r, 0), [0, 0, 0]));
  assert.ok(close(atom(r, 1), [5, 5, 0]));
  assert.ok(close(atom(r, 2), [1, 2, 3]));
  assert.ok(close(atom(r, 3), [9, 8, 7]));             // -x wrapped into the cell
  assert.deepEqual(r.lattice, [10, 0, 0, 0, 10, 0, 0, 0, 10]);
  assert.match(r.warnings.join(' '), /partly occupied \(O2 0\.5\)/);
});

test('cif: an F-centred cell from its operations, type symbols with charges', () => {
  const ops = ['x,y,z', '-x,-y,-z', 'x,1/2+y,1/2+z', '-x,1/2-y,1/2-z', '1/2+x,y,1/2+z', '1/2-x,-y,1/2-z',
               '1/2+x,1/2+y,z', '1/2-x,1/2-y,-z'];
  const text = `data_NaCl\n_cell_length_a 5.62\n_cell_length_b 5.62\n_cell_length_c 5.62\n` +
    `_cell_angle_alpha 90\n_cell_angle_beta 90\n_cell_angle_gamma 90\n` +
    `loop_\n_space_group_symop_operation_xyz\n${ops.map(o => `'${o}'`).join('\n')}\n` +
    `loop_\n_atom_site_label\n_atom_site_type_symbol\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\n` +
    `Na1 Na1+ 0 0 0\nCl1 Cl1- 0.5 0.5 0.49999\n`;
  const r = parseCIF(text);
  assert.equal(r.atoms, 8);
  assert.deepEqual(r.symbols, ['Na', 'Na', 'Na', 'Na', 'Cl', 'Cl', 'Cl', 'Cl']);
  assert.deepEqual(r.warnings, []);
});

test('cif: no operations listed for a named space group is said; Cartesian sites are read', () => {
  const text = `data_x\n_cell_length_a 4\n_cell_length_b 4\n_cell_length_c 4\n_symmetry_space_group_name_H-M 'F m -3 m'\n` +
    `loop_\n_atom_site_label\n_atom_site_Cartn_x\n_atom_site_Cartn_y\n_atom_site_Cartn_z\nCu 1 2 3\n`;
  const r = parseCIF(text);
  assert.ok(close(atom(r, 0), [1, 2, 3]));
  assert.match(r.warnings[0], /F m -3 m but lists no symmetry operations/);
});

const block = (name, el, x) => `data_${name}\n_cell_length_a 5\n_cell_length_b 5\n_cell_length_c 5\n` +
  `loop_\n_atom_site_label\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\n${el} ${x} 0 0\n`;

test('cif: blocks with the same atoms are frames; otherwise the first alone', () => {
  const text = block('a', 'Si', 0.1) + block('b', 'Si', 0.2) + block('c', 'Si', 0.3);
  const r = parseCIF(text);
  assert.equal(r.frames, 3);
  assert.ok(Math.abs(r.positions[2][0] - 1.5) < 1e-6);
  assert.equal(parseCIF(text, { stride: 2 }).frames, 2);
  /* fed in small chunks */
  const p = createCIFParser();
  for(let k = 0; k < text.length; k += 5) p.push(text.slice(k, k + 5));
  assert.equal(p.end().frames, 3);
  const mixed = parseCIF(block('a', 'Si', 0.1) + block('b', 'Ge', 0.2));
  assert.equal(mixed.frames, 1);
  assert.match(mixed.warnings.join(' '), /only the first is read/);
});

test('cif: an mmCIF file, one frame per model', () => {
  const text = `data_1ABC
loop_
_atom_site.group_PDB
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_alt_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
_atom_site.occupancy
_atom_site.pdbx_PDB_model_num
ATOM 1 N N  . 1.0 2.0 3.0 1.00 1
ATOM 2 C CA . 2.0 2.0 3.0 1.00 1
ATOM 3 N N  . 1.1 2.0 3.0 1.00 2
ATOM 4 C CA . 2.1 2.0 3.0 1.00 2
`;
  const r = parseCIF(text);
  assert.equal(r.format, 'mmCIF');
  assert.equal(r.frames, 2);
  assert.deepEqual(r.symbols, ['N', 'C']);
  assert.ok(close(atom(r, 1, 1), [2.1, 2, 3]));
  assert.equal(r.lattice, null);
});

test('cif: what cannot be read is refused plainly', () => {
  assert.throws(() => parseCIF('data_x\n_cell_length_a 5\n'), /No atom positions/);
  assert.throws(() => parseCIF('data_x\n_title\n;\nnever closed\n'), /text field/);
  assert.throws(() => parseCIF('data_x\nloop_\n_atom_site_label\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\nO 0 0 0\n'),
                /no cell/);
});

/* ---------- Quantum ESPRESSO input ---------- */
test('pw.x input: an fcc lattice (ibrav = 2) and positions in alat', () => {
  const text = ` &control
    calculation = 'scf' ! a comment, with a / in it
 /
 &system
    ibrav= 2, celldm(1) =10.20, nat=  2, ntyp= 1,
    ecutwfc =18.0D0
 /
 &electrons
 /
ATOMIC_SPECIES
 Si  28.086  Si.pz-vbc.UPF
ATOMIC_POSITIONS alat
 Si 0.00 0.00 0.00
 Si 0.25 0.25 0.25
K_POINTS automatic
 4 4 4 1 1 1
`;
  const r = readEspressoInput(text);
  const a = 10.2 * BOHR;
  assert.deepEqual(r.symbols, ['Si', 'Si']);
  assert.ok(close(r.lattice, [-a / 2, 0, a / 2, 0, a / 2, a / 2, -a / 2, a / 2, 0], 1e-9));
  assert.ok(close(atom(r, 1), [a / 4, a / 4, a / 4]));
});

test('pw.x input: ibrav = 0, crystal coordinates, species labels as elements', () => {
  const text = `&CONTROL
/
&SYSTEM
  ibrav = 0, nat = 2, ntyp = 2
/
ATOMIC_SPECIES
Fe1  55.845  Fe.pbe-spn-rrkjus_psl.0.2.1.UPF
O_h  15.999  O.pbe-n-kjpaw_psl.0.1.UPF
CELL_PARAMETERS {angstrom}
  4.0 0.0 0.0
  0.0 4.0 0.0
  0.0 0.0 6.0d0
ATOMIC_POSITIONS {crystal}
Fe1  0.0  0.0  0.0
O_h  0.5  0.5  1/3  0 0 1
`;
  const r = readEspressoInput(text);
  assert.deepEqual(r.symbols, ['Fe', 'O']);
  assert.deepEqual(r.labels, ['Fe1', 'O_h']);
  assert.ok(close(atom(r, 1), [2, 2, 2]));
  assert.deepEqual(r.lattice, [4, 0, 0, 0, 4, 0, 0, 0, 6]);
});

test('pw.x input: a hexagonal cell from A and C; unknown ibrav refused by name', () => {
  const hex = n => `&system\n ibrav = ${n}, A = 3.0, C = 5.0, nat = 1, ntyp = 1\n/\nATOMIC_SPECIES\nZn 65.38 Zn.UPF\n` +
                   `ATOMIC_POSITIONS angstrom\nZn 0 0 0\n`;
  assert.ok(close(readEspressoInput(hex(4)).lattice, [3, 0, 0, -1.5, 3 * Math.sqrt(3) / 2, 0, 0, 0, 5], 1e-9));
  assert.throws(() => readEspressoInput(hex(99)), /ibrav = 99/);
});

test('species: the label first, then the pseudopotential, then the mass', () => {
  assert.equal(speciesElement('Fe1', 'Fe.pbe.UPF', '55.8').symbol, 'Fe');
  assert.equal(speciesElement('X1', 'cu_pbe_v1.2.uspp.F.UPF', '63.5').symbol, 'Cu');
  assert.equal(speciesElement('X1', undefined, '15.999').symbol, 'O');
});

/* ---------- Quantum ESPRESSO output ---------- */
const PWO = `
     Program PWSCF v.7.2 starts on  3Jun2023 at 10:22: 4

     bravais-lattice index     =            1
     lattice parameter (alat)  =      10.0000  a.u.
     number of atoms/cell      =            2

     celldm(1)=  10.000000  celldm(2)=   0.000000  celldm(3)=   0.000000

     crystal axes: (cart. coord. in units of alat)
               a(1) = (   1.000000   0.000000   0.000000 )
               a(2) = (   0.000000   1.000000   0.000000 )
               a(3) = (   0.000000   0.000000   1.000000 )

     atomic species   valence    mass     pseudopotential
        C              4.00    12.01000     C ( 1.00)
        O1             6.00    15.99900     O ( 1.00)

     site n.     atom                  positions (alat units)
         1           C   tau(   1) = (   0.0000000   0.0000000   0.0000000  )
         2           O1  tau(   2) = (   0.1000000   0.0000000   0.0000000  )

!    total energy              =     -43.10 Ry

ATOMIC_POSITIONS (bohr)
C             0.0000000000        0.0000000000        0.0000000000
O1            1.1000000000        0.0000000000        0.0000000000

!    total energy              =     -43.20 Ry

CELL_PARAMETERS (alat= 10.00000000)
   1.100000000   0.000000000   0.000000000
   0.000000000   1.000000000   0.000000000
   0.000000000   0.000000000   1.000000000

ATOMIC_POSITIONS (crystal)
C             0.0000000000        0.0000000000        0.0000000000
O1            0.1000000000        0.0000000000        0.0000000000

Begin final coordinates
CELL_PARAMETERS (alat= 10.00000000)
   1.100000000   0.000000000   0.000000000
   0.000000000   1.000000000   0.000000000
   0.000000000   0.000000000   1.000000000

ATOMIC_POSITIONS (crystal)
C             0.0000000000        0.0000000000        0.0000000000
O1            0.1000000000        0.0000000000        0.0000000000
End final coordinates
`;

test('pw.x output: the start and every step, final coordinates not counted twice', () => {
  const r = parseEspressoOutput(PWO);
  assert.equal(r.format, 'Quantum ESPRESSO output');
  assert.equal(r.frames, 3);
  assert.deepEqual(r.symbols, ['C', 'O']);
  assert.ok(Math.abs(r.positions[0][3] - 10 * BOHR * 0.1) < 1e-6);
  assert.ok(Math.abs(r.positions[1][3] - 1.1 * BOHR) < 1e-6);
  assert.ok(Math.abs(r.positions[2][3] - 11 * BOHR * 0.1) < 1e-6);    // crystal, in the cell of its step
  assert.ok(Math.abs(r.lattice[0] - 11 * BOHR) < 1e-6);                // the cell of the last kept frame
  assert.match(r.warnings.join(' '), /cell changes/);
});

test('pw.x output: chunks, range and stride; other programs refused', () => {
  const p = createEspressoOutputParser({ stride: 2 });
  for(let k = 0; k < PWO.length; k += 11) p.push(PWO.slice(k, k + 11));
  const r = p.end();
  assert.equal(r.frames, 2);
  assert.equal(r.totalFrames, 3);
  assert.equal(parseEspressoOutput(PWO, { first: 1, last: 1 }).frames, 1);
  assert.throws(() => parseEspressoOutput('     Program CP v.7.2 starts\n'), /only pw\.x/);
  const changed = PWO.replace(/^C( +0\.0+ +0\.0+ +0\.0+)$/m, 'N$1');
  assert.throws(() => parseEspressoOutput(changed), /same atoms/);
});

/* ---------- WIEN2k ---------- */
const NACL = `NaCl
F   LATTICE,NONEQUIV.ATOMS:  2 225 Fm-3m
MODE OF CALC=RELA unit=bohr
 10.620261 10.620261 10.620261 90.000000 90.000000 90.000000
ATOM   1: X=0.00000000 Y=0.00000000 Z=0.00000000
          MULT= 1          ISPLIT= 2
Na1        NPT=  781  R0=.000100000 RMT=   2.50000   Z:  11.
LOCAL ROT MATRIX:    1.0000000 0.0000000 0.0000000
                     0.0000000 1.0000000 0.0000000
                     0.0000000 0.0000000 1.0000000
ATOM   2: X=0.50000000 Y=0.00000000 Z=0.00000000
          MULT= 1          ISPLIT= 2
Cl1        NPT=  781  R0=.000100000 RMT=   2.50000   Z:  17.
LOCAL ROT MATRIX:    1.0000000 0.0000000 0.0000000
                     0.0000000 1.0000000 0.0000000
                     0.0000000 0.0000000 1.0000000
  0      NUMBER OF SYMMETRY OPERATIONS
`;

test('wien2k: an F lattice gets its centring copies; bohr become Å', () => {
  const r = readStruct(NACL);
  const a = 10.620261 * BOHR;
  assert.equal(r.atoms, 8);
  assert.deepEqual(r.symbols, ['Na', 'Na', 'Na', 'Na', 'Cl', 'Cl', 'Cl', 'Cl']);
  assert.ok(close(atom(r, 1), [0, a / 2, a / 2]));
  assert.ok(close(atom(r, 4), [a / 2, 0, 0]));
  assert.ok(close(r.lattice, [a, 0, 0, 0, a, 0, 0, 0, a], 1e-9));
});

test('wien2k: an R lattice, positions in rhombohedral axes, shown in the hexagonal cell', () => {
  const text = `Bi
R   LATTICE,NONEQUIV.ATOMS:  1 166 R-3m
MODE OF CALC=RELA unit=bohr
  7.829135  7.829135 54.114197 90.000000 90.000000120.000000
ATOM  -1: X=0.25000000 Y=0.25000000 Z=0.25000000
          MULT= 1          ISPLIT= 4
Bi1        NPT=  781  R0=.000005000 RMT= 2.50000     Z:  83.
LOCAL ROT MATRIX:    1.0000000 0.0000000 0.0000000
                     0.0000000 1.0000000 0.0000000
                     0.0000000 0.0000000 1.0000000
   0      NUMBER OF SYMMETRY OPERATIONS
`;
  const r = readStruct(text);
  const a = 7.829135 * BOHR, c = 54.114197 * BOHR;
  assert.equal(r.atoms, 3);
  assert.ok(close(r.lattice, [a, 0, 0, -a / 2, a * Math.sqrt(3) / 2, 0, 0, 0, c], 1e-9));
  /* hexagonal fractions (0, 0, 1/4), (2/3, 1/3, 7/12), (1/3, 2/3, 11/12) */
  const hex = (f0, f1, f2) => [f0 * a - f1 * a / 2, f1 * a * Math.sqrt(3) / 2, f2 * c];
  assert.ok(close(atom(r, 0), hex(0, 0, 0.25)));
  assert.ok(close(atom(r, 1), hex(2 / 3, 1 / 3, 7 / 12)));
  assert.ok(close(atom(r, 2), hex(1 / 3, 2 / 3, 11 / 12)));
});

test('wien2k: the atom count run together with the space group; MULT positions', () => {
  const text = `TiO2
P   LATTICE,NONEQUIV.ATOMS:  1136_P42/mnm
MODE OF CALC=RELA unit=bohr
  8.682000  8.682000  5.592000 90.000000 90.000000 90.000000
ATOM  -1: X=0.00000000 Y=0.00000000 Z=0.00000000
          MULT= 2          ISPLIT= 8
      -1: X=0.50000000 Y=0.50000000 Z=0.50000000
Ti1        NPT=  781  R0=0.00005000 RMT=    1.9400   Z: 22.0
LOCAL ROT MATRIX:    0.0000000 0.7071068 0.7071068
                     0.0000000-0.7071068 0.7071068
                     1.0000000 0.0000000 0.0000000
`;
  const r = readStruct(text);
  assert.equal(r.atoms, 2);
  assert.deepEqual(r.symbols, ['Ti', 'Ti']);
  assert.deepEqual(r.warnings, []);
  assert.throws(() => readStruct('x\nQ   LATTICE,NONEQUIV.ATOMS:  1\nMODE\n 1 1 1 90 90 90\n'), /lattice type "Q"/);
});

/* ---------- which reader ---------- */
test('the file name decides whenever it names a format', () => {
  const lammps = 'ITEM: TIMESTEP\n0\n';
  assert.equal(detectFormat('POSCAR', lammps), 'xdatcar');          // before: the ITEM: line won
  assert.equal(detectFormat('run.xyz', lammps), 'xyz');
  assert.equal(detectFormat('quartz.cif', lammps), 'cif');
  assert.equal(detectFormat('case.struct', ''), 'wien2k');
  assert.equal(detectFormat('scf.pwi', ''), 'espresso-in');
  assert.equal(detectFormat('relax.pwo', ''), 'espresso-out');
  assert.equal(detectFormat('traj.lammpstrj', '3\nx\n'), 'lammps');
  assert.equal(detectFormat('dump.water', ''), 'lammps');
  assert.equal(detectFormat('folder/1ABC.mmcif', ''), 'cif');
});

test('a generic name: the first lines decide', () => {
  assert.equal(detectFormat('anything', 'ITEM: TIMESTEP\n0\n'), 'lammps');
  assert.equal(detectFormat('relax.out', '\n     Program PWSCF v.7.2 starts on\n'), 'espresso-out');
  assert.equal(detectFormat('run.log', '\n     Program PWSCF v.6.8 starts on\n'), 'espresso-out');
  assert.equal(detectFormat('scf.in', '! Si\n &CONTROL\n  calculation="scf"\n /\n'), 'espresso-in');
  assert.equal(detectFormat('structure.txt', 'data_x\n_cell_length_a 5\n'), 'cif');
  assert.equal(detectFormat('case', NACL), 'wien2k');
  assert.equal(detectFormat('frames.out', '3\nwater\nO 0 0 0\n'), 'xyz');
  assert.equal(detectFormat('upload.dat', 'title\n1\n4 0 0\n0 4 0\n0 0 4\nZn\n1\nDirect\n0 0 0\n'), 'xdatcar');
  for(const f of ['cif', 'espresso-in', 'espresso-out', 'wien2k']) assert.ok(FORMAT_NAMES[f]);
});

/* ---------- the example files, through the importer's path ---------- */
test('the CIF examples read as the importer reads them', () => {
  const dir = new URL('../examples/', import.meta.url);
  const want = { 'cod_1000041_NaCl.cif': { Na: 4, Cl: 4 }, 'cod_1000061_bayerite.cif': { Al: 4, O: 12, H: 12 } };
  const files = readdirSync(dir).filter(f => f.endsWith('.cif'));
  assert.deepEqual(files.sort(), Object.keys(want).sort());
  for(const f of files){
    const text = readFileSync(new URL(f, dir), 'utf8');
    const format = detectFormat(f, text.slice(0, 4096));
    assert.equal(format, 'cif');
    const p = createParser(format, {});
    for(let k = 0; k < text.length; k += 4096) p.push(text.slice(k, k + 4096));
    const r = p.end();
    const counts = {};
    for(const s of r.symbols) counts[s] = (counts[s] || 0) + 1;
    assert.deepEqual(counts, want[f], f);
    assert.deepEqual(r.warnings, [], f);
  }
  /* rock salt: every Na has six Cl neighbours at a/2 = 2.81 Å */
  const nacl = parseCIF(readFileSync(new URL('cod_1000041_NaCl.cif', dir), 'utf8'));
  const a = 5.62, pos = j => atom(nacl, j);
  for(let i = 0; i < 4; i++){
    let near = 0;
    for(let j = 4; j < 8; j++) for(let x = -1; x <= 1; x++) for(let y = -1; y <= 1; y++) for(let z = -1; z <= 1; z++){
      const [p, q] = [pos(i), pos(j)];
      if(Math.abs(Math.hypot(q[0] + x * a - p[0], q[1] + y * a - p[1], q[2] + z * a - p[2]) - a / 2) < 1e-4) near++;
    }
    assert.equal(near, 6);
  }
});
