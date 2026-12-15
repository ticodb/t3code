// Regenerates vendor/renderer.js after a change to src/renderer.browser.ts or the @a2ui versions.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Write the generated bundle beside the build script.
import * as NodeFSP from "node:fs/promises";

import { RENDERER_MODULE_PATH, rendererModuleSource } from "./renderer-bundle.ts";

const source = await rendererModuleSource();
await NodeFSP.writeFile(RENDERER_MODULE_PATH, source);
// oxlint-disable-next-line effecttsgo/global-console -- Report the generated bundle size in this standalone build script.
console.log(`vendor/renderer.js: ${(source.length / 1024).toFixed(0)} KiB`);
