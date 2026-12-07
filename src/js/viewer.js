/* MD explorer — rendering, playback and locomotion.
   boot(S, buffers) takes a scene document (see lib/scene.js) and one Int16Array per
   trajectory file; how those are obtained (fetch, upload, inlined in a standalone
   page) is the page's business. It returns a handle that the editor drives. */
import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { sceneBounds, startView, boxStyle, geometrySettings, DEFAULT_SCALE, DEFAULT_BACKGROUND } from './lib/scene.js';
import { elementName, elementMass, atomicNumber, elementStyle } from './lib/elements.js';
import { createReps } from './reps.js';
import { makeSystems, buildAtomMeshes, interpolate, writeInstances } from './trajectory.js';

export function boot(S, buffers){
const el = id => document.getElementById(id);
const setText = (id, text) => { const e = el(id); if(e) e.textContent = text; };
/* small preferences of this device (a folded panel); storage may be missing or blocked */
function remember(key, value){
  try{
    if(value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  }catch{ return null; }
}

/* ---------- renderer / scene ---------- */
const canvas = document.getElementById('cv');
const renderer = new THREE.WebGLRenderer({canvas, antialias:true, xrCompatible:true,
                                          powerPreference:'high-performance'});
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight, false);
if('outputColorSpace' in renderer) renderer.outputColorSpace = THREE.SRGBColorSpace;
else if('outputEncoding' in renderer) renderer.outputEncoding = THREE.sRGBEncoding;
renderer.xr.enabled = true;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xcfd2d6);
const fog = new THREE.Fog(0xcfd2d6, 120, 400);   // switched off while the view is orthographic
scene.fog = fog;

const camera = new THREE.PerspectiveCamera(65, innerWidth/innerHeight, 0.05, 1000);
const player = new THREE.Group();          // locomotion rig: holds camera + controllers
player.add(camera);
scene.add(player);

/* environment map so the metallic zinc reflects something (matches the white studio world) */
(function(){
  const c = document.createElement('canvas'); c.width=256; c.height=128;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0,0,0,128);
  grad.addColorStop(0,'#ffffff'); grad.addColorStop(0.48,'#eceef1');
  grad.addColorStop(0.52,'#c8ccd2'); grad.addColorStop(1,'#9aa0a8');
  g.fillStyle=grad; g.fillRect(0,0,256,128);
  g.fillStyle='rgba(255,255,255,0.95)'; g.beginPath(); g.ellipse(70,26,42,16,0,0,7); g.fill();
  g.fillStyle='rgba(255,255,255,0.6)';  g.beginPath(); g.ellipse(190,40,30,12,0,0,7); g.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  const pm = new THREE.PMREMGenerator(renderer); pm.compileEquirectangularShader();
  scene.environment = pm.fromEquirectangular(tex).texture;
  tex.dispose(); pm.dispose();
})();

scene.add(new THREE.HemisphereLight(0xffffff, 0x9098a5, 1.15));
const key = new THREE.DirectionalLight(0xffffff, 2.0);
key.position.set(28, 46, 24); scene.add(key);
const rim = new THREE.DirectionalLight(0xdfe6ff, 0.7);
rim.position.set(-30, 18, -34); scene.add(rim);

/* ---------- world ---------- */
const world = new THREE.Group();
scene.add(world);

const floor = new THREE.GridHelper(400, 80, 0x8d939c, 0xb9bec6);
floor.material.transparent = true; floor.material.opacity = 0.5;
scene.add(floor);

const SEG = [[20,14],[12,9]];   // [big atoms],[small atoms]
/* one sphere per level of detail, shared by every mesh: a set of hundreds of structures
   would otherwise build thousands of identical geometries on every edit */
const spheres = [];
const sphere = k => spheres[k] || (spheres[k] = new THREE.SphereGeometry(1, SEG[k][0], SEG[k][1]));
let systems = [], meshes = [], labels = [], boxes = [], reps = [], props = [], NF = 1, even = true, extent = 1;
let marks = [];                    // highlights a visitor sets by clicking atoms; not saved
let bgTexture = null;

/* the simulation cell as twelve edges: origin o, vectors a, b, c */
const BOX_EDGES = [[0,1],[0,2],[0,4],[1,3],[1,5],[2,3],[2,6],[3,7],[4,5],[4,6],[5,7],[6,7]];
/* Drawn as the scene's box style says: WebGL lines are one pixel wide whatever is asked,
   so a width above 0 uses three.js's wide lines, sized in Å like the atoms. */
const lineResolution = new THREE.Vector2(innerWidth, innerHeight), lineScale = new THREE.Vector3();
function cellBox(cell){
  const [a, b, c] = cell.vectors, o = cell.origin;
  const corner = k => [0,1,2].map(i => o[i] + (k&1 ? a[i] : 0) + (k&2 ? b[i] : 0) + (k&4 ? c[i] : 0));
  const pos = new Float32Array(BOX_EDGES.length * 6);
  BOX_EDGES.forEach(([p, q], e) => { pos.set(corner(p), e*6); pos.set(corner(q), e*6 + 3); });
  const st = boxStyle(S, Math.max(...cell.vectors.map(v => Math.hypot(...v))));
  const dashed = st.line === 'dashed' || st.line === 'dotted';
  if(st.width > 0){
    const geo = new LineSegmentsGeometry().setPositions(pos);
    const mat = new LineMaterial({color: st.color, linewidth: st.width, worldUnits: true, dashed,
                                  dashSize: st.dash || 1, gapSize: st.gap || 1, resolution: lineResolution});
    const line = new LineSegments2(geo, mat);
    if(dashed) line.computeLineDistances();
    /* the wide-line shader measures width in the room, not in the structure: follow the
       scene's scale, which a visitor changes by resizing it */
    line.onBeforeRender = () => { mat.linewidth = st.width * line.getWorldScale(lineScale).x; };
    return line;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = dashed
    ? new THREE.LineDashedMaterial({color: st.color, transparent: true, opacity: 0.85, dashSize: st.dash, gapSize: st.gap})
    : new THREE.LineBasicMaterial({color: st.color, transparent: true, opacity: 0.75});
  const line = new THREE.LineSegments(geo, mat);
  if(dashed) line.computeLineDistances();
  return line;
}

/* One group per trajectory, turned about its middle and moved by its offset; inside
   it one InstancedMesh per look, plus whatever reps.js draws (bonds, polyhedra,
   surfaces). The trajectory's own coordinates hold inside the inner group. */
function build(){
  for(const m of meshes) m.im.material.dispose();          // the sphere geometries are shared, kept
  for(const sp of labels) sp.material.dispose();           // the label textures are cached, see labelTexture
  for(const b of boxes){ b.geometry.dispose(); b.material.dispose(); }
  for(const r of reps) r.dispose();
  for(const o of props) o.traverse(x => { if(x.isMesh && x.userData.own) x.material.dispose(); });
  world.clear();
  meshes = []; labels = []; boxes = []; reps = []; props = [];
  const usedText = new Set();

  systems = makeSystems(S, buffers);                         // atoms and their motion: trajectory.js
  S.systems.forEach((sys, si) => {
    const g = systems[si].g;
    world.add(systems[si].outer);
    if(sys.cell && sys.cell.visible !== false && (S.box || {}).line !== 'hidden'){
      const box = cellBox(sys.cell);
      g.add(box);
      boxes.push(box);
    }
  });
  NF = Math.max(...systems.map(s=>s.NF));
  even = systems.every(s=>s.NF === NF);
  const {lo, hi} = sceneBounds(S);
  extent = Math.max(hi[0]-lo[0], hi[1]-lo[1], hi[2]-lo[2]);

  const shown = marks.length ? {...S, styles:[...(S.styles || []), ...marks]} : S;
  const built = buildAtomMeshes(shown, systems, sphere);
  meshes = built.meshes;
  const legend = built.legend;
  const geo = geometrySettings(S);                          // thresholds of bonds, hydrogen bonds, polyhedra
  reps = systems.map(sys => createReps(sys.g, sys, geo));
  for(const o of S.objects || []) props.push(placeObject(o));

  for(const l of S.labels || []){
    const sp = makeLabel(l.text, l.size || 2, usedText);
    sp.position.fromArray(l.p);
    world.add(sp);
    labels.push(sp);
  }

  /* a plain colour, or a gradient from the top colour down to background2 */
  const v = S.view || {}, top = new THREE.Color(v.background || DEFAULT_BACKGROUND);
  if(bgTexture){ bgTexture.dispose(); bgTexture = null; }
  if(v.background2){
    const c = document.createElement('canvas'); c.width = 2; c.height = 256;
    const g = c.getContext('2d'), grad = g.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, v.background || DEFAULT_BACKGROUND); grad.addColorStop(1, v.background2);
    g.fillStyle = grad; g.fillRect(0, 0, 2, 256);
    bgTexture = new THREE.CanvasTexture(c);
    bgTexture.colorSpace = THREE.SRGBColorSpace;
    scene.background = bgTexture;
    fog.color.copy(top).lerp(new THREE.Color(v.background2), 0.5);
  }else{
    scene.background = top;
    fog.color.copy(top);
  }
  for(const [text, t] of labelTextures) if(!usedText.has(text)){ t.tex.dispose(); labelTextures.delete(text); }
  lastLegend = legend;
  drawHud(legend);
}
let lastLegend = new Map();

