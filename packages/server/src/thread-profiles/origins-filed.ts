import { Proc } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ServerConfig } from "../config.ts";
import { KeptState } from "../persistence/kept-store.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { fileOriginsAgain } from "./repositories.ts";

/** `fileOriginsAgain` for the projects of a server whose state is in a store. */
export const OriginsFiledLive = Layer.effectDiscard(
  Effect.gen(function* () {
    if ((yield* KeptState) === undefined) return;
    const { dataDir } = yield* ServerConfig;
    const { listProjects } = yield* ThreadStore;
    yield* fileOriginsAgain(yield* Proc, dataDir, yield* listProjects);
  }),
);
