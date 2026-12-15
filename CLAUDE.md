# CLAUDE.md

Reviewer is a macOS Electron app for reading code reviews an agent wrote. `rvw`, a Stricli CLI shipped beside the app, has the agent write the review as a folder of markdown files, checks every anchor against the real diff, and seals it as a `.reviewer` folder or `.reviewer.zip` that the app opens. `README.md` is the user's view. This file is the rulebook for whoever edits the code.

No human reads this code. A rule counts only when the compiler, lint, or a test holds it, so prefer making a mistake impossible over writing it down.

## How work is done

The owner's rules, since 2026-12-13. They override any skill or playbook that asks for more.

- **Comments and docs are not deliverables.** A comment is at most two lines, and only for a non-obvious why or a constraint forced by a tool we cannot change. No module headers, no JSDoc that restates a signature, no history, no pointers, no measurements. `scripts/check-comments.mjs` holds every file to this (since 2026-12-14). Never brief, review, or verify a comment or a doc, and never spend a fix round on one. Fix or delete a wrong one inline. A feature does not update `README.md` or this file. This file changes only when a rule changes.
- **Verify the main flow in the built app once, at the end.** One independent check per feature, on the scenarios a reader will hit. A checker runs only the tests its change touches. The full gate runs once, on the branch that lands.
- **Make a fix of about ten lines or fewer inline.** No author round, no verifier round.
- **List a rare edge case as a known limit.** Fix it only when it breaks the main flow, loses data, or touches a guarantee below.
- **Stop after two fix rounds.** Land what works, state the limit, and ask whether more is worth it.
- **Fix a side bug to the report and no further.** List siblings and polish, don't chase them.
- **Run one adversarial review of the whole diff near the end.** Fix what breaks behaviour a reader will hit.

## Code shape

`oxlint` holds these limits (`.oxlintrc.json`). Never silence a rule to pass. Split the file or the function.

- A file has at most 400 code lines. Tests and fixtures get 800.
- A function has at most 100 code lines, a cyclomatic complexity of at most 15 (a `switch` counts once), at most 4 parameters (pass an options object instead), and nesting at most 4 deep.
- No nested ternaries, no trailing comments, no `TODO` or `FIXME`, no `any`, no `@ts-ignore`, no import cycles.
- `scripts/` has no size or complexity limits; `src/renderer/src/dev/` and `cli/no-github-credentials.test.ts` have no size limits. Test files and the zustand slice creators under `src/renderer/src/stores/` have no function-length limit.

## Layout

| Path | What it is |
|---|---|
| `src/shared/` | The domain: zod contracts and pure functions. Node-free, safe for the renderer. |
| `src/shared/node/` | The node half of shared: spawn argv, env hardening, `~/.rvw` paths, the ssh host lookup. Main and CLI only. |
| `src/shared/review-files/` | The review folder's pure core: name grammar, front matter, reader, writer, digest input. Node-free. |
| `src/shared/node/review-store/` | Folder walk, zip reader, and sealed writers under one set of caps. `loadReview` is the one open of every kind of review. |
| `src/main/` | Electron main: window, menu, IPC handlers, git, the stores main persists. |
| `src/main/github/` | The one boundary to GitHub, reached only through the reader's `gh`. Only `handlers.ts` imports Electron. |
| `src/main/pull-request/` | Review Pull Request: fetch a pull request into its own worktree, and write its history file for the agent. |
| `src/main/agent-command/` | Runs the reader's confirmed command when they press Review. |
| `src/main/queue-watch/` | The background check of the review queue, and Review automatically. |
| `src/main/local-branches/` | The reader's recent branches under their projects folders. |
| `src/preload/` | The sandboxed bridge. |
| `src/renderer/src/` | The React app: `components/`, `lib/` (pure helpers and hooks), `stores/` (zustand), `dev/` (the preview harness). |
| `src/tools/` | Pure, I/O-free review tooling shared by the CLI and the renderer: schemas, the validator, coverage. |
| `cli/` | `rvw`. `cli/app.ts` is the route map, `cli/index.ts` binds it to the process, `cli/commands/` holds one file per verb. |
| `skills/` | The review skill agents follow, shipped with the app. |
| `design/globals.css` | The palette, edited by hand. |
| `scripts/` | The CLI build, the bundle, package, and comment checks, and the app driver. |

