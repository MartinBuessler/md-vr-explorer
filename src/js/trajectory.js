/* The atoms of a scene as three.js objects: one group per trajectory, one InstancedMesh
   per look, positions interpolated between saved frames. Shared by the hub's viewer
   (viewer.js) and the Atomistic Museum, which shows hub scenes inside its own rooms.

   Kept free of page concerns (canvas, HUD, input): the caller owns the renderer and
   decides where the returned groups go. The standalone export concatenates this file
   with the other MODULES, so no top-level name here may repeat one of theirs. */
import * as THREE from 'three';
import { resolveGroups, systemCentre, systemData, geometrySettings } from './lib/scene.js';
import { createReps, REPR_CODE, SPHERE_SCALE, LICORICE_RADIUS } from './reps.js';

/* One outer group per trajectory, turned about its middle and moved by its offset; the
   inner group `g` holds the trajectory's own coordinates. Nothing is added to a parent. */
export function makeSystems(S, buffers){
  return S.systems.map(sys=>{
    const outer = new THREE.Group(), g = new THREE.Group();
    const c = systemCentre(sys), off = sys.offset || [0,0,0];
    outer.position.set(off[0]+c[0], off[1]+c[1], off[2]+c[2]);
    const r = (sys.rotation || [0,0,0]).map(d => THREE.MathUtils.degToRad(d));
    outer.rotation.set(r[0], r[1], r[2], 'ZYX');               // x first, then y, then z, as lib/scene.js
    g.position.set(-c[0], -c[1], -c[2]);
    outer.add(g);
    const lo = sys.lo, sp = sys.span, NA = sys.atoms;
    return {outer, g, id:sys.id, name:sys.name, Q:systemData(sys, buffers), NF:sys.frames, NA,
            symbols: sys.speciesOf.map(k => sys.species[k]),
            P: new Float32Array(NA*3), fi: -1,
            look: {code: new Uint8Array(NA), color: new Float32Array(NA*3), radius: new Float32Array(NA),
                   visible: new Uint8Array(NA), style: new Array(NA)},
            DEQ:[sp[0]/65534, sp[1]/65534, sp[2]/65534],
            OFF:[lo[0]+sp[0]*32767/65534, lo[1]+sp[1]*32767/65534, lo[2]+sp[2]*32767/65534]};
  });
}

/* Fills every system's per-atom look from the scene's styles and adds one InstancedMesh
   per draw group to its inner group. sphereFor(k) gives the shared sphere geometry, k = 0
   for big atoms, 1 for small. Returns {meshes, legend: Map name -> colour}. */
export function buildAtomMeshes(S, systems, sphereFor){
  const meshes = [], legend = new Map(), linear = new THREE.Color();
  for(const grp of resolveGroups(S)){
    const st = grp.style, sys = systems[grp.system], code = REPR_CODE[st.repr] || 0;
    linear.set(st.color);
    for(const i of grp.idx){
      sys.look.code[i] = code; sys.look.radius[i] = st.radius; sys.look.style[i] = st;
      sys.look.visible[i] = st.visible === false ? 0 : 1;
      sys.look.color[i*3] = linear.r; sys.look.color[i*3+1] = linear.g; sys.look.color[i*3+2] = linear.b;
    }
    if(st.visible === false) continue;
    if(!legend.has(grp.name)) legend.set(grp.name, st.color);
    if(code === REPR_CODE.surface) continue;                    // drawn by reps.js only
    const radius = code === REPR_CODE.licorice ? LICORICE_RADIUS : st.radius * (SPHERE_SCALE[code] ?? 1);
    const count = grp.idx.length;
    const small = radius < 0.5;
    const geo = sphereFor(small ? 1 : 0);
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(st.color),
      metalness: st.metallic, roughness: Math.max(st.roughness, 0.06),
      envMapIntensity: 1.0
    });
    const im = new THREE.InstancedMesh(geo, mat, count);
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    im.frustumCulled = false;
    const arr = im.instanceMatrix.array;
    for(let i=0;i<count;i++){                         // identity + uniform scale, only translation changes later
      const o = i*16;
      arr[o]=radius; arr[o+5]=radius; arr[o+10]=radius; arr[o+15]=1;
    }
    sys.g.add(im);
    meshes.push({im, sys, system:grp.system, idx:grp.idx, arr});
  }
  return {meshes, legend};
}

