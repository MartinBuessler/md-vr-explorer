/* The scene document — everything the viewer needs besides the position buffers.

   {
     version: 2, title, subtitle, author, description, listed,
     cells:   [{title, note}]                      optional chips under the title
     systems: [{id, name, file, at, atoms, frames, lo, span, species, speciesOf, detected, offset, rotation, cell}]
     styles:  [{name, match:{system, element, indices}, color, radius, metallic,
                roughness, visible, repr, opacity, smooth, detail, ligand, cutoff}]
     labels:  [{text, p:[x,y,z], size, tag}]      tag: the system a name tag belongs to
     grid:    {perRow, mode, dx, dz, tags}        how the structures were last set on a grid
     objects: [{id, name, file, format, bytes, p:[x,y,z], rot:[x,y,z], scale, color, opacity}]
     hbonds:  true to draw hydrogen bonds
     geometry: {bondFactor, metalBonds, hbond:{maxHA, minAngle, elements}, polyFactor}
                                                 how bonds, hydrogen bonds and polyhedra are found;
                                                 each left out takes its default, GEOMETRY_DEFAULTS
     box:     {line, width, color}               how the simulation cells are drawn: line 'solid', 'dashed',
                                                 'dotted' or 'hidden'; width in Å, 0 for the thinnest line
     view:    {scale, player:[x,y,z], yaw, pitch, speed, background, background2, mode, ortho, orbit}
   }

   A system is one trajectory: `file` names an int16 buffer of frames x atoms x xyz,
   and lo/span undo the quantisation. Many small systems may share one buffer, each
   starting `at` that many int16 values into it (0 when left out), so that a set of
   hundreds of structures is stored and fetched as a few pieces, not hundreds. The optional cell, {origin, vectors:[a, b, c], visible},
   is the simulation box in the same coordinates as the atoms, drawn as a wire frame. Styles are rules applied in order on top of the
   element defaults, so a later rule overrides an earlier one where both match.

   species are the elements of a system's atoms (speciesOf points each atom at one). The
   author may correct an element the importer got wrong by changing its symbol there; the
   atoms then take the new element's defaults, then the rules. `detected` keeps the
   species as the importer read them, once one was changed, so the change can be undone.

   repr says how the matched atoms are drawn: 'spheres' (the default), 'ballstick',
   'licorice', 'surface' (a smooth transparent skin, as VMD's QuickSurf, with
   `smooth`, `detail` and `opacity`) or 'polyhedra' (coordination polyhedra around
   these atoms, to `ligand` atoms closer than `cutoff`, as VESTA draws them).
   rotation turns a trajectory about its own middle, in degrees about x, y and z.
   objects are 3D models (STL or glTF) placed in the scene; `file` names their bytes. */
import { elementStyle, toSymbol } from './elements.js';

export const SCENE_VERSION = 2;
export const REPRS = ['spheres', 'ballstick', 'licorice', 'surface', 'polyhedra'];
export const DEFAULT_SCALE = 0.25;
export const DEFAULT_BACKGROUND = '#cfd2d6';
export const BOX_LINES = ['solid', 'dashed', 'dotted', 'hidden'];
export const BOX_DEFAULTS = { line: 'solid', width: 0, color: '#3c424b' };

/* How the geometry of the representations is found (lib/geometry.js), each a default
   the author can change under Geometry in the editor:
     bondFactor  a bond joins two atoms closer than this x the sum of their covalent radii
     metalBonds  false: no bond between two metals, so a slab does not hide what happens
                 on it; true: metals bond to each other by the same rule as other atoms
     hbond       D-H...A between the `elements` (donor and acceptor), with H...A shorter
                 than maxHA (Å) and the angle at H wider than minAngle (degrees)
     polyFactor  a polyhedron's corners are the ligands closer than this x the sum of the
                 covalent radii of centre and ligand, unless its rule gives a cutoff in Å */
export const GEOMETRY_DEFAULTS = Object.freeze({ bondFactor: 1.2, metalBonds: false, polyFactor: 1.3,
  hbond: Object.freeze({ maxHA: 2.5, minAngle: 120, elements: Object.freeze(['N', 'O', 'F']) }) });

