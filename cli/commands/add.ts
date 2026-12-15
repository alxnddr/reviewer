import { buildRouteMap } from "@stricli/core";
import type { LocalContext } from "../context";
import { findingCommand } from "./add-finding";
import { layerCommand } from "./add-layer";
import { overviewCommand } from "./add-overview";
import { siblingCommand } from "./add-sibling";

export const addRoutes = buildRouteMap<
  "finding" | "evidence" | "postable" | "layer" | "overview",
  LocalContext
>({
  routes: {
    finding: findingCommand,
    evidence: siblingCommand("evidence"),
    postable: siblingCommand("postable"),
    layer: layerCommand,
    overview: overviewCommand,
  },
  docs: {
    brief:
      "Write one file of the draft, checked first: a finding, its evidence or postable, a layer, the overview",
    fullDescription: [
      "Each verb writes one file in the draft at .rvw/review/ after reading it back through the",
      "folder's own reader and placing what it says against the diff the draft pins. A refusal",
      "(exit 1) prints each problem where it would sit, with the nearest place that would place,",
      "and writes nothing. Texts come on stdin, one per call.",
    ].join("\n"),
  },
});
