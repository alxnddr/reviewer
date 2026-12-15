import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  CONVERSATION_KEY,
  PR,
  QUEUE_KEY,
  answerDialogs,
  clickMenu,
  conversationAnswer,
  copiesCounted,
  dialogsShown,
  focusWindow,
  git,
  groupOf,
  isAlive,
  isGroupAlive,
  queueAnswer,
  queueNode,
  ROOT,
  signedInTable,
  sourceConstant,
  until,
  watchCopies,
} from "./app-drive-lib.mjs";
import {
  QUEUED_TITLE,
  gitEnvOf,
  pushTwoCommits,
  queueFlow,
  queueSection,
  rowSaid,
  worktreeHead,
} from "./app-drive-github.mjs";

// The reader's command (`src/main/agent-command/`), driven in the built app: saved through
// Settings and main's own dialog, run by Review on the start screen's queue in the reader's login
// shell, failing, refused, outliving the app, and stopped. `app-drive.mjs`'s header has the rules
// every scenario keeps; these add three things to them.
//
//   command-confirm      Settings searched for "herdr" shows the command row alone. Examples ▾
//                        picks "Claude Code, in the background": the field holds its line, and
//                        nothing is saved or asked. Its keyboard: Esc puts back what is saved
//                        (nothing yet), a chip inserts its value at the caret, blur shows no
//                        dialog. The preview draws the program and one box per argument, the
//                        values inside, with no What your shell gets. A line with && is refused
//                        as typed, with its sentence and no preview, and ⏎ shows no dialog.
//                        ⏎ on the recorder's line asks main. Main's dialog answered Cancel:
//                        its detail begins with the typed line byte for byte, the row says it was
//                        not saved, and `settings.json` holds no `agentCommand`. Answered Use This
//                        Command: the row says saved and names the file Review will start, and the
//                        file holds the line. Then `settings:set` from the page with an
//                        `agentCommand` key leaves main's key as it was; Esc after an edit puts the
//                        saved line back; a relaunch shows it saved again; Remove takes it away and
//                        shows no dialog.
//   command-run          A queued acme/widget#42 whose title and base branch hold shell
//                        metacharacters (the base a branch GitHub's side really has), and the line
//                        `review-recorder {worktree} {prompt_file} {title} {base} {label}
//                        "PR: {title}" --base={base} ''` saved. The app is started with a
//                        sentinel variable. Review: the recorder's argv is the values byte for
//                        byte, each in its own argument, the last one empty, its working directory the worktree, its
//                        `REVIEWER_*` the values, the sentinel absent and PATH the login shell's;
//                        `prompt.md` holds the prompt; the press wrote nothing to the clipboard;
//                        no marker file the metacharacters would make exists; the row says the
//                        program finished, and its Copy prompt copies the prompt; a startup file
//                        that reads the folder it starts in saw none of the worktree's. Then two commits
//                        pushed and the reader's GitHub review at the old head: Re-review runs it
//                        again with `REVIEWER_KIND` re-review and `REVIEWER_SINCE` the old head.
//   command-fail         A program that writes to stderr and exits 3: the row gives the code and
//                        the program's lines. A program file the startup files also define an
//                        alias of: Settings names the file and says a terminal would run the alias,
//                        and Review starts the file, not the alias (its recording, exit 0). An
//                        alias the scratch startup files define with no file: Settings says it is
//                        an alias, which Review starts no run of, and the queue's heading warns
//                        too. A function they define beside it: Settings says it is part of the
//                        shell, the heading warns, and Review runs nothing of it (no recording)
//                        and says no program of that name was there to start. A program that
//                        does not exist: Settings says so at save, as a warning; the queue's
//                        heading says so too, and its Review's tooltip; and the row says Reviewer
//                        could not find it. Then two refusals
//                        staged honestly, each falling back to the copy: the line removed through
//                        main while the window still has it (another window's Remove), and a file
//                        planted where the run's directory goes, so the prompt file cannot be
//                        written.
//   command-outlives-quit
//                        A program that sleeps and then writes a file: Review, the app quit a
//                        second later, the file written after the app is gone, by a process group
//                        the leak check let outlive the app and then waited for. Then a program
//                        that ignores SIGTERM: the row says it is still running after ten seconds
//                        (the product's own count, waited out), Stop, the row says stopped, and
//                        the process is gone.
//
// **The reader's machine is `src/main/agent-command/fixture.ts`'s**, the one `runner.test.ts`
// drives: a scratch `bin` of recorders and login files that put it on PATH, copied into the HOME
// the app runs with, so main's login shell (the account's own, `os.userInfo().shell`) reads them
// and none of the reader's. The fixture is imported from source, which node runs by stripping its
// types; `never-submit.test.ts`'s rule that no file under `src/` imports it does not reach a
// script here, and none in `src/` does. A recorder writes its argv, working directory and whole
// environment to `$HOME/recorded/`.
//
// **Main's dialog is answered by the driver**, which replaces `dialog.showMessageBox` the way it
// replaces `shell.openExternal` (`app-drive-lib.mjs`'s `prepareLaunched`): recorded, and answered
// Cancel unless a scenario queued another press.
//
// **A run is meant to outlive the app.** The leak check spares exactly the process group a
// scenario names (`letOutlive`) and waits for it to end instead; every other process under the
// app must be gone once it quits.

const FIXTURE = join(ROOT, "src", "main", "agent-command", "fixture.ts");

const COMMAND_LABEL = sourceConstant(
  "src/renderer/src/lib/agent-command-words.ts",
  /export const COMMAND_LABEL = "([^"]+)";/u,
);

/** The alias and the function the fixture's startup files define, and what the row says of each
 * after a save (`lib/agent-command-words.ts`'s `checkLine`). */
const RIG_ALIAS = sourceConstant(
  "src/main/agent-command/fixture.ts",
  /export const RIG_ALIAS = "([^"]+)";/u,
);
const ALIAS_SENTENCE = `${RIG_ALIAS} is an alias in your shell, and no folder on your PATH holds a program of that name. Review starts only programs, never an alias, so its run would fail. Put what the alias does in a script and name the script here.`;
const RIG_FUNCTION = sourceConstant(
  "src/main/agent-command/fixture.ts",
  /export const RIG_FUNCTION = "([^"]+)";/u,
);
const FUNCTION_SENTENCE = `${RIG_FUNCTION} is part of your shell, a function or a command built into it, and no folder on your PATH holds a program of that name. Review starts only programs, so its run would fail. Put what it does in a script and name the script here.`;
/** A program file the startup files also define an alias of (to `review-fails`): Settings names the
 * file and says a terminal would run the alias instead. */