/* the scene's geometry settings with the defaults filled in */
export function geometrySettings(scene){
  const g = (scene && scene.geometry) || {}, d = GEOMETRY_DEFAULTS, hb = g.hbond || {};
  return { bondFactor: g.bondFactor ?? d.bondFactor, metalBonds: g.metalBonds === true, polyFactor: g.polyFactor ?? d.polyFactor,
           hbond: { maxHA: hb.maxHA ?? d.hbond.maxHA, minAngle: hb.minAngle ?? d.hbond.minAngle,
                    elements: Array.isArray(hb.elements) ? [...hb.elements] : [...d.hbond.elements] } };
}

/* the scene's `geometry` holding only what differs from the defaults (deleted when nothing does) */
export function setGeometry(scene, g){
  const d = GEOMETRY_DEFAULTS, out = {}, hb = {};
  const same = (a, b) => [...a].sort().join() === [...b].sort().join();
  if(g.bondFactor != null && g.bondFactor !== d.bondFactor) out.bondFactor = g.bondFactor;
  if(g.metalBonds === true) out.metalBonds = true;
  if(g.polyFactor != null && g.polyFactor !== d.polyFactor) out.polyFactor = g.polyFactor;
  const h = g.hbond || {};
  if(h.maxHA != null && h.maxHA !== d.hbond.maxHA) hb.maxHA = h.maxHA;
  if(h.minAngle != null && h.minAngle !== d.hbond.minAngle) hb.minAngle = h.minAngle;
  if(Array.isArray(h.elements) && !same(h.elements, d.hbond.elements)) hb.elements = [...h.elements];
  if(Object.keys(hb).length) out.hbond = hb;
  if(Object.keys(out).length) scene.geometry = out; else delete scene.geometry;
  return scene;
}

/* An element the importer got wrong: species k of a system becomes `symbol`. The first
   change keeps what was read in `detected`; going back to it drops `detected` again. */
export function setElement(sys, k, symbol){
  if(!sys.detected) sys.detected = [...sys.species];
  sys.species[k] = symbol;
  if(sys.detected.length === sys.species.length && sys.detected.every((s, i) => s === sys.species[i])) delete sys.detected;
  return sys;
}

/* The species of some systems as the editor lists them, one row per element the
   importer read: [{read, now, count}], `now` being what the author made of it (the
   first system's, should they differ). correctElement changes it in all of them. */
const speciesReadAs = (sys, k) => sys.detected ? sys.detected[k] : sys.species[k];
export function speciesRows(systems){
  const rows = new Map();
  for(const sys of systems){
    const count = new Array(sys.species.length).fill(0);
    for(const k of sys.speciesOf) count[k]++;
    sys.species.forEach((now, k) => {
      const read = speciesReadAs(sys, k);
      const row = rows.get(read) || rows.set(read, { read, now, count: 0 }).get(read);
      row.count += count[k];
    });
  }
  return [...rows.values()];
}
export function correctElement(systems, read, symbol){
  for(const sys of systems)
    for(let k = 0; k < sys.species.length; k++)
      if(speciesReadAs(sys, k) === read && sys.species[k] !== symbol) setElement(sys, k, symbol);
}

/* the box style with the defaults filled in, and the dash and gap lengths (Å) for a cell
   whose longest edge is `edge` Å: dashes scale with the box, dots with the line */
export function boxStyle(scene, edge = 20){
  const b = { ...BOX_DEFAULTS, ...(scene.box || {}) };
  const dash = Math.min(4, Math.max(0.4, edge / 25));
  if(b.line === 'dashed') return { ...b, dash, gap: dash * 0.6 };
  if(b.line === 'dotted'){
    const dot = b.width > 0 ? b.width : Math.max(0.08, edge / 300);
    return { ...b, dash: dot, gap: Math.max(dot * 2, dash * 0.25) };
  }
  return b;
}

/* ---------- colour ---------- */
/* Blender stores linear RGB; the scene document stores what a colour picker shows */
export function linearToHex(rgb){
  return '#' + rgb.map(v => {
    const c = Math.min(1, Math.max(0, v));
    const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    return Math.round(s * 255).toString(16).padStart(2, '0');
  }).join('');
}

