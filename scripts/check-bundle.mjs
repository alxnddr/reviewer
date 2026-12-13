import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Asserts on the *built* renderer — what `electron-vite build` actually emitted under
// `out/renderer`, not what the source says it should. Run it after a build:
//
//   bun run build && bun run check:bundle
//
// One claim, about each of two libraries: **a review with no diagram of that kind never loads
// it.** Mermaid is the largest dependency in the renderer (its core chunk is over a megabyte and
// its `elk` layout another three), and the whole case for shipping it rested on nobody paying for
// it who did not open a diagram. reladraw (the ```reladraw fence) is smaller, but the same bargain
// was made for it: it is drawn by a lazy `import("reladraw")` in one file and nowhere else.
//
// `MermaidDiagram.test.ts` and `ReladrawDiagram.test.ts` already hold the *source* to that — one
// `import(…)` each, no static import anywhere in `src/` (and `src/shared/reladraw.ts`, which both
// the CLI and the window draw through, takes the library as an argument for exactly this
// reason). This holds the *artifact*, because the property is the
// bundler's to break without a line of `src/` changing: a `manualChunks` entry, an
// `optimizeDeps`/`inlineDynamicImports` flip, or a second package that imports a library
// statically would each fold it into what the window loads at launch, and every
// source test would stay green. It is a script behind a build rather than a vitest case for
// the reason `check-package.mjs` is: the suite does not build the renderer (sixteen seconds,
// against a suite that runs in a few), and a test that silently skips when `out/` is absent
// or stale asserts nothing.
//
// A runtime probe was tried first and does not work: under `file://`,
// `performance.getEntriesByType("resource")` lists no script at all, so "the chunk was not
// fetched" and "the API saw nothing" are the same observation.
//
// How it decides, without executing anything:
//
//   1. The *launch set* is `index.html`'s module scripts and modulepreload links, closed over
//      **static** imports (`import … from "./x.js"`, `import "./x.js"`, `export … from`).
//      That is exactly what the window fetches before any code runs. A dynamic `import(` is
//      not followed — it is the one edge that is allowed to lead to a lazy library.
//   2. A library's code is recognized by a sentence, not by a file name: Vite names chunks
//      after whatever it likes, and `mermaid-*.js` in this build is *Shiki's grammar for
//      highlighting mermaid source*, which belongs in nobody's way. The marker is a
//      user-facing error string out of the library — a minifier renames identifiers, never
//      string literals (nor the text of a template literal).
//   3. The marker must be found somewhere. If it is found nowhere the check has gone blind
//      (the library reworded the sentence, or stopped shipping), and says so instead of passing.
//
// A second claim, about the zip code: **nothing the window loads, at launch or later, holds
// fflate.** A `.reviewer.zip` is read and written only in main and the CLI
// (`src/shared/node/review-store/zip.ts`), because a zip from anyone is parsed by hand there under
// caps a renderer has no business re-implementing, and because `tsconfig.web.json` excludes
// `src/shared/node/`. That exclusion holds the source; this holds the artifact, for the same
// reason as above: a renderer dependency that bundles its own copy of fflate would pass every
// typecheck. Its marker is looked for in every chunk, and must be found in fflate's own build, or
// the check says it has gone blind.

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RENDERER = join(REPO_ROOT, "out", "renderer");
const INDEX = join(RENDERER, "index.html");

/** The libraries the window may load only lazily, each with the sentence it is recognized by and
 * the one file in `src/` allowed to `import(` it. */
const LAZY_LIBRARIES = [
  {
    name: "mermaid",
    // A string literal out of mermaid's `detectType`, thrown when a text names no diagram.
    marker: "No diagram type detected",
    loader: "components/MermaidDiagram.tsx",
  },
  {
    name: "reladraw",
    // The head of the template literal reladraw's parser throws on a statement it does not know
    // (`parser.js`: unknown statement "${word}").
    marker: 'unknown statement "',
    loader: "components/document/ReladrawDiagram.tsx",
  },
];

/** Libraries no chunk of the window may hold at all, each with the sentence it is recognized by
 * and the file of its own build that must hold that sentence. */
const ABSENT_LIBRARIES = [
  {
    name: "fflate",
    // fflate's error for bytes its unzip cannot read, a string literal in its browser build.
    marker: "invalid zip data",
    source: "node_modules/fflate/esm/browser.js",
  },
];

