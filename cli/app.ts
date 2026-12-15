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
    fullDescription:
      "Portable CLI a coding agent uses to hand a review it has already written to the Reviewer app.",
  },
});

export function buildRvwApplication(routeMap: RouteMap<LocalContext>): Application<LocalContext> {
  return buildApplication(routeMap, {
    name: "rvw",
    // Stricli reports a throwing command as positive 1, which would read as "problems"; a throw is cannot-run.
    determineExitCode: () => EXIT_CANNOT_RUN,
    scanner: { caseStyle: "allow-kebab-for-camel" },
    // No getLatestVersion: it would reach the network on every run.
    versionInfo: { currentVersion: versionLine() },
  });
}

export const app = buildRvwApplication(routes);
