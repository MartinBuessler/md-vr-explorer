/* Second-generation renderer for Atomistic Hub scenes, in a test bed.

   Atoms: ray-traced sphere impostors, all in one draw call. Bonds: GPU-built
   half-cylinders coloured by their atom, found again whenever the trajectory reaches
   a new saved frame. Lighting: GGX + Lambert with a prefiltered studio environment
   and Khronos PBR Neutral tone mapping.

   Two paths:
     desktop  scene -> multisampled HDR target with depth -> screen-space ambient
              occlusion -> depth-aware blur -> composite with depth-edge outlines,
              tone mapping, sRGB
     VR / low the same materials straight to the screen, with per-atom burial and an
              in-shader rim standing in for the screen-space passes */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { resolveGroups, sceneBounds } from '../lib/scene.js';
import { elementStyle } from '../lib/elements.js';
import * as SH from './shaders.js';
import { bondTable, findBonds, isMetal } from './bonds.js';

THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment
  .replace('vec3 CustomToneMapping( vec3 color ) { return color; }', SH.neutralToneMapping);

/* van der Waals radii (Bondi), for space-filling and ball-and-stick */
const VDW = { H: 1.20, He: 1.40, C: 1.70, N: 1.55, O: 1.52, F: 1.47, Ne: 1.54, Na: 2.27, Mg: 1.73, Si: 2.10,
              P: 1.80, S: 1.80, Cl: 1.75, Ar: 1.88, K: 2.75, Se: 1.90, Br: 1.85, I: 1.98 };
const vdw = s => VDW[s] ?? (isMetal(s) ? elementStyle(s).radius * 1.15 : 1.7);

export const REPRESENTATIONS = {
  'ball-and-stick': { atom: s => isMetal(s) ? elementStyle(s).radius * 0.9 : Math.max(0.32, 0.3 * vdw(s)), bond: 0.15, bonds: true },
  'licorice':       { atom: s => isMetal(s) ? elementStyle(s).radius * 0.75 : 0.2, bond: 0.2, bonds: true },
  'spacefill':      { atom: s => vdw(s), bond: 0.14, bonds: false },
  'scene':          { atom: null, bond: 0.14, bonds: false }
};

export const QUALITY = {
  low:    { post: false, ratio: 1.0,  kernel: 0,  aoScale: 0,   rim: 0.5, atomAO: 0.85 },
  medium: { post: true,  ratio: 1.25, kernel: 8,  aoScale: 0.5, rim: 0.0, atomAO: 0.35 },
  high:   { post: true,  ratio: 1.5,  kernel: 16, aoScale: 0.5, rim: 0.0, atomAO: 0.35 },
  ultra:  { post: true,  ratio: 2.0,  kernel: 24, aoScale: 1.0, rim: 0.0, atomAO: 0.35 }
};

const BACKGROUNDS = { light: '#e8e9ee', dark: '#0d0e13', white: '#ffffff' };
const TONE = { neutral: THREE.CustomToneMapping, agx: THREE.AgXToneMapping, aces: THREE.ACESFilmicToneMapping };
const SCALE = 0.1;                                          // desktop: 1 A is 10 cm in world units
const MAX_BOND = 2.6;                                       // A; longer than any bond the finder accepts

function hemisphereKernel(n){
  const k = [];
  for(let i = 0; i < n; i++){
    const u = (i + 0.5) / n, phi = i * 2.399963;            // golden-angle spiral over the hemisphere
    const z = Math.sqrt(1 - u), r = Math.sqrt(u);
    const s = 0.15 + 0.85 * ((i + 1) / n) ** 2;            // more samples close to the surface
    k.push(new THREE.Vector3(r * Math.cos(phi) * s, r * Math.sin(phi) * s, z * s));
  }
  return k;
}

