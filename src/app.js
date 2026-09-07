/* Zn/O2 MD explorer — rendering and locomotion.
   boot(H, Q) takes the trajectory header and the quantised Int16 position buffer;
   how those are obtained (fetch in dev, inlined in the build) is the page's business. */
window.MDVR = { boot };
function boot(H, Q){
"use strict";
if(!window.THREE){ document.getElementById('stat').textContent='three.js failed to load'; return; }
const NF = H.frames, NA = H.atoms;
const LO = H.lo, SP = H.span;
const DEQ = [SP[0]/65534, SP[1]/65534, SP[2]/65534];
const OFF = [LO[0]+SP[0]*32767/65534, LO[1]+SP[1]*32767/65534, LO[2]+SP[2]*32767/65534];

/* ---------- renderer / scene ---------- */
const canvas = document.getElementById('cv');
const renderer = new THREE.WebGLRenderer({canvas, antialias:true, xrCompatible:true,
                                          powerPreference:'high-performance'});
if('useLegacyLights' in renderer) renderer.useLegacyLights = false;
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight, false);
if('outputColorSpace' in renderer) renderer.outputColorSpace = THREE.SRGBColorSpace;
else if('outputEncoding' in renderer) renderer.outputEncoding = THREE.sRGBEncoding;
renderer.xr.enabled = true;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xcfd2d6);
scene.fog = new THREE.Fog(0xcfd2d6, 120, 400);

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
const meshes = [];
let base = 0;
for(const g of H.groups){
  const small = g.radius < 0.5;
  const s = small ? SEG[1] : SEG[0];
  const geo = new THREE.SphereGeometry(1, s[0], s[1]);
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color().setRGB(g.color[0], g.color[1], g.color[2]),
    metalness: g.metallic, roughness: Math.max(g.roughness, 0.06),
    envMapIntensity: 1.0
  });
  const im = new THREE.InstancedMesh(geo, mat, g.count);
  im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  im.frustumCulled = false;
  const arr = im.instanceMatrix.array;
  for(let i=0;i<g.count;i++){                       // identity + uniform scale, only translation changes later
    const o = i*16;
    arr[o]=g.radius; arr[o+5]=g.radius; arr[o+10]=g.radius; arr[o+15]=1;
  }
  world.add(im);
  meshes.push({im, start:base, count:g.count, arr});
  base += g.count;
}

/* labels from the Blender text objects */
function makeLabel(text, size){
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
  const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:tex, transparent:true, depthWrite:false}));
  const h = size*1.6, w = h*c.width/c.height;
  sp.scale.set(w,h,1);
  return sp;
}
for(const l of H.labels){
  if(l.text.trim()==='2') continue;                  // stray subscript objects
  const txt = l.text.replace('O  molecule','O₂ molecule').replace('H O','H₂O');
  const sp = makeLabel(txt, l.size);
  sp.position.set(l.p[0], l.p[1], l.p[2]);
  world.add(sp);
}

/* ---------- playback ---------- */
const state = {playing:true, speed:1, t:0, fps:30, scale:0.25};
const SCALES = [0.06, 0.25, 1.0];
function setScale(s){
  state.scale = s;
  world.scale.setScalar(s);
  world.position.set(0,0,0);
  world.updateMatrixWorld();
}
function applyFrame(t){
  const f0 = Math.floor(t) % NF, f1 = (f0+1) % NF, a = t - Math.floor(t);
  const b0 = f0*NA*3, b1 = f1*NA*3;
  for(const m of meshes){
    const arr = m.arr;
    for(let i=0;i<m.count;i++){
      const k = (m.start+i)*3, o = i*16;
      const x0=Q[b0+k]  , x1=Q[b1+k];
      const y0=Q[b0+k+1], y1=Q[b1+k+1];
      const z0=Q[b0+k+2], z1=Q[b1+k+2];
      arr[o+12] = (x0+(x1-x0)*a)*DEQ[0]+OFF[0];
      arr[o+13] = (y0+(y1-y0)*a)*DEQ[1]+OFF[1];
      arr[o+14] = (z0+(z1-z0)*a)*DEQ[2]+OFF[2];
    }
    m.im.instanceMatrix.needsUpdate = true;
  }
}

/* ---------- view helpers ---------- */
function resetView(){
  const s = state.scale;
  player.position.set(0, 0, 46*s + 1.2);
  player.rotation.set(0,0,0);
  camera.position.set(0, 1.6, 0);
  camera.rotation.set(0,0,0);
  yaw = 0; pitch = 0;
}

