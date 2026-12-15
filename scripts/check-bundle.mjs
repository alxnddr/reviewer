import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RENDERER = join(REPO_ROOT, "out", "renderer");
const INDEX = join(RENDERER, "index.html");

const LAZY_LIBRARIES = [
  {
    name: "mermaid",
    marker: "No diagram type detected",
    loader: "components/MermaidDiagram.tsx",
  },
  {
    name: "reladraw",
    marker: 'unknown statement "',
    loader: "components/document/ReladrawDiagram.tsx",
  },
];

const ABSENT_LIBRARIES = [
  {
    name: "fflate",
    marker: "invalid zip data",
    source: "node_modules/fflate/esm/browser.js",
  },
];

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
    return;
  }
  checked.push(
    `the launch set (${launch.size} file${launch.size === 1 ? "" : "s"} from ` +
      `${roots.join(", ")}) does not contain ${name} (${chunks.join(", ")})`,
  );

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
