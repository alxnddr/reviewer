# Reviewer

Reviewer is a macOS app that shows the code review your agent wrote as a walkthrough of the diff, not as text in a terminal.

![Reviewer showing a diff grouped into ordered layers with anchored review comments](assets/screenshot.png)

Your agent can already review code. You have a review skill, rules in `CLAUDE.md` or `AGENTS.md`, and a prompt you trust. The result is still a wall of text in a terminal, and you rebuild the diff in your head to follow it.

Reviewer keeps your agent and your prompt. It changes only where you read the review. You get:

- A summary page the review opens on: which pull request it is, the agent's verdict with its findings counted by how much they matter and one sentence on why, one sentence on what the change does, and every finding in a list. A review written before those two sentences existed opens with the first paragraph of its overview instead. A finding opens in place, with the lines it is about, its text for the author, its evidence and its mark, so you can read, answer and post the review without opening the diff. `N` and `P` move down and up the findings, and `Enter` opens the one you are on. Press `O` to go to the summary from anywhere.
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

The start screen lists your recent reviews. **File ▸ Recent Reviews** (⇧⌘R) searches all of them.

A review stores git refs, not a copy of the diff, so it opens only on a machine that has the repository. To send a review to a machine without the repository, run `rvw emit --embed-patch`, which packs the diff into the review.

To read a diff that has no review, choose **File ▸ Open Repository…** (⌘O). Pick a branch, a ref to compare it to, or a range of commits.

**Settings** (⌘,) has the theme, the code font, and the editor that files open in.

## What a review is on disk

