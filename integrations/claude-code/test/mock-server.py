# The Python twin of mock-server.mjs, for machines without node. Same protocol: python3 mock-server.py <dir>; port in <dir>/port,
# requests in <dir>/requests.jsonl, behaviour from <dir>/mode (see mock-server.mjs).
import http.server
import json
import sys
import time

DIR = sys.argv[1]


def mode():
    try:
        with open(f"{DIR}/mode", encoding="utf-8") as f:
            return f.read().strip() or "ok"
    except OSError:
        return "ok"


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        length = int(self.headers.get("content-length") or 0)
        body = self.rfile.read(length).decode("utf-8", "replace")
        with open(f"{DIR}/requests.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps({"method": "POST", "url": self.path,
                                "headers": {k.lower(): v for k, v in self.headers.items()},
                                "body": body}) + "\n")
        m = mode()
        if m == "hang":
            time.sleep(30)
            return
        if m == "500":
            return self.send(500, {"ok": False, "reason": "internal_error"})
        if self.path == "/api/mcp":
            if m == "paused":
                return self.send(403, {"jsonrpc": "2.0", "id": 1, "error": {
                    "code": -32003, "message": "This mandate is paused.",
                    "data": {"reason": "mandate_paused"}}})
            if m == "unknown":
                return self.send(401, {"jsonrpc": "2.0", "id": 1, "error": {
                    "code": -32001, "message": "Unknown key", "data": {"reason": "unknown_key"}}})
            return self.send(200, {"jsonrpc": "2.0", "id": 1, "result": {}})
        try:
            event = json.loads(body).get("event")
        except (ValueError, AttributeError):
            event = None
        reply = {"ok": True, "event": event}
        if event == "stop":
            reply.update(remind=m == "remind", task_updated=m == "updated", reminded_before=False)
        return self.send(200, reply)


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
server.daemon_threads = True
with open(f"{DIR}/port", "w", encoding="utf-8") as f:
    f.write(str(server.server_address[1]))
server.serve_forever()
