import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const ROOT = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: { "@": resolve(ROOT, "src/renderer/src") },
  },
  test: {
    include: ["src/**/*.test.ts", "cli/**/*.test.ts"],
    exclude: [
      ...configDefaults.exclude,
      ...(process.platform === "darwin"
        ? []
        : [
            "src/main/agent-command/runner.test.ts",
            "src/main/agent-command/runner-shells.test.ts",
          ]),
    ],
    environment: "node",
    globalSetup: ["./cli/bundle.setup.ts"],
    env: { ELECTRON_OVERRIDE_DIST_PATH: resolve(ROOT, "node_modules/electron/dist") },
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      include: ["src/**", "cli/**"],
      exclude: ["**/*.test.ts", "cli/fixtures.ts", "cli/bundle.setup.ts"],
    },
  },
});
