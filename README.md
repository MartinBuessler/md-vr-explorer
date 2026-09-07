# Zn/O₂ MD Explorer

A WebXR viewer for a molecular dynamics trajectory of an O₂ molecule on a Zn(001)
surface in water, simulated at three applied potentials (−1.5 V, 0 V, +2 V).

**Live:** https://martinbuessler.github.io/md-vr-explorer/

1113 atoms over 621 trajectory steps. Works in any browser with mouse + WASD; on a
Quest 3, press **Enter VR** and walk through the cell at full scale.

## Layout

```
src/index.html    development page — loads the trajectory from data/ by fetch
src/app.js        the viewer: rendering, playback, locomotion  (window.MDVR.boot)
src/style.css     the 2D interface around the canvas
src/xrtest.html   standalone WebXR probe, for when a headset refuses to enter VR
data/meta.json    element radii, colours, materials, labels, dequantisation range
data/positions.bin  int16 atom positions, frames x atoms x xyz
tools/export_trajectory.py   Blender -> data/     (run inside Blender)
tools/build.py    src + data -> ./index.html      (what GitHub Pages serves)
tools/serve.py    development server, http or https
index.html        build output — generated, don't edit by hand
```

The split matters: `src/` stays small and diffable while the published page is one
5.5 MB self-contained file. Editing `index.html` directly loses your work on the
next build.

## Working on it

```bash
python tools/serve.py                       # then open the dev page it prints
```

Edit `src/app.js` or `src/style.css` and reload — no build step while developing.

VS Code tasks (Ctrl+Shift+B, or Terminal ▸ Run Task) wrap all of this: *Serve*,
*Serve HTTPS*, *Build published page*, *Export trajectory from Blender*, and
*Build, then publish*.

## Publishing

```bash
python tools/build.py
git add -A && git commit -m "…" && git push
```

GitHub Pages serves `index.html` from the repository root; the live page updates
about a minute after the push.

## New trajectory data

Open the .blend in Blender and run `tools/export_trajectory.py` from the Scripting
tab, or headless:

```bash
blender Zn_O2_edited_evee.blend --background --python tools/export_trajectory.py
```

`STEP` at the top of that script controls the sampling — 7 gives 621 steps from a
4340-frame trajectory and a 4 MB buffer. Halve it for smoother motion at double the
size. Then rebuild.

The exporter reads atom positions from the evaluated depsgraph, so it works with the
shape-key trajectories the Atomic Blender XYZ importer produces, and picks up each
element's radius and material straight from the scene.

## WebXR needs https — the one thing that will bite you

A headset browser only offers a VR session to a page served over **https**, or from
**localhost**. Everything else loads and renders but leaves the VR button dead:

| How you open it | Renders | Enter VR |
|---|---|---|
| `file:///…` on the headset | yes | **no** |
| `http://192.168.x.x:8000` over Wi-Fi | yes | **no** |
| `http://localhost:8000` (tethered, adb reverse) | yes | yes |
| `python tools/serve.py --https` | yes | yes, after accepting the certificate |
| GitHub Pages | yes | yes |

If a headset refuses, open `src/xrtest.html` there. It walks the handshake step by
step — secure context, WebGL, `makeXRCompatible`, five session configurations, each
reference space — and paints a pulsing blue field when a session actually starts.

## How the viewer works

Atoms are drawn as `InstancedMesh` spheres, one per element group, so the whole
scene is 15 draw calls regardless of atom count. Each frame writes only the
translation part of each instance matrix, interpolating between the two nearest
trajectory steps, which keeps playback smooth at headset framerates.

Positions are quantised to int16 per axis — about 0.5 mm over a 70 m scene, four
times smaller than float32. `meta.json` carries `lo` and `span` to undo it.

Locomotion lives on a `player` group holding the camera and controllers. Snap turns
rotate around the head rather than the rig origin, and grab-the-world uses
controller positions in *player space*, which is what stops the rig from chasing
itself when it moves.

## Controls

| Desktop | | VR | |
|---|---|---|---|
| W A S D | walk | left stick | walk |
| Q / E | down / up | right stick | snap turn, fly |
| drag | look | grip | drag the scene |
| space | play / pause | two grips | resize |
| 1 2 3 | scale presets | A / B | play-pause / scale |
| R | reset view | X / Y | speed / reset |
