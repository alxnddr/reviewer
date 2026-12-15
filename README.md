# Reviewer

Reviewer is a macOS app that shows the code review your agent wrote as a walkthrough of the diff, not as text in a terminal.

![Reviewer showing a diff grouped into ordered layers with anchored review comments](assets/screenshot.png)

Your agent can already review code. You have a review skill, rules in `CLAUDE.md` or `AGENTS.md`, and a prompt you trust. The result is still a wall of text in a terminal, and you rebuild the diff in your head to follow it.

Reviewer keeps your agent and your prompt. It changes only where you read the review. You get:

- A summary page the review opens on: which pull request it is, the agent's verdict with its findings counted by how much they matter and one sentence on why, one sentence on what the change does, and every finding in a list. A finding opens in place, with the lines it is about, its text for the author, its evidence and its mark, so you can read, answer and post the review without opening the diff. `N` and `P` move down and up the findings, and `Enter` opens the one you are on. Press `O` to go to the summary from anywhere.
- A guide of what the change does and why, one move away (`⇧O`). It can show the lines it is talking about with the ones that matter emphasised, the code the change relies on, a moved or rewritten function beside its old copy, a finding as a card that opens it, diagrams, and boxed risks and decisions, all drawn in the app's own style. A diagram fits the page and zooms in place with a pinch; double-click it to open it full window.
- The diff split into chapters that you read in order. The schema comes before the code that uses it, and the fix comes before its tests.
- Each finding on the lines it is about. `rvw`, the CLI that comes with the app, checks every finding against the real diff before it saves the review, so a comment cannot point at the wrong code.
- A mark for each finding (addressed, skipped, or disagree), and a button that copies the open findings back to your agent as a fix prompt.

`rvw` has no opinion about what a bug is, and it never tells your agent what to look for. A review is a folder of markdown files on your disk. There is no account and no server.

## Use it

Ask for the review the way you already do, and add one clause that says where the findings go:

```
/code-review this branch against main, then present the findings using the rvw CLI.
```

`/code-review` is Claude Code's built-in review skill. Replace it with your own. Any agent that can run a shell command works.

`rvw` ships with a skill that teaches the agent the review format and how to build the walkthrough, so none of that goes in your prompt. The skill has a default shape for the summary and two others: problems first, and a tour of the code the change plugs into for when you are new to it. Ask for one, or describe your own, in the same prompt: "lead with the risks", "teach me this part of the codebase", "keep the summary to three sentences". `rvw components` lists the figures the agent can use. `rvw` checks every one that points at code against the repository, like a finding, so a figure showing the wrong lines never reaches you. Diagrams are checked too: `rvw` refuses a mermaid or reladraw diagram that does not parse, at its line. `rvw` works out the commit range, writes the review to `~/.rvw/reviews/`, and opens the app.

The start screen lists your pull requests on the left and your recent reviews on the right. **File ▸ Recent Reviews** (⇧⌘R) searches all of your reviews. **Review a local branch…** on the start screen shows a prompt to give your agent for a branch of yours.

A review stores git refs, not a copy of the diff, so it opens only on a machine that has the repository. To send a review to a machine without the repository, run `rvw emit --embed-patch`, which packs the diff into the review.

To read a diff that has no review, choose **File ▸ Open Repository…** (⌘O). Pick a branch, a ref to compare it to, or a range of commits.

**Settings** (⌘,) has the theme, the code font, the editor that files open in, and under **Branches** the folders that hold your projects, so the start screen can list your recent branches.

## What a review is on disk

