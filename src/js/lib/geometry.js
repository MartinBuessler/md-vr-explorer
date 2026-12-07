/* Geometry the representations need, from atom positions alone: bonds, hydrogen
   bonds, coordination shells for polyhedra, and the smooth density a surface is cut
   from. Plain arrays in, plain arrays out, so it runs (and is tested) without a GPU.

   A uniform grid keeps every search proportional to the number of atoms rather than
   its square. Positions are in Å; `idx` arrays name the atoms taking part. */
import { elementStyle } from './elements.js';

const BOND_NONMETALS = new Set("H He B C N O F Ne Si P S Cl Ar As Se Br Kr Te I Xe".split(" "));
export const isMetalSymbol = s => !BOND_NONMETALS.has(s);

/* buckets the atoms of `idx` into cubes of side `cell`; near(i, fn) visits the atoms
   of the 27 cubes around atom i */
export function grid(pos, idx, cell){
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for(const i of idx) for(let a = 0; a < 3; a++){
    const v = pos[i * 3 + a];
    if(v < lo[a]) lo[a] = v;
    if(v > hi[a]) hi[a] = v;
  }
  if(!idx.length) lo = hi = [0, 0, 0];
  const n = [0, 1, 2].map(a => Math.floor((hi[a] - lo[a]) / cell) + 1);
  const cellOf = (x, y, z) => x + n[0] * (y + n[1] * z);
  const head = new Map();
  const at = i => [0, 1, 2].map(a => Math.floor((pos[i * 3 + a] - lo[a]) / cell));
  for(const i of idx){
    const [x, y, z] = at(i), k = cellOf(x, y, z);
    let list = head.get(k);
    if(!list) head.set(k, list = []);
    list.push(i);
  }
  return {
    /* every atom of the grid near a point, as fn(j) */
    around(px, py, pz, fn){
      const x0 = Math.floor((px - lo[0]) / cell), y0 = Math.floor((py - lo[1]) / cell), z0 = Math.floor((pz - lo[2]) / cell);
      for(let dz = -1; dz <= 1; dz++) for(let dy = -1; dy <= 1; dy++) for(let dx = -1; dx <= 1; dx++){
        const x = x0 + dx, y = y0 + dy, z = z0 + dz;
        if(x < 0 || y < 0 || z < 0 || x >= n[0] || y >= n[1] || z >= n[2]) continue;
        const list = head.get(cellOf(x, y, z));
        if(list) for(const j of list) fn(j);
      }
    },
    near(i, fn){ this.around(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], fn); }
  };
}

const d2 = (pos, i, j) => {
  const x = pos[j * 3] - pos[i * 3], y = pos[j * 3 + 1] - pos[i * 3 + 1], z = pos[j * 3 + 2] - pos[i * 3 + 2];
  return x * x + y * y + z * z;
};

/* Covalent bonds among the atoms of `idx`: closer than `factor` x the sum of the
   covalent radii. `metals` says what happens to metal atoms: false leaves them out,
   since a slab drawn as a lattice of sticks hides what happens on it; 'ligand' bonds
   them to non-metals only (Fe-O, not Fe-Fe); true bonds them all, two different metals
   by the same rule, factor x (r_A + r_B). Returns [i, j, ...]. */
export function findBonds(pos, symbols, idx, { factor = 1.2, metals = false } = {}){
  const cov = new Map(), metal = new Map();
  for(const s of new Set(idx.map(i => symbols[i]))){ cov.set(s, elementStyle(s).radius); metal.set(s, isMetalSymbol(s)); }
  const maxCov = Math.max(0.3, ...cov.values());
  const g = grid(pos, idx, factor * 2 * maxCov);
  const member = new Set(idx), out = [];
  for(const i of idx){
    const si = symbols[i];
    if(!metals && metal.get(si)) continue;
    g.near(i, j => {
      if(j <= i || !member.has(j)) return;
      const sj = symbols[j];
      if(!metals && metal.get(sj)) return;
      if(metals === 'ligand' && metal.get(si) && metal.get(sj)) return;
      const cut = factor * (cov.get(si) + cov.get(sj)), r2 = d2(pos, i, j);
      if(r2 > 0.16 && r2 < cut * cut) out.push(i, j);
    });
  }
  return out;
}

/* Hydrogen bonds D-H...A with D and A among `elements` (N, O, F unless the scene says
   otherwise): H...A shorter than `maxHA` and the angle at H wider than `minAngle`
   degrees. `bonds` are the covalent bonds, which say which donor each hydrogen sits
   on. Returns [h, a, h, a, ...]. */
