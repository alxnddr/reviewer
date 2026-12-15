export const NETWORK_GLOBALS = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource"] as const;

function removeNetworkGlobals(scope: object): void {
  for (const name of NETWORK_GLOBALS) {
    Reflect.deleteProperty(scope, name);
  }
}

removeNetworkGlobals(globalThis);
