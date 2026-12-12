import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// `bun run build:cli`: bundles `cli/index.ts` into the single-file `dist/rvw.js` and writes the
// `{"type":"module"}` manifest that travels beside it (`electron-builder.yml`'s extraResources
// says why the manifest ships). Run under bun — `Bun.build` is the bundler `bun build` is the
// command-line face of — because the one thing the command line cannot say is the plugins below.
//
// **reladraw's icon search tags are left out of the bundle.** `rvw` gates ```reladraw fences
// (`cli/diagrams.ts`), so reladraw is bundled whole, and reladraw imports `lucide-tags.js`: every
// Lucide icon's search words (330 KB of `…;authentication;authorization;passkey;…`), read for one
// thing only — suggesting an icon when a name is misspelt (`mobile` → `smartphone`). Here it is an
// empty index, so `rvw` suggests by spelling and containment alone (`databse` → `database`,
// `phone` → `smartphone`); whether a diagram draws, and every finding about it, is unchanged,
// because no draw reads the tags. Two reasons, both stated so the stub is not mistaken for a
// third: a third off the bundle's added weight, and `cli/no-github-credentials.test.ts`, which
// holds the shipped bundle to never containing the word `authorization` — the shape a credential
// header would leave — and which a list of icon search words would otherwise trip. That test was
// not loosened for it: what ships is held to the same rule, and genuinely carries no such word.
//
// **mermaid's layout engines are left out, and the bundle is minified.** `rvw` gates ```mermaid
// fences by parsing them (`cli/diagrams.ts` says why that is sound under node), and mermaid folded
// into one file is ~11 MB, most of it engines that lay a diagram out and that a parse never runs:
// elkjs (3.1 MB), cytoscape with its two layouts (1.3 MB), katex (0.5 MB, for math in labels).
// Each is replaced by a stub that throws if it is ever called — and carries a no-op `use`, because
// mermaid's architecture diagram registers a cytoscape layout (`cytoscape.use(fcose)`) when its
// module loads, which a parse does. Whitespace and syntax are minified; identifiers are not, so a
// stack trace from `rvw` still names its functions. Measured on mermaid 12.0.0: unminified with
// the stubs, 7.8 MB; minified without them, 7.4 MB; both, 5.9 MB against 2.1 MB before mermaid
// was gated. `MAX_BUNDLE_BYTES` holds that line: a mermaid bump that pulls in another engine
// fails the build here, by size, rather than quietly doubling what every `rvw` run parses.
// `cli/diagrams.test.ts` runs the shipped bundle over every diagram kind, so a stub a parse does
// reach fails a test, not an author.
//
// **No module of the app's main process is bundled.** `cli/no-github-credentials.test.ts` holds the
// shipped bundle to that, and once read it off `bun build`'s `// <path>` markers; minifying erases
// them, so the build reads its own inputs instead (`metafile`) and refuses a bundle that took one
// from `src/main/` — the one place `rvw` would find a GitHub transport or a token.
//
// The shebang must stay `#!/usr/bin/env node` (CLAUDE.md, The CLI): the entry's own first line is
// carried into the bundle, and a `bun` one would make it a bun-only artifact.

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(REPO_ROOT, "dist");

/** The one module replaced, by its path inside the installed package. */
const LUCIDE_TAGS = /[\\/]node_modules[\\/]reladraw[\\/]dist[\\/]lucide-tags\.js$/u;

/** Whether the stub was applied. A filter that matches nothing is silent — a reladraw bump that
 * moves or renames `dist/lucide-tags.js` would bundle the whole tag list again, and the first sign
 * would be an `authorizationHeader` failure in `cli/no-github-credentials.test.ts`, far from its
 * cause. So the build fails here instead, naming the module it expected to replace. */
let iconTagsStubbed = false;

const withoutIconTags = {
  name: "reladraw-without-icon-tags",
  setup(build) {
    build.onLoad({ filter: LUCIDE_TAGS }, () => {
      iconTagsStubbed = true;
      return { contents: "export const LUCIDE_TAGS = {};\n", loader: "js" };
    });
  },
};

