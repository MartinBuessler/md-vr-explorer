/* Sign-in, shared by the gallery, the editor and the members page.

   Everyone has an account of their own: Google, or an email and a password. Signing in
   is not enough to upload: the admin adds members (on /manage), and someone who is not
   one yet leaves a request there. The admin is recognised by a verified email, so the
   first sign-in of the admin creates the admin's own member record.

   Importing this module is what gives the store's requests their credentials, so the
   viewer, which never writes, leaves it out. */
import { getAuth, connectAuthEmulator, GoogleAuthProvider, signInWithPopup, signInWithEmailAndPassword,
         createUserWithEmailAndPassword, sendEmailVerification, sendPasswordResetEmail, updateProfile,
         signOut as leave } from 'https://www.gstatic.com/firebasejs/12.4.0/firebase-auth.js';
import { app, getMember, setMember, getRequest, requestAccess } from './store.js';
import { ADMIN_EMAIL, EMULATOR } from './firebase-config.js';

const auth = getAuth(app);
if(EMULATOR) connectAuthEmulator(auth, 'http://127.0.0.1:9199', { disableWarnings: true });

/* The shared "group password" account of the first version. Its address has no inbox, so
   it can never be confirmed; browsers that still hold its sign-in are signed out. */
const OLD_SHARED = 'members@md-vr-hub.firebaseapp.com';
let leftShared = false;

/* {user, uid, email, name, verified, member, admin, requested}; user is null when signed out */
export async function account(){
  await auth.authStateReady();
  let user = auth.currentUser;
  if(user && (user.email || '').toLowerCase() === OLD_SHARED){
    await leave(auth); leftShared = true; user = null;
  }
  if(!user) return { user: null, member: null, admin: false };
  const email = (user.email || '').toLowerCase();
  const name = user.displayName || email.split('@')[0];
  const verified = user.emailVerified;
  let member = await getMember(user.uid);
  const admin = (verified && email === ADMIN_EMAIL) || (member && member.role === 'admin') || false;
  if(admin && !member){                                    // the admin's first sign-in
    try{ member = { email, name, role: 'admin', added: Date.now() }; await setMember(user.uid, member); }
    catch{ member = null; }
  }
  const requested = !member && !!(await getRequest(user.uid));
  return { user, uid: user.uid, email, name, verified, member, admin: !!admin, requested };
}

/* true when signed in as a member */
export async function signedIn(){ return !!(await account()).member; }

export const signOut = () => leave(auth);

function explain(err){
  const code = err && err.code || '';
  if(/invalid-credential|wrong-password|user-not-found|invalid-login/.test(code)) return 'Wrong email or password.';
  if(code.includes('email-already-in-use')) return 'There is already an account with this email. Sign in instead.';
  if(code.includes('weak-password')) return 'Choose a password of at least 8 characters.';
  if(code.includes('invalid-email')) return 'That is not an email address.';
  if(code.includes('popup-closed') || code.includes('cancelled-popup')) return '';
  if(code.includes('popup-blocked')) return 'The browser blocked the Google window. Allow pop-ups for this site and try again.';
  if(code.includes('too-many-requests')) return 'Too many attempts. Try again in a few minutes.';
  if(code.includes('network-request-failed')) return 'The hub cannot be reached. Check the connection and try again.';
  return err.message;
}

let dialog = null;
function build(){
  dialog = document.createElement('dialog');
  dialog.className = 'sheet signin';
  dialog.innerHTML = `
    <form method="dialog" data-step="in">
      <h2>Sign in</h2>
      <p class="hint">Uploading and editing need an account that the admin has added to the group.
         Viewing a shared link needs none.</p>
      <button type="button" class="google" data-act="google">Continue with Google</button>
      <p class="or"><span>or with email</span></p>
      <label data-only="new">Your name<input name="name" autocomplete="name" maxlength="120"></label>
      <label>Email<input name="email" type="email" autocomplete="email" required></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" minlength="8" required></label>
      <p class="error" hidden></p>
      <div class="actions">
        <button type="button" class="link" data-act="mode"></button>
        <button type="button" class="link" data-act="reset" data-only="old">Forgot the password?</button>
      </div>
      <div class="actions">
        <button type="button" data-act="cancel">Cancel</button>
        <button type="submit" class="primary" data-act="submit"></button>
      </div>
    </form>
    <div data-step="wait" hidden>
      <h2 data-slot="title"></h2>
      <p class="hint" data-slot="text"></p>
      <label class="check" data-only="join" hidden><input type="checkbox" name="agree">
        <span>I agree to the <a href="/terms" target="_blank" rel="noopener">hosting terms</a>: what I upload is
        kept on the hub's server, private scenes stay mine, and public ones are shared under CC BY 4.0.</span></label>
      <p class="error" hidden></p>
      <div class="actions">
        <button type="button" class="link" data-act="out">Sign out</button>
        <button type="button" data-act="resend" hidden>Send the email again</button>
        <button type="button" data-act="close">Close</button>
        <button type="button" class="primary" data-act="join" hidden>Ask to join</button>
        <button type="button" class="primary" data-act="again" hidden>Continue</button>
      </div>
    </div>`;
  document.body.append(dialog);
}

