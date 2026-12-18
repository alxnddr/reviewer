# Reviewer

Reviewer is a macOS app for reading the code review your agent wrote. The agent writes its findings with `rvw`, a CLI that checks every comment against the real diff, and Reviewer opens them as a walkthrough of the change instead of a wall of text in a terminal.

![The Summary of a review of a ky pull request: the verdict, findings grouped by severity and the pull request's checks](assets/summary.png)

The Summary: the pull request, the agent's verdict and the one reason for it, and every finding by severity.

![The diff of the same review, inside its third layer, with an important finding open under the lines it is about and the comments list on the right](assets/diff.png)

The diff, cut into layers you read in order, with each finding on the lines it is about.

## What you get

- A Summary that tells you what the change does, whether it lands, and what is wrong with it, before you open a file.
- A Guide that explains how the change works, with the lines it talks about, diagrams, and links into the diff.
- The diff split into layers the agent ordered: the contract before its callers, the fix before its tests.
- Findings anchored to exact lines. `rvw` refuses a comment that does not land on the diff, so none points at the wrong code.
- A mark for each finding (addressed, skipped, disagree), and for a pull request, comments you post to GitHub as a pending review and submit with **Submit review** in the title bar.
- Your pull requests on the start page, checks and reviewers on the Summary, an optional background check for new review requests, and stacked pull requests shown as "PR n of m".

Your agent, your prompt and your review skill stay as they are. A review is a folder of markdown files on your disk, with no account and no server.

## How it works

Ask for the review the way you already do, and add where the findings go:

```
/code-review this branch against main, then present the findings using the rvw CLI.
```

`rvw` ships with a skill that teaches the agent the review format, so none of it goes in your prompt. The agent writes the overview, the findings and the layers with `rvw add`, checks them with `rvw check`, and publishes with `rvw emit`, which seals the review into `~/.rvw/reviews/` and opens it in Reviewer. Any agent that can run a shell command works.

To review someone else's pull request, choose **File ▸ Review Pull Request…** (⇧⌘P). Reviewer fetches it into its own worktree, leaves your checkout alone, and copies a prompt for your agent, or starts your agent with a command you set in **Settings**. GitHub is reached only through your own [`gh`](https://cli.github.com), and `rvw` never talks to the network.

## Install

Download the `.dmg` from the [latest release](../../releases/latest). The build is unsigned, so macOS blocks the first launch. Allow it under **System Settings ▸ Privacy & Security ▸ Open Anyway**, or run:

```bash
xattr -dr com.apple.quarantine /Applications/Reviewer.app
```

The app then offers to install the `rvw` command.

There is no Linux app, but `rvw` runs anywhere with Node 20 or later, so you can write reviews on Linux and open them on a Mac:

```bash
curl -fsSL https://raw.githubusercontent.com/alxnddr/reviewer/main/scripts/install-cli.sh | sh
```

It installs `rvw` to `~/.local/bin`, and takes `--version 0.6.0` or `--uninstall`. Pass `--no-open` to `rvw emit` on Linux.

## Develop

`bun install`, then `bun run dev` for the app with hot reload, and `bun run check` and `bun run test` before you are done. `CLAUDE.md` holds the rules for editing the code.

## License

MIT. See [LICENSE](./LICENSE).

Claude wrote every line of this repository. No human has read the code.