### Import boundaries

- The renderer imports `src/shared/` (never `src/shared/node/`) and `src/tools/`. It never imports main, preload internals, or `cli/`.
- Main imports `src/shared/`, including `src/shared/node/`.
- Preload imports only `src/shared/ipc.ts`, which takes its contract with `import type` so zod stays out of the sandbox.
- The CLI imports `src/shared/`, `src/shared/node/`, `src/tools/`, and one main file, `src/main/review/guard.ts`, from `cli/exit-gate.test.ts` only.
- Nothing imports the renderer.

Four tsconfig projects enforce this at typecheck time. Before you add a directory, decide which project owns it.

- `tsconfig.node.json` covers main, preload, shared, and the root configs.
- `tsconfig.web.json` covers the renderer, shared, and tools, and excludes `src/shared/node/`, so an import of it is `TS6307`.
- `tsconfig.shared.json` covers `src/shared/` without `node/` and tests, with `"types": []`, so a node import there is `TS2591`.
- `tsconfig.tools.json` covers `cli/`, `src/tools/`, shared, and `src/main/review/guard.ts`.

## Conventions

- **zod at every boundary, in both directions.** Parse disk, IPC, stdin, and argv. `src/shared/ipc-schemas.ts` pairs each channel with its request and response schemas. Main validates both, and the renderer's types are `z.infer` of the same schemas. `src/main/ipc-registry.ts` is the only place a payload is trusted. Import zod as `import * as z from "zod"`.
- **Reviews are strict to write and tolerant to read.** `rvw add`, `check`, and `emit` refuse an unknown key or file. Every reader in the app goes through `loadReview(path, "tolerant")`, which drops and names what it left out. Never drop a key silently.
- **Text in a review is bytes.** A carriage return or byte order mark is refused, never normalized, because fingerprints hash the bytes. Writes go to a temp sibling and are renamed into place.
- **Close every union so a new variant breaks the build.** End with `return assertNever(x)` (`src/shared/assert.ts`), or write a value-returning `switch` with no `default`. Never replace one with a lookup object, and never add a fallback `default`. `src/shared/markdown.ts` walks mdast's open union and is the one exception.
- **Boundaries return typed results, never throw.** A boundary answers `{ ok: true, … } | { ok: false, … }`. Failure codes cross the wire, and the sentence a human reads is composed where it is shown. Normalize a caught `unknown` only with `errorMessage` and `errnoCode` from `src/shared/errors.ts`. No GitHub `message` text and no `gh` stderr reaches a failure. git's `remoteFailed` is the one failure that carries text, one scrubbed line of the remote's stderr. Don't add a second.
- **Pure core, effectful shell.** The pure half takes its inputs as arguments, including `now` and the process surface (`LocalContext` in `cli/context.ts`). Inject effects, such as a transport or a deps object, instead of mocking. When something is hard to test, move the decision into the pure half.
- **Persist inputs, re-derive everything else.** A session stores refs and SHAs, not the log or the patch. A comment stores its authored anchor, not its placed line.

### Renderer

