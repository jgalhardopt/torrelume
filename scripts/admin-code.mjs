#!/usr/bin/env node
/**
 * npm run admin:code — prints a new sign-in link and code for the admin, on the server.
 *
 * For the first sign-in, for an install that sends no mail, and for the day mail does not work. It needs
 * the service-role key of the settings file, so it proves that whoever runs it owns the install.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  adminCodeInStack,
  asCommand,
  parseEnv,
  printSignIn,
  SetupError,
  supabase,
} from "./setup.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NAMES = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "ADMIN_EMAIL",
  "NEXT_PUBLIC_SITE_URL",
];

/**
 * As Next.js reads them: the environment first, then `.env.local`, then `.env`.
 * @param {string} root
 * @param {Record<string, string | undefined>} env
 */
export function readSettings(root = ROOT, env = process.env) {
  const files = [".env", ".env.local"].map((name) => path.join(root, name));
  /** @type {Record<string, string>} */
  const values = {};
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    for (const [name, value] of Object.entries(parseEnv(fs.readFileSync(file, "utf8")))) {
      if (value !== "") values[name] = value;
    }
  }
  for (const name of NAMES) if (env[name]) values[name] = env[name];
  return values;
}

async function main() {
  const values = readSettings();
  // The Docker stack keeps the auth server's admin API off the public address.
  if (values.INSTALL_TARGET === "compose") return adminCodeInStack();
  const missing = NAMES.filter((name) => !values[name]);
  if (missing.length > 0)
    throw new SetupError(`Missing: ${missing.join(", ")}. Run: npm run setup`);
  const url = process.env.SUPABASE_INTERNAL_URL || values.NEXT_PUBLIC_SUPABASE_URL;
  await printSignIn(supabase(url, values.SUPABASE_SERVICE_ROLE_KEY), {
    email: values.ADMIN_EMAIL.trim().toLowerCase(),
    site: values.NEXT_PUBLIC_SITE_URL.replace(/\/+$/, ""),
    serviceRoleKey: values.SUPABASE_SERVICE_ROLE_KEY,
  });
}

asCommand(import.meta.url, main);