/* ---------- atom index lists ---------- */
/* an index list mixes single atoms and inclusive ranges: [3, [10, 19], 42] */
export function eachIndex(list, n, fn){
  for(const e of list){
    const a = Array.isArray(e) ? e[0] : e, b = Array.isArray(e) ? e[1] : e;
    for(let i = Math.max(0, a); i <= Math.min(n - 1, b); i++) fn(i);
  }
}

export function compactIndices(indices){
  const sorted = [...new Set(indices)].sort((a, b) => a - b), out = [];
  for(let i = 0; i < sorted.length; i++){
    let j = i;
    while(j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    out.push(j > i ? [sorted[i], sorted[j]] : sorted[i]);
    i = j;
  }
  return out;
}

/* "1-4, 9" <-> [[0,3], 8] — people count atoms from 1, the document from 0 */
export function parseIndexText(text){
  const out = [];
  for(const part of text.split(/[,;\s]+/).filter(Boolean)){
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if(!m) throw new Error(`"${part}" is not an atom number or a range like 5-12`);
    const a = +m[1], b = m[2] === undefined ? a : +m[2];
    if(a < 1 || b < a) throw new Error(`"${part}" is not a valid range`);
    for(let i = a; i <= b; i++) out.push(i - 1);
  }
  return compactIndices(out);
}

export function formatIndexText(list){
  return list.map(e => Array.isArray(e) ? `${e[0] + 1}-${e[1] + 1}` : `${e + 1}`).join(', ');
}

/* ---------- validation ---------- */
const isVec3 = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const isCount = v => Number.isInteger(v) && v > 0;

export function validateScene(scene){
  const fail = why => { throw new Error('invalid scene: ' + why); };
  if(!scene || typeof scene !== 'object') fail('not an object');
  if(scene.version !== SCENE_VERSION) fail(`version must be ${SCENE_VERSION}`);
  if(!Array.isArray(scene.systems) || !scene.systems.length) fail('no systems');
  const ids = new Set();
  for(const s of scene.systems){
    if(typeof s.id !== 'string' || !s.id || ids.has(s.id)) fail('system ids must be unique strings');
    ids.add(s.id);
    if(typeof s.file !== 'string' || !/^[\w.-]+$/.test(s.file)) fail(`system ${s.id}: bad file name`);
    if(!isCount(s.atoms) || !isCount(s.frames)) fail(`system ${s.id}: atoms and frames must be positive integers`);
    if(s.at !== undefined && !(Number.isInteger(s.at) && s.at >= 0)) fail(`system ${s.id}: at must be a whole number`);
    if(!isVec3(s.lo) || !isVec3(s.span)) fail(`system ${s.id}: lo and span must be three numbers`);
    if(s.offset !== undefined && !isVec3(s.offset)) fail(`system ${s.id}: offset must be three numbers`);
    if(s.rotation !== undefined && !isVec3(s.rotation)) fail(`system ${s.id}: rotation must be three numbers`);
    if(s.cell !== undefined && !(s.cell && isVec3(s.cell.origin) && Array.isArray(s.cell.vectors) &&
                                 s.cell.vectors.length === 3 && s.cell.vectors.every(isVec3)))
      fail(`system ${s.id}: cell needs an origin and three vectors`);
    if(!Array.isArray(s.species) || !s.species.every(x => typeof x === 'string')) fail(`system ${s.id}: species must be strings`);
    if(!Array.isArray(s.speciesOf) || s.speciesOf.length !== s.atoms) fail(`system ${s.id}: speciesOf must have one entry per atom`);
    for(const k of s.speciesOf)
      if(!Number.isInteger(k) || k < 0 || k >= s.species.length) fail(`system ${s.id}: speciesOf points outside species`);
    if(s.detected !== undefined && !(Array.isArray(s.detected) && s.detected.length === s.species.length && s.detected.every(x => typeof x === 'string')))
      fail(`system ${s.id}: detected must list one element per species`);
  }
  for(const key of ['styles', 'labels'])
    if(scene[key] !== undefined && !Array.isArray(scene[key])) fail(`${key} must be a list`);
  for(const l of scene.labels || [])
    if(typeof l.text !== 'string' || !isVec3(l.p)) fail('each label needs text and a position');
  for(const r of scene.styles || [])
    if(r.repr !== undefined && !REPRS.includes(r.repr)) fail(`unknown representation "${r.repr}"`);
  if(scene.box !== undefined){
    const b = scene.box;
    if(!b || typeof b !== 'object') fail('box must be an object');
    if(b.line !== undefined && !BOX_LINES.includes(b.line)) fail(`unknown box line "${b.line}"`);
    if(b.width !== undefined && !(Number.isFinite(b.width) && b.width >= 0)) fail('box width must be a number of Å, 0 or more');
    if(b.color !== undefined && !/^#[0-9a-f]{6}$/i.test(b.color)) fail('box color must be like #3c424b');
  }
  if(scene.geometry !== undefined){
    const g = scene.geometry, pos = v => v === undefined || (Number.isFinite(v) && v > 0);
    if(!g || typeof g !== 'object' || Array.isArray(g)) fail('geometry must be an object');
    if(!pos(g.bondFactor) || !pos(g.polyFactor)) fail('geometry: bondFactor and polyFactor must be positive numbers');
    if(g.metalBonds !== undefined && typeof g.metalBonds !== 'boolean') fail('geometry: metalBonds must be true or false');
    if(g.hbond !== undefined){
      const h = g.hbond;
      if(!h || typeof h !== 'object') fail('geometry: hbond must be an object');
      if(!pos(h.maxHA)) fail('geometry: hbond.maxHA must be a positive number of Å');
      if(h.minAngle !== undefined && !(Number.isFinite(h.minAngle) && h.minAngle >= 0 && h.minAngle <= 180)) fail('geometry: hbond.minAngle must be 0 to 180 degrees');
      if(h.elements !== undefined && !(Array.isArray(h.elements) && h.elements.every(x => typeof x === 'string'))) fail('geometry: hbond.elements must be element symbols');
    }
  }
  if(scene.objects !== undefined && !Array.isArray(scene.objects)) fail('objects must be a list');
  for(const o of scene.objects || []){
    if(typeof o.file !== 'string' || !/^[\w.-]+$/.test(o.file)) fail('each object needs a file name');
    if(!['stl', 'glb'].includes(o.format)) fail(`object ${o.file}: format must be stl or glb`);
    if(!isCount(o.bytes)) fail(`object ${o.file}: bytes must be a positive integer`);
    if(!isVec3(o.p)) fail(`object ${o.file}: needs a position`);
  }
  return scene;
}

/* ---------- v1 -> v2 ---------- */
/* v1 is the meta.json written by tools/export_trajectory.py: one buffer whose atoms
   are already sorted into contiguous element groups. */
export function upgradeV1(meta, file = 'positions.bin'){
  const species = [], speciesOf = [], styles = [], byLook = new Map();
  let at = 0;
  for(const g of meta.groups){
    const symbol = toSymbol(g.element);
    let si = species.indexOf(symbol);
    if(si < 0){ si = species.length; species.push(symbol); }
    for(let i = 0; i < g.count; i++) speciesOf.push(si);
    const look = { color: linearToHex(g.color), radius: g.radius,
                   metallic: g.metallic, roughness: g.roughness };
    const key = symbol + JSON.stringify(look);
    let style = byLook.get(key);
    if(!style){
      style = { name: symbol, match: { indices: [] }, ...look };
      byLook.set(key, style);
      styles.push(style);
    }
    style.match.indices.push([at, at + g.count - 1]);
    at += g.count;
  }
  return {
    version: SCENE_VERSION, title: '', subtitle: '',
    systems: [{ id: 'a', name: '', file, atoms: meta.atoms, frames: meta.frames,
                lo: meta.lo, span: meta.span, species, speciesOf, offset: [0, 0, 0] }],
    styles,
    labels: (meta.labels || []).map(l => ({ text: l.text, p: l.p, size: l.size })),
    view: { scale: DEFAULT_SCALE }
  };
}

/* ---------- building a scene from an import ---------- */
/* symbols: one element symbol per atom, in file order */
export function makeSystem(id, name, symbols, frames, lo, span){
  const species = [...new Set(symbols)];
  return { id, name, file: `traj-${id}.bin`, atoms: symbols.length, frames, lo, span,
           species, speciesOf: symbols.map(s => species.indexOf(s)), offset: [0, 0, 0] };
}

export function newScene(title){
  return { version: SCENE_VERSION, title, subtitle: '', author: '', description: '',
           listed: false, systems: [], styles: [], labels: [], view: { scale: DEFAULT_SCALE } };
}

/* Give every element in the scene a rule of its own, so the editor has something to
   edit. Element rules go before the highlights, which must keep the last word. */
export function ensureElementStyles(scene){
  const have = new Set(scene.styles.filter(s => s.match && s.match.element && !s.match.indices && s.match.system == null)
                                   .map(s => s.match.element));
  let at = scene.styles.findIndex(s => s.match && s.match.indices);
  if(at < 0) at = scene.styles.length;
  for(const sys of scene.systems)
    for(const symbol of sys.species)
      if(!have.has(symbol)){
        have.add(symbol);
        scene.styles.splice(at++, 0, { name: symbol, match: { element: symbol }, ...elementStyle(symbol), visible: true });
      }
  return scene;
}

/* a..z, then a random suffix: ids only have to be unique within one scene */
export function freeSystemId(scene){
  const used = new Set(scene.systems.map(s => s.id));
  for(const c of 'abcdefghijklmnopqrstuvwxyz') if(!used.has(c)) return c;
  return Math.random().toString(36).slice(2, 8);
}

/* ---------- styles -> draw groups ---------- */
/* Atoms that end up with the same element and the same set of matching rules share
   one look, hence one InstancedMesh. Returns
   [{system, symbol, name, style:{color,radius,metallic,roughness,visible}, idx}] */
export function resolveGroups(scene){
  const styles = scene.styles || [], out = [];
  scene.systems.forEach((sys, si) => {
    const n = sys.atoms, keys = new Array(n).fill('');
    styles.forEach((rule, ri) => {
      const m = rule.match || {};
      if(m.system != null && m.system !== sys.id) return;
      const hit = i => {
        if(m.element == null || sys.species[sys.speciesOf[i]] === m.element) keys[i] += ri + ',';
      };
      if(m.indices) eachIndex(m.indices, n, hit);
      else for(let i = 0; i < n; i++) hit(i);
    });
    const buckets = new Map();
    for(let i = 0; i < n; i++){
      const key = sys.speciesOf[i] + '|' + keys[i];
      let b = buckets.get(key);
      if(!b){ b = { species: sys.speciesOf[i], rules: keys[i], atoms: [] }; buckets.set(key, b); }
      b.atoms.push(i);
    }
    for(const b of buckets.values()){
      const symbol = sys.species[b.species];
      const style = { ...elementStyle(symbol), visible: true };
      let name = symbol;
      for(const ri of b.rules.split(',').filter(Boolean)){
        const { name: ruleName, match, ...look } = styles[+ri];
        Object.assign(style, look);
        if(ruleName) name = ruleName;
      }
      out.push({ system: si, symbol, name, style, idx: Uint32Array.from(b.atoms) });
    }
  });
  return out;
}

/* ---------- geometry ---------- */
/* the middle of a trajectory's bounding box, which it turns about */
export const systemCentre = s => [0, 1, 2].map(a => s.lo[a] + s.span[a] / 2);

/* a point of a trajectory (its own coordinates) where the scene shows it: turned
   about the middle by `rotation` (x, then y, then z, degrees), then moved by `offset` */
export function placePoint(s, p){
  const c = systemCentre(s), off = s.offset || [0, 0, 0], [rx, ry, rz] = (s.rotation || [0, 0, 0]).map(d => d * Math.PI / 180);
  let [x, y, z] = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
  [y, z] = [y * Math.cos(rx) - z * Math.sin(rx), y * Math.sin(rx) + z * Math.cos(rx)];
  [x, z] = [x * Math.cos(ry) + z * Math.sin(ry), -x * Math.sin(ry) + z * Math.cos(ry)];
  [x, y] = [x * Math.cos(rz) - y * Math.sin(rz), x * Math.sin(rz) + y * Math.cos(rz)];
  return [x + c[0] + off[0], y + c[1] + off[1], z + c[2] + off[2]];
}

export function sceneBounds(scene){
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const take = p => { for(let a = 0; a < 3; a++){ lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]); } };
  for(const s of scene.systems){
    for(let k = 0; k < 8; k++)                                // the corners of the box the atoms move in
      take(placePoint(s, [0, 1, 2].map(a => s.lo[a] + ((k >> a) & 1) * s.span[a])));
    if(s.cell && s.cell.visible !== false)                    // a drawn box counts as part of the structure
      for(let k = 0; k < 8; k++)
        take(placePoint(s, [0, 1, 2].map(a => s.cell.origin[a] + [0, 1, 2].reduce((sum, j) => sum + ((k >> j) & 1) * s.cell.vectors[j][a], 0))));
  }
  return { lo, hi };
}