const WRAP_JUMP = 65534/3;                            // a third of an axis, in quantised units
/* Positions at time t (in saved frames; a number, or one per system) into each sys.P.
   Each trajectory loops on its own length, so unequal ones stay in motion. each(si, fresh)
   is called once per system after its positions are set; fresh when it reached a new
   saved frame, which is when bonds and other topology are worked out again. */
export function interpolate(systems, t, each){
  for(let si=0; si<systems.length; si++){
    const sys = systems[si], {Q, DEQ, OFF, P} = sys, nf = sys.NF, n3 = sys.NA*3;
    const tt = (Array.isArray(t) ? t[si] : t) % nf, f0 = Math.floor(tt), f1 = (f0+1) % nf, a = tt - f0;
    const b0 = f0*n3, b1 = f1*n3;
    for(let k=0;k<n3;k+=3){
      const x0=Q[b0+k]  , x1=Q[b1+k];
      const y0=Q[b0+k+1], y1=Q[b1+k+1];
      const z0=Q[b0+k+2], z1=Q[b1+k+2];
      /* an atom that crosses a third of the cell in one step was wrapped by periodic
         boundaries: let it reappear on the far side rather than sweep through the cell */
      const w = (Math.abs(x1-x0)>WRAP_JUMP || Math.abs(y1-y0)>WRAP_JUMP || Math.abs(z1-z0)>WRAP_JUMP) ? (a<0.5 ? 0 : 1) : a;
      P[k]   = (x0+(x1-x0)*w)*DEQ[0]+OFF[0];
      P[k+1] = (y0+(y1-y0)*w)*DEQ[1]+OFF[1];
      P[k+2] = (z0+(z1-z0)*w)*DEQ[2]+OFF[2];
    }
    const fresh = f0 !== sys.fi;
    if(fresh) sys.fi = f0;
    if(each) each(si, fresh);
  }
}

/* the current positions into the instance matrices */
export function writeInstances(meshes){
  for(const m of meshes){
    const P = m.sys.P, arr = m.arr, idx = m.idx;
    for(let i=0;i<idx.length;i++){
      const k = idx[i]*3, o = i*16;
      arr[o+12] = P[k]; arr[o+13] = P[k+1]; arr[o+14] = P[k+2];
    }
    m.im.instanceMatrix.needsUpdate = true;
  }
}

/* For a page that shows a scene as one object among others (the museum): spheres and
   the scene's representations, no cell boxes, labels, models or background.
   opts: {hbonds, sphereFor, detail} (detail: see "Lighter atoms" below; 0 when left out).
   Returns {group, NF, systems, meshes, legend, detail, setTime(t | perSystem[]), showOnly(i),
   pick(raycaster), bounds(si, keep), dispose()}. */
const trajectorySpheres = [];
const trajectorySphere = k => trajectorySpheres[k] ||
  (trajectorySpheres[k] = new THREE.SphereGeometry(1, k ? 12 : 20, k ? 9 : 14));

