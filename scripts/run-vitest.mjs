/** Resolve and launch Vitest with Windows path normalization for its worker modules. */

import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// Normalize Windows drive-letter casing before Vitest loads its worker modules.
if (process.platform === "win32") process.chdir(realpathSync.native(process.cwd()));

const require = createRequire(import.meta.url);
const vitestDirectory = dirname(realpathSync.native(require.resolve("vitest/package.json")));
await import(pathToFileURL(join(vitestDirectory, "vitest.mjs")).href);
