/* Representations beyond plain spheres: bonds (ball-and-stick, licorice), hydrogen
   bonds, coordination polyhedra and smooth surfaces. The viewer hands over, per
   trajectory, a group to draw into, the atoms' current positions and how each atom
   is to be drawn; this module turns that into meshes.

   What depends on the topology (which atoms are bonded, which oxygens surround a
   silicon, the density of the water) is worked out again whenever a trajectory
   reaches a new saved frame. What only depends on positions (where a bond is drawn)
   follows the smooth interpolation every frame.

   The thresholds (bond factor, metal-metal bonds, hydrogen-bond criteria, polyhedron
   factor) are the scene's geometry settings, lib/scene.js geometrySettings(). */
import * as THREE from 'three';
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';
import { ConvexHull } from 'three/addons/math/ConvexHull.js';
import { findBonds, findHBonds, coordination, polyhedronCutoff, density, isMetalSymbol } from './lib/geometry.js';
import { GEOMETRY_DEFAULTS } from './lib/scene.js';
import { elementStyle } from './lib/elements.js';

export const REPR_CODE = { spheres: 0, ballstick: 1, licorice: 2, surface: 3, polyhedra: 4 };
const BOND_RADIUS = { 1: 0.11, 2: 0.2 };                 // Å, for ball-and-stick and licorice
export const SPHERE_SCALE = { 0: 1, 1: 0.42, 4: 0.35 };    // ball-and-stick shrinks the balls; a polyhedron's centre too
export const LICORICE_RADIUS = 0.2;
const DETAIL = { coarse: 40, normal: 64, fine: 96 };
const MAX_BOND_STRETCH = 3.6;                              // Å: a bond torn across a periodic boundary is not drawn

/* Glass after VMD's BlownGlass and EdgyGlass: nearly clear where the surface faces
   the viewer, dense where it turns away, so the outline reads and the inside shows. */
function glassMaterial(opacity){
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true, depthWrite: false,
                                             side: THREE.DoubleSide, roughness: 0.18, metalness: 0, envMapIntensity: 0.9 });
  m.userData.core = opacity;
  m.onBeforeCompile = shader => {
    shader.uniforms.uCore = { value: opacity };
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'uniform float uCore;\nvoid main() {')
      .replace('#include <dithering_fragment>', `#include <dithering_fragment>
        vec3 toEye = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(vViewPosition);
        float rim = pow(1.0 - abs(dot(normalize(normal), toEye)), 2.2);
        gl_FragColor.a = clamp(mix(uCore, 1.0, rim) , 0.0, 1.0);`);
  };
  m.customProgramCacheKey = () => 'glass' + opacity;
  return m;
}