/* ---------- 3D objects: STL and glTF models placed in the scene ---------- */
/* parsed once per file; every rebuild places a copy */
const modelCache = new Map();
function parseModel(o){
  if(modelCache.has(o.file)) return modelCache.get(o.file);
  const bytes = buffers[o.file];
  const job = !bytes ? Promise.reject(new Error('missing')) : (() => {
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    if(o.format === 'stl'){
      const geo = new STLLoader().parse(ab);
      geo.computeVertexNormals();                          // many exporters write zero normals
      return Promise.resolve(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({color:0xb9bdc6, roughness:0.55, metalness:0.1})));
    }
    return new Promise((ok, no) => new GLTFLoader().parse(ab, '', g => ok(g.scene), no));
  })();
  modelCache.set(o.file, job);
  return job;
}
function placeObject(o){
  const holder = new THREE.Group();
  holder.position.fromArray(o.p);
  const r = (o.rot || [0,0,0]).map(d => THREE.MathUtils.degToRad(d));
  holder.rotation.set(r[0], r[1], r[2], 'ZYX');
  holder.scale.setScalar(o.scale || 1);
  world.add(holder);
  parseModel(o).then(model => {
    if(!holder.parent) return;                                 // rebuilt meanwhile
    const copy = model.clone(true);
    copy.traverse(m => {
      if(!m.isMesh) return;
      m.material = m.material.clone();
      m.userData.own = true;
      if(o.color && m.material.color) m.material.color.set(o.color);
      const a = o.opacity ?? 1;
      if(a < 1){ m.material.transparent = true; m.material.opacity = a; m.material.depthWrite = false; m.material.side = THREE.DoubleSide; }
    });
    holder.add(copy);
  }).catch(() => {});
  return holder;
}

/* the 2D interface is filled from the scene; text goes in as text, never as markup */
function drawHud(legend){
  setText('title', S.title || 'Untitled scene');
  setText('subtitle', S.subtitle || '');
  setText('about', [S.description, S.author && `— ${S.author}`].filter(Boolean).join(' '));
  setText('eyebrow', NF > 1 ? `Trajectory · ${NF.toLocaleString('en')} steps`
                    : S.systems.length > 1 ? `${S.systems.length.toLocaleString('en')} structures` : 'Structure');
  /* a public scene says how it may be reused, in the hub and in an exported page alike */
  const hud = el('hud');
  let lic = el('licence');
  if(hud && !lic){
    lic = document.createElement('a'); lic.id = 'licence'; lic.className = 'licence';
    lic.target = '_blank'; lic.rel = 'noopener';
    hud.insertBefore(lic, el('cells'));
  }
  if(lic){
    const cc = S.listed === true && S.licence === 'CC-BY-4.0';
    const doi = S.keywords && S.keywords.doi;
    lic.hidden = !cc;
    lic.href = 'https://creativecommons.org/licenses/by/4.0/';
    lic.textContent = cc ? `CC BY 4.0 · cite ${S.author || 'the author'}${doi ? `, doi:${doi}` : ''}` : '';
  }
  const cells = el('cells');
  if(cells){
    const list = S.cells || (S.systems.length>1 && S.systems.length<=6 ? S.systems.map(s=>({title:s.name || s.id})) : []);
    cells.replaceChildren(...list.map(c=>{
      const d = document.createElement('div'); d.className = 'cell';
      const b = document.createElement('b'); b.textContent = c.title || '';
      const n = document.createElement('span'); n.textContent = c.note || '';
      d.append(b, n);
      return d;
    }));
    cells.style.display = list.length ? '' : 'none';
    cells.style.gridTemplateColumns = `repeat(${Math.min(list.length, 3) || 1},1fr)`;
  }
  const lg = el('legend');
  if(lg) lg.replaceChildren(...[...legend].map(([name, color])=>{
    const row = document.createElement('span');
    const sw = document.createElement('i'); sw.className = 'sw'; sw.style.background = color;
    row.append(sw, name);
    return row;
  }));
}

/* a label's text drawn once and reused while it stays in the scene */
const labelTextures = new Map();
function labelTexture(text){
  let t = labelTextures.get(text);
  if(t) return t;
  const pad=16, f=64;
  const c=document.createElement('canvas'); const g=c.getContext('2d');
  g.font=`600 ${f}px ui-sans-serif,system-ui,sans-serif`;
  c.width = Math.ceil(g.measureText(text).width)+pad*2; c.height=f+pad*2;
  const g2=c.getContext('2d');
  g2.font=`600 ${f}px ui-sans-serif,system-ui,sans-serif`;
  g2.fillStyle='rgba(255,255,255,0.82)';
  g2.fillRect(0,0,c.width,c.height);
  g2.fillStyle='#15171b'; g2.textBaseline='top'; g2.fillText(text,pad,pad);
  const tex=new THREE.CanvasTexture(c);
  if('colorSpace' in tex) tex.colorSpace = THREE.SRGBColorSpace;
  t = {tex, aspect: c.width/c.height};
  labelTextures.set(text, t);
  return t;
}
function makeLabel(text, size, used){
  const {tex, aspect} = labelTexture(text);
  if(used) used.add(text);
  const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:tex, transparent:true, depthWrite:false}));
  const h = size*1.6;
  sp.scale.set(h*aspect,h,1);
  return sp;
}

