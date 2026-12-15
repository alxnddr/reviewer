import type { ReviewArtifact, ReviewLayerDraft } from "../shared/review";
import { TWO_FILE_PATCH } from "../shared/diff/fixtures";
import { parseReviewArtifact, validatePlacement } from "./review-validator";
import type { ValidationProblem, ValidationReport } from "./review-problems";

type Draft = {
  repo: string;
  base: string;
  head: string;
  patch?: string | undefined;
  overview?: ReviewArtifact["overview"];
  comments?: ReviewArtifact["comments"];
  layers?: ReviewLayerDraft[];
};

export function validArtifact(overrides: Partial<Draft> = {}): Draft {
  return {
    repo: "/repo",
    base: "main",
    head: "feature",
    patch: TWO_FILE_PATCH,
    comments: [{ file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13, body: "note" }],
    layers: [
      {
        label: "Rollup",
        summary: "parent",
        children: [
          {
            label: "Leaf",
            summary: "child",
            description: "Touches [bar](src/bar.ts) via `helper`.",
            ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
          },
        ],
      },
    ],
    ...overrides,
  };
}

export function kinds(problems: ValidationProblem[]): string[] {
  return problems.map((problem) => problem.kind);
}

export function validate(candidate: unknown): ValidationReport {
  const parsed = parseReviewArtifact(candidate);
  if (!parsed.ok) {
    return { ok: false, problems: parsed.problems };
  }
  const problems = validatePlacement(parsed.artifact, parsed.artifact.patch ?? "");
  return problems.length === 0 ? { ok: true } : { ok: false, problems };
}
