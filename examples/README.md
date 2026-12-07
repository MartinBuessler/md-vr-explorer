# Example trajectories

Ready to drop on the hub's New scene dialog.

## Water splitting on Fe(110)

- `fe110_h2o_dissociation.xyz`: H₂O → OH + H on Fe(110). 123 atoms, 63 frames.
  Barrier 0.60 eV, reaction energy −1.24 eV.
- `fe110_h2_recombination.xyz`: 2 H → H₂ on Fe(110). 122 atoms, 63 frames.
  Uphill by 1.59 eV.

Both are DFT minimum-energy paths (nudged elastic band, VASP), not molecular
dynamics. Each has the nine published images, with five straight-line frames added
between consecutive images and the end points held for eight frames, so the motion
plays at a watchable pace. The comment line of every frame says which image it is
and its energy relative to the first.

Source: M. Brumovský and D. Tunega, dataset for "Mechanism of Increased Retention of
Atomic Hydrogen on Moderately Sulfidated Zero-Valent Iron Surfaces",
Zenodo, https://doi.org/10.5281/zenodo.17293091, licensed CC BY 4.0. Article:
https://doi.org/10.1021/acs.langmuir.5c04136. The files here were converted from the
`Fe_110/H2O_dissoc_barrier` and `Fe_110/H2_recombination` folders of that dataset with
`tools/neb2xyz.py`; the periodic cell was shifted so the reacting molecule sits in
the middle of the surface patch.

On the hub: https://md-vr-hub.web.app/v/gdaxgc4yze

## Crystal structures (CIF)

- `cod_1000041_NaCl.cif`: rock salt, space group Fm-3m. The file lists two atoms and
  192 symmetry operations; read, it fills the cubic cell with 8 atoms.
  S. C. Abrahams and J. L. Bernstein, Acta Crystallographica 18, 926–932 (1965),
  https://doi.org/10.1107/S0365110X65002244. COD entry 1000041.
- `cod_1000061_bayerite.cif`: bayerite, Al(OH)₃, monoclinic P 1 21/a 1, with its
  hydrogen atoms: 7 sites, 28 atoms in the cell.
  R. Rothbauer, F. Zigan and H. O'Daniel, Zeitschrift für Kristallographie 125,
  317–331 (1967). COD entry 1000061.

Source: the Crystallography Open Database, https://www.crystallography.net/ (files
fetched unchanged from its mirror at qiserver.ugr.es). COD data are in the public domain.
