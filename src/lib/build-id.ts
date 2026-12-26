/**
 * Build identity. The image build passes `BUILD_ID`
 * (git short SHA + build time) to the Dockerfile, which exposes it as `NEXT_PUBLIC_BUILD_ID`:
 * inlined into the browser bundle and into the server bundle by `next build`. Without it (local
 * dev, any build without `BUILD_ID`) the id is empty and the "versão nova" prompt stays off.
 */
export const BUILD_ID: string = (process.env.NEXT_PUBLIC_BUILD_ID ?? "").trim();

/** True when both ids are known and differ: the server runs newer code than this tab. */
export function isNewerBuild(clientBuild: string, serverBuild: unknown): boolean {
  if (clientBuild === "") return false;
  if (typeof serverBuild !== "string" || serverBuild.trim() === "") return false;
  return serverBuild.trim() !== clientBuild;
}

/** The errors a tab throws when a deploy removed the chunk it still references. */
export function isChunkLoadError(error: unknown): boolean {
  if (typeof error === "string") return CHUNK_PATTERN.test(error);
  if (typeof error !== "object" || error === null) return false;
  const name = "name" in error ? String(error.name) : "";
  const message = "message" in error ? String(error.message) : "";
  return name === "ChunkLoadError" || CHUNK_PATTERN.test(message);
}

const CHUNK_PATTERN =
  /ChunkLoadError|Loading chunk [^\s]+ failed|Loading CSS chunk|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i;
