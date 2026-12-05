import * as Effect from "effect/Effect";
import { prepareOwnedAntigravityHome } from "./antigravity-owned-home.ts";
const [data, home] = process.argv.slice(2);
Effect.runPromise(prepareOwnedAntigravityHome(data, home, { HOME: home })).then(
  () => console.log("PREPARED"),
  (e) => { console.log("REFUSED", String(e)); process.exitCode = 3; },
);
