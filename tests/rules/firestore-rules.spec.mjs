// Tests firestore.rules against the Firestore emulator. Not part of `npm test`, since it
// needs Java and two npm packages, which should be installed outside this cloud-synced
// folder:
//   (elsewhere)  npm i @firebase/rules-unit-testing firebase   and copy this file there
//   (here)       firebase emulators:start --only firestore --project demo-hub
//   (elsewhere)  RULES=<path to firestore.rules> node --test firestore-rules.spec.mjs
import test, { before, after, beforeEach } from 'node:test';
import fs from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, query, where, Bytes } from 'firebase/firestore';

const RULES = process.env.RULES || 'firestore.rules';
let env;
const ADMIN = { email: 'buessler.martin@protonmail.com', email_verified: true };

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-hub',
    firestore: { rules: fs.readFileSync(RULES, 'utf8'), host: '127.0.0.1', port: 8180 } });
});
after(() => env.cleanup());

const entry = (o = {}) => ({ title: 't', author: 'a', thumb: '', state: 'unlisted', folder: '', updated: 1, ...o });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'members/alice'), { email: 'alice@x.org', name: 'Alice', role: 'member' });
    await setDoc(doc(db, 'members/bob'), { email: 'bob@x.org', name: 'Bob', role: 'member' });
    await setDoc(doc(db, 'members/eve'), { email: 'eve@x.org', name: 'Eve', role: 'admin' });
    await setDoc(doc(db, 'folders/f1'), { name: 'Project', owner: 'alice', members: ['alice'] });
    await setDoc(doc(db, 'scenes/sA'), entry({ owner: 'alice' }));
    await setDoc(doc(db, 'scenes/sF'), entry({ owner: 'bob', folder: 'f1' }));
    await setDoc(doc(db, 'scenes/pub'), entry({ owner: 'alice', state: 'listed', licence: 'CC-BY-4.0' }));
    await setDoc(doc(db, 'scenes/del'), entry({ owner: 'alice', state: 'deleted' }));
    await setDoc(doc(db, 'scenes/legacy'), { title: 'old', author: '', thumb: '', state: 'listed', updated: 1 });
    for(const id of ['sA', 'del']) await setDoc(doc(db, `scenes/${id}/files/scene`), { json: '{}' });
  });
});

const as = (who, claims = {}) => who ? env.authenticatedContext(who, claims).firestore() : env.unauthenticatedContext().firestore();
const alice = () => as('alice', { email: 'alice@x.org', email_verified: true });
const bob = () => as('bob', { email: 'bob@x.org', email_verified: true });
const carol = () => as('carol', { email: 'carol@x.org', email_verified: true });     // signed in, not a member
const admin = () => as('admin', ADMIN);
const anon = () => as(null);
const chunk = { n: 0, bytes: Bytes.fromUint8Array(new Uint8Array([1, 2, 3, 4])) };

test('a private scene opens from its link for anyone; a deleted one only for who may edit it', async () => {
  await assertSucceeds(getDoc(doc(anon(), 'scenes/sA')));
  await assertSucceeds(getDoc(doc(anon(), 'scenes/sA/files/scene')));
  await assertFails(getDoc(doc(anon(), 'scenes/del')));
  await assertFails(getDoc(doc(anon(), 'scenes/del/files/scene')));
  await assertSucceeds(getDoc(doc(alice(), 'scenes/del/files/scene')));
});

test('the gallery: public scenes for everyone, all scenes for members only', async () => {
  await assertSucceeds(getDocs(query(collection(anon(), 'scenes'), where('state', '==', 'listed'))));
  await assertFails(getDocs(query(collection(anon(), 'scenes'), where('state', 'in', ['listed', 'unlisted']))));
  await assertFails(getDocs(query(collection(carol(), 'scenes'), where('state', 'in', ['listed', 'unlisted']))));
  await assertSucceeds(getDocs(query(collection(alice(), 'scenes'), where('state', 'in', ['listed', 'unlisted']))));
});

