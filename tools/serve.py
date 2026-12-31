#!/usr/bin/env python3
"""Dev-сервер для app/ с правильными MIME-типами (wasm, webmanifest)."""
import http.server
import mimetypes
import os
import sys

mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("text/javascript", ".mjs")

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app")
os.chdir(os.path.abspath(ROOT))

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    server = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(f"Serving app/ at http://0.0.0.0:{PORT}")
    server.serve_forever()
