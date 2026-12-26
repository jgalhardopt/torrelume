import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: {
    tsconfigPaths: true,
    alias: {
      // Next resolves the bare `server-only` guard itself; under Vitest it has to
      // point somewhere, so server modules stay unit-testable.
      "server-only": fileURLToPath(new URL("./src/test/server-only.ts", import.meta.url)),
    },
  },
  test: {
    globals: true,
    // Some tests simulate hours of traffic: 5 s (the default) is too short for a slow or busy machine.
    testTimeout: 20_000,
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    exclude: ["node_modules/**", ".next/**", "e2e/**"],
    css: true,
  },
});