/* ---------- playback ---------- */
const view0 = S.view || {};
const state = {playing:true, speed:view0.speed || 1, t:0, fps:30, scale:view0.scale || DEFAULT_SCALE};
const SCALES = [0.06, 0.25, 1.0];
function setScale(s){
  state.scale = s;
  world.scale.setScalar(s);
  world.position.set(0,0,0);
  world.updateMatrixWorld();
  const r = extent*s;                                 // keep a big structure out of the fog and on the grid
  fog.near = Math.max(120, 1.5*r);
  fog.far = Math.max(400, 5*r);
  floor.scale.setScalar(Math.max(1, r/100));
}
/* each trajectory loops on its own length, so unequal ones stay in motion */
function applyFrame(t){
  interpolate(systems, t, (si, fresh) => {
    if(fresh) reps[si].topology(S.hbonds === true);   // a new saved frame
    reps[si].follow();
  });
  writeInstances(meshes);
}

/* ---------- view helpers ---------- */
/* Back to the start: the saved view if there is one (walking or orbiting). Without
   one, a browser (desktop or phone) orbits the whole structure, and a headset walks:
   walking is only where a browser starts when the author saved a walking view.
   `walking` (R while walking) goes back to the automatic start of a walk instead. In VR
   the headset owns the camera, so a saved heading turns the rig instead, and VR always
   walks in perspective. */
const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches;
function resetView(walking = false){
  const saved = S.view || {};
  const vr = renderer.xr.isPresenting;
  if(vr) setModes('walk', false);
  else if(saved.mode === 'orbit'){
    if(saved.orbit) Object.assign(orbit, {target:new THREE.Vector3().fromArray(saved.orbit.target),
                                          dist:saved.orbit.dist, yaw:saved.orbit.yaw, pitch:saved.orbit.pitch});
    else frameAll();
    setModes('orbit', !!saved.ortho, true);
    return;
  }
  else if(saved.player || saved.mode === 'walk') setModes('walk', false);   // the author chose to start walking
  else if(!walking){ frameAll(); setModes('orbit', view.mode === 'orbit' && view.ortho, true); return; }
  const v = startView(S, state.scale);
  player.position.fromArray(v.player);
  if(vr && v.auto) player.position.y = 0;             // in a headset, start standing on the floor
  player.rotation.set(0, vr ? v.yaw : 0, 0);
  camera.position.set(0, 1.6, 0);
  camera.rotation.set(0,0,0);
  yaw = vr ? 0 : v.yaw; pitch = vr ? 0 : v.pitch;
}
const r4 = x => Math.round(x*1e4)/1e4;
function getView(){
  if(view.mode === 'orbit')
    return {scale:state.scale, speed:state.speed, mode:'orbit', ortho:view.ortho,
            orbit:{target:orbit.target.toArray().map(r4), dist:r4(orbit.dist), yaw:r4(orbit.yaw), pitch:r4(orbit.pitch)}};
  return {scale:state.scale, player:player.position.toArray(), yaw, pitch, speed:state.speed,
          mode:'walk', ortho:false};
}

/* ---------- desktop controls ---------- */
let yaw=0, pitch=0, dragging=false, px=0, py=0;
const nav = {look:true, inspect:true};                // the editor turns look off while dragging a gizmo, and inspect off
const keys = Object.create(null);
const typing = e => (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== 'range') || e.target.isContentEditable;
/* one saved step back or forward, and stay there */
function step(d){
  state.playing = false;
  state.t = ((Math.floor(state.t % NF) + d) % NF + NF) % NF;
}
addEventListener('keydown', e=>{
  if(typing(e)) return;
  keys[e.code]=true;
  if(e.code==='Space'){ state.playing=!state.playing; e.preventDefault(); }
  if((e.code==='ArrowLeft' || e.code==='ArrowRight') && e.target.type !== 'range'){   // the timeline steps by itself
    step(e.code==='ArrowLeft' ? -1 : 1); e.preventDefault();
  }
  if(e.code==='KeyR'){ if(view.mode === 'orbit') frameAll(); else resetView(true); }
  if(e.code==='KeyO') setModes(view.mode === 'orbit' ? 'walk' : 'orbit', false);
  if(e.code==='KeyP' || e.code==='Numpad5') setModes('orbit', !view.ortho);
  const axisView = {Numpad1:[0, 0], Numpad3:[Math.PI/2, 0], Numpad7:[0, Math.PI/2]}[e.code];
  if(axisView){                                        // front, right, top; with Ctrl the opposite side
    const [y, p] = axisView, flip = e.ctrlKey;
    setModes('orbit', view.ortho);
    orbit.yaw = y + (flip && !p ? Math.PI : 0);
    orbit.pitch = flip && p ? -p : p;
    e.preventDefault();
  }
  if(e.code==='KeyH') toggleClean();
  if(e.code==='Escape') closeInspector();
  if(e.code==='Digit1') setScale(SCALES[0]);
  if(e.code==='Digit2') setScale(SCALES[1]);
  if(e.code==='Digit3') setScale(SCALES[2]);
});
addEventListener('keyup', e=>{ keys[e.code]=false; });
let panning = false;
/* Fingers: one drags as the mouse does; two pinch to zoom (or, walking, to move
   forward and back) and slide to pan (or, walking, to step sideways). */
