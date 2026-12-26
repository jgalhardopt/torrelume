/**
 * Which parts of Atlas this server was given: the chat (a Hermes agent's API) and the voice call
 * (a Gemini key). Both are optional integrations, so "not set up" is a normal state the pages say in
 * plain words, not an error. A value that is there but wrong (a bad address, a refused key) counts
 * as set up: the routes report that one.
 *
 * Server-only: it reads which variables are set, and only booleans leave it. The shell can use
 * `atlasSetup().voice` to hide its "Call Atlas" button.
 */
import "server-only";

import { DEMO_MODE } from "@/lib/demo/flag";
import { readCallConfig } from "@/lib/voice/config";

import type { AtlasSetup } from "./setup";

const isSet = (value: string | undefined): boolean => (value?.trim() ?? "") !== "";

export function atlasSetup(
  env: Readonly<Record<string, string | undefined>> = process.env,
): AtlasSetup {
  // The demo answers the chat itself, with no variable set; its call button says that it is a demo.
  if (DEMO_MODE) return { chat: true, voice: true };
  return {
    chat: isSet(env.ATLAS_API_URL) && isSet(env.ATLAS_API_KEY),
    voice: readCallConfig(env).apiKey !== null,
  };
}
