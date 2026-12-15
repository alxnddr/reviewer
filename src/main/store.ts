import Store from "electron-store";

export type AppStoreOptions = {
  directory?: string;
};

export type AppStore = Store<Record<string, unknown>>;

let store: AppStore | null = null;
let configured: AppStoreOptions = {};

export function configureAppStore(options: AppStoreOptions = {}): void {
  configured = options;
  store = null;
}

export function appStore(): AppStore {
  store ??= new Store<Record<string, unknown>>({
    name: "settings",
    clearInvalidConfig: true,
    ...(configured.directory === undefined ? {} : { cwd: configured.directory }),
  });
  return store;
}
