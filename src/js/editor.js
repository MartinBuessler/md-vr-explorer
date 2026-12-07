/* The scene editor — the viewer plus a panel that edits the scene document.

   `doc` is the scene as it will be saved. Every edit changes `doc` and calls touch(),
   which hands the viewer a fresh copy to draw. Trajectory buffers are never edited:
   they are uploaded once, the first time the scene is saved after they were added. */
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { boot } from './viewer.js';
import { makeSystem, newScene, ensureElementStyles, freeSystemId, sceneBounds,
         eachIndex, compactIndices, parseIndexText, formatIndexText, footprint,
         gridLayout, naturalOrder, systemData, GRID_DEFAULTS,
         DEFAULT_BACKGROUND, DEFAULT_SCALE, BOX_DEFAULTS,
         geometrySettings, setGeometry, GEOMETRY_DEFAULTS, speciesRows, correctElement } from './lib/scene.js';
import { splitXYZ } from './lib/xyz.js';
import { suggestStride } from './lib/quantise.js';
import { HUB, uploadLimitMB } from './hub-config.js';
import { elementName, elementStyle, SYMBOLS } from './lib/elements.js';
import { convertTrajectory, createConverter, sniffFormat, isSceneFiles, readSceneFiles } from './import.js';
import { loadScene, saveTrajectory, saveScene, removeScene, newId, viewUrl, getEntry, claimScene,
         listFolders, createFolder } from './store.js';
import { ensureSignedIn, account } from './login.js';
import { METHODS, CODES, TOPICS, LICENCE, cleanKeywords } from './lib/keywords.js';

const REPR_OPTIONS = [['spheres', 'Spheres'], ['ballstick', 'Ball and stick'], ['licorice', 'Sticks (licorice)'],
                      ['surface', 'Smooth surface (QuickSurf)'], ['polyhedra', 'Coordination polyhedra']];
const BACKGROUNDS = { studio: [DEFAULT_BACKGROUND, null], white: ['#ffffff', null], black: ['#111318', null],
                      sky: ['#ffffff', '#9fb8d8'] };
const MAX_OBJECT_BYTES = 15e6;
const MANY = 12;                             // more trajectories than this are listed one line each
const FFLATE = 'https://cdn.jsdelivr.net/npm/fflate@0.8.2/+esm';
/* in a folder or zip of structures, files that are certainly something else */
const NOT_STRUCTURES = /\.(png|jpe?g|gif|svg|webp|pdf|md|txt|log|py|ipynb|sh|json|csv|docx?|xlsx?|pptx?|gz|tgz|tar|bz2|xz|zip|bin|html?)$/i;
import { fetchStandalone } from './lib/standalone.js';

const $ = id => document.getElementById(id);
function h(tag, props = {}, ...kids){
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(k => k != null));
  return e;
}
const round = v => Math.round(v * 1000) / 1000;
const shown2 = v => Math.round(v * 100) / 100;     // what a coordinate box shows; the scene keeps its own precision

let doc = null, buffers = {}, id = null, viewer = null, gizmo = null;
const unsaved = new Set();                 // trajectory files the hub does not have yet
let dirty = false, busy = '';
let me = null, entry = null, folders = [], mayEdit = true;
let limitMB = HUB.maxBufferMB;               // the largest trajectory this member may upload (hub-config.js)
let access = null;                         // {owner, ownerName, folder}: who the scene belongs to
let selection = [];                        // [{system: index, atom, p: point in scene coordinates}]
let activeLabel = -1;                      // the label the move gizmo is attached to
const unfolded = new Set();                  // style rules whose details are unfolded

/* ---------- drawing ---------- */
/* the saved scene, plus a marker over whatever is selected */
function shown(){
  if(!selection.length) return doc;
  const marks = [];
  doc.systems.forEach((sys, si) => {
    const atoms = selection.filter(s => s.system === si).map(s => s.atom);
    if(atoms.length) marks.push({ name: 'Selected', match: { system: sys.id, indices: compactIndices(atoms) },
                                  color: '#ffe14d', metallic: 0, roughness: 0.35, visible: true });
  });
  return { ...doc, styles: [...doc.styles, ...marks] };
}
function redraw(){
  viewer.applyScene(shown(), buffers);
  attachGizmo();
}
function touch(){
  dirty = true;
  saveState();
  renderCounts();
  redraw();
}
/* for edits that change only words: rebuilding hundreds of structures per keystroke is slow */
function touchText(){
  dirty = true;
  saveState();
  renderCounts();
  viewer.applyText(shown());
}

/* ---------- status ---------- */
function saveState(){
  $('saveState').textContent = busy || (dirty ? (id ? 'Unsaved changes' : 'Not saved yet') : 'Saved');
  $('saveState').classList.toggle('pending', dirty && !busy);
  $('save').classList.toggle('primary', dirty || !id);
}
/* how much each section holds, beside its heading, so a folded section still says what is in it */
function renderCounts(){
  const k = doc.keywords || {};
  const set = (id, n, title) => { const e = $(id); e.textContent = n ? String(n) : ''; e.title = n ? title : ''; };
  const words = (k.method ? 1 : 0) + (k.code ? 1 : 0) + (k.topics || []).length + (k.tags || []).length + (k.doi ? 1 : 0);
  set('nKeywords', words, `${words} set`);
  set('nSystems', doc.systems.length, `${doc.systems.length} trajectories`);
  set('nStyles', doc.styles.length, `${doc.styles.length} rules`);
  const own = doc.labels.filter(l => l.tag == null).length;
  set('nLabels', own, `${own} labels`);
  set('nObjects', (doc.objects || []).length, `${(doc.objects || []).length} objects`);
}
function notice(text, bad = false){
  const n = $('notice');
  n.textContent = text;
  n.hidden = !text;
  n.classList.toggle('bad', bad);
}

/* ---------- scene fields ---------- */
function bind(inputId, get, set){
  const e = $(inputId), prop = e.type === 'checkbox' ? 'checked' : 'value';
  e[prop] = get();
  e.addEventListener(e.type === 'checkbox' ? 'change' : 'input', () => { set(e[prop]); touchText(); });
}
function bindFields(){
  bind('fTitle', () => doc.title || '', v => { doc.title = v; });
  bind('fSubtitle', () => doc.subtitle || '', v => { doc.subtitle = v; });
  bind('fAuthor', () => doc.author || '', v => { doc.author = v; });
  bind('fDescription', () => doc.description || '', v => { doc.description = v; });
  bindAccess();
  bindKeywords();
}

/* ---------- visibility, licence, folder ---------- */
/* Private: out of the gallery, but the link can be shared for viewing. Public: in the
   gallery and its search, and only under CC BY 4.0, which the author has to accept. */
function renderAccess(){
  const pub = doc.listed === true;
  $('vPublic').checked = pub;
  $('vPrivate').checked = !pub;
  $('licenceRow').hidden = !pub;
  $('fLicence').checked = doc.licence === LICENCE;
  const mine = folders.filter(f => me.admin || (f.members || []).includes(me.uid) || f.id === access.folder);
  $('fFolder').replaceChildren(
    h('option', { value: '', textContent: 'No folder (only you and the admin can edit)' }),
    ...mine.sort((a, b) => a.name.localeCompare(b.name)).map(f => h('option', { value: f.id, textContent: f.name })),
    h('option', { value: '+', textContent: 'New folder…' }));
  $('fFolder').value = access.folder || '';
  $('ownerNote').textContent = access.owner === me.uid ? '' : `Owner: ${access.ownerName || 'unknown'}.`;
}
function bindAccess(){
  const pick = pub => { doc.listed = pub; renderAccess(); touchText(); };
  $('vPrivate').onchange = () => pick(false);
  $('vPublic').onchange = () => pick(true);
  $('fLicence').onchange = e => { if(e.target.checked) doc.licence = LICENCE; else delete doc.licence; touchText(); };
  $('fFolder').onchange = async e => {
    if(e.target.value === '+'){
      const name = prompt('Name of the new folder, e.g. the project:');
      if(name && name.trim()){
        try{
          const fid = await createFolder(name.trim(), me.uid);
          folders.push({ id: fid, name: name.trim(), owner: me.uid, members: [me.uid] });
          access.folder = fid;
        }catch(err){ notice(err.message, true); }
      }
      renderAccess();
    }else access.folder = e.target.value;
    renderAccess();
    touchText();
  };
  renderAccess();
}

