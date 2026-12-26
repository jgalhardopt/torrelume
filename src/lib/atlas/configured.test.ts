// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { atlasSetup } = await import("./configured");

describe("atlasSetup", () => {
  it("nothing set: neither the chat nor the voice", () => {
    expect(atlasSetup({})).toEqual({ chat: false, voice: false });
    expect(
      atlasSetup({ ATLAS_API_URL: " ", ATLAS_API_KEY: "", GEMINI_VOICE_API_KEY: " " }),
    ).toEqual({ chat: false, voice: false });
  });

  it("the chat needs both variables; the voice only its key", () => {
    expect(atlasSetup({ ATLAS_API_URL: "http://atlas.example" })).toEqual({
      chat: false,
      voice: false,
    });
    expect(
      atlasSetup({
        ATLAS_API_URL: "http://atlas.example",
        ATLAS_API_KEY: "k",
        GEMINI_VOICE_API_KEY: "v",
      }),
    ).toEqual({ chat: true, voice: true });
    expect(atlasSetup({ GEMINI_VOICE_API_KEY: "v" })).toEqual({ chat: false, voice: true });
  });

  it("answers booleans only: no address and no key", () => {
    const setup = atlasSetup({ ATLAS_API_URL: "not a url", ATLAS_API_KEY: "secret" });
    expect(setup).toEqual({ chat: true, voice: false }); // set but wrong: the route says so
    expect(JSON.stringify(setup)).not.toContain("secret");
  });
});
