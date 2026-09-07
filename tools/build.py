#!/usr/bin/env python3
"""Build the publishable page.

Takes src/index.html, src/style.css, src/app.js and data/*, and writes a single
self-contained index.html at the project root — the file GitHub Pages serves.
Everything is inlined (CSS, JS, trajectory as base64) so the page works from any
origin with no fetches of its own; three.js still comes from the CDN.

    python tools/build.py            # -> ./index.html
    python tools/build.py --out docs # -> ./docs/index.html
"""
import argparse
import base64
import json
import pathlib
import re
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def build(out_dir: pathlib.Path) -> pathlib.Path:
    src = ROOT / "src"
    css = (src / "style.css").read_text(encoding="utf-8")
    app = (src / "app.js").read_text(encoding="utf-8")
    dev = (src / "index.html").read_text(encoding="utf-8")

    meta = json.loads((ROOT / "data" / "meta.json").read_text(encoding="utf-8"))
    raw = (ROOT / "data" / "positions.bin").read_bytes()

    expected = meta["frames"] * meta["atoms"] * 3 * 2
    if len(raw) != expected:
        sys.exit(f"positions.bin is {len(raw)} bytes, meta.json implies {expected} — "
                 "re-run tools/export_trajectory.py in Blender")

    b64 = base64.b64encode(raw).decode("ascii")

    # take the document shell from the dev page, then swap the parts that differ
    html = dev
    html = html.replace('<title>Zn/O₂ MD Explorer — dev</title>',
                        '<title>Zn/O₂ MD Explorer</title>')
    html = html.replace('<link rel="stylesheet" href="style.css">',
                        f"<style>\n{css}\n</style>")
    html = html.replace('<script src="app.js"></script>',
                        f"<script>\n{app}\n</script>")

    # replace the fetch bootstrap with inlined data
    boot = re.search(r"<script>\n/\* dev mode.*?</script>", html, re.S)
    if not boot:
        sys.exit("could not find the dev bootstrap block in src/index.html")
    inline = (
        f'<script id="hdr" type="application/json">{json.dumps(meta)}</script>\n'
        f'<script id="pos" type="text/plain">{b64}</script>\n'
        "<script>\n"
        "(function(){\n"
        "  const H = JSON.parse(document.getElementById('hdr').textContent);\n"
        "  const s = document.getElementById('pos').textContent.trim();\n"
        "  const bin = atob(s);\n"
        "  const bytes = new Uint8Array(bin.length);\n"
        "  for(let i=0;i<bin.length;i++) bytes[i]=bin.charCodeAt(i);\n"
        "  window.MDVR.boot(H, new Int16Array(bytes.buffer));\n"
        "})();\n"
        "</script>"
    )
    html = html[:boot.start()] + inline + html[boot.end():]

    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / "index.html"
    out.write_text(html, encoding="utf-8")

    probe = ROOT / "src" / "xrtest.html"
    if probe.exists():
        shutil.copy(probe, out_dir / "xrtest.html")

    mb = out.stat().st_size / 1e6
    print(f"built {out}  ({mb:.2f} MB, {meta['atoms']} atoms x {meta['frames']} steps)")
    if mb > 90:
        print("warning: over 90 MB — GitHub refuses files above 100 MB. "
              "Raise STEP in tools/export_trajectory.py.")
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=".", help="output directory (default: project root)")
    build((ROOT / ap.parse_args().out).resolve())
