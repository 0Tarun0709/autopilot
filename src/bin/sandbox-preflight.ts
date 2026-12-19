/** Checks the configured engineering sandbox without claiming or dispatching work. */
import { prepareFixtureBackend } from "../sandbox/provider.js";

try {
  const { provider, image } = await prepareFixtureBackend(
    process.env.SANDBOX_PROVIDER,
    undefined,
    process.env.SANDBOX_DOCKER_IMAGE || undefined,
  );
  console.log(`Sandbox preflight passed: ${provider} (${image})`);
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Sandbox preflight failed",
  );
  process.exitCode = 1;
}