/* Where the visitor stands at a given scale. A saved view is stored at the scale it
   was saved at and stretched to the current one; without one, stand back far enough
   to see the whole structure on a 16:9 screen, eyes level with its middle. `auto`
   marks that guess, which the viewer keeps on the floor in VR. */
export const EYE_HEIGHT = 1.6;
export function startView(scene, scale){
  const v = scene.view || {};
  if(v.player){
    const k = scale / (v.scale || scale);
    return { player: v.player.map(c => c * k), yaw: v.yaw || 0, pitch: v.pitch || 0, auto: false };
  }
  const { lo, hi } = sceneBounds(scene);
  if(scene.grid && scene.systems.length > 1){
    /* a grid of structures: from above the front, looking down over the rows, which
       would hide one another at eye level */
    const tilt = 0.6, mid = [0, 1, 2].map(a => (lo[a] + hi[a]) / 2);
    const dist = 1.25 * Math.max((hi[0] - lo[0]) / 2 / 1.13, 0.8 * (hi[2] - lo[2]), hi[1] - lo[1]);
    return { player: [mid[0] * scale, Math.max(0, (mid[1] + dist * Math.sin(tilt)) * scale - EYE_HEIGHT),
                      (mid[2] + dist * Math.cos(tilt)) * scale], yaw: 0, pitch: -tilt, auto: true };
  }
  const back = Math.max((hi[0] - lo[0]) / 2 / 1.13, (hi[1] - lo[1]) / 1.27);
  const rise = Math.max(0, (lo[1] + hi[1]) / 2 * scale - EYE_HEIGHT);
  return { player: [(lo[0] + hi[0]) / 2 * scale, rise, (hi[2] + back) * scale + 1.2], yaw: 0, pitch: 0, auto: true };
}

