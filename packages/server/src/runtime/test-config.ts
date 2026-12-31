import * as Duration from "effect/Duration";
import type { ServerConfigShape } from "../config.ts";

/** Defaults for suites that do not need the runtime, fake agents or database. */
export const TEST_CONFIG: ServerConfigShape = {
  dataDir: "/nonexistent/gram-test",
  databaseFile: ":memory:",
  port: 0,
  webRoot: undefined,
  extraOrigins: [],
  idleEvictAfter: Duration.minutes(15),
  interruptWatchdog: Duration.seconds(5),
};
