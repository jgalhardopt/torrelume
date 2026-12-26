/**
 * Vitest stand-in for the bare `server-only` specifier.
 *
 * Next aliases `server-only` to a module that throws when it is pulled into a client
 * bundle. Vitest has no such alias, so importing a server module (e.g.
 * `src/lib/data/loaders.ts`) from a unit test would fail to resolve. `vitest.config.mts`
 * points the specifier here instead, which is deliberately empty.
 */
export {};