/* ---------- keywords ---------- */
function bindKeywords(){
  doc.keywords = cleanKeywords(doc.keywords);
  const k = doc.keywords;
  const options = (list, none) => [h('option', { value: '', textContent: none }),
                                   ...list.map(([v, t]) => h('option', { value: v, textContent: t }))];
  $('kMethod').replaceChildren(...options(METHODS, 'Choose…'));
  $('kCode').replaceChildren(...options(CODES, 'Choose…'));
  $('kMethod').value = k.method; $('kCode').value = k.code;
  $('kMethod').onchange = e => { k.method = e.target.value; touchText(); };
  $('kCode').onchange = e => { k.code = e.target.value; touchText(); };
  $('kTopics').replaceChildren(...TOPICS.map(([v, t]) => h('label', { className: 'chip' },
    h('input', { type: 'checkbox', checked: k.topics.includes(v),
      onchange(e){ k.topics = e.target.checked ? [...k.topics, v] : k.topics.filter(x => x !== v); touchText(); } }), t)));
  $('kTags').value = k.tags.join(', ');
  $('kTags').onchange = e => { k.tags = cleanKeywords({ tags: e.target.value }).tags; e.target.value = k.tags.join(', '); touchText(); };
  $('kDoi').value = k.doi;
  $('kDoi').onchange = e => { k.doi = cleanKeywords({ doi: e.target.value }).doi; e.target.value = k.doi; touchText(); };
}

/* ---------- trajectories ---------- */
/* a structure's name is on its tag too */
function renameSystem(sys, name){
  sys.name = name;
  const tag = doc.labels.find(l => l.tag === sys.id);
  if(tag) tag.text = name || sys.id;
}
function renderSystems(){
  if(doc.systems.length > MANY){                 // a set of structures: one line each, placed by the grid
    const atoms = doc.systems.reduce((n, s) => n + s.atoms, 0);
    $('systems').replaceChildren(
      h('p', { className: 'hint', textContent: `${doc.systems.length.toLocaleString('en')} trajectories, ` +
        `${atoms.toLocaleString('en')} atoms in all. The grid below places them; click an atom to see which one it belongs to.` }),
      speciesList(doc.systems, 'in all the structures'),
      h('div', { className: 'syslist' }, ...doc.systems.map((sys, i) => h('div', { className: 'sysrow' },
        h('input', { value: sys.name || '', maxLength: 60, ariaLabel: `Name of trajectory ${i + 1}`,
          onchange(e){ renameSystem(sys, e.target.value); touch(); renderStyles(); } }),
        h('span', { className: 'meta', textContent: sys.frames > 1 ? `${sys.atoms} at · ${sys.frames} st` : `${sys.atoms} atoms`,
                    title: `${sys.atoms} atoms · ${sys.frames} steps` }),
        h('button', { className: 'link danger', textContent: 'Remove', onclick(){ removeSystem(i); } })))));
    return;
  }
  $('systems').replaceChildren(...doc.systems.map((sys, i) => {
    const num = axis => h('input', { type: 'number', step: '1', value: sys.offset[axis], title: 'xyz'[axis],
      oninput(e){ sys.offset[axis] = +e.target.value || 0; touch(); } });
    const turn = axis => h('input', { type: 'number', step: '15', value: (sys.rotation || [0, 0, 0])[axis], title: `about ${'xyz'[axis]}`,
      oninput(e){ sys.rotation ||= [0, 0, 0]; sys.rotation[axis] = +e.target.value || 0;
                  if(sys.rotation.every(v => !v)) delete sys.rotation; touch(); } });
    return h('div', { className: 'card' },
      h('label', {}, 'Name', h('input', { value: sys.name || '', maxLength: 60,
        placeholder: doc.systems.length > 1 ? 'e.g. −1.5 V, or 300 K' : 'shown when there are several',
        oninput(e){ renameSystem(sys, e.target.value); touch(); renderStyles(); } })),
      h('div', { className: 'meta', textContent: `${sys.atoms} atoms · ${sys.frames} steps` }),
      speciesList([sys]),
      h('div', { className: 'triple' }, h('span', { textContent: 'Offset (Å)' }), num(0), num(1), num(2)),
      h('div', { className: 'triple' }, h('span', { textContent: 'Rotation (°)' }), turn(0), turn(1), turn(2)),
      sys.cell ? h('label', { className: 'check' },
        h('input', { type: 'checkbox', checked: sys.cell.visible !== false,
          onchange(e){ sys.cell.visible = e.target.checked; touch(); } }), 'Show the simulation cell') : null,
      doc.systems.length > 1
        ? h('button', { className: 'link danger', textContent: 'Remove', onclick(){ removeSystem(i); } }) : null);
  }));
}

/* The elements the importer found, each with its count and a menu of all elements: a
   wrong one (a label read as the wrong element, a LAMMPS type mapped wrongly) is
   corrected here. The atoms take the new element's defaults (colour, radius, bonds),
   then the style rules; choosing the element read at first undoes it. */
function speciesList(systems, where = ''){
  const options = now => SYMBOLS.map(s => h('option', { value: s, textContent: `${s} · ${elementName(s)}`, selected: s === now }));
  return h('div', { className: 'species' },
    h('span', { className: 'meta', textContent: `Elements ${where}`.trim(),
                title: 'If an element was read wrongly, choose the right one: the atoms take its defaults, then the rules.' }),
    ...speciesRows(systems).map(r => h('label', { className: 'speciesrow' },
      h('select', { ariaLabel: `Element of the atoms read as ${r.read}`,
        onchange(e){
          correctElement(systems, r.read, e.target.value);
          dropUnusedElementRules();
          ensureElementStyles(doc);
          renderSystems(); renderStyles(); renderGeometry();
          touch();
        } }, ...options(r.now)),
      h('span', { textContent: `× ${r.count.toLocaleString('en')}` + (r.now !== r.read ? ` · read as ${r.read}` : '') }))));
}

/* the rule of an element no longer in the scene goes with it, unless the author changed
   it; choosing the element again brings a fresh one (ensureElementStyles) */
function dropUnusedElementRules(){
  const present = new Set(doc.systems.flatMap(s => s.species));
  doc.styles = doc.styles.filter(st => {
    const m = st.match || {};
    if(!m.element || m.indices || m.system != null || present.has(m.element)) return true;
    return JSON.stringify(st) !== JSON.stringify({ name: m.element, match: { element: m.element }, ...elementStyle(m.element), visible: true });
  });
}

function addImported(got){
  const sys = makeSystem(freeSystemId(doc), got.name, got.r.symbols, got.r.frames, got.r.lo, got.r.span);
  if(got.r.cell) sys.cell = { ...got.r.cell, visible: true };
  if(doc.systems.length)                                   // stand it to the right of what is there
    sys.offset = [round(sceneBounds(doc).hi[0] + (doc.grid && doc.grid.mode !== 'centre' ? doc.grid.dx : 6) - sys.lo[0]), 0, 0];
  doc.systems.push(sys);
  buffers[sys.file] = got.r.data;
  unsaved.add(sys.file);
  ensureElementStyles(doc);
  const kept = got.r.frames === got.r.totalFrames ? `${got.r.frames} frames` : `${got.r.frames} of ${got.r.totalFrames} frames`;
  notice([`Imported ${got.r.atoms} atoms, ${kept} from the ${got.r.format} file.`, ...got.r.warnings].join(' '));
}

