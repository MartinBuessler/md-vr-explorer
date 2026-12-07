/* Positions -> the int16 buffer the viewer plays.

   Same steps as tools/export_trajectory.py: turn the simulation's axes into the
   viewer's Y-up frame, centre the structure and stand it on y = 0, then store each
   axis as an int16 across its own range. lo and span undo it:
       value = (q + 32767) / 65534 * span + lo                                       */

import { HUB } from '../hub-config.js';

/* the hub's default limit on one trajectory buffer (hub-config.js); a member may have more */
export const MAX_BUFFER_BYTES = HUB.maxBufferMB * 1e6;

/* which source axis feeds each viewer axis, and its sign. Both are proper rotations,
   so a structure is never mirrored. */
const AXES = {
  z: { src: [0, 2, 1], sign: [1, 1, -1] },     // simulation Z is up (the usual case)
  y: { src: [0, 1, 2], sign: [1, 1, 1] }       // simulation Y is up
};

/* frames: one Float32Array of atoms*3 per frame. Returns {lo, span, centre, data};
   centre is what was subtracted, per viewer axis, for cellToViewer. */
export function quantise(frames, atoms, up = 'z'){
  const { src, sign } = AXES[up] || AXES.z;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for(const f of frames)
    for(let k = 0; k < atoms * 3; k++){
      const a = k % 3, v = f[k];
      if(v < min[a]) min[a] = v;
      if(v > max[a]) max[a] = v;
    }

  /* viewer axis a = sign * (source - centre); the up axis is anchored at its minimum */
  const centre = [], lo = [], span = [];
  for(let a = 0; a < 3; a++){
    const s = src[a];
    centre[a] = a === 1 ? min[s] : (min[s] + max[s]) / 2;
    const p = sign[a] * (min[s] - centre[a]), q = sign[a] * (max[s] - centre[a]);
    lo[a] = Math.min(p, q);
    span[a] = Math.abs(q - p) || 1;
  }

  const data = new Int16Array(frames.length * atoms * 3);
  let o = 0;
  for(const f of frames)
    for(let i = 0; i < atoms; i++)
      for(let a = 0; a < 3; a++){
        const v = sign[a] * (f[i * 3 + src[a]] - centre[a]);
        const t = Math.round((v - lo[a]) / span[a] * 65534 - 32767);
        data[o++] = Math.max(-32767, Math.min(32767, t));
      }
  return { lo, span, centre, data };
}

/* A simulation cell (lattice: vectors a, b, c as nine numbers; origin: its corner) in
   the viewer's frame, moved exactly as quantise moved the atoms. */
export function cellToViewer(lattice, origin, up, centre){
  const { src, sign } = AXES[up] || AXES.z;
  const r = x => Math.round(x * 1e4) / 1e4;
  const turn = v => [0, 1, 2].map(a => r(sign[a] * v[src[a]]));
  return {
    origin: [0, 1, 2].map(a => r(sign[a] * ((origin || [0, 0, 0])[src[a]] - centre[a]))),
    vectors: [0, 1, 2].map(k => turn(lattice.slice(k * 3, k * 3 + 3)))
  };
}

export function dequantise(q, lo, span, axis){
  return (q + 32767) / 65534 * span[axis] + lo[axis];
}

/* the smallest stride that brings a trajectory of `frames` kept frames under the limit */
export function suggestStride(frames, atoms, stride = 1, limit = MAX_BUFFER_BYTES){
  let k = Math.max(1, Math.ceil(frames * atoms * 6 / limit));
  while(Math.ceil(frames / k) * atoms * 6 > limit) k++;
  return stride * k;
}
