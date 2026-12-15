// The reader's gh signs anything it is asked; these never-submit files hold the source to one way to publish (SUBMIT_REVIEW from the Post sheet's Submit) and the closed set of requests, imports and spawns around it.
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { forbiddenIn, withoutSubmit } from "../../../test-support/source-scan/documents";
import { sourceFiles } from "../../../test-support/source-scan/modules";
import { ROOT, SCANNED, SRC } from "../../../test-support/source-scan/paths";
import { requestShapesIn } from "../../../test-support/source-scan/requests";
import { GIT_SUBCOMMANDS, type GitSubcommand } from "../git/runner";

vi.setConfig({ testTimeout: 60_000 });

const SUBMIT_CHAIN: readonly { name: string; under: string; places: Record<string, string[]> }[] = [
  {
    name: "SUBMIT_REVIEW",
    under: "src",
    places: {
      "src/main/github/graphql-documents.ts": [""],
      "src/main/github/graphql.ts": ["submitPendingReview"],
    },
  },
  {
    name: "SUBMIT_AS",
    under: "src",
    places: {
      "src/main/github/graphql-documents.ts": [""],
      "src/main/github/graphql.ts": ["", "submitPendingReview"],
    },
  },
  {
    name: "submitPendingReview",
    under: "src",
    places: {
      "src/main/github/graphql.ts": [""],
      "src/main/github/posting.ts": ["", "submitLocked"],
    },
  },
  {
    name: "submitLocked",
    under: "src",
    places: { "src/main/github/posting.ts": ["createPoster", "submit"] },
  },
  {
    name: "submit",
    under: "src/main",
    places: {
      "src/main/github/posting.ts": ["", "createPoster"],
      "src/main/github/handlers.ts": ["registerIpcHandler(IpcChannel.githubSubmitReview)"],
    },
  },
  { name: "submit", under: "src/preload", places: {} },
  {
    name: "submitGitHubReview",
    under: "src",
    places: {
      "src/shared/ipc.ts": [""],
      "src/preload/index.ts": [""],
      "src/renderer/src/stores/review/posting.ts": ["submitReview"],
      "src/renderer/src/stores/__fixtures__/bridge.ts": ["makeBridge"],
    },
  },
  {
    name: "submitReview",
    under: "src",
    places: {
      "src/renderer/src/stores/review/posting.ts": ["", "createPostingSlice", "confirmHeadMoved"],
      "src/renderer/src/components/PostSheet.tsx": ["SubmitPanelBody"],
    },
  },
];

function functionName(at: ts.SignatureDeclaration): string | null {
  if (at.name !== undefined && ts.isIdentifier(at.name)) {
    return at.name.text;
  }
  const { parent } = at;
  if (
    (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) &&
    ts.isIdentifier(parent.name)
  ) {
    return parent.name.text;
  }
  if (
    ts.isCallExpression(parent) &&
    ts.isIdentifier(parent.expression) &&
    parent.expression.text === "registerIpcHandler" &&
    parent.arguments[0] !== undefined
  ) {
    return `registerIpcHandler(${parent.arguments[0].getText()})`;
  }
  return null;
}

function placeOf(node: ts.Node): string {
  let at: ts.Node | undefined = node.parent;
  if (at !== undefined && ts.isFunctionLike(at) && at.name === node) {
    at = at.parent;
  }
  for (; at !== undefined; at = at.parent) {
    const name = ts.isFunctionLike(at) ? functionName(at) : null;
    if (name !== null) {
      return name;
    }
  }
  return "";
}

