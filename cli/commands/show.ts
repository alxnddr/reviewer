import { buildCommand } from "@stricli/core";
import type { ReviewLeftOut } from "../../src/shared/review-left-out";
import { writeLeftOut } from "../warnings";
import { shownField } from "../shown-text";
import { findingClaim, placeSpelling } from "../../src/shared/markdown";
import { countLabel } from "../../src/shared/plural";
import { EXIT_READY, type LocalContext } from "../context";
import { jsonLayout, PRETTY_FLAG, writeCannotRun, writeJson, type JsonFlags } from "../errors";
import {
  readReviewForReading,
  writeUnreadable,
  type IdentifiedFinding,
  type IdentifiedLayer,
} from "../review-findings";

type ShowFlags = JsonFlags;

type ShownFinding = {
  readonly id: string;
  readonly place: string;
  readonly severity?: string;
  readonly tag?: string;
  readonly claim: string;
};

type ShownLayer = {
  readonly id: string;
  readonly ordinal: string;
  readonly label: string;
  readonly ranges: number;
};

type ShowReport = {
  readonly ok: true;
  readonly review: string;
  readonly findings: readonly ShownFinding[];
  readonly layers: readonly ShownLayer[];
  readonly problems?: number;
  readonly leftOut?: ReviewLeftOut;
};

export const showCommand = buildCommand<ShowFlags, [string | undefined], LocalContext>({
  docs: {
    brief: "A review's findings, one line each, and its layers as an outline",
    fullDescription: [
      "Prints one line per finding: its id (the numeric prefix of its file), severity, place as `at:`",
      "spells it, and the first line of its body. Then the",
      "layers: each one's id (rvw add layer --after takes it), its number as rvw check names it,",
      "and its range count.",
      "With no path, reads the draft at .rvw/review/ in the checkout; with one, any review: a draft",
      "folder, a .reviewer folder or a .reviewer.zip. Runs no git and judges",
      "nothing: rvw check says whether the anchors place. rvw brief <id> prints one finding as a",
      "prompt for a fixer. A draft is listed while it is being written: what of it reads, then how",
      "many problems rvw check would list. Exit 1 when any other form does not read, with its problems.",
    ].join("\n"),
    customUsage: ["", "change.reviewer", "change.reviewer.zip --json"],
  },
  parameters: {
    flags: {
      json: { kind: "boolean", brief: "Print the findings and layers as JSON", optional: true },
      pretty: PRETTY_FLAG,
    },
    positional: {
      kind: "tuple",
      parameters: [
        {
          brief: "The review: a draft folder, .reviewer or .reviewer.zip; default the draft",
          parse: String,
          placeholder: "review",
          optional: true,
        },
      ],
    },
  },
  async func(this: LocalContext, flags: ShowFlags, given: string | undefined): Promise<void> {
    const layout = jsonLayout(flags);
    const read = await readReviewForReading(this.env, this.cwd, given);
    if (read.kind === "cannotRun") {
      writeCannotRun(this, layout, read.error);
      return;
    }
    if (read.kind === "refused") {
      writeUnreadable(this, read.path, read.lines);
      return;
    }
    const { review } = read;
    const report: ShowReport = {
      ok: true,
      review: review.path,
      findings: review.findings.map(shownFinding),
      layers: outline(review.layers, ""),
      ...(review.problems === 0 ? {} : { problems: review.problems }),
      ...(review.leftOut === null ? {} : { leftOut: review.leftOut }),
    };
    this.process.exitCode = EXIT_READY;
    if (layout === null) {
      writeLeftOut(this, review.leftOut);
      this.process.stdout.write(showText(report));
    } else {
      writeJson(this, report, layout);
    }
  },
});

function shownFinding({ id, comment }: IdentifiedFinding): ShownFinding {
  return {
    id,
    place: placeSpelling(comment),
    ...(comment.severity === undefined ? {} : { severity: comment.severity }),
    ...(comment.tag === undefined ? {} : { tag: comment.tag }),
    claim: findingClaim(comment.body)
      .map((run) => (run.code ? `\`${run.text}\`` : run.text))
      .join(""),
  };
}

function outline(layers: readonly IdentifiedLayer[], prefix: string): ShownLayer[] {
  return layers.flatMap(({ id, layer, children }, index) => {
    const ordinal = prefix === "" ? String(index + 1) : `${prefix}.${index + 1}`;
    return [
      { id, ordinal, label: layer.label, ranges: layer.ranges.length },
      ...outline(children, ordinal),
    ];
  });
}

const MAX_SHOWN_CLAIM = 160;

function showText(report: ShowReport): string {
  const { findings, layers } = report;
  const lines: string[] = [];
  if (findings.length === 0) {
    lines.push("no findings");
  }
  const idWidth = widest(findings.map((finding) => finding.id));
  const severityWidth = widest(findings.map((finding) => finding.severity ?? ""));
  const places = findings.map((finding) => shownField(finding.place));
  const placeWidth = widest(places);
  for (const [index, finding] of findings.entries()) {
    const place = places[index] ?? "";
    const id = finding.id.padEnd(idWidth);
    const severity = (finding.severity ?? "").padEnd(severityWidth);
    lines.push(
      `${id} ${severity}  ${place.padEnd(placeWidth)}  ${shownField(finding.claim, MAX_SHOWN_CLAIM)}`.trimEnd(),
    );
  }
  if (layers.length > 0) {
    lines.push("", "layers:");
    const layerIdWidth = widest(layers.map((layer) => layer.id));
    const ordinalWidth = widest(layers.map((layer) => layer.ordinal));
    for (const layer of layers) {
      const count = countLabel(layer.ranges, "range");
      lines.push(
        `  ${layer.id.padEnd(layerIdWidth)}  ${layer.ordinal.padEnd(ordinalWidth)}  ${shownField(layer.label)} (${count})`,
      );
    }
  }
  if (report.problems !== undefined) {
    lines.push("", `${countLabel(report.problems, "problem")} — rvw check lists them`);
  }
  return `${lines.join("\n")}\n`;
}

function widest(cells: readonly string[]): number {
  return Math.max(0, ...cells.map((cell) => cell.length));
}