test('only members create scenes, as themselves, in folders they belong to', async () => {
  await assertFails(setDoc(doc(carol(), 'scenes/n1'), entry({ owner: 'carol' })));
  await assertFails(setDoc(doc(anon(), 'scenes/n1'), entry({ owner: 'x' })));
  await assertSucceeds(setDoc(doc(alice(), 'scenes/n1'), entry({ owner: 'alice' })));
  await assertFails(setDoc(doc(alice(), 'scenes/n2'), entry({ owner: 'bob' })));
  await assertSucceeds(setDoc(doc(alice(), 'scenes/n3'), entry({ owner: 'alice', folder: 'f1' })));
  await assertFails(setDoc(doc(bob(), 'scenes/n4'), entry({ owner: 'bob', folder: 'f1' })));
});

test('public means CC BY 4.0; only an admin may list under another licence', async () => {
  await assertFails(setDoc(doc(alice(), 'scenes/p1'), entry({ owner: 'alice', state: 'listed' })));
  await assertFails(setDoc(doc(alice(), 'scenes/p2'), entry({ owner: 'alice', state: 'listed', licence: 'CC0' })));
  await assertSucceeds(setDoc(doc(alice(), 'scenes/p3'), entry({ owner: 'alice', state: 'listed', licence: 'CC-BY-4.0' })));
  await assertFails(updateDoc(doc(alice(), 'scenes/sA'), { state: 'listed' }));
  await assertSucceeds(updateDoc(doc(alice(), 'scenes/sA'), { state: 'listed', licence: 'CC-BY-4.0' }));
  await assertSucceeds(setDoc(doc(admin(), 'scenes/p4'), entry({ owner: 'admin', state: 'listed', licence: 'MIT' })));
});

test('owners and folder members edit; others do not; ownership does not move', async () => {
  await assertSucceeds(updateDoc(doc(alice(), 'scenes/sF'), { title: 'by a folder member' }));
  await assertFails(updateDoc(doc(bob(), 'scenes/sA'), { title: 'not mine' }));
  await assertFails(updateDoc(doc(carol(), 'scenes/sA'), { title: 'not a member' }));
  await assertFails(updateDoc(doc(alice(), 'scenes/sA'), { owner: 'bob' }));
  await assertFails(updateDoc(doc(alice(), 'scenes/sA'), { folder: 'nope' }));
  await assertSucceeds(updateDoc(doc(alice(), 'scenes/sA'), { folder: 'f1' }));
  await assertFails(deleteDoc(doc(alice(), 'scenes/sA')));
  await assertSucceeds(updateDoc(doc(alice(), 'scenes/sA'), { state: 'deleted' }));
});

test('trajectory pieces go only into a scene the writer may edit', async () => {
  await assertSucceeds(setDoc(doc(alice(), 'scenes/sA/traj/traj-a.bin.0'), chunk));
  await assertFails(setDoc(doc(bob(), 'scenes/sA/traj/traj-a.bin.0'), chunk));
  await assertFails(setDoc(doc(alice(), 'scenes/nothere/traj/traj-a.bin.0'), chunk));
  await assertSucceeds(setDoc(doc(alice(), 'scenes/sA/traj/obj-k3x.stl.0'), chunk));
  await assertSucceeds(setDoc(doc(alice(), 'scenes/sA/traj/obj-k3x.glb.2'), chunk));
  await assertFails(setDoc(doc(alice(), 'scenes/sA/traj/obj-k3x.exe.0'), chunk));
  await assertFails(setDoc(doc(alice(), 'scenes/sA/traj/notes.txt'), chunk));
  await assertSucceeds(setDoc(doc(alice(), 'scenes/sF/files/scene'), { json: '{}' }));
  await assertFails(setDoc(doc(bob(), 'scenes/sA/files/scene'), { json: '{}' }));
});

test('scenes from the shared-password era: only an admin edits and adopts them', async () => {
  await assertFails(updateDoc(doc(alice(), 'scenes/legacy'), { owner: 'alice' }));
  await assertSucceeds(updateDoc(doc(admin(), 'scenes/legacy'), { owner: 'admin', ownerName: 'Martin', folder: 'f1' }));
  await assertSucceeds(updateDoc(doc(as('eve'), 'scenes/sA'), { owner: 'eve' }));        // an admin by role
});

