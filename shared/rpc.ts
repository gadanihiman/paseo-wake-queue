import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const queuedSessionSchema = z.object({
  agentId: z.string(),
  title: z.string(),
  provider: z.string(),
  status: z.enum(["waiting", "manual", "held", "compacting", "running"]),
  resetAt: z.number().nullable(),
  contextTokens: z.number().nullable(),
  willCompact: z.boolean(),
});
export type QueuedSession = z.infer<typeof queuedSessionSchema>;

const target = z.object({ agentId: z.string() });
const done = z.object({ message: z.string().nullable() });

export const listRpc = defineRpc({
  name: "queue.list",
  input: z.object({}),
  output: z.object({ sessions: z.array(queuedSessionSchema) }),
});
export const wakeRpc = defineRpc({ name: "queue.wake", input: target, output: done });
export const skipRpc = defineRpc({ name: "queue.skip", input: target, output: done });
export const moveRpc = defineRpc({
  name: "queue.move",
  input: target.extend({ step: z.union([z.literal(-1), z.literal(1)]) }),
  output: done,
});