/* ---------- loading ---------- */
/* Fetches a scene document and the buffers it names, which sit next to it.
   Also accepts a v1 meta.json. Returns {scene, buffers: {file: Int16Array}}. */
export async function fetchScene(url){
  const get = async (u, kind) => {
    const r = await fetch(u);
    if(!r.ok) throw new Error(`${r.status} for ${u}`);
    return r[kind]();
  };
  let scene = await get(url, 'json');
  if(scene.version === undefined && scene.groups) scene = upgradeV1(scene);
  validateScene(scene);
  const buffers = {};
  await Promise.all([...bufferSizes(scene).keys()].map(async file => {
    buffers[file] = new Int16Array(await get(new URL(file, url), 'arrayBuffer'));
  }));
  checkBuffers(scene, buffers);
  return { scene, buffers };
}

/* how many int16 values each trajectory buffer must hold: Map file -> length */
export function bufferSizes(scene){
  const need = new Map();
  for(const s of scene.systems)
    need.set(s.file, Math.max(need.get(s.file) || 0, (s.at || 0) + s.frames * s.atoms * 3));
  return need;
}

/* the part of its buffer that is this system's: frames x atoms x xyz */
export function systemData(sys, buffers){
  const b = buffers[sys.file], at = sys.at || 0;
  return at === 0 && b.length === sys.frames * sys.atoms * 3 ? b : b.subarray(at, at + sys.frames * sys.atoms * 3);
}

