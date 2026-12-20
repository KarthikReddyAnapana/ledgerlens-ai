/** Keep unit tests in Node; browser-dependent functionality uses runtime checks. */

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "frontend/src/**/*.test.ts"],
  },
});
