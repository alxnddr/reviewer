import type { ReviewLayer, ReviewOverview } from "../../../shared/review";
import {
  buildManyFilesPatch,
  buildPathsPatch,
  MULTI_STATUS_PATCH,
} from "../../../shared/diff/fixtures";
import { parsePatch } from "../../../shared/diff/patch";
import { NO_COLLAPSED_FILES, withCollapsed } from "../lib/read-progress";
import { initialFolds } from "../lib/initial-folds";
import { NO_OPEN_FINDINGS } from "../stores/review/slice-factory";
import { GALLERY_PATCH, galleryComments, galleryOverview } from "./component-gallery";
import {
  fixtureComments,
  summaryComments,
  fixtureLayers,
  fixtureOverview,
  SUMMARY_KEYS,
  seedSession,
  type PreviewScene,
} from "./preview-fixtures";

function summaryHead(state: string): Pick<ReviewOverview, "verdict" | "about" | "because"> {
  switch (state) {
    case "summary-legacy":
      return { verdict: "caution" };
    case "summary-clean":
      return {
        verdict: "ready",
        about: SUMMARY_KEYS.about,
        because: "Nothing in the change needs fixing, and `added.txt` covers the new entry point.",
      };
    default:
      return { verdict: "caution", ...SUMMARY_KEYS };
  }
}

function summaryScene(state: string): void {
  const files = parsePatch(MULTI_STATUS_PATCH, `preview:${state}`);
  const all = summaryComments();
  const comments = state === "summary-clean" ? [] : all;
  const base = fixtureOverview();
  const blocking = all[1];
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments,
    layers: fixtureLayers(),
    overview: { title: base.title, body: base.body, ...summaryHead(state) },
    surface: "summary",
    openFindings:
      state === "summary-open" && blocking !== undefined
        ? new Set([blocking.id])
        : NO_OPEN_FINDINGS,
  });
}

function guideScene(): void {
  const files = parsePatch(MULTI_STATUS_PATCH, "preview:overview");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments: fixtureComments(),
    layers: fixtureLayers(),
    overview: fixtureOverview(),
    surface: "guide",
  });
}

function overviewComponentsScene(): void {
  const files = parsePatch(GALLERY_PATCH, "preview:overview-components");
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    comments: galleryComments(),
    layers: fixtureLayers(),
    overview: galleryOverview(),
    surface: "guide",
  });
}

function overviewWideScene(): void {
  const files = parsePatch(buildManyFilesPatch(14, 4), "preview:overview-wide");
  const range = (index: number) =>
    ({
      file: `src/file-${String(index).padStart(2, "0")}.ts`,
      side: "additions",
      startLine: 1,
      endLine: 4,
    }) as const;
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    layers: [
      {
        id: "wide",
        label: "Generated surface",
        summary: "Every module gains a constant table",
        description: "The bulk of the change.",
        ranges: Array.from({ length: 9 }, (_, index) => range(index)),
      },
      {
        id: "rollup",
        label: "Follow-on wiring",
        summary: "Everything that had to move once the tables existed",
        description:
          "The generated surface is inert until something reads it. This group is that something: the callers first, then the tests that pin them.",
        ranges: [],
      },
      {
        id: "rollup-a",
        label: "Callers",
        summary: "Point the callers at the table",
        description: "Two call sites, one direct and one behind a re-export.",
        parent: "rollup",
        ranges: [],
      },
      {
        id: "rollup-a1",
        label: "The direct call",
        summary: "The module that reads the table itself",
        parent: "rollup-a",
        ranges: [range(9)],
      },
      {
        id: "rollup-a2",
        label: "The re-export",
        summary: "The barrel that forwards it",
        parent: "rollup-a",
        ranges: [range(10)],
      },
      {
        id: "rollup-b",
        label: "Tests",
        summary: "Cover the new table",
        parent: "rollup",
        ranges: [range(11)],
      },
    ],
    overview: {
      title: "Generate the constant tables",
      body: "A wide, mechanical change: every module under `src/` gains a generated constant table, then two follow-on slices wire the callers and the tests.\n\nRead the generated surface once, then skim — the interesting review is in the follow-on layers.",
    },
    surface: "guide",
  });
}

function overviewSkimScene(): void {
  const paths = [
    "src/engine.ts",
    "src/util.ts",
    "bun.lock",
    "generated/api-client.ts",
    "generated/schema.ts",
    "dist/bundle.min.js",
  ];
  const files = parsePatch(buildPathsPatch(paths, 4), "preview:overview-skim");
  const range = (file: string) => ({ file, side: "additions", startLine: 1, endLine: 4 }) as const;
  const source = { path: "/preview/fixture", name: "fixture" };
  const noted = (file: string, note: string) => ({ ...range(file), note });
  const skimLayers: ReviewLayer[] = [
    {
      id: "engine",
      label: "The retry budget",
      summary: "Retries now back off per host rather than per request",
      description:
        "The engine holds one budget per host and the util reads it. Everything below this chapter follows from that one decision.",
      ranges: [noted("src/engine.ts", "holds the per-host budget"), range("src/util.ts")],
    },
    {
      id: "mechanical",
      label: "Generated and locked",
      summary: "The regenerated client, its schema, the lockfile and the bundle",
      skim: true,
      ranges: [
        noted("bun.lock", "axios 1.6 → 1.7, one transitive bump"),
        noted("generated/api-client.ts", "regenerated from the schema below — no hand edits"),
        noted(
          "generated/schema.ts",
          "the retry fields the engine reads, and nothing else moved in it — regenerated whenever the upstream API contract changes",
        ),
        noted("dist/bundle.min.js", "checked-in build output, regenerated"),
      ],
    },
  ];
  seedSession({
    diff: { phase: "loaded", loadId: 1, files },
    selectedFilePath: files[0]?.path ?? null,
    reviewDiff: { kind: "refs", base: "main", head: "feature/brush-selection" },
    reviewOrigin: {
      repo: source,
      base: "main",
      head: "feature/brush-selection",
      patch: null,
      reviewedHead: "2".repeat(40),
      pr: null,
    },
    layers: skimLayers,
    collapsedFiles: withCollapsed(NO_COLLAPSED_FILES, initialFolds(files, skimLayers), true),
    overview: {
      title: "Back off per host",
      body: "The retry budget moves from the request to the host. One chapter of argument, and one of output the generator produced from it.",
      verdict: "ready",
    },
    surface: "guide",
  });
}

export const SUMMARY_SCENES: Readonly<Record<string, PreviewScene>> = {
  summary: summaryScene,
  "summary-open": summaryScene,
  "summary-legacy": summaryScene,
  "summary-clean": summaryScene,
  guide: guideScene,
  overview: guideScene,
  "overview-components": overviewComponentsScene,
  "overview-wide": overviewWideScene,
  "overview-skim": overviewSkimScene,
};