/* ---------- Lighter atoms, for scenes of many thousand atoms ----------
   The museum keeps a place under a triangle budget, so it may ask for fewer triangles:
     detail 0  as above: spheres of 520 triangles (192 for small atoms). The default; the
               hub's viewer builds its own meshes and never asks for anything else.
     detail 1  icospheres of 80 triangles; bonds as 6-sided prisms.
     detail 2  one disc of 2 triangles per atom that turns to face the eye in the vertex
               shader (with the eye's own view matrix, so each eye of a headset gets its
               own) and is shaded as the sphere it stands for in the fragment shader: the
               eye's ray meets the sphere, which gives the colour, normal and depth of the
               true surface, so atoms cut into each other and into the room as spheres do.
               Bonds as 4-sided prisms.
   The same draw groups, materials (colour, metal, roughness) and instance matrices
   (radius as scale, position as translation) serve every level, so animation, showOnly,
   bounds and the museum's highlight work unchanged; pick() tests the atoms as true
   spheres on levels 1 and 2. A disc casts its shadow as a disc (no depth correction).
   Where the disc shader cannot run (WebGL 1, or a program that fails to link) its meshes
   fall back to the 80-triangle icosphere, with one console warning.
   Without opts.detail the level is read from the scene under ATOM_DETAIL, a symbol, so no
   scene file can carry it: the museum sets it when it loads a scene (exhibits.js). */
export const ATOM_DETAIL = Symbol.for('atomistic.atom-detail');
const atomLowShapes = [];
function atomLowShape(detail){
  if(!atomLowShapes[detail]){
    if(detail === 1) atomLowShapes[1] = new THREE.IcosahedronGeometry(1, 1);      // 20 faces split in 4: 80 triangles
    else{
      const quad = new THREE.BufferGeometry();
      quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
      quad.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
      quad.setIndex([0, 1, 2, 0, 2, 3]);
      atomLowShapes[2] = quad;
    }
  }
  return atomLowShapes[detail];
}
const atomBondShapes = [];
const atomBondShape = detail => atomBondShapes[detail] ||
  (atomBondShapes[detail] = new THREE.CylinderGeometry(1, 1, 1, detail === 1 ? 6 : 4, 1, true).translate(0, 0.5, 0));
const atomShapeTriangles = geo => (geo.index ? geo.index.count : geo.attributes.position.count) / 3;

/* the triangles the atoms of S take at a level (bonds and surfaces aside): what a page
   with a triangle budget needs to choose one */
export function atomTriangles(S, detail = 0){
  let n = 0;
  for(const grp of resolveGroups(S)){
    const st = grp.style, code = REPR_CODE[st.repr] || 0;
    if(st.visible === false || code === REPR_CODE.surface) continue;
    const radius = code === REPR_CODE.licorice ? LICORICE_RADIUS : st.radius * (SPHERE_SCALE[code] ?? 1);
    n += grp.idx.length * atomShapeTriangles(detail ? atomLowShape(detail) : trajectorySphere(radius < 0.5 ? 1 : 0));
  }
  return n;
}

/* The disc's shader, as additions to three.js's own (lights, environment, fog and tone
   mapping stay those of every other atom). The view-space centre C and radius r come from
   modelView x instance matrix, whose scale is uniform. The disc lies across the line of
   sight through C, wide enough to hold the sphere's outline seen from the eye,
   r d / sqrt(d^2 - r^2) at distance d; `transformed` is its corner taken back into the
   geometry's own frame, so three.js's projection and world position follow as usual. */
const ATOM_DISC_VARYINGS = `
  varying vec3 vSphPoint;
  varying vec3 vSphCentre;
  varying float vSphRadius;
  varying vec4 vSphDepth;`;
