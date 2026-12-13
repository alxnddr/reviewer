# CLAUDE.md

Reviewer is a macOS Electron app for reading code reviews an agent wrote. `rvw` — a Stricli CLI
bundled beside the app — takes a finished review as JSON, proves every anchor places against the
real diff, and writes a `.reviewer.json` artifact the app renders as an ordered tour. `README.md`
is the user's view of that. This file is for whoever edits the code.

Every line in this repository was written by an agent and no human has read it. That is the
operating constraint, not a disclaimer: there is no reviewer downstream to catch a convention you
dropped, so a convention only counts if the compiler, a test, or a comment explaining *why*
enforces it — in that order of preference. Prefer making a mistake impossible over writing down
that it is a mistake.

## The comments are the design record

Module headers here say why the code is shaped the way it is, what was tried instead, and which
failure the shape prevents. They are the only record of that reasoning — there are no design docs,
no PR threads, no commit-message essays. Concretely load-bearing examples:

- `tsconfig.shared.json`'s header is the whole argument for the node-free boundary; delete it and
  the next agent "simplifies" the project away.
- `src/renderer/src/index.css`'s glass block documents two Chromium/Electron traps in
  `backdrop-filter`. One of them fires *only* in a packaged build — Lightning CSS runs on build,
  not under `bun dev` — where nobody is iterating.
- `src/shared/diff/walk.ts` explains why two hunk-geometry models deliberately coexist and where
  they are allowed to disagree.
- `.oxlintrc.json` turns off `eslint/max-lines`, `max-lines-per-function` and `no-inline-comments`
  precisely so this style is legal, and every other rule it disables carries the reason it is off.

So: a refactor moves prose with the code it describes. Delete a comment only when the thing it
describes is gone. New non-obvious code gets the same treatment — the reason, the rejected
alternative, the failure prevented. Markdown is excluded from `oxfmt` (`.prettierignore`, which
oxfmt reads by default along with `.gitignore`) because the formatter is non-idempotent on it.

## Layout, and who may import what