/* ---------- desktop controls ---------- */
let yaw=0, pitch=0, dragging=false, px=0, py=0;
const keys = Object.create(null);
addEventListener('keydown', e=>{
  keys[e.code]=true;
  if(e.code==='Space'){ state.playing=!state.playing; e.preventDefault(); }
  if(e.code==='KeyR') resetView();
  if(e.code==='Digit1') setScale(SCALES[0]);
  if(e.code==='Digit2') setScale(SCALES[1]);
  if(e.code==='Digit3') setScale(SCALES[2]);
});
addEventListener('keyup', e=>{ keys[e.code]=false; });
canvas.addEventListener('pointerdown', e=>{ dragging=true; px=e.clientX; py=e.clientY; });
addEventListener('pointerup', ()=>{ dragging=false; });
addEventListener('pointermove', e=>{
  if(!dragging) return;
  yaw   -= (e.clientX-px)*0.0032;
  pitch -= (e.clientY-py)*0.0032;
  pitch = Math.max(-1.5, Math.min(1.5, pitch));
  px=e.clientX; py=e.clientY;
});
function desktopMove(dt){
  const sp = (keys['ShiftLeft']?26:9) * Math.max(state.scale,0.06) * dt;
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
      g.fillText(`step ${Math.floor(state.t)+1} / ${NF}`, 22, 44);
      g.font='24px system-ui,sans-serif'; g.fillStyle='#9aa3b0';
      g.fillText(`${state.playing?'playing':'paused'}   ${state.speed}x   1:${(1/state.scale).toFixed(0)}`, 22, 80);
      g.fillStyle='#2f6df6'; g.fillRect(22, 96, 468*(state.t/NF), 6);
      const rows=[['L stick','move'],['R stick','turn / up-down'],
                  ['grip','drag the scene'],['2 grips','resize'],
                  ['A','play / pause'],['B','scale preset'],
                  ['X','speed'],['Y','reset view']];
      g.font='22px system-ui,sans-serif';
      rows.forEach((r,i)=>{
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
  note.innerHTML = bits.join('<br>') +
    (diag.framed ? '<br><b>A framed page cannot start VR.</b> Open this page directly.' : '');
}
if(navigator.xr && navigator.xr.isSessionSupported){
  navigator.xr.isSessionSupported('immersive-vr').then(ok=>{
    diag.supported = ok;
    enter.disabled = false;                       // always clickable: let the real error speak
    enter.textContent = ok ? 'Enter VR' : 'Try VR anyway';
    reportDiag();
  }).catch(e=>{
    diag.supported = false; diag.err = e && e.name;
    enter.disabled = false; enter.textContent = 'Try VR anyway';
    reportDiag();
  });
} else {
  diag.supported = false;
  enter.textContent = 'WebXR not supported';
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
  note.textContent = 'in VR — ' + used;
  resetView();
  session.addEventListener('end', ()=>{ session=null; enter.textContent='Enter VR'; reportDiag(); });
});

/* ---------- legend ---------- */
(function(){
  const seen = new Map();
  for(const g of H.groups) if(!seen.has(g.element)) seen.set(g.element, g.color);
  const names = {Zinc:'Zn', Oxygen:'O', Hydrogen:'H', Neon:'Ne (marker)', Helium:'He (marker)'};
  document.getElementById('legend').innerHTML =
    [...seen].map(([el,c])=>{
      const hex = '#'+[0,1,2].map(i=>Math.round(Math.pow(c[i],1/2.2)*255).toString(16).padStart(2,'0')).join('');
      return `<span><i class="sw" style="background:${hex}"></i>${names[el]||el}</span>`;
    }).join('');
})();

/* ---------- loop ---------- */
const stat = document.getElementById('stat');
const barfill = document.getElementById('barfill');
let last = 0, uiAcc = 0;
setScale(state.scale);
resetView();

renderer.setAnimationLoop((time, frame)=>{
  const dt = last ? Math.min((time-last)/1000, 0.1) : 0.016;
  last = time;

  if(state.playing){
    state.t += dt * state.fps * state.speed / 4;
    if(state.t >= NF) state.t -= NF;
  }
  applyFrame(state.t);

  if(renderer.xr.isPresenting) vrInput(dt, frame);
  else desktopMove(dt);

  uiAcc += dt;
  if(uiAcc > 0.15){
    uiAcc = 0;
    const f = Math.floor(state.t);
    stat.textContent = `step ${f+1} / ${NF}  ·  ${state.playing?'playing':'paused'}  ·  ${state.speed}×  ·  scale 1:${(1/state.scale).toFixed(0)}`;
    barfill.style.width = (100*state.t/NF).toFixed(1)+'%';
    if(renderer.xr.isPresenting) wrist.draw();
  }
  renderer.render(scene, camera);
});

addEventListener('resize', ()=>{
  camera.aspect = innerWidth/innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight, false);
});
}