const ATOM_DISC_VERTEX = `
  mat4 sphM = modelViewMatrix;
  #ifdef USE_INSTANCING
    sphM = modelViewMatrix * instanceMatrix;
  #endif
  vSphCentre = sphM[ 3 ].xyz;
  float sphS2 = dot( sphM[ 0 ].xyz, sphM[ 0 ].xyz );
  vSphRadius = sqrt( sphS2 );
  vec3 sphW = isOrthographic ? vec3( 0.0, 0.0, - 1.0 ) : normalize( vSphCentre );
  vec3 sphU = normalize( cross( sphW, abs( sphW.y ) > 0.99 ? vec3( 1.0, 0.0, 0.0 ) : vec3( 0.0, 1.0, 0.0 ) ) );
  vec3 sphV = cross( sphU, sphW );
  float sphD2 = dot( vSphCentre, vSphCentre );
  float sphGrow = 1.04 * ( isOrthographic ? 1.0 : min( 8.0, sqrt( sphD2 / max( sphD2 - sphS2, 1e-6 * sphD2 ) ) ) );
  vSphPoint = vSphCentre + vSphRadius * sphGrow * ( position.x * sphU + position.y * sphV );
  vSphDepth = vec4( projectionMatrix[ 2 ][ 2 ], projectionMatrix[ 3 ][ 2 ], projectionMatrix[ 2 ][ 3 ], projectionMatrix[ 3 ][ 3 ] );
  vec3 sphOff = vSphPoint - vSphCentre;
  vec3 transformed = vec3( dot( sphM[ 0 ].xyz, sphOff ), dot( sphM[ 1 ].xyz, sphOff ), dot( sphM[ 2 ].xyz, sphOff ) ) / sphS2;`;
/* the eye's ray against the sphere: where it passes outside, nothing, and where the eye
   is inside the atom, nothing. Lit, the outline keeps the share of the pixel it covers as
   alpha, which alpha to coverage turns into smooth edges under multisampling (a plain
   discard drops every sample of an edge pixel at once). */
const ATOM_DISC_HIT = `
  vec3 sphDir = isOrthographic ? vec3( 0.0, 0.0, - 1.0 ) : normalize( vSphPoint );
  vec3 sphFrom = isOrthographic ? vec3( vSphPoint.xy, vSphCentre.z + 2.0 * vSphRadius ) : vec3( 0.0 );
  vec3 sphOC = sphFrom - vSphCentre;
  float sphB = dot( sphOC, sphDir );
  float sphQ = max( dot( sphOC, sphOC ) - sphB * sphB, 0.0 );
  #ifdef ATOM_DISC_EDGE
    float sphMiss = sqrt( sphQ ) - vSphRadius;
    float sphEdge = clamp( 0.5 - sphMiss / max( fwidth( sphMiss ), 1e-6 ), 0.0, 1.0 );
    if ( sphEdge <= 0.0 ) discard;
  #else
    if ( sphQ > vSphRadius * vSphRadius ) discard;
  #endif
  float sphT = - sphB - sqrt( max( vSphRadius * vSphRadius - sphQ, 0.0 ) );
  if ( sphT < 0.0 ) discard;
  vec3 sphHit = sphFrom + sphT * sphDir;`;
/* the surface point for the lights (three.js reads vViewPosition) and its depth; the
   depth needs WebGL 2, where WebGL 1 is left the view falls back to icospheres */
const ATOM_DISC_SURFACE = `
  vec3 sphNormal = normalize( sphHit - vSphCentre );
  vec3 sphView = - sphHit;
  #define vViewPosition sphView
  #if __VERSION__ >= 300
    float sphClipW = vSphDepth.z * sphHit.z + vSphDepth.w;
    #if defined( USE_LOGDEPTHBUF ) && defined( USE_LOGDEPTHBUF_EXT )
      gl_FragDepth = isOrthographic ? gl_FragCoord.z : log2( 1.0 + sphClipW ) * logDepthBufFC * 0.5;
    #else
      gl_FragDepth = 0.5 * ( vSphDepth.x * sphHit.z + vSphDepth.y ) / sphClipW + 0.5;
    #endif
  #endif`;