/** The layout engines mermaid imports and a parse never runs, by the specifier mermaid imports
 * them by. Every one must be met, for the reason `iconTagsStubbed` must: a name that no longer
 * matches is a list that has gone stale against the mermaid it was written for. */
const LAYOUT_ENGINES = ["elkjs", "cytoscape", "cytoscape-cose-bilkent", "cytoscape-fcose", "katex"];
const LAYOUT_ENGINE = /^(?<name>elkjs|cytoscape(?:-cose-bilkent|-fcose)?|katex)(?:\/.*)?$/u;
const enginesStubbed = new Set();

const withoutLayoutEngines = {
  name: "mermaid-without-layout-engines",
  setup(build) {
    build.onResolve({ filter: LAYOUT_ENGINE }, (args) => ({
      path: LAYOUT_ENGINE.exec(args.path)?.groups?.name ?? args.path,
      namespace: "rvw-absent-engine",
    }));
    build.onLoad({ filter: /.*/u, namespace: "rvw-absent-engine" }, (args) => {
      enginesStubbed.add(args.path);
      return {
        contents: [
          "function absent() {",
          `  throw new Error(${JSON.stringify(`rvw does not bundle ${args.path}: it parses mermaid, and never lays a diagram out`)});`,
          "}",
          "absent.use = () => undefined;",
          "export default absent;",
          "",
        ].join("\n"),
        loader: "js",
      };
    });
  },
};

/** The most `dist/rvw.js` may weigh — 5.9 MB measured, with room for ordinary growth. */
const MAX_BUNDLE_BYTES = 6_500_000;

const result = await Bun.build({
  entrypoints: [join(REPO_ROOT, "cli", "index.ts")],
  target: "node",
  outdir: DIST,
  naming: "rvw.js",
  plugins: [withoutIconTags, withoutLayoutEngines],
  minify: { whitespace: true, syntax: true, identifiers: false },
  metafile: true,
});

/** The directory no input may come from: the app's main process. */
const APP_MAIN = join("src", "main") + sep;
const appInputs = Object.keys(result.metafile?.inputs ?? {}).filter((input) =>
  relative(REPO_ROOT, resolve(input)).startsWith(APP_MAIN),
);

const missedEngines = LAYOUT_ENGINES.filter((name) => !enginesStubbed.has(name));
const size = result.outputs[0]?.size ?? 0;

/** Refuse what `Bun.build` has already written: a bundle that failed a check must not be left to
 * be run or shipped. */
function refuse(message) {
  console.error(`build-cli: ${message}`);
  rmSync(join(DIST, "rvw.js"), { force: true });
  process.exitCode = 1;
}

if (result.success && result.metafile === undefined) {
  refuse("Bun.build wrote no metafile, so the bundle's inputs cannot be checked for src/main/.");
} else if (result.success && appInputs.length > 0) {
  refuse(`the bundle takes modules of the app's main process: ${appInputs.join(", ")}`);
} else if (result.success && !iconTagsStubbed) {
  refuse(
    "reladraw's icon tag list (node_modules/reladraw/dist/lucide-tags.js) was not found to stub — " +
      "did a reladraw bump move it? Update LUCIDE_TAGS in scripts/build-cli.mjs; the bundle would otherwise carry the whole list.",
  );
} else if (result.success && missedEngines.length > 0) {
  refuse(
    `mermaid no longer imports ${missedEngines.join(", ")} — update LAYOUT_ENGINES in scripts/build-cli.mjs to what it does import.`,
  );
} else if (result.success && size > MAX_BUNDLE_BYTES) {
  refuse(
    `dist/rvw.js is ${(size / 1_000_000).toFixed(2)} MB, over ${(MAX_BUNDLE_BYTES / 1_000_000).toFixed(1)} MB — ` +
      "did a mermaid or reladraw bump pull in another engine? Stub it (LAYOUT_ENGINES) or raise the budget deliberately.",
  );
} else if (result.success) {
  chmodSync(join(DIST, "rvw.js"), 0o755);
  writeFileSync(join(DIST, "package.json"), '{"type":"module"}\n');
  console.log(`dist/rvw.js  ${(size / 1_000_000).toFixed(2)} MB`);
} else {
  for (const log of result.logs) {
    console.error(log);
  }
  process.exitCode = 1;
}