function removeSystem(i){
  const [sys] = doc.systems.splice(i, 1);
  doc.styles = doc.styles.filter(s => !(s.match && s.match.system === sys.id));
  doc.labels = doc.labels.filter(l => l.tag !== sys.id);
  if(!doc.systems.some(s => s.file === sys.file)) unsaved.delete(sys.file);   // others may share its buffer
  selection = [];
  renderAll();
  touch();
}

/* ---------- grid of structures ---------- */
/* the same fields sit in the Trajectories section (prefix g) and in the import dialog (prefix i) */
function readGrid(p){
  return { perRow: Math.max(0, Math.floor(+$(p + 'PerRow').value) || 0), mode: $(p + 'Mode').value,
           dx: Math.max(0, +$(p + 'Dx').value || 0), dz: Math.max(0, +$(p + 'Dz').value || 0), tags: $(p + 'Tags').checked };
}
function fillGrid(p, g){
  $(p + 'PerRow').value = g.perRow || '';
  $(p + 'Mode').value = g.mode === 'centre' ? 'centre' : 'edge';
  $(p + 'Dx').value = g.dx;
  $(p + 'Dz').value = g.dz;
  $(p + 'Tags').checked = !!g.tags;
  gridWords(p);
}
function gridWords(p){
  const c = $(p + 'Mode').value === 'centre';
  $(p + 'DxText').textContent = c ? 'Across' : 'Gap across';
  $(p + 'DzText').textContent = c ? 'Between rows' : 'Gap between rows';
  $(p + 'Mode').title = c ? 'The same distance between the middles of all boxes: suits structures of similar size.'
                          : 'Each column as wide as its widest structure, each row as deep as its deepest, '
                            + 'then the gap: structures of any size never overlap.';
}
/* switching what the two distances mean turns one into the other, roughly */
function bindGridMode(p, widest){
  $(p + 'Mode').onchange = () => {
    const c = $(p + 'Mode').value === 'centre', [wx, wz] = widest();
    for(const [k, w] of [['Dx', wx], ['Dz', wz]]){
      const v = +$(p + k).value || 0;
      $(p + k).value = Math.max(0, Math.round(c ? v + w : v - w));
    }
    gridWords(p);
  };
}
/* the widest and the deepest structure, in Å */
function widestBoxes(){
  return [0, 2].map(a => Math.ceil(Math.max(0, ...doc.systems.map(s => { const b = footprint(s); return b.hi[a] - b.lo[a]; }))));
}

function arrange(){
  gridLayout(doc, readGrid('g'));
  renderSystems();
  renderLabels();
  touch();
  if(!doc.view.player && doc.view.mode !== 'orbit') viewer.resetView();
}

/* Many structures at once: kept in a few shared buffers (one per 20 MB), each
   structure `at` its place in one, then set on the grid chosen in the dialog. */
function addSet(got){
  const items = [...got.items].sort((a, b) => naturalOrder(a.name, b.name));
  const cap = HUB.maxBufferMB * 1e6 / 2, packs = [];   // int16 values per shared buffer
  let pack = null, atoms = 0;
  for(const it of items){
    const sys = makeSystem(freeSystemId(doc), it.name, it.r.symbols, it.r.frames, it.r.lo, it.r.span);
    if(it.r.cell) sys.cell = { ...it.r.cell, visible: true };
    const len = it.r.data.length;
    if(!pack || pack.length + len > cap){
      pack = { file: `traj-${Math.random().toString(36).slice(2, 10)}.bin`, parts: [], length: 0 };
      packs.push(pack);
    }
    sys.file = pack.file;
    if(pack.length) sys.at = pack.length;
    pack.parts.push(it.r.data);
    pack.length += len;
    atoms += sys.atoms;
    doc.systems.push(sys);
  }
  for(const p of packs){
    const all = new Int16Array(p.length);
    let at = 0;
    for(const d of p.parts){ all.set(d, at); at += d.length; }
    buffers[p.file] = all;
    unsaved.add(p.file);
  }
  ensureElementStyles(doc);
  gridLayout(doc, got.grid);
  fillGrid('g', doc.grid);
  const rows = Math.ceil(doc.systems.length / (doc.grid.perRow || Math.ceil(Math.sqrt(doc.systems.length))));
  const lines = [`Imported ${items.length.toLocaleString('en')} structures (${atoms.toLocaleString('en')} atoms), ` +
                 `set on a grid of ${rows} row${rows === 1 ? '' : 's'}.`];
  if(got.failed.length) lines.push(`Skipped ${got.failed.length}: ` +
    got.failed.slice(0, 4).map(f => `${f.name} (${f.why.replace(/\.$/, '')})`).join('; ') + (got.failed.length > 4 ? '; …' : '') + '.');
  if(JSON.stringify(doc).length > 850000)
    lines.push('This is more than one scene can hold (about 250,000 atoms in all); split the set into several scenes.');
  notice(lines.join(' '), got.failed.length > 0);
}

/* an unsaved shared buffer goes up holding only the structures still in the scene */
function compactUnsaved(){
  for(const file of [...unsaved]){
    if(!file.startsWith('traj-')) continue;
    const users = doc.systems.filter(s => s.file === file);
    if(!users.length){ unsaved.delete(file); delete buffers[file]; continue; }
    const need = users.reduce((n, s) => n + s.frames * s.atoms * 3, 0);
    if(need === buffers[file].length) continue;
    const out = new Int16Array(need);
    let at = 0;
    for(const s of users){
      out.set(systemData(s, buffers), at);
      if(at) s.at = at; else delete s.at;
      at += s.frames * s.atoms * 3;
    }
    buffers[file] = out;
  }
}

/* ---------- atoms: style rules ---------- */
function countIndices(list){
  let n = 0;
  eachIndex(list, Infinity, () => n++);
  return n;
}
const systemLabel = sid => { const s = doc.systems.find(x => x.id === sid); return s ? (s.name || `trajectory ${sid}`) : sid; };

function describeRule(st){
  const m = st.match || {};
  if(m.indices){
    const n = countIndices(m.indices);
    return `${n} atom${n === 1 ? '' : 's'}` + (m.system != null && doc.systems.length > 1 ? ` in ${systemLabel(m.system)}` : '');
  }
  return (m.element ? `every ${elementName(m.element).toLowerCase()}` : 'every atom') + reprNote(st);
}
const reprNote = st => st.repr && st.repr !== 'spheres' ? ` · ${(REPR_OPTIONS.find(([v]) => v === st.repr) || [, st.repr])[1].toLowerCase()}` : '';

