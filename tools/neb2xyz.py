"""Turn a VASP nudged-elastic-band folder (00, 01, ... each with POSCAR/CONTCAR) into
an XYZ trajectory. No calculation is done: the frames are the published images, with
straight-line in-between frames added so the motion plays at a watchable pace.

    python neb2xyz.py <neb folder> <out.xyz> [in-betweens per step] [hold frames]
"""
import pathlib, sys
import numpy as np

def read_poscar(path):
    lines = pathlib.Path(path).read_text(errors="replace").splitlines()
    scale = float(lines[1])
    cell = np.array([[float(v) for v in lines[i].split()[:3]] for i in (2, 3, 4)]) * scale
    species, counts = lines[5].split(), [int(v) for v in lines[6].split()]
    at = 7
    if lines[at].strip().lower().startswith("s"):          # Selective dynamics
        at += 1
    direct = lines[at].strip().lower().startswith("d")
    n = sum(counts)
    xyz = np.array([[float(v) for v in lines[at + 1 + i].split()[:3]] for i in range(n)])
    frac = xyz if direct else np.linalg.solve(cell.T, (xyz * scale).T).T
    symbols = [s for s, c in zip(species, counts) for _ in range(c)]
    return cell, symbols, frac

def images(folder):
    out = []
    for d in sorted(p for p in pathlib.Path(folder).iterdir() if p.is_dir() and p.name.isdigit()):
        f = d / "CONTCAR" if (d / "CONTCAR").exists() and (d / "CONTCAR").stat().st_size else d / "POSCAR"
        out.append(read_poscar(f))
    return out

def energies(folder):
    f = pathlib.Path(folder).parent / "neb.dat" if not (pathlib.Path(folder) / "neb.dat").exists() else pathlib.Path(folder) / "neb.dat"
    if not f.exists():
        return None
    return [float(l.split()[2]) for l in f.read_text().splitlines() if l.strip()]

def build(folder, between=5, hold=8):
    imgs = images(folder)
    cell, symbols, _ = imgs[0]
    assert all(s == symbols for _, s, _ in imgs), "atom order differs between images"
    frac = [imgs[0][2].copy()]
    for _, _, f in imgs[1:]:                                # no atom may hop across the cell edge between images
        frac.append(frac[-1] + ((f - frac[-1] + 0.5) % 1.0 - 0.5))
    frac = np.array(frac)
    # put the reacting molecule in the middle of the surface patch, and the slab around it
    ads = [i for i, s in enumerate(symbols) if s != "Fe"]
    moved = np.linalg.norm((frac[-1] - frac[0]) @ cell, axis=1)
    centre_on = [i for i in ads if moved[i] > 0.3] or ads
    shift = 0.5 - frac[0][centre_on].mean(axis=0); shift[2] = 0
    first = (frac[0] + shift) % 1.0
    # cut the periodic cell in the widest gap between atom rows, not through a row
    for ax in (0, 1):
        v = np.sort(first[:, ax]); gaps = np.diff(np.r_[v, v[0] + 1.0]); k = int(np.argmax(gaps))
        cut = (v[k] + gaps[k] / 2) % 1.0
        first[:, ax] = (first[:, ax] - cut) % 1.0 + cut - (1.0 if cut > 0.5 else 0.0)
    frac = first + (frac - frac[0])
    pos = frac @ cell
    e = energies(folder)
    frames, notes = [], []
    for k in range(len(pos)):
        tag = f"image {k}" + (f", E = {e[k]:+.3f} eV" if e and len(e) == len(pos) else "")
        reps = hold if k in (0, len(pos) - 1) else 1
        frames += [pos[k]] * reps; notes += [tag] * reps
        if k + 1 < len(pos):
            for j in range(1, between + 1):
                t = j / (between + 1)
                frames.append(pos[k] * (1 - t) + pos[k + 1] * t); notes.append(f"between images {k} and {k + 1}")
    return symbols, np.array(frames), notes, cell, e, moved

if __name__ == "__main__":
    folder, out = sys.argv[1], sys.argv[2]
    between = int(sys.argv[3]) if len(sys.argv) > 3 else 5
    hold = int(sys.argv[4]) if len(sys.argv) > 4 else 8
    symbols, frames, notes, cell, e, moved = build(folder, between, hold)
    with open(out, "w") as f:
        for p, note in zip(frames, notes):
            f.write(f"{len(symbols)}\n{note}\n")
            f.writelines(f"{s} {x:.5f} {y:.5f} {z:.5f}\n" for s, (x, y, z) in zip(symbols, p))
    counts = {s: symbols.count(s) for s in dict.fromkeys(symbols)}
    print(f"{out}: {counts}, {len(frames)} frames, cell {cell[0,0]:.2f} x {cell[1,1]:.2f} x {cell[2,2]:.2f} A")
    if e:
        print(f"  energies along the path (eV): {' '.join(f'{v:+.2f}' for v in e)} | barrier {max(e):.2f}, reaction {e[-1]:+.2f}")
    big = [(i, symbols[i], round(float(moved[i]), 2)) for i in np.argsort(-moved)[:5]]
    print(f"  atoms that move most (index, element, A): {big}")
