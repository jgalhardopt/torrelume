/**
 * "Parar tudo": nothing fires until PARAR is typed; then the result says what happened;
 * and the owner's own sessions come back with one click. The dialog says exactly
 * what it stops (mandates, the global keys, the gateway keys) and what it does not (the Hermes
 * spend at the providers), and "Reativar chaves globais" brings the suspended keys back.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { KillSwitch } from "./KillSwitch";

const result = {
  ok: true as const,
  paused: 3,
  mandateIds: ["m1", "m2", "m3"],
  eventId: 412,
  suspendedKeys: 4,
  gateway: { state: "ok" as const, disabled: 2, deleted: 0 },
};

function setup(over: Partial<Parameters<typeof KillSwitch>[0]> = {}) {
  const killSwitch = vi.fn(async () => result);
  const resumeMac = vi.fn(async () => ({ ok: true as const, resumed: 1, refused: 0, gateway: [] }));
  const resumeGlobalKeys = vi.fn(async () => ({ ok: true as const, resumed: 4 }));
  const onDone = vi.fn();
  render(
    <KillSwitch
      activeCount={3}
      pausedMacCount={0}
      globalKeys={{ live: 4, suspended: 0 }}
      actions={{ killSwitch, resumeMac, resumeGlobalKeys } as never}
      onDone={onDone}
      {...over}
    />,
  );
  return { killSwitch, resumeMac, resumeGlobalKeys, onDone };
}

describe("KillSwitch", () => {
  it("asks for the word before anything can fire", async () => {
    const user = userEvent.setup();
    const { killSwitch } = setup();

    await user.click(screen.getByTestId("kill-switch-open"));
    const fire = screen.getByTestId("kill-switch-fire");
    expect(fire).toBeDisabled();
    expect(screen.getByRole("dialog", { name: "Parar tudo" })).toHaveTextContent(
      "Pausa todos os mandatos ativos (3",
    );

    await user.type(screen.getByTestId("kill-switch-confirm-input"), "parir{Enter}");
    expect(fire).toBeDisabled();
    expect(killSwitch).not.toHaveBeenCalled();

    await user.clear(screen.getByTestId("kill-switch-confirm-input"));
    await user.type(screen.getByTestId("kill-switch-confirm-input"), "parar");
    expect(fire).toBeEnabled();
  });

  it("says exactly what it stops and what it does not", async () => {
    const user = userEvent.setup();
    setup({ killCommand: "sudo torrelume-kill" });
    await user.click(screen.getByTestId("kill-switch-open"));

    const stops = screen.getByTestId("kill-switch-stops");
    expect(stops).toHaveTextContent("Pausa todos os mandatos ativos (3");
    expect(stops).toHaveTextContent(
      "Suspende as chaves globais (Hermes, Atlas, ingest) — 4 ativas: deixam de funcionar já.",
    );
    expect(stops).toHaveTextContent("Desliga as chaves do gateway agora");
    expect(stops).toHaveTextContent(
      "No servidor, sudo torrelume-kill para também os contentores de sessões e loops.",
    );

    const notStopped = screen.getByTestId("kill-switch-does-not-stop");
    expect(notStopped).toHaveTextContent(
      "O que não para: o que os agentes gastam com as suas próprias chaves de fornecedor",
    );
    expect(notStopped).toHaveTextContent(
      "Só os limites que definires em cada fornecedor travam esse gasto",
    );
    // The old promise that every torrelume key stops is gone.
    expect(screen.getByRole("dialog")).not.toHaveTextContent(
      "As chaves torrelume deixam de funcionar",
    );
    expect(screen.getByRole("dialog")).toHaveTextContent("Reativar chaves globais");
  });

  it("names no server command, gateway or alert that this install does not have", async () => {
    const user = userEvent.setup();
    setup({ killCommand: null, gatewayConfigured: false, watched: false });
    await user.click(screen.getByTestId("kill-switch-open"));
    expect(screen.getByTestId("kill-switch-stops").querySelectorAll("li")).toHaveLength(2);
    expect(screen.getByRole("dialog")).not.toHaveTextContent(/No servidor|gateway/);

    await user.type(screen.getByTestId("kill-switch-confirm-input"), "PARAR{Enter}");
    const outcome = await screen.findByTestId("kill-switch-result");
    expect(outcome).toHaveTextContent("evento crítico #412: está na lista de eventos, em baixo");
    expect(outcome).not.toHaveTextContent(/contentores|avisa-te/);
  });

  it("an unreadable key count still names the global keys", async () => {
    const user = userEvent.setup();
    setup({ globalKeys: null });
    await user.click(screen.getByTestId("kill-switch-open"));
    expect(screen.getByTestId("kill-switch-stops")).toHaveTextContent(
      "Suspende as chaves globais (Hermes, Atlas, ingest): deixam de funcionar já.",
    );
  });

  it("fires with the reason, then shows the outcome (paused, keys suspended, event, gateway)", async () => {
    const user = userEvent.setup();
    const { killSwitch, onDone } = setup();

    await user.click(screen.getByTestId("kill-switch-open"));
    await user.type(screen.getByLabelText("Motivo (opcional)"), "gasto estranho");
    await user.type(screen.getByTestId("kill-switch-confirm-input"), "PARAR");
    await user.click(screen.getByTestId("kill-switch-fire"));

    expect(killSwitch).toHaveBeenCalledWith({ reason: "gasto estranho" });
    const outcome = await screen.findByTestId("kill-switch-result");
    expect(outcome).toHaveTextContent("3 mandatos pausados, 4 chaves globais suspensas");
    expect(outcome).toHaveTextContent("#412");
    expect(outcome).toHaveTextContent("2 chave(s) desligada(s)");
    expect(outcome).toHaveTextContent("o gasto do Hermes nos fornecedores continua");
    expect(onDone).toHaveBeenCalled();
  });

  it("Cancelar closes without firing; a refusal stays in the dialog", async () => {
    const user = userEvent.setup();
    const killSwitch = vi.fn(async () => ({
      ok: false as const,
      error: { code: "internal_error" as const, message: "O kill switch falhou na base de dados." },
    }));
    render(
      <KillSwitch
        activeCount={1}
        pausedMacCount={0}
        globalKeys={{ live: 1, suspended: 0 }}
        actions={{ killSwitch, resumeMac: vi.fn(), resumeGlobalKeys: vi.fn() } as never}
      />,
    );

    await user.click(screen.getByTestId("kill-switch-open"));
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(killSwitch).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("kill-switch-open"));
    await user.type(screen.getByTestId("kill-switch-confirm-input"), "PARAR{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("falhou na base de dados");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("offers 'retomar as minhas sessões do Mac' only while one is paused", async () => {
    const user = userEvent.setup();
    const { resumeMac } = setup({ pausedMacCount: 1 });
    await user.click(screen.getByTestId("resume-mac"));
    expect(resumeMac).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("status")).toHaveTextContent("1 mandato do Mac retomado");
  });

  it("no paused Mac mandate, no shortcut", () => {
    setup({ pausedMacCount: 0 });
    expect(screen.queryByTestId("resume-mac")).not.toBeInTheDocument();
  });

  it("'Reativar chaves globais' sits next to the Mac shortcut while keys are suspended", async () => {
    const user = userEvent.setup();
    const { resumeGlobalKeys, onDone } = setup({
      pausedMacCount: 1,
      globalKeys: { live: 0, suspended: 4 },
    });
    expect(screen.getByTestId("resume-mac")).toBeInTheDocument();
    const button = screen.getByTestId("resume-global-keys");
    expect(button).toHaveTextContent("Reativar chaves globais (4)");

    await user.click(button);
    expect(resumeGlobalKeys).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("status")).toHaveTextContent("4 chaves globais reativadas.");
    expect(onDone).toHaveBeenCalled();
  });

  it("'Reativar chaves globais' shows the server action's refusal", async () => {
    const user = userEvent.setup();
    const { resumeGlobalKeys } = setup({ globalKeys: { live: 0, suspended: 1 } });
    resumeGlobalKeys.mockImplementationOnce(
      async () =>
        ({
          ok: false as const,
          error: { code: "unauthorized", message: "Sessão de administrador necessária." },
        }) as never,
    );
    await user.click(screen.getByTestId("resume-global-keys"));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Sessão de administrador necessária.",
    );
  });

  it("no suspended global key, no 'Reativar chaves globais'", () => {
    setup({ globalKeys: { live: 4, suspended: 0 } });
    expect(screen.queryByTestId("resume-global-keys")).not.toBeInTheDocument();
  });
});
