import { addressNote } from "./address-watch";
import { applyDemoEnvironment, demoEnvironmentProblems, demoEnvironmentRefusal } from "./env";
import { blockNetwork } from "./network";

/** Start of a demo server: check the settings, close the network, then fill in the placeholders. */
export function startDemo(): void {
  // `process.env` as an object: naming a variable here would read the value the build inlined.
  const env = process.env as Record<string, string | undefined>;
  const problems = demoEnvironmentProblems(env);
  if (problems.length > 0) {
    // Not a thrown error: Next would keep the process up and answer 500 to everything.
    console.error(demoEnvironmentRefusal(problems));
    process.exit(1);
  }
  blockNetwork();
  applyDemoEnvironment(env);
  console.info(addressNote(env));
}