test('the admin is the verified email; members are added by an admin only', async () => {
  await assertFails(setDoc(doc(carol(), 'members/carol'), { email: 'carol@x.org', role: 'member' }));
  await assertFails(setDoc(doc(as('fake', { email: ADMIN.email, email_verified: false }), 'members/fake'), { email: ADMIN.email, role: 'admin' }));
  await assertSucceeds(setDoc(doc(admin(), 'members/admin'), { email: ADMIN.email, role: 'admin' }));
  await assertSucceeds(setDoc(doc(admin(), 'members/dave'), { email: 'dave@x.org', role: 'member' }));
  await assertFails(setDoc(doc(alice(), 'members/carol'), { email: 'carol@x.org', role: 'member' }));
  await assertFails(updateDoc(doc(alice(), 'members/alice'), { role: 'admin' }));
  await assertSucceeds(getDoc(doc(alice(), 'members/bob')));
  await assertFails(getDoc(doc(carol(), 'members/bob')));
  await assertFails(getDoc(doc(anon(), 'members/bob')));
});

test('the admin may raise one member's upload limit, within what a buffer can hold', async () => {
  await assertSucceeds(setDoc(doc(admin(), 'members/bob'), { email: 'bob@x.org', role: 'member', maxMB: 100 }));
  await assertFails(setDoc(doc(admin(), 'members/bob'), { email: 'bob@x.org', role: 'member', maxMB: 5000 }));
  await assertFails(setDoc(doc(admin(), 'members/bob'), { email: 'bob@x.org', role: 'member', maxMB: '100' }));
  await assertFails(updateDoc(doc(bob(), 'members/bob'), { maxMB: 100 }));
});

test('anyone signed in may ask to join, for themselves only; the admin reads the requests', async () => {
  await assertSucceeds(setDoc(doc(carol(), 'requests/carol'), { email: 'carol@x.org', name: 'Carol', at: 1 }));
  await assertFails(setDoc(doc(carol(), 'requests/dave'), { email: 'carol@x.org', name: 'Carol', at: 1 }));
  await assertFails(setDoc(doc(carol(), 'requests/carol'), { email: 'someone@else.org', name: 'Carol', at: 1 }));
  await assertFails(setDoc(doc(anon(), 'requests/x'), { email: 'x@x.org', name: 'X', at: 1 }));
  await assertFails(getDoc(doc(alice(), 'requests/carol')));
  await assertSucceeds(getDocs(collection(admin(), 'requests')));
  await assertFails(getDocs(collection(alice(), 'requests')));
});

test('folders: members create them; their owner manages them', async () => {
  await assertSucceeds(setDoc(doc(bob(), 'folders/f2'), { name: 'Bob project', owner: 'bob', members: ['bob'] }));
  await assertFails(setDoc(doc(carol(), 'folders/f3'), { name: 'x', owner: 'carol', members: ['carol'] }));
  await assertFails(setDoc(doc(bob(), 'folders/f4'), { name: 'x', owner: 'alice', members: ['alice'] }));
  await assertFails(updateDoc(doc(bob(), 'folders/f1'), { members: ['alice', 'bob'] }));
  await assertSucceeds(updateDoc(doc(alice(), 'folders/f1'), { members: ['alice', 'bob'] }));
  await assertFails(updateDoc(doc(alice(), 'folders/f1'), { owner: 'bob' }));
  await assertSucceeds(updateDoc(doc(admin(), 'folders/f1'), { owner: 'bob' }));
  await assertFails(getDocs(collection(carol(), 'folders')));
  await assertSucceeds(getDocs(collection(alice(), 'folders')));
});

test('once added to a folder, a member can edit its scenes', async () => {
  await assertFails(updateDoc(doc(bob(), 'scenes/sA'), { title: 'x', folder: 'f1' }));
  await assertSucceeds(updateDoc(doc(alice(), 'folders/f1'), { members: ['alice', 'bob'] }));
  await assertSucceeds(updateDoc(doc(alice(), 'scenes/sA'), { folder: 'f1' }));
  await assertSucceeds(updateDoc(doc(bob(), 'scenes/sA'), { title: 'now shared' }));
});
