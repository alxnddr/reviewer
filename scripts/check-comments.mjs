#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";

const MAX_RUN = 2;
const MAX_SHARE = 0.05;
const SHARE_FLOOR = 40;
const SOURCE = /^(src|cli|scripts)\/.*\.(ts|tsx|mjs|mts)$|^[^/]+\.config\.(ts|mts)$/u;
const DIRECTIVE =
  /@ts-expect-error|oxlint-disable|oxlint-enable|eslint-disable|eslint-enable|@vite-ignore|__PURE__|prettier-ignore|^\/\/\/\s*</u;

function commentLines(path, text) {
  const kind = path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  const seen = new Set();
  const lines = new Set();
  const visit = (node) => {
    for (const range of ts.getLeadingCommentRanges(text, node.pos) ?? []) {
      if (seen.has(range.pos)) continue;
      seen.add(range.pos);
      const comment = text.slice(range.pos, range.end);
      if (DIRECTIVE.test(comment) || comment.startsWith("#!")) continue;
      const first = source.getLineAndCharacterOfPosition(range.pos).line + 1;
      const last = source.getLineAndCharacterOfPosition(range.end).line + 1;
      for (let line = first; line <= last; line++) lines.add(line);
    }
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);
  return lines;
}

function problemsOf(path) {
  const text = readFileSync(path, "utf8");
  const comments = commentLines(path, text);
  const all = text.split("\n");
  const codeOnly = (index) => {
    const line = all[index].trim();
    return line !== "" && !comments.has(index + 1);
  };
  const isCommentOnly = (lineNumber) => {
    const line = all[lineNumber - 1].trim();
    return comments.has(lineNumber) && /^(\/\/|\/\*|\*|\{\/\*)/u.test(line);
  };
  const problems = [];
  let run = 0;
  for (let lineNumber = 1; lineNumber <= all.length + 1; lineNumber++) {
    if (lineNumber <= all.length && isCommentOnly(lineNumber)) {
      run++;
      continue;
    }
    if (run > MAX_RUN)
      problems.push(`${path}:${lineNumber - run}: comment block of ${run} lines (max ${MAX_RUN})`);
    run = 0;
  }
  const code = all.filter((_, index) => codeOnly(index)).length;
  if (code >= SHARE_FLOOR && comments.size > code * MAX_SHARE) {
    problems.push(
      `${path}: ${comments.size} comment lines for ${code} code lines (max ${Math.round(MAX_SHARE * 100)}%)`,
    );
  }
  return problems;
}

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  encoding: "utf8",
})
  .split("\n")
  .filter((path) => SOURCE.test(path));
const only = process.argv.slice(2);
const scope =
  only.length === 0
    ? files
    : files.filter((path) => only.some((prefix) => path.startsWith(prefix)));
const problems = scope.flatMap((path) => problemsOf(path));
for (const problem of problems) console.log(problem);
if (problems.length > 0) {
  console.log(
    `${problems.length} comment problems in ${new Set(problems.map((p) => p.split(":")[0])).size} files`,
  );
  process.exitCode = 1;
}
