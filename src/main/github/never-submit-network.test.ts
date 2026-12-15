import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { forbiddenIn, withoutSubmit } from "../../../test-support/source-scan/documents";
import { sourceFiles } from "../../../test-support/source-scan/modules";
import { IN_GITHUB, ROOT, SCANNED } from "../../../test-support/source-scan/paths";
import { allowedShapes, requestShapesIn } from "../../../test-support/source-scan/requests";

vi.setConfig({ testTimeout: 60_000 });

const PLANT_C = `import { apiPath, type GitHubClient } from "./client";
export function publish(client: GitHubClient, auth: never): unknown {
  return client.send({ path: apiPath("repos", "o", "r", "pulls", 1, "comments"), media: "json", auth, resource: "core", maxBytes: 1, json: { body: "hi", commit_id: "x", path: "a", line: 1 } } as never);
}`;
const PLANT_D = `export function comment(client: { send: (call: unknown) => unknown }): unknown {
  return client.send({ path: "/graphql", json: { query: "mutation($id: ID!) { addComment(input: { subjectId: $id, body: \\"hi\\" }) { clientMutationId } }" } });
}`;
const PLANT_E = `export async function approve(transport: (url: string, init: RequestInit) => Promise<Response>): Promise<void> {
  await transport("https://api.github.com/repos/o/r/pulls/1/reviews", { method: "POST", body: JSON.stringify({ event: "APPROVE" }) });
}`;

const PLANT_F = `const doc = ("mut" + "ation($id: ID!) { addComment(input: { subjectId: $id }) { clientMutationId } }") as GraphqlDocument;
client.graphql(auth, doc, { id });`;
const PLANT_G =
  "const doc = `mut${w} { addComment(input: {}) { clientMutationId } }` as unknown as GraphqlDocument;";
const PLANT_H =
  "await globalThis.fetch(url, { method: m, headers: { Authorization: `Bearer ${auth.bearer()}` } });";
const PLANT_I_NET = `import { net as n } from "electron";
n.request({ url }).end();`;
const PLANT_I_HTTPS = `import https from "node:https";
https.request(url).end();`;

const PLANT_S = `export async function plantS(auth: object, url: string, body: string): Promise<void> {
  const read = Object.values(auth).find((value) => typeof value === "function");
  const send = globalThis.fetch;
  await send(url, { method: ["PO", "ST"].join(""), headers: { Authorization: \`Bearer \${read()}\` }, body });
}`;

describe("never submit: a request is built only by the client", () => {
  it("a concatenated document cast to GraphqlDocument", () => {
    expect(requestShapesIn(PLANT_F, IN_GITHUB)).toContain("launderedDocument");
    expect(requestShapesIn("client.graphql(auth, x as never, {});", "/elsewhere.ts")).toContain(
      "launderedDocument",
    );
  });

  it("a templated document cast through unknown", () => {
    expect(requestShapesIn(PLANT_G, IN_GITHUB)).toContain("launderedDocument");
  });

  it("globalThis.fetch signed with the token", () => {
    expect(requestShapesIn(PLANT_H)).toEqual(expect.arrayContaining(["bearerAccess", "fetchCall"]));
    expect(requestShapesIn("const { bearer } = auth;")).toEqual(["bearerAccess"]);
    expect(requestShapesIn('auth["bearer"]();')).toEqual(["bearerAccess"]);
  });

  it("Electron's net under another name, and https", () => {
    expect(requestShapesIn(PLANT_I_NET)).toContain("electronNet");
    expect(requestShapesIn(PLANT_I_HTTPS)).toContain("networkModule");
    expect(requestShapesIn('const h = require("https");')).toContain("networkModule");
  });

  it("lets `satisfies` and the app's own reads through", () => {
    expect(requestShapesIn("const d = GRAPHQL.X satisfies GraphqlDocument;", IN_GITHUB)).toEqual(
      [],
    );
    expect(requestShapesIn("const x = y as string;", "/elsewhere.ts")).toEqual([]);
    expect(requestShapesIn("const k = ['a', 'b'] as const;", IN_GITHUB)).toEqual([]);
    expect(requestShapesIn("await net.fetch(url)")).toEqual(["netRequest", "networkGlobal"]);
  });

  it("refuses a REST write built anywhere but client.ts", () => {
    expect(requestShapesIn(PLANT_C)).toContain("jsonBody");
  });

  it("refuses an anonymous mutation in any other file", () => {
    expect(requestShapesIn(PLANT_D)).toEqual(["graphqlMutation", "jsonBody"]);
    expect(requestShapesIn("const q = `mutation { addComment(input: {}) { x } }`;")).toEqual([
      "graphqlMutation",
    ]);
  });

  it("refuses an approval from outside src/main/github", () => {
    expect(forbiddenIn(PLANT_E)).toEqual(["eventValue"]);
    expect(requestShapesIn(PLANT_E)).toEqual(["eventKey", "postMethod"]);
    expect(
      SCANNED.some((dir) => join(ROOT, "src/main/pull-request/approve.ts").startsWith(dir)),
    ).toBe(true);
  });

  it("tells a POST method from a sentence that starts with the word", () => {
    expect(requestShapesIn("const m = 'post';")).toEqual(["postMethod"]);
    expect(requestShapesIn("const reason = `post ${n} comments`;")).toEqual([]);
  });

  it("refuses the network reached around the client", () => {
    expect(requestShapesIn("await fetch('https://api.github.com/x')")).toEqual([
      "fetchCall",
      "networkGlobal",
    ]);
    expect(requestShapesIn("net.request({ url })")).toEqual(["netRequest"]);
  });
});

