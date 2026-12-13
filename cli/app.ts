import { buildApplication, buildRouteMap, type Application, type RouteMap } from "@stricli/core";
import { EXIT_CANNOT_RUN, type LocalContext } from "./context";
import { emitCommand } from "./commands/emit";
import { checkCommand } from "./commands/check";
import { diffCommand } from "./commands/diff";
import { openCommand } from "./commands/open";
import { schemaCommand } from "./commands/schema";
import { componentsCommand } from "./commands/components";
import { skillsCommand } from "./commands/skills";
import { initCommand } from "./commands/init";
import { unpackCommand } from "./commands/unpack";
import { packCommand } from "./commands/pack";
import { briefCommand } from "./commands/brief";
import { carryCommand } from "./commands/carry";
import { showCommand } from "./commands/show";
import { addRoutes } from "./commands/add";
import { versionLine } from "./version";

// The `rvw` application: one route map over the review verbs, all live. The surface is
// ordered the way it is used — `init` starts a draft folder, `check` and `diff` support writing
// it, `emit` presents the review, `open` re-opens it, `unpack` and `pack` move a review between
// its forms, `schema`, `components` and `skills` say what the shapes, the tags the prose may
// carry, and the instructions are.
//
// `init`, `unpack` and `pack` came with the folder form, and none folds into another: `init` is
// the one verb that writes in the checkout, `unpack` turns any form into files (a legacy JSON into
// a folder, a review into a draft to edit again), `pack` turns a folder into the one file a reader
// is sent. Each is an errand an agent names in one word; folding `pack` into `emit` would have made
// an edited folder something emit has to judge without a draft to gate.
//
// `show`, `brief` and `carry` are the reading verbs, for an agent addressing a review's findings
// and reviewing the change again: `show` lists the findings by id, `brief` hands one to a fixer
// as the prompt the app's Copy as Prompt writes, `carry` maps an earlier review's findings onto
// the current head. None folds into `check`, which judges a review; these only read one.
//
// `add` is a route map of four (`rvw add finding | evidence | postable | layer`): it writes one
// file of a draft, checked first, so it belongs with none of the verbs that read a whole review,
// and its second word names which file, the way the folder names its files by kind.
//
// `components` is the one verb added since the fold below, and it overlaps none: `schema` is
// the artifact's JSON shape, which cannot say what is legal *inside* a prose string, and the
// skill is instructions an agent reads once, where a catalog that grows with the app would go
// stale.
//
// Before the folder there were seven rather than nine, because three of the old verbs were the same work under other names:
// `validate` was `check` without its second half, `coverage` was `check --coverage` plus a
// second copy of `emit`'s capture path, and `anchors` existed so an agent could hand-author
// against a diff `rvw diff` now simply prints. Every verb an agent has to choose between is a
// chance to choose wrong, so overlapping ones were folded rather than kept as aliases.
//
// Stricli supplies routing, `--help`, and argument scanning for the whole surface, so every
// command declares flags and positionals one way and shares one help/usage system. This module
// is pure data (no process, no I/O) — the entrypoint binds it to the real process, and tests
// bind it to capturing streams.

const routes = buildRouteMap<
  | "add"
  | "init"
  | "check"
  | "diff"
  | "emit"
  | "open"
  | "unpack"
  | "pack"
  | "brief"
  | "carry"
  | "show"
  | "schema"
  | "components"
  | "skills",
  LocalContext
>({
  routes: {
    add: addRoutes,
    init: initCommand,
    check: checkCommand,
    diff: diffCommand,
    emit: emitCommand,
    open: openCommand,
    unpack: unpackCommand,
    pack: packCommand,
    brief: briefCommand,
    carry: carryCommand,
    show: showCommand,
    schema: schemaCommand,
    components: componentsCommand,
    skills: skillsCommand,
  },
  docs: {
    brief: "rvw — present a review in Reviewer",
    // The pointer an agent needs first is printed *above* this block by the entrypoint, not
    // in it (see agent-header.ts): Stricli puts the usage listing before the description, so
    // anything stated here is already the seventh line of the answer.
    fullDescription:
      "Portable CLI a coding agent uses to hand a review it has already written to the Reviewer app.",
  },
});

/** Wrap a route map in the `rvw` application config. `determineExitCode` is the load-
 * bearing part: Stricli reports a command body that *throws* as its own positive
 * `CommandRunError` (1), which our contract would misread as "ran, found problems" —
 * so every command-thrown exception is mapped to 2 (the shell could not run). A command
 * that means "problems" returns normally after setting exit code 1; it never throws.
 * Exposed so the tests exercise this exact policy against a throwing command. */
export function buildRvwApplication(routeMap: RouteMap<LocalContext>): Application<LocalContext> {
  return buildApplication(routeMap, {
    name: "rvw",
    determineExitCode: () => EXIT_CANNOT_RUN,
    // Multi-word flags are declared camelCase but typed kebab on the wire (`--require-complete`,
    // not `--requireComplete`) — the convention every command's flags follow.
    scanner: { caseStyle: "allow-kebab-for-camel" },
    // `--version`/`-v`, registered by Stricli for free. Only `currentVersion` is supplied:
    // `getLatestVersion` is the optional half that would reach the network on every run, and a
    // tool an agent shells out to has no business doing that. What the line says is version.ts's.
    versionInfo: { currentVersion: versionLine() },
  });
}

export const app = buildRvwApplication(routes);
