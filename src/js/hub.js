/* The gallery: public scenes for everyone; members also see the private ones, can
   search and filter all of them, and edit those they own or share a folder for. */
import { listScenes, removeScene, listFolders } from './store.js';
import { ensureSignedIn, account, signOut } from './login.js';
import { METHODS, CODES, TOPICS, methodName, topicName, searchText } from './lib/keywords.js';
import { atomicNumber, elementName } from './lib/elements.js';

const $ = id => document.getElementById(id);
function h(tag, props = {}, ...kids){
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(k => k != null));
  return e;
}

const when = ms => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
let me = { user: null, member: null, admin: false }, scenes = [], folders = [];

const folderOf = s => folders.find(f => f.id === s.folder);
const canEdit = s => !!me.member && (me.admin || s.owner === me.uid || (folderOf(s)?.members || []).includes(me.uid));

function tile(s){
  const picture = /^data:image\/jpeg;base64,/.test(s.thumb || '')
    ? h('img', { src: s.thumb, alt: '', loading: 'lazy' })
    : h('div', { className: 'blank' });
  const k = s.keywords || {};
  const chips = [k.method && methodName(k.method), ...(k.topics || []).slice(0, 2).map(topicName)].filter(Boolean);
  return h('article', { className: 'tile' },
    h('a', { href: `/v/${s.id}` }, picture,
      h('div', { className: 'text' },
        h('h2', { textContent: s.title || 'Untitled scene' }),
        s.author ? h('p', { className: 'by', textContent: s.author }) : null,
        chips.length ? h('p', { className: 'chips' }, ...chips.map(c => h('span', { textContent: c }))) : null,
        h('p', { className: 'facts', textContent: [`${s.atoms.toLocaleString()} atoms`,
                                                    s.frames > 1 ? `${s.frames.toLocaleString()} steps` : 'single structure',
                                                    folderOf(s)?.name].filter(Boolean).join(' · ') }))),
    h('div', { className: 'tools' },
      canEdit(s) ? h('a', { className: 'button', href: `/edit/${s.id}`, textContent: 'Edit',
                            ariaLabel: `Edit ${s.title || 'Untitled scene'}` }) : null,
      canEdit(s) ? h('button', { className: 'link danger', textContent: 'Delete', onclick: () => remove(s),
                                 ariaLabel: `Delete ${s.title || 'Untitled scene'}` }) : null,
      h('time', { className: 'when', dateTime: new Date(s.updated).toISOString(), textContent: when(s.updated), title: 'Last changed' }),
      s.listed ? h('span', { className: 'badge pub', textContent: 'Public', title: 'In the gallery, under CC BY 4.0' })
               : h('span', { className: 'badge', textContent: 'Private', title: 'Only people with the link, and signed-in members, see this scene' })));
}

async function remove(s){
  if(!(await ensureSignedIn())) return;
  if(!confirm(`Delete "${s.title || 'Untitled scene'}"? Its link will stop working.`)) return;
  try{ await removeScene(s.id); }
  catch(err){ alert(err.message); }
  load();
}

/* ---------- search and filters ---------- */
const FILTERS = ['q', 'fVis', 'fFolder', 'fMethod', 'fCode', 'fTopic'];
function fillFilters(){
  const opts = (sel, first, list) => {
    const was = sel.value;
    sel.replaceChildren(h('option', { value: '', textContent: first }), ...list.map(([v, t]) => h('option', { value: v, textContent: t })));
    sel.value = list.some(([v]) => v === was) ? was : '';
  };
  /* only what occurs in the scenes at hand, so no filter leads to an empty page */
  const used = key => new Set(scenes.flatMap(s => [].concat((s.keywords || {})[key] || [])));
  opts($('fMethod'), 'Any method', METHODS.filter(([v]) => used('method').has(v)));
  opts($('fCode'), 'Any code', CODES.filter(([v]) => used('code').has(v)));
  opts($('fTopic'), 'Any topic', TOPICS.filter(([v]) => used('topics').has(v)));
  const inUse = new Set(scenes.map(s => s.folder));
  opts($('fFolder'), 'All folders', [['mine', 'My scenes'],
    ...folders.filter(f => inUse.has(f.id)).sort((a, b) => a.name.localeCompare(b.name)).map(f => [f.id, f.name])]);
  $('fVis').hidden = !me.member;
  $('fFolder').hidden = !me.member;
  fillElements();
}

