import { REFUSED_COOKIE } from "./constants";

/**
 * Tells the browser that something it asked for is not in the demo. Many screens word a failed call
 * in their own way ("Could not change the access"), so the banner shows the real reason as a toast
 * when it sees this cookie. Only a Server Action or a route handler can set one; while a page
 * renders there is nothing to announce.
 */
export async function markRefused(): Promise<void> {
  try {
    const { cookies } = await import("next/headers");
    (await cookies()).set(REFUSED_COOKIE, "1", { path: "/", maxAge: 10, sameSite: "lax" });
  } catch {
    /* rendering a page, or no request at all */
  }
}