const touches = new Map();
let pinch = null, downAt = null;
const pinchState = () => {
  const [a, b] = [...touches.values()];
  return {d: Math.hypot(a.x-b.x, a.y-b.y), x: (a.x+b.x)/2, y: (a.y+b.y)/2};
};
canvas.addEventListener('pointerdown', e=>{
  downAt = {x:e.clientX, y:e.clientY, n:touches.size};
  if(e.pointerType === 'touch'){
    touches.set(e.pointerId, {x:e.clientX, y:e.clientY});
    if(touches.size === 2){ pinch = pinchState(); dragging = false; return; }
  }
  if(!nav.look) return;
  dragging=true; px=e.clientX; py=e.clientY;
  panning = e.button === 2 || e.shiftKey;            // right or shift-drag pans the orbit; left or middle turns
});
addEventListener('pointerup', e=>{
  dragging=false;
  touches.delete(e.pointerId);
  if(touches.size < 2) pinch = null;
});
addEventListener('pointercancel', e=>{ touches.delete(e.pointerId); pinch = null; dragging = false; });
/* a click that did not drag asks what the atom is */
canvas.addEventListener('pointerup', e=>{
  const d = downAt; downAt = null;
  if(!nav.inspect || !d || d.n > 0 || Math.hypot(e.clientX-d.x, e.clientY-d.y) > 5) return;
  const hit = pick(e.clientX, e.clientY);
  if(hit) openInspector(hit.system, hit.atom); else closeInspector();
});
addEventListener('pointermove', e=>{
  if(e.pointerType === 'touch' && touches.has(e.pointerId)){
    touches.set(e.pointerId, {x:e.clientX, y:e.clientY});
    if(pinch && touches.size >= 2 && nav.look){
      const now = pinchState(), k = pinch.d / Math.max(now.d, 1), mx = now.x - pinch.x, my = now.y - pinch.y;
      if(view.mode === 'orbit'){
        orbit.dist = Math.max(0.5, Math.min(1e4, orbit.dist * k));
        panOrbit(mx, my);
      }else{
        const step = (now.d - pinch.d) * 0.02 * Math.max(state.scale, 0.06) * 9;
        player.position.x += -Math.sin(yaw)*step - Math.cos(yaw)*mx*0.01;
        player.position.z += -Math.cos(yaw)*step + Math.sin(yaw)*mx*0.01;
        player.position.y += my*0.01;
      }
      pinch = now;
      return;
    }
  }
  if(!dragging || !nav.look) return;
  const dx = e.clientX-px, dy = e.clientY-py;
  px=e.clientX; py=e.clientY;
  if(view.mode === 'orbit'){
    if(panning) panOrbit(dx, dy);
    else{
      orbit.yaw   -= dx*0.006;
      orbit.pitch = Math.max(-1.5697, Math.min(1.5697, orbit.pitch + dy*0.006));
    }
    return;
  }
  yaw   -= dx*0.0032;
  pitch -= dy*0.0032;
  pitch = Math.max(-1.5, Math.min(1.5, pitch));
});
canvas.addEventListener('contextmenu', e=>{ if(view.mode === 'orbit') e.preventDefault(); });
canvas.addEventListener('wheel', e=>{
  if(view.mode !== 'orbit' || renderer.xr.isPresenting) return;
  e.preventDefault();
  orbit.dist = Math.max(0.5, Math.min(1e4, orbit.dist * Math.exp(e.deltaY * 0.0012)));
}, {passive:false});
function desktopMove(dt){
  const sp = (keys['ShiftLeft'] || keys['ShiftRight'] ? 48 : 9) * Math.max(state.scale,0.06) * dt;   // Shift: sprint
  const f = (keys['KeyW']?1:0)-(keys['KeyS']?1:0);
  const r = (keys['KeyD']?1:0)-(keys['KeyA']?1:0);
  const u = (keys['KeyE']?1:0)-(keys['KeyQ']?1:0);
  if(f||r){
    player.position.x += (Math.sin(yaw)*-f + Math.cos(yaw)*r)*sp;
    player.position.z += (Math.cos(yaw)*-f - Math.sin(yaw)*r)*sp;
  }
  player.position.y += u*sp;
  camera.rotation.set(pitch, yaw, 0, 'YXZ');
}

/* ---------- orbit camera and orthographic projection ---------- */
/* Orbiting looks at a target point from a distance, as in Blender. Target and distance
   are in Å, scene coordinates, so the view does not change with the scale presets.
   The orthographic camera shows what a perspective camera at that distance would
   frame at the target, so switching projection keeps the structure the same size. */
const view = {mode:'walk', ortho:false};
const orbit = {target:new THREE.Vector3(), dist:50, yaw:0, pitch:0.3};
const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 4000);
player.add(ortho);
const activeCamera = () => view.ortho && !renderer.xr.isPresenting ? ortho : camera;
const halfView = () => Math.tan(THREE.MathUtils.degToRad(camera.fov/2));

function frameAll(){
  const {lo, hi} = sceneBounds(S);
  orbit.target.set((lo[0]+hi[0])/2, (lo[1]+hi[1])/2, (lo[2]+hi[2])/2);
  const r = Math.hypot(hi[0]-lo[0], hi[1]-lo[1], hi[2]-lo[2]) / 2;
  orbit.dist = Math.max(1, r / Math.min(halfView(), halfView()*camera.aspect) * 1.05);
}
/* move the target in the view plane, so the grabbed point follows the pointer */
function panOrbit(dx, dy){
  const perPixel = 2 * orbit.dist * halfView() / canvas.clientHeight;
  const q = activeCamera().quaternion;
  orbit.target.addScaledVector(new THREE.Vector3(1,0,0).applyQuaternion(q), -dx*perPixel);
  orbit.target.addScaledVector(new THREE.Vector3(0,1,0).applyQuaternion(q),  dy*perPixel);
}
const toEye = new THREE.Vector3(), aim = new THREE.Vector3();
function applyOrbit(){
  if(inspected && inspected.follow) orbit.target.copy(atomInScene(inspected.system, inspected.atom, tmpV));
  const s = state.scale, cp = Math.cos(orbit.pitch);
  toEye.set(Math.sin(orbit.yaw)*cp, Math.sin(orbit.pitch), Math.cos(orbit.yaw)*cp);   // target -> camera
  aim.copy(orbit.target).multiplyScalar(s);
  player.position.set(0,0,0); player.rotation.set(0,0,0);
  camera.position.copy(aim).addScaledVector(toEye, orbit.dist*s);
  camera.lookAt(aim);
  const reach = extent*s*2 + 1;                       // stand well back: an orthographic view must not clip
  ortho.position.copy(aim).addScaledVector(toEye, orbit.dist*s + reach);
  ortho.lookAt(aim);
  const h = orbit.dist*s*halfView(), w = h*camera.aspect;
  ortho.left = -w; ortho.right = w; ortho.top = h; ortho.bottom = -h;
  ortho.near = 0.01; ortho.far = orbit.dist*s + 2*reach;
  ortho.updateProjectionMatrix();
}

/* Walking hands over to orbiting about the middle of the scene, seen from where the
   visitor stands; orbiting hands back with the visitor where the orbit camera was.
   The orthographic view is only offered while orbiting. `keep` leaves a just-restored
   orbit alone instead of deriving one from where the walker stands. */
function setModes(mode, orthographic, keep = false){
  if(renderer.xr.isPresenting){ mode = 'walk'; orthographic = false; }
  if(mode === 'walk') orthographic = false;
  if(mode !== view.mode){
    if(mode === 'orbit' && !keep){
      const eye = camera.getWorldPosition(new THREE.Vector3()).divideScalar(state.scale);
      frameAll();
      const d = eye.sub(orbit.target), len = d.length();
      if(len > 1e-6){
        orbit.dist = len;
        orbit.yaw = Math.atan2(d.x, d.z);
        orbit.pitch = Math.max(-1.5697, Math.min(1.5697, Math.asin(d.y/len)));
      }
    }else if(mode === 'walk'){
      applyOrbit();
      player.position.copy(camera.position).sub(new THREE.Vector3(0, 1.6, 0));
      player.rotation.set(0,0,0);
      camera.position.set(0, 1.6, 0);
      yaw = orbit.yaw; pitch = -orbit.pitch;
    }
    view.mode = mode;
  }
  view.ortho = orthographic;
  if(view.mode === 'orbit') applyOrbit();
  drawModes();
  if(nav.onCamera) nav.onCamera(activeCamera());
}

