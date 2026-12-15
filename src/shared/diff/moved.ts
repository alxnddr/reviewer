import type { AnchorSpan } from "../review";
import type { PatchFile } from "./patch";
import { walkFileLines } from "./walk";

const MIN_MOVE_LINES = 3;
const MIN_COVERAGE_PERCENT = 70;
const MAX_SEED_OCCURRENCES = 40;
const MIN_SEED_LENGTH = 4;

export type MovedBlock = {
  from: AnchorSpan;
  to: AnchorSpan;
  lines: number;
};

type Run = {
  path: string;
  startLine: number;
  start: number;
  length: number;
};

type Side = {
  texts: string[];
  runOf: Run[];
};

type Match = {
  dStart: number;
  aStart: number;
  length: number;
  dRun: Run;
  aRun: Run;
};

const EOL = /\r?\n$/u;
const WHITESPACE_RUN = /\s+/gu;

function normalize(text: string): string {
  return text.replace(EOL, "").trim().replace(WHITESPACE_RUN, " ");
}

function collectSide(files: readonly PatchFile[], kind: "addition" | "deletion"): Side {
  const side: Side = { texts: [], runOf: [] };
  for (const file of files) {
    const lines = kind === "addition" ? file.fileDiff.additionLines : file.fileDiff.deletionLines;
    let pending: string[] = [];
    let pendingStart = 0;
    const flush = (): void => {
      if (pending.length >= MIN_MOVE_LINES) {
        const run: Run = {
          path: file.path,
          startLine: pendingStart,
          start: side.texts.length,
          length: pending.length,
        };
        for (const text of pending) {
          side.texts.push(text);
          side.runOf.push(run);
        }
      }
      pending = [];
    };
    walkFileLines(file.fileDiff, (line) => {
      if (line.kind !== kind) {
        return;
      }
      if (pending.length > 0 && line.lineNumber !== pendingStart + pending.length) {
        flush();
      }
      if (pending.length === 0) {
        pendingStart = line.lineNumber;
      }
      pending.push(normalize(lines[line.index] ?? ""));
    });
    flush();
  }
  return side;
}

function seedIndex(side: Side): Map<string, number[]> {
  const index = new Map<string, number[]>();
  for (const [position, text] of side.texts.entries()) {
    if (text.length < MIN_SEED_LENGTH) {
      continue;
    }
    const bucket = index.get(text);
    if (bucket === undefined) {
      index.set(text, [position]);
    } else if (bucket.length <= MAX_SEED_OCCURRENCES) {
      bucket.push(position);
    }
  }
  return index;
}

type Claims = {
  deletions: Side;
  additions: Side;
  usedDeletion: Uint8Array;
  usedAddition: Uint8Array;
};

type Seed = { deletion: number; addition: number };

function extendMatch(claims: Claims, seed: Seed, dRun: Run, aRun: Run): Match {
  const { deletions, additions, usedDeletion, usedAddition } = claims;
  const agrees = (d: number, a: number): boolean =>
    d >= dRun.start &&
    d < dRun.start + dRun.length &&
    a >= aRun.start &&
    a < aRun.start + aRun.length &&
    usedDeletion[d] === 0 &&
    usedAddition[a] === 0 &&
    deletions.texts[d] === additions.texts[a];
  let back = 0;
  while (agrees(seed.deletion - back - 1, seed.addition - back - 1)) {
    back += 1;
  }
  let forward = 0;
  while (agrees(seed.deletion + forward + 1, seed.addition + forward + 1)) {
    forward += 1;
  }
  return {
    dStart: seed.deletion - back,
    aStart: seed.addition - back,
    length: back + forward + 1,
    dRun,
    aRun,
  };
}

function bestMatch(claims: Claims, index: Map<string, number[]>, d: number): Match | null {
  const text = claims.deletions.texts[d] ?? "";
  const bucket = index.get(text);
  const dRun = claims.deletions.runOf[d];
  if (bucket === undefined || bucket.length > MAX_SEED_OCCURRENCES || dRun === undefined) {
    return null;
  }
  let best: Match | null = null;
  for (const a of bucket) {
    const aRun = claims.additions.runOf[a];
    if (claims.usedAddition[a] === 1 || aRun === undefined) {
      continue;
    }
    const match = extendMatch(claims, { deletion: d, addition: a }, dRun, aRun);
    if (best === null || match.length > best.length) {
      best = match;
    }
  }
  return best;
}

function isMove(match: Match): boolean {
  const shorter = Math.min(match.dRun.length, match.aRun.length);
  return match.length >= MIN_MOVE_LINES && match.length * 100 >= shorter * MIN_COVERAGE_PERCENT;
}

function isInPlace(from: AnchorSpan, to: AnchorSpan): boolean {
  return from.file === to.file && from.startLine <= to.endLine && to.startLine <= from.endLine;
}

function spanOf(run: Run, side: AnchorSpan["side"], start: number, length: number): AnchorSpan {
  const first = run.startLine + (start - run.start);
  return { file: run.path, side, startLine: first, endLine: first + length - 1 };
}

export function detectMovedBlocks(files: readonly PatchFile[]): MovedBlock[] {
  const deletions = collectSide(files, "deletion");
  const additions = collectSide(files, "addition");
  if (deletions.texts.length === 0 || additions.texts.length === 0) {
    return [];
  }
  const index = seedIndex(additions);
  const claims: Claims = {
    deletions,
    additions,
    usedDeletion: new Uint8Array(deletions.texts.length),
    usedAddition: new Uint8Array(additions.texts.length),
  };
  const matches: Match[] = [];
  for (const [d, text] of deletions.texts.entries()) {
    if (claims.usedDeletion[d] === 1 || text.length < MIN_SEED_LENGTH) {
      continue;
    }
    const best = bestMatch(claims, index, d);
    if (best === null || !isMove(best)) {
      continue;
    }
    claims.usedDeletion.fill(1, best.dStart, best.dStart + best.length);
    claims.usedAddition.fill(1, best.aStart, best.aStart + best.length);
    matches.push(best);
  }
  return matches
    .toSorted((left, right) => left.aStart - right.aStart)
    .map((match) => ({
      from: spanOf(match.dRun, "deletions", match.dStart, match.length),
      to: spanOf(match.aRun, "additions", match.aStart, match.length),
      lines: match.length,
    }))
    .filter((block) => !isInPlace(block.from, block.to));
}
