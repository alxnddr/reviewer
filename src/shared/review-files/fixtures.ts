import {
  MULTI_STATUS_PATCH,
  QUOTED_PATH_LOCAL_PATCH,
  RENAME_WITH_EDIT_PATCH,
  SPACED_NAME_PATCH,
} from "../diff/fixtures";
import { MAX_LAYER_DEPTH } from "../layers";
import {
  MAX_ABOUT_LENGTH,
  MAX_BECAUSE_LENGTH,
  ReviewArtifact,
  type ReviewComment,
  type ReviewLayerInput,
} from "../review";

// Artifacts that reach every field of the schema and the edges each spelling of a review folder
// has (a path holding `:` or ` | `, a note holding `: ` or ` #`, a text ending in a newline,
// nesting to the cap): a seeded generator and one artifact holding every edge by hand. Shared by
// the round trip (`round-trip.test.ts`) and the node shells' three-way read
// (`shared/node/review-store/review-store.test.ts`), so both hold the same reviews.
//
// The generator is seeded and hand-rolled rather than `fast-check`: the edges are the point, and
// they are listed below as the tokens texts are made of, so a failure names its seed and replays.

const UINT32 = 2 ** 32;
const unsigned = (value: number): number => ((value % UINT32) + UINT32) % UINT32;

/** mulberry32: a 32-bit seeded generator, so a failing artifact replays from its seed. */
function random(seed: number): () => number {
  let state = unsigned(seed);
  return () => {
    state = unsigned(state + 0x6d_2b_79_f5);
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return unsigned(t ^ (t >>> 14)) / UINT32;
  };
}

type Random = () => number;

const pick = <T>(next: Random, items: readonly T[]): T => {
  const item = items[Math.floor(next() * items.length)];
  if (item === undefined) {
    throw new Error("pick from an empty list");
  }
  return item;
};
const chance = (next: Random, odds: number): boolean => next() < odds;
const count = (next: Random, max: number): number => Math.floor(next() * (max + 1));

/** What prose is made of: markdown, the lines a front matter fence is made of, the separators
 * the place grammar reads, and text outside ASCII. Never a carriage return or a lone surrogate,
 * which a folder refuses (held in `read.test.ts`). */
const PROSE = [
  "word",
  " ",
  "\n",
  "\n\n",
  "---",
  "\n---\n",
  "# heading",
  "`code`",
  "**bold**",
  ": ",
  " #",
  " | ",
  "é",
  "中文",
  "😀",
  "\t",
  "<Diff at='a.ts:1-2' />",
  "[ref](a.ts:3)",
  "\\",
  '"',
  "'",
  " ",
  " ",
];

/** What a front-matter scalar is made of: the prose, plus what YAML would misread written plain. */
const SCALAR = [
  ...PROSE,
  "\r",
  "true",
  "null",
  "2024",
  "- x",
  "[a]",
  "{b}",
  "&a",
  "*a",
  "!t",
  "%",
  "@",
  "`",
  "? x",
  "|",
  ">",
  "~",
  "\u0001",
  "\u007F",
  "\u0085",
];

/** What a one-line front-matter value is made of (`about`, `because`): the scalar's tokens without a
 * line break, which those keys refuse. */
const ONE_LINE = SCALAR.filter((token) => !/[\r\n]/u.test(token));

/** Path segments: a space, a colon, the note separator, an `@`, a `#`, text outside ASCII. None puts
 * a digit after a colon, so no generated range path holds `:<lines> | ` (`readRangeItem`'s one
 * ambiguity). */
const SEGMENT = [
  "src",
  "a b",
  "x:y",
  "a | b",
  "é",
  "中",
  "file.ts",
  "@scope",
  "#h",
  "--",
  "_",
  "v1.2",
];

function text(next: Random, tokens: readonly string[], max: number): string {
  const parts = Array.from({ length: 1 + count(next, max - 1) }, () => pick(next, tokens));
  return parts.join("");
}