/* the two toggles and the key list, inside the HUD if the page has one */
const modeBar = (function(){
  const hud = el('hud');
  if(!hud) return null;
  const bar = document.createElement('div'); bar.className = 'modes';
  const group = (label, items) => {
    const g = document.createElement('div'); g.className = 'seg'; g.setAttribute('role', 'group');
    g.setAttribute('aria-label', label);
    for(const [text, title, act] of items){
      const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.title = title;
      b.onclick = act; g.append(b);
    }
    bar.append(g);
    return g;
  };
  const navGroup = group('Navigation', [
    ['Walk', 'Walk through the scene (O)', ()=>setModes('walk', false)],
    ['Orbit', 'Orbit around the structure, as in Blender (O)', ()=>setModes('orbit', view.ortho)]]);
  const projGroup = group('Projection', [
    ['Perspective', 'Perspective projection (P)', ()=>setModes(view.mode, false)],
    ['Orthographic', 'Orthographic projection; switches to orbiting (P)', ()=>setModes('orbit', true)]]);
  /* the key list folds away under "Controls"; whether it is open is remembered on this device */
  const keysEl = hud.querySelector('.keys');
  let keysBox = keysEl;
  if(keysEl){
    keysBox = document.createElement('details'); keysBox.className = 'keysbox';
    const sum = document.createElement('summary'); sum.textContent = 'Controls';
    keysEl.replaceWith(keysBox);
    keysBox.append(sum, keysEl);
    keysBox.open = remember('hub.keys') === '1';
    keysBox.addEventListener('toggle', () => remember('hub.keys', keysBox.open ? '1' : '0'));
  }
  hud.insertBefore(bar, keysBox);
  return {bar, navGroup, projGroup, keysEl};
})();

/* ---------- the panel's head: back to the hub, fold the panel ---------- */
const SVG = d => `<svg viewBox="0 0 16 16" aria-hidden="true">${d}</svg>`;
(function(){
  const hud = el('hud'), eyebrow = el('eyebrow');
  if(!hud || !eyebrow) return;
  const top = document.createElement('div'); top.className = 'hudtop';
  hud.insertBefore(top, eyebrow);
  top.append(eyebrow);
  if(/^\/v\//.test(location.pathname)){                 // a scene of the hub: a way back to the gallery
    const home = document.createElement('a'); home.className = 'home'; home.href = '/'; home.textContent = 'Gallery';
    home.title = 'All scenes of the Atomistic Hub';
    top.append(home);
  }
  const fold = document.createElement('button');
  fold.type = 'button'; fold.className = 'fold';
  fold.innerHTML = SVG('<path d="M4 10l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>');
  const set = min => {
    document.body.classList.toggle('hudmin', min);
    fold.setAttribute('aria-expanded', String(!min));
    fold.setAttribute('aria-label', min ? 'Show the scene details' : 'Fold the panel');
    fold.title = min ? 'Show the scene details' : 'Fold the panel';
  };
  const saved = remember('hub.hudmin');
  set(saved ? saved === '1' : coarse);                  // a phone starts folded: the scene first
  fold.onclick = () => { const min = !document.body.classList.contains('hudmin'); set(min); remember('hub.hudmin', min ? '1' : '0'); };
  top.append(fold);
  /* a mouse click should not leave the focus on a button, or the next space bar presses it again */
  hud.addEventListener('click', e => { const b = e.target.closest('button,select'); if(b && e.detail) b.blur(); });
})();

/* ---------- playback: play / pause, the timeline, the speed ---------- */
const transport = (function(){
  const hud = el('hud'), stat = el('stat');
  if(!hud || !stat) return null;
  const wrap = document.createElement('div'); wrap.className = 'transport';
  const play = document.createElement('button'); play.type = 'button'; play.className = 'play';
  play.onclick = () => { state.playing = !state.playing; sync(); };
  const scrub = document.createElement('input');
  Object.assign(scrub, {type: 'range', min: '0', step: '1', value: '0'});
  scrub.setAttribute('aria-label', 'Step of the trajectory');
  let resume = false;                                   // dragging pauses; letting go plays on if it was playing
  scrub.addEventListener('pointerdown', () => { resume = state.playing; state.playing = false; });
  scrub.addEventListener('input', () => { state.t = +scrub.value; if(!resume) state.playing = false; sync(); });
  scrub.addEventListener('change', () => { if(resume) state.playing = true; resume = false; sync(); });
  const speed = document.createElement('select');
  speed.setAttribute('aria-label', 'Playback speed'); speed.title = 'Playback speed';
  for(const v of [0.25, 0.5, 1, 2, 4]) speed.append(new Option(`${v}×`, String(v)));
  speed.onchange = () => { state.speed = +speed.value; };
  wrap.append(play, scrub, speed);
  const bar = el('bar');
  if(bar) bar.hidden = true;                            // the timeline replaces the thin progress line
  hud.insertBefore(wrap, stat);
  let shown = null;
  function sync(){
    const many = NF > 1;
    wrap.hidden = !many;
    if(!many) return;
    if(shown !== state.playing){
      shown = state.playing;
      play.innerHTML = state.playing ? SVG('<rect x="3.5" y="2.5" width="3.2" height="11" rx="1"/><rect x="9.3" y="2.5" width="3.2" height="11" rx="1"/>')
                                     : SVG('<path d="M4.5 2.6v10.8a.8.8 0 0 0 1.2.7l8.6-5.4a.8.8 0 0 0 0-1.4L5.7 1.9a.8.8 0 0 0-1.2.7z"/>');
      play.setAttribute('aria-label', state.playing ? 'Pause (space)' : 'Play (space)');
      play.title = play.getAttribute('aria-label');
    }
    scrub.max = String(NF - 1);
    const f = Math.floor(state.t % NF);
    if(document.activeElement !== scrub || !resume) scrub.value = String(f);
    wrap.style.setProperty('--p', `${(100 * f / Math.max(1, NF - 1)).toFixed(2)}%`);
    if(document.activeElement !== speed && speed.value !== String(state.speed)) speed.value = String(state.speed);
  }
  return {sync};
})();
/* ---------- tools: hide the panels, screenshot, video ---------- */
function download(blob, name){
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const fileStem = () => ((S.title || 'scene').replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '') || 'scene') + `-step${Math.floor(state.t % NF) + 1}`;
/* the scene alone, at twice the screen's resolution */
function screenshot(){
  if(view.mode === 'orbit') applyOrbit();
  renderer.setPixelRatio(2);
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.render(scene, activeCamera());
  canvas.toBlob(b => { if(b) download(b, fileStem() + '.png'); }, 'image/png');
  renderer.setPixelRatio(1);
  renderer.setSize(innerWidth, innerHeight, false);
}
let recorder = null;
function toggleRecording(button){
  if(recorder){ recorder.stop(); return; }
  if(!canvas.captureStream || typeof MediaRecorder === 'undefined'){ alert('This browser cannot record video.'); return; }
  const type = ['video/webm;codecs=vp9', 'video/webm', 'video/mp4'].find(t => MediaRecorder.isTypeSupported(t));
  const chunks = [];
  recorder = new MediaRecorder(canvas.captureStream(30), type ? {mimeType: type, videoBitsPerSecond: 8e6} : undefined);
  recorder.ondataavailable = e => { if(e.data.size) chunks.push(e.data); };
  recorder.onstop = () => {
    download(new Blob(chunks, {type: recorder.mimeType}), fileStem() + (recorder.mimeType.includes('mp4') ? '.mp4' : '.webm'));
    recorder = null;
    button.textContent = 'Record'; button.setAttribute('aria-pressed', 'false');
  };
  recorder.start(500);
  button.textContent = 'Stop ●'; button.setAttribute('aria-pressed', 'true');
}
/* clean mode: nothing but the scene, for screenshots and talks; H or the corner button brings it back */
const unhide = document.createElement('button');
unhide.id = 'unhide'; unhide.type = 'button'; unhide.textContent = 'Show panels'; unhide.title = 'Show the panels again (H)';
unhide.onclick = () => toggleClean(false);
document.body.append(unhide);
function toggleClean(on = !document.body.classList.contains('clean')){ document.body.classList.toggle('clean', on); }
if(modeBar){
  const tools = document.createElement('div'); tools.className = 'seg'; tools.setAttribute('role', 'group'); tools.setAttribute('aria-label', 'Tools');
  const tool = (text, title, act) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.title = title; b.onclick = () => act(b); tools.append(b); };
  tool('Screenshot', 'Save the scene as a PNG image', screenshot);
  tool('Record', 'Record a video of the scene; press again to stop and save it', toggleRecording);
  tool('Hide', 'Hide all panels (H)', () => toggleClean(true));
  modeBar.bar.append(tools);
}