export function checkBuffers(scene, buffers){
  for(const [file, want] of bufferSizes(scene)){
    const got = buffers[file] ? buffers[file].length : 0;
    const one = scene.systems.filter(s => s.file === file);
    if(got < want || (one.length === 1 && !one[0].at && got !== want)){
      const s = one[0];
      throw new Error(one.length === 1
        ? `${file} holds ${got} values, the scene expects ${want} (${s.frames} frames x ${s.atoms} atoms x 3)`
        : `${file} holds ${got} values, the ${one.length} structures stored in it need ${want}`);
    }
  }
}

/* ---------- sets of structures on a grid ---------- */
/* The box a system takes up as it is turned, before its offset: atoms and drawn cell. */
export function footprint(sys){
  return sceneBounds({ systems: [{ ...sys, offset: [0, 0, 0] }] });
}

export const GRID_DEFAULTS = { perRow: 0, mode: 'edge', dx: 6, dz: 6, tags: true };

/* a name tag's size (as label.size) so that `chars` letters fit in `width` Å; the
   viewer draws a label 1.6 x size high, about 0.37 x that wide per letter */
const tagSizeFor = (chars, width) => width / (1.6 * (37 * chars + 32) / 96);

/* Sets the systems, in their order, on a grid on the floor: `perRow` to a row (0 picks
   a square), rows running from the front (z = 0) to the back, the grid centred on x = 0.
     mode 'centre': dx and dz (Å) from the middle of one box to the middle of the next;
     mode 'edge':   dx and dz are the gaps between the boxes, the columns as wide as
                    their widest structure and the rows as deep as their deepest, so
                    that structures of very different sizes never overlap.
   With tags, every structure gets a name tag (a label with `tag` = its id) under its
   front edge, and stands that much higher. Returns the tags made. */