The agent writes the review as small files in `.rvw/review/` inside your checkout, which `rvw init` keeps out of git: `review.md` holds the overview (a title, a verdict and the one reason for it, a line on what the change does and why, and the agent's account of the change), `findings/` one file per finding, and `layers/` one file per chapter. `rvw emit` checks the whole review against the diff, then seals it as a `.reviewer` folder in `~/.rvw/reviews/`. Finder shows a `.reviewer` folder as one file.

Reviewer opens two kinds of review from **File ▸ Open Review…**, Recent Reviews, and `rvw open`:

- A `.reviewer` folder, which `rvw emit` writes. A double-click in Finder opens one too.
- A `.reviewer.zip`, one file to send. `rvw emit --zip` writes one, and `rvw pack` zips a sealed folder.

If someone edits a sealed review's files by hand, the summary says it was edited since `rvw` wrote it.

These are the commands your agent runs. `rvw --help` lists every flag.

| Command | What it does |
|---|---|
| `rvw init` | Starts a review of a commit range in `.rvw/review/` |
| `rvw diff` | Prints the diff the review is checked against, with line numbers (`--numbered`) |
| `rvw add` | Writes one part of the review (the summary, a finding, its evidence or text for the author, a chapter), checked first |
| `rvw check` | Says whether the review opens clean, and with `--coverage` which changed lines no chapter covers |
| `rvw emit` | Seals the review into `~/.rvw/reviews/` and opens it in the app |
| `rvw show`, `rvw brief` | List a review's findings, and print one as a prompt for the agent that fixes it |
| `rvw carry` | Says which findings of an earlier review still sit on unchanged lines |
| `rvw open`, `rvw pack`, `rvw unpack` | Open a review in the app, zip a folder, turn a zip into a folder |
| `rvw skills`, `rvw components`, `rvw schema` | The skill the agent follows, the figures it can draw, and the files' schemas |

## Review someone else's pull request

Choose **File ▸ Review Pull Request…** (⇧⌘P) and paste the pull request's address. Reviewer finds your checkout of that repository, fetches the pull request with your own git credentials, and puts it in a separate worktree, so your branch and your uncommitted work are not touched. It then copies a prompt for your agent: review in that worktree, then present the findings with `rvw`. The prompt is editable in **Settings ▸ GitHub**. Remove a worktree from the same dialog when you are done.

Every such prompt also names the pull request's history: a file Reviewer writes at that moment, outside the worktree, with your earlier reviews of the pull request, what you did with each finding, what you posted, and the conversation on GitHub. The agent reads it first, so it does not raise again what was already settled.

With `gh` connected, the start page opens on your pull requests: the ones that request your review, the ones you have reviewed, and under each one the reviews you made of it here. Press **Review** on one to fetch it into its worktree and copy the prompt. When the author pushes after your review, the pull request comes back with **Re-review**, which copies a prompt for only the new commits and asks the agent to say what became of each earlier finding. If you set a command of your own, **Review** and **Re-review** run it instead of copying the prompt ([Start your agent from Review](#start-your-agent-from-review)). `rvw`, the part your agent runs, never talks to GitHub. The app writes the history file for it.

`rvw emit --pr` records which pull request a review is of. It takes the URL, `owner/repo#123`, or a number. For a pull request, the agent also writes each finding the way it would be posted to the author, and the card shows that text under **For the author**. The Summary opens with the pull request's name and a link to it, and says when the pull request has new commits since the review. Press `G` to open the pull request on GitHub.

### Post and submit

With `gh` connected, **Post to GitHub…** posts the comments you pick as **pending** review comments, which only you can see. Mark a comment skipped to hold it back. To publish the review, submit it on GitHub, or press **Submit review…** in the same sheet, choose **Comment**, **Approve** or **Request changes**, and press **Submit review**. Reviewer submits only when you press it. Without `gh`, **Copy** puts a comment on the clipboard, and **Copy & open on GitHub** also opens the pull request's changed files at the comment's lines, where you paste it.

## Start your agent from Review

Without a command, **Review** and **Re-review** copy a prompt for you to paste into your agent. With a command, they start it instead, through your login shell, inside the pull request's worktree.

Set it under **Settings ▸ GitHub ▸ When you press Review**. Type a program and its arguments, for example the **Claude Code, in the background** example:

```
claude --bg --name {label} "Read {prompt_file} and do what it says."
```

The line is a program and its arguments, not a shell line. Spaces separate the arguments, quotes keep spaces inside one argument, and a value such as `{worktree}` is put into the argument it sits in. For `&&`, a pipe, a redirect, or a shell variable, write a script and name the script here. The preview under the field shows the arguments your program will get. Press **Save…**, and Reviewer shows your exact line in a macOS dialog. It keeps the line only when you confirm there.

| Placeholder | Variable | What it holds |
|---|---|---|
| `{worktree}` | `REVIEWER_WORKTREE` | The folder the pull request is checked out in. Your command also starts there. |
| `{prompt_file}` | `REVIEWER_PROMPT_FILE` | A file holding the prompt, written just before your command runs. |
| `{prompt}` | `REVIEWER_PROMPT` | The prompt itself. |
| `{title}` | `REVIEWER_TITLE` | The pull request's title, without control or text-direction characters. |
| `{label}` | `REVIEWER_LABEL` | A short name such as `api-91`: lower-case letters, digits and hyphens, at most 32 characters. |
| `{pr}` | `REVIEWER_PR` | The pull request's address on GitHub. |
| `{base}` | `REVIEWER_BASE` | The branch it merges into. |
| `{head}` | `REVIEWER_HEAD` | The commit the worktree is on. |
| `{since}` | `REVIEWER_SINCE` | For a re-review, the commit your last review read. Empty for a first review. |
| `{history}` | `REVIEWER_HISTORY` | The pull request's history file. Empty when Reviewer couldn't write it. |
| `{author}` | `REVIEWER_AUTHOR` | The author's GitHub login. Empty when GitHub names none. |
| `{kind}` | `REVIEWER_KIND` | `review` or `re-review`. |
| `{focus}` | `REVIEWER_FOCUS` | What you asked the review to focus on, if anything. |

Your command runs without a terminal. Its input is empty and its output goes to `stdout.log` and `stderr.log` in `~/Library/Application Support/Reviewer/runs/<owner>/<repo>-<number>/`, so it must start something that runs on its own, such as a background session or a tmux window. A line under the pull request says whether the command is running, finished, or failed, with the last lines it wrote and **Stop**. The command keeps running when you quit Reviewer.

A pull request's title, branch names and author are written by other people. Reviewer passes each value as an argument or an environment variable and never as shell text, so no value can run as a command. If your program runs its own arguments as commands, as `sh -c`, `eval` and `osascript -e` do, a value runs too, so pass values as arguments of their own. Your startup files run in the pull request's worktree, as they would if you opened a terminal there. Reviewer refuses to run the command when your PATH holds an entry that is not a full path, or a folder inside the worktree, because it would find the author's files first.

**Review automatically**, in the same tab, runs your command on its own for each newly requested pull request, within limits you set: whose pull requests, how large, and how many a day. Turning it on or loosening a limit asks you to confirm in a macOS dialog.

## Hear about new review requests

Reviewer can check your pull requests every 10 minutes in the background and tell you when one starts needing your review: someone asks for your review, asks again, or pushes new commits after you reviewed. It needs `gh` and is off until you turn it on, with the bell in the heading of your pull requests or **Settings ▸ GitHub ▸ Tell me when a review is requested**.

A copy of Reviewer signed by its developer shows a silent macOS notification. Any other copy, such as one you built yourself, bounces its Dock icon once instead, because macOS doesn't show notifications from an app its developer didn't sign. Either way, the row is marked **New** on the start page. The first check after you turn it on, start Reviewer, or sign `gh` in as someone else tells you nothing. It notes what already needs your review. Reviewer doesn't check while your Mac sleeps or its screen is locked, or after you quit.

## Connect to GitHub

Reviewer reaches GitHub only through GitHub's [`gh`](https://cli.github.com), version 2.81 or later, installed and signed in. Reviewer runs `gh` to make each request as you, and never reads or keeps `gh`'s token. With it you get:

- Your pull requests on the start page, from private repositories too.
- Posting pending comments, and submitting the review when you press **Submit review**.
- The pull request's checks, reviewers and open conversations on the review's Summary page.

Without `gh`, **Settings ▸ GitHub** shows the two commands to install it and sign in, for you to copy and run. **File ▸ Review Pull Request…** still works through your own git credentials, and **Copy** puts each comment on the clipboard. `rvw` never talks to GitHub.

## Install

Reviewer runs on macOS. Download the `.dmg` from the [latest release](../../releases/latest).

The build is unsigned, so macOS blocks the first launch. Right-click the app and choose **Open**, or run:

```bash
xattr -dr com.apple.quarantine /Applications/Reviewer.app
```

The app then offers to install the `rvw` command.

### Install only the CLI on Linux

There is no Linux app. `rvw` runs on any machine with Node 20 or later, so you can write and check reviews on Linux and open them on a Mac.

```bash
curl -fsSL https://raw.githubusercontent.com/alxnddr/reviewer/main/scripts/install-cli.sh | sh
```

The script installs `rvw` to `~/.local/bin` for the current user. It also takes `--version 0.6.0` to install one release, and `--uninstall`. On Linux, pass `--no-open` to `rvw emit`, because opening a review needs the macOS app.

## Develop

```bash
bun install
bun run dev        # the app with hot reload
bun run check      # typecheck, lint, and format
bun run test       # vitest
bun run build:mac  # Reviewer.app and a .dmg in dist/
```

If you edit `cli/` while `bun run dev` is running, run `bun run build:cli` again. To return the app to a first launch, quit it and run `bun run reset`. `CLAUDE.md` holds the rules for editing the code.

## License

MIT. See [LICENSE](./LICENSE).

Claude wrote every line of this repository. No human has read the code.
