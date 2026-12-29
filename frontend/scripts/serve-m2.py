"""Offline static + vision gateway, loopback-only unless M2_GATEWAY_LAN=1.

No vision imports or hardware ownership. Run from the project root:
python3 -B frontend/scripts/serve-m2.py
"""

import argparse
from functools import partial
import http.client
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from urllib.parse import urlsplit


class Gateway(SimpleHTTPRequestHandler):
    api_port = 8765

    def setup(self):
        super().setup()
        self.connection.settimeout(12)

    def log_message(self, *_):
        pass

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Security-Policy', "default-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'")
        super().end_headers()

    def reply(self, status, message):
        body = json.dumps({'error': message}).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def local_request(self):
        hosts = self.headers.get_all('Host', [])
        origins = self.headers.get_all('Origin', [])
        address = self.connection.getsockname()[0]
        port = self.server.server_port
        allowed = {f'{address}:{port}'}
        if address == '127.0.0.1':
            allowed.add(f'localhost:{port}')
        return len(hosts) == 1 and hosts[0] in allowed and (
            not origins or origins == [f'http://{hosts[0]}'])

    def proxy(self):
        if not self.local_request():
            self.reply(403, 'Same-origin requests to the gateway address only')
            return
        connection = http.client.HTTPConnection('127.0.0.1', self.api_port, timeout=11)
        try:
            body = None
            if self.command == 'POST':
                try:
                    length = int(self.headers.get('Content-Length', '0'))
                except ValueError:
                    self.reply(400, 'Invalid Content-Length')
                    return
                if self.headers.get('Transfer-Encoding') or not 0 < length <= 8192:
                    self.reply(400, 'Expected a small JSON body')
                    return
                body = self.rfile.read(length)
                if len(body) != length:
                    self.reply(400, 'Incomplete request body')
                    return
            # Preserve the backend's strict local policy, rather than weakening it.
            headers = {'Host': f'127.0.0.1:{self.api_port}'}
            if self.headers.get('Origin') is not None:
                headers['Origin'] = f'http://127.0.0.1:{self.api_port}'
            if self.headers.get('Content-Type') is not None:
                headers['Content-Type'] = self.headers['Content-Type']
            connection.request(self.command, self.path, body, headers)
            response = connection.getresponse()
            content = response.read()
            self.send_response(response.status)
            self.send_header('Content-Type', response.getheader('Content-Type', 'application/json'))
            self.send_header('Content-Length', str(len(content)))
            self.end_headers()
            self.wfile.write(content)
        except (OSError, http.client.HTTPException):
            self.reply(503, 'Vision backend unavailable')
        finally:
            connection.close()

    def do_GET(self):
        if not self.local_request():
            self.reply(403, 'Same-origin requests to the gateway address only')
        elif urlsplit(self.path).path.startswith('/api/'):
            self.proxy()
        else:
            super().do_GET()

    def do_HEAD(self):
        if not self.local_request():
            self.reply(403, 'Same-origin requests to the gateway address only')
        else:
            super().do_HEAD()

    def do_POST(self):
        if urlsplit(self.path).path.startswith('/api/'):
            self.proxy()
        else:
            self.reply(405, 'Method not allowed')

    def send_head(self):
        # No directory listings or symlink traversal outside the build root.
        resolved = Path(self.translate_path(urlsplit(self.path).path)).resolve()
        root = Path(self.directory).resolve()
        if resolved.is_dir():
            resolved = (resolved / 'index.html').resolve()
        if not resolved.is_relative_to(root):
            self.send_error(404)
            return None
        if not resolved.is_file():
            self.send_error(404)
            return None
        return super().send_head()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8080)
    parser.add_argument('--api-port', type=int, default=8765)
    parser.add_argument('--directory', type=Path, default=Path(__file__).resolve().parents[1] / 'dist')
    args = parser.parse_args(argv)
    if not all(1 <= port <= 65535 for port in (args.port, args.api_port)) or args.port == args.api_port:
        parser.error('Use different valid frontend/backend ports')
    directory = args.directory.resolve()
    if not (directory / 'index.html').is_file():
        parser.error('Build the frontend first; index.html is missing')
    handler = type('ConfiguredGateway', (Gateway,), {'api_port': args.api_port})
    bind = '0.0.0.0' if os.environ.get('M2_GATEWAY_LAN') == '1' else '127.0.0.1'
    with ThreadingHTTPServer((bind, args.port), partial(handler, directory=str(directory))) as server:
        print(f'Blockly + vision: listening on {bind}:{args.port} (API → 127.0.0.1:{args.api_port})', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()