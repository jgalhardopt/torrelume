#!/usr/bin/env node
/**
 * Sets up an install, from an empty database to a sign-in link:
 *
 *   npm run setup -- cloud      a project on supabase.com, the app on this machine or a server
 *   npm run setup -- local      the Supabase CLI's local stack (needs Docker), for development
 *   npm run setup -- compose    everything in Docker on this machine (docker-compose.yml)
 *
 * It can run again at any time: values that exist are kept, steps that are done are skipped. After an
 * upgrade it applies the new migrations. `--dry-run` says what it would do and changes nothing.
 *
 * Nothing to install: Node 22, and `npx supabase` for the migrations of the first two targets.
 * docs/self-hosting.md explains every step by hand.
 */
import { spawnSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SUPABASE_CLI = "supabase@2.121.0";
const MONITOR_PATH = "/api/jarvis/monitor";
const BUCKETS = ["mail-outbox", "project-covers", "task-media"];
/** The reserved slugs: the app finds the owner and the assistant by them. */
const OWNER_SLUG = "owner";
const ASSISTANT_SLUG = "atlas";

const HELP = `Usage: npm run setup -- <cloud|local|compose> [options]

  --email <address>   the admin's address (ADMIN_EMAIL)
  --url <address>     where the app will be opened, e.g. https://app.example.com (NEXT_PUBLIC_SITE_URL)
  --https             compose: get a certificate for --url here (ports 80 and 443 must reach this machine)
  --no-start          compose: write the settings, do not start Docker
  --dry-run           say what would happen, change nothing
  --yes               ask nothing; stop when a value is missing
  --help

docs/self-hosting.md has the details.`;

/** A problem the operator can fix: printed without a stack trace. */
export class SetupError extends Error {}

const say = (text = "") => console.log(text);
const done = (text) => say(`  ok    ${text}`);
const plan = (text) => say(`  would ${text}`);
const warn = (text) => say(`  !     ${text}`);

/* ------------------------------------------------------------------ the settings file */

const ASSIGNMENT = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

/** The value part of a line: quotes and a trailing comment removed. */
function parseValue(raw) {
  const text = raw.trim();
  const quoted = /^(["'`])([\s\S]*?)\1/.exec(text);
  if (quoted) return quoted[2] ?? "";
  return text.replace(/(^|\s)#.*$/, "").trim();
}

/** @param {string} text */
export function parseEnv(text) {
  /** @type {Record<string, string>} */
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const match = ASSIGNMENT.exec(line);
    if (match) values[match[1]] = parseValue(match[2]);
  }
  return values;
}

/** Quoted when the value needs it. Next.js, Docker Compose and `parseEnv` read it alike. */
function formatValue(name, value) {
  if (/[\r\n]/.test(value)) throw new SetupError(`${name}: a value must be one line.`);
  if (/^[A-Za-z0-9_@%+=:,./-]*$/.test(value)) return value;
  if (!value.includes("'")) return `'${value}'`;
  throw new SetupError(`${name}: please choose a value without an apostrophe.`);
}

/**
 * Adds values to the text of a settings file. A name that has a value keeps it; an empty line
 * (`NAME=`) is filled in where it stands; anything else is added at the end.
 */
export function mergeEnv(text, additions) {
  const current = parseEnv(text);
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  const added = [];
  for (const [name, value] of Object.entries(additions)) {
    if (value === undefined || value === "" || (current[name] ?? "") !== "") continue;
    const at = lines.findLastIndex((line) => ASSIGNMENT.exec(line)?.[1] === name);
    const line = `${name}=${formatValue(name, value)}`;
    if (at >= 0) lines[at] = line;
    else lines.push(line);
    added.push(name);
  }
  return { text: lines.length === 0 ? "" : `${lines.join("\n")}\n`, added };
}

/* ------------------------------------------------------------------------------ keys */

const hex = (bytes) => randomBytes(bytes).toString("hex");
const base64url = (value) => Buffer.from(value).toString("base64url");

/** A Supabase API key of a self-hosted stack: a long-lived HS256 token that names a role. */
export function apiKey(role, secret, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const head = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64url(
    JSON.stringify({ role, iss: "supabase", iat, exp: iat + 10 * 365 * 86_400 }),
  );
  const signature = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${signature}`;
}

const appSecrets = () => ({
  SUPABASE_WEBHOOK_SECRET: hex(32),
  CRON_SECRET: hex(32),
  SHARE_TOKEN_PEPPER: hex(32),
});

/**
 * What only the Docker stack needs. The two API keys have to match JWT_SECRET.
 * @param {Record<string, string | undefined>} current
 * @returns {Record<string, string>}
 */
export function stackSecrets(current) {
  const has = (name) => (current[name] ?? "") !== "";
  const keys = ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SERVICE_ROLE_KEY"];
  if (!has("JWT_SECRET") && keys.some(has)) {
    throw new SetupError(
      `${keys.join(" and ")} are set but JWT_SECRET is not. The Docker stack makes all three together: empty the first two, or use the cloud target.`,
    );
  }
  const jwtSecret = has("JWT_SECRET") ? current.JWT_SECRET : hex(32);
  return {
    JWT_SECRET: jwtSecret,
    [keys[0]]: apiKey("anon", jwtSecret),
    [keys[1]]: apiKey("service_role", jwtSecret),
    POSTGRES_PASSWORD: hex(24),
    SECRET_KEY_BASE: hex(32),
    REALTIME_DB_ENC_KEY: hex(8), // exactly 16 characters
  };
}

/* ------------------------------------------------------------------------- questions */

const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

export function siteAddress(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new SetupError(`"${value}" is not an address. Example: https://app.example.com`);
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username !== "") {
    throw new SetupError(`"${value}": use a plain http:// or https:// address.`);
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new SetupError(`"${value}": the app needs a host of its own, without a path.`);
  }
  return url.origin;
}

function checkEmail(value) {
  if (!EMAIL.test(value)) throw new SetupError(`"${value}" is not an email address.`);
  return value.toLowerCase();
}

const checkKey = (value) => {
  if (value.length < 20) throw new SetupError("That key is too short. Copy it whole.");
  return value;
};

const checkDatabaseUrl = (value) => {
  if (!/^postgres(ql)?:\/\//.test(value) || !URL.canParse(value)) {
    throw new SetupError(
      "The database address starts with postgresql:// (Connect > Session pooler).",
    );
  }
  if (decodeURIComponent(new URL(value).password) === "") {
    throw new SetupError("The database address has no password in it.");
  }
  return value;
};

/** Asks on the terminal. `secret` values are not echoed. */
async function ask(question, { fallback, secret, check, options }) {
  if (options.yes || !process.stdin.isTTY) {
    if (fallback !== undefined) return check(fallback);
    throw new SetupError(
      `Missing: ${question}. Set it in the settings file, or run without --yes.`,
    );
  }
  for (;;) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const prompt = `  ${question}${fallback === undefined ? "" : ` [${fallback}]`}: `;
    if (secret) {
      process.stdout.write(prompt);
      rl._writeToOutput = () => undefined;
    }
    const answer = (await rl.question(secret ? "" : prompt)).trim();
    rl.close();
    if (secret) say();
    try {
      return check(answer === "" ? (fallback ?? "") : answer);
    } catch (error) {
      warn(error.message);
    }
  }
}

/* -------------------------------------------------------------------- the Supabase API */

/** Every call goes to the project's own address, with the service-role key. */
export function supabase(url, key, { fetcher = fetch, sleep = pause } = {}) {
  const base = url.replace(/\/+$/, "");
  async function call(method, where, { body, headers = {}, quiet = [] } = {}) {
    let last;
    for (let attempt = 0; attempt < 15; attempt += 1) {
      if (attempt > 0) await sleep(2000);
      let response;
      try {
        response = await fetcher(`${base}${where}`, {
          method,
          headers: {
            apikey: key,
            authorization: `Bearer ${key}`,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
            ...headers,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (error) {
        last = `${base} did not answer (${error.cause?.code ?? error.name})`;
        continue;
      }
      const text = await response.text();
      let data = null;
      try {
        data = text === "" ? null : JSON.parse(text);
      } catch {
        data = null;
      }
      if (response.ok || quiet.includes(response.status)) return { status: response.status, data };
      const reason = data?.msg ?? data?.message ?? data?.error_description ?? text.slice(0, 200);
      last = `${method} ${where.split("?")[0]} answered ${response.status}: ${reason}`;
      // Starting up (502-504), or PostgREST has not read the new schema yet (PGRST002, 202, 205).
      if (!(response.status >= 502 || /^PGRST(002|202|205)$/.test(data?.code ?? ""))) break;
    }
    throw new SetupError(last);
  }
  return { call };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function readAuthSettings(api) {
  const { data } = await api.call("GET", "/auth/v1/settings");
  return { signupOpen: data?.disable_signup === false };
}

/** The API answers with the user and, next to it, a code that signs that user in. */
export async function makeCode(api, email) {
  const { data } = await api.call("POST", "/auth/v1/admin/generate_link", {
    body: { type: "magiclink", email },
  });
  return {
    user: { id: data.id, confirmed: Boolean(data.email_confirmed_at) },
    code: data.email_otp ?? data.properties?.email_otp,
    tokenHash: data.hashed_token ?? data.properties?.hashed_token,
  };
}

/** The link that `/auth/callback` accepts without limits: signed with the service-role key. */
export function signInLink(site, tokenHash, serviceRoleKey) {
  const sig = createHmac("sha256", serviceRoleKey)
    .update(`sign-in-link:v1:${tokenHash}`)
    .digest("base64url");
  return `${site}/auth/callback?${new URLSearchParams({ token_hash: tokenHash, type: "magiclink", sig })}`;
}

const roleOf = async (api, id) => {
  const { data } = await api.call("GET", `/rest/v1/profiles?id=eq.${id}&select=role,email`);
  return data?.[0]?.role ?? null;
};

/** The admin's account: created confirmed, so nobody else can hold the address. Returns its id. */
export async function ensureAdmin(api, email) {
  const create = () =>
    api.call("POST", "/auth/v1/admin/users", {
      body: { email, email_confirm: true },
      quiet: [422],
    });

  let made = await create();
  let note = "created the admin account";
  if (made.status === 422) {
    if (made.data?.error_code !== undefined && made.data.error_code !== "email_exists") {
      throw new SetupError(
        `The auth server refused the address: ${made.data.msg ?? made.data.error_code}`,
      );
    }
    const { user } = await makeCode(api, email);
    if (!user.confirmed) {
      // Somebody typed this address into an open sign-up and never proved it. Nobody can have used the
      // account, and whoever made it may know its password, so it goes.
      await api.call("DELETE", `/auth/v1/admin/users/${user.id}`, {
        body: { should_soft_delete: false },
      });
      made = await create();
      if (made.status === 422) throw new SetupError("Could not replace the unconfirmed account.");
      note = "replaced an account with this address that was never confirmed";
    } else {
      if ((await roleOf(api, user.id)) === "admin")
        return { id: user.id, note: "the admin exists" };
      // Confirmed, but not by this script: a password set before that must not survive. The app has none.
      await api.call("PUT", `/auth/v1/admin/users/${user.id}`, { body: { password: hex(32) } });
      made = { data: user };
      note = "made the existing account the admin";
    }
  }

  await api.call("POST", "/rest/v1/rpc/promote_admin", { body: { user_id: made.data.id } });
  if ((await roleOf(api, made.data.id)) !== "admin") {
    throw new SetupError("The account exists but did not get the admin role.");
  }
  return { id: made.data.id, note };
}

/** The two rows the app expects: the owner (to assign work to) and the assistant. */
export async function ensureAgents(api, ownerName) {
  await api.call("POST", "/rest/v1/agents?on_conflict=slug", {
    headers: { prefer: "resolution=ignore-duplicates,return=minimal" },
    body: [
      { slug: OWNER_SLUG, name: ownerName || "Owner", kind: "human", hermes_profile: null },
      { slug: ASSISTANT_SLUG, name: "Atlas", kind: "ai", hermes_profile: "atlas" },
    ],
  });
  const { data } = await api.call(
    "GET",
    `/rest/v1/agents?slug=in.(${OWNER_SLUG},${ASSISTANT_SLUG})&select=slug`,
  );
  if (data?.length !== 2) throw new SetupError("The owner and assistant rows are missing.");
}

/** An address the database can call: not this machine's own name for itself. */
export function monitorUrl(site) {
  const { hostname, origin } = new URL(site);
  const local =
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname) ||
    hostname.startsWith("[");
  return local ? null : `${origin}${MONITOR_PATH}`;
}

/** The part every target shares, once the database has its schema. */
export async function provision(api, { email, ownerName, webhookSecret, monitor }) {
  const admin = await ensureAdmin(api, email);
  done(`${admin.note} (${email})`);
  await ensureAgents(api, ownerName);
  done("the owner and the assistant are in the list of agents");

  if (monitor === null) {
    warn("the database cannot call an app on this machine, so new urgent tasks are not triaged.");
    warn("Run setup again when the app has a public address.");
  } else {
    // Both together: the address may only change together with the secret.
    const { data } = await api.call("POST", "/rest/v1/rpc/set_atlas_webhook", {
      body: { p_secret: webhookSecret, p_monitor_url: monitor },
    });
    if (data?.secret_set !== true || data?.monitor_url !== monitor) {
      throw new SetupError("The webhook settings did not reach the database.");
    }
    done(`urgent tasks are announced to ${monitor}`);
  }

  const { data: buckets } = await api.call("GET", "/storage/v1/bucket");
  const missing = BUCKETS.filter((id) => !buckets?.some((bucket) => bucket.id === id));
  const open = BUCKETS.filter((id) => buckets?.some((bucket) => bucket.id === id && bucket.public));
  if (missing.length > 0)
    throw new SetupError(`Storage buckets are missing: ${missing.join(", ")}.`);
  if (open.length > 0)
    throw new SetupError(`Storage buckets must not be public: ${open.join(", ")}.`);
  done("the storage buckets exist and are private");
}

/** Prints the two ways in. Each run makes a new code, and only the newest one works. */
export async function printSignIn(api, { email, site, serviceRoleKey }) {
  // First, because asking for a code would create an account for an unknown address.
  const { data: admins } = await api.call(
    "GET",
    `/rest/v1/profiles?role=eq.admin&email=eq.${encodeURIComponent(email)}&select=id`,
  );
  if (admins?.length !== 1) {
    throw new SetupError(`${email} is not the admin of this install. Run: npm run setup`);
  }
  const { code, tokenHash } = await makeCode(api, email);
  if (!code || !tokenHash) throw new SetupError("The auth server returned no code.");
  say();
  say("Open this link to sign in. It works once, for a few minutes:");
  say();
  say(`  ${signInLink(site, tokenHash, serviceRoleKey)}`);
  say();
  say(`Or open ${site}/login, choose "I already have a code", and type ${email} and ${code}`);
  say();
  say("For another one: npm run admin:code");
  if (code.length < 8) {
    say();
    warn(
      `Codes here have ${code.length} digits. On the open internet use 8 (docs/self-hosting.md#sign-in).`,
    );
  }
}

/* --------------------------------------------------------------------------- targets */

function run(command, args, { env = {}, capture = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
  });
  if (result.error?.code === "ENOENT") return { ok: false, missing: true, out: "" };
  return { ok: result.status === 0, missing: false, out: `${result.stdout ?? ""}` };
}

const cli = (args, options) => run("npx", ["--yes", SUPABASE_CLI, ...args], options);

/** A settings file on disk, or in memory for a dry run. */
export function settingsFile(file, dryRun) {
  let text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (text === "") {
    const example = path.join(ROOT, ".env.example");
    text = fs.existsSync(example) ? fs.readFileSync(example, "utf8") : "";
  }
  const name = path.relative(ROOT, file) || file;
  return {
    name,
    get values() {
      return parseEnv(text);
    },
    add(additions, { secret = false } = {}) {
      const merged = mergeEnv(text, additions);
      if (merged.added.length === 0) return;
      text = merged.text;
      const what = `${merged.added.join(", ")} in ${name}`;
      if (dryRun) {
        plan(`${secret ? "generate" : "save"} ${what}`);
        return;
      }
      // Written whole and moved into place: a full disk must not cost the only copy of the secrets.
      const temporary = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, text, { mode: 0o600 });
      fs.renameSync(temporary, file);
      done(`${secret ? "generated" : "saved"} ${what}`);
    },
  };
}

async function askCommon(settings, options, defaultSite) {
  const { values } = settings;
  const email =
    values.ADMIN_EMAIL ||
    (await ask("Your email address (the only account that can sign in)", {
      fallback: options.email,
      check: checkEmail,
      options,
    }));
  const site =
    values.NEXT_PUBLIC_SITE_URL ||
    (await ask("The address you will open the app at", {
      fallback: options.url ?? defaultSite,
      check: siteAddress,
      options,
    }));
  settings.add({ ADMIN_EMAIL: checkEmail(email), NEXT_PUBLIC_SITE_URL: siteAddress(site) });
  for (const [flag, name] of [
    ["email", "ADMIN_EMAIL"],
    ["url", "NEXT_PUBLIC_SITE_URL"],
  ]) {
    const kept = settings.values[name];
    if (options[flag] !== undefined && options[flag].replace(/\/+$/, "") !== kept) {
      warn(`${name} stays ${kept}, as ${settings.name} says. Edit the file to change it.`);
    }
  }
}

const provisionInput = (values, monitor) => ({
  email: checkEmail(values.ADMIN_EMAIL),
  ownerName: values.OWNER_NAME,
  webhookSecret: values.SUPABASE_WEBHOOK_SECRET,
  monitor,
});

const projectRef = (url) => /^https:\/\/([a-z0-9]{20})\.supabase\.co$/.exec(url)?.[1] ?? null;

/**
 * The auth settings of a cloud project. With an access token they are set here; without one, setup
 * stops while sign-up is open and says what it could not check. `codeLength` only if it was set here.
 */
export async function cloudAuthSettings(api, values, options, { fetcher = fetch } = {}) {
  const ref = projectRef(values.NEXT_PUBLIC_SUPABASE_URL);
  const token = process.env.SUPABASE_ACCESS_TOKEN ?? values.SUPABASE_ACCESS_TOKEN;
  if (token && ref) {
    const wanted = {
      disable_signup: true,
      external_anonymous_users_enabled: false,
      site_url: values.NEXT_PUBLIC_SITE_URL,
      mailer_otp_length: 8,
      mailer_otp_exp: 600,
      mailer_subjects_magic_link: "Your sign-in code",
      mailer_templates_magic_link_content: fs.readFileSync(
        path.join(ROOT, "supabase/templates/sign-in-code.html"),
        "utf8",
      ),
    };
    if (options.dryRun) {
      plan(`set ${Object.keys(wanted).join(", ")} on the project`);
      return {};
    }
    const response = await fetcher(`https://api.supabase.com/v1/projects/${ref}/config/auth`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(wanted),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new SetupError(
        `Supabase refused the auth settings (${response.status}). Check SUPABASE_ACCESS_TOKEN.`,
      );
    }
    done("sign-up closed, codes of 8 digits for 10 minutes, email template set");
  }

  const { signupOpen } = await readAuthSettings(api);
  if (signupOpen) {
    const where = `https://supabase.com/dashboard/project/${ref ?? "_"}/auth/providers`;
    throw new SetupError(
      [
        "Anyone can create an account on this Supabase project. Close that first:",
        `  ${where}`,
        '  Turn off "Allow new users to sign up", save, and run setup again.',
      ].join("\n"),
    );
  }
  if (!token) {
    done("sign-up is closed");
    warn(
      "Not checked, because Supabase shows them only with an access token (docs/self-hosting.md#sign-in):",
    );
    warn("the length and life of the codes, the email template and the limit on wrong codes.");
    warn("If the codes have 8 digits, set LOGIN_CODE_LENGTH=8: the sign-in limits then suit them.");
    return {};
  }
  return { codeLength: "8" };
}

async function cloud(options) {
  const settings = settingsFile(path.join(ROOT, ".env.local"), options.dryRun);
  say("Settings");
  await askCommon(settings, options, "http://localhost:3000");
  const missing = (name) => (settings.values[name] ?? "") === "";
  if (missing("NEXT_PUBLIC_SUPABASE_URL")) {
    say("  From supabase.com: open your project, then Project Settings > API keys and Connect.");
    settings.add({
      NEXT_PUBLIC_SUPABASE_URL: await ask("Project URL", { check: siteAddress, options }),
    });
  }
  for (const [name, label, secret] of [
    ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "Publishable (anon) key", false],
    ["SUPABASE_SERVICE_ROLE_KEY", "Secret (service_role) key", true],
  ]) {
    if (missing(name))
      settings.add({ [name]: await ask(label, { secret, check: checkKey, options }) });
  }
  settings.add(appSecrets(), { secret: true });
  const { values } = settings;
  if (values.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY === values.SUPABASE_SERVICE_ROLE_KEY) {
    throw new SetupError(
      "The two keys are the same. The publishable one is public: never the secret one.",
    );
  }

  say("\nSupabase project");
  const api = supabase(values.NEXT_PUBLIC_SUPABASE_URL, values.SUPABASE_SERVICE_ROLE_KEY);
  const { codeLength } = await cloudAuthSettings(api, values, options);
  if (codeLength) settings.add({ LOGIN_CODE_LENGTH: codeLength });

  say("\nDatabase");
  const databaseUrl =
    process.env.SUPABASE_DB_URL ||
    values.SUPABASE_DB_URL ||
    (await ask("Database address with password (Connect > Session pooler; not saved)", {
      secret: true,
      check: checkDatabaseUrl,
      options,
    }));
  const target = new URL(checkDatabaseUrl(databaseUrl));
  // Through the environment: arguments are visible to every user of the machine.
  const password = decodeURIComponent(target.password);
  target.password = "";
  const push = [
    "db",
    "push",
    "--db-url",
    target.href,
    "--yes",
    ...(options.dryRun ? ["--dry-run"] : []),
  ];
  if (!cli(push, { env: { PGPASSWORD: password } }).ok) {
    throw new SetupError(
      "The migrations were not applied (see above). Setup can run again after a fix.",
    );
  }
  done(
    options.dryRun ? "listed the migrations that would run" : "the database schema is up to date",
  );
  await finish(api, values, monitorUrl(values.NEXT_PUBLIC_SITE_URL), options);
  if (!options.dryRun) nextSteps(values);
}

async function local(options) {
  const settings = settingsFile(path.join(ROOT, ".env.local"), options.dryRun);
  say("Settings");
  await askCommon(settings, options, "http://localhost:3000");

  say("\nSupabase on this machine");
  if (options.dryRun) {
    plan("run `supabase start` (Docker) and apply the migrations");
    settings.add(appSecrets(), { secret: true });
    return;
  }
  if (!cli(["start"]).ok)
    throw new SetupError("`supabase start` failed (see above). Is Docker running?");
  // `start` applies the migrations to a new database only.
  if (!cli(["migration", "up", "--local"]).ok)
    throw new SetupError("The migrations were not applied.");
  const status = parseEnv(cli(["status", "-o", "env"], { capture: true }).out);
  const found = {
    NEXT_PUBLIC_SUPABASE_URL: status.API_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: status.PUBLISHABLE_KEY || status.ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: status.SECRET_KEY || status.SERVICE_ROLE_KEY,
  };
  if (Object.values(found).some((value) => !value)) {
    throw new SetupError(
      "`supabase status` did not name the address and the keys of the local stack.",
    );
  }
  // As in supabase/config.toml.
  settings.add({ ...found, LOGIN_CODE_LENGTH: "8" });
  settings.add(appSecrets(), { secret: true });
  const { values } = settings;
  if (values.NEXT_PUBLIC_SUPABASE_URL !== found.NEXT_PUBLIC_SUPABASE_URL) {
    throw new SetupError(
      `${settings.name} already points to ${values.NEXT_PUBLIC_SUPABASE_URL}. Move that file away first; setup never replaces a value.`,
    );
  }

  const api = supabase(values.NEXT_PUBLIC_SUPABASE_URL, values.SUPABASE_SERVICE_ROLE_KEY);
  if ((await readAuthSettings(api)).signupOpen) {
    throw new SetupError(
      "The local stack is older than supabase/config.toml. Run: npx supabase stop",
    );
  }
  const port = new URL(values.NEXT_PUBLIC_SITE_URL).port || "3000";
  await finish(api, values, `http://host.docker.internal:${port}${MONITOR_PATH}`, options);
  nextSteps(values, "Emails of the local stack are at http://127.0.0.1:54324");
}

const isPublicHttps = (site) => site.startsWith("https://");

async function compose(options) {
  const settings = settingsFile(path.join(ROOT, ".env"), options.dryRun);
  say("Settings");
  await askCommon(settings, options, "http://localhost:3000");
  const site = settings.values.NEXT_PUBLIC_SITE_URL;
  const { hostname, port } = new URL(site);
  if (options.https && !isPublicHttps(site)) {
    throw new SetupError(`--https needs an https:// address, and NEXT_PUBLIC_SITE_URL is ${site}.`);
  }
  settings.add({
    INSTALL_TARGET: "compose",
    // One address for the app and for Supabase: the gateway tells them apart by path.
    NEXT_PUBLIC_SUPABASE_URL: site,
    ...(options.https
      ? { COMPOSE_FILE: "docker-compose.yml:docker/https.yml", SITE_ADDRESS: hostname }
      : isPublicHttps(site)
        ? { TRUSTED_PROXIES: "private_ranges" } // another proxy ends TLS and speaks to 127.0.0.1
        : { HTTP_PORT: port || "80" }),
  });
  settings.add(stackSecrets(settings.values), { secret: true });
  settings.add(appSecrets(), { secret: true });
  if (settings.values.NEXT_PUBLIC_SUPABASE_URL !== site) {
    throw new SetupError(
      `NEXT_PUBLIC_SUPABASE_URL in ${settings.name} must be the same as NEXT_PUBLIC_SITE_URL (${site}).`,
    );
  }

  say("\nDocker");
  const up = ["compose", "up", "-d", "--build"];
  if (options.dryRun) {
    plan("run `docker compose up -d --build`, then print a sign-in link");
    return;
  }
  if (options.start === false || !run("docker", ["compose", "version"], { capture: true }).ok) {
    say(
      `  ${options.start === false ? "Not started." : "Docker Compose is not on this machine."} When it is ready:`,
    );
    say(`    docker ${up.join(" ")}`);
    say("    npm run admin:code");
    return;
  }
  if (!run("docker", up).ok) {
    run("docker", ["compose", "logs", "--no-color", "--tail", "40", "migrate", "setup"]);
    throw new SetupError("The stack did not start (see above).");
  }
  done("the stack is running");
  adminCodeInStack();
  if (isPublicHttps(site) && !options.https) {
    say(
      `Your proxy for ${site} has to send everything to http://127.0.0.1:${settings.values.HTTP_PORT || 3000}`,
    );
  }
}

/** Inside the stack, where the auth server's admin API can be reached. */
export function adminCodeInStack() {
  if (!run("docker", ["compose", "run", "--rm", "--no-deps", "setup", "code"]).ok) {
    throw new SetupError(
      "Could not get a sign-in link from the stack (docker compose ps, docker compose logs).",
    );
  }
}

async function finish(api, values, monitor, options) {
  say("\nAccount and data");
  if (options.dryRun) {
    plan(
      `create the admin ${values.ADMIN_EMAIL}, the owner and assistant rows and the webhook settings`,
    );
    return;
  }
  await provision(api, provisionInput(values, monitor));
  await printSignIn(api, {
    email: checkEmail(values.ADMIN_EMAIL),
    site: values.NEXT_PUBLIC_SITE_URL,
    serviceRoleKey: values.SUPABASE_SERVICE_ROLE_KEY,
  });
}

function nextSteps(values, extra) {
  say();
  say("Start the app first: npm run dev, or npm run build and npm start.");
  say("Timed work (reminders, scheduled mail, the archive) also needs: npm run cron");
  if (extra) say(extra);
}

/** `setup` in docker-compose.yml: the settings come from the environment, not from a file. */
async function inContainer(what) {
  const values = process.env;
  const api = supabase(values.SUPABASE_INTERNAL_URL ?? "", values.SUPABASE_SERVICE_ROLE_KEY ?? "");
  if (what === "code") {
    await printSignIn(api, {
      email: checkEmail(values.ADMIN_EMAIL ?? ""),
      site: values.NEXT_PUBLIC_SITE_URL,
      serviceRoleKey: values.SUPABASE_SERVICE_ROLE_KEY,
    });
    return;
  }
  if ((await readAuthSettings(api)).signupOpen)
    throw new SetupError("Sign-up is open on the auth server.");
  await provision(api, provisionInput(values, values.MONITOR_URL));
}

/* ------------------------------------------------------------------------------ main */

export function parseArgs(args) {
  const options = {};
  const rest = [];
  const next = (index, name) => {
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw new SetupError(`${name} needs a value.`);
    return value;
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--yes" || arg === "-y") options.yes = true;
    else if (arg === "--https") options.https = true;
    else if (arg === "--no-start") options.start = false;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--email") options.email = next(i++, arg);
    else if (arg === "--url") options.url = next(i++, arg);
    else if (arg.startsWith("-")) throw new SetupError(`Unknown option ${arg}.\n\n${HELP}`);
    else rest.push(arg);
  }
  if (rest.length > 1) throw new SetupError(`One target at a time.\n\n${HELP}`);
  return { target: rest[0], options };
}

export async function main(args) {
  const { target, options } = parseArgs(args);
  if (options.help || target === undefined) {
    say(HELP);
    if (!options.help) process.exitCode = 2;
    return;
  }
  if (target === "provision" || target === "code") return inContainer(target);
  const targets = { cloud, local, compose };
  if (!Object.hasOwn(targets, target))
    throw new SetupError(`Unknown target "${target}".\n\n${HELP}`);
  if (options.dryRun) say("Dry run: nothing is changed.\n");
  await targets[target](options);
}

/** Runs `job` as a command: a SetupError is a message, anything else keeps its stack. */
export function asCommand(moduleUrl, job) {
  if (process.argv[1] === undefined) return;
  if (fs.realpathSync(process.argv[1]) !== fileURLToPath(moduleUrl)) return;
  job().catch((error) => {
    console.error(error instanceof SetupError ? `\nSetup stopped. ${error.message}` : error);
    process.exitCode = 1;
  });
}

asCommand(import.meta.url, () => main(process.argv.slice(2)));
