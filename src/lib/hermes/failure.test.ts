import { describe, expect, it } from "vitest";
import { hermesFailurePhrase } from "./failure";

describe("hermesFailurePhrase", () => {
  it("names each bridge failure in pt-PT, never the bridge's own English", () => {
    expect(hermesFailurePhrase("unconfigured")).toBe(
      "a ligação ao Hermes não está configurada no servidor",
    );
    expect(hermesFailurePhrase("timeout")).toBe("o Hermes não respondeu a tempo");
    expect(hermesFailurePhrase("network_error")).toBe("não foi possível contactar o Hermes");
    expect(hermesFailurePhrase("http_error", 502)).toBe("o Hermes recusou o pedido (HTTP 502)");
    expect(hermesFailurePhrase("http_error")).toBe("o Hermes recusou o pedido");
  });

  // A code the type does not know (a newer bridge) still reads as pt-PT.
  it("gives a generic pt-PT sentence for a code it does not know, never undefined", () => {
    const unknown = "rate_limited" as Parameters<typeof hermesFailurePhrase>[0];
    expect(hermesFailurePhrase(unknown)).toBe("o pedido ao Hermes falhou");
    expect(hermesFailurePhrase(unknown, 429)).toBe("o pedido ao Hermes falhou");
    expect(`Falha ao delegar: ${hermesFailurePhrase(unknown)}.`).not.toContain("undefined");
  });
});
