#!/usr/bin/env python3
"""Dev-сервер для app/: gzip-сжатие, кэш-заголовки, правильные MIME-типы (wasm, webmanifest)."""
import gzip
import http.server
import mimetypes
import os
import sys

mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("text/javascript", ".js")

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app"))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000

COMPRESSIBLE = (
    "text/",
    "application/javascript",
    "application/wasm",
    "application/manifest+json",
    "image/svg+xml",
)


class Handler(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def __init__(self, *args, **kwargs):
        kwargs.setdefault("directory", ROOT)
        super().__init__(*args, **kwargs)

    def do_GET(self):
        self._handle(send_body=True)

    def do_HEAD(self):
        self._handle(send_body=False)

    def _handle(self, send_body):
        fs_path = self.translate_path(self.path.split("?", 1)[0].split("#", 1)[0])
        if os.path.isdir(fs_path):
            fs_path = os.path.join(fs_path, "index.html")
        if not os.path.isfile(fs_path):
            self.send_error(404, "File not found")
            return

        ctype = mimetypes.guess_type(fs_path)[0] or "application/octet-stream"
        with open(fs_path, "rb") as f:
            data = f.read()

        accept = self.headers.get("Accept-Encoding", "").lower()
        gzip_ok = "gzip" in accept and any(ctype.startswith(p) or ctype == p for p in COMPRESSIBLE)
        payload = gzip.compress(data, 6) if gzip_ok else data

        rel = os.path.relpath(fs_path, ROOT).replace(os.sep, "/")
        cache = "public, max-age=3600" if rel.startswith(("lib/", "icons/")) else "no-store"

        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", cache)
        self.send_header("Vary", "Accept-Encoding")
        if gzip_ok:
            self.send_header("Content-Encoding", "gzip")
        self.end_headers()
        if send_body:
            self.wfile.write(payload)


if __name__ == "__main__":
    server = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(f"Serving app/ at http://0.0.0.0:{PORT} (gzip on, HTTP/1.1 keep-alive)")
    server.serve_forever()
