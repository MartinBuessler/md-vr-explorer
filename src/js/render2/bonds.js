/* Bonds and burial from positions, with a uniform grid so the cost grows with the
   number of atoms rather than its square.

   Two atoms are bonded when they are closer than 1.2 x the sum of their covalent
   radii: 1.26 A for O-H, so a hydrogen bond at 1.8 A is not drawn, and a bond that
   breaks in a reactive trajectory disappears. Bonds to or between metals are left
   out unless asked for, since a slab drawn as a lattice of sticks hides the chemistry
   on top of it. Burial is the number of heavy atoms within 5 A, mapped to an
   openness factor the shaders use as cheap ambient occlusion. */
import { elementStyle } from '../lib/elements.js';

const NONMETALS = new Set('H He B C N O F Ne Si P S Cl Ar As Se Br Kr Te I Xe'.split(' '));
export const isMetal = symbol => !NONMETALS.has(symbol);

const BOND_FACTOR = 1.2;
const AO_RANGE = 5.0;

/* per-system constants: covalent radius and metal flag for every atom */
export function bondTable(symbols){
  return {
    cov: Float32Array.from(symbols, s => elementStyle(s).radius),
    metal: Uint8Array.from(symbols, s => isMetal(s) ? 1 : 0),
    heavy: Uint8Array.from(symbols, s => s === 'H' ? 0 : 1)
  };
}

/* pos: Float32Array of n*3 (one system, in A). Fills `out.pairs` (Uint32Array of i,j)
   and `out.open` (Float32Array, 1 = exposed). Reuses the buffers in `out`. */
export function findBonds(pos, n, table, { metalBonds = false } = {}, out = {}){
  const cell = AO_RANGE;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for(let i = 0; i < n; i++){
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if(x < minX) minX = x; if(x > maxX) maxX = x;
    if(y < minY) minY = y; if(y > maxY) maxY = y;
    if(z < minZ) minZ = z; if(z > maxZ) maxZ = z;
  }
  const nx = Math.floor((maxX - minX) / cell) + 1, ny = Math.floor((maxY - minY) / cell) + 1;
  const nz = Math.floor((maxZ - minZ) / cell) + 1;
  const head = new Int32Array(nx * ny * nz).fill(-1);
  const next = out.next && out.next.length >= n ? out.next : (out.next = new Int32Array(n));
  const cx = new Int32Array(n), cy = new Int32Array(n), cz = new Int32Array(n);
  for(let i = 0; i < n; i++){
    cx[i] = Math.floor((pos[i * 3] - minX) / cell);
    cy[i] = Math.floor((pos[i * 3 + 1] - minY) / cell);
    cz[i] = Math.floor((pos[i * 3 + 2] - minZ) / cell);
    const k = cx[i] + nx * (cy[i] + ny * cz[i]);
    next[i] = head[k];
    head[k] = i;
  }
  const cellOf = (x, y, z) => x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz ? -1 : head[x + nx * (y + ny * z)];
  const pairs = [];
  const count = out.count && out.count.length >= n ? out.count : (out.count = new Uint16Array(n));
  count.fill(0, 0, n);
  const r2ao = AO_RANGE * AO_RANGE;
  const { cov, metal, heavy } = table;
  for(let i = 0; i < n; i++){
    const xi = pos[i * 3], yi = pos[i * 3 + 1], zi = pos[i * 3 + 2];
    for(let dx = -1; dx <= 1; dx++) for(let dy = -1; dy <= 1; dy++) for(let dz = -1; dz <= 1; dz++){
      let j = cellOf(cx[i] + dx, cy[i] + dy, cz[i] + dz);
      while(j >= 0){
        if(j > i){
          const ex = pos[j * 3] - xi, ey = pos[j * 3 + 1] - yi, ez = pos[j * 3 + 2] - zi;
          const d2 = ex * ex + ey * ey + ez * ez;
          if(d2 < r2ao){
            if(heavy[j]) count[i]++;
            if(heavy[i]) count[j]++;
            const cut = BOND_FACTOR * (cov[i] + cov[j]);
            if(d2 < cut * cut && d2 > 0.16 && (metalBonds || !(metal[i] || metal[j]))) pairs.push(i, j);
          }
        }
        j = next[j];
      }
    }
  }
  out.pairs = Uint32Array.from(pairs);
  const open = out.open && out.open.length >= n ? out.open : (out.open = new Float32Array(n));
  for(let i = 0; i < n; i++){
    const c = count[i];                                    // ~10 at a surface, 40+ deep inside
    open[i] = 1.0 - 0.7 * Math.min(1, Math.max(0, (c - 8) / 40));
  }
  return out;
}