/* Resolves true once signed in as a member, false if the visitor gave up or still
   waits for the admin. Shows whatever step is missing: signing in, confirming the
   email, or asking to join. */
export async function ensureSignedIn(){
  let a = await account();
  if(a.member) return true;
  if(!dialog) build();
  const form = dialog.querySelector('[data-step=in]'), wait = dialog.querySelector('[data-step=wait]');
  const q = (root, sel) => root.querySelector(sel);
  let creating = false;

  const showIn = () => {
    form.hidden = false; wait.hidden = true;
    form.querySelectorAll('[data-only=new]').forEach(e => { e.hidden = !creating; });
    form.querySelectorAll('[data-only=old]').forEach(e => { e.hidden = creating; });
    form.password.autocomplete = creating ? 'new-password' : 'current-password';
    q(form, '[data-act=mode]').textContent = creating ? 'I already have an account' : 'Create an account';
    q(form, '[data-act=submit]').textContent = creating ? 'Create account' : 'Sign in';
    q(form, 'h2').textContent = creating ? 'Create an account' : 'Sign in';
  };
  const showWait = (title, text, { resend = false, again = false, join = false } = {}) => {
    q(wait, '[data-only=join]').hidden = !join;
    q(wait, '[data-act=join]').hidden = !join;
    form.hidden = true; wait.hidden = false;
    q(wait, '[data-slot=title]').textContent = title;
    q(wait, '[data-slot=text]').textContent = text;
    q(wait, '[data-act=resend]').hidden = !resend;
    q(wait, '[data-act=again]').hidden = !again;
    q(wait, '.error').hidden = true;
  };
  const fail = (root, err) => {
    const msg = typeof err === 'string' ? err : explain(err);
    const e = q(root, '.error');
    e.textContent = msg; e.hidden = !msg;
  };

  /* after any sign-in: what is still missing? resolves true when nothing is */
  async function next(){
    a = await account();
    if(a.member) return true;
    if(!a.user){ showIn(); return false; }
    if(!a.verified){
      showWait('Confirm your email',
        `We sent a link to ${a.email}. Open it, then come back and press Continue.`, { resend: true, again: true });
      return false;
    }
    if(!a.requested){
      showWait('Ask to join the group',
        `You are signed in as ${a.email}. To upload and edit, the admin adds you to the group. ` +
        'Viewing and sharing links works already.', { join: true });
      return false;
    }
    showWait('Waiting for the admin',
      `You are signed in as ${a.email}. The admin has been asked to add you to the group; ` +
      'once that is done you can upload and edit. Viewing and sharing links works already.', { again: true });
    return false;
  }

  form.reset();
  fail(form, '');
  if(a.user) await next(); else showIn();
  if(leftShared && !a.user){
    fail(form, 'The shared group password is no longer used. Sign in with Google or create an account of your own; ' +
               'the admin then adds you to the group.');
    leftShared = false;
  }
  dialog.showModal();

  return new Promise(resolve => {
    const done = ok => { dialog.close(); resolve(ok); };
    const act = (root, name, fn) => { q(root, `[data-act=${name}]`).onclick = fn; };
    dialog.oncancel = e => { e.preventDefault(); done(false); };
    act(form, 'cancel', () => done(false));
    act(wait, 'close', () => done(false));
    act(wait, 'join', async () => {
      if(!q(wait, 'input[name=agree]').checked) return fail(wait, 'Please read and accept the hosting terms first.');
      try{ await requestAccess(a.uid, a.email, a.name); await next(); }
      catch(err){ fail(wait, err); }
    });
    act(form, 'mode', () => { creating = !creating; fail(form, ''); showIn(); });
    act(form, 'google', async () => {
      try{
        await signInWithPopup(auth, new GoogleAuthProvider());
        if(await next()) done(true);
      }catch(err){ fail(form, err); }
    });
    act(form, 'reset', async () => {
      if(!form.email.value) return fail(form, 'Type your email first, then ask again.');
      try{ await sendPasswordResetEmail(auth, form.email.value); fail(form, `A reset link was sent to ${form.email.value}.`); }
      catch(err){ fail(form, err); }
    });
    act(wait, 'out', async () => { await leave(auth); creating = false; form.reset(); showIn(); });
    act(wait, 'resend', async () => {
      try{ await sendEmailVerification(auth.currentUser); fail(wait, 'Sent again.'); }
      catch(err){ fail(wait, err); }
    });
    act(wait, 'again', async () => {
      try{
        if(auth.currentUser){ await auth.currentUser.reload(); await auth.currentUser.getIdToken(true); }
        if(await next()) done(true);
        else if(a.user && !a.verified) fail(wait, 'The email is not confirmed yet.');
      }catch(err){ fail(wait, err); }
    });
    form.onsubmit = async e => {
      e.preventDefault();
      fail(form, '');
      try{
        if(creating){
          const cred = await createUserWithEmailAndPassword(auth, form.email.value, form.password.value);
          if(form.name.value.trim()) await updateProfile(cred.user, { displayName: form.name.value.trim() });
          await sendEmailVerification(cred.user);
        }else await signInWithEmailAndPassword(auth, form.email.value, form.password.value);
        if(await next()) done(true);
      }catch(err){ fail(form, err); form.password.select(); }
    };
  });
}
