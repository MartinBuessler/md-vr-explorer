/* Where scenes are kept: Cloud Firestore.

     scenes/{id}                 gallery entry: title, author, owner, folder, state, licence,
                                 keywords, elements, thumb, updated
     scenes/{id}/files/scene     the scene document, as JSON text
     scenes/{id}/traj/{file}.{n} a trajectory buffer in pieces
     members/{uid}, requests/{uid}, folders/{id}   who may do what (see firestore.rules)

   Firebase's free plan has no file storage, so a buffer is cut into pieces that fit
   Firestore's 1 MB document limit. `state` is 'listed' (public), 'unlisted' (private:
   out of the gallery, open to whoever has the link) or 'deleted'.
   Who may do what is enforced by firestore.rules, not here. */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.4.0/firebase-app.js';
import { getFirestore, connectFirestoreEmulator, doc, collection, getDoc, getDocs, setDoc, updateDoc,
         deleteDoc, addDoc, query, where, Bytes }
  from 'https://www.gstatic.com/firebasejs/12.4.0/firebase-firestore-lite.js';
import { firebaseConfig, EMULATOR } from './firebase-config.js';
import { validateScene, checkBuffers, bufferSizes } from './lib/scene.js';
import { cleanKeywords, LICENCE } from './lib/keywords.js';

export const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
if(EMULATOR) connectFirestoreEmulator(db, '127.0.0.1', 8180);

const CHUNK = 900000;                        // bytes per piece; even, so no int16 is split
const AT_ONCE = 4;                           // pieces in flight together

export const viewUrl = id => `${location.origin}/v/${id}`;

/* no 0/o, 1/l/i: the id gets typed into a headset browser now and then */
export function newId(){
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  return [...crypto.getRandomValues(new Uint8Array(10))].map(b => alphabet[b % alphabet.length]).join('');
}

/* Firestore's error codes, in words a visitor can act on */
function explain(err, what){
  const code = err && err.code || '';
  if(code.includes('permission-denied')) return new Error(what);
  if(code.includes('resource-exhausted')) return new Error("The hub has used up today's free quota. Try again tomorrow.");
  if(code.includes('unavailable') || err instanceof TypeError) return new Error('The hub cannot be reached. Check the connection and try again.');
  return err;
}

/* run jobs with at most AT_ONCE going, reporting progress as a fraction */
async function pooled(count, job, onProgress){
  let next = 0, done = 0;
  const worker = async () => {
    while(next < count){
      await job(next++);
      if(onProgress) onProgress(++done / count);
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, count) }, worker));
}

/* resolves {scene, buffers: {file: Int16Array}} */
export async function loadScene(id, onProgress){
  const gone = 'This scene does not exist, or was deleted.';
  let scene;
  try{
    const snap = await getDoc(doc(db, 'scenes', id, 'files', 'scene'));
    if(!snap.exists()) throw new Error(gone);
    scene = validateScene(JSON.parse(snap.data().json));
  }catch(err){ throw explain(err, gone); }

  /* trajectories (int16) and 3D objects (bytes), both kept in pieces */
  const files = [...new Map([...[...bufferSizes(scene)].map(([file, values]) => [file, values * 2]),
                             ...(scene.objects || []).map(o => [o.file, o.bytes])]).entries()];
  const pieces = files.flatMap(([file, bytes]) =>
    Array.from({ length: Math.ceil(bytes / CHUNK) }, (_, n) => ({ file, n })));
  const raw = Object.fromEntries(files.map(([file, bytes]) => [file, new Uint8Array(bytes)]));
  try{
    await pooled(pieces.length, async i => {
      const { file, n } = pieces[i];
      const snap = await getDoc(doc(db, 'scenes', id, 'traj', `${file}.${n}`));
      if(!snap.exists()) throw new Error(`Part of the trajectory is missing (${file}, piece ${n + 1}).`);
      const part = snap.data().bytes.toUint8Array();
      /* a shared buffer may run on past the structures still in the scene, after one was removed */
      raw[file].set(part.subarray(0, Math.max(0, raw[file].length - n * CHUNK)), n * CHUNK);
    }, onProgress);
  }catch(err){ throw explain(err, gone); }

  const objects = new Set((scene.objects || []).map(o => o.file));
  const buffers = Object.fromEntries(files.map(([file]) => [file, objects.has(file) ? raw[file] : new Int16Array(raw[file].buffer)]));
  checkBuffers(scene, buffers);
  return { scene, buffers };
}

const denied = 'You may not change this scene. Only its owner, the members of its folder and the admin can.';

export async function saveTrajectory(id, file, data, onProgress){
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  try{
    await pooled(Math.ceil(bytes.length / CHUNK), n =>
      setDoc(doc(db, 'scenes', id, 'traj', `${file}.${n}`),
             { n, bytes: Bytes.fromUint8Array(bytes.subarray(n * CHUNK, (n + 1) * CHUNK)) }), onProgress);
  }catch(err){ throw explain(err, denied); }
}

/* the gallery entry of a scene, or null */
export async function getEntry(id){
  try{
    const snap = await getDoc(doc(db, 'scenes', id));
    return snap.exists() ? { id, ...snap.data() } : null;
  }catch{ return null; }
}

/* The entry a scene document makes. access: {owner, ownerName, folder}.
   A public scene carries the licence; the rules refuse one that does not. */
