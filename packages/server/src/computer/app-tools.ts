import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { AppToolRegistry } from "../app-tools/registry.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { ComputerScreens } from "./screens.ts";
import { computerTools } from "./tools.ts";

const ComputerToolsLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* AppToolRegistry;
    yield* registry.register(
      computerTools({
        screens: yield* ComputerScreens,
        store: yield* ThreadStore,
        runtimes: yield* ThreadRuntimes,
      }),
    );
  }),
);

/**
 * The `computer` tool, merged with the screens it drives so the handlers that show the screen to
 * a client reach the same ones.
 */
export const ComputerAppToolsLive = ComputerToolsLive.pipe(
  Layer.provideMerge(ComputerScreens.layer),
);