export class Engine {
  constructor(canvas, { onStats } = {}){
    this.canvas = canvas;
    this.onStats = onStats;
    this.opt = { rep: 'ball-and-stick', bonds: true, metalBonds: false, quality: 'high', ao: 1.0, outline: 0.7,
                 fog: 0.35, tone: 'neutral', env: 'studio', background: 'light', speed: 1, autoRotate: false, labels: true,
                 adapt: true };
    this.slow = 0;                                          // consecutive half-seconds under the frame-rate floor
    this.bondSegments = 14;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = TONE.neutral;
    r.info.autoReset = false;
    r.xr.enabled = true;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.02, 400);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.world = new THREE.Group();
    this.world.scale.setScalar(SCALE);
    this.scene.add(this.world);
    this.state = { t: 0, playing: true };
    this.uniforms = {
      uKeyDir: { value: new THREE.Vector3() }, uKeyColor: { value: new THREE.Vector3(2.4, 2.35, 2.25) },
      uFillDir: { value: new THREE.Vector3() }, uFillColor: { value: new THREE.Vector3(0.45, 0.5, 0.6) },
      uSky: { value: new THREE.Vector3(1.0, 1.02, 1.08) }, uGround: { value: new THREE.Vector3(0.36, 0.34, 0.32) },
      uEnvIntensity: { value: 1.0 }, uRim: { value: 0 }, uAtomAO: { value: 0.35 },
      uFogColor: { value: new THREE.Vector3() }, uFog: { value: new THREE.Vector2() }, uFogAmount: { value: 0.35 },
      envMap: { value: null }
    };
    const pm = new THREE.PMREMGenerator(r);
    this.envs = { studio: pm.fromScene(studioScene(), 0.02).texture, room: pm.fromScene(new RoomEnvironment(), 0.04).texture };
    pm.dispose();
    this.envTexture = this.envs.studio;
    this.uniforms.envMap.value = this.envTexture;
    this.post = new Post(r);
    this.stats = { frames: 0, time: 0, last: performance.now(), work: 0 };
    r.xr.addEventListener('sessionstart', () => this.placeForVR(true));
    r.xr.addEventListener('sessionend', () => this.placeForVR(false));
    this.resize();
    addEventListener('resize', () => this.resize());
    r.setAnimationLoop((time, frame) => this.frame(time, frame));
  }

  /* ---------------------------------------------------------------- scene */
  /* resolves once every shader the scene needs is compiled, so the first frame is not
     a stall (or, on a slow GPU, several blank frames) */
  async load(scene, buffers){
    this.ready = false;
    this.clear();
    this.doc = scene;
    const groups = resolveGroups(scene).filter(g => g.style.visible !== false);
    const slots = [];                                       // one per drawn atom
    groups.forEach(g => g.idx.forEach(i => slots.push({ system: g.system, atom: i, symbol: g.symbol, style: g.style })));
    slots.sort((a, b) => a.system - b.system || a.atom - b.atom);
    this.slots = slots;
    const n = this.n = slots.length;
    this.systems = scene.systems.map((s, si) => {
      const lo = s.lo, sp = s.span, mine = [];
      slots.forEach((sl, k) => { if(sl.system === si) mine.push(k); });
      return { Q: buffers[s.file], NF: s.frames, NA: s.atoms, off: s.offset || [0, 0, 0],
               DEQ: sp.map(v => v / 65534), OFF: lo.map((v, a) => v + sp[a] * 32767 / 65534),
               slots: Int32Array.from(mine), atoms: Uint32Array.from(mine.map(k => slots[k].atom)),
               table: bondTable(mine.map(k => slots[k].symbol)), f0: -1, cache: {},
               pos0: new Float32Array(mine.length * 3) };
    });
    this.nf = Math.max(...this.systems.map(s => s.NF));

    /* atoms */
    const quad = new THREE.InstancedBufferGeometry();
    quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    quad.setIndex([0, 1, 2, 0, 2, 3]);
    this.centers = new Float32Array(n * 3);
    const color = new Float32Array(n * 3), mat = new Float32Array(n * 2);
    const c = new THREE.Color();
    slots.forEach((sl, k) => {
      c.set(sl.style.color); color.set([c.r, c.g, c.b], k * 3);
      mat[k * 2] = sl.style.metallic ?? 0; mat[k * 2 + 1] = sl.style.roughness ?? 0.4;
    });
    this.aCenter = new THREE.InstancedBufferAttribute(this.centers, 3).setUsage(THREE.DynamicDrawUsage);
    this.aRadius = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
    this.aAO = new THREE.InstancedBufferAttribute(new Float32Array(n).fill(1), 1).setUsage(THREE.DynamicDrawUsage);
    quad.setAttribute('aCenter', this.aCenter);
    quad.setAttribute('aRadius', this.aRadius);
    quad.setAttribute('aColor', new THREE.InstancedBufferAttribute(color, 3));
    quad.setAttribute('aMat', new THREE.InstancedBufferAttribute(mat, 2));
    quad.setAttribute('aAO', this.aAO);
    quad.instanceCount = n;
    this.atomColors = color;
    this.atomMaterial = this.material(SH.atomVertex, SH.atomFragment, { alphaToCoverage: true });
    this.atoms = new THREE.Mesh(quad, this.atomMaterial);
    this.atoms.frustumCulled = false;
    this.world.add(this.atoms);

    /* bonds */
    this.bondMaterial = this.material(SH.bondVertex, SH.bondFragment, {
      uBondRadius: { value: 0.14 }, uBondMat: { value: new THREE.Vector2(0.0, 0.38) } });
    this.allocBonds(Math.max(256, n * 2));

    /* labels */
    this.labels = (scene.labels || []).map(l => {
      const sp = makeLabel(l.text, l.size || 2);
      sp.position.fromArray(l.p);
      this.world.add(sp);
      return sp;
    });

    const { lo, hi } = sceneBounds(scene);
    this.center = lo.map((v, a) => (v + hi[a]) / 2);
    this.extent = Math.max(...hi.map((v, a) => v - lo[a]));
    this.state.t = 0;
    this.applyRepresentation();
    this.applyOptions();
    this.frameCamera();
    this.update(0, true);
    const r = this.renderer;
    await r.compileAsync(this.scene, this.camera);
    r.setRenderTarget(this.post.beauty);
    await r.compileAsync(this.scene, this.camera);
    r.setRenderTarget(null);
    this.ready = true;
  }

  material(vertex, fragment, extra = {}){
    const { alphaToCoverage, ...uniforms } = extra;
    const m = new THREE.ShaderMaterial({ vertexShader: vertex, fragmentShader: fragment,
      uniforms: { ...this.uniforms, ...uniforms }, alphaToCoverage: !!alphaToCoverage });
    this.setEnvDefines(m);
    return m;
  }

  setEnvDefines(m){
    m.defines = {};
    if(this.opt.env !== 'hemisphere'){
      this.envTexture = this.envs[this.opt.env];
      this.uniforms.envMap.value = this.envTexture;
      const h = this.envTexture.image.height, maxMip = Math.log2(h) - 2;
      Object.assign(m.defines, { USE_ENV: '', ENVMAP_TYPE_CUBE_UV: '', CUBEUV_MAX_MIP: maxMip.toFixed(1),
        CUBEUV_TEXEL_HEIGHT: (1 / h).toFixed(8), CUBEUV_TEXEL_WIDTH: (1 / (3 * Math.max(2 ** maxMip, 7 * 16))).toFixed(8) });
    }
    m.needsUpdate = true;
  }

  allocBonds(capacity){
    if(this.bonds){ this.world.remove(this.bonds); this.bonds.geometry.dispose(); }
    const cyl = new THREE.CylinderGeometry(1, 1, 1, this.bondSegments, 1, true);
    cyl.translate(0, 0.5, 0);
    const g = new THREE.InstancedBufferGeometry();
    g.setIndex(cyl.index);
    g.setAttribute('position', cyl.attributes.position);
    g.setAttribute('normal', cyl.attributes.normal);
    this.bondCap = capacity;
    this.aStart = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.aEnd = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.aBondColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.aBondOcc = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aStart', this.aStart); g.setAttribute('aEnd', this.aEnd);
    g.setAttribute('aColor', this.aBondColor); g.setAttribute('aOcc', this.aBondOcc);
    g.instanceCount = 0;
    this.bonds = new THREE.Mesh(g, this.bondMaterial);
    this.bonds.frustumCulled = false;
    this.world.add(this.bonds);
    this.bondPairs = new Uint32Array(0);
  }

  clear(){
    for(const m of [this.atoms, this.bonds]) if(m){ this.world.remove(m); m.geometry.dispose(); m.material.dispose(); }
    for(const l of this.labels || []){ this.world.remove(l); l.material.map.dispose(); l.material.dispose(); }
    this.atoms = this.bonds = null; this.labels = [];
  }

  /* ---------------------------------------------------------------- options */
  set(changes){
    const before = { ...this.opt };
    Object.assign(this.opt, changes);
    if(changes.rep !== undefined && changes.rep !== before.rep){
      if(changes.bonds === undefined) this.opt.bonds = REPRESENTATIONS[this.opt.rep].bonds;
      this.applyRepresentation();
    }
    if(this.atoms) this.applyOptions(before);
    return this.opt;
  }

  applyRepresentation(){
    const rep = REPRESENTATIONS[this.opt.rep];
    const radius = this.aRadius.array;
    this.slots.forEach((sl, k) => { radius[k] = rep.atom ? rep.atom(sl.symbol) : (sl.style.radius ?? 1); });
    this.aRadius.needsUpdate = true;
    this.bondMaterial.uniforms.uBondRadius.value = rep.bond;
    this.systems.forEach(s => { s.f0 = -1; });              // bonds and burial again on the next frame
  }

  applyOptions(before = {}){
    const o = this.opt, q = QUALITY[o.quality], r = this.renderer;
    if(o.tone !== before.tone){ r.toneMapping = TONE[o.tone]; this.atomMaterial.needsUpdate = this.bondMaterial.needsUpdate = true; this.post.toneChanged(); }
    if(o.env !== before.env){ this.setEnvDefines(this.atomMaterial); this.setEnvDefines(this.bondMaterial); }
    if(o.metalBonds !== before.metalBonds) this.systems.forEach(s => { s.f0 = -1; });
    const bg = new THREE.Color(BACKGROUNDS[o.background]);
    this.scene.background = bg;
    this.uniforms.uFogColor.value.set(bg.r, bg.g, bg.b);
    this.uniforms.uFogAmount.value = o.fog;
    this.uniforms.uEnvIntensity.value = { studio: 1.0, room: 1.3, hemisphere: 0.9 }[o.env];
    this.bonds.visible = o.bonds;
    this.labels.forEach(l => { l.visible = o.labels; });
    this.controls.autoRotate = o.autoRotate;
    this.controls.autoRotateSpeed = 0.8;
    if(o.quality !== before.quality) this.resize();
    this.post.setQuality(q);
  }

  resize(){
    const q = QUALITY[this.opt.quality];
    const w = this.canvas.clientWidth || innerWidth, h = this.canvas.clientHeight || innerHeight;
    const ratio = Math.min(devicePixelRatio || 1, q.ratio);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.post.setSize(Math.round(w * ratio), Math.round(h * ratio), q);
  }

  frameCamera(){
    const c = new THREE.Vector3(...this.center).multiplyScalar(SCALE);
    const radius = this.extent * SCALE * 0.5;
    const dist = radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2));
    this.controls.target.copy(c);
    this.camera.position.copy(c).add(new THREE.Vector3(0.35, 0.25, 1).normalize().multiplyScalar(dist));
    this.camera.near = Math.max(0.005, dist / 500);
    this.camera.far = dist * 8 + radius * 4;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  placeForVR(on){
    this.vr = on;
    const s = on ? 1.1 / Math.max(this.extent, 1e-3) : SCALE;   // a table-top model about 1.1 m across
    this.world.scale.setScalar(s);
    this.world.position.set(...(on ? this.center.map((v, a) => -v * s + [0, 1.1, -0.9][a]) : [0, 0, 0]));
    this.controls.enabled = !on;
    this.post.setQuality(QUALITY[this.opt.quality]);
    if(this.bonds){                                         // a headset draws every bond twice: fewer sides
      this.bondSegments = on ? 8 : 14;
      this.allocBonds(this.bondCap);
      this.systems.forEach(s => { s.f0 = -1; });
    }
  }

  /* ---------------------------------------------------------------- per frame */
  update(dt, force = false){
    const st = this.state;
    if(st.playing && !force){ st.t += dt * 7.5 * this.opt.speed; if(st.t >= this.nf) st.t -= this.nf; }
    const c = this.centers;
    let reBond = false;
    for(const s of this.systems){
      const tt = st.t % s.NF, f0 = Math.floor(tt), f1 = (f0 + 1) % s.NF, a = tt - f0;
      const b0 = f0 * s.NA * 3, b1 = f1 * s.NA * 3, Q = s.Q, D = s.DEQ, O = s.OFF, off = s.off;
      const J = 65534 / 3;
      for(let k = 0; k < s.slots.length; k++){
        const i = s.atoms[k] * 3, o = s.slots[k] * 3;
        const x0 = Q[b0 + i], x1 = Q[b1 + i], y0 = Q[b0 + i + 1], y1 = Q[b1 + i + 1], z0 = Q[b0 + i + 2], z1 = Q[b1 + i + 2];
        const w = (Math.abs(x1 - x0) > J || Math.abs(y1 - y0) > J || Math.abs(z1 - z0) > J) ? (a < 0.5 ? 0 : 1) : a;
        c[o] = (x0 + (x1 - x0) * w) * D[0] + O[0] + off[0];
        c[o + 1] = (y0 + (y1 - y0) * w) * D[1] + O[1] + off[1];
        c[o + 2] = (z0 + (z1 - z0) * w) * D[2] + O[2] + off[2];
      }
      if(s.f0 !== f0){ s.f0 = f0; reBond = true; this.topology(s, b0); }
    }
    this.aCenter.needsUpdate = true;
    if(reBond) this.collectBonds();
    this.updateBonds();
  }

  /* bonds and burial of one system at its current saved frame */
  topology(s, b0){
    const p = s.pos0, Q = s.Q, D = s.DEQ, O = s.OFF;
    for(let k = 0; k < s.slots.length; k++){
      const i = s.atoms[k] * 3;
      p[k * 3] = Q[b0 + i] * D[0] + O[0]; p[k * 3 + 1] = Q[b0 + i + 1] * D[1] + O[1]; p[k * 3 + 2] = Q[b0 + i + 2] * D[2] + O[2];
    }
    findBonds(p, s.slots.length, s.table, { metalBonds: this.opt.metalBonds }, s.cache);
    const ao = this.aAO.array;
    for(let k = 0; k < s.slots.length; k++) ao[s.slots[k]] = s.cache.open[k];
    this.aAO.needsUpdate = true;
  }

  collectBonds(){
    let total = 0;
    for(const s of this.systems) total += s.cache.pairs.length / 2;
    const pairs = new Uint32Array(total * 2);
    let at = 0;
    for(const s of this.systems){
      const pr = s.cache.pairs;
      for(let m = 0; m < pr.length; m++) pairs[at++] = s.slots[pr[m]];
    }
    if(total * 2 > this.bondCap) this.allocBonds(Math.ceil(total * 2 * 1.5));   // before storing: it starts empty
    this.bondPairs = pairs;
    const col = this.aBondColor.array, occ = this.aBondOcc.array, ac = this.atomColors, ao = this.aAO.array;
    for(let b = 0; b < total; b++){
      const i = pairs[b * 2], j = pairs[b * 2 + 1];
      col.set(ac.subarray(i * 3, i * 3 + 3), b * 6); col.set(ac.subarray(j * 3, j * 3 + 3), b * 6 + 3);
      occ[b * 2] = ao[i]; occ[b * 2 + 1] = ao[j];
    }
    this.aBondColor.needsUpdate = this.aBondOcc.needsUpdate = true;
    this.bonds.geometry.instanceCount = total * 2;
  }

  updateBonds(){
    const pairs = this.bondPairs, c = this.centers, st = this.aStart.array, en = this.aEnd.array;
    for(let b = 0; b < pairs.length / 2; b++){
      const i = pairs[b * 2] * 3, j = pairs[b * 2 + 1] * 3, o = b * 6;
      const dx = c[i] - c[j], dy = c[i + 1] - c[j + 1], dz = c[i + 2] - c[j + 2];
      if(dx * dx + dy * dy + dz * dz > MAX_BOND * MAX_BOND){   // an atom wrapped through the box: no stick across it
        for(let k = 0; k < 6; k++){ st[o + k] = c[i + (k % 3)]; en[o + k] = c[i + (k % 3)]; }
        continue;
      }
      const mx = (c[i] + c[j]) / 2, my = (c[i + 1] + c[j + 1]) / 2, mz = (c[i + 2] + c[j + 2]) / 2;
      st[o] = c[i]; st[o + 1] = c[i + 1]; st[o + 2] = c[i + 2]; en[o] = mx; en[o + 1] = my; en[o + 2] = mz;
      st[o + 3] = c[j]; st[o + 4] = c[j + 1]; st[o + 5] = c[j + 2]; en[o + 3] = mx; en[o + 4] = my; en[o + 5] = mz;
    }
    this.aStart.needsUpdate = this.aEnd.needsUpdate = true;
  }

  frame(time){
    const r = this.renderer;
    const now = performance.now();
    const dt = this.lastTime ? Math.min((now - this.lastTime) / 1000, 0.1) : 0;
    this.lastTime = now;
    if(!this.atoms || !this.ready) return;
    const t0 = performance.now();
    this.update(dt);
    if(!this.vr) this.controls.update();
    const u = this.uniforms, q = QUALITY[this.opt.quality];
    /* lights follow the viewer on a desktop, stay put in the world in VR */
    const key = new THREE.Vector3(0.45, 0.75, 0.55).normalize(), fill = new THREE.Vector3(-0.6, -0.1, 0.4).normalize();
    if(!this.vr){ key.applyQuaternion(this.camera.quaternion); fill.applyQuaternion(this.camera.quaternion); }
    u.uKeyDir.value.copy(key); u.uFillDir.value.copy(fill);
    const direct = this.vr || !q.post;
    u.uRim.value = direct ? 0.5 : q.rim;
    u.uAtomAO.value = direct ? 0.85 : q.atomAO;
    /* depth cue: from the front of the structure to its back */
    const s = this.world.scale.x, dist = this.vr ? 1.0 : this.camera.position.distanceTo(this.controls.target);
    const rad = this.extent * s * 0.6;
    u.uFog.value.set(Math.max(0, dist - rad * 0.3), dist + rad * 1.1);
    r.info.reset();
    if(direct) r.render(this.scene, this.camera);
    else this.post.render(this.scene, this.camera, { ao: this.opt.ao, outline: this.opt.outline, radius: 2.8 * s });
    this.stats.work += performance.now() - t0;
    this.stats.frames++;
    if(now - this.stats.last > 500){
      const sec = (now - this.stats.last) / 1000, fps = this.stats.frames / sec;
      this.adapt(fps);
      this.onStats?.({ fps: this.stats.frames / sec, cpuMs: this.stats.work / this.stats.frames, atoms: this.n,
                       bonds: this.bondPairs.length / 2, calls: r.info.render.calls, triangles: r.info.render.triangles,
                       step: Math.floor(this.state.t) + 1, steps: this.nf, path: direct ? 'direct' : 'post' });
      this.stats = { frames: 0, work: 0, last: now };
    }
  }

  /* step quality down after two seconds under 40 fps; never up, so a choice made by
     hand is not undone. Off in VR, where the direct path is already the cheapest. */
  adapt(fps){
    if(!this.opt.adapt || this.vr) { this.slow = 0; return; }
    this.slow = fps < 40 ? this.slow + 1 : 0;
    const order = ['low', 'medium', 'high', 'ultra'], i = order.indexOf(this.opt.quality);
    if(this.slow >= 4 && i > 0){
      this.slow = 0;
      this.set({ quality: order[i - 1] });
      this.onAdapt?.(order[i - 1]);
    }
  }

  screenshot(){
    this.frame(performance.now());
    return new Promise(done => this.canvas.toBlob(done, 'image/png'));
  }
}

