/**
 * Parses the implicit-flow URL fragment Supabase appends to the redirect
 * (`#access_token=…&refresh_token=…&type=magiclink` or `#error=…&error_description=…`).
 * Pure; unit-tested.
 */
export type AuthFragment =
  | { readonly kind: "session"; readonly accessToken: string; readonly refreshToken: string }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "none" };

export const parseAuthFragment = (hash: string): AuthFragment => {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (raw.length === 0) return { kind: "none" };
  const params = new URLSearchParams(raw);
  const errorDescription = params.get("error_description") ?? params.get("error");
  if (errorDescription !== null) return { kind: "error", message: errorDescription };
  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");
  if (accessToken && refreshToken) return { kind: "session", accessToken, refreshToken };
  return { kind: "none" };
};
