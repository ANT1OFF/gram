import { createCn, type CnFunction } from "cn/engine";

import tables from "./cn-tables.gen";

/**
 * Tailwind class merging that knows Gram's tokens (`cn-config.ts`). The tables it merges by are
 * compiled ahead of time: after a change to the tokens or to `cn`, run
 * `bun run --cwd apps/web cn:tables`.
 */
export const cn: CnFunction = createCn(tables);
