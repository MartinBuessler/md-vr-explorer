#!/usr/bin/env python3
"""Build the Atomistic Hub library: published trajectories, converted to XYZ.

Nothing here simulates anything. Every entry is a trajectory someone published under
an open licence; this script only reads it, keeps a window of frames, and writes it
as XYZ with element symbols so the hub can import it.

    pip install MDAnalysis numpy           (format readers only)
    python tools/library/build_library.py <raw folder> <out folder> [keys...] [--download]

<raw folder> holds the source files named as in SOURCES below; --download fetches the
missing ones from each entry's `download` URLs (about 750 MB in all). The script writes
<out>/<key>.xyz for every entry whose files are present, and <out>/catalog.json
with what was done to each.
"""
import json, math, pathlib, sys, zipfile
import numpy as np

MAX_BYTES = 20e6            # the hub's limit for one converted trajectory: frames x atoms x 6 bytes

# ------------------------------------------------------------------ the library
# Every method, citation and number below was checked against the source's own page
# or metadata. `description` is what the scene shows; the hub caps it at 600 characters.
MDP = "https://mdposit.mddbr.eu/api/rest/v1/projects"
CMB = "http://ftp.imp.fu-berlin.de/pub/cmb-data"
EF = "https://dataverse.ai4ec.ac.cn/api/access/datafile"
EF_PAGE = "https://dataverse.ai4ec.ac.cn/dataset.xhtml?persistentId=doi:10.12463/AI4EC/8NPZZC"
EF_DATA = "ElectroFace (Liu et al., Sci. Data 2025)"
MDA_DATA = "https://raw.githubusercontent.com/MDAnalysis/mdanalysis/develop/testsuite/MDAnalysisTests/data"