function entryOf(scene, access, thumb){
  const listed = scene.listed === true;
  return {
    title: String(scene.title || '').slice(0, 200), author: String(scene.author || '').slice(0, 120),
    description: String(scene.description || '').slice(0, 600),
    atoms: scene.systems.reduce((n, s) => n + s.atoms, 0), frames: Math.max(...scene.systems.map(s => s.frames)),
    state: listed ? 'listed' : 'unlisted', licence: listed ? LICENCE : (scene.licence || ''),
    owner: access.owner, ownerName: String(access.ownerName || '').slice(0, 120), folder: access.folder || '',
    keywords: cleanKeywords(scene.keywords), elements: [...new Set(scene.systems.flatMap(s => s.species))].sort(),
    thumb: thumb || '', updated: Date.now()
  };
}

/* A new scene's entry comes first, as a private draft: the rules let a trajectory be
   written only into a scene whose entry says who may change it. */
export async function claimScene(id, scene, access){
  try{ await setDoc(doc(db, 'scenes', id), { ...entryOf({ ...scene, listed: false }, access, ''), draft: true }); }
  catch(err){ throw explain(err, 'Only group members can upload. Ask the admin to add you.'); }
}

/* the scene document first, the finished gallery entry last */
export async function saveScene(id, scene, thumb, access){
  const json = JSON.stringify(scene);
  if(json.length > 850000) throw new Error('The scene document is too large to save. Remove some labels or highlights, or split a large set of structures into several scenes.');
  try{
    await setDoc(doc(db, 'scenes', id, 'files', 'scene'), { json });
    await setDoc(doc(db, 'scenes', id), entryOf(scene, access, thumb));
  }catch(err){ throw explain(err, denied); }
}

/* marks the scene deleted; its data stays, and saving it again from /edit/<id> restores it */
export async function removeScene(id){
  try{ await updateDoc(doc(db, 'scenes', id), { state: 'deleted', updated: Date.now() }); }
  catch(err){ throw explain(err, denied); }
}

/* the gallery: public scenes, plus private ones for members; newest first */
export async function listScenes(member){
  const states = member ? where('state', 'in', ['listed', 'unlisted']) : where('state', '==', 'listed');
  try{
    const snap = await getDocs(query(collection(db, 'scenes'), states));
    return snap.docs.map(d => ({ id: d.id, ...d.data(), listed: d.data().state === 'listed' }))
                    .filter(s => !s.draft)                     // an upload that never finished
                    .sort((a, b) => b.updated - a.updated);
  }catch(err){ throw explain(err, 'The gallery could not be read.'); }
}

/* ---------- members, requests and folders ---------- */
const all = async (path, why) => {
  try{ return (await getDocs(collection(db, path))).docs.map(d => ({ id: d.id, ...d.data() })); }
  catch(err){ throw explain(err, why); }
};
const write = async (job, why) => { try{ return await job(); }catch(err){ throw explain(err, why); } };
const adminOnly = 'Only the admin can do this.';

export async function getMember(uid){
  try{ const snap = await getDoc(doc(db, 'members', uid)); return snap.exists() ? snap.data() : null; }
  catch{ return null; }
}
export const listMembers = () => all('members', 'The member list could not be read.');
export const setMember = (uid, data) => write(() => setDoc(doc(db, 'members', uid),
  { email: data.email, name: data.name || '', role: data.role === 'admin' ? 'admin' : 'member', added: data.added || Date.now(),
    terms: data.terms || null, agreed: data.agreed || null,
    ...(data.maxMB > 0 ? { maxMB: Math.round(+data.maxMB) } : {}) }), adminOnly);   // a raised upload limit, see hub-config.js
export const removeMember = uid => write(() => deleteDoc(doc(db, 'members', uid)), adminOnly);

export async function getRequest(uid){
  try{ const snap = await getDoc(doc(db, 'requests', uid)); return snap.exists() ? snap.data() : null; }
  catch{ return null; }
}
/* the request records which version of the hosting terms (/terms) was accepted, and when */
export const TERMS_VERSION = 1;
export const requestAccess = (uid, email, name) => write(() => setDoc(doc(db, 'requests', uid),
  { email, name: String(name || '').slice(0, 120), at: Date.now(), terms: TERMS_VERSION, agreed: Date.now() }),
  'The request could not be sent.');
export const listRequests = () => all('requests', adminOnly);
export const dropRequest = uid => write(() => deleteDoc(doc(db, 'requests', uid)), adminOnly);

export const listFolders = () => all('folders', 'The folders could not be read.');
export const createFolder = (name, owner, description = '') => write(async () =>
  (await addDoc(collection(db, 'folders'), { name: String(name).trim().slice(0, 80), description: String(description).slice(0, 300),
                                              owner, members: [owner], created: Date.now() })).id,
  'Only group members can create folders.');
export const updateFolder = (id, data) => write(() => updateDoc(doc(db, 'folders', id), data),
  'Only the owner of this folder, or the admin, can change it.');
export const deleteFolder = id => write(() => deleteDoc(doc(db, 'folders', id)),
  'Only the owner of this folder, or the admin, can delete it.');

/* the admin labels a scene saved before entries listed their elements (see entryOf) */
export async function labelElements(id){
  let scene;
  try{ scene = validateScene(JSON.parse((await getDoc(doc(db, 'scenes', id, 'files', 'scene'))).data().json)); }
  catch(err){ throw explain(err, 'A scene document could not be read.'); }
  const elements = [...new Set(scene.systems.flatMap(s => s.species))].sort();
  return write(() => updateDoc(doc(db, 'scenes', id), { elements }), adminOnly);
}

/* the admin takes over a scene from the time of the shared group password */
export const adoptScene = (id, owner, ownerName, folder) => write(() => updateDoc(doc(db, 'scenes', id),
  { owner, ownerName, folder: folder || '' }), adminOnly);
