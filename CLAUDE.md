# CLAUDE.md

Reviewer is a macOS Electron app for reading code reviews an agent wrote. `rvw`, a Stricli CLI bundled beside the app, has the agent write the review as a folder of small markdown files (`rvw init`, `rvw add`), proves every anchor places against the real diff, and seals it as a `.reviewer` folder the app renders as an ordered tour. The app also opens a `.reviewer.zip` and the older single-file `.reviewer.json`, which `rvw` still writes on request, with a deprecation warning. `README.md` is the user's view of that. This file is for whoever edits the code.

Every line in this repository was written by an agent and no human has read it. That is the
operating constraint, not a disclaimer: there is no reviewer downstream to catch a convention you
dropped, so a convention only counts if the compiler, a test, or a comment explaining *why*
enforces it — in that order of preference. Prefer making a mistake impossible over writing down
that it is a mistake.

## Comments and docs are not deliverables

The owner's rule since 2026-12-13, and it overrides anything below that asks for more. New code gets a comment only for a non-obvious why, in a line or two. No module-header essays, no design-record prose, and no README or CLAUDE.md update as part of a feature: this file changes only when a rule does. A comment or a doc is never briefed, reviewed or verified, and never costs a fix round; a wrong one is deleted or corrected inline.

The long headers already in the code stay where they are. A few record traps that cost real time (`tsconfig.shared.json`'s node-free boundary, `src/renderer/src/index.css`'s glass block, `src/shared/diff/walk.ts`'s two geometry models). Move a header with its code in a refactor, delete it when what it describes is gone, and don't spend time rewriting it. `.oxlintrc.json` turns off `eslint/max-lines`, `max-lines-per-function` and `no-inline-comments` so they stay legal. Markdown is excluded from `oxfmt` (`.prettierignore`, which oxfmt reads by default along with `.gitignore`) because the formatter is non-idempotent on it.

## How work is done here

The owner's rules since 2026-12-13, after a feature built in three passes spent most of a day in fix-and-recheck rounds. They override a skill or playbook that asks for more.

- **Verify the main flow in the built app, once, at the end.** One independent check per feature on the scenarios a reader will hit, not one per unit and one per fix. A checker runs only the tests its change touches; `bun run check`, `bun run test`, `bun run build` and `bun run check:bundle` run once, at the end, on the branch that lands.
- **A fix of about ten lines or fewer is made inline** by the session running the work: no author round, no verifier round.
- **A rare edge case is a listed known limit, not a fix round,** unless it breaks the main flow, loses data or touches a guarantee the build holds (never-submit, no credentials in `rvw`, the window's security).
- **Two fix rounds, then stop:** land what works, state the limit, ask whether it is worth more.
- **A side bug is fixed to the report and no further.** Siblings and polish are listed, not chased.
- **One adversarial review of the whole diff near the end stays.** Fix what breaks behaviour a reader will hit.

## Layout, and who may import what

| Path | What it is |
|---|---|
| `src/shared/` | The domain: zod contracts and pure functions. Renderer-safe, **node-free**. |
| `src/shared/node/` | The node half of shared — spawn argv, env hardening, `~/.rvw` paths, the ssh host alias lookup. Main + CLI only. |
| `src/shared/review-files/` | The review folder's pure core: the name grammar, front matter, the reader and the writer, the digest's input, the converter from a `.reviewer.json`. Node-free, so it is in `tsconfig.shared.json` too. |
| `src/shared/node/review-store/` | The node shells around that core: the folder walk and the zip reader under one set of caps, the sealed writers, and `loadReview`, the one open of every kind of review. Main + CLI. |
| `src/main/` | The Electron main process: window, menu, IPC handlers, git, the session/settings/progress stores. |
| `src/main/pull-request/` | Review Pull Request…: find a checkout, fetch the PR into it with the reader's own git credentials, give it a worktree; and write the PR's history, the file an agent reads before a re-review (`history.ts`). Only `handlers.ts` imports Electron. |
| `src/main/github/` | The one boundary to GitHub, with two ways out under one client: HTTP over `net.request`, or the reader's own `gh` (`gh/`). The inbox, the review queue, the PR reads and activity, a PR's conversation for its history (`conversation.ts`), the diff check, the in-memory token vault, who a call is made as (`connection.ts`), posting pending comments. Only `handlers.ts` imports Electron at runtime; `net.request` is handed in. |
| `src/preload/` | The sandboxed bridge. Bundles `shared/ipc.ts` and nothing heavier. |
| `src/renderer/src/` | The React app: `components/`, `lib/` (pure helpers + hooks), `stores/` (zustand), `dev/` (the preview harness). |
| `src/tools/` | Review tooling that is pure and I/O-free: schema emission, validation, artifact assembly, coverage. Shared by the CLI *and* the renderer. |
| `cli/` | `rvw`: the Stricli app, its fourteen verbs (`add` takes five second words), and the effectful shell around them. `cli/commands/` holds one file per verb. |
| `design/` | The palette. `globals.css` is consumed; the rest is provenance — see `design/README.md`. |
| `skills/` | The agent-facing review skill `rvw skills` points at. Shipped as `extraResources`. |
| `scripts/` | `reset-state.mjs` (back to a first launch), `gen-icon.mjs`, `check-package.mjs` (asserts on the packaged artifact), `check-bundle.mjs` (asserts on the built renderer), `build-cli.mjs` (`build:cli`: the single-file `dist/rvw.js`, with reladraw's icon search tags and mermaid's layout engines left out, whitespace- and syntax-minified, and failed over 6.5 MB — its header says why), `pack-cli.mjs` + `install-cli.sh` (`rvw` without the app, for Linux), `app-drive.mjs` (the built app driven through named scenarios), `preview-shots.mjs` (screenshots of the browser preview's scenes). |

The edges that actually exist, and are the ones to keep:

- **renderer → `src/shared/` (never `src/shared/node/`) and `src/tools/`.** `lib/coverage.ts` and
  `lib/overview.ts` import `tools/review-coverage`, which is why `src/tools/**` is in the web
  project too. Nothing in the renderer imports main, preload internals, or `cli/`.
- **main → `src/shared/` including `src/shared/node/`.**
- **preload → `src/shared/ipc.ts` only,** and that module takes `IpcContract` from
  `ipc-schemas.ts` with `import type` so it erases. The sandboxed preload must not pull zod in.
- **cli → `src/shared/`, `src/shared/node/`, `src/tools/`,** plus exactly one main file:
  `src/main/review/guard.ts`, imported only by `cli/exit-gate.test.ts`, whose claim is that the
  *app's* importer accepts what the CLI emits.
- **Nothing imports the renderer.**

### What enforces it

Four tsconfig projects, all with the same strictness flags. They are the enforcement, not
documentation of it — the first three below are `composite`, so an import across a boundary is
`TS6307` ("not listed within the file list of project") at typecheck time rather than a Vite build
error or a runtime crash in the window.

- `tsconfig.node.json` — main + preload + shared, plus the root `electron.vite.config.*` and
  `vitest.config.*`, which have to be typechecked somewhere.
- `tsconfig.web.json` — renderer + shared + tools (and `src/preload/*.d.ts`, which is the `Window`
  augmentation, not preload code), with everything under `src/shared/node/` **excluded**. That
  exclusion is one direction of the boundary.
- `tsconfig.shared.json` — everything under `src/shared/` except `node/` and the tests, with
  `"types": []`. Deliberately *not* composite — it needs no project graph, because its check is
  the empty `types`: dropping `@types/node` is the other direction of the boundary, so a stray
  `import { join } from "node:path"` in renderer-bound shared code becomes `TS2591` instead of
  prose nobody runs.
- `tsconfig.tools.json` — `cli/` + `src/tools/` + shared + that one guard file.

`tsconfig.json` is the editor's solution file and references the first three (not `shared`, which
is a boundary check, not a program to get IntelliSense from). `bun run typecheck` runs `tsgo`
(`@typescript/native-preview`) over all four; `typecheck:slow` is the same under real `tsc`.

If you add a directory, decide which project owns it before writing code in it.

## Conventions

**zod at every boundary, in both directions.** Disk, IPC, the CLI's stdin, `argv` — everything
untrusted is parsed, never trusted. `src/shared/ipc-schemas.ts` is one row per channel and the only
place a channel is paired with its payload shapes, which are declared beside their domain
(`review-ipc.ts`, `pull-request-ipc.ts`, `github-ipc.ts`, `github-posting.ts`, …): main validates
with those schemas and the renderer's types are `z.infer` of the same objects, so the checks
performed and the types compiled against are one declaration. Responses are validated too, which is
the half most typed-IPC libraries skip. Import style is zod v4's `import * as z from "zod"`
everywhere; `rvw schema` derives its JSON Schemas from the same zod objects via `z.toJSONSchema` (`tools/review-schema.ts`): by default the review folder's (`review.json`'s two forms and each file kind's front matter, off `review-files/`), with `--artifact` the `.reviewer.json` one off `ReviewArtifact`. `review-schema.test.ts` runs both through Ajv against the readers, so the published shape cannot drift from the enforced one.

**An artifact is strict to write and tolerant to read.** `ReviewArtifact` and `ReviewLayerInput` are `strictObject`s and `cli/draft-keys.ts` refuses an unknown key below them, so `rvw emit` and `rvw check` refuse a key the review has no place for: the author is the one party who can fix a typo. The app's readers (the open, the start screen's `summarizeArtifact`, the pull request history, all through `loadReview(path, "tolerant")`) parse a `.reviewer.json` through `parseArtifactTolerantly` in `shared/review.ts` instead, and a folder or zip through the folder reader's tolerant mode, which drops and names an unknown key or file the same way: it reads the guided build's other shapes first (`shared/review-left-out.ts`: the overview's `lede` and `steps` into its `body`, a whole-file range left out and counted, a bare-title overview left out), removes the keys the strict parse reports as unknown, parses once more, and names every key that did not reach the artifact, plain-`z.object` drops included. What was left out rides on the session's `ReviewOrigin` (`leftOut`, absent when nothing was) to one line the reader meets on opening (`components/LeftOutLine.tsx`): on the Summary page the review opens on, under the change's facts, or, for a review with no overview (a bare-title one this build left out among them), at the head of the rail in the page rows' slot. `lib/left-out.ts`'s `leftOutAt` is the one decision of where, and every surface that could draw the line asks it. The strictness used to apply to reading too, because a dropped key vanished without a word; the line is what keeps that reason, so a new reader of artifacts goes through `parseArtifactTolerantly` and never drops a key silently. Anything but an unknown key still fails the open, as before, and so does a document nested more than `MAX_DOCUMENT_DEPTH` (100) levels deep, checked with a loop in the JSON step both parses share (`parseJsonDocument`), because zod, `flattenLayers` and the tolerant read's walks all recurse and a recursion past the stack is a throw out of an open. `rvw check` reads its artifact through that step, and `rvw emit` its draft, before its key walk (`cli/draft-keys.ts`) and the artifact's `JSON.stringify` recurse over it, so both answer such a file with the depth sentence as a review problem (exit 1) at any depth. 0.6.0 and earlier refuse such a file. `src/tools/guided-artifacts/` holds files the guided build wrote, opened by `guided-artifacts.test.ts` and by `scripts/app-drive.mjs`'s `guided-file`.

**Discriminated unions, closed so a new variant breaks the build.** Two forms, both compile-time,
and which one a site uses is not arbitrary:

- `return assertNever(x)` (`src/shared/assert.ts`) as the last arm — `DiffScreen.tsx`,
  `lib/git-failure-message.ts`, `lib/github-failure-message.ts`, `lib/selection.ts`,
  `main/git/ops.ts`, `shared/diff/patch.ts`, `cli/coverage-report.ts`. The same trick closes an
  `if`/`else if` chain (`shared/diff/walk.ts`).
- A value-returning `switch` with *no* `default:` at all, where `noImplicitReturns` (on in every
  project via `@electron-toolkit/tsconfig`) makes an unhandled variant a compile error on its own:
  `tools/review-validator.ts`'s `describeProblem`, `lib/selection.ts`'s brush reducer.

Either way, don't replace such a switch with a lookup object, and don't add a `default:` that
returns a fallback — the build-breakage is exactly the property being bought. The one deliberate
exception is `shared/markdown.ts`, which walks mdast's open node union and must have a default.
(`switch (event.key)` in the keyboard handlers is not one of these: that is an open string set.)

**Typed failure objects, not thrown errors, at boundaries.** A boundary answers
`{ ok: true; … } | { ok: false; … }` rather than throwing: `GitRunResult`, `GitResult`,
`ReviewOpenResponse`, `PullRequestResult`, `GitHubResult`, `GitHubInboxResponse`,
`GitHubPullRequestActivityResponse`, `GitHubQueueResponse`, `GitHubPostAnswer`, `GitHubSetTokenResponse`, `PullRequestHistoryResponse`, `RangeResult`,
`CoverageResult`, `EmitResult`, `SkillsResult`, `DocumentParse`, and the review store's `ReviewLoad`, `ReviewWrite` and `ReviewFilesRead` (whose failures are `ReviewSourceFailure` codes, or located `ReviewFileProblem`s). The failure payload is *not* uniform, so read the
type before assuming — the git, GitHub and IPC ones carry a `code` the caller switches on
(`GitRunFailure`, `GitFailure`, `ReviewOpenFailure`, `PullRequestFailure` — which carries a whole
`GitFailure` in its `git` arm — `GitHubFailure`, `GitHubInboxFailure`, `GitHubActivityFailure`,
`GitHubQueueFailure`, `GitHubPostFailure`, `GitHubTokenRefusal`, the last five extending
`GitHubFailure`'s arms: the inbox with `noLogin`, neither a signed-in `gh` nor a username to ask
about; the activity and the review queue with `noToken`, nobody to ask as, in the same meaning as
posting's), `PullRequestHistoryFailure` (`writeFailed`, `unexpected`: a GitHub that could not be
asked is no failure of the history, which says so in the file), and the renderer's `RefetchFailure`
(`stores/pull-request.ts`: the flow's `PullRequestFailure`, or `noCheckout`) the same way.
`RangeResult` carries a `CliError`, `CoverageResult` a bare string tag, `EmitResult` a list of
`ValidationProblem`s, `SkillsResult` a message, `DocumentParse` a line, a column and the
parser's sentence. A caught `unknown` is normalized once, by
`errorMessage` / `errnoCode` in `src/shared/errors.ts` — don't grow a sixth private errno sniff.
Failure *codes* cross the wire; the sentence a human reads is composed at the edge that shows it
(`lib/git-failure-message.ts`, `lib/review-open-failure-message.ts`,
`lib/pull-request-failure-message.ts` with `refetchFailureMessage`,
`lib/github-failure-message.ts` with `inboxFailureMessage`, `lib/github-connection.ts` for each
state of the reader's `gh`, `cli/errors.ts`). The `gh` path adds no code: a request `gh/call.ts`
refuses to turn into a command line (`GhRefusal`), or a `gh` that wrote no answer, is a throw
inside the transport, because a `GitHubTransport` is `fetch`-shaped, and the client reads any
transport throw as `network`. No GitHub `message` text ever reaches a failure, and `gh`'s stderr
is never read; GraphQL errors are mapped by `type`. The one
deliberate exception to "codes, not text" is git's `remoteFailed`, which carries one line of the
remote's stderr: a local git failure is the app's business and a code says all a reader can act
on, but a remote's is open-ended — a proxy, TLS interception, an org enforcing SAML SSO — and its
own sentence is the only actionable thing there is. Main chooses and scrubs that line
(`remoteFailureDetail`: control and bidi characters stripped, URL credentials redacted, capped);
`shared/git.ts` states the exception on `GitFailure`. Don't add a second.

**Pure core, effectful shell.** Stated in the headers of `src/tools/*`, `cli/app.ts`, `cli/index.ts`
and most of `renderer/lib/`. The pure half takes its inputs as arguments — including `now`
(`relative-time.ts`) and the process surface (`cli/context.ts`'s `LocalContext`) — so it is testable
without mutating a global, spawning git, or building a temp repo. Where the core needs an effect,
the effect is injected: the GitHub client's `GitHubTransport` (two of them, `net.request` and
`gh`), `PullRequestDeps` for the PR flow (ssh's answer for a host alias among them), so each runs
under plain node with no Electron; the gate's `ValidationDeps` (`tools/review-validator.ts`), the diagram drawers `cli/diagrams.ts` hands in because a library `src/tools/` imported would ride into the window's entry chunk, and the read of a file at the review's head `cli/head-files.ts` hands in because the gate never spawns git. The shell owns
spawning, reading, writing and the exit code. When something is hard to test, the answer here has
always been to move the decision into the pure half rather than to add a mocking layer.

**Persist inputs, re-derive everything else.** A session stores refs and a commit selection anchored
to SHAs; the log, the branch list and the patch are re-derived from git on load, so the diff
reflects the repo now. A comment's authored anchor is persisted; its placed line is recomputed.
`src/shared/session.ts` states it on the `Session` schema, and `src/shared/review.ts` cites it
back by name as "the session.ts inputs-not-derived precedent".

**The app never submits a review, and the build holds it.** Posting puts comments on a PR as
*pending* review comments, which only the reader sees until they press Submit on GitHub. A token
with Pull requests: write can also submit, approve and request changes, and none can be narrowed
below that; the reader's `gh`, signed in with `repo` scope, can do anything the reader can. So the
guarantee is code. `main/github/client.ts` can POST exactly one thing: a `GraphqlDocument` — a
literal union of the constants in `graphql-documents.ts`, which no other string satisfies — to a
hard-coded `/graphql`. Those constants hold three mutations, none of which publishes: start a
pending review (no `event`), add a thread to it, delete a pending comment. Every other document is
a query named in the test's `READ_ONLY_DOCUMENTS` — `PENDING_REVIEW`, `COMMENT_STATE`,
`POSTED_REVIEWS`, `PULL_REQUEST_ACTIVITY`, `REVIEW_QUEUE`, `PULL_REQUEST_CONVERSATION` — reading only `repository`, `node`,
`nodes` and `search`. `search` was admitted last, for the review queue (`queue.ts`): a read of the
same pull requests the others reach, in one request where the other three roots needed a REST
search and then one read per row; no mutation rule moved, and `viewer` is still refused (test
(AB) holds both).
`main/github/never-submit.test.ts` holds this against the source, reading string literals off the
TypeScript AST: no submit mutation, `event` key or event value anywhere in non-test files under
`src/main/`, `src/preload/` or `src/shared/`; outside `client.ts` no request body and no other way
onto the network (no `fetch`, `XMLHttpRequest`, `WebSocket` or `EventSource` by any spelling, and
the global object named only by `network-globals.ts`, `index.ts`'s first import, which deletes
those four before anything else in main runs); outside `graphql-documents.ts` no string containing `mutation`; each mutation's
input keys whitelisted. The documents are pinned in the test by name and by a SHA-256 of the
text sent, held to plain GraphQL (no `#` comment, no string, no fragment, one operation) and
read token by token, so a mutation's fields and input keys come from its structure; each is
one literal with no escape. Both senders also check the document at runtime (`isGraphqlDocument`),
because a value typed `any` satisfies any type. Its fourth rule keeps the types and the scan from
being walked round: under `src/main/github/` no type assertion or type predicate but the three it
names; nowhere a value asserted to `GraphqlDocument`, `GhCall`, `never` or `any`; every import
of any form takes a string literal, resolved by TypeScript's own module resolution (one that
resolves to nothing fails), to a repository file, a builtin on `ALLOWED_BUILTINS` or a package on
`ALLOWED_PACKAGES`, each with its reason (no `http`, `https`, `net`, `tls`, `dns`, `module`, `vm`,
`worker_threads`, `cluster`, `inspector`); `createRequire`, `process.binding`,
`getBuiltinModule`, `dlopen`, `eval`, `new Function`, `.constructor` and `utilityProcess` are not
used; no write to `process.env`; git runs only a subcommand from `git/runner.ts`'s
`GIT_SUBCOMMANDS` (by type and at run time, each with its reason in the test) and `-c` only as
`DIFF_CONFIG` or `UNTRUSTED_TREE_CONFIG`; and none of git's spellings of "run this program" (an
alias, `core.sshCommand`, `--upload-pack`, `--exec-path`, `ext::`, a credential helper,
`GIT_CONFIG_PARAMETERS` and kin), nor a `-c` outside `shared/node/git-diff.ts` and `git/runner.ts`.
A pasted token's auth carries an opaque handle, no function and no secret: only `client.ts` turns
it into the token, through a `WeakMap` it does not export, and only `credentials.ts` may import
`tokenAuth`, which makes one, and only `index.ts` builds a client or the transport over `net`;
nothing in main writes a member of a global or an import, reaches `Reflect`, `Proxy`, a prototype
or a descriptor, or imports an Electron value off `ELECTRON_EXPORTS` (no `session`, `protocol`,
`netLog`; `Notification` and `powerMonitor` are on it for the background check, each with its reason) or reaches `webRequest`, a proxy, a certificate handler or a `WebContents`' `session`;
`credentials.test.ts` walks every value the vault and the connection hand out, by reflection,
serialization, cloning and inspection, and finds no token.
Its fifth rule holds the `gh` path, where the claim is about command lines: the app can hand `gh`
the four argv shapes `gh/call.ts`'s `ghArgv` writes for a `GhCall` — `--version`, one `auth status
--json hosts`, a `GET` of an `ApiPath` after `--`, and one `POST` to `graphql` whose body comes in
on stdin — and no other bytes. The compiler holds most of it: a `GhCall` carries a brand only
`call.ts` can mint (`GH_VERSION`, `GH_AUTH_STATUS`, `ghCallFor`, which admits a POST only of one of
the documents above); a GraphQL call carries its document and variables, and only `ghStdin` writes
what gh reads; and the runner is not on the `Gh` object — only `Gh.transport` is, which takes what
`client.ts` sends. The test holds the rest: `ghArgv` compared to a literal per kind; `gh/gh.ts`'s
one spawn passes `[...ghArgv(call)]`; the modules that could run another program are imported, for
more than their types, only where its `RESTRICTED_MODULES` says (`git/process-runner.ts`, the
engine, which takes a launcher and no program, only by `git/runner.ts`, which hands it the one
spawn of `git`; `createGh` only by the test fixture, and `index.ts` only `createReaderGh`;
`gh/shell-env.ts` only by `gh/gh.ts`; `agent-command/shell.ts` only by `agent-command/runner.ts`); `child_process` is imported, for more than its types, only
by the seven files in its `SPAWN_SHAPES` (`git/runner.ts`, `cli-install.ts`, `pull-request/ssh.ts`,
`shared/node/ssh-host.ts`, `gh/gh.ts`, `gh/shell-env.ts`, `agent-command/shell.ts`), and each spawn there is held to its
program and its argv exactly; `gh`'s flags, long and short, are string literals only in
`gh/call.ts`; and nothing under
`src/` names `gh auth token`, `--show-token`, `--with-token`, `hosts.yml`, `oauth_token`, a token
variable (`GH_TOKEN`, `GITHUB_TOKEN` and the two Enterprise ones), or a `gh api` flag that has gh
build a body or a request of its own (`--field`, `--raw-field`, `--paginate`, `--slurp`, `--jq`,
`--template`, `--cache`, `--preview`). Each rule has a planted sample it must refuse, the ones a
review found its way round among them, and the ones the compiler refuses are type-checked there
and must fail to compile.
The reader's command is the one spawn that starts a program the reader named: its program is their login shell, held by expression like the probe's, its argv `-ilc`, a script from `agent-command/shell.ts`'s `SCRIPTS`, a module-private table of string literals that only the one spawn's script slot reads (a `ShellScript` is a key of it, and the scan holds the table: literals only, not exported, no getter, spread or computed key, one reader), a constant `$0`, and then the program and arguments main read from the line the reader confirmed (`shared/agent-command.ts`'s `argvOf`); no shell parses a word of the reader's or of a pull request's, whose text reaches the program only as an argument or an environment variable.
What is held by construction: the documents `client.ts` can POST, the
`GhCall`s, git's subcommands and `-c` sets, and each spawn's program. By allow-list, each as narrow
as its reasons: the modules main loads, the files that spawn and their argv, who imports the
restricted modules and `tokenAuth`. By a digest: each document's text, so what remains there is
an author who edits a document and its pin together. By no reading of the source: an author who
edits the test too;
what `gh` and git do with what they are handed (gh signs whatever it is asked; git runs what a
repository's configuration or a file on disk tells it, narrowed only by the runtime pins); a
member read by a computed key off an alias of a global or off an Electron object (a `WebContents`'
session, whose `webRequest` sees what `net` sends); and a value built at run time and passed in an
allowed argv slot.
`cli/no-github-credentials.test.ts` holds the other side, so `rvw` has no network surface and
nothing an agent can make it do talks to GitHub. Over its import graph from `cli/index.ts`,
resolved by TypeScript: no network global by any spelling, no read of `navigator`, `Bun`, `Deno`,
`globalThis`, `global`, or an undeclared `window`/`self`, nothing that runs a string or loads by a
value, and builtins and packages from two lists with reasons (no `http`, `https`, `net`, `tls`,
`dns`, `module`, `vm`, `worker_threads`); every spawn is its module's one shape — `git` only in
`cli/git.ts`'s helper, which admits a subcommand from `CLI_GIT_SUBCOMMANDS` (local reads; no
`credential`, no `config` but `--get branch.<name>.merge`) by type and at run time, `ssh -G` and
`open`; no string names `credential`, `askpass` or a git spelling of "run this program", and `-c`,
`-u`, `--exec-path`, `--config-env` appear only in `DIFF_CONFIG`. Over the shipped `dist/rvw.js`:
the modules it loads at run time and the free globals it reads are exactly two counted lists,
read with the binder, which minification cannot rename; and it names no `api.github.com`, token
variable, `gh` command line or `graphql`. That the bundle took no `src/main/` module is held at build time instead: `scripts/build-cli.mjs` reads its own `metafile` inputs and refuses the bundle, because minification strips the module-path comments a test could read. What it does not hold: a list's
entries are trusted for their reasons; git and ssh run what the repository or the reader's
configuration tells them (a hook, `core.fsmonitor`, a promisor remote, `Match exec`); and the
environment `rvw` inherits is the agent's. Never add a fourth mutation, or a fifth `GhCall` kind, without reading
`never-submit.test.ts`'s header, nor a spawn to `rvw` without reading this one's.

## The review folder

A review is stored as a folder (format 2): `review.json` (written by rvw only: the range, and either a draft's `pinned` commits or a sealed review's `reviewedHead` and `digest`), `review.md` (front matter `title`, `verdict`, `because`, `about`; its text is the overview body), `layers/NNN-slug.md` (or `layers/NNN-slug/index.md` with its children beside it; front matter `label`, `summary`, `skim`, `ranges`; its text is the description), `findings/NNN-slug.md` (front matter `at`, `severity`, `tag`; its text is the body) with optional `NNN-slug.evidence.md` and `NNN-slug.postable.md` beside it, and `patch.diff` when the diff is embedded. The numeric prefix is the order, the slug is for people, and neither is content. `ReviewArtifact` stays the in-memory model and the definition of a review: the folder is one more way to store it, as JSON was, and `src/shared/review-files/round-trip.test.ts` fails on a schema field the folder has no place for.

`src/shared/review-files/` is the pure core, node-free and reading no disk. `names.ts` is the closed name grammar (`classifyPath`: anything else is an unknown file, refused when authoring and dropped and named when reading; dotfiles and `__MACOSX/` ignored), the numbering (`numberedNames`, `appendedNames`, `slotAfter`) and the one id lookup (`lookupId`). `front-matter.ts` reads front matter with the `yaml` package under the failsafe schema, so every value is the string written, and refuses comments, anchors, aliases, tags, document markers and duplicate keys. `text.ts` holds the text rules: one final newline dropped and written back, a carriage return or a byte order mark refused rather than normalized, because normalizing would change the bytes a comment's fingerprint hashes; `patch.diff` is bytes and never trimmed. `read.ts`'s `readReviewFiles` and `reviewFromFiles` read a draft or a sealed folder, strict (authoring: every problem refused) or tolerant (opening: unknown keys and files dropped and named on `leftOut`), with a `FileLocations` map from each field's zod dot path to its file and line, so the gate's problems are printed as `<file>:<line>:<column>` (`cli/located.ts`). `write.ts`'s `filesOfArtifact` is deterministic and byte-stable. `digest.ts`'s `digestInput` is the canonical byte sequence of every file but `review.json`, hashed in the node shells (`review-store/write.ts`'s `digestOf`), so a folder and its zip have one digest. `review-json.ts` holds the two forms of `review.json`; a higher `format` is refused as made by a newer Reviewer. `legacy.ts`'s `filesOfLegacyArtifact` converts a `.reviewer.json` for `rvw unpack` and Export, re-nesting a review deeper than `MAX_LAYER_DEPTH` the way the app draws it. `src/shared/review-kind.ts` (`ReviewKind`, `reviewKindOf`, `reviewSuffix`) names the three kinds by suffix and is node-free so the renderer can use it.

`src/shared/node/review-store/` is the node half. `read.ts`'s `loadReview(path, mode)` is the one open of every kind: the kind by name, then `stat` and `realpath`, then the disk must agree with the kind, then the read under the caps in `limits.ts` (32 MiB, 10,000 entries, `MAX_LAYER_DEPTH + 1` folders, checked before anything is read or recursed). The artifact path itself may be a symlink, followed and keyed by its real path; any symlink inside a folder or a zip is refused, and a file swapped mid-walk is `changedWhileReading`. `zip.ts` parses the central directory by hand, checks every local header against it, and refuses overlap, bytes no record accounts for (`strayBytes`: the local regions must tile the file from byte 0 to the central directory, and the directory must run exactly to the end record, because two zips concatenated read here by the last end record while `unzip` extracts the first), encryption, links, malformed names (the core refuses the rest of what the grammar does not read), and two spellings of one file or folder on a Mac's volume anywhere in a path (`sameFileKey` over every folder a name implies; the folder walk refuses two names in one folder that fold together). It uses `fflate/browser` only to inflate (with a running cap) and to write; its CRC-32 is a table, because `zlib.crc32` needs a newer node than `rvw` may run under. A `.reviewer.json` is read with the JSON read alone (`parseArtifactBytes` strict, `parseArtifactTolerantly` tolerant) and never converted to files on open: the folder grammar refuses texts a JSON artifact can hold, so converting would stop the app opening files it opens today. `write.ts`'s `sealedFiles`, `writeReviewFolder` and `writeReviewZip` write to a dot-named temp sibling and rename it into place, refuse an existing destination, and refuse before touching the disk what the reader would refuse (`writeRefusal`); a zip is deterministic (sorted entries, one top folder, a fixed 1980 mtime).

The folder is the default output and the only form the skill teaches. The JSON forms are deprecated and kept: a JSON draft (`rvw emit --draft <file>`, `--draft -`, or piped stdin when there is no draft folder), `--body`, and a `.reviewer.json` output (`--format json`, an `--out` ending `.reviewer.json`) each print one `warning:` line naming the folder replacement, on every run, refused or not, and never move the exit code (`cli/warnings.ts`). `cli/skill-text.test.ts` keeps the JSON draft out of the skill but for its one Deprecated note. A later release removes the JSON writers, the JSON draft, `--body` and the artifact schema output; the app's JSON reader stays for good.

## The renderer

The review store is eleven zustand slices under `stores/review/`, composed by `stores/review.ts`,
whose header is the map. The rules that keep it a tree rather than a mesh:

- No slice imports another slice or reads another's state directly. Cross-slice work goes through
  `get()` — `get().syncSessions()`, `get().scheduleSessionWriteBack()`.
- Every arrow points *down* at the shared shape: `slice.ts` (`SessionSlice`, `setSlice`,
  `withSlice`, and the one way the location moves — `navigate`/`travelTo` → `moveSlice`), `slice-factory.ts` (the one slice literal there is), `state.ts` (`ReviewState`),
  `tab-strip.ts`, `effects.ts` (the three git errands).
- What belongs to no session is not a slice. `stores/pull-request.ts` is Review Pull Request…'s
  dialog — the checkout found, the base, the worktree made, the inbox — which happens before the
  agent has written the review that will become a session, and beside it the Summary's Fetch new
  commits (`refetch`), which runs the same flow. `stores/github.ts` is main's *description* of how
  it reaches GitHub: the tokens it holds (kind, login, owner, expiry), never a token, and the
  reader's `gh` as `GhStatus` (off, missing, too old, signed out and why, or ready as a login),
  never its path, version or token. `stores/pull-request-facts.ts` is what GitHub says about the
  pull requests the open reviews are of — `info` (title, state, author, branches), `activity`
  (checks, reviewers, threads, closing issues), and a compare per pull request and pair of
  commits — kept by pull request, because two tabs of one pull request are one answer and none of
  it persists. Each part is a `Loadable` under the rules its header states: asked once per launch,
  by the surface that draws it, never on a timer or a tab switch; one ask at a time per part; a
  loaded answer stays on screen while it is asked again and through a failure; `refreshFailed`
  asks again for every part GitHub withheld, once a new credential arrives, and once more any part
  that was out at that moment and then failed; for gh that is any
  ask that finds it signed in as someone new — Check again, Use gh, a gh chosen or reset, a
  `gh auth switch` found on focus, main's `github:connection-changed` — and every one goes through `lib/github-recheck.ts`, the one
  module that re-asks the connection and follows up, so no surface hand-rolls it. `refresh` asks one
  pull request again when the window comes back to the front, and `lib/focus-refresh.ts` allows
  it only while signed in, only for the active session's pull request, and only once its oldest
  loaded part is `FOCUS_REFRESH_MS` (five minutes) old. The activity is asked only while the
  connection can ask as someone, because GitHub's GraphQL answers nobody anonymously; a compare of
  two fixed commits never changes, so a loaded pair is never asked again, but a failed one is no
  answer: `refresh` asks again the failed compare of the pair on screen (the reviewed commit and
  GitHub's head), after the info, and `refreshFailed` every failed pair. `stores/review-queue.ts`
  is the start screen's queue under the same rules, for one answer kept with the login it was
  asked as: asked on entering the start screen once it is over `QUEUE_FRESH_MS` (a minute, main's
  own memo) old, on its Refresh past that memo, and on focus once `FOCUS_REFRESH_MS` old
  (`shouldRefreshQueueOnFocus`), and when main's background check reports a change (`queue-watch:changed`, `App.tsx`), with the check's time so an answer older than the check is asked again however young, answered from main's memo; the recents list re-read at the same moments; beside it,
  in the same entry, what each row's Review came to (`outcomes`), so Copy again outlives the
  screen. Every read names the login (`queueFor`, `outcomesFor`), so one account's queue and
  outcomes are never drawn for another, and nothing drops the entry or cancels an ask from
  outside: an ask ends only with its answer or an ask for another login. A `forget()` the sign-in
  follow-up once called raced the start screen's ask for the new login and left it on "Asking
  GitHub…"; the start screen also asks again whenever the store holds nothing for its login. `stores/agent-command.ts` is the reader's command as main keeps it (`command:status`, asked at launch and each time Settings opens), the unsaved draft, which only the window has, a refused save's reason, and the latest run per pull request (`pullRequestKey`), asked again whenever main sends `command:runs-changed` (`App.tsx`); one ask at a time, an answer a newer ask replaced dropped. `stores/queue-watch.ts` is main's background check as the window knows it (`queue-watch:status`, asked at launch, each time Settings draws its row, and on `queue-watch:changed`) and the rows marked New for one visit to the start page: when the queue is drawn in front of the reader, the window focused and visible (`lib/queue-watch-visit.ts`'s `asksSeen`, wired by `lib/use-queue-seen.ts`), it says `queue-watch:seen` and keeps what was unseen as its marks, until a review comes to the front or that row's Review is pressed; the same two store rules. The window itself still asks GitHub on no timer: main's check is the one timed ask, off until the reader chooses an interval. None of these stores reads another: what one needs from another (the prompt template,
  whom the inbox or the queue asks about, whether the activity may be asked, the queue a command's preview takes its values from) arrives as an
  argument.
- `createReviewStore()` is a factory, not a bare `create()`, because an instance owns mutable
  things that are not state — two write-back debouncers, the in-flight hydration promise, three
  counters, the mounted surfaces' place readers (`history.ts`). Tests build their own instance; `useReviewStore` is the app's one.
- The referential-equality no-op guards in the setters exist to prevent renders. Don't introduce
  immer, which would break them.

Other renderer-wide rules:

- **Settings are one contract, `src/shared/settings.ts`, and one store, `stores/settings.ts`.** The
  schema is what main persists, what the `settings:get`/`settings:set` rows validate, and what the
  renderer's store holds, so a new setting is one key there plus one row in
  `lib/settings-catalog.ts` (which `settings-catalog.test.ts` insists on). Stored values are only
  the reader's *choices* — `resolveSettings` fills the rest — so a reset is a key removed, not a
  default written down, and the dialog can tell which rows to offer a reset on. Every key salvages
  on its own (`.catch(undefined)`): a hand-edited font size costs that setting, never the file.
  The dialog (`components/SettingsDialog.tsx`) is tabs, one section at a time, with a search
  that cuts across them; the code-font row lists the monospace families installed on the
  machine (`lib/local-fonts.ts`: Chromium's `queryLocalFonts`, each family measured on a canvas
  because the API has no monospace flag) behind the bundled Geist Mono.
  `lib/apply-settings.ts` is the only module that turns the resolved record into DOM state (the
  theme on `<html>`, the `--diffs-*` typography variables, the `--code-font` hook that
  `design/globals.css` leaves in the `--font-mono` token); the store takes it as an injected
  function so its tests run without a document. The one app-wide preference *not* in there is the
  split ⇄ unified diff layout (`stores/ui-prefs.ts`, localStorage): it is a working mode flipped
  from the title bar, deliberately kept where it was. A catalog row is a closed union of kinds —
  `select`, `number`, `font`, `boolean` (`useGh`, on by default, among them), `watch` (`queueWatch`, "Check for new review requests", first in the Pull requests tab: an interval like a select's, drawn by `components/settings/QueueWatchRow.tsx` with one line under its sentence that says how main's check stands, which `lib/queue-watch-row.ts` decides and `lib/queue-watch-words.ts` words: why it is paused, with the GitHub tab's link, or how the reader is told, a notification, or on a build not signed by its developer the Dock icon's bounce and the New mark, with why, and when a check last finished), a multi-line `text`
  (the PR prompt template and the re-review one, `pullRequestReReviewPrompt`, which adds `{since}`
  for the commit the last review read; each with its placeholders and the schema's own
  `maxLength`; both take `{history}`, the pull request's history file, which every surface that
  builds such a prompt writes at that moment through `stores/pull-request.ts`'s
  `promptHistoryFor`, and which becomes a phrase saying there is none when it cannot be written,
  `lib/prompt-history.ts`), a one-line `line` held to a format by its `accept` (the GitHub username), and one
  row that is not a setting, `ghLocation` ("Where gh is"): main runs that file, so main keeps it
  (`main/github/gh/chosen-gh.ts`, a key of main's own in `settings.json` that `settings:set` does
  not accept), chosen only in main's own open dialog (`github:choose-gh`, which carries no path) or
  forgotten (`github:reset-gh`), and the row shows what `github:status`'s `chosenGh` says. The second row that is not a setting is `agentCommand` ("Start your agent with a command", `components/settings/AgentCommandRow.tsx`), for the same reason: main runs the line, so main keeps it, and only once the reader confirms it in main's own dialog. The row edits a draft and proposes it on Save… (⏎ too; blur never saves, because a dialog that opens when focus moves is a surprise; Esc puts the saved line back); its state is one closed union decided by `lib/agent-command-row.ts`, its preview draws the argument list main will pass, the program and then one box per argument with each value boxed inside it, filled from the reader's first queued pull request (`lib/agent-command-preview.ts`), and every sentence is `lib/agent-command-words.ts`'s. Any catalog row may carry `keywords`, words the search matches that its label and description do not say ("herdr", "tmux", "shell"). The
  GitHub tab (`components/settings/GitHubTab.tsx`) draws only what the state main reports needs,
  and `lib/github-settings-tab.ts` decides it per state, with a test each. First, always, a block
  that is **not a setting** (`GitHubConnection.tsx`): how Reviewer reaches GitHub now, in one
  sentence with the one action that changes it and Check again as a text link
  (`lib/github-connection.ts` words every state; the only command it shows is one the reader
  types, never one the app runs for them). Then the username row, only while gh is not connected
  (hidden is drawing, never a reset); the token block (`GitHubTokens.tsx`), also not a setting,
  behind "Use a token instead", open while gh is missing or off and folded otherwise; and an
  Advanced fold at the bottom holding `useGh` and "Where gh is", open while gh is off, with
  "Where gh is" drawn outside it while gh is missing or too old. A run main refuses GitHub for
  draws the sentence alone. A search draws every row it matches flat, whatever the state. A token
  never enters `Settings`, the settings store or the disk. The dialog's tab is the store's (`dialogSection`), so a "Settings ▸ GitHub"
  link elsewhere in the window (`GITHUB_SETTINGS_PLACE`) opens the dialog on that tab.
- `@/` resolves to `src/renderer/src` and nothing else (identically in `electron.vite.config.ts`,
  `vite.preview.config.mts`, `vitest.config.ts` and `tsconfig.web.json`). `src/shared/` is therefore
  always a relative path — which is how you can tell at a glance that an import crosses the
  renderer boundary. Components use `@/`; `lib/` and `stores/` mostly use relative paths.
- **Rail sections read the store; rows take props.** A section is a region mounted once and can name
  its own state (`LayerList` → layers, `CommentsPanel` → comments); anything drawn once per item
  takes what it needs. `components/ReviewRail.tsx` states the rule, `components/rail.tsx` owns the
  shared row/section vocabulary so four widgets in one column cannot drift apart again.
- **The start screen's foot line is the only entry to a plain session drawn in the window.** `PlainDiffFoot` in `components/StartScreen.tsx` — "No review to read? Open a repository ⌘O…" — calls the same `openRepository` as File ▸ Open Repository… and the `?` sheet's row, and takes its key from `lib/shortcuts.ts`. It is one faint `text-xs` line pinned under the list, not a heading, a button or a `+` menu: a plain diff is a different errand from reading a review, so it stays out of the sight path (the headings, the prompt, the list) while still being words on the one screen a person with no review is standing on. `StartScreen.tsx`'s header holds the argument, including why the two doors that used to sit at that foot do not come back. Review Pull Request… opens empty only from File (⇧⌘P) and the `?` sheet; the screen draws no button for it, and reaches it only from a queue row that cannot go straight through (`main/menu.ts` and `PullRequestDialog.tsx` both say so).
- **While gh is ready, the start screen opens on the reader's pull requests, and its order is the reader's day.** With `gh` ready the queue is the daily errand and comes first; asking an agent for a review of a local branch is the second, so "Ask your agent for a review" moves out of the fixed header into the scroller, under the queue (fixed at the top it took almost half of an 800×500 window and left fewer than three pull requests in view); the reviews tied to no queued pull request are the third, "Other reviews". Only the search field stays pinned. `components/ReviewQueue.tsx` draws `github:review-queue` (asked as the reader's `gh`, `stores/review-queue.ts`) joined with the reviews here by `shared/review-queue.ts` (shared because main's background check needs the same standing; `lib/review-queue.ts` keeps the words and the row's action): one standing per pull request, decided in one order (`standingOf`), in three bands (Needs your review, Your review in progress, Waiting on the author), and under each pull request its reviews made here, newest first and drawn by `RecentReviewLines`, the newest always and the rest behind "N earlier reviews", what each read said in words, never a commit. `reviewsOf` in `shared/review-queue.ts` is the one join, so the queue and `reviewedHere` agree on the newest review. Those reviews are left out of the list under it, which is then "Other reviews" (`claimedReviews`); a search hides the queue and lists every match flat. A first-band row's Review or Re-review is the overview's Fetch new commits (`fetchNewCommits`, one store action for both), then the pull request's history written (`promptHistoryFor`), then the prompt from `lib/pull-request-prompt.ts`, where both builders live, naming that file, copied, with Copy again on the row. With the reader's command saved and this run of the app running one, the press runs it instead of copying (`lib/agent-command-press.ts`, the one rule the row, Review Pull Request…'s fetch and the overview's moved callout all ask; a run main refuses falls back to exactly the copy): the button carries a terminal glyph and its tooltip names the program, a faint line under the queue's heading says "Review and Re-review run X." with Change (Settings ▸ Pull requests), the button is held while that pull request's run is out, and `components/CommandRunLine.tsx` says how the run went under the row; a row with no base from GitHub, or no checkout known, opens Review Pull Request… on that pull request instead, whose fetch then builds the prompt the queue offers for that pull request (`queueActionFor`: its re-review since the same commit, else a first review), however the dialog was opened. While main's background check is off, a faint Notify me (a bell) sits before Refresh in the queue's heading; it chooses every 10 minutes, and for the rest of the visit a faint line under the heading says what now happens in the way this build can do it, with Change. A row main told the reader about and they had not seen carries a dot in its left gutter and the word New before its age (`stores/queue-watch.ts`'s marks), so no other text moves; a click on the notification (`queue-watch:show`) brings the start page forward (the start tab opened last, else a new one, never replacing a review) and scrolls the first marked row into view. Without gh the page is what it was to the pixel, and the dialog's inbox (username only) is that reader's list; with gh the dialog draws no inbox, because the queue is it. `ReviewHistory.tsx`'s and `StartScreen.tsx`'s headers hold the argument.
- **History is per tab, browser-style, and every move goes through one door.** Each review tab keeps back and forward stacks of places (`lib/history.ts` holds the model, and why it replaced the overview's old *trip* and its floating "← Back to overview" pill): a place is the Summary (at its exact pixel, with its focused row and the rows open on it) or the Guide at its exact pixel, or the diff's chapter, focused file, focused comment and a `DiffAnchor` — the file holding the viewport's top edge and the pixel offset into it, not a raw `scrollTop`, which a remounted CodeView's estimated item heights would make wrong (`lib/scroll.ts` says why). In memory only, `HISTORY_LIMIT` (50) per stack, dropped with the tab; start tabs have none. The title bar's ‹ › (`components/HistoryButtons.tsx`: first after the traffic lights, disabled and never hidden), Go ▸ Back / Forward on ⌘[ / ⌘] (menu accelerators; a trackpad `swipe` from `main/window.ts` arrives on the same two channels, and only fires with macOS's three-finger "Swipe between pages" setting) and the mouse's back and forward buttons (`useHistoryCommands` in `App.tsx`, which stands down in a text field and under a modal, because Back to a page unmounts the diff pane and a comment draft with it) all end in `goBack` / `goForward` (`stores/review/history.ts`). The location fields — `surface` (`summary | guide | diff`), `activeLayerId`, `history` (`LocationKey`) — are written only by `navigate` (every move: records the place being left, truncates forward, never pushes a place identical to the last) and `travelTo` (Back and Forward: pushes nothing, and skips entries identical to where the reader stands) in `stores/review/slice.ts`, through `moveSlice`. `setSlice` takes a `SliceWrite`, which has no location keys, so a navigation that forgot to record its step does not compile; `stores/review/navigation.test.ts` backs that against the source, and a destination is built only by `slice.ts`'s `toPage` and `toDiff`. A move is a *jump* (always a step: the rail's rows, `o` and `⇧O`, a `<Chapter>` or `<Finding>`, a reference, the tree's file row, the pages' doors, the Summary's Open in diff) or a *walk* (j/k, n/p in the diff and the Guide, ⇧R, the chapter chevrons: a step only when it changes the surface or the chapter). The place being left is read at the moment of the move, never on arrival: each mounted surface lends the store a reader of its live position (`registerPlaceReader` — a page's scroller, `components/DocPage.tsx`; the diff's CodeView through `anchorAt`), because a debounced report is stale exactly when a click follows a scroll. A return to the diff is a `pendingScroll` of kind `anchor`, served by `use-diff-scroll` (where a request arriving with a layer change outranks the layer's reset to the top); a return to a page is a `docReturn` naming that page and its position, the top a position of 0 like any other (`lib/scroll.ts`'s `DocReturn`), exact because `MermaidDiagram` recalls a diagram it has already drawn in its first render (`createDrawnDiagrams`) and a Summary entry carries the rows that were open when it was recorded (`openFindings`), which `travelTo` puts back on the session in the write that owes the position (a row whose finding is gone dropped), so the page is the height the position was measured on when it is served. Each page keeps its own position (`docTops`). Going *to* a page (`o`, `⇧O`, the rail's rows) is the hub landing instead — on the Guide the soloed chapter's section, else the last position; on the Summary the last position (`planDocReturn`). The doors that do two things (`openLayerFile`, `openLayerComment`) are single store actions because two calls would be two steps. Scrolling, folding, find, marks, opening a finding on the Summary (`toggleFinding`) and moving its focused row (`focusFinding`, `stepFinding`), writing a comment and an outside-the-diff popover are never navigation, and there is no timer.
- **A review with an overview opens on its Summary, and the Guide is one move away.** The renderer's location is one closed union, `surface: "summary" | "guide" | "diff"` (`stores/review/slice.ts`), drawn by a closed switch in `App.tsx`; `o` toggles the Summary and the diff, `⇧O` the Guide and the diff, and the rail leads with a row for each (`components/PageRow.tsx`). Both pages stand in `components/DocPage.tsx`'s frame, which owns their scroll mechanism. `components/SummaryScreen.tsx` is the first screen: the pull request's block, the agent's title, the verdict with the findings counted by severity and under them the author's `because` (only with a verdict, so a reason with no verdict, which the gate refuses and a tolerant read still opens, draws nothing; without a verdict the counts sit on the Findings heading), the author's `about` as the lead, or for a review written before the key the overview body's first paragraph with Continue in the guide (`lib/summary.ts`'s `summaryVerdict` and `summaryLead`), both keys drawn as comment-tier inline markdown by `components/Markdown.tsx`'s `InlineProse` (`shared/markdown.ts`'s `INLINE_MARKDOWN_PLUGINS`: the comment tier with its block constructs off in the tokenizer, a link drawn as its words), and read by no other surface, the change's facts with Read the guide and Review the diff, and the findings grouped Blocking, Important, Minor, Not ranked, in diff order inside a group (`lib/summary.ts`'s `summaryModel`; one flat list when no finding is ranked). A finding is a row whose header says the claim the body opens with (`findingClaim`), else, when that block holds no words (a link definition, a rule, an empty fence), the first line of the first block that has words, else its place, so no row is blank (`rowWords`); it opens in place into the diff card's own pieces in the card's order: the body, less the one block the header's words come from when they are all of that block, wherever it stands, with every block before and after it kept (`lib/summary.ts`'s `bodyAfterClaim`; one reading, `headerReading`, decides both the header and the cut), the finding's own lines (`components/document/FindingSlice.tsx`: the anchor cut from the loaded diff by the `<Diff>` figure's own `SliceLines`, under a header whose Open in diff is the row's door into the diff, held to `figures.test.ts`), `CommentPostable` with every way the author's text leaves by the card's rules (Post, Copy, Copy & open on GitHub, the posting state and its failure line), `CommentEvidence`, the mark menu, Copy as prompt and the card's pull request glyph. Open in diff is `openLayerComment` for the first chapter covering it (`shared/layers.ts`'s `firstLayerCovering`) or `focusComment` when none does; a finding whose anchor no longer places draws the Outdated line and no slice, and keeps an Open in diff of its own. A marked or posted row dims in place and never moves. The focused row is the session's `activeCommentId`: on the Summary `n`/`p` move it down and up the page's own order (`summaryOrder`, stopping at both ends, `stepInOrder`) and stay on the page, `⏎` opens or shuts it, `Esc` clears it, and a click or Tab onto a row focuses it (`focusFinding`, which writes `rowFocus`: the page owes the diff no jump); it wears the kit's focus shape, follows into view when it moves while the page is up and never on the mount, which is the page frame's to place (`rowToFollow`), and comes back with Back. No key opens the diff from it; the open row's door is a Tab away. At 800×500, for a review of a local branch, the title, the verdict and the first finding are on the first screen; under a pull request's block the first finding is in the usual case (the description folded, no moved callout, no "branch is now at" line: clear by 99 px for the bare block, 16 with the activity strip and the pending line), and the callout, the drift line under the stat row or an opened description push the findings down (10 px past with the drift line beside the strip and the pending line; with the callout up the Findings heading still shows; an opened description takes the screen), with nothing further giving way, because what is left is the page's answer. Under `index.css`'s `short` variant the frame's inset, the pull request's block and the header's gaps tighten and the reason and the lead stop at two lines each, the rest needing a taller window (a lead that is the body's opening paragraph also goes on in the Guide; an `about` and a `because` are drawn nowhere else), and both go under a pull request's block, the price of the first finding staying on screen in the usual case; in a row the place and then the tag give way to the claim (`SummaryScreen.tsx`'s header has the measurements). `components/GuideScreen.tsx` is the old overview less the pull request's block and the verdict: the body, every chapter as a section, and the floating pill.
- **A review of a pull request opens on one block under the pull request's name** (`components/PullRequestIdentity.tsx`, whose header is the argument), at the head of the Summary, above the agent's title and set apart from it by a hairline and real space, so the title starts a part of its own. The block is `text-sm`, the name in the foreground and the rest muted, its groups 12px apart. In order: the name, which is the link to the pull request (there is no separate `Open on GitHub`), always, from the artifact alone, then GitHub's title only when it differs from the agent's (`githubTitleShown`); the facts line, state, author and `feature → main` (the one spelling of branches, the rail's bar uses it too), or whom a private pull request was hidden from (`lib/pull-request-facts.ts`); a warning callout only when it moved past the commit the review read, with Fetch new commits and then the re-review prompt (`PullRequestMovedLine`, decided by `lib/pull-request-moved.ts`); for a reader who is signed in, one wrapping status strip of checks, reviewers and open conversations with the detail in each item's tooltip, then the author's description, folded and capped when open (`PullRequestActivity`, decided by `lib/pull-request-activity.ts`); and last, the pending line, while there are drafts pending on GitHub: the way to GitHub's Submit (`Finish on GitHub`, a link, never a submit control). The count ready to post is the Summary's Findings heading's Post N to GitHub…, which opens the sheet the rail's foot opens under the same name (`PostReadyButton`). The rows that wait on GitHub are held empty while it is asked, so the title does not jump. The issues it closes and the conversations where the review comments are not on the page. A part GitHub did not answer is drawn as nothing, none of it offers a write, and it draws no avatar or other remote image.
- **Prose links only what main will open, and draws no remote image.** `components/Markdown.tsx`
  draws a web link as a link only when `shared/external-url.ts`'s `isAllowedExternalUrl` says main
  will open it (https only, the predicate `main/external-links.ts` holds at the door), and anything
  else as its words, with the address in a tooltip. An image is its alt text, linked to its
  address: the window's CSP (`img-src 'self' data:`) would block a remote image and leave a broken
  frame, and a pull request's description, full of screenshots, is prose this renderer draws too.
  `github` is opt-in like `tier="document"`, and read on either tier: for a review that names a pull request, GitHub's shorthand
  (`#123`, `owner/repo#123`, a commit sha, `@login`) becomes links into that repository
  (`shared/markdown-autolinks.ts`). The "For the author" text never takes it, because GitHub links
  it once it is posted.
- **The `rvw` notice takes its own height.** `components/CliBanner.tsx` sits in `AppShell`'s
  `notice` slot at the top of the content well, and the surface starts under it: every surface
  puts the first thing the reader came for at the top of the pane, and a pill laid over it covered
  the Summary's pull request line. It has no close button; it goes when `rvw` is reachable
  (`cliNoticeShowing`).
- **A comment's `postable` is the agent's or nobody's.** `postable` is the comment as it would be
  posted to the PR's author, written by the agent during the review (`skills/present-review`
  teaches it). `components/CommentPostable.tsx` draws it beside `CommentBody`, never inside it, and
  the app never offers to write one — no "write postable" action, nothing seeded from `body` — only
  to refine an existing one, where saving it empty removes it. Every way it leaves the app (Copy,
  Copy & open on GitHub, main's poster) and the Post to GitHub sheet's rows go through the one
  function `shared/postable-comment.ts`, so what is read, copied and posted cannot differ. A card
  offers Copy and Copy & open on GitHub only while it offers no Post (`byHandOffered`), so a
  connected reader sees one way out, not three.
- **Posting is one sheet, and the reader's mark is its one selection.** `components/PostSheet.tsx`
  (Post to GitHub…, opened from the rail's foot, and by Post N to GitHub… on the Summary's
  Findings heading, `PostReadyButton`, drawn only while a comment is ready) lists every
  comment with text for the author, grouped Ready, Held back, On GitHub, Can't post, all decided
  by `lib/github-posting.ts`'s `postSheet`; the button's batch is its Ready group
  (`postAllBatch`), so the count shown and the comments sent cannot disagree. Hold back writes the
  `skipped` mark and Include clears it, through the same `setCommentResolution` the card uses: no
  checkbox, no second selection kept beside the marks (that header holds the argument). The sheet
  offers drafts and their removal and never a submit, approve or request-changes control or a
  review body; its footer's "Finish on GitHub" is a link to the Files tab. Its posts are the card's
  store actions, so main's head-moved answer raises the one `HeadMovedDialog`, over the sheet.
  Whether it is open is per window (`stores/post-sheet.ts`), not per session, and not persisted.
- **Keyboard.** `lib/shortcuts.ts` is the vocabulary — the sheet, the tooltips and the recents
  footer all derive from it, and advertising an unregistered key is a type error. It is deliberately
  *not* a dispatch table: handlers stay in the short switch beside the state they act on, guarded by
  `lib/shortcut-guard.ts` (`shortcutBlocked`, `isEditable`, `modalOpen`). Chords that must fire
  from anywhere — ⌘T, ⌘W, ⇧⌘O, ⇧⌘P, ⌘1…⌘9, ⌃⇥, ⌘[ / ⌘] — are menu accelerators in `main/menu.ts` instead,
  precisely because those window handlers stand down inside a text field and under a modal. A
  single letter is the other way round: `G` (open the pull request on GitHub) and `⇧G` (the focused
  comment's lines, else the focused file, in the pull request) are the window's (`App.tsx`), and do
  nothing on a review that names no pull request, because a menu accelerator would fire while the
  reader types a comment. File ▸ Open Pull Request on GitHub goes to the same place with no
  accelerator, and is disabled while the active tab names no pull request — `syncPullRequestMenuItem`
  sets it on every session change — because a review of a local branch has no fix to explain, unlike
  Open Repository in Editor, which stays enabled and answers with a sentence.
- **DOM lookups use `getElementById`, never `querySelector("#" + id)`.** The ids are data — a layer
  id like `reviewer:uncovered`, a session uuid — and `:` in a selector throws `SyntaxError` inside a
  mount effect, which blanks the app. `dom-ids.test.ts` asserts this against the source;
  `unicorn/prefer-query-selector` is off for the same reason.
- **Styling.** Tailwind v4, tokens from `design/globals.css` (hand-maintained — read
  `design/README.md` before touching it), classes merged through `cn()` in `lib/utils.ts`. Reach for
  the existing recipe before writing a fourth: `ui/surface.ts`'s `POPOVER_SURFACE` for opaque
  floating surfaces, `Glass.tsx` + `ui/dialog.tsx`'s glass variants for the ones the reader's work
  shows through, `cva` variants on `ui/button.tsx` for chrome.
- **The artifact's prose is two tiers, and only the document tier draws anything.** `shared/markdown.ts`'s header states them: the *comment tier* (a comment's `body`, `evidence`, `postable`) is plain CommonMark + GFM — `postable` goes to GitHub and is rewritten by offset, `evidence` is verbatim tool output — and the *document tier* (the overview `body`, a layer `description`) is the same plus PascalCase JSX-style component tags the app draws in its own style. The tags ride inside the existing strings; `ReviewArtifact` did not change for them, so an older build opens the file and shows a tag as text. The pieces: `shared/document-components.ts` is the **one catalog** (per tag: name, block/inline placement, a strict zod schema over its string attributes, whether it holds markdown, a description and an example) and `readTag`, the single reading the gate and the renderer share; `shared/document.ts` is the parser (`DOCUMENT_PLUGINS`: `micromark-extension-mdx-jsx` + `mdast-util-mdx-jsx`, **no expressions and no acorn**, indented code, HTML and `<url>` autolinks switched off as MDX does, and a placement pass that lifts a block tag standing on lines of its own out of the paragraph the parser put it in — inside a list item too, so a `<Diff>` indented to a numbered step's text belongs to that step, while one at the left margin ends the list) whose `parseDocument` never throws; `tools/review-validator.ts` refuses a field that does not parse or a tag `readTag` refuses, located by line:column inside the field's string; `rvw components` prints the catalog (`tools/review-components.ts`). In the renderer `Markdown`'s `tier="document"` (opt-in; the comment surfaces leave it at `"comment"`) parses with the gate's list, falls back to the comment tier when the field does not parse, and marks each tag as a plain `div`/`span` carrying the parsed tag as one property (`lib/document-tags.ts` — never `remark-rehype`'s `passThrough`, which would make the author's tag name an element name); `components/document/tags.tsx` re-reads the mark through the catalog and draws it from a `{ [N in TagName]: Component }` record, so a catalog row without a component is a compile error, or draws the tag's children plus a muted "needs a newer Reviewer" / "could not draw" chip. Tags take no `class`/`style`, a code-bodied figure is a fence and never a tag's children, and no tag is ever an HTML escape hatch.
- **A diagram fence — ```` ```mermaid ```` or ```` ```reladraw ```` — is drawn on the artifact's prose and nowhere else.** `shared/diagrams.ts` names the languages (`diagramLanguage`, the one reading of an info string the gate and `Markdown`'s `pre` share, and a no-default switch there draws each). A mermaid fence is drawn in `Markdown`'s document tier (`tier="document"`), which is opt-in: the overview and the layer descriptions pass it, the comment surfaces do not, and there a fence stays its source. `lib/mermaid.ts` is the pure half (the fence read, the theme, the fallback decisions) over `shared/mermaid.ts` (the hardened `MERMAID_CONFIG` and the size refusal, shared with the gate); `components/MermaidDiagram.tsx` is the effectful one, and its header is the argument for the renderer's one insertion of markup derived from artifact text — read it before touching the config or upgrading mermaid. A diagram is drawn in the app's palette, not one of mermaid's: `lib/apply-settings.ts` reads the theme's tokens back off the document as `#rrggbb` (`readPalette` — mermaid's colour maths throws on `oklch()`), `lib/mermaid.ts` maps them to `themeVariables` over the hardened `MERMAID_CONFIG`, and mermaid is re-`initialize`d once per theme, with every mounted diagram redrawing because the resolved theme is a dependency of its effect. A new palette token a diagram needs goes in `DIAGRAM_TOKENS`, which a test holds against every theme block in `design/globals.css`. Three rules are held against the source by `MermaidDiagram.test.ts`: mermaid's code is reached only through `import("mermaid")` (an `import type` erases; a static import moves the largest dependency in the app into the entry chunk), `dangerouslySetInnerHTML` appears in that one file, and the comment surfaces never pass `tier`. No `rehype-raw`, ever — the diagram must not become a general HTML escape hatch. **reladraw** (pinned to exactly `0.37.0`) is the other diagram. Both engines are *gated* by `cli/diagrams.ts`; reladraw differs from mermaid in being *never inserted* (below). Its gate: `shared/reladraw.ts` is the one draw, taking the library as an argument (`import type` only), which `cli/diagrams.ts` hands the pure validator as an injected checker — a source that does not draw is a `diagramInvalid` problem located at its line inside the field; reladraw's own findings and a colour written by hand are `diagramFinding` warnings — and the renderer calls with the same measurer (reladraw's monospace one), so what the gate measured is what is drawn. Mermaid is gated too, by `mermaid.parse` under plain node: a source that does not parse is `diagramInvalid` at its line and column (`shared/mermaid.ts`'s `mermaidFailure` reads jison's and langium's errors, and maps back past the lines mermaid strips before parsing). `cli/diagrams.ts`'s header is the argument — DOMPurify's singleton is given a no-op `addHook` and an identity `sanitize` because parsing sanitizes nothing anyone sees, the async verdicts are resolved by a probe run of the synchronous gate, and the layout engines (`elkjs`, `cytoscape`, `katex`) are stubbed out of the bundle; `dompurify` is an explicit devDependency for that reason. A reladraw fence is checked with `edge-crossings` on, which reladraw ships off; a file that states the check either way is obeyed. `tools/reladraw-guide.ts` is reladraw on one screen, printed by `rvw components` and pinned to the installed version, with every example drawn clean by a test; `rvw emit --diagrams <dir>` (`tools/diagram-previews.ts`) writes each reladraw diagram as SVG in the default light and dark palettes, refused draft or not, never moving the exit code. And reladraw, unlike mermaid, is *never inserted*: `components/document/ReladrawDiagram.tsx` draws the SVG as an `<img src="data:image/svg+xml;base64,…">`, where it runs no script, loads nothing and follows no link, in a `Theme` built from the palette (`shared/reladraw.ts`'s `reladrawTheme` over `readPalette(RELADRAW_TOKENS)`, held against every theme block like `DIAGRAM_TOKENS`; the colour arithmetic is `shared/palette.ts`, shared with the previews), which beats the file's own `diagram theme:`. It is reached only through one `import("reladraw")` (`ReladrawDiagram.test.ts`); once loaded a draw is synchronous, so every diagram after the window's first is drawn at its final size in the render that mounts it. **Both engines are drawn into `components/DiagramViewer.tsx`'s `DiagramFrame`**: inline, the box is sized by CSS alone (`lib/diagram-view.ts`'s `inlineBox` — `width: min(room, natural)` and an aspect ratio, capped at `INLINE_MAX_HEIGHT`, centred by equal margins), never scaled up; the room is the column, except in the overview body, which sets `--diagram-room` to its whole pane less padding (`[data-diagram-room]` in `index.css`, the scroll box an `@container`) so a wide diagram breaks out of the prose measure — reset to the column inside a list item, callout, quote or table cell, and its final height in the first layout, which the scroll return needs. The box is a live pane: pinch or ⌘-wheel zooms inside it about the pointer and a drag pans once zoomed (`INLINE_FRAME`: never below fit, no gap at the edge, so at fit a drag does nothing), a corner toolbar shows on hover and keyboard focus, and zooming changes what the box shows, never the box. **A plain scroll over it is never taken** (`wheelIntent`'s `pass`: no `preventDefault`), so the overview scrolls past a diagram as past a paragraph. A double-click (two presses within `CLICK_SLOP`, so two drags are not one) or Enter opens the full-window view — `ui/dialog.tsx`'s `full` variant, the same Base UI dialog edge to edge over the title bar on the page background, with one glass island in the overview island's recipe: ← Back, zoom, and native full screen (`f`; the Fullscreen API on `document.documentElement`, so portals stay above it). There a scroll pans. Esc leaves native full screen first and goes back only from a window (`escapeIntent`); going back leaves native full screen too, and the overview, never unmounted, is where it was. The geometry and every gesture decision are `lib/diagram-view.ts`, pure and tested — no pan/zoom library, its header says why — and the keys are `lib/shortcuts.ts`'s `diagram` group, read by handlers on the diagram itself: the column's under `shortcutBlocked` (arrows only once zoomed), the full view's under `chordOrTyping` (`shortcutBlocked` minus the modal check, which would block a modal's own keys). Both panes resize the drawing rather than scaling it, so reladraw's `<img>` stays sharp; mermaid's SVG goes through the same `MermaidSvg` element, so the one insertion site stays one.
- **The diff surface is `@pierre/diffs`.** The app owns the parse (`shared/diff/patch.ts`), the one
  line walk (`shared/diff/walk.ts`), anchoring (`shared/diff/anchor.ts`) and the slots
  (`components/diff/*`); rendering, highlighting and the worker pool are the library's. Render props
  handed to `CodeView` must be passed by name — an inline arrow rebuilds every portal on every
  render, which `DiffView.test.ts` asserts against the source.
- **Code in the document tier is drawn by the same library, in the same pool and look.** A `<Diff at='path:12-30' />` tag is a slice of the loaded diff — re-derived, or a frozen review's embedded patch, the same `diff.files` either way — and a fence naming a language is highlighted (`components/document/DiffSlice.tsx`, `CodeFence.tsx`, both through `useSurfaceAppearance` in `lib/diff/use-diff-options.ts`, which the pane reads too). A slice is **synthesised patch text for the range, parsed** under its own cache key (`lib/diff/slice.ts`), never a `FileDiffMetadata` edited by hand; which rows it holds (the other side's lines facing the range's, by the same index pairing split draws, widened to the rest of a change whose end the range reaches, plus a deletion strictly between two of its lines — so a slice always shows the old and the new together, which the catalog's `Diff` description states to authors) is decided there, off `walkFileLines`. A `focus='18-19'` on a `<Diff>` or `<Code>` is drawn as Pierre's own controlled `selectedLines`, never a second emphasis: the catalog refuses a focus outside `at` (a `superRefine` on the row, so gate and renderer refuse it alike), and `focusSelection` hands Pierre only a range both of whose ends the figure holds, because its render throws on any other. The gate places a tag location exactly as it places an anchor — one hunk, current path — through the catalog's `tagLocations` (`tools/review-validator.ts`'s `tagLocationOutdated`), and a `<Diff>`, `<Code>` or `<Compare>` past `DIFF_SLICE_LINE_BUDGET` lines is a `sliceLong` warning. A `<Compare left='…' right='…' />` (`components/document/Comparison.tsx`) is the one figure whose patch no git diff holds — two ranges, often in two files — so `lib/diff/slice.ts`'s `comparePatch` *computes* it (`diff`'s `diffArrays`, capped by `MAX_COMPARE_EDITS`) and writes one hunk whose `@@` header carries each side's real first line, not Pierre's `parseDiffFromFile`, which numbers both sides from 1. `mode='side'` draws the same two sides as two context-only columns instead (`compareColumns`: no `+`, `-` or tint, always wrapped), for a mapping, a rewrite into another shape, or prose, where a line diff is all red beside all green; `planCompare` takes the mode, and which side is missing, loading or unavailable is decided the same way in both. Each side is held to catalog rule `lines` and read the way the gate checked it (`compareSource` in `lib/document-figures.ts`): inside one hunk, either side, from the loaded diff (so a frozen review draws it); else, new side only, at the head through the shared `use-head-text.ts` hook — the one memory of head reads `HeadLines` uses too. The diff a figure cuts from reaches it from `Markdown`'s `figures` prop through a context (`components/document/context.ts`), never the store; every figure reserves its height from its row count before Pierre draws, because the overview's scroll return needs the page at its final height on mount — capped at `MAX_RESERVED_ROWS` (`lib/document-figures.ts`), because an ungated range can be as long as a safe integer. `components/document/figures.test.ts` holds the figures to no state, no store, no `disableWorkerPool` and render props by name.
- **Code outside the diff is read at the review's head, by both sides, the same way.** A file the diff does not carry is unchanged, so it has one text: the one at `reviewedHead` (else the artifact's `head`). `shared/head-file.ts` states it and owns the one line count (`fileLines`). A `[label](path:lines)` reference to such a file — in the document tier and in `postable` — and a `<Code at='path:20-34' />` (catalog rule `head`: any file at the head, in the diff or not, no `@deletions`) are checked by the pure gate against a `HeadLookup` the CLI builds with git and injects (`cli/head-files.ts`: lazy, so a review naming nothing outside its diff spawns nothing; `ls-tree` then `cat-file`, no stderr matching), as `referenceNotAtHead` / `tagLocationNotAtHead` with a `HeadMiss` reason; a reference to such a file may not say `@deletions` (`oldSide`: it has one side, and a postable carrying the suffix would reach GitHub as a false "before this change"). A read git could not make is never a pass and never a review problem: `check` and `emit` exit 2. Without a lookup a reference outside the diff is `unresolvedLink` as before. In the app the same text comes over the existing `git:file-contents` channel with a `ref` source (`lib/head-files.ts`: `headSource` — null for a frozen review, which draws a quiet unavailable line — and `createHeadTexts`, an external store so a figure holds no state and a read survives leaving the overview); `components/document/HeadLines.tsx` draws it as a context-only hunk through `FileDiff` (`lib/diff/slice.ts`'s `headExcerpt` — Pierre's `File` cannot number from line 20), reserving the range's rows first. A `<Code>` is `CodeExcerpt.tsx`; a reference to a file outside the *whole* diff opens those lines in a popover over the prose (`OutsideReference.tsx`, on `ui/popover.tsx`) instead of navigating the diff pane, and is no navigation act, so it records no step in history. A reference to a diff file outside a soloed chapter stays dead, as before.
- **A `<Chapter label='…'>` links a layer by its exact label, and opens it through the rail's own navigation.** The catalog's `chapterMatches` is the one resolution: the gate refuses anything but exactly one layer carrying the label (`chapterUnresolved`, naming the near miss or the clashing ordinals), and the renderer (`lib/chapter-link.ts`'s `chapterTarget`, `components/document/ChapterLink.tsx`) links only exactly one and otherwise draws the words. Nothing followable sits inside another — no reference or `<Chapter>` in a `<Chapter>`'s words, no `<Chapter>` in a `[label](…)` or a reference-style `[label][ref]`, which renders as the same anchor — because that is a button inside a button and one click running two navigations: the gate refuses it (`shared/document.ts`'s `nestedLinks`, `linkInLink`), and the renderer, for an artifact nobody gated, draws the inner one as words under `components/document/context.ts`'s `InLink`. A surface hands it `chapters` (`ChapterLinks`: the session's layers and `setActiveLayer`) through `Markdown`, like `links`; following it is `setActiveLayer`, which leaves the document through `navigate`, so a chapter link is a step in history exactly as a section heading is and nothing new writes a location.
- **A `<Finding at='path:12-14'>` is a card for one of the review's comments, named by its place.** The catalog's `findingMatches` is the one resolution: the comments whose anchor is exactly that file (as the comment writes it, no rename folding), side and lines — exact only, never overlap, because the renderer re-runs it over the session's live comments, which the reader adds to and deletes from, and under an overlap fallback a comment the reader wrote, or the deletion of the one named, would silently move the card onto a comment the author did not name. The gate refuses anything but exactly one (`findingUnresolved`), and keeps overlap's convenience as a hint instead: a place overlapping one comment's lines is refused with that comment's anchor spelt to paste (`findingOverlaps`), else the comments on that file and side are listed. It is not placed against the diff — the comment is, on its own. The renderer (`lib/finding-link.ts`'s `findingTarget`, `components/document/FindingCard.tsx`) draws the comment's severity and tag through `CommentMeta` and the claim its body opens with (`findingClaim`, the rail's own `flattenMarkdown`), nothing copied into the prose, and opens it with `focusComment` — the rail row's verb, handed in as `findings` (`FindingLinks`) through `Markdown` like `chapters` — so it leaves the document as a step in history. A place that names no one comment draws a quiet line, not a card for a guess.
- **A callout's `decision` tone means what the reserved comment tag `decision` means: a call the reader has to make.** A choice the change already made is a `note`. The two used to mean opposite things under one word (`CALLOUT_TONES`' doc says so); keep them aligned.

## Main

- One `electron-store` for everything main persists *at app level* (`main/store.ts`): the reader's
  settings (`shared/settings.ts`, through `main/settings.ts` and `main/user-settings.ts`), the
  onboarding flag, main's own two keys (`ghPath`, and `agentCommand`, the reader's command), window geometry, the relocations a reader made (`review/relocations.ts`), and
  the checkout remembered per GitHub repository (`pull-request/checkouts.ts`'s
  `pullRequestCheckouts` — memory about the machine, not a preference, so not a `Settings` key).
  One atomic write path (temp file + rename), one file to reason about, one place a test can
  redirect. Each owner validates its own keys on read and carries the other owners' keys through a
  whole-file write untouched. Two things are deliberately outside it: sessions are their own
  `electron-store` (`sessions.ts` → `sessions.json`, with a version envelope and per-session
  salvage), and read progress is one small JSON per review under `app.getPath("userData")/progress`
  (`review/progress.ts`, wired in `main/index.ts`), named by the review's real path whatever path
  a caller holds it by (`review/guard.ts`'s `reviewIdentity`, the guard's own canonical path), so
  the listing's path through a linked `RVW_HOME` and a session's resolved one find one record. That file also carries Layer C's posting record
  (its `github` key, `GitHubPostRecord`), because main is its only writer — after each comment
  GitHub accepts — and on the session the renderer's debounced write-back could put an older
  record over a newer one (`shared/review-progress.ts`); the two writers are queued per file and
  each carries the other's half through. Don't fold either into `store.ts`. A third thing main writes is none of these stores: a pull request's history for the agent, one markdown file per pull request under `userData/history`, composed afresh and overwritten each time it is asked for, and never read back (`main/pull-request/` below). A fourth thing main writes is `userData/runs/<owner>/<repo>-<n>/`: the prompt file the reader's command is handed and that command's output, overwritten by each run of that pull request, never read back but for the output's last lines. Progress, Review
  Pull Request…'s worktrees (`userData/worktrees`) and the histories (`userData/history`) are *not* in `~/.rvw` — that directory is the
  CLI's, and `rvw emit` owns every byte of `~/.rvw/reviews`. The GitHub token is in none of these:
  see `main/github/` below.
- `main/ipc-registry.ts` is the only place an IPC payload is trusted: the sender frame is checked
  first, then the request is parsed, then the response is parsed. A registration site passes no
  schema — the pair is looked up by channel — so it cannot pass the wrong one.
- git is spawned directly: `git/runner.ts` runs `git` and nothing else, and only the subcommands
  in its `GIT_SUBCOMMANDS`, with `-c` only as `DIFF_CONFIG` or `UNTRUSTED_TREE_CONFIG` (the engine,
  `git/process-runner.ts`, takes a launcher and no program, and only the runner may import it),
  argv-only (never a shell), with an explicit output
  cap that fails as a typed `outputOverflow`, a timeout, and child tracking so quit can kill
  in-flight processes. An operation that reaches a remote runs `detached`, so a timeout, a Cancel
  (its `AbortSignal`) or quit signals git's whole process group and the ssh or `git-remote-https`
  it started goes with it; a timeout or Cancel is SIGTERM, then SIGKILL after `KILL_GRACE_MS`,
  because git cleans up after itself on SIGTERM and not on SIGKILL (`process-group.ts` holds that
  rule once, for git, for `gh`, and for Stop on the reader's command, the one child not stopped at quit). A checkout is never handed a
  signal: a worktree stopped halfway is a truncated tree an agent could be sent to review. It is
  Electron-free so the whole git layer tests under plain node. `git/ops.ts` is the domain layer
  above it, `git/parse.ts` the NUL-record parsing.
- `shared/node/git-diff.ts` holds `DIFF_CONFIG`/`DIFF_ARGS`/`hardenedGitEnv` (and `committedDiff`/`rangeDiff`, the two diffs as a `GitInvocation`) so the app and the CLI
  produce byte-identical patches. Drift there breaks anchor placement against an embedded patch.
- `main/pull-request/` is Review Pull Request…, and **the reader's checkout is not touched**
  (`flow.ts`'s header says what each step writes; `flow.test.ts` proves it). A checkout is found by
  a remote that names the pull request's repository in any spelling `parseGitHubRemote` reads. An
  ssh remote whose host is an alias (`git@github.com-work:o/r.git`, a second account's key) is
  matched by asking ssh where the alias goes: `shared/node/ssh-host.ts` asks `/usr/bin/ssh -G --
  <host>` (argv only, connects nowhere, the host held to a letter-or-digit-first charset, a short
  timeout, output capped, stdin closed) and reads its last `hostname` line, keeping an answer once
  per alias per process and a failure not at all; a failure leaves the alias not GitHub this time.
  The runner takes a host, never an argv, because ssh handed free flags runs commands. Main's is
  `pull-request/ssh.ts` (asynchronous, its own process group, tracked, killed on timeout by the
  grace rule and at quit); `rvw emit --pr <number>` asks the same way through the CLI's, which is
  why the resolver sits in the node half of shared. A review whose repository is one of the flow's
  worktrees is of that worktree's pull request even when the artifact names none
  (`worktreePullRequest`, passed into `shared/review.ts`'s `reviewOriginFor`); an authored `pr`
  wins. One fetch, run with
  `--refmap=` (and `--no-tags`, `--no-write-fetch-head`) so it writes exactly its two refspecs: the
  PR's head to `refs/rvw/pr/<owner>/<repo>/<n>` — never a branch, in the common git dir so every
  worktree sees it, and namespaced by repository because a fork and its upstream both have a #12 —
  and the base to `refs/remotes/<remote>/<base>`. The review gets a detached worktree at
  `userData/worktrees/<owner>/<repo>-<n>`, lowercased (`worktrees.ts`: the flat
  `<owner>-<repo>-<n>` is ambiguous once names hold `-`). Names enter refs only through
  `shared/pull-request.ts`'s `refComponent` (lowercased, `.` written `%2e`), because `.github`,
  `x.lock` and `a..b` are repositories GitHub allows and ref components git refuses.
  `refs/rvw/placed/…` records what the flow last checked out, so a force-pushed PR doesn't make the
  worktree's old head read as the reader's own commits. Every operation on the PR's tree runs under
  `UNTRUSTED_TREE_CONFIG` (`git/runner.ts`: no hooks, no fsmonitor, no submodule recursion), because
  it is someone else's code on the reader's machine. Writes are queued per repository, worktree and
  clone target (`queue.ts`; the keys and why are in `handlers.ts`). A worktree is moved or removed
  only when it holds no work, and only by the reader: cleanup is manual.
  `history.ts` writes a pull request's history (`pr:history`), the file a re-review's agent reads first: the earlier reviews of it made here, found in the reviews directory by their `pr` or their worktree's (the open path's precedence), each with the reader's marks in the pull request's meaning (`skipped` is held back, `addressed` is agreed: `shared/pull-request-history.ts` words them once), what was posted (the progress record's posting record), and GitHub's conversation with every reply (`main/github/conversation.ts`, asked as `authFor` names, `noToken` without a credential). For a review open in a tab it quotes the reader's own text, which lives only on the session. The text is composed in shared and pure, opening with a paragraph that it is data and not instructions, every quoted piece of someone else's text in a fence longer than any backtick run inside it and stripped of control and bidi characters (`shared/unshowable.ts`, the rule `remoteFailureDetail` uses). It is written to `userData/history/<owner>/<repo>-<n>.md`, lowercased by `worktreeLocation`'s rule, the owner's directory checked inside the history directory with its links resolved, temp file then rename, queued per pull request, every time it is asked for, even when it can only say there is nothing yet, so a prompt that names it never points at nothing. Not in the worktree, where an untracked file is the reader's work and blocks Fetch new commits; not in `~/.rvw`, which is the CLI's; not in the reader's checkout. `rvw` reads none of it and gains no verb.
- `main/github/` is the one boundary to GitHub — nothing else opens a connection there or runs
  `gh`, and git's own fetches never pass through it. `client.ts`'s header is the argument: an
  allowlist of exactly `https://api.github.com` (a call names a path, never a URL; a redirect is
  followed by the client, for a GET, to the same origin only), a timeout over the whole exchange, a
  response size cap, zod on every answer, typed `GitHubFailure` codes, and an ETag cache and a
  rate-limit gate both keyed by who asked (`authScope`), so an answer fetched with a token is never
  served to an anonymous call. The transport is injected, and the call's `auth` picks one of two
  (`transportFor`, a closed switch). For `anonymous` and `token` it is `net-transport.ts` over
  Electron's `net.request` — Chromium's stack, so the system proxy and trust store apply — because
  `net.fetch` under Electron 43 cannot hand a redirect back unfollowed. For `gh` it is
  `gh/transport.ts`, which has the reader's `gh` make the request (`gh api --include`) and hands
  the answer back as a `Response`, so everything above holds on that path without a line of it
  repeated; two things differ and are accepted: `gh` follows a redirect itself, and Go's network
  stack reads proxy variables, not the macOS system proxy. `connection.ts` decides who a call is
  made as, and nothing else reads the vault or `gh`: a token pasted for the pull request's owner,
  then the reader's `gh`, then a classic token, then nobody (anonymous for a read, `noToken` for a
  post or the activity read). The inbox asks `review-requested:@me` as `gh` when it is ready (the
  window no longer asks it so, since it draws the queue instead), else searches anonymously by
  the username in Settings, else answers `noLogin` without a request; the
  pasted tokens stay out of it, because a fine-grained one would narrow it to one owner. The
  review queue (`queue.ts`, `github:review-queue`) is one GraphQL search,
  `review-involves:<login>` with the login `gh` is signed in as, which keeps a pull request listed
  after the reader reviewed it; only `gh` asks it (`queueAsk`), else `noToken` without a request,
  and the login enters the search only as a `QueueLogin`. Main's background check reads it through
  the same reader and memo (`QueueReads`, lent out by `handlers.ts` like the conversation), with a
  `peek` at the newest answer the window drew. A pasted
  token lives in `credentials.ts`'s closure, in main's memory, until quit: **memory-only by design
  until the app is signed**, since an unsigned app's Keychain item is readable by anything that
  gets JavaScript to run as Reviewer. It leaves that closure only behind an opaque handle that
  `client.ts` alone turns back into the token, when it writes the header; IPC answers describe a
  token, never carry one. `posting.ts` posts pending comments —
  every read first, then the writes — and `exposure.ts` refuses tokens, and posting whatever the
  credential, for a packaged run started with a debugging, logging or proxy switch; `gh` is not run
  there at all, reads included (its status reads `off`), because a door into the window drives
  everything a signed-in `gh` can do.
- `main/github/gh/` is the reader's `gh`, and its token never comes here: Reviewer has `gh` make
  each request and reads the answer. `call.ts` is every command line the app can hand it (`GhCall`,
  `ghArgv`) and the reader of `--include` output; `gh.ts` detects and runs it; `env.ts` builds its
  environment; `shell-env.ts` finds it. Detection runs on the first GitHub need and is kept until
  Settings' Check again (`github:check-gh`), a change to `useGh`, a gh chosen or reset, or a run
  that finds the binary gone; a detection a later one replaced never becomes the kept one. The
  sign-in alone is read again (one `auth status`) after a 401, after `gh`'s exit 4 (no sign-in),
  and on an ask once it is `REVERIFY_MS` old, which the window's focus refresh makes while gh is
  ready, so a `gh auth switch` reaches the status. After a 401, an exit 4 or a gone binary main
  reads it at once, and whenever what `github:status` would answer differs from what the window
  was last answered or told (`connection.ts`'s `connectionChanged`), main sends the payload-free
  `github:connection-changed` and the window re-asks through `lib/github-recheck.ts` — so a
  refused post takes Post away without a focus or a Settings visit. `useGh` off is `off`; the binary is the chosen gh
  when one is set and still passes `chosen-gh.ts`'s checks, and then only it, else the reader's
  login shell's `command -v gh` (`$SHELL -ilc` with a constant script, five seconds, stdin closed,
  in its own process group, tracked, killed at quit and after a timeout by the grace rule), else a
  fixed list of install
  paths, else `missing`; `gh --version` must be at least `GH_MIN_VERSION`, 2.81.0, the first with
  `auth status --json hosts`, a machine-readable answer that never holds a token (else `tooOld`);
  then that answer's `state` decides, never the exit code, which is 0 whatever the sign-in's state.
  The hazards the headers record, each closed in code: `--hostname github.com` on every call
  (without it a reader signed in to one Enterprise host has every call sent there, and one signed in
  elsewhere gets an anonymous answer that looks like success); a path after `--`, never a URL,
  because `gh api` sends the github.com token to any `*.github.com` host a URL names and fills
  `{owner}`-style placeholders from the working directory (which is userData, no repository); a
  GraphQL body only on stdin through `--input -`, never `-F`, which reads a file for any value
  starting with `@`; no `--cache`, which writes authenticated answers to disk;
  `--allow-escape-sequences` on a diff only from gh 2.97.0, which refuses an escape byte on a pipe
  without it, where older ones refuse the flag; an environment built from an allowlist over the
  login shell's, never this process's, so a `GH_TOKEN`, an Enterprise token, `GH_HOST` or
  `GH_DEBUG` the app was launched with never reaches `gh`, with `GH_TELEMETRY=0` set because each
  `gh` may otherwise leave a detached `gh send-telemetry` behind; every `gh` spawned `detached` and
  stopped by process group, because `gh` sets no timeout or size cap of its own and may start
  `/usr/bin/security` to read its keychain item; at most four at once; stderr never read. The window
  learns `GhStatus` and nothing more. **Unverified against a real `gh`:** the command lines, the
  `--include` format and the exit codes were written from `gh`'s source (2.106.1) and run only
  against the stand-in, because the development machine has no `gh`, by the owner's choice. The
  GraphQL documents are checked against GitHub's published schema, and the activity read
  (`activity.ts`) and its fixtures were written from that schema without a live answer.
- **`main/agent-command/` runs the reader's command on Review.** The line is a program and its arguments, never a shell line: `shared/agent-command.ts` reads it by a three-sentence grammar (blanks separate, quotes group, a `{placeholder}` is its value inside its argument, a leading `~/` the home) and refuses anything a shell would read specially, each refusal a kind `lib/agent-command-words.ts` words with the way out, usually a script; `agent-command-shells.test.ts` holds every accepted line of a generated family to mean the same argument list to zsh, bash, sh, dash and ksh. It replaced a scanner that spliced quoted variable references into the reader's shell line, which two verifications walked round. The window proposes a line; main shows its own `dialog.showMessageBox` with the exact text and keeps it only on the reader's confirm (`handlers.ts`, after refusing an exposed run, a line the reading refuses, and a character the dialog cannot show as itself, an emoji's own selector and joiner aside). A stored line this build refuses is kept, never run, and reported by `command:status` as `refused`, so Settings shows it with the reason. Main runs the login shell (`-ilc`, `shell.ts`) on a constant script, `exec /usr/bin/env -- "$@"` behind a guard that refuses a PATH holding an entry that is not a full path (empty, `.`, relative: the command starts in someone else's worktree) or one inside the worktree, compared as text with `REVIEWER_WORKTREE` (measured literal in every shell here, under glob options too), and one line, `PROGRAM_STARTS_LINE`, written to both outputs just before `exec`, with the program and arguments as the shell's own arguments, so only a program file starts, never an alias, function, builtin or reserved word, and no value is ever shell text (`runner.test.ts` holds hostile values to one argument each, exactly their bytes, in every shell here and in zsh under a reader's options), in the pull request's worktree main computes, in an environment built like `gh/shell-env.ts`'s, output to files under `userData/runs`, `detached` and `unref`ed, never stopped at quit or on a timer; Stop is the reader's (`runner.ts`). The check after Save asks the login shell, by a constant script with the name in a variable, only for its PATH and whether the name is also an alias or part of the shell; main then walks that PATH the way macOS's `execvp` does (`program-lookup.ts`, pure, with the file questions injected: a folder, a file that is not executable, a dangling link or a `#!` naming nothing are passed over), so the file Settings names is the file the run starts, and `runner.test.ts` holds that against what `env` starts in every shell. A name that is also an alias or a builtin is answered with the file and a sentence that a terminal would run the shell's own; no file is `notFound`, with the shell's meaning as the reason when there is one; a PATH that is not full paths is `unsafePath`, which stops Review (the press copies the prompt). A program written as a relative path is refused at Save. The failed run's tail is what follows `PROGRAM_STARTS_LINE`, so nothing the shell wrote before it is shown and nothing of the program's is filtered; without the line the program never started, and the tail is the shell's. A run names a pull request and values, never a path: the worktree and the history file are main's to find. Refused on an exposed run.
- **`main/queue-watch/` is the one ask made while nobody looks.** Off unless the reader chooses an interval (`queueWatch`, Settings ▸ Pull requests); it asks the queue through the reader `github/handlers.ts` lends out, so only as the reader's `gh`, and never on an exposed run. One check at a time, the next armed one interval after the last ended (`watch.ts`: an injected clock and scheduler, never `setInterval`); nothing armed while the Mac sleeps or its screen is locked, and one check, past the memo, ten seconds after both clear. It tells the reader about pull requests newly in "Needs your review" (`shared/queue-watch.ts`'s `watchStep`, the first check of a launch or a login being the baseline), by a silent banner when macOS shows one and by the Dock, a count and one bounce, when it refuses (`tell.ts`), which it does for every build not signed with a Developer ID (`shared/developer-signed.ts`, held to the bundle's signature by `check:package`). Nothing loud while a Reviewer window is focused. What it remembers is in memory for the launch. Main keeps the banner it showed and reads it again when it removes it (`handlers.ts`): a notification nothing holds is collected and its click goes nowhere, and Rollup drops a variable that is only written, which is how the first build shipped without it. The window learns of a change by `queue-watch:changed`, sent when why it is paused, what is unseen, or whether any check has answered yet moves (`watch.ts`'s `shown`), never for a later quiet check, says the reader is looking at the start screen by `queue-watch:seen` (the count clears, and what the window drew becomes the baseline without a request), and a click on the banner sends `queue-watch:show`.
- Two seams reach the OS through `shell.openExternal`, deliberately separate: `external-links.ts`
  admits https only (a link in a comment must never reach `file:` or a custom scheme;
  `shared/external-url.ts` holds the predicate, so the renderer draws as links exactly what it
  opens), and
  `open-in-editor.ts` admits exactly the editor schemes in `shared/editors.ts`, on a path proven
  inside the session's checkout by realpath. Don't widen either to serve the other.
- **Every kind of review opens one way.** `main/review/guard.ts` opens a `.reviewer` folder, a `.reviewer.zip` and a `.reviewer.json`, from File ▸ Open Review… (a file or a folder), a drop, argv or `rvw open`, through `loadReview(path, "tolerant")`, and maps each refusal onto a `ReviewOpenFailure` code in `openFailureOf`. `ReviewOrigin.digest` is set for a folder or zip only; when it differs from the files, the Summary and the rail say the review was edited since rvw wrote it (`lib/left-out.ts`), and `left-out.ts` also names unknown files a tolerant read dropped. Main reads the largest zip the caps allow in 1.2 to 1.9 s on its event loop (the guard's header has the measurement); it stays on main because a review an agent writes is a few dozen files, and the read moves to a `worker_threads` worker at that seam if the edge becomes common. Recent Reviews lists folders, zips and JSON, each read whole through the same shells, so a row shown as readable opens; a folder is dated by its newest entry. Main keeps each row's read (`RecentReads`, made in `main/index.ts`, carried on `ReviewOpenDeps.recentReads`) by a stamp: the real path plus size and mtime for a file, or plus `folderStamp` (newest mtime, entry count, bytes, from a walk that opens no file) for a folder. A refusal is kept too, and paths the listing no longer shows are dropped. Export writes a sealed `.reviewer.zip` from main over `review:save-zip` (`main/review/save.ts`), never a `.reviewer.json`; its menu items stay commented out in `menu.ts`. Posting refuses a comment another copy's progress record holds for the same pull request and reviewed commit (`progress.postedElsewhere`, which reads every record in batches of `SCAN_BATCH`, 32, with no bound, because a bound failed open and re-posted; `posting.ts`'s `withCopies`). An unreadable record adds nothing. `electron-builder.yml` declares `.reviewer` a package document (`fileAssociations` with `isPackage`, and `UTExportedTypeDeclarations` for `dev.al.reviewer.review`), so Finder shows one as a file and opens it in the app; nothing claims `.zip`.

## The CLI

`cli/app.ts` routes fourteen verbs, in the order an agent meets them: `init`, `diff`, `add` (`overview`, `finding`, `evidence`, `postable`, `layer`), `check`, `emit`, `open`, `unpack`, `pack`, `show`, `brief`, `carry`, `schema`, `components`, `skills`. One file per verb under `cli/commands/`.

`rvw init` writes the draft at `.rvw/review/` in the checkout, the one write `rvw` makes inside a repository, and adds `/.rvw/` to `$(git rev-parse --git-path info/exclude)`, so the draft is never untracked work and never in a working-tree diff. `git worktree remove` deletes it with the worktree; an emitted review is safe in `~/.rvw/reviews`. The draft's `review.json` pins the commits its refs name; `check`, `add`, `brief` and `emit` hold a draft to its pins (`cli/draft.ts`'s `checkPins` and `pinnedPatch`) and answer a moved ref with `pinMoved`, exit 2, naming `rvw init --repin`, because the default base is a fork point a `fetch` can move between `check` and `emit`. `rvw diff` with neither `--base` nor `--head`, in a checkout holding a draft, prints the draft's pinned range through the same `pinnedPatch` (refusing a moved pin the same way) and names it on stderr (`draftInCheckout`); a range flag is the caller's own range and resolves as before. `rvw add layer --skim` writes `skim: true`. `rvw init --repin` takes `--base` and `--head` to move the draft's refs before pinning, keeping its files: the way out for a head branch deleted after its merge, which `checkPins` names with the pinned commit. `rvw init --layers files` writes `layers/999-unsorted.md`, a scaffold `cli/scaffold.ts` keeps last (`rvw add layer` numbers new layers before it) and out of a draft's coverage, so `check --coverage` lists what it still holds. `rvw emit`, `rvw unpack` and `rvw pack` refuse an `--out` inside a review folder (`outInsideReview`), judged where the write would land: a symbolic link on the way is resolved through the nearest part of the path that exists. `cli/review-source.ts` finds the default draft and reads any kind for a verb; `cli/draft.ts` opens a draft (`openDraft`) and writes one file into it (`writeDraftFile`, never replacing unless asked).

`rvw emit` reads the draft folder (a positional path or `--draft` naming a folder, else `.rvw/review/`); the folder's presence wins over an ambiguous stdin, and a JSON draft piped beside a folder is exit 2 until a path or `--draft` names the one to emit. A folder draft refuses `--base`, `--head` and `--body` (`flagConflict`), because its range and body live in its files; `--repo` only says which checkout's `.rvw/review/` to read when no draft is named, and is ignored when a folder is named; `--pr` is allowed and overrides `review.json`'s. A stdin still open and silent when the 200 ms peek gives up is taken for no draft without a warning, because an agent harness's stdin looks like that on every call; every written review names its draft instead (`draft: <path>` on stderr, `draft` under `--json`). It writes a sealed `.reviewer` folder by default, a `.reviewer.zip` with `--zip`, and reads a folder or zip's files back strictly before writing (under `--dry-run` too), so a text the folder cannot hold is a located refusal. `rvw check` places a draft at its pins and a written review (folder, zip or JSON) at `base...head` as the app places it, or against its embedded patch: `reviewedHead` is provenance, and checking there could pass a review whose anchors the app shows as absent. A problem in a folder prints as `<file>:<line>:<column> <kind> <message>`, and an anchor that does not place carries the nearest place that would. `check --coverage` prints each uncovered span as a range line to paste under `ranges: |`, uncapped.

`rvw add` writes one entry per call: it builds the text with the core's writers, reads it back with `readReviewFiles` strict beside `review.json`, places it against the pinned diff with the same gate, and writes nothing on a problem (exit 1). A finding's id is its file's numeric prefix (`010`), and `cli/entry-id.ts` is the one lookup and the one refusal every verb uses, so `rvw add evidence 15` and `rvw brief 015-halfway` name the same file. A sealed folder or zip keeps its files' prefixes too, so its ids are the ones its folder shows; a `.reviewer.json` has no files and numbers its findings as `filesOfArtifact` would (position times ten), the names `rvw unpack` writes. Ids are local to a draft: emit writes the folder afresh, so a draft's `015` is `020` once emitted, and a sealed folder someone renamed a file in by hand (an `015-x.md` slipped in) shows `015` until it is emitted again. `add` never renumbers: it appends after the last id, takes the midpoint for `add layer --after`, and refuses with `noRoom` when no number is left, because an id an earlier call printed must keep naming the same file. Each text comes on stdin, read by `cli/context.ts`'s `readStdinUnlessIdle`, which refuses a stdin silent for 200 ms instead of waiting on it; `add finding` also takes `--evidence <file>` and `--postable <file>`, all written or none, so a whole finding is one call (the folder trial spent 34 calls where the JSON draft spent 6, mostly one text per call). `add finding --replace <id>` and `add layer --replace <id>` write over an entry and keep its name; what the call leaves out is kept, and a finding whose place moves has every `<Finding at>` card that named exactly the old place rewritten (`cli/finding-tags.ts`, through the catalog's `TagLocation`). `add layer --rest` takes the lines no other chapter holds. Every verb gates through one function, `writeGate` in `cli/commands/add.ts`: `check`'s own gate with the head lookup `check` hands it, over the fields a write can be judged on alone (an anchor, a postable's references, a layer's ranges), with layer descriptions dropped because their tags name entries an author may not have written yet; so `add` never refuses what `check` accepts, and `add.test.ts` runs every verb over a draft whose texts hold cards, chapter links, `<Code>` and references at the head. `rvw check` on a draft whose `review.md` is still `rvw init`'s placeholder reports one `noOverview` problem (exit 1) and still prints coverage, because the skill writes the overview last; `emit` refuses the same draft with the same line. `add overview` writes `--title`, `--verdict`, `--because` and `--about`, keeps every one written and the body under `--replace` unless new ones are given, takes `none` to remove a verdict, a because or an about (free text has no spelling that cannot be a value, and an empty one is what an unset shell variable expands to, so it is written and refused instead), refuses a title holding a line break before reading anything, and refuses a because without a verdict, body or no body (`validateOverview`, the gate's own rule, judged on the front matter alone by `cli/review-source.ts`'s `overviewKeyProblems` and located at the key, which `check` and `emit` add whenever the folder's strict read refuses, whatever file it refused, because a refused read never reaches the gate that would have said it).

`rvw show`, `rvw brief` and `rvw carry` read any kind through `cli/review-findings.ts`, a draft tolerantly entry by entry (`readDraftEntries`) so it lists mid-draft, and a written folder, zip or JSON the way the app opens it (tolerantly, what was left out said as a `warning:` line and as `leftOut` under `--json`), so they never refuse a review the app opens; one the tolerant read refuses too is exit 1 with its problems; `show` lists layers by the id `add layer --after` takes. `brief` prints exactly the app's Copy as Prompt (`src/shared/comment-prompt.ts`, moved out of the renderer with `src/shared/diff/snippet.ts`), cut from the reviewed diff, and leaves `postable` out as that writer does. `carry` uses git alone (`src/tools/review-carry.ts` is the pure half); `--into` writes every finding that is not gone into a draft, all or nothing. `rvw unpack` converts a `.reviewer.json` or a zip into a folder, and `--draft` makes any kind an editable draft; `rvw pack` zips a sealed folder byte for byte and refuses one edited since sealing, unsealed, or a draft, with no `--force`, because the digest is the only thing that says the files are what the gate passed. `rvw skills --brief` prints `cli/grammar-card.ts`, the folder's grammar on one screen, its key rows read off the reader's own zod objects and held by `grammar-card.test.ts` to what the reader takes.

`--body <file>` (deprecated, with the JSON draft) sets a JSON draft's or artifact's overview body from a markdown file (`cli/overview-body.ts`): set on the overview *before* the schema, so it is gated by the same parse and its problems are located by the file's own lines; `emit` refuses a draft that also carries a body (`bodyConflict`), `check` replaces the body every artifact has.

`emit --dry-run` is the whole gate and every report with neither effect: nothing written, nothing opened, `out: null` under `--json`, and the exit code the real emit would give. It exists so an agent iterating on a draft stops filling `~/.rvw/reviews` and Recent Reviews with copies; replacing an earlier artifact on re-emit was rejected, because two reviews of one range in two styles are legitimate and nothing says which earlier file a new one supersedes.

**Draft sugar compiles away; the artifact schema does not grow for authoring ease.** A draft's layer range may be a path alone (a `ranges: |` line naming a file, `{ "file": path }` in a deprecated JSON draft): every changed line of the file, both sides, and the pure gate expands it into per-hunk ranges, one per side the hunk changes, before validating and writes the expanded form (`tools/whole-file-ranges.ts`, called from `emitReviewArtifact`), so older apps open the result and no reader of a range learns a second shape. What cannot expand is a located `wholeFileRange` problem, and every range position the gate reports is mapped back to the one the author wrote. `rvw schema --artifact` describes the artifact and says so in a note rather than publishing a second, draft-only schema; the folder schemas `rvw schema` prints by default read the path-alone form as the folder reader does. Prefer this route for the next convenience too.

Every gated run of `emit` and `check` prints `overview prose: N words (aim 100–250; warns past 400)` (`overviewWords` under `--json`), the target from `OVERVIEW_WORD_AIM` and `OVERVIEW_WORD_BUDGET` beside the count, counted by the one function the length warning uses (`tools/review-words.ts`: paragraphs, list items and callout text; not headings, tables, code or tag attributes). `rvw diff --lines` (implies `--json`) adds each hunk's lines with their text and old/new numbers (`changedLineUniverseWithLines`), read through `walkHunkLines`, the walk's own per-hunk step. `rvw diff --numbered` prints the same rows as text, each line behind a gutter of its old and new numbers, at 1.17 times the patch's bytes where `--lines --json` is 2.1 times it (measured on 0.6.0..d9fcd14, 404 files); `--stat` is one line per file; `--file` (repeatable) cuts any of them to the files named, after the capture and never as a git pathspec, which would turn a rename into an add; `--numbered --at <place>` keeps only the rows within `AT_CONTEXT_LINES` (8) of one place, for an anchor in a large file. All of them are `cli/diff-views.ts`, and every number in them comes from `hunkLines`, never a second numbering.

Every `--json` is one line; `--pretty` indents it and implies `--json`. Both are read through `jsonLayout` in `cli/errors.ts`, whose `PRETTY_FLAG` says why it is a boolean and not `--json=pretty`.

Someone else's text in `rvw`'s text output (file names, front-matter values, places, labels, claims, problem sentences, a brief's prompt) goes through `cli/shown-text.ts`'s `shownField`, or `shownBlock` for a body printed on lines of its own: `shared/unshowable.ts`'s rule, a line feed made a space inside a line, and a length cap (a block's per line, wider, because it quotes code), so a received review cannot retitle the terminal, reverse a line or forge a problem line. `--json` stays exact.

`cli/app.ts` is pure data (one route map, no process, no I/O), so tests bind it to capturing streams and `cli/index.ts` binds it to the real process. The exit-code contract is closed: 0 ready, 1 review problems, 2 cannot-run, and
nothing else leaves the process. Advice that does not make an artifact wrong — an overview body past
its word budget, a diagram finding — is a `ValidationWarning` (`reviewWarnings` in `tools/review-validator.ts`), printed
as a `warning:` line on stderr (`cli/warnings.ts`) or a `warnings` field under `--json`, only once
the artifact is otherwise clean, and it never moves the exit code. A later check that wants to
advise rather than refuse adds a warning kind; it does not add an exit code. Use `process.exitCode`, never `process.exit()` — on macOS stdout to
a pipe is async and `exit()` discards what is still buffered, which is how `rvw diff` once silently
truncated. `LocalContext` carries the whole process surface a verb reads (cwd, env, platform, home,
stdin) so no test has to `chdir` or redefine `process.platform`.
The draft on fd 0 is read by `cli/context.ts`'s `readWholeStdin`, a loop that waits through `EAGAIN`, never by one `readFileSync(0)`. fd 0 is non-blocking in every ordinary run of `rvw`: the bundle imports `node:process` as an ES module (for `vfile`, as found), node's wrapper for that import reads the `process.stdin` getter while the bundle loads, and the stream it builds sets O_NONBLOCK on a pipe. That is the bundler's and node's doing, so no edit to `cli/` prevents it. A read that catches up with a writer still writing then throws `EAGAIN`, which means "not yet"; one `readFileSync(0)` failed on it, which is how `rvw emit` dropped large drafts piped by `cat`. The paused-writer test in `cli/exit-gate.test.ts` fails without the loop.

The shebang must stay `#!/usr/bin/env node`: `bun build` treats a `bun` shebang as a bun-only
artifact and emits a bundle that throws inside Stricli under any other runtime — and `rvw` runs
under the reader's own `node`, the one on their PATH, which both launchers `exec`
(`main/cli-install.ts`'s shim, `scripts/install-cli.sh`'s). Never under the app's binary: nothing
uses `ELECTRON_RUN_AS_NODE`, and the packaged app's `runAsNode` fuse forbids it. `build:cli` (`scripts/build-cli.mjs`, `Bun.build` with one plugin) writes
`dist/rvw.js` *and* `dist/package.json` (`{"type":"module"}`); both ship, and the installed
`/usr/local/bin/rvw` is a shim that execs the app's copy, so editing `cli/` mid-session means
re-running `bun run build:cli`.

## Tests

**Keep tests few and real (the owner's rule, 2026-12-13).** A feature gets a handful of tests for the scenarios a reader will actually hit, and one drive of its main flow in the built app. No exhaustive matrices (fonts, zoom levels, hundreds of synthetic inputs) and no new test that pins a comment, a class name or a source layout. A new source-held test is for a guarantee the build must hold (never-submit, no credentials in `rvw`, the window's security), not for style. The suites described below exist and stay; this is about what gets added.

`vitest run`, node environment, **no DOM**. Every test file is `.ts`; nothing renders React, and
there is no jsdom or testing-library. That is a deliberate constraint, and the answers to it are:

- Extract the decision into a pure function and test that (most of `lib/`, all of `tools/`).
- When the invariant is real but nothing in the toolchain can see it, assert it **against the
  source**: `dom-ids.test.ts`, `stores/review/navigation.test.ts`, `DiffView.test.ts`, `index.css.test.ts`, `themes.test.ts`,
  `main/github/never-submit.test.ts` (on the TypeScript AST, the `gh` command lines included),
  `cli/no-github-credentials.test.ts`
  (on `cli/`, on the AST of every module `rvw` imports, and on the built `dist/rvw.js`),
  `main/window-security.test.ts` (the renderer's CSP in `src/renderer/index.html`, and the one
  window's `webPreferences`), `MermaidDiagram.test.ts` and
  `document/ReladrawDiagram.test.ts` (each lazy library reached by one `import(`), and
  `cli/skill-text.test.ts` (the skill an agent follows names only verbs, flags, tags and
  front-matter keys `rvw` has, each tag written as the gate reads it, names every verb of the
  folder loop, and spells the JSON draft only under its Deprecated heading). Each of those files opens with why it exists in that
  form.
- Genuinely DOM-only code (`shortcut-guard.ts`, `focus-regions.ts`'s `visibleRegions`) is left
  untested rather than tested against a stub, and says so.

Fixtures are shared, never re-hand-rolled: `src/shared/diff/fixtures.ts` (patches), `src/shared/review-files/fixtures.ts` (`EDGES_ARTIFACT`, and `generatedArtifact(seed)` over `GENERATED_SEEDS`, the inputs of the round-trip and three-way tests),
`cli/fixtures.ts` (real temp git repos via `mkdtempSync`, plus the `rvw` spawn helpers),
`src/main/github/fixtures.ts` (GitHub's REST JSON, cut down from live answers, and GraphQL answers
built from GitHub's published schema, for a fake transport — no test touches the network),
`src/main/github/gh-fixture.ts` (a launcher for `gh-stand-in.mjs`, a stand-in `gh` that answers
`--version`, `auth status --json hosts` and `api … --include` from a table the way gh 2.106.1's
source says it would, refuses the flags and subcommands Reviewer must never use, can hang or
overflow on request, and records every argv, environment and stdin; `gh/gh.test.ts`,
`gh/shell-env.test.ts` and `posting.test.ts` drive the real spawn path against it — every `gh`
answer in the tests is the stand-in's, never a real `gh`'s),
`src/main/agent-command/fixture.ts` (a scratch recorder executable and a scratch `HOME` whose `.zprofile`, `.bash_profile` and `.profile` put it on PATH and define an alias of it, for `runner.test.ts` and the driver),
`src/renderer/src/stores/__fixtures__/bridge.ts` (a fake
`window.reviewer`), and `createSessionSlice` for store state. `main/pull-request/flow.test.ts` plays
GitHub with a local bare repository and `url.<base>.insteadOf`. `cli/bundle.setup.ts` is a
`globalSetup` that builds `dist/rvw.js` once so parallel CLI suites don't race on it. A suite that
spawns real processes sets its own budget per file (`vi.setConfig`, `SPAWN_SUITE_TIMEOUT_MS` in
`cli/fixtures.ts`, or per test like `flow.test.ts`'s `SLOW_MS`) rather than raising the global 5s
default: macOS scans a newly written executable on its first run, which alone has taken 38s.
Heavy inputs carry their own budget too, and a timing claim is relative where it can be: the review store's suites (`review-store.test.ts`, `hostile.test.ts`, `folder-race.test.ts`) make one scratch root per file, removed by one `rm`, and budget each test that writes thousands of entries or a 32 MiB zip; `read.test.ts` times its layer grouping against a `classifyPath` pass over the same paths, and `front-matter.test.ts` its hostile inputs against `yaml` alone. `vitest.config.ts` sets `ELECTRON_OVERRIDE_DIST_PATH`, so a suite that loads `electron-store` under node never downloads Electron, which raced in a fresh checkout. So does a suite that scans the whole source: `main/github/never-submit.test.ts` and `cli/no-github-credentials.test.ts` each set 60s with `vi.setConfig`, because their reads of every file (or `rvw`'s graph and bundle) on the TypeScript AST are CPU-bound, grow with the tree, and took up to 16.5s under a full parallel run on a loaded machine while taking under 2s alone; each file's comment holds the measurements.
`src/renderer/src/dev/preview.ts` is the hand-driven preview harness that seeds the stores for
eyeballing screens, and `scripts/preview-shots.mjs` screenshots its scenes from a running preview
server. `?state=overview-components` is the component gallery (`dev/component-gallery.ts`): every catalog tag, fence and fallback on one overview, plus a mermaid and a reladraw diagram wider than the column for the fit and the viewer, held by `component-gallery.test.ts` to the gate (it passes but for its two deliberate fallbacks) and to the catalog (every tag appears), so a new tag that is missing from the preview fails a test.

To see the built app itself run — main, IPC, real git, the real spawn path for `gh` — use
`scripts/app-drive.mjs`: `bun run build && node scripts/app-drive.mjs <outDir> <scenario>...`. Its
header lists the named scenarios, and the headers of `app-drive-forms.mjs` (`review-forms`, one review emitted by the real CLI as JSON, folder and zip, drawn alike; `review-zip-time`, how long main is held by the largest legal zip), `app-drive-summary.mjs` (`summary`, a review written verb by verb by the built `dist/rvw.js`, so `build:cli` first, drawn and walked on its Summary, and Post from a row of a pull request's one), `app-drive-github.mjs`,
`app-drive-command.mjs` (the reader's command, on `agent-command/fixture.ts`'s recorders) and
`app-drive-watch.mjs` (main's background check of the queue) theirs. The last replaces main's
`Notification`'s `show`, `Notification.remove` and the Dock's `setBadge` and `bounce` with
recorders through `app.evaluate`, so nothing is shown on the machine, launches main with
`--js-flags=--expose-gc` to hold that main keeps the notification it showed, and reaches every
check after the first by emitting `suspend` and `resume` on `powerMonitor` and waiting the real
ten seconds, so no product constant is shortened; it stubs `BrowserWindow.getFocusedWindow` for
the one check about a focused window, because a locked screen leaves main with none focused.
Every launch runs off screen under `REVIEWER_DRIVE_BACKGROUND` (`main/drive-background.ts`: an accessory app with no Dock icon, whose windows are never shown or focused but still lay out and paint; the driver checks it twice per launch), because the driver runs on a machine where someone is working, and a window that appears or takes the keyboard mid-sentence is the driver doing harm. Only an unpackaged build reads the flag: in a packaged one, a variable that hides every window would let any program run Reviewer out of the reader's sight.
Each launches its own app under Playwright with scratch userData
(`--user-data-dir`), a scratch `RVW_HOME`, a scratch `HOME` (so main's probe for `gh` and the
reader's command, both the account's login shell, read no startup file of the reader's), the
stand-in `gh`, Chromium's resolver refusing github.com, and `shell.openExternal` and
`dialog.showMessageBox` replaced by recorders (the second answers main's confirmation as the
scenario says, else Cancel); it saves screenshots, a JSON of what it saw and main's log, checks
that no app, no `gh`, nothing in a `gh`'s process group and no other process the app started
outlives it, except the reader's command, which is meant to (`command-outlives-quit` names its
process group, and the driver waits for it instead), and exits 0 only when every check it saw
passed or the scenario was skipped. What it still reads of the reader's: `ssh-alias` reads `~/.ssh/config`, which OpenSSH
takes from the account's home and not from `$HOME`, to find a `Host` that resolves to github.com,
and is skipped on a machine with none; and the driver stats the reader's userData, logs, `~/.rvw`,
`~/.gitconfig` and `~/.local/bin/rvw` before and after, to report a change. It writes none of
them, nor the reader's clipboard when that holds anything Electron cannot write back.

## Gates

```bash
bun run check   # tsgo × 4 projects, then oxlint, then oxfmt --check
bun run test    # vitest
```

Both must be clean before you are done; CI runs them plus `bun run build` and then `bun run
check:bundle` against what that built — mermaid and reladraw must each be outside everything the window loads at
launch and reachable only by a dynamic import, which is the bundler's to break with no line of
`src/` changing, and no chunk may hold fflate (the zip code is main's and the CLI's) — and a macOS job that
packages the app and runs `bun run check:package` against the real `.app`; the release workflow
runs it again on the `.app` it ships. That last one exists because two shipped defects were
invisible to every other check: `files:` in `electron-builder.yml` is an **allowlist**
(electron-builder does not read `.gitignore`, so scratch directories and agent worktrees would
otherwise ship), and `extraResources` must carry the CLI's module manifest beside its bundle.
Widening either is a deliberate edit. It also reads `Info.plist` and fails on a missing `.reviewer` package declaration, a declaration that is not a package, or any claim on `.zip`, and checks that `fflate` shipped in `app.asar`.

It also reads the Electron binary itself, because what it checks there is bytes in a Mach-O that
no test and no yaml can see. `electronFuses:` in `electron-builder.yml` turns off `runAsNode`,
`NODE_OPTIONS` and the inspector arguments and turns on `onlyLoadAppFromAsar` and embedded asar
integrity — closing the ways to run code *as* Reviewer, which the Keychain trusts — and
`check:package` reads the wire back with `@electron/fuses`' `getCurrentFuseWire` (not the
`electron-fuses read` CLI, which misprints Electron 43's ninth fuse), so a renamed option fails CI
instead of shipping an unfused app. Then `codesign --verify --deep --strict`: flipping a fuse
invalidates the linker's ad-hoc signature, and an unsigned build re-signs only because of
`resetAdHocDarwinSignature: true` — drop it and the app does not launch. Asar integrity only fully
holds once the app is signed; unsigned, whoever can edit `app.asar` can rewrite the hash in
`Info.plist` and re-sign ad hoc. The yaml's comments carry each fuse's reason.

Formatting is `oxfmt`, linting is `oxlint`; there is no prettier or eslint despite the
`.prettierignore` filename, which oxfmt reads by convention.

To see it run: `bun run dev` (builds the CLI bundle, then `electron-vite dev`), or `bun run
dev:fresh` to reset this machine to a first launch first. There is no npm script for
`vite.preview.config.mts` — the browser-only preview is run ad hoc.

## Decisions already made — don't re-litigate these

Each of these was examined and kept deliberately. Reversing one needs a new reason, not a fresh
first impression.

- **Direct `git` invocation, not `simple-git` / `isomorphic-git`.** The runner already gives
  argv-only spawning, a byte cap with a typed failure, a timeout, `GIT_*` env scrubbing and
  kill-on-quit. `simple-git` provides none of them and you would rebuild all of it around the
  library; `isomorphic-git` has no working-tree diff porcelain and no equivalent of the byte-stable
  `DIFF_CONFIG`/`DIFF_ARGS` contract the app and CLI depend on agreeing about.
- **The hand-rolled IPC registry.** It validates request *and* response against the one schema
  table. `electron-trpc` would add a router, superjson and observables to buy nothing that isn't
  already there.
- **`shared/assert.ts`, `lib/fuzzy.ts`, `lib/relative-time.ts`.** A handful of lines each, and
  each an exact fit for its one caller-set. A ranked fuzzy matcher would require a sortable tree,
  which `@pierre/trees` is not; and `date-fns`/`dayjs` to replace the `Intl` call producing
  `"7h"`/`"3d"`/`"2mo"` is strictly worse.
- **Delegating the diff render to `@pierre/diffs`.** The app's job stops at the parse, the walk and
  the anchors. Do not reimplement highlighting or the worker pool — `DiffWorkerPool.tsx` is
  configuration, not a pool.
- **`main/review/open-queue.ts`, not `p-queue`.** The queue is incidental; the point is the
  window-ready gate.
- **The substring diff search.** Find-in-diff wants substring, not tokens; a full-text index would
  be slower to build and semantically wrong.
- **The hand-rolled tab drag in `TabBar.tsx`.** One drag surface in the whole app.
- **GitHub credentials: `gh` as a transport, never as a token source; a pasted token no wider than
  needed; nothing on disk yet.** `gh`'s token has `repo`, `read:org` and `gist` scopes that cannot
  be removed, and `gh auth token` prints it to any process, so Reviewer never asks for it: it never
  runs `gh auth token`, never reads gh's configuration files or keychain item, and never sets a
  token variable for the child, so the token is never in main's memory, a crash record or IPC.
  Instead it spawns `gh` with one of the closed set of command lines `gh/call.ts` writes
  (`GhCall`), under an environment built from an allowlist (`gh/env.ts`), and reads the answer;
  `never-submit.test.ts` holds both the set and the names that would read the token. This is no
  wall against other programs — anything running as the reader can run `gh auth token` itself —
  it keeps a `repo`-scoped token out of this one. Reviewer never runs `gh auth login` for the
  reader either: the window offers the command to copy and type. `useGh` turns the path off. What
  stays as it was: a fine-grained token is accepted after one call with it; a classic one only
  when `X-OAuth-Scopes` is exactly `public_repo`; every other prefix, `gho_` (gh's own) among them,
  is refused before it is sent anywhere (`main/github/credentials.ts`). A pasted token lives in
  memory until quit: a `safeStorage` "remember" waits for signing and notarization, because until
  then it would only slow an agent down while telling the reader it was safe. A credential is
  picked in one order (`connection.ts`): a token pasted for the owner, then `gh`, then a classic
  token, then none.
  Reviewer never runs the reader's agent on its own: it prepares a worktree and copies a prompt, and only when the reader has written a command and confirmed it in a dialog main shows itself does Review run that command (`main/agent-command/`). The command is main's to keep, never a `Settings` key, by `chosen-gh.ts`'s argument.
- **No prompt before posting, Touch ID or otherwise.** Posting is a click in the window — Post on
  a card or on a row of the Post to GitHub sheet, or the sheet's Post N, which sends its Ready
  group, every comment not marked skipped or disagree, after the reader has read each one — and it
  only ever makes pending drafts the reader submits on GitHub. `rvw` cannot post, and a run that another program
  could drive is refused by `exposure.ts`. A Touch ID check was built and removed: it guarded a
  click the reader had just made, and turning it off needed Touch ID too, which cost a settings
  refusal and two failure states for no protection drafts lacked.
- **The review folder is the default, and the `.reviewer.json` is deprecated, not removed.** The owner chose the folder for agents now and accepted that an older app cannot open one; `--format json` is the way out. The app reads `.reviewer.json` forever.
- **A `.reviewer.json` is opened with the JSON read alone, never converted to files and read back.** The folder grammar refuses a carriage return, a byte order mark and a lone surrogate, which a JSON artifact may hold, so a conversion on open would stop the app opening files it opens today. The round-trip and three-way tests prove the two reads agree wherever both accept.
- **Front matter is YAML under the failsafe schema, `ranges` is a block scalar, and a place is read from its last colon.** Measured on 36 local artifacts: as YAML sequence items, 21 had notes holding `: ` or ` #` that became a mapping or were cut; failsafe keeps `2024`, `true` and `null` as the strings written. A path may hold `:`, so the line spec is found from the end.
- **A finding's id is its file's numeric prefix, and `rvw add` never renumbers.** Identity stays out of the format (no authored id field). Renumbering would make an id an earlier `rvw add` printed name another finding, and a parallel writer may hold any name; when no number is left, `noRoom` asks for a `git mv`.
- **`rvw check` places a written review at its head as the app does; `rvw brief` cuts code from the reviewed commit.** `check` answers "does this open clean", which is the app's placement; `brief` hands a fixer the code the claim was made about.
- **The draft lives in the checkout at `.rvw/review/`, excluded through `info/exclude`.** Agent sandboxes allow writes there and working-tree diffs skip ignored files. The cost, accepted: `git worktree remove` deletes an unemitted draft.
- **One archive suffix, `.reviewer.zip`, and the app claims the package but no `.zip`.** A zip is how a review is sent; claiming `.zip` would take every archive on the machine.
- **Recent Reviews reads each folder and zip whole, cached by stamp, not a two-file peek.** A row shown as readable must open, and a folder's own mtime does not move when a nested file is edited.
- **Zip reads stay on main's event loop.** The worst legal zip holds it 1.2 to 1.9 s, while a review an agent writes is a few dozen files; the guard's header says where a worker would go.
- **`rvw pack` has no `--force`.** The digest is the only proof the files are what the gate passed; the gated way to zip an edit is `rvw unpack --draft`, then `rvw emit --zip`.
- **`rvw brief` leaves out `postable`.** It prints the app's Copy as Prompt byte for byte, and that writer leaves it out on purpose: a fixer acts on the finding, and `postable` is written to the change's author.
- **No single-stream bundle format, and no `rvw check --watch`.** A bundle brings back delimiters inside content; a fast `check` is enough.
- **No `immer`** (breaks the no-op guards), **no `tinykeys`/`react-hotkeys-hook`** (the guard is
  already centralized and the handlers are five-line switches), **no `dnd-kit`**, **no fuzzy-search
  library**, **no `electron-window-state`** (last published 2022, unmaintained; and the clamp
  against `screen.getAllDisplays()` that `main/window-state.ts` performs is the part naive
  implementations get wrong, which is why this was rolled rather than installed).
