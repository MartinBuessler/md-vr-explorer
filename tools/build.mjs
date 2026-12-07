#!/usr/bin/env node
/* Build a standalone page from a scene on disk — the same file the editor's
   "Download standalone page" button produces, for when the scene never went
   through the hub (a Blender export, say).

       node tools/build.mjs                         data/scene.json -> ./index.html
       node tools/build.mjs --scene my/scene.json   a scene elsewhere, buffers beside it
       node tools/build.mjs --out docs              -> ./docs/index.html

   The root index.html is what GitHub Pages serves. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { upgradeV1, validateScene, checkBuffers } from '../src/js/lib/scene.js';
import { buildStandalone, MODULES } from '../src/js/lib/standalone.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { scene: { type: 'string' }, out: { type: 'string' } } });
const sceneFile = path.resolve(values.scene || path.join(root, 'data', 'scene.json'));
const outDir = path.resolve(root, values.out || '.');
const read = file => fs.readFileSync(path.join(root, 'src', file), 'utf8');

let scene = JSON.parse(fs.readFileSync(sceneFile, 'utf8'));
if(scene.version === undefined && scene.groups) scene = upgradeV1(scene);
validateScene(scene);
const buffers = {};
for(const s of scene.systems){
  const raw = fs.readFileSync(path.join(path.dirname(sceneFile), s.file));
  buffers[s.file] = new Int16Array(raw.buffer, raw.byteOffset, raw.length >> 1);
}
checkBuffers(scene, buffers);

const html = buildStandalone({ page: read('viewer.html'), css: read('style.css'),
                               modules: MODULES.map(read), scene, buffers });
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, 'index.html');
fs.writeFileSync(out, html, 'utf8');
if(fs.existsSync(path.join(root, 'src', 'xrtest.html')))
  fs.copyFileSync(path.join(root, 'src', 'xrtest.html'), path.join(outDir, 'xrtest.html'));

const mb = fs.statSync(out).size / 1e6;
const atoms = scene.systems.reduce((n, s) => n + s.atoms, 0);
console.log(`built ${out}  (${mb.toFixed(2)} MB, ${atoms} atoms x ${Math.max(...scene.systems.map(s => s.frames))} steps)`);
if(mb > 90) console.log('warning: over 90 MB — GitHub refuses files above 100 MB. Export fewer frames.');
