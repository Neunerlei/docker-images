#!/usr/bin/env python3
"""Deterministic test backend for the PROXY_<KEY>_COMMAND scenarios.

Supervisor starts this script as program "proxy-<key>" via
`gosu www-data python3 /nl-backend/server.py <port>` — the local backend the
nginx image proxies to in the proxy-command scenarios.

Contract:
  - listens on 127.0.0.1 on the port taken from argv[1];
  - answers EVERY request with HTTP 200, a fixed plain-text body marker and
    the X-Nl-Test-Backend response header the live capture's http section
    records (the probe keeps X-Nl-Test-* headers);
  - writes NOTHING to stdout/stderr — no request logging, no tracebacks:
    the golden logs sections must stay byte-stable. An unhandled error would
    reach the container's stderr, so both the handler and the server's
    handle_error swallow everything silently;
  - runs fine as www-data (uid 33): the port is unprivileged, the script is
    only ever read, nothing is written anywhere.

Deliberately NOT `python3 -m http.server`: that one logs every request with
a timestamp to stderr, which would make the captured logs nondeterministic.
"""

import socketserver
import sys

RESPONSE_BODY = b"nl-test proxy-command backend\n"
RESPONSE_HEAD = (
    "HTTP/1.1 200 OK\r\n"
    "Content-Type: text/plain\r\n"
    "Content-Length: %d\r\n"
    "X-Nl-Test-Backend: proxy-command\r\n"
    "Connection: close\r\n"
    "\r\n" % len(RESPONSE_BODY)
).encode("ascii")


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        # One request per connection: the response says "Connection: close"
        # and nginx (the only client in these scenarios) honors it.
        try:
            self.request.recv(65536)  # request bytes: never parsed, never logged
            self.request.sendall(RESPONSE_HEAD + RESPONSE_BODY)
        except OSError:
            pass  # peer vanished mid-exchange — not worth a stderr word


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def handle_error(self, request, client_address):
        # BaseServer.handle_error prints a traceback to stderr — suppressed,
        # same reason as the OSError guard above.
        pass


def main():
    if len(sys.argv) < 2:
        # Misconfigured scenario data (no port argument): fail silently —
        # a traceback would pollute the container's stderr stream.
        return 2
    server = Server(("127.0.0.1", int(sys.argv[1])), Handler)
    try:
        server.serve_forever()
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
