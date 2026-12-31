import * as Layer from "effect/Layer";
import { NumberGoalAppToolsLive } from "../goals/number-goal-tools.ts";
import { VerifyAppToolsLive } from "../verify/verify-tools.ts";
import { WrapUpAppToolsLive } from "./wrap-up-tool.ts";

/** The tools a thread checks, measures and ends its own work with. */
export const OwnWorkAppToolsLive = Layer.mergeAll(
  VerifyAppToolsLive,
  NumberGoalAppToolsLive,
  WrapUpAppToolsLive,
);