function atomDiscHook(shader, lit){
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>' + ATOM_DISC_VARYINGS)
    .replace('#include <begin_vertex>', ATOM_DISC_VERTEX);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>' + ATOM_DISC_VARYINGS + (lit ? '\n#define ATOM_DISC_EDGE' : ''))
    .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>' + ATOM_DISC_HIT + (lit ? ATOM_DISC_SURFACE : ''));
  if(lit) shader.fragmentShader = shader.fragmentShader
    .replace('#include <logdepthbuf_fragment>', '')
    .replace('#include <opaque_fragment>', '#include <opaque_fragment>\n  gl_FragColor.a *= sphEdge;')   // after OPAQUE has set it to 1
    .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n  normal = sphNormal;\n  nonPerturbedNormal = sphNormal;');
}
const atomDiscLit = shader => atomDiscHook(shader, true);
const atomDiscShade = shader => atomDiscHook(shader, false);
let atomDiscShadows = null;                           // the shadow pass's materials, shared
let atomDiscFailed = false;                           // once it failed, later views go straight to icospheres

/* a draw group of buildAtomMeshes made into discs: same mesh, same material, other shader */
function atomDiscs(m){
  const mat = m.im.material;
  mat.onBeforeCompile = atomDiscLit;
  mat.customProgramCacheKey = () => 'atom-disc';
  mat.alphaToCoverage = true;                         // still opaque: drawn with the solid objects, writes depth
  if(!atomDiscShadows){
    atomDiscShadows = { depth: new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), distance: new THREE.MeshDistanceMaterial() };
    for(const s of Object.values(atomDiscShadows)){ s.onBeforeCompile = atomDiscShade; s.customProgramCacheKey = () => 'atom-disc-shadow'; }
  }
  m.im.customDepthMaterial = atomDiscShadows.depth;
  m.im.customDistanceMaterial = atomDiscShadows.distance;
  /* after the first draw: WebGL 1, or a program that did not link, means icospheres */
  m.im.onAfterRender = (renderer, scene, camera, geometry, material) => {
    const program = renderer.properties.get(material).currentProgram;
    if(!program) return;
    delete m.im.onAfterRender;
    const failed = !renderer.capabilities.isWebGL2 || (program.diagnostics && program.diagnostics.runnable === false);
    if(failed) queueMicrotask(() => atomDiscFallback(m));          // after this frame (both eyes)
  };
}
function atomDiscFallback(m){
  if(!atomDiscFailed) console.warn('Atoms: the sphere shader cannot run here; drawing icospheres of 80 triangles instead.');
  atomDiscFailed = true;
  const old = m.im.material;
  m.im.material = new THREE.MeshStandardMaterial({ color: old.color, metalness: old.metalness, roughness: old.roughness, envMapIntensity: old.envMapIntensity });
  old.dispose();
  m.im.geometry = atomLowShape(1);
  m.im.customDepthMaterial = m.im.customDistanceMaterial = undefined;
}

/* the nearest atom of a draw group the ray meets, the atoms taken as true spheres: what
   the disc shows (a raycast against the discs themselves would test flat squares) */
const atomRay = new THREE.Ray(), atomInverse = new THREE.Matrix4();
function atomSphereHit(raycaster, m){
  atomInverse.copy(m.im.matrixWorld).invert();
  atomRay.copy(raycaster.ray).applyMatrix4(atomInverse);
  const o = atomRay.origin, d = atomRay.direction, arr = m.arr;
  let best = -1, bestT = Infinity;
  for(let i = 0, n = m.idx.length; i < n; i++){
    const k = i * 16, r = arr[k];
    const cx = arr[k + 12] - o.x, cy = arr[k + 13] - o.y, cz = arr[k + 14] - o.z;
    const tc = cx * d.x + cy * d.y + cz * d.z, h = r * r - (cx * cx + cy * cy + cz * cz - tc * tc);
    if(h < 0) continue;
    const t = tc - Math.sqrt(h);
    if(t > 0 && t < bestT){ bestT = t; best = i; }   // t <= 0: the eye inside the atom, drawn as nothing
  }
  if(best < 0) return null;
  const point = atomRay.at(bestT, new THREE.Vector3()).applyMatrix4(m.im.matrixWorld);
  const distance = raycaster.ray.origin.distanceTo(point);
  return distance < raycaster.near || distance > raycaster.far ? null : { distance, point, instanceId: best };
}

