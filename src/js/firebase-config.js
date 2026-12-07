/* Which Firebase project the hub talks to. These values identify the project; they
   are not secrets, and what a visitor may do is decided by firestore.rules.
   Print them again with `firebase apps:sdkconfig WEB`. */
export const firebaseConfig = {
  projectId: 'md-vr-hub',
  appId: '1:1001246874386:web:bdb46124628b86bf8d31cb',
  apiKey: 'AIzaSyAbJcy9bePwdD-Ysl2hAar0O3h_omti-u8',
  authDomain: 'md-vr-hub.firebaseapp.com'
};

/* The admin, recognised by this verified email (firestore.rules says the same). */
export const ADMIN_EMAIL = 'buessler.martin@protonmail.com';

/* For testing on this machine only: open a page on localhost with ?emulator=1 and the
   tab talks to the Firebase emulators (`firebase emulators:start`) instead of the live
   project, until the tab is closed. Never active on a real host. */
export const EMULATOR = (() => {
  if(typeof location === 'undefined' || !/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return false;
  try{
    const asked = new URLSearchParams(location.search).get('emulator');
    if(asked !== null) sessionStorage.setItem('emulator', asked === '0' ? '' : '1');
    return sessionStorage.getItem('emulator') === '1';
  }catch{ return false; }
})();
