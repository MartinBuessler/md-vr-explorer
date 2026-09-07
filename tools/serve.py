#!/usr/bin/env python3
"""Development server.

    python tools/serve.py                 http://localhost:8000/src/index.html
    python tools/serve.py --https         https://<your-lan-ip>:8443/src/index.html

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
import socket
import ssl
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
CERTS = ROOT / "certs"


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
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")  # always serve the current edit
        super().end_headers()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--https", action="store_true", help="serve over TLS for headset testing")
    ap.add_argument("--port", type=int, default=None)
    args = ap.parse_args()

    port = args.port or (8443 if args.https else 8000)
    httpd = http.server.ThreadingHTTPServer(
        ("0.0.0.0", port), functools.partial(Handler, directory=str(ROOT)))

    if args.https:
        ip = lan_ip()
        cert, key = ensure_cert(ip)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, key)
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
        base = f"https://{ip}:{port}"
    else:
        base = f"http://localhost:{port}"

    print(f"serving {ROOT}")
    print(f"  dev page   {base}/src/index.html")
    print(f"  built page {base}/index.html")
    print(f"  xr probe   {base}/src/xrtest.html")
    print("Ctrl+C to stop")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")


if __name__ == "__main__":
    main()
