import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { GatewayKeyOnce, KeyOnce } from "./KeyOnce";

// Placeholders in the real shapes, never credentials.
const TORRELUME = "gsk_0123456789abcdef0123456789abcdef";
const VK = {
  id: "aa5e3b67-0000-4000-8000-000000000001",
  value: "sk-bf-00000000-0000-4000-8000-00000000c0de",
};

describe("KeyOnce", () => {
  it("names TORRELUME_KEY, the Claude Code pack's variable, and carries no English sentence", () => {
    render(
      <KeyOnce
        agentLabel="hermes-builder"
        keyValue="gsk_0123456789abcdef0123456789abcdef"
        prefix="gsk_0123"
        name="mandate builder"
        expiresAt="2026-12-10T00:00:00Z"
        onDone={vi.fn()}
      />,
    );
    const box = screen.getByTestId("key-once");
    expect(box).toHaveTextContent("TORRELUME_KEY");
    expect(box).not.toHaveTextContent("TORRELUME_MCP_KEY");
    expect(box).toHaveTextContent("Esta chave não voltará a ser mostrada.");
    expect(box).not.toHaveTextContent("This key will not be shown again");
  });

  it("without a gateway key there is one copy box, and nothing about the gateway", () => {
    render(
      <KeyOnce
        agentLabel="hermes-builder"
        keyValue={TORRELUME}
        prefix="gsk_0123"
        name="mandate builder"
        expiresAt="2026-12-10T00:00:00Z"
        onDone={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("gateway-key-once")).not.toBeInTheDocument();
    expect(screen.getAllByText("Copia agora")).toHaveLength(1);
  });

  it("with a gateway key: a second copy box, pt-PT, the Bearer header, its id", () => {
    render(
      <KeyOnce
        agentLabel="hermes-builder"
        keyValue={TORRELUME}
        prefix="gsk_0123"
        name="mandate builder"
        expiresAt="2026-12-10T00:00:00Z"
        gatewayKey={VK}
        onDone={vi.fn()}
      />,
    );
    const box = screen.getByTestId("gateway-key-once");
    expect(box).toHaveTextContent("Chave do gateway LLM");
    expect(box).toHaveTextContent("Authorization: Bearer sk-bf-…");
    expect(box).toHaveTextContent(VK.id);
    expect(screen.getAllByText(VK.value)).toHaveLength(1);
    expect(screen.getAllByText(TORRELUME)).toHaveLength(1);
    expect(screen.getAllByText("Copia agora")).toHaveLength(2);
    expect(screen.getByTestId("key-once")).toHaveTextContent("TORRELUME_KEY");
    expect(screen.getByTestId("key-once")).not.toHaveTextContent(
      "This key will not be shown again",
    );
  });

  it("GatewayKeyOnce shows only the gateway key, with an optional notice", () => {
    render(
      <GatewayKeyOnce
        agentLabel="hermes-builder"
        gatewayKey={VK}
        notice="Mandato criado, mas a chave não foi gerada."
        onDone={vi.fn()}
      />,
    );
    expect(screen.getByTestId("key-once")).toHaveTextContent(
      "Chave do gateway LLM de hermes-builder",
    );
    expect(screen.getByText(VK.value)).toBeInTheDocument();
    expect(screen.getByText("Mandato criado, mas a chave não foi gerada.")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("gsk_");
  });
});
