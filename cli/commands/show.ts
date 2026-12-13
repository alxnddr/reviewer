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

// `rvw show [<review>]` — a review's findings, one line each, so an agent addressing them reads
// a dozen lines instead of a dozen files: the id it names a finding by (`rvw brief 010`), the
// severity, the place spelled as a finding's `at:` is written, and the claim the body opens
// with (`findingClaim`, the reading the app's `<Finding>` card shows). Then the layers as an
// outline: each one's id (`010`, the one `rvw add layer --after` takes; a child's under its
// parent's, `010/010`), its ordinal as the gate names it in a problem (`layer 1.2`), and how many
// ranges it holds — the shape of the walkthrough, without its prose.
//
// It reads any form (`cli/review-findings.ts`), and with no path the draft `rvw check` reads. It
// judges nothing and runs no git: whether the anchors still place is `rvw check`'s question. A
// draft is listed while it is being written — what of it reads, then one line counting the
// problems `check` would list — because an agent asks for the list mid-draft, before `rvw init`'s
// empty title is filled in. Any other form that does not read is exit 1 with its problems, as
// `check` prints them.

type ShowFlags = JsonFlags;

/** One finding as `--json` gives it: the place spelled as text output spells it. */
type ShownFinding = {
  readonly id: string;
  readonly place: string;
  readonly severity?: string;
  readonly tag?: string;
  readonly claim: string;
};

/** One layer, flattened depth first: its id (`010/020`), ordinal (`1.2`), label, and how many
 * ranges it holds. */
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
  /** A draft's problem count, present only when it has some. */
  readonly problems?: number;
  /** What reading a written review left out, present only when it left something out. */
  readonly leftOut?: ReviewLeftOut;
};

export const showCommand = buildCommand<ShowFlags, [string | undefined], LocalContext>({
  docs: {
    brief: "A review's findings, one line each, and its layers as an outline",
    fullDescription: [
      "Prints one line per finding: its id (the numeric prefix of its file; position x 10 in a",
      ".reviewer.json), severity, place as `at:` spells it, and the first line of its body. Then the",
      "layers: each one's id (rvw add layer --after takes it), its number as rvw check names it,",
      "and its range count.",
      "With no path, reads the draft at .rvw/review/ in the checkout; with one, any review: a draft",
      "folder, a .reviewer folder, a .reviewer.zip or a .reviewer.json. Runs no git and judges",
      "nothing: rvw check says whether the anchors place. rvw brief <id> prints one finding as a",
      "prompt for a fixer. A draft is listed while it is being written: what of it reads, then how",
      "many problems rvw check would list. Exit 1 when any other form does not read, with its problems.",
    ].join("\n"),
    customUsage: ["", "change.reviewer", "change.reviewer.json --json"],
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
          brief:
            "The review: a draft folder, .reviewer, .reviewer.zip or .reviewer.json; default the draft",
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

/** How much of a finding's claim a row of the text form prints: about a terminal line and a half,
 * enough to tell one finding from the next. `--json` carries the claim whole. */
const MAX_SHOWN_CLAIM = 160;

/** The text form: the findings in columns, then the outline under `layers:`. Columns are padded
 * to the longest cell in them, so the claims start in one column and read down. */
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
