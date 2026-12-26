import { afterEach, describe, expect, it, vi } from "vitest";
import { dbErrorMessage, storageErrorMessage } from "./error-message";

describe("dbErrorMessage", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  afterEach(() => log.mockClear());

  it("never puts PostgREST's English on screen, and logs it for the server", () => {
    const message = dbErrorMessage({
      code: "23505",
      message: 'duplicate key value violates unique constraint "tags_slug_key"',
    });
    expect(message).toBe("Já existe um registo com esses dados.");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("duplicate key value"));
  });

  it("chooses the sentence by code, with a generic one for the rest", () => {
    expect(
      dbErrorMessage({ code: "42501", message: "new row violates row-level security" }),
    ).toMatch(/Sem permissão/);
    expect(dbErrorMessage({ code: "PGRST301", message: "JWT expired" })).toMatch(/Sem permissão/);
    expect(dbErrorMessage({ code: "23503", message: "fk" })).toMatch(/já não existe/);
    expect(dbErrorMessage({ message: "fetch failed" })).toBe(
      "A base de dados não aceitou a operação. Tenta novamente daqui a pouco.",
    );
    expect(dbErrorMessage(null)).toMatch(/Tenta novamente/);
  });
});

describe("storageErrorMessage", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  afterEach(() => log.mockClear());

  const SENTENCE =
    "O armazenamento de ficheiros não aceitou a operação. Tenta novamente daqui a pouco.";

  it("names the file storage, never the database, and logs the original with its status", () => {
    const message = storageErrorMessage({
      message: "The resource was not found",
      status: 404,
      statusCode: "404",
    });
    expect(message).toBe(SENTENCE);
    expect(message).not.toMatch(/base de dados/);
    expect(log).toHaveBeenCalledWith("torrelume storage: 404 The resource was not found");
  });

  it("falls back to the numeric status, and is safe with no error at all", () => {
    expect(storageErrorMessage({ message: "fetch failed", status: 503 })).toBe(SENTENCE);
    expect(log).toHaveBeenCalledWith("torrelume storage: 503 fetch failed");
    log.mockClear();
    expect(storageErrorMessage(null)).toBe(SENTENCE);
    expect(log).not.toHaveBeenCalled();
  });
});
