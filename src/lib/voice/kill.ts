/**
 * "Parar tudo" reaches calls (ADR-0029 A1 (2), docs/02 §11.3). `kill_switch` itself ends
 * every open call and marks every running hand-off `stopped` (trigger `api_keys_stop_atlas_calls`,
 * migration 123); this sends `stopAtlasRun` upstream for each, once (`stop_sent_at`), and aborts the
 * local stream. Called by the "Parar tudo" action right after `kill_switch`; the sweep repeats it.
 */
import "server-only";

import { log } from "@/lib/log";
import { createServiceClient } from "@/lib/supabase/service";

import { createHermesPort } from "./deps";
import { stopKilledHandoffs } from "./handoffs";
import { createSupabaseCallStore } from "./supabase-store";

export async function stopKilledCallHandoffs(): Promise<number> {
  const stopped = await stopKilledHandoffs({
    store: createSupabaseCallStore(createServiceClient()),
    hermes: createHermesPort(),
    now: () => new Date(),
    log: (event, fields) => log("info", event, fields),
  });
  if (stopped > 0) log("info", "voice.kill_switch.handoffs_stopped", { stopped });
  return stopped;
}