SOURCES = [
  # ---------------- classic model systems
  dict(key="lj-fluid", category="Classic model systems",
       title="Lennard-Jones fluid", subtitle="The textbook model of a simple liquid",
       method="Classical MD, Lennard-Jones potential",
       description="125 atoms that interact only through a Lennard-Jones potential, the model of a simple "
                   "liquid behind the first MD studies of liquids. The source labels the particles as helium. "
                   "All 397 published frames. Source: chemfiles test data (helium.xyz), CC0.",
       cite="chemfiles test data", url="https://github.com/chemfiles/tests-data", licence="CC0 1.0",
       files=["lj.xyz"], reader="xyz",
       download={"lj.xyz": "https://raw.githubusercontent.com/chemfiles/tests-data/master/xyz/helium.xyz"}),
  dict(key="water-box", category="Classic model systems",
       title="Liquid water", subtitle="99 water molecules in a periodic box",
       method="Classical MD",
       description="Liquid water in a cubic periodic box. A molecule that leaves through one face comes back "
                   "through the opposite one, so a few appear split across the box. All 100 published frames. "
                   "Source: chemfiles test data (water.xyz, written by VMD), CC0.",
       cite="chemfiles test data", url="https://github.com/chemfiles/tests-data", licence="CC0 1.0",
       files=["water.xyz"], reader="xyz",
       download={"water.xyz": "https://raw.githubusercontent.com/chemfiles/tests-data/master/xyz/water.xyz"}),
  dict(key="alanine-dipeptide", category="Classic model systems",
       title="Alanine dipeptide", subtitle="The standard test molecule for conformational change",
       method="Classical MD, AMBER ff99SB-ILDN, 651 TIP3P waters, 300 K, ACEMD",
       description="Alanine dipeptide in explicit water (AMBER ff99SB-ILDN, TIP3P, 300 K); the authors removed "
                   "the water. Shown at full scale, 1 Å to 1 m: the first 40 ns of a 250 ns run, one frame "
                   "every 20 ps. Source: mdshare, Computational Molecular Biology group, FU Berlin, CC BY 4.0. "
                   "Cite: Nüske et al., J. Chem. Phys. 146 (2017); Wehmeyer & Noé, J. Chem. Phys. 148 (2018).",
       cite="F. Nüske et al., J. Chem. Phys. 146 (2017); C. Wehmeyer & F. Noé, J. Chem. Phys. 148 (2018)",
       url="https://markovmodel.github.io/mdshare/ALA2/", licence="CC BY 4.0",
       files=["ala2.pdb", "ala2-0.xtc"], reader="mda", stride=20, max_frames=2000, scale=1.0,
       download={"ala2.pdb": f"{CMB}/alanine-dipeptide-nowater.pdb",
                 "ala2-0.xtc": f"{CMB}/alanine-dipeptide-0-250ns-nowater.xtc"}),
  dict(key="pentapeptide", category="Classic model systems",
       title="Pentapeptide WLALL", subtitle="A short peptide folding and unfolding",
       method="Classical MD, implicit solvent (GBSA), Langevin, 300 K, GROMACS",
       description="The pentapeptide Trp-Leu-Ala-Leu-Leu in implicit solvent (GBSA, Langevin dynamics, 300 K, "
                   "GROMACS). The whole 500 ns run, one frame every 200 ps. Source: mdshare, Computational "
                   "Molecular Biology group, FU Berlin, CC BY 4.0. Cite: Scherer et al., J. Chem. Theory "
                   "Comput. 11, 5525 (2015).",
       cite="M. K. Scherer et al., J. Chem. Theory Comput. 11, 5525 (2015)",
       url="https://markovmodel.github.io/mdshare/pentapeptide/", licence="CC BY 4.0",
       files=["penta.pdb", "penta-00.xtc"], reader="mda", stride=2, max_frames=2501,
       download={"penta.pdb": f"{CMB}/pentapeptide-impl-solv.pdb",
                 "penta-00.xtc": f"{CMB}/pentapeptide-00-500ns-impl-solv.xtc"}),
  dict(key="aspirin-aimd", category="Classic model systems",
       title="Aspirin, ab initio MD", subtitle="Every bond vibrating, from DFT",
       method="Ab initio MD (DFT), MD17 dataset",
       description="Ab initio molecular dynamics of one aspirin molecule in vacuum, from the MD17 dataset: "
                   "every bond stretches and every ring breathes. Shown at full scale, 1 Å to 1 m: 1,500 "
                   "consecutive frames of the published trajectory. Source: sGDML project, CC BY 4.0. "
                   "Cite: Chmiela et al., Sci. Adv. 3, e1603015 (2017).",
       cite="S. Chmiela et al., Sci. Adv. 3, e1603015 (2017)", doi="10.1126/sciadv.1603015",
       url="http://www.sgdml.org/#datasets", licence="CC BY 4.0",
       files=["md17_aspirin.npz"], reader="md17", stride=1, max_frames=1500, scale=1.0,
       download={"md17_aspirin.npz": "http://quantum-machine.org/gdml/data/npz/md17_aspirin.npz"}),

  # ---------------- biomolecules
  dict(key="ubiquitin", category="Biomolecules",
       title="Ubiquitin", subtitle="A small, very stable regulatory protein (PDB 1UBQ)",
       method="Classical MD, AMBER parm99, TIP3P water (removed for display), 300 K, MoDEL database",
       description="Ubiquitin from the MoDEL database: AMBER parm99, TIP3P water at 300 K, water removed for "
                   "display. The whole 10 ns run, one frame every 20 ps. Source: MDDB / MDposit, accession "
                   "MD-A00142, CC BY 4.0. Cite: Meyer et al., Structure (2010), doi:10.1016/j.str.2010.07.013.",
       cite="T. Meyer et al., Structure (2010)", doi="10.1016/j.str.2010.07.013",
       url="https://mdposit.mddbr.eu/#/id/MD-A00142/overview", licence="CC BY 4.0",
       files=["MD-A00142.pdb", "MD-A00142.xtc"], reader="mda", stride=1, max_frames=500,
       download={"MD-A00142.pdb": f"{MDP}/MD-A00142/files/structure.pdb",
                 "MD-A00142.xtc": f"{MDP}/MD-A00142/files/trajectory?format=xtc&frames=1:1000000:2000"}),
  dict(key="b-dna", category="Biomolecules",
       title="B-DNA, the Dickerson dodecamer", subtitle="The classic CGCGAATTCGCG double helix (PDB 1BNA)",
       method="Classical MD (Amber), NAFlex database, solvent and ions removed for display",
       description="The Dickerson–Drew dodecamer d(CGCGAATTCGCG)₂ from the NAFlex database (Amber); "
                   "solvent and ions removed for display. Every fifth frame of the published run, 1,000 in all. "
                   "Source: MDDB / MDposit, accession MD-A0018C, by A. Pérez, CC BY 4.0.",
       cite="NAFlex, via MDDB / MDposit (A. Pérez)", url="https://mdposit.mddbr.eu/#/id/MD-A0018C/overview",
       licence="CC BY 4.0",
       files=["MD-A0018C.pdb", "MD-A0018C.xtc"], reader="mda", stride=1, max_frames=1000,
       download={"MD-A0018C.pdb": f"{MDP}/MD-A0018C/files/structure.pdb",
                 "MD-A0018C.xtc": f"{MDP}/MD-A0018C/files/trajectory?format=xtc&frames=1:5000:5"}),
  dict(key="adk-transition", category="Biomolecules",
       title="Adenylate kinase opening", subtitle="A whole enzyme changing shape, closed to open",
       method="Dynamic importance sampling (DIMS) MD",
       description="E. coli adenylate kinase going from its closed form (PDB 1AKE) to its open form (4AKE), "
                   "sampled with dynamic importance sampling (DIMS). The 98 frames trace one transition; they "
                   "are not evenly spaced in time. Source: MDAnalysis test suite (adk.psf, adk_dims.dcd), "
                   "GPL-2.0-or-later. Cite: Beckstein et al., J. Mol. Biol. 394, 160 (2009).",
       cite="O. Beckstein, E. J. Denning, J. R. Perilla & T. B. Woolf, J. Mol. Biol. 394, 160 (2009)",
       doi="10.1016/j.jmb.2009.09.009",
       url="https://github.com/MDAnalysis/mdanalysis/tree/develop/testsuite/MDAnalysisTests/data",
       licence="GPL-2.0-or-later",
       files=["adk.psf", "adk_dims.dcd"], reader="mda", stride=1, max_frames=None,
       download={"adk.psf": f"{MDA_DATA}/adk.psf", "adk_dims.dcd": f"{MDA_DATA}/adk_dims.dcd"}),
  dict(key="rbd-ace2", category="Biomolecules",
       title="SARS-CoV-2 spike RBD bound to human ACE2", subtitle="The complex behind COVID-19 infection, 12,510 atoms",
       method="Classical MD, CHARMM36m, GROMACS, solvent removed for display",
       description="The receptor-binding domain of the SARS-CoV-2 spike bound to human ACE2 (CHARMM36m, GROMACS); "
                   "solvent removed for display. The whole 1 µs run, one frame every 4 ns. At 12,510 atoms "
                   "this is the largest scene in the library: best on a desktop. Source: MDDB / MDposit, "
                   "MD-A001UX, by S. Temmam, K. Vongphayloth, E. Baquero et al., CC BY 4.0.",
       cite="S. Temmam, K. Vongphayloth, E. Baquero et al., via MDDB / MDposit",
       url="https://mdposit.mddbr.eu/#/id/MD-A001UX/overview", licence="CC BY 4.0",
       files=["MD-A001UX.pdb", "MD-A001UX.xtc"], reader="mda", stride=1, max_frames=250,
       download={"MD-A001UX.pdb": f"{MDP}/MD-A001UX/files/structure.pdb",
                 "MD-A001UX.xtc": f"{MDP}/MD-A001UX/files/trajectory?format=xtc&frames=1:10001:40"}),
  dict(key="popc-bilayer", category="Biomolecules",
       title="POPC lipid bilayer", subtitle="34 phospholipids and their water: a patch of cell membrane",
       method="Classical MD, CHARMM36, TIP3P, 300 K, GROMACS",
       description="A minimal POPC bilayer, 17 lipids per leaflet with 10 waters per lipid (CHARMM36, TIP3P, "
                   "300 K, GROMACS). Lipids crossing the periodic box sideways appear cut at its edge. The whole 100 ns "
                   "run, one frame every 340 ps. Source: Zenodo, M. S. Miettinen, doi:10.5281/zenodo.21401705, "
                   "CC BY 4.0.",
       cite="M. S. Miettinen, Zenodo", doi="10.5281/zenodo.21401705",
       url="https://zenodo.org/records/21401705", licence="CC BY 4.0",
       files=["popc10w.tpr", "popc10w.xtc"], reader="mda", stride=None, max_frames=300,
       recenter=dict(select="resname TIP3 and name OH2", mode="centre"),
       download={"popc10w.tpr": "https://zenodo.org/records/21401705/files/popc10w.tpr?download=1",
                 "popc10w.xtc": "https://zenodo.org/records/21401705/files/popc10w.xtc?download=1"}),

  # ---------------- interfaces
  dict(key="pt111-water", category="Interfaces and electrochemistry",
       title="Pt(111) / water interface", subtitle="Water on the platinum surface of electrocatalysis",
       method="Ab initio MD, CP2K, PBE-D3, 330 K, NVT",
       description="Ab initio MD of water on Pt(111): CP2K, PBE-D3, 330 K. The whole 8.5 ps run, one frame "
                   "every 6 fs. Source: " + EF_DATA + ", CC BY 4.0. Cite: Le, Iannuzzi, Cuesta & Cheng, "
                   "Phys. Rev. Lett. 119, 016801 (2017).",
       cite="J. Le, M. Iannuzzi, A. Cuesta & J. Cheng, Phys. Rev. Lett. 119, 016801 (2017)",
       doi="10.1103/PhysRevLett.119.016801", url=EF_PAGE, licence="CC BY 4.0",
       files=["pt111_water.traj.zip"], reader="electroface", stride=12, max_frames=None,
       recenter=dict(core=["Pt"], mode="bottom"),
       download={"pt111_water.traj.zip": f"{EF}/587"}),
  dict(key="zn001-water", category="Interfaces and electrochemistry",
       title="Zn(001) / water interface", subtitle="Water at a zinc electrode, from first principles",
       method="Ab initio MD, CP2K, PBE-D3, 330 K, NVT",
       description="Ab initio MD of water on Zn(001): CP2K, PBE-D3, 330 K. The whole 27 ps run, one frame "
                   "every 18.5 fs. Source: " + EF_DATA + ", CC BY 4.0. Cite: Li et al., J. Phys. Chem. Lett. "
                   "12, 7299 (2021).",
       cite="X.-Y. Li et al., J. Phys. Chem. Lett. 12, 7299 (2021)", url=EF_PAGE, licence="CC BY 4.0",
       files=["zn001_water.traj.zip"], reader="electroface", stride=37, max_frames=None,
       recenter=dict(core=["Zn"], mode="bottom"),
       download={"zn001_water.traj.zip": f"{EF}/568"}),
  dict(key="tio2-water", category="Interfaces and electrochemistry",
       title="Rutile TiO₂(110) / water interface", subtitle="The classic photocatalyst surface in water",
       method="Machine-learning MD (DeePMD potential trained on DFT), LAMMPS, 330 K, NVT",
       description="Water on rutile TiO₂(110), simulated with a machine-learning potential trained on DFT "
                   "(DeePMD, 330 K). The whole 1 ns run, one frame every 0.7 ps. Source: " + EF_DATA + ", "
                   "CC BY 4.0. Cite: Zhuang, Bi & Cheng, J. Chem. Phys. 157, 164701 (2022).",
       cite="Y.-B. Zhuang, R.-H. Bi & J. Cheng, J. Chem. Phys. 157, 164701 (2022)", url=EF_PAGE,
       licence="CC BY 4.0",
       files=["tio2_110_water.traj.zip"], reader="electroface", stride=7, max_frames=None,
       recenter=dict(core=["Ti"], mode="bottom"),
       download={"tio2_110_water.traj.zip": f"{EF}/553"}),
]