/** A text no longer than `limit` UTF-16 units (a tag, a note), cut at a token, never inside one. */
function bounded(next: Random, tokens: readonly string[], limit: number): string {
  let out = pick(
    next,
    tokens.filter((token) => token.length <= limit),
  );
  for (let step = count(next, 6); step > 0; step -= 1) {
    const token = pick(next, tokens);
    if (out.length + token.length <= limit) {
      out += token;
    }
  }
  return out;
}

function pathText(next: Random, edges: boolean): string {
  const segments = Array.from({ length: 1 + count(next, 3) }, () => pick(next, SEGMENT));
  const joined = segments.join("/");
  if (!edges) {
    return joined;
  }
  return pick(next, [joined, ` ${joined}`, `${joined} `, `${joined}\nnext`, `${joined}\r`]);
}

function lines(next: Random): {
  side: "additions" | "deletions";
  startLine: number;
  endLine: number;
} {
  const startLine = 1 + count(next, 999);
  return {
    side: chance(next, 0.5) ? "additions" : "deletions",
    startLine,
    endLine: startLine + count(next, 40),
  };
}

function generatedComment(next: Random, previous: ReviewComment | undefined): ReviewComment {
  const anchor =
    previous !== undefined && chance(next, 0.2)
      ? {
          file: previous.file,
          side: previous.side,
          startLine: previous.startLine,
          endLine: previous.endLine,
        }
      : { file: pathText(next, true), ...lines(next) };
  return {
    ...anchor,
    body: text(next, PROSE, 14),
    ...(chance(next, 0.5) ? { tag: bounded(next, SCALAR, 24) } : {}),
    ...(chance(next, 0.5)
      ? { severity: pick(next, ["blocking", "important", "minor"] as const) }
      : {}),
    ...(chance(next, 0.4) ? { evidence: text(next, PROSE, 10) } : {}),
    ...(chance(next, 0.4) ? { postable: text(next, PROSE, 10) } : {}),
  };
}

function generatedLayer(next: Random, depth: number): ReviewLayerInput {
  const children =
    depth < MAX_LAYER_DEPTH && chance(next, 0.5 / depth)
      ? Array.from({ length: 1 + count(next, 2) }, () => generatedLayer(next, depth + 1))
      : [];
  // One path edge per layer at most, so most layers write the `ranges: |` block and some the list.
  const edges = chance(next, 0.15);
  return {
    label: text(next, SCALAR, 6),
    ...(chance(next, 0.5) ? { summary: text(next, SCALAR, 6) } : {}),
    ...(chance(next, 0.6) ? { description: text(next, PROSE, 12) } : {}),
    ranges: Array.from({ length: count(next, 4) }, () => ({
      file: pathText(next, edges),
      ...lines(next),
      ...(chance(next, 0.5) ? { note: bounded(next, SCALAR, 120) } : {}),
    })),
    ...(chance(next, 0.2) ? { skim: true as const } : {}),
    children,
  };
}

const PATCHES = [
  MULTI_STATUS_PATCH,
  RENAME_WITH_EDIT_PATCH,
  SPACED_NAME_PATCH,
  QUOTED_PATH_LOCAL_PATCH,
  "diff --git a/w.txt b/w.txt\n--- a/w.txt\n+++ b/w.txt\n@@ -1 +1 @@\n-old\r\n+new\r\n",
];

