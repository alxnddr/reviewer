import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// The renderer's Content-Security-Policy and the window's web preferences, held against the
// source, because a weaker one type-checks, lints and passes every runtime test here: the only
// sign of it would be a request that succeeds. The renderer holds no credential (main describes a
// token to it and never hands one over), so this is defence in depth, not the guarantee
// `github/never-submit.test.ts` holds. What it defends: the CSP's `default-src 'self'`, which
// `connect-src` falls back to, is all that stands between renderer code and a `fetch`, an
// `XMLHttpRequest`, a `WebSocket` or an `EventSource` to GitHub or any other host. So:
//
//   - `src/renderer/index.html` is the only HTML under `src/`. electron-vite builds it into
//     `out/renderer/index.html`, the one page `window.ts` loads; `electron-builder.yml` ships only
//     `out/**`; the browser preview (`vite.preview.config.mts`) serves this same file and ships
//     nowhere. It carries exactly one CSP `meta`, before its first script, because a policy
//     applies only to what comes after it.
//   - Each directive's sources are on `ALLOWED_SOURCES` for that directive, each with its reason,
//     and a directive not on the list fails. So `default-src` and `script-src` are `'self'`,
//     `connect-src` can be added only as `'self'`, and no directive names a host, `*`, a scheme
//     (`https:`, `http:`, `ws:`, `wss:`; `data:` only for images) or `'unsafe-eval'`.
//   - main makes one window, with one `webPreferences`: exactly the keys and values in
//     `WEB_PREFERENCES`, so `webSecurity: false`, `allowRunningInsecureContent` or a spread of
//     options from elsewhere fails here.
//
// Not here, because `never-submit.test.ts` refuses them anywhere in main: a session's `webRequest`
// (whose `onHeadersReceived` could rewrite the policy), `appendSwitch` (`--disable-web-security`),
// and Electron's `session` and `protocol`. Not held at all: `form-action`, which does not fall back
// to `default-src`. A form posting to another origin is a navigation, and `window.ts`'s
// `will-navigate` handler cancels every navigation away from the page and hands the address to
// the reader's browser, without the form's body.

const ROOT = realpathSync.native(join(__dirname, "..", ".."));
const SRC = join(ROOT, "src");
const PAGE = join(SRC, "renderer", "index.html");
const MAIN = join(SRC, "main");
const WINDOW_FILE = join(MAIN, "window.ts");

/** What each directive may name, and why. A directive not here, or a source not in its set, is a
 * violation. */
const ALLOWED_SOURCES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  // Everything the page loads, and what every directive not named here falls back to:
  // `connect-src`, `worker-src`, `font-src`, `frame-src`, `object-src` among them.
  ["default-src", new Set(["'self'"])],
  // The bundle and its chunks, from the app's own origin: no inline script, no `eval`.
  ["script-src", new Set(["'self'"])],
  // `'unsafe-inline'` lets the `<style>` block in a mermaid diagram's SVG apply
  // (`MermaidDiagram.tsx`'s header); styling, not script, is what it opens.
  ["style-src", new Set(["'self'", "'unsafe-inline'"])],
  // `data:` for the empty icon this page links (`data:,`) and any small image Vite inlines as a
  // `data:` URL. The one remote host is GitHub's avatars, for the queue's authors (the reader's
  // choice); prose still draws an image as its alt text (`Markdown.tsx`).
  ["img-src", new Set(["'self'", "data:", "https://avatars.githubusercontent.com"])],
  // Absent today, so `default-src` decides; allowed only as the same `'self'`.
  ["connect-src", new Set(["'self'"])],
]);

/** The directives that must be present, each exactly `'self'`. */
const REQUIRED_SELF = ["default-src", "script-src"];

/** The one window's `webPreferences`, key by key, as source text. */
const WEB_PREFERENCES: ReadonlyMap<string, string> = new Map([
  ["preload", 'join(__dirname, "../preload/index.js")'],
  ["contextIsolation", "true"],
  ["nodeIntegration", "false"],
  ["sandbox", "true"],
  ["webviewTag", "false"],
]);