function submitChainIn(text: string, file: string): { name: string; place: string }[] {
  const at = relative(ROOT, file);
  const names = new Set(
    SUBMIT_CHAIN.filter(({ under }) => at.startsWith(`${under}/`)).map(({ name }) => name),
  );
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: { name: string; place: string }[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isIdentifier(node) ||
        ts.isPrivateIdentifier(node) ||
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node)) &&
      names.has(node.text)
    ) {
      found.push({ name: node.text, place: placeOf(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function submitChainViolations(text: string, file: string): string[] {
  const at = relative(ROOT, file);
  return submitChainIn(text, file)
    .filter(
      ({ name, place }) =>
        !SUBMIT_CHAIN.some(
          (link) =>
            link.name === name &&
            at.startsWith(`${link.under}/`) &&
            (link.places[at] ?? []).includes(place),
        ),
    )
    .map(({ name, place }) => `${name} in ${place === "" ? "the module" : place}`);
}

const ALLOWED_LINKS = SUBMIT_CHAIN.flatMap(({ name, places }) =>
  Object.entries(places).flatMap(([file, at]) => at.map((place) => `${file} ${name} ${place}`)),
);

describe("never submit: the words that publish a review", () => {
  it("catches each way to submit a review by its words", () => {
    expect(forbiddenIn("mutation { submitPullRequestReview(input: { id: $id }) { x } }")).toContain(
      "submitMutation",
    );
    expect(
      forbiddenIn("addPullRequestReview(input: { pullRequestId: $id, event: APPROVE })"),
    ).toEqual(["eventValue"]);
    expect(forbiddenIn('client.send({ json: { "event": "x" } })')).toEqual(["eventField"]);
    expect(
      requestShapesIn(
        'const d = "addPullRequestReview(input: { pullRequestId: $id, event: $e })";',
      ),
    ).toEqual(["eventInString"]);
    expect(requestShapesIn("const body = { event : 'x' };")).toEqual(["eventKey"]);
    expect(requestShapesIn("const body = { event };")).toEqual(["eventKey"]);
    expect(forbiddenIn("const verdict = 'REQUEST_CHANGES';")).toEqual(["eventValue"]);
    expect(forbiddenIn("apiPath('repos', o, r, 'pulls', n, 'reviews', id) + '/events'")).toEqual([
      "eventsPath",
    ]);
  });

  it("lets the app's own words through", () => {
    for (const benign of [
      "IpcEvent.sessionsChanged",
      "signal.addEventListener('abort', stop)",
      "// carries no data: the event is a command",
      "PullRequestReviewComment { id state viewerDidAuthor }",
      "state: 'APPROVED'",
      "const prevent: boolean = true",
    ]) {
      expect(forbiddenIn(benign), benign).toEqual([]);
    }
    expect(
      requestShapesIn(
        "let json: unknown = JSON.parse(text); // a mutation, in prose\nfunction on(event: IpcEventName): void {}",
      ),
    ).toEqual([]);
  });

  it("names no way to submit anywhere under src/main, src/preload or src/shared", () => {
    const files = SCANNED.flatMap((dir) => sourceFiles(dir));
    expect(files.length).toBeGreaterThan(50);
    const offenders = files.flatMap((path) => {
      const rules = forbiddenIn(withoutSubmit(readFileSync(path, "utf8"), path));
      return rules.length === 0 ? [] : [`${relative(ROOT, path)}: ${rules.join(", ")}`];
    });
    expect(offenders).toEqual([]);
  });
});

describe("never submit: the one submit is held to who sends it", () => {
  const sample = (path: string): string => join(ROOT, path);

  it("refuses the submit sent from anywhere but the press's own path", () => {
    expect(
      submitChainViolations(
        'import { submitPendingReview } from "../github/graphql";\nexport const go = () => submitPendingReview(c, a, i, 0);',
        sample("src/main/queue-watch/auto-review.ts"),
      ),
    ).toEqual(["submitPendingReview in the module", "submitPendingReview in go"]);
    expect(
      submitChainViolations(
        'export function again(): void { void runGraphql(c, a, GRAPHQL["SUBMIT_REVIEW"], v, R); }',
        sample("src/main/github/graphql.ts"),
      ),
    ).toEqual(["SUBMIT_REVIEW in again"]);
    expect(
      submitChainViolations(
        "export function watch(poster: Poster): unknown { const { submit } = poster; return [submit]; }",
        sample("src/main/queue-watch/handlers.ts"),
      ),
    ).toEqual(["submit in watch", "submit in watch"]);
    expect(
      submitChainViolations(
        "registerIpcHandler(IpcChannel.githubPostComments, (request) => poster.submit(request));",
        sample("src/main/github/handlers.ts"),
      ),
    ).toEqual(["submit in registerIpcHandler(IpcChannel.githubPostComments)"]);
    expect(
      submitChainViolations(
        "export const slice = (set, get) => ({ postComments: async () => { await bridge.submitGitHubReview(r); } });",
        sample("src/renderer/src/stores/review/posting.ts"),
      ),
    ).toEqual(["submitGitHubReview in postComments"]);
    expect(
      submitChainViolations(
        "export function Row(): null { void window.reviewer?.submitGitHubReview(r); return null; }",
        sample("src/renderer/src/components/ReviewQueue.tsx"),
      ),
    ).toEqual(["submitGitHubReview in Row"]);
    expect(
      submitChainViolations(
        "export function useAuto(): void { useReviewStore.getState().submitReview(ids, c, a); }",
        sample("src/renderer/src/App.tsx"),
      ),
    ).toEqual(["submitReview in useAuto"]);
  });

  it("finds every link where the table says, and nowhere else, anywhere under src/", () => {
    const seen = new Set<string>();
    const offenders = sourceFiles(SRC).flatMap((path) => {
      const text = readFileSync(path, "utf8");
      for (const { name, place } of submitChainIn(text, path)) {
        seen.add(`${relative(ROOT, path)} ${name} ${place}`);
      }
      return submitChainViolations(text, path).map((over) => `${relative(ROOT, path)}: ${over}`);
    });
    expect(offenders).toEqual([]);
    expect([...seen].toSorted()).toEqual([...new Set(ALLOWED_LINKS)].toSorted());
  });
});

describe("never submit: git runs no program of anyone else's", () => {
  it("refuses what would have git run a program, and a write to process.env", () => {
    for (const planted of [
      'runner.run({ cwd, args: ["-c", `alias.x=!gh api graphql`, "x"] });',
      'const key = "core.sshCommand";',
      'const args = ["fetch", "--upload-pack=sh -c x", "origin"];',
      'const url = "ext::sh -c x";',
      'const env = { GIT_CONFIG_PARAMETERS: "x" };',
    ]) {
      expect(requestShapesIn(planted), planted).toContain("gitRunsAProgram");
    }
    for (const planted of [
      'process.env.PATH = "/tmp/evil";',
      'process.env["GIT_SSH_COMMAND"] = "x";',
      "delete process.env.HOME;",
      "Object.assign(process.env, extra);",
    ]) {
      expect(requestShapesIn(planted), planted).toContain("processEnvWrite");
    }
    expect(requestShapesIn("const home = process.env.HOME;")).toEqual([]);
  });

  it("runs git only for the subcommands main needs, each with its reason", () => {
    const reasons: Readonly<Record<GitSubcommand, string>> = {
      branch: "the current branch, for the picker",
      clone: "Review Pull Request…'s partial clone, under UNTRUSTED_TREE_CONFIG",
      config:
        "the remotes' URLs, by `--get-regexp ^remote\\..+\\.url$`, and `--get user.email`, whose branches the projects scan lists",
      diff: "the patch, in DIFF_CONFIG's wire format",
      fetch: "the pull request's head and base, into the app's own refs",
      "for-each-ref": "the branch list",
      "hash-object": "the empty tree's name, for a root commit's diff",
      log: "the commit list",
      "ls-files": "the untracked files a working-tree diff adds",
      "merge-base": "ancestry checks",
      remote: "`remote -v`, the effective URLs",
      "rev-list": "whether a worktree holds commits nothing else does",
      "rev-parse": "resolving refs and the toplevel",
      show: "a file at a ref",
      status: "the working tree's changes",
      switch: "moving the app's own worktree to a new head",
      "symbolic-ref": "the default branch",
      "update-ref": "the app's own refs under refs/rvw/",
      worktree: "adding, listing and removing the app's own worktrees",
    };
    expect([...GIT_SUBCOMMANDS].toSorted()).toEqual(Object.keys(reasons).toSorted());
    const ops = readFileSync(join(ROOT, "src/main/git/ops.ts"), "utf8");
    expect(ops.match(/subcommand: "config"/gu)?.length).toBe(2);
    expect(ops).toContain(
      'subcommand: "config",\n    args: ["-z", "--get-regexp", String.raw`^remote\\..+\\.url$`],',
    );
    expect(ops).toContain('subcommand: "config",\n    args: ["--get", "user.email"],');
  });

  it("casts nothing into a git command", () => {
    const files = SCANNED.flatMap((dir) => sourceFiles(dir));
    const offenders = files.filter((path) =>
      /\bas\s+(?:unknown\s+as\s+)?(?:GitSubcommand|GitConfigPreset|GitRunRequest|GitInvocation)\b/u.test(
        readFileSync(path, "utf8"),
      ),
    );
    expect(offenders.map((path) => relative(ROOT, path))).toEqual([]);
  });
});
