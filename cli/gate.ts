import { emitReviewArtifact } from "../src/tools/review-emit";
import type { ValidationDeps } from "../src/tools/review-problems";
import { diagramDeps, mentionsMermaid } from "./diagrams";
import type { CliError } from "./errors";
import { headFailureMessage, headFiles } from "./head-files";

type GateSite = {
  readonly repo: string;
  readonly head: string;
  readonly diagramProse: readonly unknown[] | null;
};

type Gated<T> =
  | { readonly ok: true; readonly value: T; readonly deps: ValidationDeps }
  | { readonly ok: false; readonly error: CliError };

export async function runGate<T>(
  env: NodeJS.ProcessEnv,
  site: GateSite,
  gate: (deps: ValidationDeps) => T,
): Promise<Gated<T>> {
  const head = headFiles(env, site.repo, site.head);
  let diagrams: ValidationDeps = {};
  if (site.diagramProse !== null) {
    const checks = await diagramDeps(
      (deps) => gate({ ...deps, ...head.deps }),
      mentionsMermaid(site.diagramProse),
    );
    if (!checks.ok) {
      return { ok: false, error: { code: "diagramCheckUnavailable", message: checks.message } };
    }
    diagrams = checks.deps;
  }
  const deps = { ...diagrams, ...head.deps };
  const value = gate(deps);
  const failures = head.failures();
  if (failures.length > 0) {
    return { ok: false, error: { code: "gitFailed", message: headFailureMessage(failures) } };
  }
  return { ok: true, value, deps };
}

type EmitInput = Parameters<typeof emitReviewArtifact>[0];

type DraftGateInput = Omit<EmitInput, "deps">;

export async function gateDraft(
  env: NodeJS.ProcessEnv,
  site: GateSite,
  input: DraftGateInput,
): Promise<Gated<ReturnType<typeof emitReviewArtifact>>> {
  return await runGate(env, site, (deps) => emitReviewArtifact({ ...input, deps }));
}