function filesUnder(dir: string, keep: (name: string) => boolean): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...filesUnder(path, keep));
    } else if (keep(entry.name)) {
      found.push(path);
    }
  }
  return found;
}

type CspMeta = { readonly policy: string; readonly index: number };

/** Every `<meta>` whose `http-equiv` is the CSP, with its `content` and where it starts. */
function cspMetas(html: string): CspMeta[] {
  return [...html.matchAll(/<meta\b[^>]*>/giu)].flatMap((match) => {
    const tag = match[0];
    if (!/\bhttp-equiv\s*=\s*["']?content-security-policy["'\s>]/iu.test(tag)) {
      return [];
    }
    const content = /\bcontent\s*=\s*"([^"]*)"/iu.exec(tag)?.[1] ?? "";
    return [{ policy: content, index: match.index }];
  });
}

/** Why a policy is not one the rules above allow, or nothing. */
function policyViolations(policy: string): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const directive of policy.split(";")) {
    const [name, ...sources] = directive.trim().split(/\s+/u).filter(Boolean);
    if (name === undefined) {
      continue;
    }
    const key = name.toLowerCase();
    if (seen.has(key)) {
      problems.push(`${key}: twice`);
    }
    seen.add(key);
    const allowed = ALLOWED_SOURCES.get(key);
    if (allowed === undefined) {
      problems.push(`${key}: not on the list`);
      continue;
    }
    problems.push(
      ...sources.filter((source) => !allowed.has(source)).map((source) => `${key}: ${source}`),
    );
    if (REQUIRED_SELF.includes(key) && sources.join(" ") !== "'self'") {
      problems.push(`${key}: not exactly 'self'`);
    }
  }
  problems.push(...REQUIRED_SELF.filter((key) => !seen.has(key)).map((key) => `${key}: missing`));
  return problems;
}

type WindowOptions = {
  readonly windows: readonly string[];
  readonly preferences: readonly string[];
  readonly problems: readonly string[];
};

/** Where main makes a window and gives one `webPreferences`, across a set of files, and why the
 * one there is not `WEB_PREFERENCES`. */
