import * as z from "zod";

export const CliStatus = z.object({
  supported: z.boolean(),
  installed: z.boolean(),
  path: z.string(),
  shadowedBy: z.string().nullable(),
});
export type CliStatus = z.infer<typeof CliStatus>;

export const CliInstallProblem = z.enum(["missingBundle", "writeFailed"]);
export type CliInstallProblem = z.infer<typeof CliInstallProblem>;

export const CliInstallResult = z.object({
  status: CliStatus,
  problem: CliInstallProblem.nullable(),
});
export type CliInstallResult = z.infer<typeof CliInstallResult>;
