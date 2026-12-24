import path from "node:path";
import { fileURLToPath } from "node:url";

// The spike app lives in spike/web but uses the project's node_modules.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export default { turbopack: { root }, outputFileTracingRoot: root, devIndicators: false };