const RIG_TWIN = sourceConstant(
  "src/main/agent-command/fixture.ts",
  /export const RIG_TWIN = "([^"]+)";/u,
);
const TWIN_SENTENCE = `Your shell also has an alias named ${RIG_TWIN}, which a terminal would run instead; Review never runs an alias. To run what the alias does, put it in a script and name the script here.`;
/** What the queue's heading, and every press's words, say when the last check found no file. */
const NO_FILE_CLAUSE =
  "but when Reviewer last checked, there was no program of that name to start.";

/** What the row says once the login shell names the file `program` is: its path, cut in the
 * middle when long, ending in the program's name. */
function foundSentence(program) {
  return new RegExp(`Saved\\. Review will start /\\S*/${program}\\.`, "u");
}

/** What the fixture's `review-fails` writes to stderr before it exits 3. */
const FAILS_LINES = ["warming up", "herdr: no server", "is herdr running?"];

/** A title with every metacharacter a shell would act on, and a base branch with every one git
 * allows in a branch name: git refuses a space (so `${IFS}` stands in for one), and `\`, `~`, `^`,
 * `:`, `?`, `*` and `[` (`git check-ref-format`). */
const HOSTILE_TITLE = "Fix $(touch T1) \"q\" ; `touch T2` 'x' | & < >";
const HOSTILE_BASE = "main;$(touch${IFS}B1)`touch${IFS}B2`'\"|&<>";
/** The files those would make if any of it were run as shell syntax. */
const MARKERS = new Set(["T1", "T2", "B1", "B2", "smuggled"]);

/** How long `review-sleeps` sleeps before it writes its file. */
const SLEEPS_S = 5;

// --- the reader's machine ----------------------------------------------------------------------

/** The fixture's scratch machine for one scenario, its login files copied into `appHome`, plus
 * `review-sleeps`, which writes its pid when it starts and a file `SLEEPS_S` seconds later. */
async function installRig(fixtures, appHome, key, login) {
  let createCommandRig;
  try {
    ({ createCommandRig } = await import(FIXTURE));
  } catch (error) {
    throw new Error(
      `node could not load ${FIXTURE} (it strips TypeScript's types from node 22.18): ${String(error)}`,
      { cause: error },
    );
  }
  const rig = createCommandRig({ login });
  for (const name of [".zshenv", ".zprofile", ".zshrc", ".bash_profile", ".profile"]) {
    copyFileSync(join(rig.home, name), join(appHome, name));
  }
  const sleeps = join(rig.bin, "review-sleeps");
  writeFileSync(
    sleeps,
    `#!/bin/sh\necho $$ > "$HOME/sleeps-started"\nsleep ${SLEEPS_S}\necho $$ > "$HOME/outlived"\n`,
  );
  chmodSync(sleeps, 0o755);
  fixtures.shared.set(`rig:${key}`, rig);
  return rig;
}

function disposeRig(fixtures, key) {
  fixtures.shared.get(`rig:${key}`)?.dispose();
  fixtures.shared.delete(`rig:${key}`);
}

/** Every recording under the app's HOME, oldest first. */
function recordings(appHome) {
  const dir = join(appHome, "recorded");
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .toSorted()
    .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")));
}

/** Files under `roots` named like a marker, by path: lstat only, links not followed. */
function markersUnder(roots) {
  const found = [];
  const walk = (at) => {
    let stat;
    try {
      stat = lstatSync(at);
    } catch {
      return;
    }
    if (MARKERS.has(at.split("/").at(-1))) {
      found.push(at);
    }
    if (stat.isDirectory()) {
      for (const name of readdirSync(at)) {
        walk(join(at, name));
      }
    }
  };
  for (const root of roots) {
    walk(root);
  }
  return found;
}

/** Main's own keys and the reader's settings, as main last wrote them. */
function settingsFile(run) {
  return JSON.parse(readFileSync(join(run.where.userData, "settings.json"), "utf8"));
}

/** Where main writes a run's files for acme/widget#42 (`agent-command/runner.ts`). */
function runDir(userData) {
  return join(userData, "runs", PR.owner, `${PR.repo}-${PR.number}`);
}

// --- the Settings row --------------------------------------------------------------------------

/** Settings opened from the menu and searched for "herdr": the command row's field. */
async function openCommandRow(run) {
  run.observe("settingsOpened", await clickMenu(run.app, ["Reviewer", "Settings…"]));
  await run.page.getByLabel("Search settings", { exact: true }).fill("herdr");
  const field = run.page.getByLabel(COMMAND_LABEL, { exact: true });
  await field.waitFor();
  return field;
}

/** The row's words as drawn (the field's value is not among them), or null. */
function rowText(page) {
  return page.evaluate((label) => {
    const field = [...document.querySelectorAll("textarea")].find(
      (element) => element.getAttribute("aria-label") === label,
    );
    return field?.parentElement?.innerText ?? null;
  }, COMMAND_LABEL);
}

/** The row's words once they include `words` (a string, or a pattern they match), or null when
 * they never do. */
function rowSays(page, words, timeoutMs) {
  return until(async () => {
    const text = await rowText(page);
    if (text === null) {
      return null;
    }
    return (typeof words === "string" ? text.includes(words) : words.test(text)) ? text : null;
  }, timeoutMs);
}

/** The settings sheet closed: focus off the field (whose Esc puts the saved line back), then Esc
 * until no dialog is up. */
async function closeSettings(page) {
  for (let press = 0; press < 3 && (await page.getByRole("dialog").count()) > 0; press += 1) {
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }
}

/** Saves `line` through the row as a reader does, confirming main's dialog: what the row then
 * says about the program. */
async function saveThroughSettings(run, line, says) {
  const field = await openCommandRow(run);
  await field.fill(line);
  await answerDialogs(run.app, 0);
  await field.press("Enter");
  const said = await rowSays(run.page, says, 30_000);
  return said;
}

// --- the queue ---------------------------------------------------------------------------------

/** The queue holding acme/widget#42 at `head`, with `base`, asked of the reader or (`mine`) with
 * their GitHub review at a commit; and its conversation, for the history Review writes. */
