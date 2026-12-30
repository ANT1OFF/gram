import { writeFileSync } from "node:fs";

import { cnTablesSource } from "../src/lib/cn-tables-source.ts";

writeFileSync(new URL("../src/lib/cn-tables.gen.ts", import.meta.url), cnTablesSource());
