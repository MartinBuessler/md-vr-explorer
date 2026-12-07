/* The introduction page: fills "On the hub" with the scenes the group has listed. */
import { listScenes } from './store.js';

const $ = id => document.getElementById(id);
function h(tag, props = {}, ...kids){
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(k => k != null));
  return e;
}

try{
  const scenes = (await listScenes(false)).slice(0, 6);
  $('showcase').replaceChildren(...scenes.map(s => h('article', { className: 'tile' },
    h('a', { href: `/v/${s.id}` },
      /^data:image\/jpeg;base64,/.test(s.thumb || '') ? h('img', { src: s.thumb, alt: '', loading: 'lazy' }) : h('div', { className: 'blank' }),
      h('div', { className: 'text' },
        h('h2', { textContent: s.title || 'Untitled scene' }),
        s.author ? h('p', { className: 'by', textContent: s.author }) : null,
        h('p', { className: 'facts', textContent: `${s.atoms.toLocaleString()} atoms · ${s.frames.toLocaleString()} steps` }))))));
  if(!scenes.length){ $('showcaseEmpty').hidden = false; $('showcaseEmpty').textContent = 'Nothing is listed yet.'; }
}catch(err){
  $('showcaseEmpty').hidden = false;
  $('showcaseEmpty').textContent = 'The scene list could not be loaded right now. The gallery has them all.';
}