/* ---------------------------------------------------------------- post-processing */
class Post {
  constructor(renderer){
    this.r = renderer;
    const depth = new THREE.DepthTexture(1, 1);
    this.beauty = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, depthTexture: depth });
    this.ao = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    this.blur = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    const quad = (fragment, uniforms, defines = {}) => new FullScreenQuad(new THREE.ShaderMaterial({
      vertexShader: SH.fullscreenVertex, fragmentShader: fragment, uniforms, defines, depthWrite: false, depthTest: false }));
    this.ssao = quad(SH.ssaoFragment, { tDepth: { value: depth }, uProj: { value: new THREE.Matrix4() },
      uInvProj: { value: new THREE.Matrix4() }, uTexel: { value: new THREE.Vector2() }, uRadius: { value: 0.2 },
      uBias: { value: 0.002 }, uPower: { value: 2.2 }, uKernel: { value: hemisphereKernel(16) } }, { KERNEL: 16 });
    this.blurQ = quad(SH.blurFragment, { tAO: { value: null }, tDepth: { value: depth }, uDir: { value: new THREE.Vector2() },
      uNear: { value: 0.1 }, uFar: { value: 100 } });
    this.comp = quad(SH.compositeFragment, { tColor: { value: this.beauty.texture }, tDepth: { value: depth },
      tAO: { value: this.ao.texture }, uTexel: { value: new THREE.Vector2() }, uNear: { value: 0.1 }, uFar: { value: 100 },
      uAO: { value: 1 }, uOutline: { value: 0.5 }, uOutlineColor: { value: new THREE.Color('#14151b') } });
    this.comp.material.toneMapped = true;
  }
  toneChanged(){ this.comp.material.needsUpdate = true; }
  setQuality(q){
    this.q = q;
    if(q.kernel && this.ssao.material.defines.KERNEL !== q.kernel){
      this.ssao.material.defines.KERNEL = q.kernel;
      this.ssao.material.uniforms.uKernel.value = hemisphereKernel(q.kernel);
      this.ssao.material.needsUpdate = true;
    }
  }
  setSize(w, h, q){
    this.w = w; this.h = h;
    this.beauty.setSize(w, h);
    const s = q.aoScale || 0.5;
    this.ao.setSize(Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s)));
    this.blur.setSize(this.ao.width, this.ao.height);
  }
  render(scene, camera, { ao, outline, radius }){
    const r = this.r, q = this.q;
    r.setRenderTarget(this.beauty);
    r.render(scene, camera);
    const useAO = q.kernel > 0 && ao > 0;
    if(useAO){
      const u = this.ssao.material.uniforms;
      u.uProj.value.copy(camera.projectionMatrix); u.uInvProj.value.copy(camera.projectionMatrixInverse);
      u.uTexel.value.set(1 / this.w, 1 / this.h); u.uRadius.value = radius; u.uBias.value = radius * 0.02;
      r.setRenderTarget(this.ao); this.ssao.render(r);
      const b = this.blurQ.material.uniforms;
      b.uNear.value = camera.near; b.uFar.value = camera.far;
      b.tAO.value = this.ao.texture; b.uDir.value.set(1 / this.ao.width, 0);
      r.setRenderTarget(this.blur); this.blurQ.render(r);
      b.tAO.value = this.blur.texture; b.uDir.value.set(0, 1 / this.ao.height);
      r.setRenderTarget(this.ao); this.blurQ.render(r);
    }
    const c = this.comp.material.uniforms;
    c.uTexel.value.set(1 / this.w, 1 / this.h); c.uNear.value = camera.near; c.uFar.value = camera.far;
    c.uAO.value = useAO ? ao : 0; c.uOutline.value = outline;
    r.setRenderTarget(null);
    this.comp.render(r);
  }
}