/* a range input for a number the rule may leave unset (then `def` applies) */
function rangeOf(st, key, label, min, max, step, def){
  const out = h('span', { className: 'val', textContent: String(st[key] ?? def) });
  return h('label', {}, h('span', { className: 'rangehead' }, label, out), h('input', { type: 'range', min, max, step, value: st[key] ?? def,
    oninput(e){ st[key] = +e.target.value; out.textContent = e.target.value; touch(); } }));
}
/* how the rule's atoms are drawn, and that representation's settings */
function reprFields(st){
  const kind = st.repr || 'spheres';
  const fields = [h('label', {}, 'Drawn as', h('select', {
    onchange(e){ if(e.target.value === 'spheres') delete st.repr; else st.repr = e.target.value; renderStyles(); touch(); } },
    ...REPR_OPTIONS.map(([v, t]) => h('option', { value: v, textContent: t, selected: kind === v }))))];
  if(kind === 'surface') fields.push(
    rangeOf(st, 'opacity', 'Opacity', 0.05, 1, 0.05, 0.35),
    rangeOf(st, 'smooth', 'Smoothness', 0.8, 3, 0.1, 1.4),
    h('label', {}, 'Detail', h('select', { onchange(e){ st.detail = e.target.value; touch(); } },
      ...[['coarse', 'coarse (fast)'], ['normal', 'normal'], ['fine', 'fine (slow for big systems)']]
        .map(([v, t]) => h('option', { value: v, textContent: t, selected: (st.detail || 'normal') === v })))),
    h('p', { className: 'hint', textContent: 'All atoms of rules drawn as a surface with the same settings form one skin, tinted by the atoms under it.' }));
  if(kind === 'polyhedra'){
    const species = [...new Set(doc.systems.flatMap(s => s.species))].sort();
    fields.push(
      h('label', {}, 'Around them, the atoms of', h('select', { onchange(e){ st.ligand = e.target.value; touch(); } },
        ...species.map(s => h('option', { value: s, textContent: `${elementName(s)} (${s})`, selected: (st.ligand || 'O') === s })))),
      h('label', {}, 'Closer than (Å)', h('input', { type: 'number', min: 0.5, max: 6, step: 0.05, value: st.cutoff ?? '',
        placeholder: 'from the covalent radii',
        oninput(e){ if(e.target.value === '') delete st.cutoff; else st.cutoff = Math.max(0.5, +e.target.value || 0.5); touch(); } })),
      rangeOf(st, 'opacity', 'Opacity', 0.1, 1, 0.05, 0.8));
  }
  if(kind === 'ballstick' || kind === 'licorice') fields.push(h('p', { className: 'hint',
    textContent: 'Bonds join atoms drawn as ball and stick or sticks, from the covalent radii, frame by frame. ' +
                 (geometrySettings(doc).metalBonds ? 'Metal–metal bonds are drawn too (under Geometry).'
                                                   : 'Metal–metal bonds are not drawn unless switched on under Geometry.') }));
  return fields;
}

function slider(st, key, label){
  return h('label', {}, label, h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: st[key],
    oninput(e){ st[key] = +e.target.value; touch(); } }));
}

function renderStyles(){
  $('styles').replaceChildren(...doc.styles.map((st, i) => {
    const m = st.match || (st.match = {});
    const picked = !!m.indices;
    const name = h('span', { className: 'name', textContent: st.name || 'unnamed' });
    const head = h('div', { className: 'rulehead' },
      'color' in st
        ? h('input', { type: 'color', value: st.color, title: 'Colour', oninput(e){ st.color = e.target.value; touch(); } })
        : h('span', { className: 'nocolor', title: 'This rule does not set a colour' }),
      name,
      h('span', { className: 'kind', textContent: describeRule(st) }),
      h('label', { className: 'eye', title: 'Show these atoms' },
        h('input', { type: 'checkbox', checked: st.visible !== false,
          onchange(e){ st.visible = e.target.checked; touch(); } })),
      h('button', { className: 'link', textContent: unfolded.has(st) ? 'Less' : 'More',
        onclick(){ unfolded.has(st) ? unfolded.delete(st) : unfolded.add(st); renderStyles(); } }));
    if(!unfolded.has(st)) return h('div', { className: 'card rule' }, head);

    const error = h('p', { className: 'error', hidden: true });
    const body = [
      h('label', {}, 'Name in the legend', h('input', { value: st.name || '', maxLength: 40,
        oninput(e){ st.name = e.target.value; name.textContent = st.name || 'unnamed'; touch(); } })),
      h('label', {}, 'Radius (Å)', h('input', { type: 'number', min: 0.05, max: 10, step: 0.05,
        value: st.radius ?? '', placeholder: 'as the element',
        oninput(e){
          if(e.target.value === '') delete st.radius; else st.radius = Math.max(0.05, +e.target.value || 0.05);
          touch();
        } })),
      ...reprFields(st),
      'metallic' in st ? slider(st, 'metallic', 'Metallic') : null,
      'roughness' in st ? slider(st, 'roughness', 'Roughness') : null
    ];
    if(picked){
      if(!('color' in st)) body.push(h('button', { textContent: 'Give it a colour',
        onclick(){ st.color = '#ff7a1a'; renderStyles(); touch(); } }));
      body.push(h('label', {}, 'Atoms (numbered from 1)', h('input', { value: formatIndexText(m.indices),
        onchange(e){
          try{
            m.indices = parseIndexText(e.target.value);
            error.hidden = true;
            renderStyles();
            touch();
          }catch(err){ error.textContent = err.message; error.hidden = false; }
        } })), error);
      if(doc.systems.length > 1)
        body.push(h('label', {}, 'Trajectory', h('select', {
          onchange(e){ if(e.target.value) m.system = e.target.value; else delete m.system; renderStyles(); touch(); } },
          h('option', { value: '', textContent: 'all of them', selected: m.system == null }),
          ...doc.systems.map(s => h('option', { value: s.id, textContent: systemLabel(s.id), selected: m.system === s.id })))));
      body.push(h('button', { className: 'link danger', textContent: 'Delete this rule',
        onclick(){ doc.styles.splice(i, 1); renderStyles(); touch(); } }));
    }else if(m.element){
      body.push(h('button', { className: 'link', textContent: 'Back to the element default',
        onclick(){ Object.assign(st, elementStyle(m.element), { name: m.element, visible: true }); renderStyles(); touch(); } }));
    }
    return h('div', { className: 'card rule' }, head, h('div', { className: 'rulebody' }, ...body.filter(Boolean)));
  }));
}

/* ---------- atoms: selection ---------- */
function describeAtom(s){
  const sys = doc.systems[s.system];
  return `${elementName(sys.species[sys.speciesOf[s.atom]])}, atom ${s.atom + 1}` +
         (doc.systems.length > 1 ? ` of ${systemLabel(sys.id)}` : '');
}

function renderSelection(){
  if(!selection.length){
    $('selection').replaceChildren(h('p', { className: 'hint',
      textContent: 'Click an atom to select it; Shift-click adds more. Space pauses the motion.' }));
    return;
  }
  const clear = () => { selection = []; renderSelection(); redraw(); };
  $('selection').replaceChildren(h('div', { className: 'card selected' },
    h('div', { className: 'meta', textContent: selection.length === 1 ? describeAtom(selection[0])
                                                                      : `${selection.length} atoms selected` }),
    h('div', { className: 'actions' },
      h('button', { textContent: 'Highlight', onclick(){ ruleFromSelection({ name: 'Highlight', color: '#ff7a1a' }); } }),
      h('button', { textContent: 'Hide', onclick(){ ruleFromSelection({ name: 'Hidden', visible: false }); } }),
      h('button', { textContent: 'Label', onclick(){ const s = selection[0]; clear(); addLabel([s.p[0], s.p[1] + 1.5, s.p[2]], describeAtom(s).split(',')[0]); } }),
      h('button', { className: 'link', textContent: 'Clear', onclick: clear }))));
}

/* one rule per trajectory touched, placed last so it wins */
function ruleFromSelection(look){
  doc.systems.forEach((sys, si) => {
    const atoms = selection.filter(s => s.system === si).map(s => s.atom);
    if(!atoms.length) return;
    const rule = { ...look, match: { system: sys.id, indices: compactIndices(atoms) }, visible: look.visible !== false };
    doc.styles.push(rule);
    unfolded.add(rule);
  });
  selection = [];
  renderSelection();
  renderStyles();
  touch();
}

function watchClicks(){
  const cv = $('cv');
  let down = null;
  cv.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
  cv.addEventListener('pointerup', e => {
    const still = down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5;
    down = null;
    if(!still || gizmo.dragging || gizmo.axis) return;      // a look-around drag, or the move gizmo
    const hit = viewer.pick(e.clientX, e.clientY);
    if(!hit){ if(!e.shiftKey && selection.length){ selection = []; renderSelection(); redraw(); } return; }
    const item = { system: hit.system, atom: hit.atom,
                   p: viewer.three.world.worldToLocal(hit.point.clone()).toArray().map(round) };
    const at = selection.findIndex(s => s.system === item.system && s.atom === item.atom);
    if(e.shiftKey){ if(at >= 0) selection.splice(at, 1); else selection.push(item); }
    else selection = [item];
    renderSelection();
    redraw();
  });
}

