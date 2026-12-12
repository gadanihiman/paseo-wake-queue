// The real Host: the Paseo SDK behind the runner's small interface.
import type { PaseoApi } from "@getpaseo/client";
import type { PluginNotifications } from "@getpaseo/plugin/server";
import type { Host } from "./runner.ts";

async function runsClaude(paseo: PaseoApi, provider: string): Promise<boolean> {
  const { config } = await paseo.config.get();
  const providers = config.providers as Record<string, { extends?: string } | undefined>;
  const seen = new Set<string>();
  let id = provider;
  while (!seen.has(id)) {
    seen.add(id);
    const parent = providers[id]?.extends;
    if (!parent) break;
    id = parent;
  }
  return id === "claude";
}

export function createHost(paseo: PaseoApi, notifications: PluginNotifications): Host {
  return {
    async read(agentId) {
      const handle = paseo.agents.ref(agentId);
      try {
        await handle.refresh();
      } catch (error) {
        // A deleted agent rejects instead of returning nothing.
        if (/agent not found/i.test(String(error))) return null;
        throw error;
      }
      const agent = handle.current();
      if (!agent) return null;
      const labels = agent.labels ?? {};
      return {
        title: agent.title ?? "Untitled session",
        provider: agent.provider,
        parentAgentId: labels["paseo.parent-agent-id"] ?? null,
        status: agent.status,
        archived: Boolean(agent.archivedAt),
        ignored:
          Boolean((agent as { internal?: boolean }).internal) ||
          Boolean((agent as { background?: boolean }).background) ||
          "paseo.schedule-id" in labels,
        pendingPermissions: agent.pendingPermissions.length,
        userMessageAt: agent.lastUserMessageAt ?? null,
        contextTokens: agent.lastUsage?.contextWindowUsedTokens ?? null,
        canCompact: await runsClaude(paseo, agent.provider),
      };
    },
    async send(agentId, text) {
      // "queue" never interrupts a turn that started in the meantime.
      await paseo.agents.ref(agentId).send(text, { activeTurnBehavior: "queue" });
    },
    async compacted(agentId, turnId) {
      const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
      return page.entries.some(
        (entry) =>
          entry.turnId === turnId &&
          entry.item.type === "compaction" &&
          (entry.item as { status?: string }).status === "completed",
      );
    },
    async turn(agentId, turnId) {
      const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
      type Item = { type: string; text?: string; message?: string; level?: string };
      const items = page.entries.filter((entry) => entry.turnId === turnId).map((entry) => entry.item as unknown as Item);
      const notices = items.flatMap((item) =>
        (item.type === "error" || (item.type === "notification" && item.level !== "info")) && item.message
          ? [item.message]
          : [],
      );
      const closing = items.filter((item) => item.type === "assistant_message" && item.text).at(-1);
      if (closing?.text) notices.push(closing.text);
      return { notices, worked: items.some((item) => item.type === "assistant_message" || item.type === "tool_call") };
    },
    async notify(title, body, agentId) {
      await notifications
        .send({
          title,
          body,
          key: `${title}:${agentId ?? "queue"}`,
          open: agentId ? { type: "agent", agentId } : { type: "screen", screenId: "queue" },
        })
        .catch((error: unknown) => console.error("notification failed", String(error)));
    },
  };
}
