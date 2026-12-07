/* What a scene is about, chosen from fixed lists so the gallery's filters stay usable:
   free text alone soon holds "DFT", "dft" and "VASP-DFT" as three different things.
   Ids are stored; labels are shown. Add to a list freely, but never rename an id. */

export const METHODS = [
  ['dft', 'DFT: single point or relaxation'],
  ['aimd', 'Ab initio MD'],
  ['md', 'Classical MD'],
  ['mlmd', 'MD with a machine-learned potential'],
  ['mc', 'Monte Carlo'],
  ['path', 'Reaction path (NEB, string)'],
  ['cg', 'Coarse-grained simulation'],
  ['other', 'Other']
];

export const CODES = [
  ['vasp', 'VASP'], ['cp2k', 'CP2K'], ['qe', 'Quantum ESPRESSO'], ['gpaw', 'GPAW'],
  ['lammps', 'LAMMPS'], ['gromacs', 'GROMACS'], ['amber', 'AMBER'], ['namd', 'NAMD'],
  ['openmm', 'OpenMM'], ['ase', 'ASE'], ['raspa', 'RASPA'], ['other', 'Other']
];

export const TOPICS = [
  ['interface', 'Solid/liquid interface'],
  ['semiconductor', 'Semiconductor'],
  ['metal-surface', 'Metal surface'],
  ['catalysis', 'Catalysis'],
  ['electrochem', 'Electrochemistry'],
  ['battery', 'Battery materials'],
  ['liquid', 'Liquid or solution'],
  ['bulk-solid', 'Bulk solid'],
  ['2d', '2D material'],
  ['cluster', 'Nanoparticle or cluster'],
  ['biomolecule', 'Biomolecule'],
  ['polymer', 'Polymer'],
  ['molecule', 'Molecule in gas phase'],
  ['teaching', 'Teaching example']
];

export const LICENCE = 'CC-BY-4.0';
export const LICENCE_NAME = 'CC BY 4.0';
export const LICENCE_URL = 'https://creativecommons.org/licenses/by/4.0/';

const label = list => id => (list.find(([k]) => k === id) || [id, id])[1];
export const methodName = label(METHODS);
export const codeName = label(CODES);
export const topicName = label(TOPICS);

/* {method, code, topics, tags, doi} with anything unknown or malformed dropped */
export function cleanKeywords(k = {}){
  const ids = list => new Set(list.map(([id]) => id));
  const one = (v, list) => ids(list).has(v) ? v : '';
  const tags = (Array.isArray(k.tags) ? k.tags : String(k.tags || '').split(','))
    .map(t => String(t).trim().toLowerCase().slice(0, 40)).filter(Boolean);
  return {
    method: one(k.method, METHODS),
    code: one(k.code, CODES),
    topics: [...new Set((k.topics || []).filter(t => ids(TOPICS).has(t)))],
    tags: [...new Set(tags)].slice(0, 12),
    doi: String(k.doi || '').trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').slice(0, 120)
  };
}

/* every word a gallery search should find this scene by */
export function searchText(entry){
  const k = entry.keywords || {};
  return [entry.title, entry.author, entry.ownerName, entry.folderName, entry.description,
          methodName(k.method), codeName(k.code), ...(k.topics || []).map(topicName), ...(k.tags || []),
          ...(entry.elements || []), k.doi].filter(Boolean).join(' ').toLowerCase();
}