/* ---------- labels ---------- */
function renderLabels(){
  const own = doc.labels.map((l, i) => [l, i]).filter(([l]) => l.tag == null), tags = doc.labels.length - own.length;
  $('labels').replaceChildren(...own.map(([l, i]) => {
    const num = axis => h('input', { type: 'number', step: '0.5', value: shown2(l.p[axis]), title: 'xyz'[axis],
      ariaLabel: `${'xyz'[axis]} (Å)`, oninput(e){ l.p[axis] = +e.target.value || 0; touch(); } });
    return h('div', { className: 'card compact' + (i === activeLabel ? ' active' : '') },
      h('div', { className: 'pair' },
        h('label', {}, 'Text', h('input', { value: l.text, maxLength: 80,
          oninput(e){ l.text = e.target.value; touch(); } })),
        h('label', {}, 'Size', h('input', { type: 'number', min: 0.2, step: 0.2, value: l.size || 2,
          oninput(e){ l.size = Math.max(0.2, +e.target.value || 2); touch(); } }))),
      h('div', { className: 'triple' }, h('span', { textContent: 'Position (Å)' }), num(0), num(1), num(2)),
      h('div', { className: 'actions' },
        h('button', { textContent: i === activeLabel ? 'Done moving' : 'Move in the scene', ariaPressed: String(i === activeLabel),
          onclick(){ activeLabel = i === activeLabel ? -1 : i; renderLabels(); attachGizmo(); } }),
        h('button', { className: 'link danger', textContent: 'Delete',
          onclick(){ doc.labels.splice(i, 1); activeLabel = -1; renderLabels(); touch(); } })));
  }), tags ? h('p', { className: 'hint', textContent: `And ${tags.toLocaleString('en')} name tag${tags === 1 ? '' : 's'}, ` +
    'made by the grid under Trajectories: they follow the names there.' }) : '');
}

/* without a position, above the middle of the structure */
function addLabel(p, text = 'Label'){
  if(!p){
    const { lo, hi } = sceneBounds(doc);
    p = [round((lo[0] + hi[0]) / 2), round(hi[1] + 2), round((lo[2] + hi[2]) / 2)];
  }
  doc.labels.push({ text, p, size: 2 });
  activeLabel = doc.labels.length - 1;
  $('labels').closest('details').open = true;
  renderLabels();
  touch();
}

function setupGizmo(){
  const { camera, renderer, scene } = viewer.three;
  gizmo = new TransformControls(viewer.three.activeCamera(), renderer.domElement);
  viewer.nav.onCamera = cam => { gizmo.camera = cam; };     // perspective or orthographic
  gizmo.setSize(0.8);
  gizmo.addEventListener('dragging-changed', e => {
    viewer.nav.look = !e.value;                             // do not turn the camera while dragging a label
    if(!e.value){ renderLabels(); touch(); }
  });
  gizmo.addEventListener('objectChange', () => {
    const l = doc.labels[activeLabel];
    if(l) l.p = gizmo.object.position.toArray().map(round);
  });
  scene.add(gizmo);
}
/* the viewer rebuilds its sprites on every redraw, so the gizmo is re-attached each time */
function attachGizmo(){
  const sprite = viewer.labels()[activeLabel];
  if(sprite) gizmo.attach(sprite); else gizmo.detach();
}

/* ---------- view ---------- */
const SCALES = [0.06, 0.25, 1];
function renderView(){
  const v = doc.view, scale = v.scale || DEFAULT_SCALE;
  $('viewState').textContent = v.mode === 'orbit'
    ? `Visitors start orbiting the view you saved, in ${v.ortho ? 'orthographic' : 'perspective'} projection; in a VR headset they walk.`
    : v.player || v.mode === 'walk'
      ? 'Visitors start walking from the position you saved, in a browser and in a VR headset.'
      : 'Visitors start orbiting the whole structure; in a VR headset they walk, from in front of it. ' +
        'Save a walking view to have browsers start walking too.';
  $('fScale').value = String(SCALES.reduce((a, b) => Math.abs(b - scale) < Math.abs(a - scale) ? b : a));
  $('fSpeed').value = String(v.speed || 1);
  $('fBackground').value = v.background || DEFAULT_BACKGROUND;
  $('fBackground2').value = v.background2 || '#9fb8d8';
  $('fBackground2').disabled = !v.background2;
  $('fGradient').checked = !!v.background2;
  const preset = Object.entries(BACKGROUNDS).find(([, [a, b]]) => a === (v.background || DEFAULT_BACKGROUND) && (b || null) === (v.background2 || null));
  $('fBgPreset').value = preset ? preset[0] : 'custom';
}
function bindView(){
  $('viewSave').onclick = () => { Object.assign(doc.view, viewer.getView()); renderView(); touch(); };
  $('viewAuto').onclick = () => {
    for(const k of ['player', 'yaw', 'pitch', 'mode', 'ortho', 'orbit']) delete doc.view[k];
    renderView(); touch(); viewer.resetView();
  };
  $('fScale').onchange = e => {
    const next = +e.target.value, was = doc.view.scale || DEFAULT_SCALE;
    if(doc.view.player) doc.view.player = doc.view.player.map(c => round(c * next / was));   // keep the same vantage point
    doc.view.scale = next;
    viewer.setScale(next);
    viewer.resetView();
    touch();
  };
  $('fSpeed').onchange = e => { doc.view.speed = viewer.state.speed = +e.target.value; touch(); };
  $('fBackground').oninput = e => { doc.view.background = e.target.value; renderView(); touch(); };
  $('fBackground2').oninput = e => { doc.view.background2 = e.target.value; renderView(); touch(); };
  $('fGradient').onchange = e => {
    if(e.target.checked) doc.view.background2 = $('fBackground2').value; else delete doc.view.background2;
    renderView(); touch();
  };
  $('fBgPreset').onchange = e => {
    const p = BACKGROUNDS[e.target.value];
    if(!p) return;
    doc.view.background = p[0];
    if(p[1]) doc.view.background2 = p[1]; else delete doc.view.background2;
    renderView(); touch();
  };
}

/* ---------- geometry: the thresholds of bonds, hydrogen bonds and polyhedra ---------- */
/* Every threshold is a default (GEOMETRY_DEFAULTS) that the author may change; the
   scene keeps only what differs, so a scene without changes looks as it always did. */
function renderGeometry(){
  const g = geometrySettings(doc);
  $('geoBond').value = g.bondFactor;
  $('geoPoly').value = g.polyFactor;
  $('geoMetal').checked = g.metalBonds;
  $('geoMaxHA').value = g.hbond.maxHA;
  $('geoMinAngle').value = g.hbond.minAngle;
  /* any element of the scene may donate or accept, e.g. Cl; hydrogen is the one in between */
  const offered = [...new Set([...g.hbond.elements, ...doc.systems.flatMap(s => s.species)])].filter(s => s !== 'H')
    .sort((a, b) => SYMBOLS.indexOf(a) - SYMBOLS.indexOf(b));
  $('geoElements').replaceChildren(...offered.map(s => h('label', { className: 'chip', title: elementName(s) },
    h('input', { type: 'checkbox', checked: g.hbond.elements.includes(s),
      onchange(e){
        const now = geometrySettings(doc);
        now.hbond.elements = e.target.checked ? [...now.hbond.elements, s] : now.hbond.elements.filter(x => x !== s);
        setGeometry(doc, now); renderGeometry(); touch();
      } }), s)));
  $('geoReset').hidden = !doc.geometry;
}
function bindGeometry(){
  /* a number field: empty means the default; out of range is brought back into it */
  const number = (id, min, max, put) => {
    $(id).onchange = e => {
      const now = geometrySettings(doc), v = e.target.value === '' ? null : Math.min(max, Math.max(min, +e.target.value || min));
      put(now, v);
      setGeometry(doc, now); renderGeometry(); touch();
    };
  };
  const D = GEOMETRY_DEFAULTS;
  number('geoBond', 0.5, 3, (g, v) => { g.bondFactor = v ?? D.bondFactor; });
  number('geoPoly', 0.5, 3, (g, v) => { g.polyFactor = v ?? D.polyFactor; });
  number('geoMaxHA', 1, 5, (g, v) => { g.hbond.maxHA = v ?? D.hbond.maxHA; });
  number('geoMinAngle', 0, 180, (g, v) => { g.hbond.minAngle = v ?? D.hbond.minAngle; });
  $('geoMetal').onchange = e => { const g = geometrySettings(doc); g.metalBonds = e.target.checked; setGeometry(doc, g); renderGeometry(); renderStyles(); touch(); };
  $('geoReset').onclick = () => { delete doc.geometry; renderGeometry(); renderStyles(); touch(); };
}

