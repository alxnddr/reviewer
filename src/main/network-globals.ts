// Main reaches GitHub one way: `net.request`, handed by `index.ts` to the client's transport
// (`github/client.ts`, `github/net-transport.ts`). Node also gives every module the network as
// globals — `fetch`, `WebSocket`, and in some versions `XMLHttpRequest` and `EventSource` — which
// main never uses and which a line of code could reach by a name no source rule reads
// (`globalThis[name]`, a property found by reflection). So they are deleted here, and this module
// is `index.ts`'s first import: ES modules run in import order, so nothing main bundles runs
// before it. `never-submit.test.ts` holds the order and holds the source to never naming these
// globals, nor the global object anywhere but here; `network-globals.test.ts` holds that the
// deletion takes. Electron's `net` is a module of its own and is untouched.

/** The globals that reach the network by themselves. */
export const NETWORK_GLOBALS = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource"] as const;

/** Delete each network global from `scope`. A name it does not have is nothing to delete. */
export function removeNetworkGlobals(scope: object): void {
  for (const name of NETWORK_GLOBALS) {
    Reflect.deleteProperty(scope, name);
  }
}

removeNetworkGlobals(globalThis);
