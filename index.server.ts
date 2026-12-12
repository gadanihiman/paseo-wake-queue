import type { PluginServerContext, PluginHookContext } from "@getpaseo/plugin/server";
import { createHost } from "./server/host.ts";
import { createRunner } from "./server/runner.ts";
import { createStore } from "./server/store.ts";
import { listRpc, moveRpc, skipRpc, wakeRpc } from "./shared/rpc.ts";
import { wakeSettings } from "./shared/settings.ts";

const TICK_MS = 30_000;

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(wakeSettings);
  const runner = createRunner({
    store: createStore(),
    async settings() {
      const state = await settings.read();
      if (state.status !== "ready") {
        console.error("settings unreadable; automatic resumes are paused", state.error);
        return null;
      }
      const { gapMinutes, ...values } = state.values;
      return { ...values, gapMs: gapMinutes * 60_000 };
    },
  });
  const report = (error: unknown) => console.error("wake-queue failed", String(error));
  const recovered = runner.recover().catch(report);

  // Paseo hands out its API only inside hooks and RPC calls, so the timer uses the latest one.
  let paseo: PluginHookContext["paseo"] | null = null;
  const host = (api: PluginHookContext["paseo"]) => createHost((paseo = api), server.notifications);
  const timer = setInterval(() => {
    if (paseo) void recovered.then(() => runner.tick(host(paseo!))).catch(report);
  }, TICK_MS);

  const unhook = [
    server.addHook("agent.turn.before", async (_event, context) => {
      paseo = context.paseo;
    }),
    server.addHook("agent.turn.after", async (event, context) => {
      await recovered;
      await runner.onTurnEnded(host(context.paseo), event.agent.id, event.turnId, event.outcome);
    }),
    server.addHook("agent.archive.after", async (event, context) => {
      paseo = context.paseo;
      await runner.forget(event.agent.id);
    }),
  ];

  server.handle(listRpc, async (_input, context) => {
    paseo = context.paseo;
    return { sessions: await runner.list() };
  });
  server.handle(wakeRpc, async ({ agentId }, context) => ({
    message: await runner.wakeNow(host(context.paseo), agentId),
  }));
  server.handle(skipRpc, async ({ agentId }) => {
    await runner.forget(agentId);
    return { message: null };
  });
  server.handle(moveRpc, async ({ agentId, step }) => {
    await runner.move(agentId, step);
    return { message: null };
  });

  return () => {
    clearInterval(timer);
    for (const stop of unhook) stop();
  };
}