/* ---------- simulation box ---------- */
function renderBox(){
  const b = { ...BOX_DEFAULTS, ...(doc.box || {}) };
  $('boxSection').hidden = !doc.systems.some(s => s.cell);
  $('bLine').value = b.line;
  $('bWidth').value = String(b.width);
  $('bColor').value = b.color;
  $('bWidth').disabled = $('bColor').disabled = b.line === 'hidden';
}
function bindBox(){
  const set = (key, value) => {
    const b = { ...BOX_DEFAULTS, ...(doc.box || {}), [key]: value };
    for(const k of Object.keys(b)) if(b[k] === BOX_DEFAULTS[k]) delete b[k];   // keep only what differs
    if(Object.keys(b).length) doc.box = b; else delete doc.box;
    renderBox(); touch();
  };
  $('bLine').onchange = e => set('line', e.target.value);
  $('bWidth').onchange = e => set('width', Math.min(5, Math.max(0, round(+e.target.value || 0))));
  $('bColor').oninput = e => set('color', e.target.value.toLowerCase());
}

/* ---------- 3D objects ---------- */
function renderObjects(){
  doc.objects ||= [];
  $('objects').replaceChildren(...doc.objects.map((o, i) => {
    const vec = (key, axis, step) => h('input', { type: 'number', step, value: shown2(o[key][axis]), title: 'xyz'[axis],
      oninput(e){ o[key][axis] = +e.target.value || 0; touch(); } });
    o.rot ||= [0, 0, 0];
    return h('div', { className: 'card' },
      h('label', {}, 'Name', h('input', { value: o.name || '', maxLength: 60, oninput(e){ o.name = e.target.value; touch(); } })),
      h('div', { className: 'meta', textContent: `${o.format.toUpperCase()} · ${(o.bytes / 1e6).toFixed(1)} MB` }),
      h('div', { className: 'triple' }, h('span', { textContent: 'Position (Å)' }), vec('p', 0, 1), vec('p', 1, 1), vec('p', 2, 1)),
      h('div', { className: 'triple' }, h('span', { textContent: 'Rotation (°)' }), vec('rot', 0, 15), vec('rot', 1, 15), vec('rot', 2, 15)),
      h('div', { className: 'inline' },
        h('label', { className: 'short' }, 'Scale', h('input', { type: 'number', min: 0.0001, step: 'any', value: o.scale ?? 1,
          oninput(e){ o.scale = Math.max(0.0001, +e.target.value || 1); touch(); } })),
        h('label', { className: 'short' }, 'Colour', h('input', { type: 'color', value: o.color || '#b9bdc6',
          oninput(e){ o.color = e.target.value; touch(); } }))),
      rangeOf(o, 'opacity', 'Opacity', 0.05, 1, 0.05, 1),
      h('button', { className: 'link danger', textContent: 'Remove', onclick(){
        doc.objects.splice(i, 1);
        if(!doc.objects.some(x => x.file === o.file)){ unsaved.delete(o.file); }
        renderObjects(); touch();
      } }));
  }));
}
async function addObject(file){
  const ext = (/\.(stl|glb)$/i.exec(file.name) || [])[1];
  if(!ext) return notice('Choose an STL or a GLB file.', true);
  if(file.size > MAX_OBJECT_BYTES) return notice(`${file.name} is ${(file.size / 1e6).toFixed(0)} MB; the limit is 15 MB.`, true);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const fid = Math.random().toString(36).slice(2, 10), name = `obj-${fid}.${ext.toLowerCase()}`;
  const { lo, hi } = sceneBounds(doc);
  buffers[name] = bytes;
  unsaved.add(name);
  doc.objects ||= [];
  doc.objects.push({ id: fid, name: file.name.replace(/\.[^.]+$/, ''), file: name, format: ext.toLowerCase(), bytes: bytes.length,
                     p: [0, 1, 2].map(a => round((lo[a] + hi[a]) / 2)), rot: [0, 0, 0], scale: 1 });
  renderObjects();
  touch();
  notice(`Added ${file.name}. Set its position and scale under 3D objects.`);
}

/* ---------- QR code of the link, for posters ---------- */
async function drawQr(){
  const canvas = $('qr');
  try{
    const { default: qrcode } = await import('https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/+esm');
    const qr = qrcode(0, 'M');
    qr.addData($('link').value);
    qr.make();
    const n = qr.getModuleCount(), cell = 8, margin = 4 * cell, size = n * cell + 2 * margin;
    canvas.width = canvas.height = size;
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, size, size);
    g.fillStyle = '#000';
    for(let r = 0; r < n; r++) for(let c = 0; c < n; c++) if(qr.isDark(r, c)) g.fillRect(margin + c * cell, margin + r * cell, cell, cell);
    $('qrBox').hidden = false;
  }catch{ notice('The QR code could not be made: its generator did not load. Check the connection.', true); }
}

/* ---------- import dialog ---------- */
/* chosen files as [{file, path}]: the path keeps the folders, for names and for sorting */
const asItems = list => [...list].map(f => ({ file: f, path: f.webkitRelativePath || f.name }));

/* a dropped folder is walked; entries must be taken before the first await */
async function droppedItems(dt){
  const entries = [...(dt.items || [])].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if(!entries.some(e => e.isDirectory)) return asItems(dt.files);
  const out = [];
  const walk = async (e, path) => {
    if(e.isFile){ out.push({ file: await new Promise((ok, no) => e.file(ok, no)), path: path + e.name }); return; }
    const reader = e.createReader();
    for(let batch; (batch = await new Promise((ok, no) => reader.readEntries(ok, no))).length;)
      for(const c of batch) await walk(c, path + e.name + '/');
  };
  for(const e of entries) await walk(e, '');
  return out;
}

/* zips unpacked, and files that are certainly not structures left out */
async function expandItems(list){
  const out = [];
  for(const it of list){
    if(!/\.zip$/i.test(it.path)){ out.push(it); continue; }
    let unzipSync;
    try{ ({ unzipSync } = await import(FFLATE)); }
    catch{ throw new Error('The zip reader did not load. Check the connection, or unpack the zip and choose the folder.'); }
    const inside = unzipSync(new Uint8Array(await it.file.arrayBuffer()), { filter: f => !f.name.endsWith('/') });
    const top = it.path.replace(/\.zip$/i, '');
    for(const [name, bytes] of Object.entries(inside))
      out.push({ file: new File([bytes], name.split('/').pop()), path: `${top}/${name}` });
  }
  return out.filter(it => !/(^|\/)(__MACOSX|\.)/.test(it.path) && !NOT_STRUCTURES.test(it.path) && it.file.size > 0);
}

