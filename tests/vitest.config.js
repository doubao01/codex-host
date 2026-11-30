import path from "node:path";

import { defineConfig } from "vitest/config";

export default defineConfig({
  root: path.resolve(import.meta.dirname, ".."),
  test: {
    environment: "node",
    include: [
      "packages/**/test/**/*.test.ts",
      "tests/release/**/*.test.mjs",
      "tools/**/*.test.mjs",
    ],
    maxWorkers: 4,
    passWithNoTests: false,
    // On slower machines (4 physical threads) the spawn-heavy probes exceed vitest's
    // 5s default while four workers compete for CPU. 30s is a safety net only; the
    // normal cases still finish in milliseconds.
    testTimeout: 30_000,
  },
});