| Path | What it is |
|---|---|
| `src/shared/` | The domain: zod contracts and pure functions. Renderer-safe, **node-free**. |
| `src/shared/node/` | The node half of shared — spawn argv, env hardening, `~/.rvw` paths. Main + CLI only. |
| `src/main/` | The Electron main process: window, menu, IPC handlers, git, the session/settings/progress stores. |
| `src/main/pull-request/` | Review Pull Request…: find a checkout, fetch the PR into it with the reader's own git credentials, give it a worktree. Only `handlers.ts` imports Electron. |
| `src/main/github/` | The one HTTP boundary to GitHub: the inbox and PR reads, the diff check, the in-memory token vault, posting pending comments. Only `handlers.ts` imports Electron at runtime; `net.request` is handed in. |
| `src/preload/` | The sandboxed bridge. Bundles `shared/ipc.ts` and nothing heavier. |
| `src/renderer/src/` | The React app: `components/`, `lib/` (pure helpers + hooks), `stores/` (zustand), `dev/` (the preview harness). |
| `src/tools/` | Review tooling that is pure and I/O-free: schema emission, validation, artifact assembly, coverage. Shared by the CLI *and* the renderer. |
| `cli/` | `rvw`: the Stricli app, its seven verbs, and the effectful shell around them. |
| `design/` | The palette. `globals.css` is consumed; the rest is provenance — see `design/README.md`. |
| `skills/` | The agent-facing review skill `rvw skills` points at. Shipped as `extraResources`. |
| `scripts/` | `reset-state.mjs` (back to a first launch), `gen-icon.mjs`, `check-package.mjs` (asserts on the packaged artifact), `check-bundle.mjs` (asserts on the built renderer), `build-cli.mjs` (`build:cli`: the single-file `dist/rvw.js`, with reladraw's icon search tags and mermaid's layout engines left out, whitespace- and syntax-minified, and failed over 6.5 MB — its header says why), `pack-cli.mjs` + `install-cli.sh` (`rvw` without the app, for Linux). |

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
everywhere; `rvw schema` derives its JSON Schema from the same `ReviewArtifact` via
`z.toJSONSchema`, so the published shape cannot drift from the enforced one.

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
`ReviewOpenResponse`, `PullRequestResult`, `GitHubResult`, `GitHubPostAnswer`,
`GitHubSetTokenResponse`, `RangeResult`, `CoverageResult`, `EmitResult`, `SkillsResult`,
`DocumentParse`. The failure payload is *not* uniform, so read the type before assuming — the git, GitHub and IPC ones
carry a `code` the caller switches on (`GitRunFailure`, `GitFailure`, `ReviewOpenFailure`,
`PullRequestFailure` — which carries a whole `GitFailure` in its `git` arm — `GitHubFailure`,
`GitHubPostFailure`, `GitHubTokenRefusal`, the last two extending `GitHubFailure`'s arms),
`RangeResult` carries a `CliError`, `CoverageResult` a bare string tag, `EmitResult` a list of
`ValidationProblem`s, `SkillsResult` a message, `DocumentParse` a line, a column and the
parser's sentence. A caught `unknown` is normalized once, by
`errorMessage` / `errnoCode` in `src/shared/errors.ts` — don't grow a sixth private errno sniff.
Failure *codes* cross the wire; the sentence a human reads is composed at the edge that shows it
(`lib/git-failure-message.ts`, `lib/review-open-failure-message.ts`,
`lib/pull-request-failure-message.ts`, `lib/github-failure-message.ts`, `cli/errors.ts`). No
GitHub `message` text ever reaches a failure; GraphQL errors are mapped by `type`. The one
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
the effect is injected: the GitHub client's `GitHubTransport`, `PullRequestDeps` for the PR flow, so each runs under plain node with no Electron; the gate's `ValidationDeps` (`tools/review-validator.ts`), the diagram drawers `cli/diagrams.ts` hands in because a library `src/tools/` imported would ride into the window's entry chunk, and the read of a file at the review's head `cli/head-files.ts` hands in because the gate never spawns git. The shell owns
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
below that, so the guarantee is code. `main/github/client.ts` can POST exactly one thing: a
`GraphqlDocument` — a literal union of the constants in `graphql-documents.ts`, which no other
string satisfies — to a hard-coded `/graphql`. Those constants hold three mutations, none of which
publishes: start a pending review (no `event`), add a thread to it, delete a pending comment.
`main/github/never-submit.test.ts` holds this against the source, reading string literals off the
TypeScript AST: no submit mutation, `event` key or event value anywhere in non-test files under
`src/main/`, `src/preload/` or `src/shared/`; outside `client.ts` no request body and no other way
onto the network; outside `graphql-documents.ts` no string containing `mutation`; each mutation's
input keys whitelisted.
`cli/no-github-credentials.test.ts` holds the other side: nothing under `cli/`, nor anything in the
shipped `dist/rvw.js`, names `api.github.com` or reads `GITHUB_TOKEN` / `GH_TOKEN`, so nothing an
agent can make `rvw` do talks to GitHub. Never add a fourth mutation without reading that test's
header.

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
  agent has written the review that will become a session; `stores/github.ts` is main's
  *description* of the tokens it holds (kind, login, owner, expiry), never a token. Neither reads
  another store: what the PR dialog needs from settings (the prompt template, the login) arrives as
  an argument.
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
  `select`, `number`, `font`, `boolean`, a multi-line `text` (the PR prompt template, with its
  placeholders and the schema's own `maxLength`) and a one-line `line` held to a format by its
  `accept` (the GitHub username). The
  GitHub token block (`components/settings/GitHubTokens.tsx`) sits in the dialog but is **not a
  setting**: a token never enters `Settings`, the settings store or the disk.
- `@/` resolves to `src/renderer/src` and nothing else (identically in `electron.vite.config.ts`,
  `vite.preview.config.mts`, `vitest.config.ts` and `tsconfig.web.json`). `src/shared/` is therefore
  always a relative path — which is how you can tell at a glance that an import crosses the
  renderer boundary. Components use `@/`; `lib/` and `stores/` mostly use relative paths.
- **Rail sections read the store; rows take props.** A section is a region mounted once and can name
  its own state (`LayerList` → layers, `CommentsPanel` → comments); anything drawn once per item
  takes what it needs. `components/ReviewRail.tsx` states the rule, `components/rail.tsx` owns the
  shared row/section vocabulary so four widgets in one column cannot drift apart again.
- **The start screen's foot line is the only entry to a plain session drawn in the window.** `PlainDiffFoot` in `components/StartScreen.tsx` — "No review to read? Open a repository ⌘O…" — calls the same `openRepository` as File ▸ Open Repository… and the `?` sheet's row, and takes its key from `lib/shortcuts.ts`. It is one faint `text-xs` line pinned under the list, not a third heading, a button or a `+` menu: a plain diff is a different errand from reading a review, so it stays out of the sight path (heading, prompt, heading, list) while still being words on the one screen a person with no review is standing on. The screen names two things; keep it at two. `StartScreen.tsx`'s header holds the argument, including why the two doors that used to sit at that foot do not come back. Review Pull Request… — someone else's PR, and the inbox of PRs requesting the reader's review — is a third errand and is reached only from File (⇧⌘P) and the `?` sheet, never from this screen (`main/menu.ts` and `PullRequestDialog.tsx` both say so).
- **History is per tab, browser-style, and every move goes through one door.** Each review tab keeps back and forward stacks of places (`lib/history.ts` holds the model, and why it replaced the overview's old *trip* and its floating "← Back to overview" pill): a place is the overview at its exact pixel, or the diff's chapter, focused file, focused comment and a `DiffAnchor` — the file holding the viewport's top edge and the pixel offset into it, not a raw `scrollTop`, which a remounted CodeView's estimated item heights would make wrong (`lib/scroll.ts` says why). In memory only, `HISTORY_LIMIT` (50) per stack, dropped with the tab; start tabs have none. The title bar's ‹ › (`components/HistoryButtons.tsx`: first after the traffic lights, disabled and never hidden), Go ▸ Back / Forward on ⌘[ / ⌘] (menu accelerators; a trackpad `swipe` from `main/window.ts` arrives on the same two channels, and only fires with macOS's three-finger "Swipe between pages" setting) and the mouse's back and forward buttons (`useHistoryCommands` in `App.tsx`, which stands down in a text field and under a modal, because Back to the overview unmounts the diff pane and a comment draft with it) all end in `goBack` / `goForward` (`stores/review/history.ts`). The location fields — `overviewOpen`, `activeLayerId`, `history` (`LocationKey`) — are written only by `navigate` (every move: records the place being left, truncates forward, never pushes a place identical to the last) and `travelTo` (Back and Forward: pushes nothing, and skips entries identical to where the reader stands) in `stores/review/slice.ts`, through `moveSlice`. `setSlice` takes a `SliceWrite`, which has no location keys, so a navigation that forgot to record its step does not compile; `stores/review/navigation.test.ts` backs that against the source. A move is a *jump* (always a step: the rail's rows, `o`, a `<Chapter>` or `<Finding>`, a reference, the tree's file row, the overview's doors) or a *walk* (j/k, n/p, ⇧R, the chapter chevrons: a step only when it changes the surface or the chapter). The place being left is read at the moment of the move, never on arrival: each mounted surface lends the store a reader of its live position (`registerPlaceReader` — the overview's scroller; the diff's CodeView through `anchorAt`), because a debounced report is stale exactly when a click follows a scroll. A return to the diff is a `pendingScroll` of kind `anchor`, served by `use-diff-scroll` (where a request arriving with a layer change outranks the layer's reset to the top); a return to the overview is a `docReturn` position, exact because `MermaidDiagram` recalls a diagram it has already drawn in its first render (`createDrawnDiagrams`), so the page is its final height when the position is served. Going *to* the overview (`o`, the rail's row) is the hub landing instead — the soloed chapter's section, else the last position (`planDocReturn`). The overview's doors that do two things (`openLayerFile`, `openLayerComment`) are single store actions because two calls would be two steps. Scrolling, folding, find, marks, writing a comment and an outside-the-diff popover are never navigation, and there is no timer.
- **A comment's `postable` is the agent's or nobody's.** `postable` is the comment as it would be
  posted to the PR's author, written by the agent during the review (`skills/present-review`
  teaches it). `components/CommentPostable.tsx` draws it beside `CommentBody`, never inside it, and
  the app never offers to write one — no "write postable" action, nothing seeded from `body` — only
  to refine an existing one, where saving it empty removes it. Every way it leaves the app (Copy,
  Copy & open on GitHub, main's poster) goes through the one function `shared/postable-comment.ts`,
  so what is copied and what is posted cannot differ.
- **Keyboard.** `lib/shortcuts.ts` is the vocabulary — the sheet, the tooltips and the recents
  footer all derive from it, and advertising an unregistered key is a type error. It is deliberately
  *not* a dispatch table: handlers stay in the short switch beside the state they act on, guarded by
  `lib/shortcut-guard.ts` (`shortcutBlocked`, `isEditable`, `modalOpen`). Chords that must fire
  from anywhere — ⌘T, ⌘W, ⇧⌘O, ⇧⌘P, ⌘1…⌘9, ⌃⇥, ⌘[ / ⌘] — are menu accelerators in `main/menu.ts` instead,
  precisely because those window handlers stand down inside a text field and under a modal.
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
  onboarding flag, window geometry, the relocations a reader made (`review/relocations.ts`), and
  the checkout remembered per GitHub repository (`pull-request/checkouts.ts`'s
  `pullRequestCheckouts` — memory about the machine, not a preference, so not a `Settings` key).
  One atomic write path (temp file + rename), one file to reason about, one place a test can
  redirect. Each owner validates its own keys on read and carries the other owners' keys through a
  whole-file write untouched. Two things are deliberately outside it: sessions are their own
  `electron-store` (`sessions.ts` → `sessions.json`, with a version envelope and per-session
  salvage), and read progress is one small JSON per review under `app.getPath("userData")/progress`
  (`review/progress.ts`, wired in `main/index.ts`). That file also carries Layer C's posting record
  (its `github` key, `GitHubPostRecord`), because main is its only writer — after each comment
  GitHub accepts — and on the session the renderer's debounced write-back could put an older
  record over a newer one (`shared/review-progress.ts`); the two writers are queued per file and
  each carries the other's half through. Don't fold either into `store.ts`. Progress, and Review
  Pull Request…'s worktrees (`userData/worktrees`), are *not* in `~/.rvw` — that directory is the
  CLI's, and `rvw emit` owns every byte of `~/.rvw/reviews`. The GitHub token is in none of these:
  see `main/github/` below.
- `main/ipc-registry.ts` is the only place an IPC payload is trusted: the sender frame is checked
  first, then the request is parsed, then the response is parsed. A registration site passes no
  schema — the pair is looked up by channel — so it cannot pass the wrong one.
- git is spawned directly: `git/runner.ts` is argv-only (never a shell), with an explicit output
  cap that fails as a typed `outputOverflow`, a timeout, and child tracking so quit can kill
  in-flight processes. An operation that reaches a remote runs `detached`, so a timeout, a Cancel
  (its `AbortSignal`) or quit signals git's whole process group and the ssh or `git-remote-https`
  it started goes with it; a timeout or Cancel is SIGTERM, then SIGKILL after `KILL_GRACE_MS`,
  because git cleans up after itself on SIGTERM and not on SIGKILL. A checkout is never handed a
  signal: a worktree stopped halfway is a truncated tree an agent could be sent to review. It is
  Electron-free so the whole git layer tests under plain node. `git/ops.ts` is the domain layer
  above it, `git/parse.ts` the NUL-record parsing.
- `shared/node/git-diff.ts` holds `DIFF_CONFIG`/`DIFF_ARGS`/`hardenedGitEnv` so the app and the CLI
  produce byte-identical patches. Drift there breaks anchor placement against an embedded patch.
- `main/pull-request/` is Review Pull Request…, and **the reader's checkout is not touched**
  (`flow.ts`'s header says what each step writes; `flow.test.ts` proves it). One fetch, run with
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
  `UNTRUSTED_TREE_CONFIG` (`git/ops.ts`: no hooks, no fsmonitor, no submodule recursion), because
  it is someone else's code on the reader's machine. Writes are queued per repository, worktree and
  clone target (`queue.ts`; the keys and why are in `handlers.ts`). A worktree is moved or removed
  only when it holds no work, and only by the reader: cleanup is manual.
- `main/github/` is the one HTTP boundary to GitHub — nothing else opens a connection there, and
  git's own fetches never pass through it. `client.ts`'s header is the argument: an allowlist of
  exactly `https://api.github.com` (a call names a path, never a URL; a redirect is followed by the
  client, for a GET, to the same origin only), a timeout over the whole exchange, a response size
  cap, zod on every answer, typed `GitHubFailure` codes, and an ETag cache and a rate-limit gate
  both keyed by who asked (`authScope`), so an answer fetched with a token is never served to an
  anonymous call. The transport is injected; in the app it is `net-transport.ts` over Electron's
  `net.request` — Chromium's stack, so the system proxy and trust store apply — because `net.fetch`
  under Electron 43 cannot hand a redirect back unfollowed. The token lives in `credentials.ts`'s
  closure, in main's memory, until quit: **memory-only by design until the app is signed**, since
  an unsigned app's Keychain item is readable by anything that gets JavaScript to run as Reviewer.
  It leaves that closure only as a `bearer` function the client calls; IPC answers describe a
  token, never carry one. `posting.ts` posts pending comments — every read first, then the
  writes — and `exposure.ts` refuses tokens and posting
  for a packaged run started with a debugging, logging or proxy switch.
- Two seams reach the OS through `shell.openExternal`, deliberately separate: `external-links.ts`
  admits https only (a link in a comment must never reach `file:` or a custom scheme), and
  `open-in-editor.ts` admits exactly the editor schemes in `shared/editors.ts`, on a path proven
  inside the session's checkout by realpath. Don't widen either to serve the other.

## The CLI

`emit` and `check` take `--body <file>`, the overview's body as a markdown file rather than a JSON string (`cli/overview-body.ts`): set on the overview *before* the schema, so it is gated by the same parse and its problems are located by the file's own lines; `emit` refuses a draft that also carries a body (`bodyConflict`), `check` replaces the body every artifact has.

`emit --dry-run` is the whole gate and every report with neither effect: nothing written, nothing opened, `out: null` under `--json`, and the exit code the real emit would give. It exists so an agent iterating on a draft stops filling `~/.rvw/reviews` and Recent Reviews with copies; replacing an earlier artifact on re-emit was rejected, because two reviews of one range in two styles are legitimate and nothing says which earlier file a new one supersedes.

**Draft sugar compiles away; the artifact schema does not grow for authoring ease.** A draft's layer range may be `{ "file": path }` — every changed line of the file, both sides — and the pure gate expands it into per-hunk ranges, one per side the hunk changes, before validating and writes the expanded form (`tools/whole-file-ranges.ts`, called from `emitReviewArtifact`), so older apps open the result and no reader of a range learns a second shape. What cannot expand is a located `wholeFileRange` problem, and every range position the gate reports is mapped back to the one the author wrote. `rvw schema` describes the artifact and says so in a note rather than publishing a second, draft-only schema. Prefer this route for the next convenience too.

Every gated run of `emit` and `check` prints `overview prose: N words` (`overviewWords` under `--json`), counted by the one function the length warning uses (`tools/review-words.ts`: paragraphs, list items and callout text; not headings, tables, code or tag attributes). `rvw diff --lines` (implies `--json`) adds each hunk's lines with their text and old/new numbers (`changedLineUniverseWithLines`), read through `walkHunkLines`, the walk's own per-hunk step.

`cli/app.ts` is pure data — one route map over seven verbs (`emit`, `check`, `diff`, `open`, `schema`,
`components`, `skills`), no process, no I/O — so tests bind it to capturing streams and `cli/index.ts` binds it to
the real process. The exit-code contract is closed: 0 ready, 1 review problems, 2 cannot-run, and
nothing else leaves the process. Advice that does not make an artifact wrong — an overview body past
its word budget, a diagram finding — is a `ValidationWarning` (`reviewWarnings` in `tools/review-validator.ts`), printed
as a `warning:` line on stderr (`cli/warnings.ts`) or a `warnings` field under `--json`, only once
the artifact is otherwise clean, and it never moves the exit code. A later check that wants to
advise rather than refuse adds a warning kind; it does not add an exit code. Use `process.exitCode`, never `process.exit()` — on macOS stdout to
a pipe is async and `exit()` discards what is still buffered, which is how `rvw diff` once silently
truncated. `LocalContext` carries the whole process surface a verb reads (cwd, env, platform, home,
stdin) so no test has to `chdir` or redefine `process.platform`.

The shebang must stay `#!/usr/bin/env node`: `bun build` treats a `bun` shebang as a bun-only
artifact and emits a bundle that throws inside Stricli under any other runtime — and `rvw` runs
under the reader's own `node`, the one on their PATH, which both launchers `exec`
(`main/cli-install.ts`'s shim, `scripts/install-cli.sh`'s). Never under the app's binary: nothing
uses `ELECTRON_RUN_AS_NODE`, and the packaged app's `runAsNode` fuse forbids it. `build:cli` (`scripts/build-cli.mjs`, `Bun.build` with one plugin) writes
`dist/rvw.js` *and* `dist/package.json` (`{"type":"module"}`); both ship, and the installed
`/usr/local/bin/rvw` is a shim that execs the app's copy, so editing `cli/` mid-session means
re-running `bun run build:cli`.

## Tests

`vitest run`, node environment, **no DOM**. Every test file is `.ts`; nothing renders React, and
there is no jsdom or testing-library. That is a deliberate constraint, and the answers to it are:

- Extract the decision into a pure function and test that (most of `lib/`, all of `tools/`).
- When the invariant is real but nothing in the toolchain can see it, assert it **against the
  source**: `dom-ids.test.ts`, `stores/review/navigation.test.ts`, `DiffView.test.ts`, `index.css.test.ts`, `themes.test.ts`,
  `main/github/never-submit.test.ts` (on the TypeScript AST), `cli/no-github-credentials.test.ts`
  (on `cli/` and on the built `dist/rvw.js`), `MermaidDiagram.test.ts` and
  `document/ReladrawDiagram.test.ts` (each lazy library reached by one `import(`), and
  `cli/skill-text.test.ts` (the skill an agent follows names only verbs, flags and tags `rvw` has,
  each tag written as the gate reads it). Each of those files opens with why it exists in that
  form.
- Genuinely DOM-only code (`shortcut-guard.ts`, `focus-regions.ts`'s `visibleRegions`) is left
  untested rather than tested against a stub, and says so.

Fixtures are shared, never re-hand-rolled: `src/shared/diff/fixtures.ts` (patches),
`cli/fixtures.ts` (real temp git repos via `mkdtempSync`, plus the `rvw` spawn helpers),
`src/main/github/fixtures.ts` (GitHub's JSON, cut down from live answers, for a fake transport — no
test touches the network), `src/renderer/src/stores/__fixtures__/bridge.ts` (a fake
`window.reviewer`), and `createSessionSlice` for store state. `main/pull-request/flow.test.ts` plays
GitHub with a local bare repository and `url.<base>.insteadOf`. `cli/bundle.setup.ts` is a
`globalSetup` that builds `dist/rvw.js` once so parallel CLI suites don't race on it. A suite that
spawns real processes sets its own budget per file (`vi.setConfig`, `SPAWN_SUITE_TIMEOUT_MS` in
`cli/fixtures.ts`, or per test like `flow.test.ts`'s `SLOW_MS`) rather than raising the global 5s
default: macOS scans a newly written executable on its first run, which alone has taken 38s.
`src/renderer/src/dev/preview.ts` is the hand-driven preview harness that seeds the stores for
eyeballing screens. `?state=overview-components` is the component gallery (`dev/component-gallery.ts`): every catalog tag, fence and fallback on one overview, plus a mermaid and a reladraw diagram wider than the column for the fit and the viewer, held by `component-gallery.test.ts` to the gate (it passes but for its two deliberate fallbacks) and to the catalog (every tag appears), so a new tag that is missing from the preview fails a test.

## Gates

```bash
bun run check   # tsgo × 4 projects, then oxlint, then oxfmt --check
bun run test    # vitest
```

Both must be clean before you are done; CI runs them plus `bun run build` and then `bun run
check:bundle` against what that built — mermaid and reladraw must each be outside everything the window loads at
launch and reachable only by a dynamic import, which is the bundler's to break with no line of
`src/` changing — and a macOS job that
packages the app and runs `bun run check:package` against the real `.app`; the release workflow
runs it again on the `.app` it ships. That last one exists because two shipped defects were
invisible to every other check: `files:` in `electron-builder.yml` is an **allowlist**
(electron-builder does not read `.gitignore`, so scratch directories and agent worktrees would
otherwise ship), and `extraResources` must carry the CLI's module manifest beside its bundle.
Widening either is a deliberate edit.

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
- **GitHub credentials: no `gh`, nothing wider than needed, nothing on disk yet.** `gh`'s token has
  `repo`, `read:org` and `gist` scopes that cannot be removed, and `gh auth token` prints it to any
  process, so it is never delegated to. A fine-grained token is accepted after one call with it; a
  classic one only when `X-OAuth-Scopes` is exactly `public_repo`; every other prefix is refused
  before it is sent anywhere (`main/github/credentials.ts`). The token is pasted once per launch
  and held in memory: a `safeStorage` "remember" waits for signing and notarization, because until
  then it would only slow an agent down while telling the reader it was safe. Reviewer never runs
  the reader's agent either; it prepares a worktree and copies a prompt.
- **No prompt before posting, Touch ID or otherwise.** Posting is a click in the window — Post on
  a card, or Post all, which skips comments marked skipped or disagree — and it only ever makes
  pending drafts the reader submits on GitHub. `rvw` cannot post, and a run that another program
  could drive is refused by `exposure.ts`. A Touch ID check was built and removed: it guarded a
  click the reader had just made, and turning it off needed Touch ID too, which cost a settings
  refusal and two failure states for no protection drafts lacked.
- **No `immer`** (breaks the no-op guards), **no `tinykeys`/`react-hotkeys-hook`** (the guard is
  already centralized and the handlers are five-line switches), **no `dnd-kit`**, **no fuzzy-search
  library**, **no `electron-window-state`** (last published 2022, unmaintained; and the clamp
  against `screen.getAllDisplays()` that `main/window-state.ts` performs is the part naive
  implementations get wrong, which is why this was rolled rather than installed).
