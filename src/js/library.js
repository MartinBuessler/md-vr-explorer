/* The library page: entries from /library.json, pictures from the hub's gallery. */
import { listScenes } from './store.js';

const $ = id => document.getElementById(id);
function h(tag, props = {}, ...kids){
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(k => k != null));
  return e;
}
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const n = v => v.toLocaleString('en');

function card(e, thumbs){
  const thumb = thumbs.get(e.scene);
  const picture = /^data:image\/jpeg;base64,/.test(thumb || '') ? h('img', { src: thumb, alt: '', loading: 'lazy' })
                                                                 : h('div', { className: 'blank' });
  const source = e.doi ? h('a', { href: `https://doi.org/${e.doi}`, textContent: e.cite })
                       : e.url ? h('a', { href: e.url, textContent: e.cite }) : h('span', { textContent: e.cite });
  return h('article', { className: 'entry', id: e.key },
    h('a', { className: 'shot', href: `/v/${e.scene}`, tabIndex: -1, ariaHidden: 'true' }, picture),   // the title links too
    h('div', { className: 'body' },
      h('h3', {}, h('a', { href: `/v/${e.scene}`, textContent: e.title })),
      h('p', { className: 'what', textContent: e.subtitle }),
      h('p', { className: 'chips' },
        h('span', { textContent: e.kind }),
        h('span', { textContent: `${n(e.atoms)} atoms` }),
        h('span', { textContent: `${n(e.frames)} frames` })),
      h('p', { className: 'how', textContent: e.method }),
      e.shown ? h('p', { className: 'how', textContent: e.shown }) : null,
      h('p', { className: 'src' }, source, ` · ${e.licence}`),
      h('div', { className: 'go' },
        h('a', { className: 'button primary', href: `/v/${e.scene}`, textContent: 'Open' }),
        e.page ? h('a', { className: 'button', href: e.page, textContent: 'Source data' }) : null)));
}

try{
  const lib = await (await fetch('/library.json')).json();
  const thumbs = new Map();
  try{ (await listScenes(false)).forEach(s => thumbs.set(s.id, s.thumb)); }catch{ /* pictures are a nicety */ }

  const categories = [...new Set(lib.map(e => e.category))];
  const atoms = lib.map(e => e.atoms);
  const kinds = [...new Set(lib.map(e => e.kind))];
  $('stats').replaceChildren(
    h('div', {}, h('b', { textContent: String(lib.length) }), h('span', { textContent: 'simulations' })),
    h('div', {}, h('b', { textContent: `${n(Math.min(...atoms))}–${n(Math.max(...atoms))}` }), h('span', { textContent: 'atoms per scene' })),
    h('div', {}, h('b', { textContent: String(kinds.length) }), h('span', { textContent: 'methods: ' + kinds.join(', ') })),
    h('div', {}, h('b', { textContent: String(new Set(lib.map(e => e.source)).size) }), h('span', { textContent: 'open data sources' })));
  $('toc').replaceChildren(...categories.map(c => h('a', { href: `#${slug(c)}`, textContent: c })));
  $('sections').replaceChildren(...categories.map(c => h('section', { className: 'block lib-cat', id: slug(c) },
    h('h2', { textContent: c }),
    h('div', { className: 'entries' }, ...lib.filter(e => e.category === c).map(e => card(e, thumbs))))));
}catch(err){
  $('libError').hidden = false;
  $('libError').textContent = 'The library could not be loaded right now. The gallery lists every scene.';
}