# ------------------------------------------------------------------ readers
MASSES = {"H": 1.008, "C": 12.011, "N": 14.007, "O": 15.999, "Na": 22.990, "Mg": 24.305, "P": 30.974,
          "S": 32.06, "Cl": 35.45, "K": 39.098, "Ca": 40.078, "Ti": 47.867, "Fe": 55.845, "Zn": 65.38,
          "Pt": 195.08, "Au": 196.97, "Ag": 107.87, "Cu": 63.546, "Pd": 106.42}
SYMBOLS = ["H", "He", "Li", "Be", "B", "C", "N", "O", "F", "Ne", "Na", "Mg", "Al", "Si", "P", "S", "Cl", "Ar",
           "K", "Ca", "Sc", "Ti", "V", "Cr", "Mn", "Fe", "Co", "Ni", "Cu", "Zn"]

def elements_of(atoms):
    """element symbols from the topology, falling back on the atom masses"""
    try:
        els = [str(e).strip() for e in atoms.elements]
        if all(e and e[0].isalpha() for e in els):
            return [e[0].upper() + e[1:].lower() for e in els]
    except Exception:
        pass
    names, masses = list(MASSES), np.array(list(MASSES.values()))
    return [names[int(np.argmin(np.abs(masses - m)))] for m in atoms.masses]