// A static import or re-export of a relative chunk, minified or not. The run between the
// keyword and the specifier may hold bindings but never a parenthesis, which is what keeps
// `import("./x.js")` out; `[\s{*"']` after the keyword keeps `importScripts` and
// `import.meta` out.
const STATIC_EDGE =
  /(?:^|[;}\n])\s*(?:import|export)(?=[\s{*"'])[^"'()]*?["'](?<spec>\.{1,2}\/[^"']+)["']/gu;
const DYNAMIC_EDGE = /\bimport\(\s*["'](?<spec>\.{1,2}\/[^"']+)["']\s*\)/gu;
const HTML_ROOT =
  /<(?:script\b[^>]*\bsrc|link\b[^>]*\brel="modulepreload"[^>]*\bhref)="(?<spec>[^"]+\.js)"/gu;

const problems = [];
const checked = [];

function finish() {
  console.log("\nBuilt renderer — out/renderer");
  for (const line of checked) {
    console.log(`  ✓ ${line}`);
  }
  for (const line of problems) {
    console.log(`  ✗ ${line}`);
  }
  if (problems.length > 0) {
    console.error("\nThe built renderer is not what it should be — see above.\n");
    process.exitCode = 1;
    return;
  }
  console.log("");
}

/** `out/renderer`-relative posix path of what `spec` names from inside `from`. */
function resolveSpec(from, spec) {
  return posix.normalize(posix.join(posix.dirname(from), spec));
}

function edges(file, pattern) {
  const text = readFileSync(join(RENDERER, file), "utf8");
  return [...text.matchAll(pattern)]
    .map((match) => resolveSpec(file, match.groups.spec))
    .filter((target) => existsSync(join(RENDERER, target)));
}

function check() {
  if (!existsSync(INDEX)) {
    problems.push("out/renderer/index.html is missing. Build first: bun run build");
    return;
  }

  const roots = [...readFileSync(INDEX, "utf8").matchAll(HTML_ROOT)].map((match) =>
    posix.normalize(match.groups.spec),
  );
  if (roots.length === 0) {
    problems.push("index.html names no module script — nothing to walk from");
    return;
  }

  const launch = new Set();
  const queue = [...roots];
  while (queue.length > 0) {
    const file = queue.pop();
    if (launch.has(file) || !existsSync(join(RENDERER, file))) {
      continue;
    }
    launch.add(file);
    queue.push(...edges(file, STATIC_EDGE));
  }

  const scripts = readdirSync(join(RENDERER, "assets"))
    .filter((name) => name.endsWith(".js"))
    .map((name) => `assets/${name}`);
  const texts = new Map(scripts.map((file) => [file, readFileSync(join(RENDERER, file), "utf8")]));
  for (const library of LAZY_LIBRARIES) {
    checkLazy(library, launch, roots, texts);
  }
  for (const library of ABSENT_LIBRARIES) {
    checkAbsent(library, texts);
  }
}

function checkAbsent({ name, marker, source }, texts) {
  const own = join(REPO_ROOT, source);
  if (!existsSync(own) || !readFileSync(own, "utf8").includes(marker)) {
    problems.push(
      `${source} does not contain ${JSON.stringify(marker)} — the marker this check recognizes ` +
        `${name} by is gone, so it can no longer see what it guards. Pick a new string literal out of it.`,
    );
    return;
  }
  const chunks = [...texts].filter(([, text]) => text.includes(marker)).map(([file]) => file);
  if (chunks.length > 0) {
    problems.push(
      `${name} is in the window's chunks (${chunks.join(", ")}): zip code belongs to main and ` +
        "the CLI only (src/shared/node/review-store/zip.ts).",
    );
    return;
  }
  checked.push(`no chunk under out/renderer/assets holds ${name} (${texts.size} scripts)`);
}

function checkLazy({ name, marker, loader }, launch, roots, texts) {
  const chunks = [...texts].filter(([, text]) => text.includes(marker)).map(([file]) => file);
  if (chunks.length === 0) {
    problems.push(
      `no chunk under out/renderer/assets contains ${JSON.stringify(marker)} — the ` +
        `marker this check recognizes ${name} by is gone, so it can no longer see what it ` +
        `guards. Pick a new string literal out of node_modules/${name}/dist.`,
    );
    return;
  }

  const atLaunch = chunks.filter((file) => launch.has(file));
  if (atLaunch.length > 0) {
    problems.push(
      `${name} is in what the window loads at launch (${atLaunch.join(", ")}): something ` +
        "imports it statically, or the bundler was told to fold it in. It must be reachable " +
        `only through the \`import("${name}")\` in ${loader}.`,
    );
    // Whether it is *also* reached lazily is not worth asking of a build that already loads
    // it eagerly — the answer would be noise under the line that matters.
    return;
  }
  checked.push(
    `the launch set (${launch.size} file${launch.size === 1 ? "" : "s"} from ` +
      `${roots.join(", ")}) does not contain ${name} (${chunks.join(", ")})`,
  );

  // The other half: kept out of the launch set by being *lazy*, not by being unreachable. A
  // build that dropped the dynamic edge would pass the assertion above and draw nothing.
  const lazily = [...launch].filter((file) =>
    edges(file, DYNAMIC_EDGE).some((target) => chunks.includes(target)),
  );
  if (lazily.length === 0) {
    problems.push(
      `nothing in the launch set reaches ${chunks.join(", ")} through a dynamic import( — ` +
        `a ${name} fence would have no way to load the library`,
    );
  } else {
    checked.push(`${lazily.join(", ")} reaches ${name} through a dynamic import(`);
  }
}

check();
finish();