/* elements are labelled on save from the atoms themselves, so they need no keyword:
   picking C and O shows the scenes holding both, "only these" those holding nothing else */
let picked = new Set(), onlyThese = false;
function fillElements(){
  const inUse = [...new Set(scenes.flatMap(s => s.elements || []))].sort((a, b) => atomicNumber(a) - atomicNumber(b));
  picked = new Set([...picked].filter(e => inUse.includes(e)));
  const box = $('fElements');
  box.hidden = !inUse.length;
  box.replaceChildren(h('span', { textContent: 'Contains' }),
    ...inUse.map(e => h('button', { type: 'button', textContent: e, title: elementName(e),
      ariaPressed: String(picked.has(e)),
      onclick(){ picked.has(e) ? picked.delete(e) : picked.add(e); this.ariaPressed = String(picked.has(e)); show(); } })),
    h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: onlyThese,
      onchange(e){ onlyThese = e.target.checked; show(); } }), 'only these'),
    h('button', { type: 'button', className: 'link', textContent: 'clear',
      onclick(){ picked.clear(); fillElements(); show(); } }));
}
const elementsMatch = s => {
  const has = new Set(s.elements || []);
  return [...picked].every(e => has.has(e)) && (!onlyThese || !picked.size || has.size === picked.size);
};
function show(){
  const q = $('q').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const v = id => $(id).value;
  const shown = scenes.filter(s => {
    const k = s.keywords || {};
    if(v('fVis') === 'public' && !s.listed) return false;
    if(v('fVis') === 'private' && s.listed) return false;
    if(v('fFolder') === 'mine' ? s.owner !== me.uid : v('fFolder') && s.folder !== v('fFolder')) return false;
    if(v('fMethod') && k.method !== v('fMethod')) return false;
    if(v('fCode') && k.code !== v('fCode')) return false;
    if(v('fTopic') && !(k.topics || []).includes(v('fTopic'))) return false;
    if(!elementsMatch(s)) return false;
    const text = searchText({ ...s, folderName: folderOf(s)?.name });
    return q.every(w => text.includes(w));
  });
  $('grid').replaceChildren(...shown.map(tile));
  $('grid').ariaBusy = 'false';
  const empty = $('empty');
  empty.hidden = shown.length > 0;
  empty.textContent = scenes.length
    ? 'No scene matches. Loosen the search or the filters.'
    : me.member ? 'No scenes yet. Start with “New scene”.'
                : 'No public scenes yet. Group members can sign in to see private ones and to upload.';
  $('count').textContent = scenes.length ? `${shown.length} of ${scenes.length}` : '';
}

async function load(){
  try{
    me = await account();
    [scenes, folders] = await Promise.all([listScenes(!!me.member), me.member ? listFolders().catch(() => []) : []]);
    fillFilters();
    show();
    const sign = $('sign');
    sign.hidden = false;
    sign.textContent = me.user ? 'Sign out' : 'Sign in';
    sign.title = me.user ? `Signed in as ${me.email}` : '';
    sign.onclick = async () => {
      if(me.user) await signOut(); else await ensureSignedIn();
      load();
    };
    $('manage').hidden = !me.member;
    $('who').textContent = me.user ? `${me.name}${me.admin ? ' · admin' : me.member ? '' : ' · waiting for the admin'}` : '';
    $('who').title = me.user ? me.email : '';
  }catch(err){
    $('grid').replaceChildren();
    $('grid').ariaBusy = 'false';
    $('empty').hidden = false;
    $('empty').textContent = err.message;
  }
}

for(const id of FILTERS) $(id).addEventListener('input', show);
$('new').onclick = async e => {
  e.preventDefault();
  if(await ensureSignedIn()) location.href = '/new';
  else load();
};
load();
