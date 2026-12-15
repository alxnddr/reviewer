import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(REPO_ROOT, "dist");

// Stubbed: the icon search words hold "authorization", which no-github-credentials.test.ts forbids in the bundle.
const LUCIDE_TAGS = /[\\/]node_modules[\\/]reladraw[\\/]dist[\\/]lucide-tags\.js$/u;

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

// mermaid only parses here, never lays out, so its layout engines are stubbed out of the bundle.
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

const APP_MAIN = join("src", "main") + sep;
const appInputs = Object.keys(result.metafile?.inputs ?? {}).filter((input) =>
  relative(REPO_ROOT, resolve(input)).startsWith(APP_MAIN),
);

const missedEngines = LAYOUT_ENGINES.filter((name) => !enginesStubbed.has(name));
const size = result.outputs[0]?.size ?? 0;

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