/* ---------- what is this atom? ---------- */
/* A click on an atom (or the trigger, in VR) opens a card: element, mass, where it is.
   From there it can be highlighted, or followed by the orbit camera. Nothing of this is
   saved; the editor turns it off, since a click there selects. */
let inspected = null;                                // {system, atom, follow}
const tmpV = new THREE.Vector3();
function atomInScene(si, i, out){
  const sys = systems[si];
  if(!sys) return out;
  out.set(sys.P[i*3], sys.P[i*3+1], sys.P[i*3+2]);
  sys.g.updateWorldMatrix(true, false);
  out.applyMatrix4(sys.g.matrixWorld);
  return world.worldToLocal(out);
}
const card = document.createElement('div');
card.id = 'inspect'; card.className = 'panel'; card.hidden = true;
document.body.append(card);
const isMarked = (si, i) => marks.some(m => m.match.system === systems[si].id && m.match.indices[0] === i);
function describe(si, i){
  const sys = systems[si], sym = sys.symbols[i], st = sys.look.style[i] || {};
  const mass = elementMass(sym), z = atomicNumber(sym);
  return {sym, title: `${elementName(sym)}${z ? ` (${sym}, Z = ${z})` : ''}`,
          facts: [`atom ${i+1} of ${sys.NA}` + (systems.length > 1 ? ` · ${sys.name || sys.id}` : ''),
                  [mass ? `${mass} u` : null, `covalent radius ${elementStyle(sym).radius} Å`].filter(Boolean).join(' · '),
                  st.name && st.name !== sym ? `group: ${st.name}` : null].filter(Boolean)};
}
function drawCard(){
  if(!inspected){ card.hidden = true; return; }
  const {system: si, atom: i} = inspected, d = describe(si, i);
  const h = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
  const btn = (text, act, on) => { const b = h('button', null, text); b.type = 'button'; b.onclick = act; if(on != null) b.setAttribute('aria-pressed', String(on)); return b; };
  const head = h('div', 'head'); head.append(h('b', null, d.title), btn('×', closeInspector));
  const where = h('div', 'where'); where.id = 'inspectWhere';
  const acts = h('div', 'acts');
  acts.append(btn(isMarked(si, i) ? 'Unhighlight' : 'Highlight', () => toggleMark(si, i), isMarked(si, i)),
              btn(inspected.follow ? 'Stop following' : 'Follow', () => {
                inspected.follow = !inspected.follow;
                if(inspected.follow){ if(view.mode !== 'orbit') setModes('orbit', view.ortho); if(!isMarked(si, i)) toggleMark(si, i); }
                drawCard();
              }, !!inspected.follow));
  card.replaceChildren(head, ...d.facts.map(f => h('div', 'fact', f)), where, acts);
  card.hidden = false;
  updateCard();
}
function updateCard(){
  const w = card.querySelector('#inspectWhere');
  if(!inspected || !w) return;
  const sys = systems[inspected.system], i = inspected.atom;
  if(!sys){ closeInspector(); return; }
  w.textContent = `x ${sys.P[i*3].toFixed(2)}  y ${sys.P[i*3+1].toFixed(2)}  z ${sys.P[i*3+2].toFixed(2)} Å`;
}
function openInspector(si, i){ inspected = {system: si, atom: i, follow: false}; drawCard(); }
function closeInspector(){ inspected = null; drawCard(); }
function toggleMark(si, i){
  const id = systems[si].id;
  const at = marks.findIndex(m => m.match.system === id && m.match.indices[0] === i);
  if(at >= 0) marks.splice(at, 1);
  else marks.push({name: 'Highlighted', match: {system: id, indices: [i]}, color: '#ffd21f', metallic: 0, roughness: 0.3, visible: true});
  build(); setScale(state.scale); applyFrame(state.t);
  drawCard();
}

const KEYS = {
  walk: [['W A S D', 'walk · Q E down / up'], ['drag', 'look around'], ['space', 'play / pause'], ['← →', 'one step back / forward'],
         ['1 2 3', 'bench · room · full scale'], ['O · P', 'orbit · orthographic'], ['click', 'what is this atom?'],
         ['H', 'hide the panels'], ['R', 'reset view']],
  orbit:[['drag', 'orbit'], ['right-drag', 'pan (or shift-drag)'], ['wheel', 'zoom'], ['space', 'play / pause'], ['← →', 'one step back / forward'],
         ['num 1 3 7', 'front · side · top (Ctrl: opposite)'], ['O · P', 'walk · perspective / ortho'],
         ['click', 'what is this atom?'], ['H', 'hide the panels'], ['R', 'frame all']]
};
KEYS.touch = [['one finger', 'orbit, or look around'], ['two fingers', 'pinch to zoom, slide to pan'],
              ['tap an atom', 'what is it?']];
function drawModes(){
  if(!modeBar) return;
  [...modeBar.navGroup.children].forEach((b, i) => b.setAttribute('aria-pressed', String((i === 1) === (view.mode === 'orbit'))));
  [...modeBar.projGroup.children].forEach((b, i) => b.setAttribute('aria-pressed', String((i === 1) === view.ortho)));
  if(modeBar.keysEl) modeBar.keysEl.replaceChildren(...KEYS[coarse ? 'touch' : view.mode].flatMap(([k, what]) => {
    const b = document.createElement('b'); b.textContent = k;
    const sp = document.createElement('span'); sp.textContent = what;
    return [b, sp];
  }));
}

/* ---------- VR controls ---------- */
const c0 = renderer.xr.getController(0), c1 = renderer.xr.getController(1);
player.add(c0); player.add(c1);
const g0 = renderer.xr.getControllerGrip(0), g1 = renderer.xr.getControllerGrip(1);
player.add(g0); player.add(g1);
for(const g of [g0,g1]){
  const m = new THREE.Mesh(new THREE.CylinderGeometry(0.012,0.02,0.11,10),
                           new THREE.MeshStandardMaterial({color:0x2a2d33, roughness:0.6}));
  m.rotation.x = -Math.PI/3; g.add(m);
}
const rayGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0,0,0), new THREE.Vector3(0,0,-1)]);
c0.add(new THREE.Line(rayGeo, new THREE.LineBasicMaterial({color:0x2f6df6, transparent:true, opacity:0.5})));
/* the trigger points at an atom: it is described on the wrist and highlighted, or no longer */
const aim3 = new THREE.Matrix4();
for(const c of [c0, c1]) c.addEventListener('select', () => {
  aim3.identity().extractRotation(c.matrixWorld);
  ray.ray.origin.setFromMatrixPosition(c.matrixWorld);
  ray.ray.direction.set(0, 0, -1).applyMatrix4(aim3);
  const hit = pickRay();
  if(!hit) return;
  inspected = {system: hit.system, atom: hit.atom, follow: false};
  toggleMark(hit.system, hit.atom);
  wrist.draw();
});
c1.add(new THREE.Line(rayGeo, new THREE.LineBasicMaterial({color:0x2f6df6, transparent:true, opacity:0.5})));