/* the name on each tag: the path without the folders all share, and without a known extension */
function structureNames(paths){
  const parts = paths.map(p => p.split('/'));
  let common = 0;
  while(parts.every(p => p.length > common + 1 && p[common] === parts[0][common])) common++;
  return parts.map(p => p.slice(common).join('/').replace(/\.(xyz|extxyz|vasp|lammpstrj|lammpsdump|dump|cif|mmcif|struct|pwi|pwo)$/i, ''));
}

/* every frame of an XYZ data set as a file of its own */
async function splitFrames(list){
  const out = [];
  for(const it of list){
    if(await sniffFormat(it.file) !== 'xyz'){ out.push(it); continue; }
    const frames = splitXYZ(await it.file.text());
    if(frames.length === 1){ out.push(it); continue; }
    const base = it.path.replace(/\.(xyz|extxyz)$/i, '');
    frames.forEach((f, k) => out.push({ file: new File([f.text], `frame-${k + 1}.xyz`), path: `${base} #${k + 1}` }));
  }
  return out;
}

/* converts a list of structure files, a few at a time; the bad ones are reported, not fatal */
async function convertSet(items, opts, onStep){
  const done = [], failed = [];
  let next = 0, count = 0;
  const work = async () => {
    const c = createConverter();                    // one worker for many files
    try{
      while(next < items.length){
        const it = items[next++];
        for(let attempt = 0; ; attempt++){
          try{ done.push({ name: it.name, r: await c.convert(it.file, opts) }); break; }
          catch(err){
            if(attempt < 2 && /failed to start/.test(err.message)) continue;
            failed.push({ name: it.name, why: err.message });
            break;
          }
        }
        onStep(++count, items.length);
      }
    }finally{ c.close(); }
  };
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, work));
  return { done, failed };
}

/* resolves {kind:'trajectory', name, r}, {kind:'set', items, failed, grid, title} or
   {kind:'scene', scene, buffers}; null if cancelled */
function askImport(mode){
  const dlg = $('importDlg'), form = dlg.querySelector('form'), error = $('importError'), progress = $('progress');
  const status = $('importStatus');
  const idle = 'Drop a file here, or click to choose';
  let files = [], settled = false, sceneFiles = false;
  form.reset();
  error.hidden = progress.hidden = status.hidden = true;
  $('importTitle').textContent = mode === 'add' ? 'Add trajectories' : 'New scene';
  $('importBack').hidden = mode === 'add';
  $('importCancel').hidden = mode !== 'add';
  fillGrid('i', { ...GRID_DEFAULTS, ...(doc && doc.grid ? doc.grid : {}), tags: true });
  bindGridMode('i', () => [10, 10]);

  /* several files, a zip, or one file of many structures: a set, laid out on a grid */
  const isSet = () => !sceneFiles && (files.length > 1 || files.some(f => /\.zip$/i.test(f.path)) || $('split').checked);
  const showSet = () => {
    $('setOptions').hidden = !isSet();
    $('importGo').textContent = isSet() ? 'Import and arrange' : 'Import';
  };
  const choose = async list => {
    files = list;
    sceneFiles = isSceneFiles(files.map(f => f.file));
    const top = files.length > 3 && files.every(f => f.path.includes('/')) ? files[0].path.split('/')[0] : '';
    $('dropText').textContent = !files.length ? idle
      : files.length > 3 ? `${files.length.toLocaleString('en')} files${top ? ` in ${top}` : ''}` : files.map(f => f.path).join(', ');
    $('importGo').disabled = !files.length;
    $('xyzOptions').hidden = sceneFiles;
    error.hidden = status.hidden = true;
    /* atom labels only mean something in XYZ and CIF (whose elements may come from the site labels);
       atom types only in a LAMMPS dump */
    const one = files.length === 1 && !sceneFiles && !/\.zip$/i.test(files[0].path);
    const format = files.length && !sceneFiles && !/\.zip$/i.test(files[0].path) ? await sniffFormat(files[0].file) : 'xyz';
    $('namingField').hidden = format !== 'xyz' && format !== 'cif';
    $('typesField').hidden = format !== 'lammps';
    $('splitRow').hidden = !(one && format === 'xyz');
    if($('splitRow').hidden) $('split').checked = false;
    showSet();
  };
  choose([]);
  $('files').onchange = e => choose(asItems(e.target.files));
  $('folder').onchange = e => choose(asItems(e.target.files));
  $('split').onchange = showSet;
  $('drop').ondragover = e => { e.preventDefault(); $('drop').classList.add('over'); };
  $('drop').ondragleave = () => $('drop').classList.remove('over');
  $('drop').ondrop = async e => { e.preventDefault(); $('drop').classList.remove('over'); choose(await droppedItems(e.dataTransfer)); };
  dlg.showModal();

  return new Promise(resolve => {
    const done = out => { settled = true; dlg.close(); resolve(out); };
    $('importCancel').onclick = () => done(null);
    dlg.onclose = () => { if(!settled){ if(mode === 'add') done(null); else dlg.showModal(); } };   // a new scene needs a file
    form.onsubmit = async e => {
      e.preventDefault();
      $('importGo').disabled = true;
      error.hidden = true;
      const num = key => +$(key).value;
      const opts = { stride: Math.max(1, Math.floor(num('stride')) || 1),
                     first: Math.max(0, (Math.floor(num('first')) || 1) - 1),
                     last: $('last').value ? Math.floor(num('last')) - 1 : undefined,
                     up: $('up').value, naming: $('naming').value, types: $('types').value, maxMB: limitMB };
      try{
        if(sceneFiles){
          if(mode === 'add') throw new Error('A prepared scene can only start a new scene. Add further trajectories as trajectory files.');
          const got = await readSceneFiles(files.map(f => f.file));
          for(const sys of got.scene.systems){
            const bytes = got.buffers[sys.file].byteLength;
            if(bytes > limitMB * 1e6)
              throw new Error(`${sys.file} holds ${(bytes / 1e6).toFixed(0)} MB; the limit of this hub is ${limitMB} MB; ask its ` +
                              `administrator for a larger limit, or keep one frame in ${suggestStride(sys.frames, sys.atoms, 1, limitMB * 1e6)}.`);
          }
          done({ kind: 'scene', ...got });
          return;
        }
        if(isSet()){
          status.hidden = false;
          status.textContent = 'Reading the files…';
          let items = await expandItems(files);
          if($('split').checked) items = await splitFrames(items);
          if(!items.length) throw new Error('No structure files found among these.');
          structureNames(items.map(it => it.path)).forEach((name, k) => { items[k].name = name.slice(0, 60); });
          progress.hidden = false;
          progress.value = 0;
          const got = await convertSet(items, opts, (k, n) => {
            progress.value = k / n;
            status.textContent = `Converting ${k.toLocaleString('en')} of ${n.toLocaleString('en')}…`;
          });
          if(!got.done.length) throw new Error(`None of the ${items.length} files could be read. ${got.failed[0].name}: ${got.failed[0].why}`);
          const paths = files.map(f => f.path), first = paths[0];
          const title = paths.length === 1 ? first.replace(/\.[^./]+$/, '')
                      : paths.every(p => p.includes('/') && p.split('/')[0] === first.split('/')[0]) ? first.split('/')[0]
                      : `${got.done.length} structures`;
          done({ kind: 'set', items: got.done, failed: got.failed, grid: readGrid('i'), title });
          return;
        }
        progress.hidden = false;
        progress.value = 0;
        const r = await convertTrajectory(files[0].file, opts, f => { progress.value = f; });
        done({ kind: 'trajectory', name: files[0].path.split('/').pop().replace(/\.[^.]+$/, ''), r });
      }catch(err){
        error.textContent = err.message + (/Every frame must hold the same atoms/.test(err.message)
          ? ' If the frames are separate structures, tick “Each frame is a separate structure”.' : '');
        error.hidden = false;
        status.hidden = true;
      }finally{
        progress.hidden = true;
        $('importGo').disabled = !files.length;
      }
    };
  });
}

