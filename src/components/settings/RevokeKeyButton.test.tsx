/** Revoking a key asks first, in the app's dialog; nothing is sent until the confirm. */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const revokeApiKey = vi.fn();
vi.mock("@/actions/settings", () => ({ revokeApiKey }));

const { RevokeKeyButton } = await import("./RevokeKeyButton");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("RevokeKeyButton", () => {
  it("sends nothing on the first click, and nothing when cancelled", async () => {
    const user = userEvent.setup();
    render(<RevokeKeyButton id="k1" name="make" />);
    await user.click(screen.getByRole("button", { name: "Revogar a chave make" }));
    expect(screen.getByRole("dialog", { name: "Revogar chave" })).toHaveTextContent("make");
    expect(revokeApiKey).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(revokeApiKey).not.toHaveBeenCalled();
  });

  it("revokes only on the confirming button, and closes", async () => {
    const user = userEvent.setup();
    revokeApiKey.mockResolvedValue({ ok: true });
    render(<RevokeKeyButton id="k1" name="make" />);
    await user.click(screen.getByRole("button", { name: "Revogar a chave make" }));
    await user.click(screen.getByRole("button", { name: "Revogar chave" }));
    expect(revokeApiKey).toHaveBeenCalledWith("k1");
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("keeps the dialog open and says why when the action fails", async () => {
    const user = userEvent.setup();
    revokeApiKey.mockResolvedValue({
      ok: false,
      error: { code: "not_found", message: "Chave não encontrada ou já revogada." },
    });
    render(<RevokeKeyButton id="k1" name="make" />);
    await user.click(screen.getByRole("button", { name: "Revogar a chave make" }));
    await user.click(screen.getByRole("button", { name: "Revogar chave" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("já revogada");
  });

  // Once revoked, the row re-renders without this button: focus goes to the row.
  it("hands focus to the key's row when the revoked key's button goes", async () => {
    const user = userEvent.setup();
    revokeApiKey.mockResolvedValue({ ok: true });
    function Row({ revoked }: { readonly revoked: boolean }) {
      return (
        <table>
          <tbody>
            <tr id="api-key-k1" tabIndex={-1}>
              <td>
                {revoked ? (
                  "Revogada"
                ) : (
                  <RevokeKeyButton id="k1" name="make" returnFocusTo="api-key-k1" />
                )}
              </td>
            </tr>
          </tbody>
        </table>
      );
    }
    const { rerender } = render(<Row revoked={false} />);
    await user.click(screen.getByRole("button", { name: "Revogar a chave make" }));
    await user.click(screen.getByRole("button", { name: "Revogar chave" }));
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    // The page re-renders the row as revoked (revalidatePath): the button unmounts.
    rerender(<Row revoked />);
    expect(document.getElementById("api-key-k1")).toHaveFocus();
  });
});
