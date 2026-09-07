# Zn/O₂ MD Explorer

A WebXR viewer for a molecular dynamics trajectory of an O₂ molecule on a Zn(001)
surface in water, simulated at three applied potentials (−1.5 V, 0 V, +2 V).

**Open it here:** https://martinbuessler.github.io/md-vr-explorer/

- 1113 atoms, 621 trajectory steps, embedded in the page (no server needed)
- Runs in any browser with mouse + WASD
- On a Quest 3, press **Enter VR** to walk through the simulation at full scale

## Controls in VR

| Input | Action |
|---|---|
| Left stick | walk |
| Right stick | snap turn / fly up and down |
| Grip | drag the scene past you |
| Both grips | resize, bench-top to life-size |
| A / B | play-pause / scale preset |
| X / Y | playback speed / reset view |

A control panel with the step counter sits on your left wrist.

## Files

- `index.html` — the explorer, self-contained
- `xrtest.html` — a small WebXR probe, useful if a headset refuses to enter VR

Atom positions were exported from Blender (shape-key trajectory), quantised to
16-bit with 0.5 mm precision, and are rendered as instanced spheres.
