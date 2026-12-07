/* /manage: access requests and members (the admin), project folders (their owners),
   and scenes left without an owner by the old shared group password (the admin).
   Every change is checked again by firestore.rules. */
import { listMembers, setMember, removeMember, listRequests, dropRequest, listFolders, createFolder,
         updateFolder, deleteFolder, listScenes, adoptScene, labelElements } from './store.js';
import { ensureSignedIn, account, signOut } from './login.js';
import { HUB } from './hub-config.js';

const $ = id => document.getElementById(id);
function h(tag, props = {}, ...kids){
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(k => k != null));
  return e;
}
const when = ms => ms ? new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';

let me, members = [], folders = [], scenes = [];
const nameOf = uid => { const m = members.find(x => x.id === uid); return m ? (m.name || m.email) : 'former member'; };

function notice(text, bad = false){
  const n = $('notice');
  n.textContent = text; n.hidden = !text;
  n.classList.toggle('bad', bad);
}
/* run a change, then redraw from the database */
async function change(job, done = ''){
  try{ await job(); notice(done); }
  catch(err){ notice(err.message, true); }
  await load();
}

function row(main, sub, ...tools){
  return h('div', { className: 'row' },
    h('div', { className: 'main' }, h('b', { textContent: main }), sub ? h('span', { textContent: sub }) : null),
    h('div', { className: 'tools' }, ...tools));
}

function drawRequests(list){
  $('requestsBox').hidden = !me.admin;
  if(!me.admin) return;
  $('requests').replaceChildren(...(list.length ? list.map(r => row(r.name || r.email, `${r.email} · asked ${when(r.at)}${r.agreed ? ' · accepted the hosting terms' : ''}`,
    h('button', { className: 'primary', textContent: 'Approve', onclick: () => change(async () => {
      await setMember(r.id, { email: r.email, name: r.name, role: 'member', terms: r.terms, agreed: r.agreed });
      await dropRequest(r.id);
    }, `${r.email} is now a member.`) }),
    h('button', { className: 'link danger', textContent: 'Decline', onclick: () => change(() => dropRequest(r.id)) })))
    : [h('p', { className: 'hint', textContent: 'Nobody is waiting.' })]));
}

function drawMembers(){
  $('members').replaceChildren(...members.sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email)).map(m => {
    const self = m.id === me.uid;
    return row(m.name || m.email, `${m.email} · ${m.role === 'admin' ? 'admin' : 'member'} since ${when(m.added)}` +
                                  (m.maxMB > 0 ? ` · uploads up to ${m.maxMB} MB` : ''),
      me.admin ? limitField(m) : null,
      me.admin && !self ? h('button', { textContent: m.role === 'admin' ? 'Make member' : 'Make admin',
        onclick: () => change(() => setMember(m.id, { ...m, role: m.role === 'admin' ? 'member' : 'admin' })) }) : null,
      me.admin && !self ? h('button', { className: 'link danger', textContent: 'Remove',
        onclick: () => confirm(`Remove ${m.email}? Their scenes stay, but they can no longer upload or edit.`)
                       && change(() => removeMember(m.id)) }) : null);
  }));
}

/* The hub's upload limit (hub-config.js) is a default: the admin may raise it for one
   member, e.g. for a long trajectory that is worth the download. Empty: the default. */
function limitField(m){
  return h('label', { className: 'limit', title: `Largest trajectory this member may upload; empty for the hub's ${HUB.maxBufferMB} MB` },
    'Upload limit (MB)',
    h('input', { type: 'number', min: 1, max: HUB.maxRaisedMB, step: 1, value: m.maxMB || '', placeholder: String(HUB.maxBufferMB),
      onchange(e){
        const v = Math.min(HUB.maxRaisedMB, Math.max(0, Math.round(+e.target.value) || 0));
        const { id, maxMB, ...rest } = m;
        change(() => setMember(m.id, v && v !== HUB.maxBufferMB ? { ...rest, maxMB: v } : rest),
               v && v !== HUB.maxBufferMB ? `${m.name || m.email} may now upload trajectories of up to ${v} MB.`
                                          : `${m.name || m.email} is back to the hub's limit of ${HUB.maxBufferMB} MB.`);
      } }));
}

