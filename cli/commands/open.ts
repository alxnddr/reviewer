import { statSync } from "node:fs";
import { resolve } from "node:path";
import { buildCommand } from "@stricli/core";
import { reviewKindOf } from "../../src/shared/review-kind";
import { errorMessage } from "../../src/shared/errors";
import { git } from "../git";
import { launchReviewer } from "../launch";
import { EXIT_READY, type LocalContext } from "../context";
import { jsonLayout, PRETTY_FLAG, writeCannotRun, writeJson, type JsonFlags } from "../errors";

// `rvw open <review>` — hand a finished review to the installed Reviewer: a `.reviewer` folder, a
// `.reviewer.zip`, or a legacy `.reviewer.json`. `rvw
// emit` already opens what it writes, so this is the verb for everything else: re-opening an
// artifact from `~/.rvw/reviews`, one that arrived from elsewhere, or one whose launch failed
// the first time. The app owns every arrival path already (cold-start argv, `second-instance`,
// `open-file`); this verb is only the launch.
//
// It deliberately does *not* re-validate the artifact's contents — that is `rvw check`'s job
// and the app's own import guard's, and duplicating the parse here would be a drifting third
// authority. So `open` only proves the path *is a review that exists* (its name, then that the
// disk agrees — a folder for `.reviewer`, a file for the other two — the order the app's guard
// checks in) before launching. Its exit
// codes are therefore only 0 and 2: it either launches (0) or could not (2 — wrong path, app
// not installed, unsupported platform), never "runs and finds review problems".
//
// `--repo` says where the artifact's repository is checked out on *this* machine, for an artifact
// written somewhere its `repo` path means nothing — a box, a CI runner. It is proven to be a git
// work tree before the launch (the one thing `open` can check without reading the artifact, and a
// typo is better refused in the terminal that typed it than as a review that quietly stayed
// frozen) and handed over as its toplevel. The app still owns the rest: it re-validates the path,
// checks the refs, and remembers the pairing once the review goes live, so later reviews of the
// same checkout need no flag.

type OpenFlags = JsonFlags & {
  readonly repo?: string;
};

/** What `--json` reports on a successful launch: the absolute path handed to the app. Named
 * like the other verbs' wire shapes so an agent parses one declared contract. There is no
 * failure arm here — a failed open is a shell-cannot-run (exit 2), reported under `--json` as
 * the shared `{ok:false,error:{code,message}}` envelope, never as a "ran, found problems"
 * document. */
type OpenReport = {
  readonly ok: true;
  readonly path: string;
  /** The checkout handed over with it, as its work-tree toplevel — null without `--repo`. */
  readonly repo: string | null;
};

export const openCommand = buildCommand<OpenFlags, [string], LocalContext>({
  docs: {
    brief:
      "Open a finished review (.reviewer, .reviewer.zip, .reviewer.json) in the installed Reviewer",
    fullDescription: [
      "Hands the review to the installed Reviewer, which imports it and reveals it — the",
      "authoring loop's final step, so an emitted review opens without a manual File → Open. The",
      "path must be a .reviewer folder, or a .reviewer.zip or .reviewer.json file; the app is the authority on the",
      "contents, so `open` validates the path but not the review (run `rvw check` for that). The",
      "app is launched by bundle id, so it is found wherever installed and the same running app is",
      "reused if one is open. Exit 0 once the app has been asked to open it; exit 2 when the path",
      "is not a readable review, the app is not installed, or this platform has no Reviewer",
      "build. macOS today.",
      "",
      "--repo names where the artifact's repository is checked out on this machine, when that is",
      "not the path the artifact records (a review written on another machine). It must be a git",
      "work tree (exit 2 otherwise); Reviewer remembers it once the review opens live.",
    ].join("\n"),
    customUsage: [
      "change.reviewer",
      "change.reviewer.zip --json",
      "change.reviewer.json --repo ~/src/app",
    ],
  },
  parameters: {
    flags: {
      json: {
        kind: "boolean",
        brief: "On success, emit the launched artifact path as JSON on stdout",
        optional: true,
      },
      pretty: PRETTY_FLAG,
      repo: {
        kind: "parsed",
        placeholder: "path",
        parse: String,
        brief: "Where the artifact's repository is checked out here, if not at the path it records",
        optional: true,
      },
    },
    positional: {
      kind: "tuple",
      parameters: [
        {
          brief: "The review to open: a .reviewer folder, a .reviewer.zip or a .reviewer.json",
          parse: String,
          placeholder: "artifact",
        },
      ],
    },
  },
  func(this: LocalContext, flags: OpenFlags, artifact: string): void {
    const layout = jsonLayout(flags);
    // Extension first, before touching disk — the same order the app's import guard checks:
    // a path that is not a review is refused without a stat, and the message names the rule.
    const kind = reviewKindOf(artifact);
    if (kind === null) {
      writeCannotRun(this, layout, {
        code: "badArtifactPath",
        message: `${artifact} is not a review — the path must end .reviewer, .reviewer.zip or .reviewer.json`,
      });
      return;
    }

    // Absolute, and against the caller's cwd — the same directory their shell resolved the
    // argument they typed against — because the launcher requires it: an `open` launch does not
    // control the working directory a relative path would otherwise resolve against.
    const path = resolve(this.cwd, artifact);
    let stats;
    try {
      stats = statSync(path);
    } catch (error) {
      writeCannotRun(this, layout, {
        code: "badArtifactPath",
        message: `cannot open ${path}: ${errorMessage(error)}`,
      });
      return;
    }
    if (kind === "folder" ? !stats.isDirectory() : !stats.isFile()) {
      writeCannotRun(this, layout, {
        code: "badArtifactPath",
        message: `cannot open ${path}: ${kind === "folder" ? "not a folder" : "not a file"}`,
      });
      return;
    }

    let repo: string | null = null;
    if (flags.repo !== undefined) {
      const toplevel = git(this.env, resolve(this.cwd, flags.repo), {
        subcommand: "rev-parse",
        args: ["--show-toplevel"],
      });
      if (!toplevel.ok) {
        writeCannotRun(this, layout, {
          code: "gitFailed",
          message: `--repo ${flags.repo} is not a git work tree: ${toplevel.message}`,
        });
        return;
      }
      repo = toplevel.stdout.trim();
    }

    const launched = launchReviewer(this.platform, path, repo);
    if (!launched.ok) {
      writeCannotRun(this, layout, { code: "notInstalled", message: launched.message });
      return;
    }

    if (layout === null) {
      const against = repo === null ? "" : ` against ${repo}`;
      this.process.stdout.write(`opening ${path} in Reviewer${against}\n`);
    } else {
      const report: OpenReport = { ok: true, path, repo };
      writeJson(this, report, layout);
    }
    this.process.exitCode = EXIT_READY;
  },
});
