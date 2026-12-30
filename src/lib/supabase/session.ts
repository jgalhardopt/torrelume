import type { User } from "@supabase/supabase-js";
import { adminEmail } from "./env";
import { isAdminEmail as matchesAdminEmail } from "./routing";
import { createClient } from "./server";

export { isPublicPath, decideRoute } from "./routing";
export type { RouteUser, RouteDecision } from "./routing";

export type SessionUser = {
  readonly id: string;
  readonly email: string;
};

/**
 * Pure helper: is this the configured admin address?
 *
 * Reads `ADMIN_EMAIL` lazily when no expected address is passed, so importing
 * this module never throws during a build without env values.
 */
export const isAdminEmail = (email: string | null | undefined, expected?: string): boolean =>
  matchesAdminEmail(email, expected ?? process.env.ADMIN_EMAIL);

const toSessionUser = (user: User | null): SessionUser | null => {
  if (user === null || typeof user.email !== "string" || user.email.length === 0) return null;
  return { id: user.id, email: user.email };
};

/**
 * The authenticated Supabase user for this request, or `null`.
 * Uses `getUser()` (server-verified) rather than `getSession()`.
 */
export const getSessionUser = async (): Promise<SessionUser | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error !== null) return null;
  return toSessionUser(data.user);
};

/** Somebody who may use the app: the owner, or a person the owner let in (ADR-0032). */
export type Person = SessionUser & {
  readonly role: "owner" | "member";
  readonly name: string | null;
};

/**
 * Who is asking, or `null`. The profile is read under RLS: a person whose access has ended gets no row,
 * so an open session is nobody from that moment. What they may see is the database's answer to each
 * query, not this function's. For anything that is the owner's, ask `getAdminUser()`.
 */
export const getPerson = async (): Promise<Person | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error !== null) return null;
  const user = toSessionUser(data.user);
  if (user === null) return null;

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role, name, closed_at")
    .eq("id", user.id)
    .maybeSingle();
  if (profileError !== null || profile === null || profile.closed_at !== null) return null;
  if (profile.role === "member") return { ...user, role: "member", name: profile.name };
  return profile.role === "admin" && matchesAdminEmail(user.email, adminEmail())
    ? { ...user, role: "owner", name: profile.name }
    : null;
};

/**
 * The admin, or `null`. Two independent gates (docs/00 §6):
 *   1. the address equals `ADMIN_EMAIL` (case-insensitive);
 *   2. the `profiles` row for that id has `role = 'admin'` — read under RLS,
 *      so a forged JWT cannot satisfy it either.
 */
export const getAdminUser = async (): Promise<SessionUser | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error !== null) return null;

  const user = toSessionUser(data.user);
  if (user === null) return null;
  if (!matchesAdminEmail(user.email, adminEmail())) return null;

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError !== null || profile === null || profile.role !== "admin") return null;
  return user;
};