export function generatedArtifact(seed: number): ReviewArtifact {
  const next = random(seed);
  const comments: ReviewComment[] = [];
  for (let index = count(next, 6); index > 0; index -= 1) {
    comments.push(generatedComment(next, comments.at(-1)));
  }
  return ReviewArtifact.parse({
    repo: "/Users/someone/a repo",
    base: "main",
    head: chance(next, 0.5) ? "feature/x" : "0123456789abcdef0123456789abcdef01234567",
    ...(chance(next, 0.5) ? { reviewedHead: "89abcdef0123456789abcdef0123456789abcdef" } : {}),
    ...(chance(next, 0.4)
      ? { pr: { host: "github.com", owner: "acme", repo: "app.js", number: 1 + count(next, 9999) } }
      : {}),
    ...(chance(next, 0.5) ? { patch: pick(next, PATCHES) } : {}),
    ...(chance(next, 0.7)
      ? {
          overview: {
            title: text(next, SCALAR, 6),
            body: text(next, PROSE, 20),
            ...(chance(next, 0.5)
              ? { verdict: pick(next, ["ready", "caution", "blocked"] as const) }
              : {}),
            ...(chance(next, 0.5) ? { because: bounded(next, ONE_LINE, MAX_BECAUSE_LENGTH) } : {}),
            ...(chance(next, 0.5) ? { about: bounded(next, ONE_LINE, MAX_ABOUT_LENGTH) } : {}),
          },
        }
      : {}),
    comments,
    layers: Array.from({ length: count(next, 4) }, () => generatedLayer(next, 1)),
  });
}

export const GENERATED_SEEDS = Array.from({ length: 300 }, (_, index) => index + 1);

/** One artifact holding every edge by hand, so each is reached whatever the seeds draw. */
export const EDGES_ARTIFACT = ReviewArtifact.parse({
  repo: "/r",
  base: "main",
  head: "feature",
  reviewedHead: "0123456789abcdef0123456789abcdef01234567",
  pr: { number: 7, repo: "r", owner: "o", host: "github.com" },
  patch: MULTI_STATUS_PATCH,
  overview: {
    title: "Fix #12: the registry",
    body: "Ends in a newline.\n",
    verdict: "caution",
    because: "`get` returns a stale entry: #12's fix misses one path",
    about: "- not a list: the registry keys on the *full* name, so two plugins no longer collide",
  },
  comments: [
    { file: "dir/a:b.ts", side: "additions", startLine: 3, endLine: 3, body: "colon in the path" },
    {
      file: "a | b.ts",
      side: "deletions",
      startLine: 1,
      endLine: 4,
      body: "separator in the path\n",
    },
    { file: "dir/a:b.ts", side: "additions", startLine: 3, endLine: 3, body: "same anchor again" },
    {
      file: "line\nbreak.ts:9",
      side: "additions",
      startLine: 1,
      endLine: 2,
      body: "---\nnot a fence",
    },
    {
      file: " lead and trail ",
      side: "additions",
      startLine: 5,
      endLine: 6,
      body: "x",
      evidence: "---\nverbatim\n",
      postable: "for the author\n\n",
    },
  ],
  layers: [
    {
      label: "true",
      summary: "2024",
      ranges: [
        {
          file: "scripts/lib/product.sh",
          side: "additions",
          startLine: 1,
          endLine: 161,
          note: "the registry: names, markers # kept",
        },
        {
          file: "x:y/a | b",
          side: "deletions",
          startLine: 2,
          endLine: 2,
          note: "a | b: see c.ts:3-4",
        },
      ],
      children: [
        {
          label: "depth 2",
          ranges: [{ file: " spaced ", side: "additions", startLine: 1, endLine: 1 }],
          children: [
            {
              label: "depth 3",
              ranges: [],
              children: [
                {
                  label: "depth 4",
                  ranges: [],
                  children: [
                    {
                      label: "depth 5",
                      description: "the deepest",
                      ranges: [{ file: "deep.ts", side: "additions", startLine: 1, endLine: 2 }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      label: "Ünïcödé 中文 😀",
      skim: true,
      ranges: [{ file: "é.ts", side: "additions", startLine: 1, endLine: 1 }],
    },
    {
      label: "Ünïcödé 中文 😀",
      ranges: [{ file: "same-label.ts", side: "additions", startLine: 1, endLine: 1 }],
    },
  ],
});
