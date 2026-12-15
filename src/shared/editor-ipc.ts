import * as z from "zod";
import { SessionId } from "./session";

export const EditorOpenRequest = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("file"),
    sessionId: SessionId,
    path: z.string().min(1),
    line: z.int().positive().optional(),
  }),
  z.object({
    kind: z.literal("repo"),
    sessionId: SessionId,
  }),
]);
export type EditorOpenRequest = z.infer<typeof EditorOpenRequest>;

export const EditorOpenFailure = z.discriminatedUnion("code", [
  z.object({ code: z.literal("noSession") }),
  z.object({ code: z.literal("notLive") }),
  z.object({ code: z.literal("noEditor") }),
  z.object({ code: z.literal("outsideRepo") }),
  z.object({ code: z.literal("missing") }),
]);
export type EditorOpenFailure = z.infer<typeof EditorOpenFailure>;

export const EditorOpenResponse = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), failure: EditorOpenFailure }),
]);
export type EditorOpenResponse = z.infer<typeof EditorOpenResponse>;