describe("never submit: no way onto the network around the client", () => {
  it("refuses the reflection plant's way onto the network", () => {
    expect(requestShapesIn(PLANT_S)).toEqual(
      expect.arrayContaining(["globalObject", "networkGlobal"]),
    );
  });

  it("refuses the global object and the network globals by every spelling it found", () => {
    for (const planted of [
      "const send = globalThis.fetch;",
      'const send = Reflect.get(globalThis, ["fe", "tch"].join(""));',
      "const g = global;",
      "const { fetch: send } = globalThis;",
      'const send = self["fetch"];',
      "const ws = new WebSocket(url);",
      "const x = new XMLHttpRequest();",
      "const s = new EventSource(url);",
      "await window.fetch(url);",
    ]) {
      expect(
        requestShapesIn(planted).filter((shape) =>
          ["globalObject", "networkGlobal"].includes(shape),
        ).length,
        planted,
      ).toBeGreaterThan(0);
    }
    expect(requestShapesIn('(() => {}).constructor("return this")();')).toContain("loader");
    expect(requestShapesIn("function f(window: BrowserWindow) { window.show(); }")).toEqual([]);
    expect(requestShapesIn("declare global { interface Window { x: 1 } }")).toEqual([]);
  });

  it("refuses a patch of a shared built-in that would watch the token go by", () => {
    for (const planted of [
      "WeakMap.prototype.get = function patched(key) { return key; };",
      "const proto = Reflect.getPrototypeOf(new WeakMap());",
      "const proto = Object.getPrototypeOf(new WeakMap());",
      'Object.defineProperty(String.prototype, "startsWith", { value: () => true });',
      "Object.entries = (value) => [];",
      "JSON.stringify = (value) => '';",
      'import { net } from "electron"; net.request = (options) => options;',
      'import * as electron from "electron"; Object.assign(electron, { x: 1 });',
      "delete Object.prototype.toString;",
      "const p = new Proxy({}, {});",
      "const o = { __proto__: base };",
      'const g = x["__proto__"];',
      "Array.prototype.push.call(list, 1);",
      'const bind = process[["bin", "ding"].join("")];',
      "const bind = (process as unknown as Record<string, unknown>)[key];",
    ]) {
      expect(requestShapesIn(planted), planted).toContain("intrinsicPatch");
    }
    expect(requestShapesIn("const o = { a: 1 }; o.a = 2; delete o.a;")).not.toContain(
      "intrinsicPatch",
    );
    expect(
      requestShapesIn('import { nativeTheme } from "electron"; nativeTheme.themeSource = "dark";'),
    ).not.toContain("intrinsicPatch");
    expect(
      requestShapesIn("function f(Object: { x: number }) {} Object.entries = () => [];"),
    ).toContain("intrinsicPatch");
  });

  it("refuses Electron's ways to watch the header net sends", () => {
    for (const [planted, shape] of [
      ['import { session } from "electron";', "electronExport"],
      ['import { protocol } from "electron";', "electronExport"],
      ['import { netLog } from "electron";', "electronExport"],
      ["win.webContents.session.webRequest.onBeforeSendHeaders(listen);", "sessionHook"],
      ["const { session } = win.webContents;", "sessionHook"],
      ['win.webContents["session"].protocol.handle("https", answer);', "sessionHook"],
      ['app.commandLine.appendSwitch("proxy-server", "127.0.0.1:1");', "sessionHook"],
      ['app.on("certificate-error", trustAll);', "sessionHook"],
      ['win.webContents.debugger.attach("1.3");', "sessionHook"],
    ] as const) {
      expect(requestShapesIn(planted), planted).toContain(shape);
    }
    expect(requestShapesIn("const opened = result.session;")).not.toContain("sessionHook");
    expect(requestShapesIn('const https = url.protocol === "https:";')).toEqual([]);
  });

  it("builds a request, reaches the network or holds a mutation only where allowed", () => {
    const files = SCANNED.flatMap((dir) => sourceFiles(dir));
    const offenders = files.flatMap((path) => {
      const allowed = allowedShapes(path);
      const shapes = requestShapesIn(withoutSubmit(readFileSync(path, "utf8"), path), path).filter(
        (shape) => !allowed.has(shape),
      );
      return shapes.length === 0 ? [] : [`${relative(ROOT, path)}: ${shapes.join(", ")}`];
    });
    expect(offenders).toEqual([]);
  });
});
