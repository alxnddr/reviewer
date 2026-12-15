import {
  EXPOSING_ENVIRONMENT,
  EXPOSING_SWITCHES,
  type ExposingSwitch,
} from "../../shared/github-posting";

export type ExposureInput = {
  packaged: boolean;
  hasSwitch: (name: string) => boolean;
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
};

export function exposingSwitches(input: ExposureInput): ExposingSwitch[] {
  // Packaged builds only: bun run dev starts Electron with its own debugging switches.
  if (!input.packaged) {
    return [];
  }
  const inArgv = (name: string): boolean =>
    input.argv.some((arg) =>
      ["--", "-"].some((dash) => arg === `${dash}${name}` || arg.startsWith(`${dash}${name}=`)),
    );
  return [
    ...EXPOSING_SWITCHES.filter((name) => input.hasSwitch(name) || inArgv(name)),
    ...EXPOSING_ENVIRONMENT.filter((name) => (input.env[name] ?? "") !== ""),
  ];
}
