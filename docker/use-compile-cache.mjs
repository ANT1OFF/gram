// Loaded before the server in the image (`node --import`): takes the compiled code that
// `build-compile-cache.mjs` left when the image was built, so a start doesn't compile some 3,000
// modules again. Read-only, and not an environment variable, which the agents' own Node programs
// would inherit. Node compiles what the folder doesn't hold or was compiled by another version.
import { enableCompileCache } from "node:module";

enableCompileCache({ directory: "/opt/gram-compile-cache", readOnly: true });
