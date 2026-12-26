// A stand-in for Torrelume in the Claude Code pack's shell tests (run.sh, beside this file).
//
//   node mock-server.mjs <dir>
//
// Listens on 127.0.0.1 (random port, written to <dir>/port), appends every request to
// <dir>/requests.jsonl ({method, url, headers, body}) and answers by <dir>/mode, read per request:
//
//   ok        200 {ok:true, event}                       (stop: remind false)
//   remind    200, stop answers remind: true
//   updated   200, stop answers task_updated: true
//   500       500
//   hang      never answers (the client must time out)
//   paused    /api/mcp → 403 reason mandate_paused       (ci-gate)
//   unknown   /api/mcp → 401 reason unknown_key           (ci-gate)
//
// Test fixtures only: the keys it sees are generated per run and the directory is deleted after.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: node mock-server.mjs <dir>");
  process.exit(2);
}

function mode() {
  try {
    return readFileSync(`${dir}/mode`, "utf8").trim() || "ok";
  } catch {
    return "ok";
  }
}

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const server = createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    appendFileSync(
      `${dir}/requests.jsonl`,
      `${JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body })}\n`,
    );
    const m = mode();
    if (m === "hang") return;
    if (m === "500") return send(res, 500, { ok: false, reason: "internal_error" });

    if (req.url === "/api/mcp") {
      if (m === "paused") {
        return send(res, 403, {
          jsonrpc: "2.0",
          id: 1,
          error: {
            code: -32003,
            message: "This mandate is paused.",
            data: { reason: "mandate_paused" },
          },
        });
      }
      if (m === "unknown") {
        return send(res, 401, {
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32001, message: "Unknown key", data: { reason: "unknown_key" } },
        });
      }
      return send(res, 200, { jsonrpc: "2.0", id: 1, result: {} });
    }

    let event = null;
    try {
      event = JSON.parse(body).event ?? null;
    } catch {
      /* not JSON: answered as ok, the test checks the body itself */
    }
    const reply = { ok: true, event };
    if (event === "stop") {
      reply.remind = m === "remind";
      reply.task_updated = m === "updated";
      reply.reminded_before = false;
    }
    return send(res, 200, reply);
  });
});

server.listen(0, "127.0.0.1", () => {
  writeFileSync(`${dir}/port`, String(server.address().port));
});