const latch = {turn:false, a:false, b:false, x:false, y:false};
const grab = {active:false, hand:null, start:new THREE.Vector3(), origin:new THREE.Vector3(),
              two:false, d0:0, s0:1};
const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3();
const DEAD = 0.18;

function vrInput(dt, frame){
  const session = renderer.xr.getSession();
  if(!session) return;
  let left=null, right=null, lCtl=null, rCtl=null;
  const sources = Array.from(session.inputSources);
  sources.forEach((src, idx)=>{
    if(!src.gamepad) return;
    const ctrl = (idx===0) ? c0 : c1;
    if(src.handedness==='left'){ left=src.gamepad; lCtl=ctrl; }
    else if(src.handedness==='right'){ right=src.gamepad; rCtl=ctrl; }
  });
  const ax = g => (g && g.axes.length>3) ? [g.axes[2], g.axes[3]] : [0,0];
  const btn = (g,n) => !!(g && g.buttons[n] && g.buttons[n].pressed);
  const unit = Math.max(state.scale, 0.06);

  /* left stick — glide, head-relative */
  if(left){
    const [sx, sy] = ax(left);
    if(Math.abs(sx)>DEAD || Math.abs(sy)>DEAD){
      const sp = 14 * unit * (btn(left,0)?3.2:1) * dt;
      const hy = yawOfCamera();
      player.position.x += (-Math.sin(hy)*(-sy) + Math.cos(hy)*sx)*sp;
      player.position.z += (-Math.cos(hy)*(-sy) - Math.sin(hy)*sx)*sp;
    }
  }
  /* right stick — snap turn + vertical */
  if(right){
    const [sx, sy] = ax(right);
    if(Math.abs(sx)>0.7){
      if(!latch.turn){
        const step = Math.sign(sx)*Math.PI/6;
        const head = new THREE.Vector3(); camera.getWorldPosition(head);
        player.position.sub(head);
        player.position.applyAxisAngle(new THREE.Vector3(0,1,0), -step);
        player.position.add(head);
        player.rotation.y -= step;
        latch.turn = true;
      }
    } else latch.turn = false;
    if(Math.abs(sy)>DEAD) player.position.y -= sy * 12 * unit * dt;

    if(btn(right,4)){ if(!latch.a){ state.playing=!state.playing; latch.a=true; } } else latch.a=false;
    if(btn(right,5)){ if(!latch.b){ const n=(SCALES.indexOf(state.scale)+1)%SCALES.length; setScale(SCALES[n]); latch.b=true; } } else latch.b=false;
  }
  if(left){
    if(btn(left,4)){ if(!latch.x){ state.speed = state.speed>=4 ? 0.25 : state.speed*2; latch.x=true; } } else latch.x=false;
    if(btn(left,5)){ if(!latch.y){ resetView(); latch.y=true; } } else latch.y=false;
  }

  /* grip = drag the world past you; both grips = pinch-scale.
     Controller .position is in player space, so it does not move when the rig moves —
     that is what keeps this from running away. */
  const gl = btn(left,1), gr = btn(right,1);
  if(gl && gr && lCtl && rCtl){
    const d = lCtl.position.distanceTo(rCtl.position);
    if(!grab.two){ grab.two=true; grab.d0=d; grab.s0=state.scale; }
    else if(grab.d0>0.02) setScale(Math.max(0.01, Math.min(3, grab.s0 * d/grab.d0)));
    grab.active=false;
  } else {
    grab.two=false;
    const hand = gl ? lCtl : (gr ? rCtl : null);
    if(hand){
      if(!grab.active){ grab.active=true; grab.start.copy(hand.position); grab.origin.copy(player.position); }
      else{
        tmpA.copy(hand.position).sub(grab.start).applyEuler(player.rotation);
        player.position.copy(grab.origin).sub(tmpA);
      }
    } else grab.active=false;
  }
}
function yawOfCamera(){
  const q = new THREE.Quaternion(); camera.getWorldQuaternion(q);
  const v = new THREE.Vector3(0,0,-1).applyQuaternion(q);
  return Math.atan2(-v.x, -v.z);
}

/* wrist panel — controls and status, readable inside the headset */
const wrist = (function(){
  const c = document.createElement('canvas'); c.width=512; c.height=320;
  const tex = new THREE.CanvasTexture(c);
  if('colorSpace' in tex) tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({map:tex, transparent:true});
  const m = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.10), mat);
  m.position.set(0.02, 0.03, -0.06);
  m.rotation.set(-Math.PI/3.2, 0, 0);
  g0.add(m);
  const g = c.getContext('2d');
  return {
    draw(){
      g.clearRect(0,0,512,320);
      g.fillStyle='rgba(20,22,26,0.86)'; g.fillRect(0,0,512,320);
      g.fillStyle='#eef0f4'; g.font='600 30px system-ui,sans-serif';
      g.fillText(`step ${Math.floor(state.t % NF)+1} / ${NF}`, 22, 44);
      g.font='24px system-ui,sans-serif'; g.fillStyle='#9aa3b0';
      g.fillText(`${state.playing?'playing':'paused'}   ${state.speed}x   1:${(1/state.scale).toFixed(0)}`, 22, 80);
      g.fillStyle='#2f6df6'; g.fillRect(22, 96, 468*((state.t % NF)/NF), 6);
      const rows=[['L stick','move'],['R stick','turn / up-down'],
                  ['grip','drag the scene'],['2 grips','resize'],
                  ['A','play / pause'],['B','scale preset'],
                  ['X','speed'],['Y','reset view']];
      g.font='22px system-ui,sans-serif';
      if(inspected && systems[inspected.system]){
        const d = describe(inspected.system, inspected.atom);
        g.fillStyle='#ffd21f'; g.font='600 26px system-ui,sans-serif'; g.fillText(d.title, 22, 150);
        g.fillStyle='#cfd6e2'; g.font='22px system-ui,sans-serif';
        d.facts.forEach((f, k) => g.fillText(f, 22, 186 + k*28));
        g.fillStyle='#8e97a5'; g.fillText('trigger on it again: unhighlight', 22, 300);
      }else rows.concat([['trigger','what is this atom?']]).forEach((r,i)=>{
        const y = 140 + i*22;
        g.fillStyle='#cfd6e2'; g.fillText(r[0], 22, y);
        g.fillStyle='#8e97a5'; g.fillText(r[1], 150, y);
      });
      tex.needsUpdate = true;
    }
  };
})();

/* ---------- VR entry ---------- */
const enter = document.getElementById('enter');
const note  = document.getElementById('note');
let session = null;

