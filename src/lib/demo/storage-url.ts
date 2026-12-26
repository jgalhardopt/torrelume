import { DEMO_MODE, DEMO_SUPABASE_URL } from "./flag";

const SIGNED = `${DEMO_SUPABASE_URL}/storage/v1/object/sign/`;

/**
 * A signed Storage link as the browser may use it. In the demo there is no Storage server: the link
 * of a seeded picture becomes the static file it stands for. Anywhere else the link is unchanged.
 */
export function browserStorageUrl(url: string): string {
  if (!DEMO_MODE || !url.startsWith(SIGNED)) return url;
  const [path = ""] = url.slice(SIGNED.length).split("?");
  // <bucket>/<path> → /demo/<path>
  return `/demo/${path.slice(path.indexOf("/") + 1)}`;
}