The agent writes the review as small files in `.rvw/review/` inside your checkout, which `rvw init` keeps out of git: `review.md` holds the overview (a title, a verdict and the one reason for it, a line on what the change does and why, and the agent's account of the change), `findings/` one file per finding, and `layers/` one file per chapter. `rvw emit` checks the whole review against the diff, then seals it as a `.reviewer` folder in `~/.rvw/reviews/`. Finder shows a `.reviewer` folder as one file.

Reviewer opens three kinds of review from **File ▸ Open Review…**, Recent Reviews, and `rvw open`:

- A `.reviewer` folder, which `rvw emit` writes. A double-click in Finder opens one too.
- A `.reviewer.zip`, one file to send. `rvw emit --zip` writes one, and `rvw pack` zips a sealed folder.
- A `.reviewer.json`, the single file older versions wrote. It still opens. `rvw unpack` turns it into a folder.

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
| `rvw open`, `rvw pack`, `rvw unpack` | Open a review in the app, zip a folder, turn a zip or a `.reviewer.json` into a folder |
| `rvw skills`, `rvw components`, `rvw schema` | The skill the agent follows, the figures it can draw, and the files' schemas |

## Review someone else's pull request

Choose **File ▸ Review Pull Request…** (⇧⌘P) and paste the pull request's address. Reviewer finds your checkout of that repository, fetches the pull request with your own git credentials, and puts it in a separate worktree, so your branch and your uncommitted work are not touched. It then copies a prompt for your agent: review in that worktree, then present the findings with `rvw`. The prompt is editable in Settings. Without `gh`, the dialog also lists the open pull requests that request your review. Remove a worktree from the same dialog when you are done.

Every such prompt also names the pull request's history: a file Reviewer writes at that moment, outside the worktree, with your earlier reviews of the pull request, what you did with each finding, what you posted, and the conversation on GitHub. The agent reads it first, so it does not raise again what was already settled.

With `gh` connected, the start page opens on your pull requests: the ones that request your review, the ones you have reviewed, and under each one the reviews you made of it here. Press **Review** on one to fetch it into its worktree and copy the prompt. When the author pushes after your review, the pull request comes back with **Re-review**, which copies a prompt for only the new commits and asks the agent to say what became of each earlier finding. If you set a command of your own, **Review**, **Re-review** and the dialog's **Fetch and make worktree** run it instead of copying the prompt. [Start your agent from Review](#start-your-agent-from-review) says how. Reviewer still never submits a review. `rvw`, the part your agent runs, still never talks to GitHub; the app writes the history file for it.

`rvw emit --pr` records which pull request a review is of. It takes the URL, `owner/repo#123`, or a number. For a pull request, the agent also writes each finding the way it would be posted to the author, and the card shows that text under **For the author**. **Copy** puts it on the clipboard. **Copy & open on GitHub** also opens the pull request's changed files at the comment's lines, where you paste it. The overview opens with the pull request's name and a link to it, and says when the pull request has new commits since the review. Press `G` to open the pull request on GitHub.

You can also let Reviewer post the comments you pick as **pending** review comments, which only you can see, once Reviewer can reach GitHub as you (next section). Reviewer never submits a review: you read the drafts on GitHub and submit them yourself.

## Start your agent from Review

Without a command, **Review** and **Re-review** copy a prompt for you to paste into your agent. With a command, they start it instead, through your login shell, inside the pull request's worktree. So do **Fetch and make worktree** in **File ▸ Review Pull Request…** and **Re-review** on the review's Summary page of a pull request with new commits.

The command is a program and its arguments, not a shell line. Reviewer reads the line itself: spaces separate the arguments, single or double quotes keep spaces inside one argument, and a value such as `{worktree}` is put into the argument it sits in. Outside quotes, `~/` at the start of an argument, the program included, stands for your home folder, as in a terminal: `~/bin/review` is the file `bin/review` in your home folder. For `&&`, a pipe, a redirect or a shell variable, write a script and name the script here.

The program is a file: one on your PATH, such as `claude`, or a full path that starts with `/` or `~/`. For a name, Settings names the file `env` will start: the first file of that name on your PATH that is executable, passing over a folder or a file that isn't, as `env` does. A file the system then refuses to run, such as one built for another kind of Mac, fails the run, and the line under the pull request says the program didn't start and gives the system's reason. If your shell also has an alias, a function or a command of its own by that name, as it has `echo`, Review still starts the file and never the shell's own, because Reviewer hands your shell no line in which to expand them. Settings says which file that is. A path such as `tools/review` is refused, because your command starts in the pull request's folder, where that path would be the author's file.

### Set the command

1. Open **Settings ▸ Pull requests** and go to **Start your agent with a command**. A search for "herdr", "shell" or "command" in Settings finds it.
2. Type the program and its arguments. Put `{worktree}`, `{prompt_file}` or another value from the table below where your program expects it. **Examples** fills the field with a line to start from.
3. Read the preview under the field. It shows the program and then one box for each argument, filled in for the first pull request in your queue, with each value marked inside its box. Each box is one argument your program gets. A long value is cut short to fit its box; point at it to see all of it.
4. Press **Save…**, or Return. A macOS dialog shows your exact line and asks **Run this command when you press Review?** Choose **Use This Command**.

Reviewer then asks your login shell for its PATH, looks through it the way `env` does when Review runs the line, and names the file under the field: **Saved. Review will start /Users/you/.local/bin/review-in-herdr.**, with a long path cut in the middle. If your shell also has an alias of that name, the next sentence says so: a terminal would run the alias, Review starts the file, and to run what the alias does, put it in a script and name the script here. It asks again each time you open Settings, and when you press **Check again**. On the start screen, a line under the queue's heading says **Review and Re-review run review-in-herdr.**, with **Change** to come back here.

To stop running the command, press **Remove** beside the row's label. Review then copies the prompt again.

### The values your command gets

Each placeholder puts its value into the argument it is in, exactly as it is, even when the value holds quotes, spaces or `$`. A placeholder alone is one argument, and inside quotes it joins the text around it, so `"PR: {title}"` is one argument too. A value that is empty is still an argument, an empty one. Reviewer also sets every value as an environment variable, so a script can read `$REVIEWER_WORKTREE` instead of taking an argument. Every variable is set on every run, and a value that does not apply is empty.

| Placeholder | Variable | What it holds |
|---|---|---|
| `{worktree}` | `REVIEWER_WORKTREE` | The folder the pull request is checked out in. Your command also starts there. |
| `{prompt_file}` | `REVIEWER_PROMPT_FILE` | A file holding the prompt, written just before your command runs. |
| `{prompt}` | `REVIEWER_PROMPT` | The prompt itself, the words Review would otherwise copy for you to paste. |
| `{title}` | `REVIEWER_TITLE` | The pull request's title, without control or text-direction characters. |
| `{label}` | `REVIEWER_LABEL` | A short name such as `api-91`, from the repository's name and the number. It has only lower-case letters, digits and hyphens, and at most 32 characters, so it works as a herdr agent name or a tmux window name. |
| `{pr}` | `REVIEWER_PR` | The pull request's address on GitHub. |
| `{base}` | `REVIEWER_BASE` | The branch it merges into, as GitHub names it. |
| `{head}` | `REVIEWER_HEAD` | The commit the worktree is on. |
| `{since}` | `REVIEWER_SINCE` | For a re-review, the commit your last review read. Empty for a first review. |
| `{history}` | `REVIEWER_HISTORY` | The pull request's history file, with your earlier reviews of it and its conversation on GitHub. Empty when Reviewer couldn't write it. |
| `{author}` | `REVIEWER_AUTHOR` | The author's GitHub login. Empty when GitHub names none. |
| `{kind}` | `REVIEWER_KIND` | `review` or `re-review`. |

### Examples

Your command runs without a terminal. Its input is empty and its output goes to two files, so it must start something that runs on its own, such as a background session, a tmux window or a herdr workspace.

To start Claude Code in the background, choose **Examples ▸ Claude Code, in the background**. It fills in this line:

```
claude --bg --name {label} "Read {prompt_file} and do what it says."
```

`claude --bg` starts a background session in the worktree and returns at once. Run `claude agents` to see the session.

#### Open a herdr workspace for each pull request

[herdr](https://herdr.dev) is a terminal multiplexer for coding agents. The script below opens a herdr workspace in the pull request's worktree, names it after the pull request's title, and starts Claude Code there with the prompt.

**Untested.** The script is written from herdr's documentation, on a machine without herdr, and has never run. Try it in a terminal before you save the command.

```sh
#!/bin/sh
# review-in-herdr <worktree> <prompt file> <title>
# Untested: written from herdr's documentation, never run.
set -eu
worktree=$1
prompt_file=$2
title=$3
# herdr answers in JSON, which names the new workspace's first pane.
created=$(herdr workspace create --cwd "$worktree" --label "$title" --focus)
pane=$(printf '%s\n' "$created" | jq -er '.result.root_pane.pane_id')
# Starts Claude Code in that pane and waits until it is ready, 30 seconds at most by default.
herdr agent start "review-$(date +%s)" --kind claude --pane "$pane" -- "Read $prompt_file and do what it says."
```

1. Save the script as `review-in-herdr` in a folder on your PATH, such as `~/.local/bin`, and run `chmod +x ~/.local/bin/review-in-herdr`. It needs `jq`.
2. Start herdr. Then try the script in a terminal on a folder whose path has a space, because the paths Reviewer passes are under `Application Support`:

   ```sh
   mkdir -p "/tmp/review test" && echo "Say which folder you are in." > "/tmp/review test/prompt.md"
   review-in-herdr "/tmp/review test" "/tmp/review test/prompt.md" "Trying review-in-herdr"
   ```

   A herdr workspace named "Trying review-in-herdr" opens, and Claude Code starts in it on the prompt.
3. In Settings, save this command:

   ```
   review-in-herdr {worktree} {prompt_file} {title}
   ```

If a herdr command fails, for example because herdr's server is not running, the script stops with herdr's exit code, and the line under Review shows that code and herdr's error.

### After you press Review

A line under the pull request says how the command is going. You see the same line on the queue's row, in Review Pull Request…, and under the Summary page's notice of new commits.

- While the command runs, the line says **Running review-in-herdr.** After 10 seconds it also says how long, for example **review-in-herdr is still running (34 s).**, and offers **Stop**. Reviewer never stops a command on a timer, because an agent can take 30 seconds to start.
- **Stop** sends SIGTERM to the command's process group, then SIGKILL 3 seconds later if the command is still running.
- When the command exits with code 0, the line says **review-in-herdr finished.** With another code it says, for example, **review-in-herdr stopped with exit code 3.** Under it are the last lines your program wrote, up to five, from `stderr.log`, or from `stdout.log` when your program wrote nothing to `stderr.log`. Nothing your program wrote is left out, and nothing your login shell wrote before it started is shown.
- Each ended run offers **Copy prompt**, which puts the prompt on the clipboard.
- While a pull request's command runs, its **Review** button does nothing, and its tooltip says **review-in-herdr from your last press is still running.** Commands for different pull requests run at the same time.
- The command keeps running when you quit Reviewer, and so does anything it started. The lines under the pull requests last only until you quit.

Each pull request has a folder for its runs, `~/Library/Application Support/Reviewer/runs/<owner>/<repo>-<number>/`, in lower case, for example `runs/acme/api-91/`. It holds `prompt.md`, the prompt your command got, and `stdout.log` and `stderr.log`, the command's output. Each log starts with whatever your startup files wrote, then the line `reviewer: the program starts here; what follows is its own output`, then your program's own output. The next run of the same pull request overwrites all three files.

### When the command does not run

If there is no file of that name on your PATH to start, Settings says **No folder on your PATH holds a program named review-in-herdr, so Review's run would fail. Check the name, and that it is on the PATH your terminal uses.**, and the line under the queue's heading warns too. Review runs the line anyway, because you may have installed the program since the last check. If the program is still missing, the line under the pull request says **There was no program named review-in-herdr to start. Settings ▸ Pull requests says what Reviewer finds.** For a full path, Settings says there's no file at that path.

If the name is only an alias in your shell, Settings says **review-in-herdr is an alias in your shell, and no folder on your PATH holds a program of that name. Review starts only programs, never an alias, so its run would fail. Put what the alias does in a script and name the script here.** If it is only a shell function, or one of the shell's own commands such as `export`, Settings says **export is part of your shell, a function or a command built into it, and no folder on your PATH holds a program of that name.**, and to put what it does in a script. Some of the shell's own commands, such as `cd` and `echo`, are also files on macOS, in `/usr/bin` or `/bin`; then Settings names that file as the one Review will start, and says a terminal would run the shell's own instead. Your shell expands an alias or calls a function only in a line it reads, and Reviewer hands it no line to read.

If the file of that name can't run, Settings says which file and why: it is a folder, it isn't executable (run `chmod +x` on it), or it is a script whose first line, the `#!` line, names a program that isn't there. `env` passes over such a file and looks further along your PATH, and so does the check.

If your PATH holds a folder that is not a full path, such as `.` or an empty entry (two colons in a row, or one at either end), Review does not run the command at all. It copies the prompt, and Settings says **Your PATH holds ".", a folder that isn't a full path.** and why: your command starts in the pull request's folder, where such an entry would find the author's files before your own programs. Take the entry out of your PATH in your shell's startup files, then press **Check again**. The cost is that while your PATH holds such an entry, Review only copies the prompt.

Your startup files run again when Review starts the command, this time in the pull request's worktree. If they put a folder inside the worktree on your PATH, such as `$PWD/bin`, Reviewer starts nothing, and the line under the pull request names the folder: **review-in-herdr didn't start: your PATH held "/Users/you/Library/Application Support/Reviewer/worktrees/acme/api-91/bin", a folder inside the pull request's worktree, where it would find the author's files.** Take it out of your PATH, or add it only outside Reviewer's worktrees.

The usual cause is a PATH that your login shell never sets. Reviewer starts your login shell with `-ilc`, as a login shell and an interactive one, and the shell reads these startup files:

- zsh reads `~/.zshenv`, `~/.zprofile`, `~/.zshrc` and `~/.zlogin`.
- bash reads `~/.bash_profile`, or `~/.bash_login` or `~/.profile` when there is none. It does not read `~/.bashrc`. If your PATH is set only in `~/.bashrc`, source `~/.bashrc` from `~/.bash_profile`.

The command does not get Reviewer's own environment. It starts from your account's basics, the system PATH (`/usr/bin:/bin:/usr/sbin:/sbin`) and the values above, and your startup files add the rest. After you fix the PATH, press **Check again** in Settings.

In these cases Review does not run the command. It copies the prompt, as it does without a command, and the line under the pull request says why, with **Copy again**:

- You removed the command after you pressed Review.
- The pull request's worktree is gone.
- Reviewer couldn't write the prompt file.
- The pull request's last run, started from another place, is still running.
- The last check found a folder in your PATH that is not a full path.

Reviewer writes the clipboard only while the screen or dialog where you pressed Review is still open. If you left it, the line says the prompt is ready and offers **Copy**.

If a version of Reviewer before this one saved a line that this one no longer takes, such as one with `&&` or `$HOME`, Reviewer keeps the line but does not run it, and Review copies the prompt. Settings shows the line in the field with a warning and what to change, and the line under the queue's heading says so. Change the line and save it again, or remove it.

Two things turn commands off. Review then copies the prompt, and the command's row in Settings says why. With a command saved, the line under the queue's heading says it too.

- Reviewer was started with a debugging, logging or proxy switch, such as `--remote-debugging-port`. Settings says **Commands are off for this run of Reviewer, so Review copies the prompt.** **Settings ▸ GitHub** names the switch. Quit Reviewer and open it the usual way.
- Your login shell is csh or tcsh. Reviewer runs commands in zsh, bash, fish, or a POSIX shell such as sh or ksh.

### What keeps a pull request's text out of your shell

A pull request's title, branch names and author are written by other people. Reviewer passes each value to your program as an argument, and your shell never reads an argument as a command, so no value can run, split into several arguments, or match file names. Reviewer starts your login shell with a fixed script that runs the program and arguments it is given, and your line is never shell text.

That is also why Settings refuses a line with anything a shell would read differently, such as `&&`, `|`, `>`, `$`, a backslash, `*`, `~` in the middle of a word, braces that are not a value, an `=` that starts an argument, or a second `=` in one argument outside quotes (write `--set="a=b"`, not `--set=a=b`). Each refusal says what to type instead, usually quotes around the character, a full path, or a script. A line Reviewer takes hands your program the same arguments a terminal would. A test holds that for a generated family of thousands of lines, built from every printable ASCII character, the space, the tab and a few other characters in each place a word has, and from a seeded random mix of text, quotes, values, `~` and `=`. For each line Reviewer takes whose program is the test's recorder, which prints the arguments it gets, the test checks that zsh (as it comes, and with `rc_quotes` and `magic_equal_subst` set), bash, sh, dash and ksh hand the recorder the same arguments Reviewer does.

One limit remains, and it is your program's. If it runs its arguments as commands, a value in those arguments runs too. `sh -c "echo {title}"` hands `sh` a command with the title inside, and `sh` runs it. A tmux command string, `eval` and `osascript -e` do the same. The preview shows the value inside that argument's box, so you can see it. Pass values as arguments of their own, and quote them where your script uses them, as in `"$3"`.

The command starts in the pull request's worktree, which holds someone else's code, in an interactive login shell. That is the same as opening a terminal and changing to that folder: zsh reads `.zshenv`, `.zprofile`, `.zshrc` and `.zlogin`, and bash reads `.bash_profile`, and they run inside the worktree. If one of them runs something that acts on the folder it starts in, it acts on the pull request's files.

The prompt is your template from Settings, filled in by Reviewer. With a command, it reaches your agent without passing through your hands, so you no longer see it before your agent does. It names the pull request's history file, which quotes other people's comments.

Reviewer keeps a line only after you confirm it in its own macOS dialog, which nothing in Reviewer's window can answer. When Reviewer was started with a switch that lets another program drive its window, it refuses to save, check or run a command, because that program could press Review.

## Hear about new review requests

Reviewer can check your pull requests in the background and tell you when one starts needing your review: someone asks for your review, asks again, or pushes new commits after you reviewed. It needs `gh` (see [Connect to GitHub](#connect-to-github)). It is off until you turn it on.

To turn it on, press **Notify me** in the heading of your pull requests on the start page. Reviewer then checks every 10 minutes, and a line under the heading says how it will tell you, with **Change**. You can also choose an interval under **Settings ▸ Pull requests ▸ Check for new review requests**: every 5, 10 or 30 minutes. A line under that choice says how the check stands: how you will be told, when it last checked, or why it is not checking.

How you are told depends on the copy of Reviewer you run:

- A copy signed by its developer shows a macOS notification, without a sound. The first time, macOS asks you to allow them.
- Any other copy, such as one you built yourself, can't show notifications, because macOS doesn't show them from an app that isn't signed by its developer. Instead, Reviewer's Dock icon bounces once.

Either way, the pull request's row on the start page is marked **New** until you open a review or press the row's **Review**. Clicking the notification brings the start page forward and scrolls to the first marked row, without closing any review you have open. While a Reviewer window is in front, it doesn't bounce or show a notification, and the rows are only marked.

The first check after you turn it on, after Reviewer starts, or after `gh` signs in as someone else tells you nothing. It notes what already needs your review, and later checks tell you only about what is new.

A pull request is new when it enters "Needs your review" because someone requests your review, someone requests it again at a commit you already reviewed, or the author pushes commits after your review. More pushes while it stays in "Needs your review" tell you nothing. Until you quit, Reviewer remembers why each pull request entered, and at which commit when the reason names one. If a pull request leaves and comes back for the same reason, you are not told again: for example, it dropped off the list's first 50 pull requests and came back, or you deleted a review you had started here. If it comes back for another reason or at another commit, you are told. When GitHub shows it waiting on the author, or no longer asking for your review, Reviewer forgets the reason, so the next request tells you. A pull request you saw arrive on the start page is not news at the next check.

The check asks GitHub nothing new. It reads the same list the start page shows, through `gh`, once per interval and once after a wake. If the start page read that list in the last minute, the check reuses that answer.

Reviewer doesn't check:

- While your Mac is asleep or its screen is locked. It checks once, 10 seconds after the Mac wakes and the screen is unlocked.
- While `gh` isn't connected. Settings says so and links to **Settings ▸ GitHub**.
- When Reviewer was started with a debugging, logging or proxy switch. Settings says **Checks are off for this run of Reviewer.**
- After you quit Reviewer. Closing its window doesn't stop the check.

To turn it off, choose **Off** for **Check for new review requests** in Settings, or press **Reset** on that row.

## Connect to GitHub

If you have GitHub's [`gh`](https://cli.github.com) 2.81 or later, installed and signed in, Reviewer uses it and you set up nothing. You get:

- Private pull requests, wherever your account can see them.
- Your pull requests on the start page, from private repositories too, with no username to type.
- Posting pending comments without a token.
- The pull request's checks, reviewers and open conversations on the review's Summary page.

Reviewer runs `gh` to make GitHub requests as you. It never reads or keeps `gh`'s token, and it never submits a review. To turn this off, or to point Reviewer at a different `gh`, open **Settings ▸ GitHub**.

Without `gh`, Reviewer reads public pull requests without signing in. Add your GitHub username in Settings to list your review requests from public repositories. To post, or to see what is happening on a pull request, paste a fine-grained token (Pull requests: read and write, on the repositories you choose) under **Use a token instead** in **Settings ▸ GitHub**. The token stays in memory until you quit, because the app is unsigned. `rvw` never talks to GitHub and never sees a token.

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

If you edit `cli/` while `bun run dev` is running, run `bun run build:cli` again. To return the app to a first launch, quit it and run `bun run reset`. `CLAUDE.md` describes how the code is organized.

## License

MIT. See [LICENSE](./LICENSE).

Claude wrote every line of this repository. No human has read the code.
