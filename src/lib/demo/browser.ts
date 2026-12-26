import { DEMO_API_PATH } from "./constants";
import { DEMO_MODE, DEMO_SUPABASE_URL } from "./flag";

/** In the demo, the browser's supabase-js talks to this app (`/api/demo/supabase`) instead. */
export function browserTransportOptions(): { global?: { fetch: typeof fetch } } {
  if (!DEMO_MODE) return {};
  return {
    global: {
      fetch: (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        return fetch(url.replace(DEMO_SUPABASE_URL, DEMO_API_PATH), init);
      },
    },
  };
}
