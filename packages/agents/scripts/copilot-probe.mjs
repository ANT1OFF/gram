// The owner's live check of the Copilot harness (`src/copilot/probe.ts`). Run it as the PR says:
// with `env -i` and HOME pointed at a scratch folder, so neither it nor the runtime sees a token.
import { runCopilotProbe } from "../src/copilot/probe.ts";

await runCopilotProbe();