- `@/` resolves to `src/renderer/src` and nothing else, so an import of `src/shared/` is always a relative path.
- Find a DOM node by id with `getElementById`, never `querySelector("#" + id)`. Ids are data, and a `:` in a selector throws.
- Pass render props to `CodeView` by name. An inline arrow rebuilds every portal on every render.
- The review store's slices never import each other. Cross-slice work goes through `get()`. Only `navigate` and `travelTo` in `src/renderer/src/stores/review/slice.ts` write the location. The other stores never read each other. Pass what one needs as an argument. No immer, which breaks the setters' referential no-op guards.
- A new setting is one key in `src/shared/settings.ts` and one row in `src/renderer/src/lib/settings-catalog.ts`. Store only the reader's choices, so a reset removes the key.
- Reach mermaid and reladraw only through one dynamic `import()` each. `dangerouslySetInnerHTML` appears only in `src/renderer/src/components/MermaidDiagram.tsx`. Never add `rehype-raw`.
- Prose links only what main will open (`src/shared/external-url.ts`) and draws no remote image.
- The app never writes a comment's `postable`. It only lets the reader refine one the agent wrote.
- `src/renderer/src/lib/shortcuts.ts` is the key vocabulary. A chord that must fire inside a text field or under a modal is a menu accelerator in `src/main/menu.ts`.

### Main

- One `electron-store` (`src/main/store.ts`) holds app-level state. Sessions (`src/main/sessions.ts`) and read progress (`src/main/review/progress.ts`) stay separate on purpose.
- git runs only through `src/main/git/runner.ts`: argv only, a subcommand from its list, a byte cap, and a timeout. A pull request's tree always runs under `UNTRUSTED_TREE_CONFIG`. The pull request flow never touches the reader's checkout.
- The app and the CLI share `DIFF_CONFIG` from `src/shared/node/git-diff.ts`, so their patches match byte for byte. Anchors depend on it.
- `src/main/external-links.ts` opens https only. `src/main/open-in-editor.ts` opens only editor schemes, on a path inside the checkout. Don't widen either to serve the other.

### CLI

- The exit code is 0 (ready), 1 (review problems), or 2 (cannot run), and nothing else. Advice is a warning on stderr or in `--json` and never moves the exit code. Set `process.exitCode`. Never call `process.exit()`, which drops buffered stdout on a pipe.
- Read stdin through `readStdinUnlessIdle` in `cli/context.ts`, never with one `readFileSync(0)`.
- Keep the shebang `#!/usr/bin/env node`. With a `bun` shebang, `bun build` emits a bundle that only bun runs.
- Pass someone else's text through `shownField` or `shownBlock` (`cli/shown-text.ts`) before printing it. `--json` stays exact, on one line.
- Draft conveniences compile away in the gate. The artifact schema does not grow for authoring ease.
- After you edit `cli/`, run `bun run build:cli`. The installed `rvw` runs `dist/rvw.js`.

## Guarantees the build holds

Read the named test before you change anything it covers, and never weaken a rule to make a change pass.

- **The app submits a review only when the reader presses Submit review.** `src/main/github/client.ts` POSTs only a `GraphqlDocument` from `src/main/github/graphql-documents.ts`. `gh` gets only the command lines `src/main/github/gh/call.ts` writes for a `GhCall`. Every spawn, restricted module, builtin, and package is on an allow-list. The `src/main/github/never-submit*.test.ts` files hold all of it against the source, with their scanners in `test-support/source-scan/`. Never add a mutation, a `GhCall` kind, a spawn, a builtin, or a package without reading it.
- **`gh` is a transport, never a token source.** Never run `gh auth token`, never read gh's config files or keychain item, and never set a token variable for a child. `gh` gets an environment built from an allow-list (`src/main/github/gh/env.ts`). The same test holds this.
- **`rvw` has no network surface and no credentials.** `cli/no-github-credentials.test.ts` holds its import graph and the built `dist/rvw.js`, and `scripts/build-cli.mjs` refuses a bundle that took a `src/main/` module. Read the test before you add a spawn to `rvw`.
- **The window is locked down.** `src/main/window-security.test.ts` holds the CSP in `src/renderer/index.html` and the window's `webPreferences`.
- **The reader's command runs only after main's own confirmation dialog, and no shell parses it.** `src/shared/agent-command.ts` reads the line as a program and arguments, and values reach the program only as arguments or environment variables (`src/shared/agent-command-shells.test.ts`, `src/main/agent-command/runner.test.ts`). The command and the consent to Review automatically are main's to keep, never a `Settings` key.
- **A packaged run started with a debugging, logging, or proxy switch runs no `gh` and no command** (`src/main/github/exposure.ts`).

