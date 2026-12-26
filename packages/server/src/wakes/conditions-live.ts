import * as Layer from "effect/Layer";
import { AutoMergesLive } from "../git/auto-merges.ts";
import { BranchHeadsLive } from "./branch-heads.ts";
import { CiJobsLive } from "./ci-stuck.ts";
import { wakeConditionsLayer } from "./condition-sources.ts";
import { InstalledVersionsLive } from "./installed-versions.ts";
import { MachineStateLive } from "./machine.ts";
import { UpstreamReleasesLive } from "./upstream-releases.ts";

/** What a wake can wait for, each read from where the server really finds it. */
export const WakeConditionsLive = wakeConditionsLayer(
  Layer.mergeAll(
    BranchHeadsLive,
    CiJobsLive,
    MachineStateLive,
    AutoMergesLive,
    UpstreamReleasesLive,
    InstalledVersionsLive,
  ),
);