/* A photographer's studio for the reflections: bright sky, neutral horizon, darker
   floor, and three softboxes. Metals mirror it as soft highlights instead of the dark
   walls of a room. Values above 1 are fine: it is prefiltered in half float. */
function studioScene(){
  const s = new THREE.Scene();
  s.add(new THREE.Mesh(new THREE.SphereGeometry(20, 48, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec3 vDir;
      void main(){
        float y = normalize(vDir).y;
        vec3 top = vec3(1.05, 1.07, 1.12), horizon = vec3(0.62, 0.63, 0.66), ground = vec3(0.16, 0.155, 0.15);
        vec3 c = y > 0.0 ? mix(horizon, top, pow(y, 0.55)) : mix(horizon, ground, pow(-y, 0.6));
        gl_FragColor = vec4(c, 1.0);
      }` })));
  const softbox = (w, h, pos, power) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(power, power, power * 0.97), side: THREE.DoubleSide }));
    m.position.set(...pos);
    m.lookAt(0, 0, 0);
    s.add(m);
  };
  softbox(12, 6, [2, 14, 8], 7.0);                         // key, above and in front
  softbox(6, 9, [-15, 4, 4], 2.6);                         // fill, left
  softbox(5, 10, [12, 3, -12], 3.2);                       // rim, right and behind
  return s;
}

function makeLabel(text, size){
  const pad = 16, f = 64, c = document.createElement('canvas'), g = c.getContext('2d');
  g.font = `600 ${f}px ui-sans-serif,system-ui,sans-serif`;
  c.width = Math.ceil(g.measureText(text).width) + pad * 2; c.height = f + pad * 2;
  const g2 = c.getContext('2d');
  g2.font = `600 ${f}px ui-sans-serif,system-ui,sans-serif`;
  g2.fillStyle = 'rgba(255,255,255,0.86)'; g2.fillRect(0, 0, c.width, c.height);
  g2.fillStyle = '#15171b'; g2.textBaseline = 'top'; g2.fillText(text, pad, pad);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  const h = size * 1.6;
  sp.scale.set(h * c.width / c.height, h, 1);
  return sp;
}