function commandTable({ head, base = "main", title = QUEUED_TITLE, mine = null }) {
  return signedInTable({
    [QUEUE_KEY]: [
      queueAnswer([
        queueNode({ number: PR.number, title, head, base, requested: mine === null, mine }),
      ]),
    ],
    [CONVERSATION_KEY]: [conversationAnswer({ head, title })],
  });
}

/** Presses the row's `name` with the window in front (a copy needs a focused document). */
async function pressRow(run, queue, name) {
  run.observe(`windowFocusedFor${name}`, await focusWindow(run));
  const pressed = Date.now();
  await queue.getByRole("button", { name, exact: true }).click();
  return pressed;
}

/** What the row says once it includes `words`. */
function rowIncludes(queue, words, timeoutMs = 60_000) {
  return rowSaid(queue, (text) => text.includes(words), timeoutMs);
}

/** A scenario over a flow of its own and the fixture's machine. */
function commandScenario(key, { line, base, title, login, clipboard = true, run }) {
  return {
    clipboard,
    setup: async (fixtures, appHome) => {
      const flow = queueFlow(fixtures, key);
      if (base !== undefined) {
        // GitHub's side really has the hostile base, so the fetch of it succeeds.
        git(flow.hub, "update-ref", `refs/heads/${base}`, flow.mainSha);
      }
      await installRig(fixtures, appHome, key, login);
    },
    teardown: (fixtures) => disposeRig(fixtures, key),
    standIn: (fixtures) => commandTable({ head: queueFlow(fixtures, key).prHead, base, title }),
    userData: (fixtures) => queueFlow(fixtures, key).userData,
    rvwHome: (fixtures) => queueFlow(fixtures, key).rvwHome,
    env: (fixtures) => ({ ...gitEnvOf(queueFlow(fixtures, key)), RVW_DRIVE_SENTINEL: "1" }),
    settings: () => (line === undefined ? {} : { agentCommand: line }),
    run: (driven) => run(driven, queueFlow(driven.fixtures, key)),
  };
}

// --- a stack ---------------------------------------------------------------------------------

/** The stack's second layer, on top of #42: its number, its branch (#42's, which it merges into)
 * and the focus typed for the first press. */
const STACK_TOP = 43;
const STACK_BRANCH = "retry-layer";
const STACK_FOCUS = 'whether the retry\'s "budget" survives a $(restart)';
const STACK_LINE = "review-recorder {label} {kind} {base} {focus}";

/** GitHub's side of #43: a commit on #42's head, and #42's branch where #43's base points. */
function stackLayerTwo(flow) {
  const seed = flow.seed.path;
  git(seed, "checkout", "-q", "-b", "layer-two", flow.prHead);
  writeFileSync(join(seed, "budget.ts"), "export const budget = 3;\n");
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "retry: budget");
  flow.layerTwo = git(seed, "rev-parse", "HEAD");
  git(seed, "push", "-q", flow.hub, `HEAD:refs/pull/${STACK_TOP}/head`);
  git(seed, "push", "-q", flow.hub, `${flow.prHead}:refs/heads/${STACK_BRANCH}`);
  git(seed, "checkout", "-q", "main");
}

/** A pull request of the stack, as the queue's search answers it. */
function stackNode({ number, title, head, base, position }) {
  return {
    ...queueNode({ number, title, head, base }),
    stack: { number: 1, size: 2, baseRefName: "main" },
    stackEntry: { position },
  };
}

// --- the scenarios -----------------------------------------------------------------------------

const RECORDER_LINE = "review-recorder {worktree} {prompt_file} {title}";
/** A startup file that reads the folder the shell starts in, as `mise activate` and direnv do. */
const READS_REPO = "if [ -e .git ] || [ -f mise.toml ]; then export FROM_PR=startup; fi\n";
/** A line the reading refuses for its `&&`, and the sentence the row says for it
 * (`lib/agent-command-words.ts`'s `specialSentence`). */
const AND_LINE = "review-recorder {worktree} && review-recorder {title}";
const AND_SENTENCE =
  "&& runs a second command, and Reviewer runs one program. Put both commands in a script and name the script here.";
/** The Examples menu's second item and the line it fills the field with
 * (`components/settings/AgentCommandRow.tsx`'s `EXAMPLES`). */
const EXAMPLE_NAME = "Claude Code, in the background";
const EXAMPLE_LINE = 'claude --bg --name {label} "Read {prompt_file} and do what it says."';
/** The values alone, a value inside quoted text, a value after `--base=` and an empty argument:
 * each is one argument, its bytes exactly the line's with the values put in. */
const RUN_LINE =
  "review-recorder {worktree} {prompt_file} {title} {base} {label} \"PR: {title}\" --base={base} ''";