function windowOptions(files: ReadonlyMap<string, string>): WindowOptions {
  const windows: string[] = [];
  const preferences: string[] = [];
  const problems: string[] = [];
  for (const [path, text] of files) {
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isNewExpression(node) && node.expression.getText(source) === "BrowserWindow") {
        windows.push(path);
      }
      if (
        (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
        node.name.getText(source) === "webPreferences"
      ) {
        preferences.push(path);
        problems.push(...preferenceViolations(node, source));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { windows, preferences, problems };
}

function preferenceViolations(
  node: ts.PropertyAssignment | ts.ShorthandPropertyAssignment,
  source: ts.SourceFile,
): string[] {
  if (!ts.isPropertyAssignment(node) || !ts.isObjectLiteralExpression(node.initializer)) {
    return ["webPreferences: not an object written out"];
  }
  const problems: string[] = [];
  const keys = new Set<string>();
  for (const property of node.initializer.properties) {
    if (!ts.isPropertyAssignment(property)) {
      problems.push(`webPreferences: ${property.getText(source)}`);
      continue;
    }
    const key = property.name.getText(source);
    const value = property.initializer.getText(source);
    keys.add(key);
    if (WEB_PREFERENCES.get(key) !== value) {
      problems.push(`webPreferences: ${key}: ${value}`);
    }
  }
  problems.push(
    ...[...WEB_PREFERENCES.keys()]
      .filter((key) => !keys.has(key))
      .map((key) => `webPreferences: ${key} missing`),
  );
  return problems;
}

/** main's own source, tests aside. */
function mainSources(): Map<string, string> {
  return new Map(
    filesUnder(MAIN, (name) => name.endsWith(".ts") && !name.endsWith(".test.ts")).map((path) => [
      path,
      readFileSync(path, "utf8"),
    ]),
  );
}

describe("the window's page and its policy", () => {
  it("is the only HTML under src/", () => {
    expect(filesUnder(SRC, (name) => /\.html?$/iu.test(name))).toEqual([PAGE]);
  });

  it("carries exactly one CSP, before its first script", () => {
    const html = readFileSync(PAGE, "utf8");
    const metas = cspMetas(html);
    expect(metas.map((meta) => meta.policy)).toEqual([
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://avatars.githubusercontent.com",
    ]);
    const firstScript = html.search(/<script\b/iu);
    expect(firstScript).toBeGreaterThan(metas[0]?.index ?? Number.POSITIVE_INFINITY);
  });

  it("names only the sources on the list, default-src and script-src exactly 'self'", () => {
    for (const meta of cspMetas(readFileSync(PAGE, "utf8"))) {
      expect(policyViolations(meta.policy)).toEqual([]);
    }
  });

  it("refuses a wider policy", () => {
    for (const [policy, problems] of [
      [
        "default-src 'self'; script-src 'self'; connect-src 'self' https://api.github.com",
        ["connect-src: https://api.github.com"],
      ],
      ["default-src 'self'; script-src 'self'; connect-src https:", ["connect-src: https:"]],
      [
        "default-src 'self'; script-src 'self'; connect-src wss: ws: http:",
        ["connect-src: wss:", "connect-src: ws:", "connect-src: http:"],
      ],
      ["default-src *; script-src 'self'", ["default-src: *", "default-src: not exactly 'self'"]],
      [
        "default-src 'self'; script-src 'self' 'unsafe-eval'",
        ["script-src: 'unsafe-eval'", "script-src: not exactly 'self'"],
      ],
      [
        "default-src 'self' api.github.com; script-src 'self'",
        ["default-src: api.github.com", "default-src: not exactly 'self'"],
      ],
      ["script-src 'self'", ["default-src: missing"]],
      ["default-src 'self'", ["script-src: missing"]],
      ["default-src 'self'; script-src 'self'; worker-src 'self'", ["worker-src: not on the list"]],
      [
        "default-src 'self'; script-src 'self'; default-src *",
        ["default-src: twice", "default-src: *", "default-src: not exactly 'self'"],
      ],
    ] as const) {
      expect(policyViolations(policy), policy).toEqual(problems);
    }
    expect(
      cspMetas(
        '<meta http-equiv="Content-Security-Policy" content="a" /><META HTTP-EQUIV=content-security-policy content="b">',
      ).map((meta) => meta.policy),
    ).toEqual(["a", "b"]);
  });
});

describe("the window's web preferences", () => {
  it("are given once, to the one window, exactly as listed", () => {
    const options = windowOptions(mainSources());
    expect(options.windows).toEqual([WINDOW_FILE]);
    expect(options.preferences).toEqual([WINDOW_FILE]);
    expect(options.problems).toEqual([]);
  });

  it("refuses web security turned off, a key left out, or options spread in", () => {
    const text = readFileSync(WINDOW_FILE, "utf8");
    const planted = (from: string, to: string): readonly string[] =>
      windowOptions(new Map([[WINDOW_FILE, text.replace(from, to)]])).problems;
    expect(planted("webviewTag: false,", "webviewTag: false,\n      webSecurity: false,")).toEqual([
      "webPreferences: webSecurity: false",
    ]);
    expect(planted("sandbox: true,", "sandbox: false,")).toEqual([
      "webPreferences: sandbox: false",
    ]);
    expect(planted("      webviewTag: false,\n", "")).toEqual([
      "webPreferences: webviewTag missing",
    ]);
    expect(planted("webviewTag: false,", "webviewTag: false,\n      ...extra,")).toEqual([
      "webPreferences: ...extra",
    ]);
    expect(
      windowOptions(new Map([[join(MAIN, "sample.ts"), "new BrowserWindow({ webPreferences })"]])),
    ).toEqual({
      windows: [join(MAIN, "sample.ts")],
      preferences: [join(MAIN, "sample.ts")],
      problems: ["webPreferences: not an object written out"],
    });
  });
});
