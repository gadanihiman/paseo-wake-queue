import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_PROMPT =
  "The usage limit has reset. Review this conversation and the current state of the workspace, then continue the unfinished work. Do not repeat actions that already happened, such as pushes, deployments or messages. If the work is already complete, say so and stop.";

export const wakeSettings = defineSettings({
  id: "wake-queue",
  scope: "host",
  version: 1,
  schema: z.object({
    enabled: z.boolean().default(true),
    gapMinutes: z.number().int().min(1).max(240).default(10),
    compactAboveTokens: z.number().int().min(0).default(200_000),
    prompt: z.string().min(1).default(DEFAULT_PROMPT),
  }),
});
