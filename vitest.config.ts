import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Some tests start git and node several times: 6.7 s on GitHub's Intel Mac, 1 s here.
    testTimeout: 30_000,
  },
});
