/**
 * The instance's own public address, from `NEXT_PUBLIC_SITE_URL`. Everything that names this
 * install to somebody else (a worker callback, a Message-ID, a Referer) derives from here, so no
 * other host can ever be the default.
 */
const LOCAL_URL = "http://localhost:3000";

/** The configured address without a trailing slash, or null when it is unset or not http(s). */
export function configuredSiteUrl(): string | null {
  const value = process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, "") ?? "";
  if (!/^https?:\/\//i.test(value)) return null;
  return URL.canParse(value) ? value : null;
}

/** The address to build links from; the development server when none is configured. */
export const siteUrl = (): string => configuredSiteUrl() ?? LOCAL_URL;

/** The host part alone (no port), for identifiers such as a Message-ID. */
export const siteHostname = (): string => new URL(siteUrl()).hostname;
