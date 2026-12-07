/* Small pieces of crystallography shared by the CIF, Quantum ESPRESSO and WIEN2k readers:
   a cell from its six parameters, fractional to Cartesian coordinates, and the
   duplicates that symmetry or centring produce at special positions. */

export const BOHR = 0.529177210903;            // Å, CODATA 2018, as ASE and pw.x use it

const rad = d => d * Math.PI / 180;

/* cos of an angle in degrees, exactly 0 at 90° so right angles stay right */
const cosd = d => Math.abs(d - 90) < 1e-10 ? 0 : Math.cos(rad(d));

/* a, b, c in Å and α, β, γ in degrees -> nine numbers (a, b, c as rows) in the usual
   setting: a along x, b in the xy plane, c completing a right-handed cell */
export function cellFromParameters(a, b, c, alpha, beta, gamma){
  const ca = cosd(alpha), cb = cosd(beta), cg = cosd(gamma);
  const sg = Math.abs(gamma - 90) < 1e-10 ? 1 : Math.sin(rad(gamma));
  const cy = (ca - cb * cg) / sg;
  const cz2 = 1 - cb * cb - cy * cy;
  if(!(a > 0 && b > 0 && c > 0) || !(cz2 > 0))
    throw new Error(`the cell parameters ${[a, b, c, alpha, beta, gamma].map(v => +v.toFixed(4)).join(', ')} make no cell`);
  return [a, 0, 0,  b * cg, b * sg, 0,  c * cb, c * cy, c * Math.sqrt(cz2)];
}

/* fractional (f0, f1, f2) -> Cartesian, for a cell of nine numbers */
export const toCartesian = (cell, f0, f1, f2) =>
  [0, 1, 2].map(a => f0 * cell[a] + f1 * cell[3 + a] + f2 * cell[6 + a]);

/* the inverse of toCartesian, for coordinates given in Å */
export function toFractional(cell, x, y, z){
  const [a, b, c] = [cell.slice(0, 3), cell.slice(3, 6), cell.slice(6, 9)];
  const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const bc = cross(b, c), ca = cross(c, a), ab = cross(a, b), vol = dot(a, bc);
  const r = [x, y, z];
  return [dot(r, bc) / vol, dot(r, ca) / vol, dot(r, ab) / vol];
}

/* into [0, 1); a value a hair below 1 is 0, so 0.99999999 and 0 are one site */
export function wrap(f){
  let v = f - Math.floor(f);
  if(v > 1 - 1e-8) v = 0;
  return v;
}

/* Distance in Å between two fractional points, counting periodic images. Only used
   for points that are nearly the same, where rounding each difference to the nearest
   whole cell is exact even for a skewed cell. */
export function imageDistance(cell, p, q){
  const d = [0, 1, 2].map(k => { const x = p[k] - q[k]; return x - Math.round(x); });
  const [x, y, z] = toCartesian(cell, d[0], d[1], d[2]);
  return Math.hypot(x, y, z);
}

/* Sites closer than this (Å) are one atom. Coordinates in published files are given
   to three or four decimals, so a site produced by two symmetry operations can differ
   by a few thousandths of an Å; distinct atoms are never closer than about 0.5 Å. */
export const SAME_SITE = 0.02;

/* the fractional points that are new, given those already kept (all wrapped) */
export function addUnique(cell, kept, points, tol = SAME_SITE){
  const added = [];
  for(const p of points)
    if(!kept.some(q => imageDistance(cell, p, q) < tol) && !added.some(q => imageDistance(cell, p, q) < tol))
      added.push(p);
  return added;
}
