# Atomistic Hub

**Share atomistic simulations as scenes to walk through, from the web browser to virtual reality.**

Upload a trajectory from a molecular dynamics, Monte Carlo or DFT simulation, set up the scene in the
browser, and share one link. The link opens an interactive viewer on a desktop or a phone, and a
room-scale scene in a standalone VR headset (Meta Quest 3), with nothing to install on either side.

**The hub:** https://md-vr-hub.web.app · [Library](https://md-vr-hub.web.app/library) ·
[User guide](https://md-vr-hub.web.app/guide) · [About](https://md-vr-hub.web.app/about)

[![Licence: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/licence-PolyForm%20Noncommercial%201.0.0-4b5bb5)](LICENSE.md)

![The viewer on a desktop: an O2 molecule on Zn(001) in water at three applied potentials](docs/img/viewer-desktop.jpg)

## What it does

- **A file becomes a shared scene.** The trajectory is read and checked in the browser of its author;
  only a compact buffer (16-bit positions, about 0.001 Å steps across a 65 Å cell) is uploaded, never
  the raw file. The look of the scene is a small JSON document beside it, edited at will.
- **One link for every device.** Desktop (walk or orbit, perspective or orthographic), phone (one finger
  orbits, a pinch zooms, two fingers pan) and VR headset through WebXR (walk, grab the scene, resize it,
  point at an atom). The editor gives the link and its QR code, for a poster or a slide.
- **Representations that follow the chemistry.** Spheres, ball and stick, sticks, a smooth transparent
  surface (as VMD's QuickSurf) and coordination polyhedra (as in VESTA), with hydrogen bonds as dashed
  lines. Bonds are found again at every stored frame, so a bond that breaks in a reaction disappears.
  Every threshold is a default the author can change per scene.
- **Hundreds of structures at once.** Several files, a folder, a `.zip` or one multi-frame XYZ data set
  are laid out on a labelled grid, e.g. to check the candidates of a machine-learning workflow.
- **Accounts, folders, private and public scenes.** Members are approved by an administrator; a public
  scene is listed in a searchable gallery under CC BY 4.0, with its method, code, topics, elements and DOI.

| On a phone | Representations (style rules) |
|---|---|
| ![The same scene on a phone](docs/img/viewer-phone.jpg) | ![Coordination polyhedra and hydrogen bonds, a transparent water surface, sticks](docs/img/representations.jpg) |

| A grid of structures | The editor |
|---|---|
| ![36 aspirin configurations of MD17 on a grid](docs/img/grid.jpg) | ![The editor with the geometry settings](docs/img/editor.jpg) |

![The gallery of public scenes](docs/img/gallery.jpg)

## File formats

The **file name decides** whenever it names a format; only a generic name (`.in`, `.out`, `.log`, `.txt`,
`.dat`, no extension) lets the first lines decide. Every frame must list the same atoms in the same order.

| Format | Files | Notes |
|---|---|---|
| XYZ | `.xyz`, `.extxyz` | plain or extended (`Lattice`, `Origin`, `Properties`); element symbols, atomic numbers, labels such as `Zn1`, or PDB atom names |
| VASP | `XDATCAR`, `POSCAR`, `CONTCAR`, `*.vasp` | fractional coordinates; changing cells are read |
| LAMMPS | `.lammpstrj`, `.lammpsdump`, `.dump`, `dump.*` | text dumps, styles atom and custom; element column or a type map such as `1=Zn 2=O 3=H` |
| CIF | `.cif`, `.mmcif` | symmetry operations applied to build the whole cell; several blocks or mmCIF models become frames |
| Quantum ESPRESSO | `.pwi`, `.pwo`, or `.in` / `.out` / `.log` by content | pw.x input (every ibrav) and output (every step of relax, vc-relax, md) |
| WIEN2k | `case.struct` | lattice types P, H, R, F, B, C; centred lattices expanded to the conventional cell |

The converted trajectory is capped at 20 MB by default (about 3.3 million atom positions); the cap is a
setting of the hub (`src/js/hub-config.js`) and the administrator can raise it per member. The CIF,
Quantum ESPRESSO and WIEN2k readers agree with ASE within 1e-6 Å on the published test files we tried.
The [user guide](src/guide.html) describes every format and setting in detail.

## Using the hosted hub

1. Open https://md-vr-hub.web.app and sign in (Google, or an email and a password). The first sign-in
   asks to join; an administrator approves it.
2. **New scene**: drop a file. Set colours, representations, labels, the geometry settings and the start
   view in the panel on the right, then **Save**.
3. Share the link or its QR code. Viewing needs no account. Private scenes are unlisted but open to
   whoever has the link; public ones are listed in the gallery under CC BY 4.0.

The authors of a scene (its owner and the members of its folder) can also export it as one HTML file
that opens from a disk or any static web page, e.g. for a kiosk or a talk.

## Running it locally

You need Python 3, and Node 20 or newer for the tests and tools. There is nothing to install.

```bash
python tools/serve.py      # http://localhost:8000
npm test                   # node --test tests/
```

The local pages talk to the Firebase project named in `src/js/firebase-config.js`, so a save from
localhost is a real save. `http://localhost:8000/viewer.html` plays the demo in `data/` without any
account. To try accounts and saving safely, run the Firebase emulators
(`firebase emulators:start --only firestore,auth`, which needs Java) and open
`http://localhost:8000/?emulator=1`. The tests of `firestore.rules` are in `tests/rules/`.

## Running your own hub

The hub runs on Firebase's free plan: Hosting for the static site, Firestore for the scenes,
Authentication for the accounts. Any group can run its own copy:

1. Create a Firebase project with Firestore and Authentication (Google and email/password).
2. Put its web-app settings in `src/js/firebase-config.js`, its id in `.firebaserc`, and your admin
   email in `src/js/firebase-config.js` (`ADMIN_EMAIL`) and `firestore.rules` (`isAdmin`).
3. Edit `src/terms.html` (who hosts, where, whom to write to) and, if needed, `src/js/hub-config.js`
   (the default size cap).
4. `npm install -g firebase-tools`, `firebase login`, then `firebase deploy --only hosting,firestore`.
   Sign in with the admin email and approve your members on `/manage`.

The site is static, so it can also be served by any web server (`deploy/nginx.conf`), with the
server's domain added to *Authentication ▸ Settings ▸ Authorized domains*. `src/js/store.js` is the
only file that reads and writes scenes, so moving the storage elsewhere stays in one place.

A modified hub that is distributed or run as a service must use another name (see *Licence*).

## Layout

```
src/                  the site, served as it is (no build step)
  index.html            gallery            edit.html      editor, at /new and /edit/<id>
  viewer.html           viewer, at /v/<id> library.html   library of published trajectories
  guide.html            user guide         about.html     introduction    manage.html  members and folders
  js/viewer.js          rendering, playback, walk/orbit, VR, atom card, screenshot and video
  js/trajectory.js      a scene's atoms as three.js objects and their motion
  js/reps.js            ball and stick, sticks, hydrogen bonds, polyhedra, surfaces
  js/editor.js          the editing panel
  js/hub-config.js      settings of the hub (size cap)
  js/store.js, login.js, manage.js   storage, accounts and administration (Firebase)
  js/lib/               readers (xyz, xdatcar, lammps, cif, espresso, wien2k), format detection,
                        quantisation, scene format and validation, geometry, single-file export
  js/render2/, lab.html a second-generation renderer in testing, at /lab
firestore.rules       who may read and write what
tests/                unit tests (node --test); tests/rules/ for firestore.rules on the emulator
tools/                serve.py, build.mjs, neb2xyz.py (VASP NEB folder -> XYZ), export_trajectory.py
                      (Blender scene -> hub), tools/library/ (how the library is built)
examples/             files to try: Fe(110) reaction paths (CC BY 4.0), two COD CIFs (public domain)
data/                 the original Zn/O2 demo scene
index.html            the original single-scene demo page, kept for its GitHub Pages link
```

## How it works

- **Storage.** A scene is a JSON document of a few kB plus one position buffer per trajectory. Buffers
  are written once and never changed; everything the editor changes is in the document.
- **Positions** are int16 per axis over the range each axis covers; `lo` and `span` in the scene undo
  the quantisation. The viewer interpolates linearly between stored frames, except for an atom that
  jumps across a periodic boundary, which reappears on the far side.
- **Style rules.** Every atom starts from the defaults of its element; the rules then apply in order,
  a later rule overwriting an earlier one. A highlight is a rule placed last.
- **Drawing.** Atoms with the same look share one instanced mesh, so a scene is a handful of draw calls
  whatever the number of atoms.
- **WebXR needs https** (or localhost). If a headset refuses to enter VR, open `/xrtest.html` on it.

## Licence

Copyright (c) 2026 Martin Buessler and the Atomistic Hub contributors (Applied Interface Physics,
Institute of Applied Physics, TU Wien).

The code is available under the [PolyForm Noncommercial License 1.0.0](LICENSE.md): any noncommercial
use is allowed, including by universities, research institutes and other public or charitable
organisations, whatever their funding; commercial use is not. Note that this is a source-available
licence, not an OSI open-source licence. **The name "Atomistic Hub" and its logo are not licensed**: a
modified version that is distributed or run as a service must use a different name.

Public scenes on the hosted hub are shared under CC BY 4.0 by their authors; the library repeats the
source and licence of each published data set in its description. The libraries loaded at run time keep
their own licences: three.js, fflate and qrcode-generator (MIT) and the Firebase JavaScript SDK
(Apache-2.0).

## Citing

If you use Atomistic Hub, please cite the article (in preparation) and the software, as given in
[`CITATION.cff`](CITATION.cff):

> A. Kretschmer, M. Buessler, A. T. Celebi, J. Pichler, F. Altmann, M. Valtiner, *Atomistic Hub: sharing
> atomistic simulations as scenes to walk through, from the web browser to virtual reality*.
