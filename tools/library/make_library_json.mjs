#!/usr/bin/env node
/* Write src/library.json, which the /library page reads, from the build catalog and
   the ids the scenes got on the hub.

       node tools/library/make_library_json.mjs <catalog.json> <ids.json>

   ids.json maps library keys to hub scene ids ({"ubiquitin": "abc123defg", ...}).
   Entries without an id are left out. The two scenes made before the library
   existed are added at the end of their category. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [catalogFile, idsFile] = process.argv.slice(2);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const catalog = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
const ids = JSON.parse(fs.readFileSync(idsFile, 'utf8'));

/* what kind of calculation, what part of it the scene shows, and where the files live */
const EXTRA = {
  'lj-fluid':          { kind: 'Classical MD', source: 'chemfiles', shown: 'All 397 published frames.' },
  'water-box':         { kind: 'Classical MD', source: 'chemfiles', shown: 'All 100 published frames.' },
  'alanine-dipeptide': { kind: 'Classical MD', source: 'mdshare', shown: 'First 40 ns of 250 ns, one frame every 20 ps.' },
  'pentapeptide':      { kind: 'Classical MD', source: 'mdshare', shown: 'The whole 500 ns, one frame every 200 ps.' },
  'aspirin-aimd':      { kind: 'Ab initio MD', source: 'MD17', shown: '1,500 consecutive frames of the published trajectory.' },
  'ubiquitin':         { kind: 'Classical MD', source: 'MDDB', shown: 'The whole 10 ns, one frame every 20 ps; water removed.' },
  'b-dna':             { kind: 'Classical MD', source: 'MDDB', shown: 'Every fifth published frame; solvent and ions removed.' },
  'adk-transition':    { kind: 'Enhanced sampling', source: 'MDAnalysis', shown: 'One closed-to-open transition, 98 frames.' },
  'rbd-ace2':          { kind: 'Classical MD', source: 'MDDB', shown: 'The whole 1 µs, one frame every 4 ns; solvent removed.' },
  'popc-bilayer':      { kind: 'Classical MD', source: 'Zenodo', shown: 'The whole 100 ns, one frame every 340 ps.' },
  'pt111-water':       { kind: 'Ab initio MD', source: 'ElectroFace', shown: 'The whole 8.5 ps, one frame every 6 fs.' },
  'zn001-water':       { kind: 'Ab initio MD', source: 'ElectroFace', shown: 'The whole 27 ps, one frame every 18.5 fs.' },
  'tio2-water':        { kind: 'Machine-learning MD', source: 'ElectroFace', shown: 'The whole 1 ns, one frame every 0.7 ps.' }
};

const EARLIER = [
  { key: 'zn-o2-potentials', category: 'Interfaces and electrochemistry', scene: '8em4pat5mn',
    title: 'O₂ on Zn(001) in water, three potentials', subtitle: 'The scene the hub started from: one interface at −1.5 V, 0 V and +2 V',
    kind: 'Classical MD', method: 'Molecular dynamics of an O₂ molecule on a Zn(001) slab in water at three applied potentials',
    shown: '621 frames, every 7th of the run.', atoms: 1113, frames: 621,
    cite: 'Atomistic Hub group', licence: 'shared by the group', source: 'Atomistic Hub group' },
  { key: 'fe110-water-splitting', category: 'Interfaces and electrochemistry', scene: 'gdaxgc4yze',
    title: 'Water splitting on iron, Fe(110)', subtitle: 'O–H bond breaking, then H₂ formation, side by side',
    kind: 'DFT reaction path', method: 'Nudged-elastic-band minimum-energy paths from DFT (VASP)',
    shown: 'The nine published images per path, with straight-line frames between them.', atoms: 245, frames: 63,
    cite: 'M. Brumovský & D. Tunega, Zenodo', doi: '10.5281/zenodo.17293091', licence: 'CC BY 4.0',
    page: 'https://zenodo.org/records/17293091', source: 'Zenodo' }
];

const out = [];
for (const e of catalog) {
  if (!ids[e.key]) continue;
  const x = EXTRA[e.key] || {};
  out.push({ key: e.key, category: e.category, scene: ids[e.key], title: e.title, subtitle: e.subtitle,
             kind: x.kind || 'Classical MD', method: e.method, shown: x.shown, atoms: e.atoms, frames: e.frames,
             cite: e.cite, doi: e.doi, licence: e.licence, page: e.url, source: x.source || e.cite });
}
for (const e of EARLIER) {
  const at = out.map(o => o.category).lastIndexOf(e.category);
  out.splice(at < 0 ? out.length : at + 1, 0, e);
}
fs.writeFileSync(path.join(root, 'src', 'library.json'), JSON.stringify(out, null, 1) + '\n', 'utf8');
console.log(`wrote src/library.json: ${out.length} entries`);
