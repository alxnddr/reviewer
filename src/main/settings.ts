import * as z from "zod";
import { AGENT_COMMAND_MAX } from "../shared/agent-command";
import { SETTING_KEYS, Settings } from "../shared/settings";
import { appStore, type AppStore } from "./store";

export const SettingsFile = Settings.extend({
  onboarded: z.boolean().optional().catch(undefined),
  agentCommand: z
    .string()
    .min(1)
    .max(AGENT_COMMAND_MAX)
    .refine((text) => !text.includes("\n") && !text.includes("\r") && !text.includes("\0"))
    .optional()
    .catch(undefined),
});
export type SettingsFile = z.infer<typeof SettingsFile>;

const DEFAULT_SETTINGS: SettingsFile = {};

const OWNED_KEYS: ReadonlySet<string> = new Set(Object.keys(SettingsFile.shape));

export function parseSettings(raw: unknown): SettingsFile {
  const result = SettingsFile.safeParse(raw);
  return result.success ? result.data : DEFAULT_SETTINGS;
}

let cache: { store: AppStore; settings: SettingsFile } | null = null;

export function readSettings(): SettingsFile {
  try {
    const store = appStore();
    if (cache?.store !== store) {
      cache = { store, settings: parseSettings(store.store) };
    }
    return cache.settings;
  } catch (error) {
    console.error("Settings unreadable, starting from defaults:", error);
    return DEFAULT_SETTINGS;
  }
}

export function writeSettings(settings: SettingsFile): void {
  const store = appStore();
  cache = { store, settings };
  const carried = Object.entries(store.store).filter(([key]) => !OWNED_KEYS.has(key));
  const owned = Object.entries(settings).filter(([, value]) => value !== undefined);
  store.store = Object.fromEntries([...carried, ...owned]);
}

export function readUserSettings(): Settings {
  const file = readSettings();
  const settings: Settings = {};
  for (const key of SETTING_KEYS) {
    const value = file[key];
    if (value !== undefined) {
      (settings as Record<string, unknown>)[key] = value;
    }
  }
  return settings;
}

export function writeUserSettings(next: Settings): void {
  const file = readSettings();
  const written: SettingsFile = {};
  for (const [key, value] of Object.entries(file)) {
    if (!SETTING_KEYS.includes(key as keyof Settings)) {
      (written as Record<string, unknown>)[key] = value;
    }
  }
  for (const key of SETTING_KEYS) {
    if (next[key] !== undefined) {
      (written as Record<string, unknown>)[key] = next[key];
    }
  }
  writeSettings(written);
}

export function readAgentCommand(): string | null {
  return readSettings().agentCommand ?? null;
}

export function writeAgentCommand(command: string | null): void {
  const next: SettingsFile = { ...readSettings() };
  if (command === null) {
    delete next.agentCommand;
  } else {
    next.agentCommand = command;
  }
  writeSettings(next);
}