def pick(n, stride, max_frames):
    """frame indices, evenly spaced in time: every `stride`-th, or without a stride the
    smallest one that spreads at most `max_frames` over the whole run"""
    if not stride:
        stride = math.ceil(n / max_frames) if max_frames and n > max_frames else 1
    idx = list(range(0, n, stride))
    return idx[:max_frames] if max_frames else idx

def cap(idx, atoms):
    """keep under the hub's size limit by thinning evenly"""
    most = int(MAX_BYTES // (atoms * 6))
    return idx if len(idx) <= most else idx[::math.ceil(len(idx) / most)]

def recenter(frames, mask, box_z, mode):
    """Choose where the periodic box is cut along z, so that a slab or a bilayer is
    drawn in one piece instead of half at the top and half at the bottom. Positions
    only move by whole box lengths, so nothing physical changes.

      'bottom'  mask = the slab's atoms; the slab goes to the bottom, water above it
      'centre'  mask = the water's oxygens; the widest stretch without water (the
                bilayer) goes to the middle of the box, water on both sides

    Returns the z where the box is now cut, or None when it was already right."""
    z = np.sort(frames[0][mask, 2] % box_z[0])
    gaps = np.diff(np.r_[z, z[0] + box_z[0]])             # the last gap wraps through the box edge
    k = int(np.argmax(gaps))
    if mode == "bottom":
        if k == len(z) - 1:
            return None                                    # the slab is already in one piece
        cut = z[k + 1] - 1.0
    else:
        cut = (z[k] + gaps[k] / 2) - box_z[0] / 2         # gap centre to the middle of the box
    for f, L in zip(frames, box_z):
        f[:, 2] = (f[:, 2] - cut) % L
    return round(float(cut % box_z[0]), 2)

def read_mda(raw, e, extract=None):
    import MDAnalysis as mda
    top, traj = (raw / f for f in e["files"]) if extract is None else extract
    u = mda.Universe(str(top), str(traj))
    atoms = u.atoms
    idx = cap(pick(len(u.trajectory), e.get("stride"), e.get("max_frames")), len(atoms))
    frames = np.empty((len(idx), len(atoms), 3), np.float32)
    box_z = []
    topology_box = None
    for k, i in enumerate(idx):
        u.trajectory[i]
        frames[k] = atoms.positions
        dims = u.trajectory.ts.dimensions
        if dims is None:                                   # some trajectories leave the box to the topology
            if topology_box is None:
                topology_box = mda.Universe(str(top)).dimensions
            dims = topology_box
        box_z.append(float(dims[2]) if dims is not None else 0.0)
    symbols = elements_of(atoms)
    info = {"total_frames": len(u.trajectory), "kept": len(idx), "every": idx[1] - idx[0] if len(idx) > 1 else 1}
    r = e.get("recenter")
    if r and all(box_z):
        mask = np.isin(symbols, r["core"]) if "core" in r else np.isin(np.arange(len(atoms)), u.select_atoms(r["select"]).indices)
        info["box_cut_at_z"] = recenter(frames, mask, box_z, r["mode"])
    return symbols, frames, info

def read_electroface(raw, e):
    out = raw / (e["key"] + "_unzipped"); out.mkdir(exist_ok=True)
    with zipfile.ZipFile(raw / e["files"][0]) as z:
        z.extractall(out)
    return read_mda(raw, e, extract=(out / "topology.pdb", out / "md_traj.xtc"))

def read_md17(raw, e):
    d = np.load(raw / e["files"][0])
    z, R = d["z"], d["R"]
    idx = cap(pick(len(R), e.get("stride"), e.get("max_frames")), len(z))
    return [SYMBOLS[int(a) - 1] for a in z], R[idx].astype(np.float32), \
           {"total_frames": len(R), "kept": len(idx), "every": idx[1] - idx[0]}

def read_xyz(raw, e):
    lines = (raw / e["files"][0]).read_text().splitlines()
    n = int(lines[0]); nf = len(lines) // (n + 2)
    sym = [l.split()[0] for l in lines[2:n + 2]]
    frames = np.array([[[float(v) for v in l.split()[1:4]] for l in lines[k * (n + 2) + 2:(k + 1) * (n + 2)]]
                       for k in range(nf)], np.float32)
    return sym, frames, {"total_frames": nf, "kept": nf, "every": 1}

READERS = {"mda": read_mda, "electroface": read_electroface, "md17": read_md17, "xyz": read_xyz}

# ------------------------------------------------------------------ main
def write_xyz(path, symbols, frames, note):
    with open(path, "w", encoding="utf-8") as f:
        for k, p in enumerate(frames):
            f.write(f"{len(symbols)}\n{note}, frame {k}\n")
            f.writelines(f"{s} {x:.3f} {y:.3f} {z:.3f}\n" for s, (x, y, z) in zip(symbols, p))

def main(raw, out, only=None):
    raw, out = pathlib.Path(raw), pathlib.Path(out)
    out.mkdir(parents=True, exist_ok=True)
    catalog_file = out / "catalog.json"
    catalog = {e["key"]: e for e in json.loads(catalog_file.read_text(encoding="utf-8"))} if catalog_file.exists() else {}
    for e in SOURCES:
        assert len(e["description"]) <= 600, f"{e['key']}: description is {len(e['description'])} characters"
        if only and e["key"] not in only:
            continue
        missing = [f for f in e["files"] if not (raw / f).exists()]
        if missing:
            print(f"skip {e['key']}: missing {', '.join(missing)}")
            continue
        symbols, frames, info = READERS[e["reader"]](raw, e)
        write_xyz(out / f"{e['key']}.xyz", symbols, frames, f"{e['title']} | {e['cite']} | {e['licence']}")
        counts = {s: symbols.count(s) for s in dict.fromkeys(symbols)}
        span = frames.reshape(-1, 3).max(axis=0) - frames.reshape(-1, 3).min(axis=0)
        entry = {k: v for k, v in e.items() if k not in ("reader", "files", "stride", "max_frames", "recenter")}
        entry.update(atoms=len(symbols), frames=len(frames), elements=counts, extent=[round(float(v), 1) for v in span],
                     processing=info, mb=round(len(symbols) * len(frames) * 6 / 1e6, 2))
        catalog[e["key"]] = entry
        print(f"{e['key']:18s} {len(symbols):6d} atoms x {len(frames):5d} frames ({entry['mb']} MB), every "
              f"{info['every']} of {info['total_frames']} | {counts}")
    order = [e["key"] for e in SOURCES]
    catalog_file.write_text(json.dumps([catalog[k] for k in order if k in catalog], indent=1, ensure_ascii=False),
                            encoding="utf-8")

def download(raw, only=None):
    """fetch every source file that is not in <raw> yet, from the URLs in SOURCES"""
    import urllib.request
    raw = pathlib.Path(raw); raw.mkdir(parents=True, exist_ok=True)
    for e in SOURCES:
        if only and e["key"] not in only:
            continue
        for name, url in e["download"].items():
            if (raw / name).exists():
                continue
            print(f"downloading {name} for {e['key']} ...", flush=True)
            req = urllib.request.Request(url, headers={"User-Agent": "md-hub-library"})
            with urllib.request.urlopen(req) as r, open(raw / (name + ".part"), "wb") as f:
                while chunk := r.read(1 << 20):
                    f.write(chunk)
            (raw / (name + ".part")).rename(raw / name)

if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if a != "--download"]
    keys = set(args[2:]) or None
    if "--download" in sys.argv:
        download(args[0], keys)
    main(args[0], args[1], keys)
