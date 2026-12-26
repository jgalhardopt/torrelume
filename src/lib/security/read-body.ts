/**
 * Reads the body with a running byte count and stops at the cap: a declared Content-Length over it
 * is refused before reading anything, and a chunked (or lying) body is cancelled the moment it
 * passes the cap, so at most one chunk past the cap is ever read. Invalid UTF-8 is unreadable
 * rather than silently replaced.
 */
export async function readCappedBody(
  request: Request,
  maxBytes: number,
): Promise<string | "too_large" | "unreadable"> {
  const declared = request.headers.get("content-length");
  if (declared !== null && declared.trim() !== "") {
    const length = Number(declared);
    if (!Number.isFinite(length) || length < 0) return "unreadable";
    if (length > maxBytes) return "too_large";
  }
  if (request.body === null) return "";

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("body over the cap").catch(() => undefined);
        return "too_large";
      }
      chunks.push(value);
    }
  } catch {
    return "unreadable";
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "unreadable";
  }
}