export const COMMAND_SCENARIOS = {
  "command-confirm": commandScenario("command-confirm", {
    clipboard: false,
    run: async (run) => {
      const { page } = run;
      const field = await openCommandRow(run);
      const dialog = await page.getByRole("dialog").innerText();
      run.observe(
        "settingsSearchedForHerdr",
        dialog.split("\n").filter((line) => line !== ""),
      );
      run.check(
        "Settings searched for herdr shows the command row and not the prompt rows",
        dialog.includes(COMMAND_LABEL) &&
          !dialog.includes("Prompt for your agent") &&
          !dialog.includes("Prompt for a re-review"),
        null,
      );
      await run.shot("search");

      // Examples ▾ fills the field with a line to start from, and saves nothing.
      await page.getByRole("button", { name: "Examples", exact: true }).click();
      const example = page.getByRole("menuitem").filter({ hasText: EXAMPLE_NAME });
      await example.waitFor();
      const menu = await page.getByRole("menu").innerText();
      run.observe(
        "examplesMenu",
        menu.split("\n").filter((line) => line !== ""),
      );
      await run.shot("examples");
      await example.click();
      const picked = await until(async () =>
        (await field.inputValue()) === EXAMPLE_LINE ? EXAMPLE_LINE : null,
      );
      const pickedDialogs = await dialogsShown(run.app);
      const pickedRow = await rowText(page);
      run.observe("afterExample", { field: await field.inputValue(), row: pickedRow });
      run.check(
        `picking "${EXAMPLE_NAME}" puts its line in the field, as a draft with Save… offered`,
        picked !== null && pickedRow?.includes("Save…") === true,
        { field: await field.inputValue(), row: pickedRow },
      );
      run.check(
        "picking an example asks main nothing and leaves settings.json with no agentCommand",
        pickedDialogs.length === 0 && !Object.hasOwn(settingsFile(run), "agentCommand"),
        { dialogs: pickedDialogs.length, file: settingsFile(run).agentCommand ?? null },
      );
      await run.shot("example-picked");

      // Esc with nothing saved: the field empties and the sheet stays up.
      await field.fill("review-recorder {title}");
      await field.press("Escape");
      const afterEsc = await field.inputValue();
      run.check(
        "Esc in the field with nothing saved empties it, and Settings stays open",
        afterEsc === "" && (await page.getByRole("dialog").count()) === 1,
        afterEsc,
      );

      // A chip inserts at the caret, a space before it when the caret follows a word.
      await field.fill("review-recorder {title}");
      await field.evaluate((element) => element.setSelectionRange(15, 15));
      await page.getByRole("button", { name: "{worktree}", exact: true }).click();
      await page.getByRole("button", { name: "{prompt_file}", exact: true }).click();
      const chipped = await field.inputValue();
      run.observe("afterChips", chipped);
      run.check(
        "{worktree} and then {prompt_file}, pressed with the caret after the program, go in there in order",
        chipped === RECORDER_LINE,
        chipped,
      );

      // Blur shows no dialog.
      await page.getByLabel("Search settings", { exact: true }).click();
      await page.waitForTimeout(1000);
      const blurred = await dialogsShown(run.app);
      run.check(
        "moving focus out of the field shows no dialog and keeps the draft",
        blurred.length === 0 && (await field.inputValue()) === RECORDER_LINE,
        blurred.length,
      );
      const preview = await rowSays(page, "this runs:");
      run.observe("rowWithPreview", preview);
      run.check(
        "the preview says what runs, for the queued pull request",
        preview?.includes(
          `For ${PR.owner}/${PR.repo} #${PR.number}, from your queue, this runs:`,
        ) === true && preview.includes("review-recorder"),
        preview,
      );
      await run.shot("preview");

      // The preview is the argument list main will pass: the program, then one box per argument,
      // each value boxed inside it. There is no script to show, so no fold offers one.
      const boxes = await until(async () => {
        const drawn = await page.evaluate(() => ({
          program: document.querySelector("[data-command-program]")?.textContent ?? null,
          arguments: [...document.querySelectorAll("[data-command-argument]")].map(
            (box) => box.textContent,
          ),
        }));
        return drawn.program === null ? null : drawn;
      });
      const folds = await page
        .getByRole("button", { name: "What your shell gets", exact: true })
        .count();
      run.observe("previewBoxes", { ...boxes, folds });
      run.check(
        "the preview draws review-recorder and then three boxes: the worktree, the prompt file and the title, and no What your shell gets",
        boxes?.program === "review-recorder" &&
          boxes.arguments.length === 3 &&
          boxes.arguments[0].endsWith(`${PR.repo}-${PR.number}`) &&
          boxes.arguments[1].endsWith("prompt.md") &&
          boxes.arguments[2] === QUEUED_TITLE &&
          folds === 0,
        { boxes, folds },
      );
      await run.shot("boxes");

      // A line with && is refused as it is typed, with what to do instead; ⏎ asks main nothing.
      await field.fill(AND_LINE);
      const refused = await rowSays(page, AND_SENTENCE);
      await field.press("Enter");
      await page.waitForTimeout(1000);
      const andDialogs = await dialogsShown(run.app);
      run.observe("andRefused", { row: refused, dialogs: andDialogs.length });
      run.check(
        "a line with && says && runs a second command and to use a script, draws no preview, and ⏎ shows no dialog",
        refused !== null &&
          !refused.includes("this runs:") &&
          andDialogs.length === 0 &&
          !Object.hasOwn(settingsFile(run), "agentCommand"),
        { row: refused ?? (await rowText(page)), dialogs: andDialogs.length },
      );
      await run.shot("and-refused");
      await field.fill(RECORDER_LINE);

      // ⏎, and main's dialog answered Cancel.
      await field.press("Enter");
      const cancelled = await rowSays(page, "Not saved. Change it or save again.");
      const asked = await dialogsShown(run.app);
      run.observe("dialogsAfterCancel", asked);
      run.check(
        "⏎ asks main, whose dialog is a question on the window with the typed line first, byte for byte",
        asked.length === 1 &&
          asked[0].onWindow &&
          asked[0].type === "question" &&
          asked[0].message === "Run this command when you press Review?" &&
          asked[0].detail.startsWith(`${RECORDER_LINE}\n\n`) &&
          JSON.stringify(asked[0].buttons) === JSON.stringify(["Use This Command", "Cancel"]) &&
          asked[0].cancelId === 1,
        asked[0] ?? null,
      );
      run.check("after Cancel the row says it was not saved", cancelled !== null, cancelled);
      run.check(
        "after Cancel settings.json holds no agentCommand",
        !Object.hasOwn(settingsFile(run), "agentCommand"),
        settingsFile(run).agentCommand ?? null,
      );
      await run.shot("cancelled");

      // ⏎ again, confirmed.
      await answerDialogs(run.app, 0);
      await field.press("Enter");
      const saved = await rowSays(page, foundSentence("review-recorder"), 30_000);
      run.observe("rowSaved", saved);
      run.check(
        "confirmed, the row says it is saved and names the review-recorder file Review will start",
        saved !== null,
        saved ?? (await rowText(page)),
      );
      run.check(
        "settings.json holds the line, byte for byte",
        settingsFile(run).agentCommand === RECORDER_LINE,
        settingsFile(run).agentCommand ?? null,
      );
      await run.shot("saved");

      // The window's own settings write cannot reach main's key.
      const smuggled = await page.evaluate(async () => {
        try {
          await window.reviewer.setSettings({ agentCommand: "touch smuggled" });
          return "answered";
        } catch (error) {
          return `refused: ${String(error).slice(0, 200)}`;
        }
      });
      const status = await page.evaluate(() => window.reviewer.getAgentCommandStatus());
      run.observe("settingsSetWithAgentCommand", { smuggled, status });
      run.check(
        "settings:set carrying agentCommand leaves main's key and its status as they were",
        settingsFile(run).agentCommand === RECORDER_LINE && status.command === RECORDER_LINE,
        { file: settingsFile(run).agentCommand ?? null, status: status.command },
      );

      // Esc after an edit puts the saved line back.
      await field.fill(`${RECORDER_LINE} {label}`);
      await field.press("Escape");
      run.check(
        "Esc after an edit puts the saved line back",
        (await field.inputValue()) === RECORDER_LINE,
        await field.inputValue(),
      );

      await run.relaunch();
      const again = await openCommandRow(run);
      // `page` is the first launch's, closed by the relaunch.
      const reopened = await rowSays(run.page, foundSentence("review-recorder"), 30_000);
      run.check(
        "after a relaunch the row shows the saved line, checked again",
        (await again.inputValue()) === RECORDER_LINE && reopened !== null,
        { value: await again.inputValue(), row: reopened },
      );
      await run.shot("after-relaunch");

      await run.page.getByRole("button", { name: "Remove the command", exact: true }).click();
      const removed = await until(async () => ((await again.inputValue()) === "" ? true : null));
      const removedDialogs = await dialogsShown(run.app);
      run.check(
        "Remove empties the field, shows no dialog, and takes agentCommand out of settings.json",
        removed === true &&
          removedDialogs.length === 0 &&
          !Object.hasOwn(settingsFile(run), "agentCommand"),
        { dialogs: removedDialogs.length, file: settingsFile(run).agentCommand ?? null },
      );
      await run.shot("removed");
      run.check(
        "no file a smuggled line would make exists under the scratch home or userData",
        markersUnder([run.appHome, run.where.userData]).length === 0,
        markersUnder([run.appHome, run.where.userData]),
      );
    },
  }),

  "command-run": commandScenario("command-run", {
    line: RUN_LINE,
    login: READS_REPO,
    base: HOSTILE_BASE,
    title: HOSTILE_TITLE,
    run: async (run, flow) => {
      const { page } = run;
      const queue = queueSection(page);
      await queue.getByRole("button", { name: "Review", exact: true }).waitFor();
      const heading = await queue.innerText();
      run.check(
        "under the queue's heading: Review and Re-review run review-recorder",
        heading.includes("Review and Re-review run review-recorder."),
        heading.split("\n").slice(0, 4),
      );
      await run.shot("queue");

      await watchCopies(page);
      const promptFile = join(runDir(flow.userData), "prompt.md");
      await pressRow(run, queue, "Review");
      const said = await rowIncludes(queue, "review-recorder finished.");
      run.observe("rowSaid", said);
      run.check("the row says review-recorder finished", said !== null, said);
      await run.shot("finished");

      const [recording, ...more] = recordings(run.appHome);
      run.observe("recordingCount", 1 + more.length);
      const prompt = existsSync(promptFile) ? readFileSync(promptFile, "utf8") : null;
      run.saveText("prompt.md", prompt ?? "");
      run.check(
        "one run of review-recorder",
        recording?.program === "review-recorder" && more.length === 0,
        recording?.program ?? null,
      );
      const expectedArgv = [
        flow.worktree,
        promptFile,
        HOSTILE_TITLE,
        HOSTILE_BASE,
        `${PR.repo}-${PR.number}`,
        `PR: ${HOSTILE_TITLE}`,
        `--base=${HOSTILE_BASE}`,
        "",
      ];
      run.observe("argv", recording?.argv ?? null);
      run.check(
        "its argv is the worktree, the prompt file, the title, the base, the label, PR: and the title, --base= and the base, and an empty argument, byte for byte",
        JSON.stringify(recording?.argv) === JSON.stringify(expectedArgv),
        { argv: recording?.argv ?? null, expected: expectedArgv },
      );
      run.check("it ran in the worktree", recording?.cwd === flow.worktree, recording?.cwd ?? null);
      const env = recording?.env ?? {};
      run.check(
        "REVIEWER_TITLE and REVIEWER_BASE are the title and the base, byte for byte",
        env.REVIEWER_TITLE === HOSTILE_TITLE && env.REVIEWER_BASE === HOSTILE_BASE,
        { title: env.REVIEWER_TITLE ?? null, base: env.REVIEWER_BASE ?? null },
      );
      run.check(
        "a first review: REVIEWER_KIND is review and REVIEWER_SINCE is empty",
        env.REVIEWER_KIND === "review" && env.REVIEWER_SINCE === "",
        { kind: env.REVIEWER_KIND ?? null, since: env.REVIEWER_SINCE ?? null },
      );
      run.check(
        "the variable the app was started with does not reach the command",
        !Object.hasOwn(env, "RVW_DRIVE_SENTINEL"),
        env.RVW_DRIVE_SENTINEL ?? null,
      );
      const rig = run.fixtures.shared.get("rig:command-run");
      run.check(
        "PATH came from the login shell, which read the scratch home's files",
        (env.PATH ?? "").split(":").includes(rig.bin) && env.RIG_STARTUP === "scratch",
        { pathHoldsRigBin: (env.PATH ?? "").split(":").includes(rig.bin), rig: env.RIG_STARTUP },
      );
      run.check(
        "the startup files ran in the home folder: the one that reads a repository's files saw none of the worktree's",
        !Object.hasOwn(env, "FROM_PR"),
        env.FROM_PR ?? null,
      );
      run.check(
        "prompt.md holds the prompt the command was handed, the first-review prompt for the worktree",
        prompt !== null &&
          prompt === env.REVIEWER_PROMPT &&
          prompt.startsWith(
            `/code-review PR https://github.com/${PR.owner}/${PR.repo}/pull/${PR.number} in ${flow.worktree}`,
          ),
        prompt,
      );
      const copies = await copiesCounted(page);
      const onClipboard = await run.clipboardHolds(prompt ?? "");
      run.check(
        "the press that ran the command wrote nothing to the clipboard",
        copies === 0 && onClipboard !== true,
        { copies, clipboardHoldsThePrompt: onClipboard },
      );
      const markers = markersUnder([run.appHome, flow.worktree, flow.userData, flow.reader]);
      run.check(
        "no marker file the title's or the base's metacharacters would make exists",
        markers.length === 0,
        markers,
      );

      await focusWindow(run);
      await queue.getByRole("button", { name: "Copy prompt", exact: true }).click();
      const copied = await until(async () => {
        const text = await run.copiedText();
        return text === prompt ? text : null;
      }, 5000);
      run.check(
        "Copy prompt on the row puts the prompt on the clipboard",
        copied !== null && (await copiesCounted(page)) === 1,
        { copies: await copiesCounted(page) },
      );

      // A re-review: two commits pushed, and the reader's GitHub review at the old head.
      const newHead = pushTwoCommits(flow);
      run.standIn.setTable(
        commandTable({
          head: newHead,
          base: HOSTILE_BASE,
          title: HOSTILE_TITLE,
          mine: { state: "COMMENTED", commit: flow.prHead },
        }),
      );
      await queue.getByRole("button", { name: "Refresh" }).click();
      await queue.getByRole("button", { name: "Re-review", exact: true }).waitFor();
      const rePressed = await pressRow(run, queue, "Re-review");
      const second = await until(() => recordings(run.appHome)[1] ?? null, 60_000);
      // Main's record of the run this press started, once it has ended.
      const ended = await until(async () => {
        const runs = await page.evaluate(() => window.reviewer.listAgentCommandRuns());
        const latest = runs[0];
        return latest !== undefined &&
          Date.parse(latest.startedAt) >= rePressed &&
          latest.state.kind === "exited"
          ? latest
          : null;
      }, 30_000);
      const reEnv = second?.env ?? {};
      run.observe("reReviewRun", { state: ended?.state ?? null, argv: second?.argv ?? null });
      run.check(
        "Re-review runs it again with REVIEWER_KIND re-review, REVIEWER_SINCE the reviewed commit and REVIEWER_HEAD the new head, in the worktree moved there",
        reEnv.REVIEWER_KIND === "re-review" &&
          reEnv.REVIEWER_SINCE === flow.prHead &&
          reEnv.REVIEWER_HEAD === newHead &&
          second?.cwd === flow.worktree &&
          worktreeHead(flow.worktree) === newHead,
        {
          kind: reEnv.REVIEWER_KIND ?? null,
          since: reEnv.REVIEWER_SINCE ?? null,
          head: reEnv.REVIEWER_HEAD ?? null,
          worktreeHead: worktreeHead(flow.worktree),
        },
      );
      const reSaid = await rowIncludes(queue, "review-recorder finished.");
      run.check("the row says review-recorder finished again", reSaid !== null, reSaid);
      await run.shot("re-review");
    },
  }),

  "command-stack": {
    clipboard: true,
    setup: async (fixtures, appHome) => {
      const flow = queueFlow(fixtures, "command-stack");
      stackLayerTwo(flow);
      await installRig(fixtures, appHome, "command-stack");
    },
    teardown: (fixtures) => disposeRig(fixtures, "command-stack"),
    standIn: (fixtures) => {
      const flow = queueFlow(fixtures, "command-stack");
      return signedInTable({
        [QUEUE_KEY]: [
          queueAnswer([
            stackNode({
              number: STACK_TOP,
              title: "Read through the retry",
              head: flow.layerTwo,
              base: STACK_BRANCH,
              position: 2,
            }),
            stackNode({
              number: PR.number,
              title: QUEUED_TITLE,
              head: flow.prHead,
              base: "main",
              position: 1,
            }),
          ]),
        ],
        [CONVERSATION_KEY]: [conversationAnswer({ head: flow.prHead })],
      });
    },
    userData: (fixtures) => queueFlow(fixtures, "command-stack").userData,
    rvwHome: (fixtures) => queueFlow(fixtures, "command-stack").rvwHome,
    env: (fixtures) => gitEnvOf(queueFlow(fixtures, "command-stack")),
    settings: () => ({ agentCommand: STACK_LINE }),
    run: async (run) => {
      const { page } = run;
      const queue = queueSection(page);
      const stackButton = queue.getByRole("button", { name: "Review stack" });
      await stackButton.waitFor({ timeout: 30_000 });
      const listed = await queue.innerText();
      run.check(
        "the two pull requests are drawn as one stack, bottom layer first",
        listed.includes("Stack of 2 into main") &&
          listed.indexOf(QUEUED_TITLE) < listed.indexOf("Read through the retry"),
        listed.split("\n").slice(0, 14),
      );
      await run.shot("stack");

      // Each layer, with a focus.
      await focusWindow(run);
      await stackButton.click();
      await page.getByPlaceholder("What should the review look at hardest?").fill(STACK_FOCUS);
      await run.shot("stack-popover");
      await page.getByRole("button", { name: "Review 2 pull requests", exact: true }).click();
      const each = await until(() => {
        const made = recordings(run.appHome);
        return made.length >= 2 ? made : null;
      }, 90_000);
      const argvs = (each ?? []).map((recording) => recording.argv);
      run.observe("eachArgv", argvs);
      run.check(
        "Each pull request runs the command once per layer, bottom first, each with its own base and the focus as one argument",
        JSON.stringify(argvs) ===
          JSON.stringify([
            [`${PR.repo}-${PR.number}`, "review", "main", STACK_FOCUS],
            [`${PR.repo}-${STACK_TOP}`, "review", STACK_BRANCH, STACK_FOCUS],
          ]),
        argvs,
      );
      run.check(
        "REVIEWER_FOCUS is the focus, and the prompt asks for it",
        (each ?? []).every(
          (recording) =>
            recording.env.REVIEWER_FOCUS === STACK_FOCUS &&
            recording.env.REVIEWER_PROMPT.endsWith(`focus this review on:\n\n${STACK_FOCUS}`),
        ),
        (each ?? []).map((recording) => recording.env.REVIEWER_FOCUS ?? null),
      );

      // Both runs end at once, so the layers offer Review again and the stack its button.
      await stackButton.waitFor({ timeout: 60_000 });
      await until(async () => ((await stackButton.isEnabled()) ? true : null), 30_000);
      await focusWindow(run);
      await stackButton.click();
      await page.getByRole("radio", { name: /The whole stack as one/u }).click();
      await page.getByRole("button", { name: "Review the stack", exact: true }).click();
      const whole = await until(() => recordings(run.appHome)[2] ?? null, 90_000);
      run.observe("wholeArgv", whole?.argv ?? null);
      run.check(
        "The whole stack as one runs the command once, for the top layer, against the stack's trunk, with no focus",
        JSON.stringify(whole?.argv) ===
          JSON.stringify([`${PR.repo}-${STACK_TOP}`, "review", "main", ""]),
        whole?.argv ?? null,
      );
      run.check(
        "its prompt says it is the stack as one change",
        (whole?.env.REVIEWER_PROMPT ?? "").includes(
          "layer 2 of a stack of 2. Review the stack as one change",
        ),
        whole?.env.REVIEWER_PROMPT ?? null,
      );
      await run.shot("whole");
    },
  },

  "command-fail": commandScenario("command-fail", {
    run: async (run, flow) => {
      const { page } = run;
      const saved = await saveThroughSettings(
        run,
        "review-fails {worktree} {prompt_file}",
        foundSentence("review-fails"),
      );
      run.check("review-fails is saved and found", saved !== null, saved);
      await closeSettings(page);

      const queue = queueSection(page);
      await watchCopies(page);
      await pressRow(run, queue, "Review");
      const failed = await rowIncludes(queue, "review-fails stopped with exit code 3.");
      run.observe("rowSaidExit3", failed);
      run.check(
        "the row says review-fails stopped with exit code 3, with the program's own lines",
        failed !== null && FAILS_LINES.every((line) => failed.includes(line)),
        failed,
      );
      await run.shot("exit-3");

      // A file the startup files also alias (to review-fails): Settings names the file and says a
      // terminal would run the alias; Review starts the file, which records and exits 0.
      const twin = await saveThroughSettings(
        run,
        `${RIG_TWIN} {worktree} {prompt_file}`,
        TWIN_SENTENCE,
      );
      run.observe("settingsSaidTwin", twin);
      run.check(
        `Settings names the ${RIG_TWIN} file Review starts and says a terminal would run the alias`,
        twin !== null && foundSentence(RIG_TWIN).test(twin),
        twin ?? (await rowText(page)),
      );
      await run.shot("settings-twin");
      await closeSettings(page);
      const twinBefore = recordings(run.appHome).length;
      await pressRow(run, queue, "Review");
      const twinSaid = await rowIncludes(queue, `${RIG_TWIN} finished.`);
      const twinRecorded = recordings(run.appHome).slice(twinBefore);
      run.observe(
        "twinStarted",
        twinRecorded.map((each) => each.file),
      );
      run.check(
        `Review starts the ${RIG_TWIN} file, not the alias: one recording of that file, exit 0`,
        twinSaid !== null && twinRecorded.length === 1 && twinRecorded[0]?.program === RIG_TWIN,
        { row: twinSaid, recorded: twinRecorded.map((each) => each.file) },
      );
      await run.shot("twin-run");

      // An alias, which the rig's startup files define: the check tells it from a program, and
      // Settings and the queue's heading warn that a run cannot start it.
      const aliased = await saveThroughSettings(
        run,
        `${RIG_ALIAS} {worktree} {prompt_file}`,
        ALIAS_SENTENCE,
      );
      run.observe("settingsSaidAlias", aliased);
      run.check(
        `Settings says ${RIG_ALIAS} is an alias in the shell, which Review starts no run of`,
        aliased !== null,
        aliased ?? (await rowText(page)),
      );
      await run.shot("settings-alias");
      await closeSettings(page);
      const aliasHeading = await until(async () => {
        const text = await queue.innerText();
        return text.includes(`Review and Re-review run ${RIG_ALIAS}, ${NO_FILE_CLAUSE}`)
          ? text
          : null;
      });
      run.check(
        "the queue's heading warns of the alias too",
        aliasHeading !== null,
        (aliasHeading ?? (await queue.innerText())).split("\n").slice(0, 4),
      );
      await run.shot("queue-alias");

      // A function, which the same startup files define: part of the shell, warned of, and a press
      // starts nothing of it, because the run hands the name to env, which finds no file.
      const functioned = await saveThroughSettings(
        run,
        `${RIG_FUNCTION} {worktree} {prompt_file}`,
        FUNCTION_SENTENCE,
      );
      run.observe("settingsSaidFunction", functioned);
      run.check(
        `Settings says ${RIG_FUNCTION} is part of the shell, which Review starts no run of`,
        functioned !== null,
        functioned ?? (await rowText(page)),
      );
      await run.shot("settings-function");
      await closeSettings(page);
      const functionHeading = await until(async () => {
        const text = await queue.innerText();
        return text.includes(`Review and Re-review run ${RIG_FUNCTION}, ${NO_FILE_CLAUSE}`)
          ? text
          : null;
      });
      run.check(
        "the queue's heading warns of the function too",
        functionHeading !== null,
        (functionHeading ?? (await queue.innerText())).split("\n").slice(0, 4),
      );
      const recordedBefore = recordings(run.appHome).length;
      await pressRow(run, queue, "Review");
      const notAFile = await rowIncludes(
        queue,
        `There was no program named ${RIG_FUNCTION} to start.`,
      );
      run.observe("rowSaidFunctionNotFound", notAFile);
      run.check(
        `Review runs nothing of ${RIG_FUNCTION}: no recording, and the row says no program of that name was found`,
        notAFile !== null && recordings(run.appHome).length === recordedBefore,
        { row: notAFile, recordings: recordings(run.appHome).length, before: recordedBefore },
      );
      await run.shot("function-not-run");

      const notFound = await saveThroughSettings(
        run,
        "no-such-tool {worktree} {prompt_file}",
        "No folder on your PATH holds a program named no-such-tool, so Review's run would fail. Check the name, and that it is on the PATH your terminal uses.",
      );
      run.observe("settingsSaidNotFound", notFound);
      run.check(
        "Settings says no folder on the PATH holds no-such-tool",
        notFound !== null,
        notFound,
      );
      await run.shot("settings-not-found");
      await closeSettings(page);
      const warned = await until(async () => {
        const text = await queue.innerText();
        return text.includes(`Review and Re-review run no-such-tool, ${NO_FILE_CLAUSE}`)
          ? text
          : null;
      });
      run.check(
        "the queue's heading says there was no no-such-tool to start when Reviewer last checked",
        warned !== null,
        (warned ?? (await queue.innerText())).split("\n").slice(0, 4),
      );
      await queue.getByRole("button", { name: "Review", exact: true }).hover();
      // A tooltip here is a popup with no tooltip role (Base UI's), so it is found by its words:
      // nothing else on the screen holds this sentence.
      const tooltip = await until(async () => {
        const tip = page.getByText("then runs no-such-tool").first();
        return (await tip.count()) > 0 ? await tip.innerText() : null;
      }, 10_000);
      run.observe("reviewTooltipNotFound", tooltip);
      run.check(
        "Review's tooltip agrees",
        tooltip?.includes(
          "When Reviewer last checked, there was no program named no-such-tool to start.",
        ) === true,
        tooltip,
      );
      await run.shot("queue-not-found");
      await page.mouse.move(0, 0);
      await pressRow(run, queue, "Review");
      const missing = await rowIncludes(queue, "There was no program named no-such-tool to start.");
      run.observe("rowSaidNotFound", missing);
      run.check(
        "the row says there was no program named no-such-tool, pointing at Settings ▸ Pull requests",
        missing?.includes("Settings ▸ Pull requests says what Reviewer finds.") === true,
        missing,
      );
      await run.shot("not-found");
      run.check(
        "no run copied the prompt",
        (await copiesCounted(page)) === 0,
        await copiesCounted(page),
      );

      // Refused: the line taken away through main while this window still has it, as Remove in
      // another window would.
      const recordedBeforeRefusals = recordings(run.appHome).length;
      await page.evaluate(() => window.reviewer.removeAgentCommand());
      await pressRow(run, queue, "Review");
      const removed = await rowIncludes(queue, "Your command was removed");
      const copiedAfterRemoval = await run.copiedText();
      run.observe("rowSaidRemoved", removed);
      run.check(
        "with the line removed meanwhile, Review copies the prompt and says why",
        removed?.includes("Your command was removed, so Reviewer copied the prompt.") === true &&
          copiedAfterRemoval.startsWith(`/code-review PR https://github.com/${PR.owner}/`),
        { removed, copies: await copiesCounted(page) },
      );
      await run.shot("refused-removed");

      // Refused: a file where the run's directory goes, so the prompt file cannot be written. The
      // line is saved through Settings, as a reader saves it, so the window knows the program the
      // refusal names (a save through the bridge left the row naming the removed no-such-tool).
      const resaved = await saveThroughSettings(
        run,
        "review-recorder {worktree}",
        foundSentence("review-recorder"),
      );
      run.observe("resavedRecorder", resaved !== null);
      await closeSettings(page);
      rmSync(runDir(flow.userData), { recursive: true, force: true });
      writeFileSync(runDir(flow.userData), "not a directory\n");
      const before = await copiesCounted(page);
      await pressRow(run, queue, "Review");
      const unwritten = await rowIncludes(queue, "couldn't write the prompt file");
      run.observe("rowSaidPromptNotWritten", unwritten);
      run.check(
        "with the run's directory unmakeable, Review copies the prompt and says the command didn't run",
        unwritten !== null &&
          unwritten.includes("so review-recorder didn't run") &&
          unwritten.includes("copied the prompt") &&
          (await copiesCounted(page)) === before + 1,
        unwritten,
      );
      run.check(
        "nothing ran for either refusal",
        recordings(run.appHome).length === recordedBeforeRefusals,
        {
          before: recordedBeforeRefusals,
          after: recordings(run.appHome).map((entry) => entry.program),
        },
      );
      await run.shot("refused-prompt-not-written");
    },
  }),

  "command-outlives-quit": commandScenario("command-outlives-quit", {
    line: "review-sleeps {worktree}",
    clipboard: false,
    run: async (run) => {
      const queue = queueSection(run.page);
      await queue.getByRole("button", { name: "Review", exact: true }).waitFor();
      const pressed = await pressRow(run, queue, "Review");
      const running = await rowIncludes(queue, "Running review-sleeps.", 30_000);
      run.check("the row says review-sleeps is running", running !== null, running);
      const startedFile = join(run.appHome, "sleeps-started");
      const pid = await until(() =>
        existsSync(startedFile) ? Number(readFileSync(startedFile, "utf8").trim()) : null,
      );
      const pgid = pid === null ? null : groupOf(pid);
      run.observe("sleeper", { pid, pgid });
      await run.shot("running");
      const wait = pressed + 1000 - Date.now();
      if (wait > 0) {
        await run.page.waitForTimeout(wait);
      }
      if (pgid !== null) {
        run.letOutlive(pgid);
      }
      const outlivedFile = join(run.appHome, "outlived");
      const exitedAt = await run.quit();
      const aliveAtExit = pgid !== null && isGroupAlive(pgid);
      const absentAtExit = !existsSync(outlivedFile);
      const written = await until(() => existsSync(outlivedFile), (SLEEPS_S + 10) * 1000);
      const writtenAt = written === true ? statSync(outlivedFile).mtimeMs : null;
      run.observe("outlived", { exitedAt, aliveAtExit, absentAtExit, writtenAt });
      run.check(
        "the command's group was alive when the app was gone, and wrote its file after",
        pgid !== null &&
          aliveAtExit &&
          absentAtExit &&
          writtenAt !== null &&
          exitedAt !== null &&
          writtenAt > exitedAt,
        { pgid, aliveAtExit, absentAtExit, writtenAfterExitMs: writtenAt - exitedAt },
      );

      // Stop: a program that ignores SIGTERM, still running after ten seconds.
      await run.relaunch({ settings: { agentCommand: "review-stubborn {worktree}" } });
      const again = queueSection(run.page);
      await again.getByRole("button", { name: "Review", exact: true }).waitFor();
      await pressRow(run, again, "Review");
      const still = await rowIncludes(again, "review-stubborn is still running (", 30_000);
      run.observe("rowSaidStillRunning", still);
      run.check(
        "after ten seconds the row says review-stubborn is still running and offers Stop",
        still !== null &&
          (await again.getByRole("button", { name: "Stop", exact: true }).count()) === 1,
        still,
      );
      await run.shot("still-running");
      const stubborn = await until(
        () => recordings(run.appHome).find((entry) => entry.program === "review-stubborn") ?? null,
      );
      const stubbornGroup = stubborn === null ? null : groupOf(stubborn.pid);
      run.observe("stubborn", { pid: stubborn?.pid ?? null, pgid: stubbornGroup });
      await again.getByRole("button", { name: "Stop", exact: true }).click();
      const stopped = await rowIncludes(again, "Stopped review-stubborn.", 30_000);
      run.observe("rowSaidStopped", stopped);
      run.check(
        "Stop: the row says it stopped review-stubborn, and the program and its group are gone",
        stopped !== null &&
          stubborn !== null &&
          !isAlive(stubborn.pid) &&
          stubbornGroup !== null &&
          !isGroupAlive(stubbornGroup),
        { stopped, alive: stubborn === null ? null : isAlive(stubborn.pid) },
      );
      await run.shot("stopped");
    },
  }),
};