/* ---------- save, share, export ---------- */
/* a small JPEG as a data URL: it is stored inside the scene's gallery entry */
async function thumbnail(){
  gizmo.detach();
  viewer.applyScene(doc, buffers);                          // without the selection marker
  const shot = await viewer.snapshot('image/png');
  redraw();
  const bmp = await createImageBitmap(shot);
  const W = 480, H = 270, c = h('canvas', { width: W, height: H });
  const k = Math.max(W / bmp.width, H / bmp.height);
  c.getContext('2d').drawImage(bmp, (W - bmp.width * k) / 2, (H - bmp.height * k) / 2, bmp.width * k, bmp.height * k);
  return c.toDataURL('image/jpeg', 0.75);
}

async function save(){
  $('save').disabled = true;
  notice('');
  try{
    if(!(await ensureSignedIn())) return;
    if(!mayEdit) throw new Error('You can look at this scene but not change it.');
    if(doc.listed && doc.licence !== LICENCE){
      $('fLicence').closest('details').open = true;
      throw new Error('A public scene is shared under CC BY 4.0. Tick the licence box under Scene, or make it private.');
    }
    if(doc.listed && (!doc.keywords.method || !doc.keywords.topics.length)){
      $('kMethod').closest('details').open = true;
      throw new Error('A public scene needs a method and at least one topic under Keywords, so that people can find it.');
    }
    busy = 'Saving…'; saveState();
    if(!id) id = newId();
    if(!entry){ await claimScene(id, doc, access); entry = { id, ...access }; }
    compactUnsaved();
    for(const file of [...unsaved]){
      const size = (buffers[file].byteLength / 1e6).toFixed(1);
      await saveTrajectory(id, file, buffers[file], f => { busy = `Uploading ${size} MB… ${Math.round(f * 100)}%`; saveState(); });
      unsaved.delete(file);
    }
    busy = 'Saving…'; saveState();
    await saveScene(id, doc, await thumbnail(), access);
    dirty = false;
    showShare();
  }catch(err){
    notice(err.message, true);
  }finally{
    busy = '';
    $('save').disabled = false;
    saveState();
  }
}

function showShare(){
  if(!location.pathname.startsWith(`/edit/${id}`)) history.replaceState(null, '', `/edit/${id}`);
  $('shareBox').hidden = false;
  $('remove').hidden = false;
  $('link').value = viewUrl(id);
  $('open').href = viewUrl(id);
}

/* only for the authors, i.e. whoever may edit the scene: a visitor views it in the hub */
async function download(){
  if(!mayEdit) return notice('Only the authors of this scene can export it.', true);
  try{
    const html = await fetchStandalone(doc, buffers);
    const a = h('a', { href: URL.createObjectURL(new Blob([html], { type: 'text/html' })),
                       download: ((doc.title || 'scene').replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '') || 'scene') + '.html' });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }catch(err){ notice(err.message, true); }
}

async function remove(){
  if(!confirm(`Delete "${doc.title || 'this scene'}"? Its link will stop working.`)) return;
  try{
    if(!(await ensureSignedIn())) return;
    await removeScene(id);
    dirty = false;
    location.href = '/';
  }catch(err){ notice(err.message, true); }
}

/* ---------- start ---------- */
function renderAll(){
  renderSystems(); renderSelection(); renderStyles(); renderLabels(); renderBox(); renderGeometry(); renderView(); renderObjects(); renderCounts();
}

async function start(){
  if(!(await ensureSignedIn())){ location.href = '/'; return; }   // the editor is for group members
  me = await account();
  limitMB = uploadLimitMB(me.member);
  try{ folders = await listFolders(); }catch{ folders = []; }
  access = { owner: me.uid, ownerName: me.name, folder: '' };
  const m = /^\/edit\/([a-z0-9]+)/.exec(location.pathname);
  if(m){
    id = m[1];
    entry = await getEntry(id);
    if(entry){
      /* a scene from the time of the shared password has no owner until the admin saves it */
      access = { owner: entry.owner || me.uid, ownerName: entry.owner ? entry.ownerName : me.name, folder: entry.folder || '' };
      const folder = folders.find(f => f.id === access.folder);
      mayEdit = me.admin || entry.owner === me.uid || !!(folder && (folder.members || []).includes(me.uid));
    }
    try{
      ({ scene: doc, buffers } = await loadScene(id, f => { $('stat').textContent = `loading trajectory… ${Math.round(f * 100)}%`; }));
    }
    catch(err){
      $('title').textContent = 'Scene not available';
      $('stat').textContent = 'could not load the scene — ' + err.message;
      return;
    }
  }else{
    const got = await askImport('new');
    if(got.kind === 'scene'){
      ({ scene: doc, buffers } = got);
      Object.keys(buffers).forEach(f => unsaved.add(f));
    }else if(got.kind === 'set'){
      doc = newScene(got.title);
      doc.author = me.name;
      addSet(got);
    }else{
      doc = newScene(got.name);
      doc.author = me.name;
      addImported(got);
    }
    dirty = true;
  }
  doc.styles ||= []; doc.labels ||= []; doc.view ||= {};
  for(const s of doc.systems) s.offset ||= [0, 0, 0];
  fillGrid('g', doc.grid || { ...GRID_DEFAULTS, perRow: doc.systems.length <= 4 ? doc.systems.length : 0, tags: false });
  bindGridMode('g', widestBoxes);

  viewer = boot(shown(), buffers);
  viewer.nav.inspect = false;                               // a click here selects atoms instead
  setupGizmo();
  watchClicks();
  bindFields();
  bindView(); bindBox(); bindGeometry();
  renderAll();

  $('save').onclick = save;
  $('addSystem').onclick = async () => {
    const got = await askImport('add');
    if(!got) return;
    if(got.kind === 'set') addSet(got); else addImported(got);
    renderAll();
    touch();
    if(!doc.view.player && doc.view.mode !== 'orbit') viewer.resetView();
  };
  $('arrange').onclick = arrange;
  $('addLabel').onclick = () => addLabel();
  $('download').onclick = download;
  $('objFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if(f) addObject(f); };
  $('qrShow').onclick = () => { if($('qrBox').hidden) drawQr(); else $('qrBox').hidden = true; };
  $('qrSave').onclick = () => $('qr').toBlob(b => {
    const a = h('a', { href: URL.createObjectURL(b), download: `${(doc.title || 'scene').replace(/[^\w-]+/g, '-')}-qr.png` });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  });
  /* hydrogen bonds change the 3D scene, not only words: a full redraw, even for one frame */
  $('fHbonds').checked = doc.hbonds === true;
  $('fHbonds').onchange = e => { if(e.target.checked) doc.hbonds = true; else delete doc.hbonds; touch(); };
  $('remove').onclick = remove;
  $('copy').onclick = async () => {
    await navigator.clipboard.writeText($('link').value);
    $('copy').textContent = 'Copied';
    setTimeout(() => { $('copy').textContent = 'Copy link'; }, 1500);
  };
  addEventListener('beforeunload', e => { if(dirty) e.preventDefault(); });
  /* Ctrl+S (Cmd+S) saves, as in any editor, instead of saving the page itself */
  addEventListener('keydown', e => {
    if((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's'){
      e.preventDefault();
      if(!$('save').disabled && $('importDlg').open !== true) save();
    }
  });
  $('save').title = `Save (${/Mac|iP(hone|ad)/.test(navigator.platform) ? '⌘' : 'Ctrl+'}S)`;

  $('editor').hidden = false;
  saveState();
  if(id) showShare();
  if(!mayEdit){
    $('save').disabled = true;
    $('remove').hidden = true;
    $('exportSection').hidden = true;                       // exporting is for the authors only
    notice(`You can look at this scene, but not change or export it: it belongs to ${access.ownerName || 'someone else'}` +
           (access.folder ? ', and you are not a member of its folder.' : '.'), true);
  }
}

start();
