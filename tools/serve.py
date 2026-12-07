#!/usr/bin/env python3
"""Development server for the site in src/.

    python tools/serve.py                 http://localhost:8000/viewer.html
    python tools/serve.py --https         https://<your-lan-ip>:8443/viewer.html

It serves src/ the way Firebase Hosting does — /v/<id>, /edit/<id> and /new reach
the same pages — and adds the project's data/ folder at /data/, which is what
viewer.html plays when no scene is named. The pages talk to the live Firebase
project, so the gallery is the real one and a save here is a real save.

Why two modes:

* Plain http is fine on this machine — `localhost` counts as a secure origin, so
  WebXR works with a headset tethered to the PC.
* A headset browsing over the network will only offer a VR session on **https**.
  `--https` serves with a self-signed certificate (generated on first use into
  certs/, which is git-ignored). The headset will show a certificate warning:
  Advanced -> Proceed. That is expected and is not the same as an insecure page.
"""
import argparse
import functools
import http.server
import ipaddress
import pathlib
import re
import socket
import ssl
import subprocess
import sys
import urllib.parse

ROOT = pathlib.Path(__file__).resolve().parent.parent
SITE = ROOT / "src"
DATA = ROOT / "data"
CERTS = ROOT / "certs"

# the same rewrites as firebase.json
REWRITES = [(re.compile(r"^/about$"), "/about.html"),
            (re.compile(r"^/library$"), "/library.html"),
            (re.compile(r"^/lab$"), "/lab.html"),
            (re.compile(r"^/manage$"), "/manage.html"),
            (re.compile(r"^/terms$"), "/terms.html"),
            (re.compile(r"^/guide$"), "/guide.html"),
            (re.compile(r"^/new$"), "/edit.html"),
            (re.compile(r"^/v/"), "/viewer.html"),
            (re.compile(r"^/edit/"), "/edit.html")]


def lan_ip() -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    finally:
        s.close()


def ensure_cert(ip: str):
    CERTS.mkdir(exist_ok=True)
    cert, key = CERTS / "cert.pem", CERTS / "key.pem"
    if cert.exists() and key.exists():
        return cert, key
    print(f"generating a self-signed certificate for {ip} …")
    try:
        subprocess.run(
            ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
             "-keyout", str(key), "-out", str(cert), "-days", "825",
             "-subj", f"/CN={ip}",
             "-addext", f"subjectAltName=IP:{ip},IP:127.0.0.1,DNS:localhost"],
            check=True, capture_output=True)
    except (FileNotFoundError, subprocess.CalledProcessError) as e:
        sys.exit("openssl is not available — install it, or copy a cert.pem/key.pem "
                 f"pair into {CERTS}\n{e}")
    return cert, key


class Handler(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        clean = urllib.parse.unquote(path.split("?", 1)[0].split("#", 1)[0])
        if clean.startswith("/data/"):
            target = (DATA / clean[len("/data/"):]).resolve()
            return str(target if target.is_relative_to(DATA) else DATA / "missing")
        for pattern, page in REWRITES:
            if pattern.match(clean):
                return super().translate_path(page)
        return super().translate_path(path)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")  # always serve the current edit
        super().end_headers()


class Server(http.server.ThreadingHTTPServer):
    # A page may ask for dozens of ES modules at once; the default listen
    # queue of 5 makes Windows refuse part of that burst and the page never boots.
    request_queue_size = 256
    daemon_threads = True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--https", action="store_true", help="serve over TLS for headset testing")
    ap.add_argument("--port", type=int, default=None)
    args = ap.parse_args()

    port = args.port or (8443 if args.https else 8000)
    httpd = Server(("0.0.0.0", port), functools.partial(Handler, directory=str(SITE)))

    if args.https:
        ip = lan_ip()
        cert, key = ensure_cert(ip)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, key)
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
        base = f"https://{ip}:{port}"
    else:
        base = f"http://localhost:{port}"

    print(f"serving {SITE}")
    print(f"  viewer     {base}/viewer.html      plays data/scene.json")
    print(f"  gallery    {base}/                 the live hub's scenes")
    print(f"  editor     {base}/new              import a trajectory; saving writes to the live hub (add ?emulator=1 to use local emulators)")
    print(f"  xr probe   {base}/xrtest.html")
    print("Ctrl+C to stop")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")


if __name__ == "__main__":
    main()
