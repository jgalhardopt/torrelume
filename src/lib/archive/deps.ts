import "server-only";

import { cronSecret } from "@/lib/cron/secret";
import { createServiceClient } from "@/lib/supabase/service";
import type { ArchiveRepository } from "./repository";
import type { ArchiveDeps } from "./service";
import { createSupabaseArchiveRepository } from "./supabase-repository";

/**
 * Production wiring for `handleArchiveCron`: a service-role client (RLS bypassed —
 * `archive_done_tasks` is granted to `service_role` alone, and `task-media` is private) plus the
 * one environment variable the route needs.
 *
 * `ARCHIVE_OLDER_THAN` is deliberately *not* read here. The window belongs to the database
 * (`archive_done_tasks`'s `'7 days'` default, changed with `cron.alter_job` — docs/07 §14), so
 * there is exactly one place that decides what "old" means.
 */
export function createArchiveDeps(): ArchiveDeps {
  let repo: ArchiveRepository | undefined;
  return {
    // Built on first use, after the secret check: an unauthenticated call builds no client.
    get repo() {
      return (repo ??= createSupabaseArchiveRepository(createServiceClient()));
    },
    config: {
      cronSecret: cronSecret(),
      olderThan: null,
    },
  };
}