function drawFolders(){
  const count = fid => scenes.filter(s => s.folder === fid).length;
  $('folders').replaceChildren(...(folders.length ? folders.sort((a, b) => a.name.localeCompare(b.name)).map(f => {
    const manages = me.admin || f.owner === me.uid;
    const inside = (f.members || []);
    const outside = members.filter(m => !inside.includes(m.id));
    const add = manages && outside.length ? h('select', { ariaLabel: `Add a member to ${f.name}`,
      onchange(e){ const uid = e.target.value; if(uid) change(() => updateFolder(f.id, { members: [...inside, uid] }), `${nameOf(uid)} added to ${f.name}.`); } },
      h('option', { value: '', textContent: 'Add a member…' }),
      ...outside.map(m => h('option', { value: m.id, textContent: m.name || m.email }))) : null;
    return h('div', { className: 'row folder' },
      h('div', { className: 'main' },
        h('b', { textContent: f.name }),
        h('span', { textContent: `managed by ${nameOf(f.owner)} · ${count(f.id)} scene${count(f.id) === 1 ? '' : 's'}` }),
        h('div', { className: 'people' }, ...inside.map(uid => h('span', { className: 'person' }, nameOf(uid),
          manages && uid !== f.owner ? h('button', { className: 'link', textContent: '×', title: `Remove ${nameOf(uid)} from ${f.name}`,
            onclick: () => change(() => updateFolder(f.id, { members: inside.filter(x => x !== uid) })) }) : null)))),
      h('div', { className: 'tools' }, add,
        manages ? h('button', { textContent: 'Rename', onclick: () => {
          const name = prompt('New name of the folder:', f.name);
          if(name && name.trim()) change(() => updateFolder(f.id, { name: name.trim().slice(0, 80) }));
        } }) : null,
        manages ? h('button', { className: 'link danger', textContent: 'Delete', onclick: () => {
          const n = count(f.id);
          if(confirm(`Delete the folder "${f.name}"?` + (n ? ` Its ${n} scene${n === 1 ? '' : 's'} stay, but only their owners and the admin can edit them afterwards.` : '')))
            change(() => deleteFolder(f.id));
        } }) : null));
  }) : [h('p', { className: 'hint', textContent: 'No folders yet.' })]));
}

function drawLegacy(){
  const orphans = scenes.filter(s => !s.owner);
  $('legacyBox').hidden = !me.admin || !orphans.length;
  if($('legacyBox').hidden) return;
  $('adoptFolder').replaceChildren(h('option', { value: '', textContent: 'No folder' }),
    ...folders.map(f => h('option', { value: f.id, textContent: f.name })));
  $('legacy').replaceChildren(...orphans.map(s => row(s.title || 'Untitled scene',
    `${s.listed ? 'public' : 'private'} · ${s.atoms.toLocaleString()} atoms · ${when(s.updated)}`,
    h('a', { className: 'button', href: `/v/${s.id}`, textContent: 'Open' }))));
  $('adopt').onsubmit = e => {
    e.preventDefault();
    const fid = $('adoptFolder').value;
    change(async () => { for(const s of orphans) await adoptScene(s.id, me.uid, me.name, fid); },
           `${orphans.length} scene${orphans.length === 1 ? '' : 's'} taken over.`);
  };
}

function drawUnlabelled(){
  const todo = me.admin ? scenes.filter(s => !Array.isArray(s.elements) || !s.elements.length) : [];
  $('unlabelledBox').hidden = !todo.length;
  $('unlabelledCount').textContent = `${todo.length} scene${todo.length === 1 ? '' : 's'}`;
  $('label').onclick = () => change(async () => { for(const s of todo) await labelElements(s.id); },
                                    `${todo.length} scene${todo.length === 1 ? '' : 's'} labelled.`);
}

async function load(){
  [members, folders, scenes] = await Promise.all([listMembers(), listFolders(), listScenes(true)]);
  drawRequests(me.admin ? await listRequests().catch(() => []) : []);
  drawMembers();
  drawFolders();
  drawLegacy();
  drawUnlabelled();
}

async function start(){
  if(!(await ensureSignedIn())){ location.href = '/'; return; }
  me = await account();
  $('who').textContent = `${me.name || me.email}${me.admin ? ' · admin' : ''}`;
  $('who').title = `Signed in as ${me.email}`;
  $('sign').onclick = async () => { await signOut(); location.href = '/'; };
  $('newFolder').onsubmit = e => {
    e.preventDefault();
    const name = $('folderName').value.trim();
    if(name) change(() => createFolder(name, me.uid), `Folder "${name}" created.`).then(() => { $('folderName').value = ''; });
  };
  try{ await load(); }catch(err){ notice(err.message, true); }
}
start();