export function gridLayout(scene, opts = {}){
  const o = { ...GRID_DEFAULTS, ...opts }, sys = scene.systems, n = sys.length;
  scene.labels = (scene.labels || []).filter(l => l.tag == null);
  if(!n) return [];
  const perRow = Math.min(n, Math.max(1, Math.round(o.perRow) || Math.ceil(Math.sqrt(n))));
  const rows = Math.ceil(n / perRow), dx = Math.max(0, +o.dx || 0), dz = Math.max(0, +o.dz || 0);
  const r3 = v => Math.round(v * 1000) / 1000 || 0;          // never -0
  const boxes = sys.map(footprint);
  const size = (b, a) => b.hi[a] - b.lo[a];
  const colW = new Array(perRow).fill(0), rowD = new Array(rows).fill(0);
  boxes.forEach((b, k) => {
    colW[k % perRow] = Math.max(colW[k % perRow], size(b, 0));
    rowD[Math.floor(k / perRow)] = Math.max(rowD[Math.floor(k / perRow)], size(b, 2));
  });
  let xs, zs;                                            // the middle of each column and row
  if(o.mode === 'centre'){
    xs = colW.map((_, j) => j * dx);
    zs = rowD.map((_, r) => -r * dz);
  }else{
    let x = 0, z = 0;
    xs = colW.map(w => { const c = x + w / 2; x += w + dx; return c; });
    zs = rowD.map(d => { const c = -(z + d / 2); z += d + dz; return c; });
  }
  const mid = (xs[0] + xs[perRow - 1]) / 2;
  /* one tag height for all, so the structures stand level; long names are drawn smaller */
  const pitch = j => o.mode === 'centre' ? (perRow > 1 ? dx : colW[j] + dx) : colW[j] + dx;
  const widths = [...colW].sort((a, b) => a - b), median = widths[Math.floor(widths.length / 2)] || 1;
  const cap = Math.min(2.5, Math.max(0.6, 0.12 * median));
  const lift = o.tags ? cap * 1.6 + 1 : 0;
  const tags = [];
  sys.forEach((s, k) => {
    const b = boxes[k], j = k % perRow, r = Math.floor(k / perRow);
    const cx = xs[j] - mid, cz = zs[r];
    s.offset = [r3(cx - (b.lo[0] + b.hi[0]) / 2), r3(lift - b.lo[1]), r3(cz - (b.lo[2] + b.hi[2]) / 2)];
    if(!o.tags) return;
    const text = s.name || s.id;
    const tagSize = Math.max(0.3, Math.min(cap, tagSizeFor(text.length, 0.92 * Math.max(pitch(j), 1))));
    tags.push({ text, p: [r3(cx), r3(cap * 0.8 + 0.4), r3(cz + size(b, 2) / 2)], size: r3(tagSize), tag: s.id });
  });
  scene.labels.push(...tags);
  scene.grid = { perRow: Math.round(o.perRow) || 0, mode: o.mode === 'centre' ? 'centre' : 'edge', dx, dz, tags: !!o.tags };
  return tags;
}

/* file names in the order people expect: struct_2 before struct_10 */
export const naturalOrder = (a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