/* reps.js draws bonds with 12-sided cylinders and makes their mesh anew when it needs
   more of them: after each new topology, the thinner prism goes in its place */
function atomThinBonds(g, shape){
  for(const o of g.children)
    if(o.isInstancedMesh && o.geometry !== shape && o.geometry.type === 'CylinderGeometry') o.geometry = shape;
}

export function createTrajectoryView(S, buffers, opts = {}){
  const group = new THREE.Group();
  const systems = makeSystems(S, buffers);
  for(const sys of systems) group.add(sys.outer);
  const asked = opts.detail ?? S[ATOM_DETAIL] ?? 0;
  const detail = asked === 2 && atomDiscFailed ? 1 : [1, 2].includes(asked) ? asked : 0;
  const {meshes, legend} = buildAtomMeshes(S, systems, detail ? () => atomLowShape(detail) : (opts.sphereFor || trajectorySphere));
  if(detail === 2) meshes.forEach(atomDiscs);
  const bondShape = detail ? atomBondShape(detail) : null;
  const geo = geometrySettings(S);                    // the scene's thresholds; defaults when it has none
  const reps = systems.map(sys => createReps(sys.g, sys, geo));
  const NF = Math.max(...systems.map(s => s.NF));
  const hbonds = opts.hbonds ?? S.hbonds === true;
  let only = -1;                                      // -1: every system
  let live = meshes;

  function setTime(t){
    const list = only < 0 ? systems : [systems[only]];
    interpolate(list, t, (k, fresh) => {
      const r = reps[only < 0 ? k : only];
      if(fresh) r.topology(hbonds);
      if(fresh && bondShape) atomThinBonds(list[k].g, bondShape);
      r.follow();
    });
    writeInstances(live);
  }
  function showOnly(i){
    only = i == null || i < 0 ? -1 : i;
    systems.forEach((s, si) => { s.outer.visible = only < 0 || si === only; });
    live = only < 0 ? meshes : meshes.filter(m => m.system === only);
  }
  /* the atom a ray meets first: {system, atom, symbol, point} or null */
  function pick(ray){
    let best = null;
    for(const m of live){
      m.im.boundingSphere = null;                     // atoms move; the cached sphere would be stale
      const hit = detail ? atomSphereHit(ray, m) : ray.intersectObject(m.im, false)[0];
      if(hit && (!best || hit.distance < best.distance))
        best = {distance:hit.distance, system:m.system, atom:m.idx[hit.instanceId], point:hit.point};
    }
    if(best) best.symbol = systems[best.system].symbols[best.atom];
    return best;
  }
  /* the box of a system's current positions in the group's coordinates; keep(symbol)
     limits it to some atoms, e.g. the metal of a slab */
  const v = new THREE.Vector3();
  function bounds(si, keep){
    const sys = systems[si], lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    group.updateMatrixWorld(true);
    const toGroup = new THREE.Matrix4().copy(group.matrixWorld).invert().multiply(sys.g.matrixWorld);
    for(let i = 0; i < sys.NA; i++){
      if(keep && !keep(sys.symbols[i])) continue;
      v.set(sys.P[i*3], sys.P[i*3+1], sys.P[i*3+2]).applyMatrix4(toGroup);
      for(let a = 0; a < 3; a++){ lo[a] = Math.min(lo[a], v.getComponent(a)); hi[a] = Math.max(hi[a], v.getComponent(a)); }
    }
    return {lo, hi};
  }
  function dispose(){
    for(const m of meshes){ m.im.material.dispose(); m.im.dispose(); }   // the spheres are shared, kept
    for(const r of reps) r.dispose();
    group.removeFromParent();
    group.clear();
  }
  setTime(0);
  return {group, NF, systems, meshes, legend, detail, setTime, showOnly, pick, bounds, dispose};
}
