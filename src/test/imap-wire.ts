/**
 * What imapflow would actually put on the wire for a query our code hands it.
 *
 * The unit tests mock the `ImapFlow` class, so they only see the query *objects* (`{ source: true }`,
 * `{ readOnly: true }`). Whether those become `BODY.PEEK[]` and `EXAMINE` is imapflow's business,
 * and a future imapflow could change it. These helpers run imapflow's own FETCH and SELECT command
 * builders (`imapflow/lib/commands/*.js`) against a recording connection and its own IMAP compiler,
 * so a test can assert the exact command text without a socket.
 */
// The package exports `./lib/*.js` → `dist/*/*.js` (internal entry points, typed via typesVersions).
import compileImap from "imapflow/lib/handler/imap-compiler.js";
import fetchCommand from "imapflow/lib/commands/fetch.js";
import selectCommand from "imapflow/lib/commands/select.js";

type Attribute = Parameters<typeof compileImap>[0]["attributes"];

const STOP = new Error("recorded");

function recordingConnection(record: (command: string, attributes: Attribute) => void) {
  const states = { NOT_AUTHENTICATED: 1, AUTHENTICATED: 2, SELECTED: 3, LOGOUT: 4 };
  return {
    states,
    state: states.SELECTED,
    capabilities: new Map<string, boolean>(),
    enabled: new Set<string>(),
    mailbox: { path: "INBOX" },
    folders: new Map([["INBOX", { path: "INBOX", delimiter: "/" }]]),
    namespace: { prefix: "", delimiter: "/" },
    log: { debug() {}, info() {}, warn() {}, error() {}, trace() {} },
    createNoMailboxError: () => new Error("no mailbox"),
    async exec(command: string, attributes: Attribute) {
      record(command, attributes);
      throw STOP;
    },
    async run() {
      return [];
    },
  };
}

function wire(command: string, attributes: Attribute): string {
  return compileImap({ tag: "A1", command, attributes }).toString();
}

/** The FETCH line imapflow sends for `query` (UID FETCH when `uid`). */
export async function wireFetch(
  query: Record<string, unknown>,
  range = "42",
  options: Record<string, unknown> = { uid: true },
): Promise<string> {
  let line = "";
  const connection = recordingConnection((command, attributes) => {
    line = wire(command, attributes);
  });
  // A recording stand-in for the ImapFlow connection: only what the builders read.
  await (fetchCommand as unknown as (...args: unknown[]) => Promise<unknown>)(
    connection,
    range,
    query,
    options,
  ).catch((err: unknown) => {
    if (err !== STOP) throw err;
  });
  return line;
}

/** The SELECT/EXAMINE line imapflow sends to open `path` with `options` (e.g. `{ readOnly: true }`). */
export async function wireSelect(
  path: string,
  options: Record<string, unknown> = {},
): Promise<string> {
  let line = "";
  const connection = recordingConnection((command, attributes) => {
    line = wire(command, attributes);
  });
  connection.state = connection.states.AUTHENTICATED;
  await (selectCommand as unknown as (...args: unknown[]) => Promise<unknown>)(
    connection,
    path,
    options,
  ).catch((err: unknown) => {
    if (err !== STOP) throw err;
  });
  return line;
}
