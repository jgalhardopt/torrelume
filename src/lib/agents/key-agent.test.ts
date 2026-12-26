/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import { isAtlasKey, keyAgent, type KeyAgentCandidate } from "./key-agent";

const agent = (
  id: string,
  slug: string,
  hermes_profile: string | null = slug,
  kind = "ai",
): KeyAgentCandidate => ({ id, slug, kind, hermes_profile });

const DEV = agent("1", "dev", "builder");
const ATLAS = agent("2", "atlas");
const MARIA = agent("3", "maria", null, "human");
const AGENTS = [DEV, ATLAS, MARIA];
const key = (source: string, agentId: string | null = null) => ({ source, agentId });

describe("keyAgent", () => {
  it("trusts agent_id before the name", () => {
    expect(keyAgent(key("hermes:dev", ATLAS.id), AGENTS)).toBe(ATLAS);
    expect(keyAgent(key("atlas", "gone"), AGENTS)).toBeNull();
  });

  it("reads hermes:<profile> and the bare slug, without case", () => {
    expect(keyAgent(key("hermes:builder"), AGENTS)).toBe(DEV);
    expect(keyAgent(key(" Hermes:Dev "), AGENTS)).toBe(DEV);
    expect(keyAgent(key("Atlas"), AGENTS)).toBe(ATLAS);
  });

  it("matches no agent for an integration, a person or a near miss", () => {
    for (const name of ["n8n", "maria", "hermes:maria", "hermes:", "dev-2", "builder"]) {
      expect(keyAgent(key(name), AGENTS), name).toBeNull();
    }
  });
});

describe("isAtlasKey", () => {
  it("knows Atlas by its agent, or by name when the key has no agent", () => {
    expect(isAtlasKey(key("telegram bot", ATLAS.id), AGENTS)).toBe(true);
    expect(isAtlasKey(key("atlas"), [])).toBe(true);
    expect(isAtlasKey(key("atlas", DEV.id), AGENTS)).toBe(false);
    expect(isAtlasKey(key("hermes:dev"), AGENTS)).toBe(false);
  });
});
