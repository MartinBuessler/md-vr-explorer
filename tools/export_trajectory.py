#!/usr/bin/env python3
"""Export a molecular-dynamics trajectory from Blender for the WebXR explorer.

Run it inside Blender — Scripting tab, or headless:

    blender Zn_O2_edited_evee.blend --background --python tools/export_trajectory.py

It writes data/positions.bin and data/meta.json next to the project. Blender is
optional these days: the hub imports an XYZ file directly. Use this when the look
was prepared in Blender and should be carried over.

How the scene is read
---------------------
The Atomic Blender XYZ importer builds one mesh per element whose *vertices* are
the atom positions, with a child "ball" object instanced onto them
(``instance_type == 'VERTS'``). The trajectory lives in shape keys on those
meshes, so the positions are read from the evaluated depsgraph frame by frame —
not from the shape keys directly.

Coordinates are converted from Blender's Z-up to the viewer's Y-up, recentred so
the structure sits on y = 0, then quantised to int16 per axis (about 0.5 mm over
a 70 m scene). meta.json carries the dequantisation range plus each element's
radius and material.
"""
import json
import os
import pathlib
import struct
from array import array

import bpy
from mathutils import Vector

# ---------------------------------------------------------------- settings --
STEP = 7            # sample every Nth frame; raise it to shrink the file
FRAME_START = 0
FRAME_END = 4340    # None -> use the last frame that has trajectory keys
OUT_DIR = None      # None -> <project>/data, assuming this file is in tools/
# -----------------------------------------------------------------------------


def out_dir() -> pathlib.Path:
    if OUT_DIR:
        return pathlib.Path(OUT_DIR)
    try:
        here = pathlib.Path(__file__).resolve().parent
    except NameError:                       # pasted into Blender's text editor
        here = pathlib.Path(bpy.data.filepath).parent / "tools"
    return here.parent / "data"


def collect_groups():
    """Every vertex-instancer mesh, with the material of the sphere it instances."""
    groups = []
    for ob in sorted((o for o in bpy.data.objects
                      if o.type == 'MESH' and o.instance_type == 'VERTS'),
                     key=lambda o: o.name):
        child = next((c for c in bpy.data.objects if c.parent == ob), None)
        if child is None or not child.data.materials:
            print(f"  skipping {ob.name}: no instanced child with a material")
            continue
        mat = child.data.materials[0]
        bsdf = next((n for n in mat.node_tree.nodes
                     if n.bl_idname == 'ShaderNodeBsdfPrincipled'), None)
        if bsdf is None:
            print(f"  skipping {ob.name}: {mat.name} has no Principled BSDF")
            continue
        groups.append({
            'object': ob,
            'name': ob.name,
            'element': ob.name.split('_')[0],
            'count': len(ob.data.vertices),
            'radius': round(max(child.dimensions) / 2.0, 4),
            'color': [round(v, 4) for v in bsdf.inputs['Base Color'].default_value[:3]],
            'metallic': round(bsdf.inputs['Metallic'].default_value, 3),
            'roughness': round(bsdf.inputs['Roughness'].default_value, 3),
        })
    return groups


def main():
    scene = bpy.context.scene
    dest = out_dir()
    dest.mkdir(parents=True, exist_ok=True)

    groups = collect_groups()
    if not groups:
        raise SystemExit("no vertex-instanced element meshes found — is this the right .blend?")
    natoms = sum(g['count'] for g in groups)

    last = FRAME_END
    if last is None:
        last = int(max((k.frame_range[1] for k in bpy.data.actions), default=scene.frame_end))
    frames = list(range(FRAME_START, last + 1, STEP))

    print(f"exporting {natoms} atoms x {len(frames)} steps "
          f"(frames {frames[0]}..{frames[-1]} every {STEP})")

    # ---- pass 1: read world-space positions, Blender Z-up ---------------------
    pos = array('f')
    for n, f in enumerate(frames):
        scene.frame_set(f)
        dg = bpy.context.evaluated_depsgraph_get()
        for g in groups:
            ev = g['object'].evaluated_get(dg)
            mw = ev.matrix_world
            for v in ev.data.vertices:
                co = mw @ v.co
                pos.extend((co.x, co.y, co.z))
        if n % 50 == 0:
            print(f"  frame {f}  ({n}/{len(frames)})")

    # ---- convert to Y-up, recentre, quantise ---------------------------------
    xs = pos[0::3]; ys = pos[1::3]; zs = pos[2::3]
    cx = (min(xs) + max(xs)) / 2
    cy = (min(ys) + max(ys)) / 2
    zmin = min(zs)

    def to_viewer(x, y, z):
        return (x - cx, z - zmin, -(y - cy))

    conv = array('f', [0.0]) * 0
    lo = [float('inf')] * 3
    hi = [float('-inf')] * 3
    for i in range(0, len(pos), 3):
        p = to_viewer(pos[i], pos[i + 1], pos[i + 2])
        conv.extend(p)
        for a in range(3):
            lo[a] = min(lo[a], p[a]); hi[a] = max(hi[a], p[a])
    span = [(hi[a] - lo[a]) or 1.0 for a in range(3)]

    q = array('h')
    for i in range(0, len(conv), 3):
        for a in range(3):
            t = (conv[i + a] - lo[a]) / span[a] * 65534.0 - 32767.0
            q.append(max(-32767, min(32767, int(round(t)))))

    (dest / 'positions.bin').write_bytes(q.tobytes())

    # ---- labels (Blender text objects), same transform ------------------------
    labels = []
    for ob in bpy.data.objects:
        if ob.type == 'FONT':
            t = ob.matrix_world.translation
            p = to_viewer(t.x, t.y, t.z)
            labels.append({'text': ob.data.body,
                           'p': [round(v, 3) for v in p],
                           'size': round(ob.data.size * max(ob.scale), 3)})

    meta = {
        'frames': len(frames), 'atoms': natoms, 'step': STEP,
        'lo': lo, 'span': span,
        'size': [round(hi[a] - lo[a], 2) for a in range(3)],
        'groups': [{k: g[k] for k in
                    ('element', 'count', 'radius', 'color', 'metallic', 'roughness')}
                   for g in groups],
        'labels': labels,
    }
    (dest / 'meta.json').write_text(json.dumps(meta, indent=1), encoding='utf-8')

    print(f"wrote {dest/'positions.bin'} ({len(q)*2/1e6:.2f} MB)")
    print(f"wrote {dest/'meta.json'}")
    print("next: drop both files on the hub's New scene dialog, or")
    print("      node tools/upgrade_scene.mjs   to refresh data/scene.json")


if __name__ == '__main__':
    main()
