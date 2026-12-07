#!/usr/bin/env node
/* Turn the meta.json written by tools/export_trajectory.py into a scene document.

       node tools/upgrade_scene.mjs                 data/meta.json -> data/scene.json
       node tools/upgrade_scene.mjs in.json out.json

   Run it again after a new Blender export. What the exporter knows (atoms, frames,
   ranges, element looks) is refreshed; what was written by hand in an existing
   scene.json (title, subtitle, author, description, cells, labels, view) is kept. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { upgradeV1, validateScene } from '../src/js/lib/scene.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = process.argv[2] || path.join(root, 'data', 'meta.json');
const out = process.argv[3] || path.join(root, 'data', 'scene.json');

const scene = upgradeV1(JSON.parse(fs.readFileSync(src, 'utf8')));
if(fs.existsSync(out)){
  const old = JSON.parse(fs.readFileSync(out, 'utf8'));
  for(const key of ['title', 'subtitle', 'author', 'description', 'cells', 'labels', 'view'])
    if(old[key] !== undefined) scene[key] = old[key];
  old.styles?.forEach((s, i) => { if(scene.styles[i] && s.name) scene.styles[i].name = s.name; });
}
validateScene(scene);

/* indented, but with each list of plain numbers on one line so the file stays readable */
function pretty(value){
  return JSON.stringify(value, null, 1)
    .replace(/\[[\s\d.,eE+-]*\]/g, m => m.replace(/\s+/g, ''))
    .replace(/\[\s*((?:\[[\d.,eE+-]*\],?\s*)+)\]/g, (m, inner) => '[' + inner.replace(/\s+/g, '') + ']');
}

fs.writeFileSync(out, pretty(scene) + '\n', 'utf8');
const s = scene.systems[0];
console.log(`wrote ${out}  (${s.atoms} atoms x ${s.frames} steps, ${scene.styles.length} styles)`);