export function findHBonds(pos, symbols, idx, bonds, { maxHA = 2.5, minAngle = 120, elements = ['N', 'O', 'F'] } = {}){
  const polarSet = new Set(elements), polar = s => polarSet.has(s);
  const donorOf = new Map();
  for(let k = 0; k < bonds.length; k += 2){
    const [a, b] = [bonds[k], bonds[k + 1]];
    if(symbols[a] === 'H' && polar(symbols[b])) donorOf.set(a, b);
    if(symbols[b] === 'H' && polar(symbols[a])) donorOf.set(b, a);
  }
  const acceptors = idx.filter(i => polar(symbols[i]));
  const g = grid(pos, acceptors, maxHA);
  const cosMax = Math.cos(minAngle * Math.PI / 180), out = [];
  for(const [h, d] of donorOf){
    g.near(h, a => {
      if(a === d || d2(pos, h, a) > maxHA * maxHA) return;
      const ux = pos[d * 3] - pos[h * 3], uy = pos[d * 3 + 1] - pos[h * 3 + 1], uz = pos[d * 3 + 2] - pos[h * 3 + 2];
      const vx = pos[a * 3] - pos[h * 3], vy = pos[a * 3 + 1] - pos[h * 3 + 1], vz = pos[a * 3 + 2] - pos[h * 3 + 2];
      const cos = (ux * vx + uy * vy + uz * vz) / Math.sqrt((ux * ux + uy * uy + uz * uz) * (vx * vx + vy * vy + vz * vz));
      if(cos < cosMax) out.push(h, a);
    });
  }
  return out;
}

/* For each centre atom, the ligand atoms closer than `cutoff`, as VESTA draws
   coordination polyhedra. Centres with fewer than `min` ligands get none.
   Returns [{centre, ligands:[...]}]. */
export function coordination(pos, centres, ligands, cutoff, min = 4){
  const g = grid(pos, ligands, cutoff), out = [];
  for(const c of centres){
    const near = [];
    g.near(c, j => { if(j !== c && d2(pos, c, j) < cutoff * cutoff) near.push(j); });
    if(near.length >= min) out.push({ centre: c, ligands: near });
  }
  return out;
}

/* A sensible default cutoff for polyhedra: `factor` (1.3) x the sum of the covalent radii. */
export const polyhedronCutoff = (centre, ligand, factor = 1.3) => factor * (elementStyle(centre).radius + elementStyle(ligand).radius);

/* The smooth density a surface is cut from, as VMD's QuickSurf does: a Gaussian on
   every atom, as wide as `smooth` x its radius, summed on a res^3 grid spanning
   lo..hi. Every grid point also gets the density-weighted colour of the atoms around
   it, so the surface is tinted by what lies under it.
   Returns {field, palette} (Float32Arrays; palette has three values per point). */
export function density(pos, idx, radius, color, lo, hi, res, smooth = 1.0, out = {}){
  const n3 = res * res * res;
  const field = out.field && out.field.length === n3 ? out.field.fill(0) : (out.field = new Float32Array(n3));
  const palette = out.palette && out.palette.length === n3 * 3 ? out.palette.fill(0) : (out.palette = new Float32Array(n3 * 3));
  const step = [0, 1, 2].map(a => (hi[a] - lo[a]) / (res - 1));
  for(const i of idx){
    const s = Math.max(0.2, radius[i] * smooth), inv = 1 / (2 * s * s), reach = 2.6 * s;
    const p = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    const from = [0, 1, 2].map(a => Math.max(0, Math.ceil((p[a] - reach - lo[a]) / step[a])));
    const to = [0, 1, 2].map(a => Math.min(res - 1, Math.floor((p[a] + reach - lo[a]) / step[a])));
    const r = color[i * 3], gr = color[i * 3 + 1], b = color[i * 3 + 2];
    for(let z = from[2]; z <= to[2]; z++){
      const dz = lo[2] + z * step[2] - p[2];
      for(let y = from[1]; y <= to[1]; y++){
        const dy = lo[1] + y * step[1] - p[1], dzy = dz * dz + dy * dy;
        const row = res * (y + res * z);
        for(let x = from[0]; x <= to[0]; x++){
          const dx = lo[0] + x * step[0] - p[0];
          const w = Math.exp(-(dzy + dx * dx) * inv);
          if(w < 1e-3) continue;
          const k = row + x;
          field[k] += w;
          palette[k * 3] += w * r; palette[k * 3 + 1] += w * gr; palette[k * 3 + 2] += w * b;
        }
      }
    }
  }
  for(let k = 0; k < n3; k++){
    const w = field[k];
    if(w > 1e-6){ palette[k * 3] /= w; palette[k * 3 + 1] /= w; palette[k * 3 + 2] /= w; }
  }
  return out;
}
