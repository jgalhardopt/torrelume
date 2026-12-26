/**
 * @vitest-environment node
 *
 * The webhook examples of the public docs, sent as written and in order to an install with no
 * project, no agent and one key with the scope `ingest`: what a newcomer has.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";
import { createMemoryIngestRepository } from "./memory-repository";
import { handleIngest } from "./service";

/** The public docs live in `oss/` until the export puts them at the top. */
const doc = (path: string): string =>
  readFileSync(existsSync("oss/README.md") ? `oss/${path}` : path, "utf8");

/** Every JSON body with a `type`: the `-d '…'` of a curl call and the json blocks. */
function bodies(markdown: string): string[] {
  return [...markdown.matchAll(/```(?:bash|json)\n([\s\S]*?)```/g)]
    .flatMap(([, block = ""]) =>
      [...block.matchAll(/-d '([^']*)'/g)].map((m) => m[1] ?? "").concat(block),
    )
    .filter((text) => /^\s*\{\s*"type"/.test(text));
}

describe("the webhook examples in the docs", () => {
  it.each([
    ["README.md", 1],
    ["docs/webhooks-and-ingest.md", 4],
    ["docs/agent-api.md", 1],
  ])("%s: every example is accepted on a new install", async (path, count) => {
    const key = generateApiKey();
    const repo = createMemoryIngestRepository({ projects: [], agents: [] });
    const examples = bodies(doc(path));
    expect(examples).toHaveLength(count);

    for (const body of examples) {
      const { status, body: answer } = await handleIngest(
        {
          repo,
          now: () => new Date("2027-01-04T10:00:00.000Z"),
          lookupApiKey: (hash) =>
            hash === hashApiKey(key)
              ? {
                  id: "44444444-4444-4444-8444-444444444444",
                  name: "billing",
                  scopes: ["ingest"],
                  revoked_at: null,
                  suspended_at: null,
                  agent_id: null,
                }
              : null,
        },
        new Request("https://torrelume.example.com/api/webhooks/ingest", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
          body,
        }),
      );
      expect([200, 201], `${body}\n${JSON.stringify(answer)}`).toContain(status);
    }
  });
});
