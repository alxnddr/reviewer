import Store from "electron-store";
import type * as z from "zod";

type AppStoreOptions = {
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
    // Corrupt JSON reads as {} instead of throwing.
    clearInvalidConfig: true,
    ...(configured.directory === undefined ? {} : { cwd: configured.directory }),
  });
  return store;
}

export type StoredKey<T> = {
  read: () => T;
  write: (value: T) => boolean;
};

export function parsedOr<T>(schema: z.ZodType<T>, empty: T): (raw: unknown) => T {
  return (raw) => {
    const result = schema.safeParse(raw);
    return result.success ? result.data : empty;
  };
}

export function storedKey<T>(key: string, parse: (raw: unknown) => T, label: string): StoredKey<T> {
  return {
    read: () => {
      try {
        return parse(appStore().get(key));
      } catch (error) {
        console.error(`${label} unreadable, starting from none:`, error);
        return parse(undefined);
      }
    },
    write: (value) => {
      try {
        appStore().set(key, value);
        return true;
      } catch (error) {
        console.error(`${label} could not be persisted:`, error);
        return false;
      }
    },
  };
}
