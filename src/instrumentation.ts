import { DEMO_MODE } from "./lib/demo/flag";

/**
 * Runs once, before the server answers its first request. Only a demo build does anything here:
 * it refuses to start next to real settings, and closes the way out to the network.
 */
export async function register(): Promise<void> {
  if (!DEMO_MODE || process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startDemo } = await import("./lib/demo/start");
  startDemo();
}