/* one per trajectory */
export function createReps(group, sys, geo = GEOMETRY_DEFAULTS){
  /* sys: {NA, symbols, P (current positions), look: per atom {code, color (linear RGB,
           three per atom), radius, visible, style}}
     geo: the scene's geometry settings, defaults filled in */
  const parts = { bonds: null, hbonds: null, poly: null, surfaces: [] };
  let bondPairs = new Uint32Array(0), hbondPairs = new Uint32Array(0);
  const tmp = { a: new THREE.Vector3(), b: new THREE.Vector3(), d: new THREE.Vector3(), m: new THREE.Matrix4(),
                q: new THREE.Quaternion(), s: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0), c: new THREE.Color() };
  const atomsWith = test => { const out = []; for(let i = 0; i < sys.NA; i++) if(sys.look.visible[i] && test(i)) out.push(i); return out; };
  const bonded = atomsWith(i => sys.look.code[i] === 1 || sys.look.code[i] === 2);
  const surfaceGroups = new Map();                         // atoms drawn as one surface: same rule, same settings
  for(let i = 0; i < sys.NA; i++){
    if(!sys.look.visible[i] || sys.look.code[i] !== 3) continue;
    const st = sys.look.style[i], key = `${st.smooth ?? 1.4}|${st.detail || 'normal'}|${st.opacity ?? 0.35}`;
    if(!surfaceGroups.has(key)) surfaceGroups.set(key, { st, idx: [] });
    surfaceGroups.get(key).idx.push(i);
  }
  const polyCentres = atomsWith(i => sys.look.code[i] === 4);
  /* a bond longer than this is one torn across a periodic boundary; a larger factor or
     bonds between big metal atoms may find longer ones, which must still be drawn */
  const bondedKinds = [...new Set(bonded.map(i => sys.symbols[i]))], covR = s => elementStyle(s).radius;
  const widest = Math.max(0, ...bondedKinds.map(covR)), widestNonmetal = Math.max(0, ...bondedKinds.filter(s => !isMetalSymbol(s)).map(covR));
  const longest = geo.bondFactor * (geo.metalBonds ? 2 * widest : widest + widestNonmetal);
  const maxStretch2 = Math.max(MAX_BOND_STRETCH, 1.1 * longest) ** 2;
  /* covalent bonds for the hydrogen bonds: metals only when one is a donor or acceptor */
  const hbondMetals = geo.hbond.elements.some(isMetalSymbol) ? 'ligand' : false;

  /* ---------- bonds ---------- */
  if(bonded.length){
    const geo = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true).translate(0, 0.5, 0);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0 });
    parts.bonds = { geo, mat, mesh: null, cap: 0 };
  }
  function sizeBonds(n){
    const b = parts.bonds;
    if(b.mesh && n <= b.cap) return;
    if(b.mesh){ group.remove(b.mesh); b.mesh.dispose(); }
    b.cap = Math.ceil(n * 1.5) + 16;
    b.mesh = new THREE.InstancedMesh(b.geo, b.mat, b.cap);
    b.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    b.mesh.frustumCulled = false;
    b.mesh.count = 0;
    group.add(b.mesh);
  }
  /* ---------- hydrogen bonds ---------- */
  function hbondLines(n){
    if(parts.hbonds && parts.hbonds.cap >= n) return parts.hbonds;
    if(parts.hbonds){ group.remove(parts.hbonds.line); parts.hbonds.line.geometry.dispose(); }
    const cap = Math.ceil(n * 1.5) + 16;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cap * 6), 3).setUsage(THREE.DynamicDrawUsage));
    const mat = parts.hbondMat || (parts.hbondMat = new THREE.LineDashedMaterial({ color: 0x2f8fd8, dashSize: 0.18, gapSize: 0.14 }));
    const line = new THREE.LineSegments(geo, mat);
    line.frustumCulled = false;
    group.add(line);
    return (parts.hbonds = { line, cap });
  }

  /* ---------- polyhedra ---------- */
  function buildPolyhedra(){
    if(parts.poly){ for(const o of parts.poly) { group.remove(o); o.geometry.dispose(); o.material.dispose(); } }
    parts.poly = [];
    if(!polyCentres.length) return;
    const P = sys.P, byRule = new Map();
    for(const c of polyCentres){
      const st = sys.look.style[c];
      const ligand = st.ligand || 'O';
      const cutoff = st.cutoff || polyhedronCutoff(sys.symbols[c], ligand, geo.polyFactor);
      const key = `${ligand}|${cutoff}|${st.opacity ?? 0.8}`;
      if(!byRule.has(key)) byRule.set(key, { ligand, cutoff, opacity: st.opacity ?? 0.8, centres: [] });
      byRule.get(key).centres.push(c);
    }
    for(const r of byRule.values()){
      const ligands = [];
      for(let i = 0; i < sys.NA; i++) if(sys.symbols[i] === r.ligand) ligands.push(i);
      const shells = coordination(P, r.centres, ligands, r.cutoff, 4);
      const pos = [], nor = [], col = [], edges = [];
      for(const { centre, ligands: L } of shells){
        const pts = L.map(j => new THREE.Vector3(P[j * 3], P[j * 3 + 1], P[j * 3 + 2]));
        let hull;
        try{ hull = new ConvexHull().setFromPoints(pts); }catch{ continue; }
        const [cr, cg, cb] = sys.look.color.slice(centre * 3, centre * 3 + 3);
        for(const face of hull.faces){
          let e = face.edge;
          do{
            const p = e.head().point;
            pos.push(p.x, p.y, p.z); nor.push(face.normal.x, face.normal.y, face.normal.z); col.push(cr, cg, cb);
            /* an edge between two faces of the same plane is a triangulation artefact */
            const other = e.twin && e.twin.face;
            if(!other || other.normal.dot(face.normal) < 0.999){
              const t = e.tail().point;
              if(t) edges.push(t.x, t.y, t.z, p.x, p.y, p.z);
            }
            e = e.next;
          }while(e !== face.edge);
        }
      }
      if(!pos.length) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      const solid = r.opacity >= 0.98;
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0,
        transparent: !solid, opacity: r.opacity, depthWrite: solid, side: THREE.DoubleSide, flatShading: true }));
      const eg = new THREE.BufferGeometry();
      eg.setAttribute('position', new THREE.Float32BufferAttribute(edges, 3));
      const outline = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x1d2027, transparent: true, opacity: 0.55 }));
      group.add(mesh, outline);
      parts.poly.push(mesh, outline);
    }
  }

  /* ---------- surfaces ---------- */
  for(const { st, idx } of surfaceGroups.values()){
    const res = DETAIL[st.detail] || DETAIL.normal;
    const mc = new MarchingCubes(res, glassMaterial(st.opacity ?? 0.35), false, true, 400000);
    mc.isolation = 0.5;
    mc.frustumCulled = false;
    mc.renderOrder = 2;                                    // after the opaque atoms it wraps
    const radius = new Float32Array(sys.NA), color = sys.look.color;
    for(const i of idx) radius[i] = Math.max(0.6, sys.look.radius[i]);
    group.add(mc);
    parts.surfaces.push({ mc, idx, radius, color, smooth: st.smooth ?? 1.4, res, buf: {} });
  }
  function buildSurfaces(){
    const P = sys.P;
    for(const s of parts.surfaces){
      /* a cube around the atoms, with room for the soft edge */
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for(const i of s.idx) for(let a = 0; a < 3; a++){ lo[a] = Math.min(lo[a], P[i * 3 + a]); hi[a] = Math.max(hi[a], P[i * 3 + a]); }
      const margin = 3 * s.smooth + 2;
      const half = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2 + margin;
      const c = [0, 1, 2].map(a => (lo[a] + hi[a]) / 2);
      /* grid point x sits at c + half * (x - res/2) / (res/2), as MarchingCubes places it */
      const step = 2 * half / s.res, from = c.map(v => v - half), to = from.map(v => v + step * (s.res - 1));
      density(P, s.idx, s.radius, s.color, from, to, s.res, s.smooth, s.buf);
      s.mc.reset();
      s.mc.field.set(s.buf.field);
      s.mc.palette.set(s.buf.palette);
      s.mc.position.set(c[0], c[1], c[2]);
      s.mc.scale.setScalar(half);
      s.mc.update();
    }
  }

  return {
    /* the trajectory reached a new saved frame: work out the topology again */
    topology(hbonds){
      if(parts.bonds){
        bondPairs = Uint32Array.from(findBonds(sys.P, sys.symbols, bonded, { factor: geo.bondFactor, metals: geo.metalBonds ? true : 'ligand' }));
        sizeBonds(bondPairs.length);
        const mesh = parts.bonds.mesh;
        mesh.count = bondPairs.length;
        for(let k = 0; k < bondPairs.length; k += 2){
          const i = bondPairs[k], j = bondPairs[k + 1];
          mesh.setColorAt(k, tmp.c.setRGB(sys.look.color[i * 3], sys.look.color[i * 3 + 1], sys.look.color[i * 3 + 2]));
          mesh.setColorAt(k + 1, tmp.c.setRGB(sys.look.color[j * 3], sys.look.color[j * 3 + 1], sys.look.color[j * 3 + 2]));
        }
        if(mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
      if(hbonds){
        const all = atomsWith(() => true);
        const cov = findBonds(sys.P, sys.symbols, all, { factor: geo.bondFactor, metals: hbondMetals });
        hbondPairs = Uint32Array.from(findHBonds(sys.P, sys.symbols, all, cov, geo.hbond));
        hbondLines(hbondPairs.length / 2).line.geometry.setDrawRange(0, hbondPairs.length);
      }else if(parts.hbonds){ hbondPairs = new Uint32Array(0); parts.hbonds.line.geometry.setDrawRange(0, 0); }
      buildPolyhedra();
      buildSurfaces();
    },
    /* every frame: put bonds where the atoms are now */
    follow(){
      if(parts.bonds && parts.bonds.mesh){
        for(let k = 0; k < bondPairs.length; k += 2){
          const i = bondPairs[k], j = bondPairs[k + 1];
          const r = Math.min(BOND_RADIUS[sys.look.code[i]] || 0.11, BOND_RADIUS[sys.look.code[j]] || 0.11);
          const P = sys.P;
          const mid = [0, 1, 2].map(a => (P[i * 3 + a] + P[j * 3 + a]) / 2);
          /* each half from its atom to the middle, in that atom's colour */
          placeHalfTo(k, i, mid, r);
          placeHalfTo(k + 1, j, mid, r);
        }
        parts.bonds.mesh.instanceMatrix.needsUpdate = true;
      }
      if(parts.hbonds && hbondPairs.length){
        const arr = parts.hbonds.line.geometry.attributes.position.array, P = sys.P;
        for(let k = 0; k < hbondPairs.length; k++){
          const i = hbondPairs[k];
          arr[k * 3] = P[i * 3]; arr[k * 3 + 1] = P[i * 3 + 1]; arr[k * 3 + 2] = P[i * 3 + 2];
        }
        parts.hbonds.line.geometry.attributes.position.needsUpdate = true;
        parts.hbonds.line.computeLineDistances();
      }
    },
    dispose(){
      if(parts.bonds){ if(parts.bonds.mesh) parts.bonds.mesh.dispose(); parts.bonds.geo.dispose(); parts.bonds.mat.dispose(); }
      if(parts.hbonds) parts.hbonds.line.geometry.dispose();
      if(parts.hbondMat) parts.hbondMat.dispose();
      for(const o of parts.poly || []){ o.geometry.dispose(); o.material.dispose(); }
      for(const s of parts.surfaces){ s.mc.geometry.dispose(); s.mc.material.dispose(); }
    }
  };

  function placeHalfTo(slot, i, mid, r){
    const P = sys.P;
    tmp.a.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
    tmp.d.set(mid[0] - tmp.a.x, mid[1] - tmp.a.y, mid[2] - tmp.a.z);
    const len = tmp.d.length();
    if(4 * len * len > maxStretch2 || len < 1e-6){ tmp.m.makeScale(0, 0, 0); parts.bonds.mesh.setMatrixAt(slot, tmp.m); return; }
    tmp.q.setFromUnitVectors(tmp.up, tmp.d.multiplyScalar(1 / len));
    tmp.s.set(r, len, r);
    tmp.m.compose(tmp.a, tmp.q, tmp.s);
    parts.bonds.mesh.setMatrixAt(slot, tmp.m);
  }
}
