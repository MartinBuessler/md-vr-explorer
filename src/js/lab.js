/* The render lab page: picks a library scene, drives the new engine, shows its cost. */
import { VRButton } from 'three/addons/webxr/VRButton.js';
import { Engine } from './render2/engine.js';
import { loadScene } from './store.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);

const engine = new Engine($('cv'), { onStats: showStats });
window.lab = engine;                                        // handy from the console
engine.onAdapt = q => { $('adapted').hidden = false; $('adapted').textContent = `Frame rate was low, so quality went down to ${q}.`; sync(); };

function showStats(s){
  $('perf').innerHTML = `<b>${s.fps.toFixed(0)}</b> fps · ${s.cpuMs.toFixed(1)} ms of script per frame\n` +
    `${s.atoms.toLocaleString('en')} atoms · ${s.bonds.toLocaleString('en')} bonds\n` +
    `${s.calls} draw calls · ${(s.triangles / 1000).toFixed(0)}k triangles · ${s.path === 'post' ? 'full effects' : 'direct'}`;
  $('barfill').style.width = (100 * (s.step - 1) / Math.max(1, s.steps - 1)).toFixed(1) + '%';
  const scrub = $('scrub');
  if(document.activeElement !== scrub){ scrub.max = s.steps - 1; scrub.value = s.step - 1; }
}

/* ---------- controls ---------- */
function segment(id, key){
  const box = $(id);
  const paint = () => box.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === engine.opt[key])));
  box.addEventListener('click', e => {
    const b = e.target.closest('button');
    if(!b) return;
    engine.set({ [key]: b.dataset.v });
    paint(); sync();
  });
  return paint;
}
const paints = [segment('rep', 'rep'), segment('quality', 'quality')];
const bind = (id, key, prop = 'value', cast = v => v) => {
  const e = $(id);
  e.addEventListener(e.type === 'range' ? 'input' : 'change', () => engine.set({ [key]: cast(e[prop]) }));
};
bind('bonds', 'bonds', 'checked'); bind('metalBonds', 'metalBonds', 'checked'); bind('labels', 'labels', 'checked');
bind('ao', 'ao', 'value', Number); bind('outline', 'outline', 'value', Number); bind('fog', 'fog', 'value', Number);
bind('env', 'env'); bind('tone', 'tone'); bind('background', 'background');
bind('speed', 'speed', 'value', Number); bind('spin', 'autoRotate', 'checked'); bind('adapt', 'adapt', 'checked');

function sync(){
  const o = engine.opt;
  for(const [id, key] of [['bonds', 'bonds'], ['metalBonds', 'metalBonds'], ['labels', 'labels'], ['spin', 'autoRotate'], ['adapt', 'adapt']]) $(id).checked = o[key];
  for(const id of ['ao', 'outline', 'fog', 'env', 'tone', 'background', 'speed']) $(id).value = o[id];
  paints.forEach(p => p());
}

$('play').onclick = () => {
  engine.state.playing = !engine.state.playing;
  $('play').textContent = engine.state.playing ? 'Pause' : 'Play';
};
addEventListener('keydown', e => {
  if(e.code === 'Space' && !/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.target.tagName)){ e.preventDefault(); $('play').click(); }
});
$('scrub').addEventListener('input', e => {
  engine.state.t = +e.target.value;
  if(engine.state.playing) $('play').click();
});
$('shot').onclick = async () => {
  const blob = await engine.screenshot();
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${engine.doc.title || 'scene'}.png` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
$('vr').append(VRButton.createButton(engine.renderer));

/* ---------- scenes ---------- */
async function open(id){
  $('title').textContent = 'Loading…';
  $('perf').textContent = '';
  try{
    const { scene, buffers } = await loadScene(id, f => { $('perf').textContent = `loading trajectory… ${Math.round(f * 100)}%`; });
    $('perf').textContent = 'preparing shaders…';
    await engine.load(scene, buffers);
    $('title').textContent = scene.title || 'Untitled scene';
    $('subtitle').textContent = scene.subtitle || '';
    $('compare').href = `/v/${id}`;
    document.title = `${scene.title} — Render lab`;
    history.replaceState(null, '', `?id=${id}`);
    sync();
  }catch(err){
    $('title').textContent = 'Scene not available';
    $('perf').textContent = err.message;
  }
}

const library = await (await fetch('/library.json')).json();
const pick = $('pick');
pick.replaceChildren(...library.map(e => Object.assign(document.createElement('option'), {
  value: e.scene, textContent: `${e.title} · ${e.atoms.toLocaleString('en')} atoms` })));
const first = params.get('id') || library.find(e => e.key === 'ubiquitin')?.scene || library[0].scene;
if(!library.some(e => e.scene === first))
  pick.prepend(Object.assign(document.createElement('option'), { value: first, textContent: 'Scene ' + first }));
pick.value = first;
pick.onchange = () => open(pick.value);
sync();
open(first);