## Tests

- **Few and real** (the owner's rule, 2026-12-13). A feature gets a handful of tests for the scenarios a reader will hit. No exhaustive matrices, and no test that pins a comment, a class name, or a source layout. A test reads the source only for a guarantee the build must hold.
- `vitest run` uses the node environment with no DOM, and every test file is `.ts`. Extract the decision into a pure function and test that. Leave DOM-only code untested rather than test it against a stub. A suite that spawns processes sets its own timeout per file instead of raising the global default.
- Use the shared fixtures, never a hand-rolled copy: `src/shared/diff/fixtures.ts`, `src/shared/review-files/fixtures.ts`, `cli/fixtures.ts`, `src/main/github/fixtures.ts`, `src/main/github/gh-fixture.ts` (a stand-in `gh`), `src/main/agent-command/fixture.ts`, and `src/renderer/src/stores/__fixtures__/bridge.ts`. No test touches the network or a real `gh`.
- To see the built app run, use `bun run build && node scripts/app-drive.mjs <outDir> <scenario>...`. It runs off screen with scratch userData, `HOME`, and `RVW_HOME`, and the stand-in `gh`.

## Gates

```bash
bun run check   # typecheck of the four projects, oxlint, the comment check, oxfmt --check
bun run test    # vitest
```

Run both before you are done. CI also runs `bun run build` and then `bun run check:bundle`, which fails when mermaid or reladraw is in a chunk the window loads at launch or when fflate is in any renderer chunk. A macOS job packages the app and runs `bun run check:package`, which checks the `files:` allowlist and `extraResources` in `electron-builder.yml`, the `.reviewer` package declaration, the Electron fuses, and the signature. Widening `files:` or `extraResources` is a deliberate edit. Markdown is excluded from `oxfmt` in `.prettierignore`.

## Decisions already made

Reversing one needs a new reason, not a fresh first impression.

- Spawn `git` directly, not through `simple-git` or `isomorphic-git`. The runner already has argv-only spawning, caps, timeouts, env scrubbing, kill on quit, and the byte-stable diff contract.
- Keep the hand-rolled IPC registry, not `electron-trpc`. It validates requests and responses against one table.
- Keep `src/shared/assert.ts`, `src/renderer/src/lib/fuzzy.ts`, and `src/renderer/src/lib/relative-time.ts` hand-written. Each is a few lines for one set of callers.
- `@pierre/diffs` renders, highlights, and pools workers. The app owns only the parse, the line walk, and the anchors.
- `src/main/review/open-queue.ts`, not `p-queue`. The point is the window-ready gate.
- Diff search is substring search, not a full-text index. The tab drag in `src/renderer/src/components/TabBar.tsx` is hand-rolled.
- GitHub only through the reader's `gh`. No pasted tokens, no anonymous reads, no `gh` chosen by path, and Reviewer never runs `gh auth login`.
- No prompt or Touch ID before posting. Posting makes pending comments only the reader sees.
- The `.reviewer` folder and the `.reviewer.zip` are the only forms. A `.reviewer.json` is refused. The app claims the `.reviewer` package and no `.zip`.
- Front matter is YAML under the failsafe schema, `ranges` is a block scalar, and a place is read from its last colon.
- A finding's id is its file's numeric prefix, and `rvw add` never renumbers.
- `rvw check` places a written review at its head, as the app does. `rvw brief` cuts code from the reviewed commit and leaves out `postable`.
- The draft lives at `.rvw/review/` in the checkout, excluded through `info/exclude`.
- Recent Reviews reads each folder and zip whole, cached by a stamp. Zip reads stay on main's event loop.
- `rvw pack` has no `--force`. The digest is the only proof that the files are what the gate passed.
- No single-stream bundle format, no `rvw check --watch`, no `immer`, `tinykeys`, `react-hotkeys-hook`, `dnd-kit`, fuzzy-search library, or `electron-window-state`.
