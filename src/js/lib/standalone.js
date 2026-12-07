/* One self-contained HTML file for a scene: the viewer page with its stylesheet, its
   modules and the trajectory inlined, so it opens from a USB stick or any static
   host. three.js still comes from the CDN.

   There is no bundler. The modules are simply concatenated with their relative
   imports and `export` keywords removed, which works because they only use named
   exports and no two of them declare the same top-level name. Keep it that way. */

/* dependency order: a module may only import from the ones before it */
export const MODULES = ['js/lib/elements.js', 'js/lib/scene.js', 'js/lib/geometry.js', 'js/reps.js', 'js/trajectory.js', 'js/viewer.js'];

export function toBase64(bytes){
  let bin = '';
  for(let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function bundle(sources){
  const external = new Set();
  const body = sources.map(src => src
    .replace(/^import\s[^;]*?from\s*['"]([^'"]+)['"];?[ \t]*$/gm, (line, from) => {
      if(!from.startsWith('.')) external.add(line.trim());           // `three`, resolved by the import map
      return '';
    })
    .replace(/^export\s+(?=(?:async\s+)?function\b|const\b|let\b|class\b)/gm, '')
  ).join('\n');
  return [...external].join('\n') + '\n' + body;
}

const between = (open, close) => new RegExp(`<!--${open}-->[\\s\\S]*?<!--/${open}-->\\n?`);

/* page: viewer.html · css: style.css · modules: sources in MODULES order
   scene: the scene document · buffers: {file: Int16Array} */
export function buildStandalone({ page, css, modules, scene, buffers }){
  /* trajectories are int16 buffers; 3D objects are raw bytes */
  const files = [...new Set(scene.systems.map(s => s.file))].map(f => [f, 'int16'])
    .concat([...new Set((scene.objects || []).map(o => o.file))].map(f => [f, 'bytes']));
  const data = files.map(([f, kind]) => {
    const b = buffers[f];
    return `<script type="text/plain" data-file="${f}" data-kind="${kind}">${toBase64(new Uint8Array(b.buffer, b.byteOffset, b.byteLength))}</script>`;
  }).join('\n');
  const boot = `<script id="scene" type="application/json">${JSON.stringify(scene).replace(/</g, '\\u003c')}</script>
${data}
<script type="module">
${bundle(modules).replace(/<\/script/gi, '<\\/script')}
{
  const scene = JSON.parse(document.getElementById('scene').textContent);
  const buffers = {};
  for(const s of document.querySelectorAll('script[data-file]')){
    const bin = atob(s.textContent.trim()), bytes = new Uint8Array(bin.length);
    for(let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    buffers[s.dataset.file] = s.dataset.kind === 'bytes' ? bytes : new Int16Array(bytes.buffer);
  }
  if(scene.title) document.title = scene.title;
  boot(scene, buffers);
}
</script>
`;
  if(!between('boot').test(page)) throw new Error('viewer.html has lost its <!--boot--> block');
  const link = '<link rel="stylesheet" href="/style.css">';
  if(!page.includes(link)) throw new Error('viewer.html no longer links /style.css');
  return page
    .replace(link, () => `<style>\n${css}\n</style>`)
    .replace(between('boot'), () => boot);
}

/* in the browser: fetch the parts from this site */
export async function fetchStandalone(scene, buffers){
  const text = async path => {
    const r = await fetch('/' + path);
    if(!r.ok) throw new Error(`could not load ${path}`);
    return r.text();
  };
  const [page, css, ...modules] = await Promise.all(['viewer.html', 'style.css', ...MODULES].map(text));
  return buildStandalone({ page, css, modules, scene, buffers });
}
