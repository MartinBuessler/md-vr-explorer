/* Getting a trajectory into the editor: an XYZ, XDATCAR / POSCAR, LAMMPS dump, CIF,
   Quantum ESPRESSO (pw.x input or output) or WIEN2k struct file, or the
   meta.json + positions.bin pair that tools/export_trajectory.py writes from a Blender scene. */
import { upgradeV1, validateScene, checkBuffers } from './lib/scene.js';
import { detectFormat } from './lib/formats.js';

/* 'xyz', 'xdatcar', 'lammps', 'cif', 'espresso-in', 'espresso-out' or 'wien2k': from the
   name when it names a format, else from the first few kB (see lib/formats.js) */
export async function sniffFormat(file){
  return detectFormat(file.name, await file.slice(0, 4096).text());
}

/* A converter worker that stays up for many files, one at a time; convert() resolves to
   {format, atoms, frames, totalFrames, symbols, cell, warnings, lo, span, data}. */
export function createConverter(){
  let worker = null;
  const start = () => { worker = new Worker(new URL('./convert.worker.js', import.meta.url), { type: 'module' }); };
  return {
    convert(file, opts, onProgress){
      if(!worker) start();
      return new Promise((resolve, reject) => {
        worker.onmessage = e => {
          const m = e.data;
          if(m.type === 'progress'){ if(onProgress) onProgress(m.fraction); return; }
          if(m.type === 'done') resolve(m.result);
          else reject(new Error(m.message));
        };
        /* a worker that failed to load is of no further use: the next file starts a new one */
        worker.onerror = e => { e.preventDefault(); worker.terminate(); worker = null; reject(new Error(e.message || 'the converter failed to start')); };
        worker.postMessage({ file, opts });
      });
    },
    close(){ if(worker) worker.terminate(); worker = null; }
  };
}

export async function convertTrajectory(file, opts, onProgress){
  const c = createConverter();
  try{ return await c.convert(file, opts, onProgress); }
  finally{ c.close(); }
}

const isJson = f => /\.json$/i.test(f.name), isBin = f => /\.bin$/i.test(f.name);

/* a prepared scene: one .json (the exporter's meta.json, or a scene.json) plus its buffers */
export function isSceneFiles(files){
  return files.filter(isJson).length === 1 && files.some(isBin) && files.every(f => isJson(f) || isBin(f));
}

/* resolves to {scene, buffers}, the buffers renamed to what the hub stores */
export async function readSceneFiles(files){
  const bins = files.filter(isBin);
  let scene;
  try{ scene = JSON.parse(await files.find(isJson).text()); }
  catch{ throw new Error('The .json file could not be read.'); }
  if(scene.version === undefined && scene.groups) scene = upgradeV1(scene, bins[0].name);
  validateScene(scene);
  const buffers = {}, renamed = new Map();
  for(const sys of scene.systems){
    if(!renamed.has(sys.file)){
      const file = bins.find(f => f.name === sys.file) || (bins.length === 1 && scene.systems.length === 1 ? bins[0] : null);
      if(!file) throw new Error(`The scene needs ${sys.file}; add it to the selection.`);
      const bytes = await file.arrayBuffer();
      if(bytes.byteLength % 2) throw new Error(`${file.name} is not a position buffer.`);
      renamed.set(sys.file, `traj-${sys.id}.bin`);
      buffers[`traj-${sys.id}.bin`] = new Int16Array(bytes);
    }
    sys.file = renamed.get(sys.file);
  }
  checkBuffers(scene, buffers);
  return { scene, buffers };
}
