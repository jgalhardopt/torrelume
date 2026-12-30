import { isDemoPerson, SEE_AS_COOKIE, type DemoPersonKey } from "./see-as";

/** Whom the visitor of this request sees the demo as; nobody means as its owner. */
export async function currentSeeAs(): Promise<DemoPersonKey | null> {
  try {
    const { cookies } = await import("next/headers");
    const value = (await cookies()).get(SEE_AS_COOKIE)?.value;
    return isDemoPerson(value) ? value : null;
  } catch {
    // Outside a request (a build): there is no visitor.
    return null;
  }
}
