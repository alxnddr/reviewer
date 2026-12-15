import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

// Anchored on this file, not `process.cwd()` — and via `import.meta.url` rather than
// `import.meta.dirname`, which is the same reason `vite.preview.config.mts` does: Vite's
// esbuild-bundling fallback rewrites `import.meta.url` back to the original config's URL
// and leaves `import.meta.dirname` pointing at wherever the bundle was written.
const ROOT = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  // The renderer's own alias, so a test can import a component the way the component
  // imports its neighbours. Same form as `electron.vite.config.ts`: a bare `@` matches
  // only itself and `@/…`, so scoped packages (`@pierre/diffs`) are left alone.
  resolve: {
    alias: { "@": resolve(ROOT, "src/renderer/src") },
  },
  test: {
    include: ["src/**/*.test.ts", "cli/**/*.test.ts"],
    // The runner starts the reader's command through macOS's /usr/bin/env and walks PATH as
    // macOS's execvp does; GNU env words its failures and finds programs otherwise, so this suite
    // runs on a Mac only (CI's macOS job runs it).
    exclude: [
      ...configDefaults.exclude,
      ...(process.platform === "darwin" ? [] : ["src/main/agent-command/runner.test.ts"]),
    ],
    environment: "node",
    // The CLI suites spawn the distributed bundle; one build before any worker starts keeps
    // parallel files from writing and reading `dist/rvw.js` at the same time.
    globalSetup: ["./cli/bundle.setup.ts"],
    // No test runs Electron, but `electron-store` imports `electron`, which under node answers
    // the binary's path — and Electron 43 downloads the binary on that first import when it is
    // absent, as it is after `bun install` in a fresh checkout or on CI. Three suites importing
    // it at once then race one extraction into `node_modules/electron/dist`, and the losers fail
    // to load ("Electron failed to install correctly"). Naming the path skips the check and the
    // download; nothing reads the path.
    env: { ELECTRON_OVERRIDE_DIST_PATH: resolve(ROOT, "node_modules/electron/dist") },
    // Configured but not enabled: `bun run test:coverage` turns it on. Nothing here fails on the
    // number — there are no thresholds — so charging every `bun run test` ~15% and a hundred lines
    // of table, which push the pass/fail summary off the screen, buys a figure nobody acts on.
    // `include` is the hand-written source: without it v8 reports on every file the run happens to
    // load, which here means the `dist/rvw.js` bundle the CLI suites spawn. `lcov` writes
    // coverage/lcov.info for anything that consumes it (CI upload, editor gutters); `text` is the
    // summary in the terminal.
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      include: ["src/**", "cli/**"],
      exclude: ["**/*.test.ts", "cli/fixtures.ts", "cli/bundle.setup.ts"],
    },
  },
});