const diag = {
  framed:   (window.self !== window.top),
  secure:   !!window.isSecureContext,
  hasXR:    !!navigator.xr,
  origin:   location.protocol,
  supported:null,
  err:      null
};
function reportDiag(){
  const bits = [
    diag.hasXR ? 'WebXR present' : 'no navigator.xr',
    diag.secure ? 'secure context' : 'NOT a secure context',
    diag.framed ? 'running in a frame' : 'top-level page',
    'immersive-vr: ' + (diag.supported===null ? '?' : diag.supported)
  ];
  if(diag.err) bits.push('error: ' + diag.err);
  /* a sentence for visitors; what the browser reported stays one click away, for whoever sets up the headset */
  const lead = document.createElement('div');
  if(diag.framed) lead.textContent = 'VR cannot start inside another page. Open this page on its own.';
  else if(diag.supported){
    lead.append('Put on the headset and press ', Object.assign(document.createElement('b'), {textContent: 'Enter VR'}),
                ' to walk through the scene at full scale.');
  }else{
    lead.append('For VR, open this link in the Meta Quest browser and press ',
                Object.assign(document.createElement('b'), {textContent: 'Enter VR'}), '.');
  }
  const more = document.createElement('details');
  const sum = document.createElement('summary'); sum.textContent = 'VR check';
  const list = document.createElement('div'); list.className = 'diag';
  bits.forEach((b, i) => { if(i) list.append(document.createElement('br')); list.append(b); });
  more.append(sum, list);
  note.replaceChildren(lead, more);
}
if(navigator.xr && navigator.xr.isSessionSupported){
  navigator.xr.isSessionSupported('immersive-vr').then(ok=>{
    diag.supported = ok;
    enter.disabled = false;                       // always clickable: let the real error speak
    enter.textContent = ok ? 'Enter VR' : 'Try VR anyway';
    enter.classList.toggle('quiet', !ok);         // without a headset the button steps back
    reportDiag();
  }).catch(e=>{
    diag.supported = false; diag.err = e && e.name;
    enter.disabled = false; enter.textContent = 'Try VR anyway';
    enter.classList.add('quiet');
    reportDiag();
  });
} else {
  diag.supported = false;
  enter.hidden = true;                            // this browser has no WebXR at all: nothing to press
  reportDiag();
}

const XR_CONFIGS = [
  ['local-floor + hands', {optionalFeatures:['local-floor','bounded-floor','hand-tracking']}],
  ['local-floor',         {optionalFeatures:['local-floor']}],
  ['no features',         {}],
  ['required local',      {requiredFeatures:['local']}],
  ['required viewer',     {requiredFeatures:['viewer']}]
];

enter.addEventListener('click', async ()=>{
  if(session){ session.end(); return; }
  enter.textContent = 'starting…';
  const tried = [];
  let s = null, used = null;
  for(const [label, opts] of XR_CONFIGS){
    try{ s = await navigator.xr.requestSession('immersive-vr', opts); used = label; break; }
    catch(e){ tried.push(label + ' → ' + (e && e.name || 'error') + ': ' + (e && e.message || '')); }
  }
  if(!s){
    diag.err = tried.join(' | ');
    enter.textContent = 'Try VR anyway';
    note.innerHTML = '<b>No VR configuration was accepted.</b><br>' + tried.join('<br>');
    return;
  }
  /* attach, falling back through reference spaces */
  let attached = false;
  for(const rs of ['local-floor','local','viewer']){
    try{
      renderer.xr.setReferenceSpaceType(rs);
      await renderer.xr.setSession(s);
      attached = true; used += ' / ' + rs;
      break;
    }catch(e){ tried.push('attach ' + rs + ' → ' + (e && e.name) + ': ' + (e && e.message)); }
  }
  if(!attached){
    try{ s.end(); }catch(_){}
    enter.textContent = 'Try VR anyway';
    note.innerHTML = '<b>Session opened but could not attach.</b><br>' + tried.join('<br>');
    return;
  }
  session = s;
  enter.textContent = 'Exit VR';
  enter.classList.remove('quiet');
  diag.supported = true;                          // it worked, whatever the browser said before
  note.textContent = 'in VR — ' + used;
  resetView();
  session.addEventListener('end', ()=>{ session=null; enter.textContent='Enter VR'; reportDiag(); resetView(); });
});

/* ---------- editor hooks ---------- */
/* swap in an edited scene (and any newly added trajectory) without losing the view */
function applyScene(next, moreBuffers){
  S = next;
  if(moreBuffers) Object.assign(buffers, moreBuffers);
  build();
  setScale(state.scale);
  applyFrame(state.t);
}
/* an edit that changes only words (title, description, keywords): the panel, not the 3D scene */
function applyText(next){
  S = next;
  drawHud(lastLegend);
}
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
/* the atom under a screen point: {system, atom, point} or null */
function pick(clientX, clientY){
  const r = canvas.getBoundingClientRect();
  ndc.set((clientX-r.left)/r.width*2-1, -(clientY-r.top)/r.height*2+1);
  scene.updateMatrixWorld();
  ray.setFromCamera(ndc, activeCamera());
  return pickRay();
}
function pickRay(){
  scene.updateMatrixWorld();
  let best = null;
  for(const m of meshes){
    m.im.boundingSphere = null;                       // atoms move; the cached sphere would be stale
    const hit = ray.intersectObject(m.im, false)[0];
    if(hit && (!best || hit.distance < best.distance))
      best = {distance:hit.distance, system:m.system, atom:m.idx[hit.instanceId], point:hit.point};
  }
  return best;
}
/* toBlob has to follow a render in the same task, before the buffer is cleared */
function snapshot(type='image/jpeg', quality=0.85){
  if(view.mode === 'orbit') applyOrbit();
  renderer.render(scene, activeCamera());
  return new Promise(done=>canvas.toBlob(done, type, quality));
}

/* ---------- loop ---------- */
const stat = el('stat');
const barfill = el('barfill');
let last = 0, uiAcc = 0;
build();
setScale(state.scale);
resetView();
drawModes();

renderer.setAnimationLoop((time, frame)=>{
  const dt = last ? Math.min((time-last)/1000, 0.1) : 0.016;
  last = time;

  if(state.playing){
    state.t += dt * state.fps * state.speed / 4;
    if(even && state.t >= NF) state.t -= NF;          // unequal trajectories never share a seam, so let t run
  }
  applyFrame(state.t);

  if(renderer.xr.isPresenting) vrInput(dt, frame);
  else if(view.mode === 'orbit') applyOrbit();
  else desktopMove(dt);

  uiAcc += dt;
  if(uiAcc > 0.15){
    uiAcc = 0;
    const f = Math.floor(state.t % NF);
    const scale = `scale 1:${(1/state.scale).toFixed(0)}`;
    stat.textContent = NF > 1 ? `step ${f+1} / ${NF}  ·  ${scale}` : `${systems.length > 1 ? `${systems.length} structures` : 'single structure'}  ·  ${scale}`;
    if(transport) transport.sync();
    else if(barfill) barfill.style.width = (100*(state.t % NF)/NF).toFixed(1)+'%';
    if(renderer.xr.isPresenting) wrist.draw();
    updateCard();
  }
  const cam = activeCamera();
  scene.fog = cam === ortho ? null : fog;             // depth fog means nothing without perspective
  renderer.render(scene, cam);
});

addEventListener('resize', ()=>{
  camera.aspect = innerWidth/innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight, false);
  lineResolution.set(innerWidth, innerHeight);
});

return {state, nav, view, setModes, frameAll, applyScene, applyText, getView, resetView, setScale, pick, snapshot, screenshot, toggleClean,
        three:{scene, camera, ortho, activeCamera, renderer, world, player}, labels:()=>labels};
}
