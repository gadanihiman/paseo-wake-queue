// Connects the queue's rules to Paseo: records stops, wakes sessions and reads how they went.
import { detectLimit } from "./limit.ts";
import * as queue from "./queue.ts";
import type { Store } from "./store.ts";

/** The part of an agent the queue needs, read fresh from the daemon. */
export interface AgentSnapshot {
  title: string;
  provider: string;
  parentAgentId: string | null;
  status: string;
  archived: boolean;
  /** A helper, or a run started by a Paseo schedule, which starts fresh on its own. */
  ignored: boolean;
  pendingPermissions: number;
  userMessageAt: string | null;
  contextTokens: number | null;
  canCompact: boolean;
}

export interface Host {
  read(agentId: string): Promise<AgentSnapshot | null>;
  send(agentId: string, text: string): Promise<void>;
  /** Whether the agent's latest turn contains a completed compaction. */
  compacted(agentId: string, turnId: string | null): Promise<boolean>;
  /** What a finished turn left behind: texts that may be a limit notice, and whether it did real work. */
  turn(agentId: string, turnId: string | null): Promise<TurnReading>;
  notify(title: string, body: string, agentId?: string): Promise<void>;
}

export interface TurnReading {
  notices: string[];
  worked: boolean;
}

export interface Settings extends queue.Options {
  enabled: boolean;
  prompt: string;
}

export type Outcome = { kind: "completed" } | { kind: "failed"; error: { message: string } } | { kind: "canceled" };

export interface RunnerDeps {
  store: Store;
  settings(): Promise<Settings | null>;
  now?: () => number;
  log?: (message: string) => void;
}

const MAX_REMEMBERED_CONTEXTS = 500;

type Effect = (host: Host) => Promise<void>;

const clock = (at: number) => `${new Date(at).toISOString().slice(11, 16)} UTC`;

export function createRunner({ store, settings, now = Date.now, log = console.log }: RunnerDeps) {
  async function onTurnEnded(host: Host, agentId: string, turnId: string | null, outcome: Outcome): Promise<void> {
    const agent = await host.read(agentId);
    const status = await store.update((state) => state.entries[agentId]?.status);
    const compacted = status === "compacting" && outcome.kind === "completed" && (await host.compacted(agentId, turnId));
    // A turn can finish normally while the session is still stopped: a subagent's notification
    // arrives after the limit, or the notice is the closing message. Only a queued session is read.
    const reading =
      status && status !== "compacting" && outcome.kind === "completed" ? await host.turn(agentId, turnId) : null;
    const limit =
      outcome.kind === "failed"
        ? detectLimit(outcome.error.message, now())
        : (reading?.notices.map((text) => detectLimit(text, now())).find((stop) => stop !== null) ?? null);
    const options = await settings();
    // Effects run after the state is saved, never inside the update.
    const effect = await store.update((state): Effect | void => {
      if (agent?.contextTokens && outcome.kind === "completed") remember(state, agentId, agent.contextTokens);
      if (!agent || agent.archived || agent.ignored) return queue.remove(state, agentId);
      if (limit) {
        if (!options?.enabled) return queue.remove(state, agentId);
        return recordStop(state, agentId, agent, limit.resetAt);
      }
      const entry = state.entries[agentId];
      if (!entry) return;
      if (entry.status === "compacting") {
        if (!compacted) {
          queue.hold(state, agentId);
          return () => host.notify("Compaction failed", `${agent.title} was not resumed. Wake it from Wake Queue.`, agentId);
        }
        if (queue.finishCompaction(state, agentId, agent.userMessageAt) === "wait" || !options?.enabled) return;
        queue.claim(state, { entry, kind: "continue" }, now());
        log(`continue ${agentId} after compaction`);
        return () => send(host, entry.agentId, entry.title, options.prompt);
      }
      // A turn that did real work means the session moved on. One that did none left it stopped.
      if (entry.status !== "running" && reading && !reading.worked) {
        log(`kept ${agentId}: the ${outcome.kind} turn did no work`);
        return;
      }
      const { group, status } = entry;
      queue.remove(state, agentId);
      log(`removed ${agentId} after a ${outcome.kind} turn`);
      if (status === "running" && !Object.values(state.entries).some((other) => other.group === group)) {
        return () => host.notify("Wake Queue finished", "Every queued session has been resumed.");
      }
    });
    await effect?.(host);
  }

  function recordStop(state: queue.State, agentId: string, agent: AgentSnapshot, resetAt: number | null): Effect | void {
    const known = Object.values(state.entries).map((entry) => entry.group);
    const added = queue.addStop(state, { agentId, ...agent }, resetAt, now());
    if (added === "gave-up") {
      log(`gave up on ${agentId} after ${queue.MAX_ATTEMPTS} limit stops`);
      return (host) =>
        host.notify("Wake Queue gave up", `${agent.title} hit the limit ${queue.MAX_ATTEMPTS} times.`, agentId);
    }
    log(`queued ${agentId} (${added.status}) group ${added.group}`);
    if (known.includes(added.group)) return;
    const body =
      added.resetAt === null
        ? `${agent.title} stopped. No reset time was given, so wake it from Wake Queue.`
        : `Wake Queue will resume stopped sessions one by one after ${clock(added.resetAt)}.`;
    return (host) => host.notify("Usage limit reached", body);
  }

  function remember(state: queue.State, agentId: string, tokens: number): void {
    delete state.contextByAgent[agentId];
    state.contextByAgent[agentId] = tokens;
    for (const old of Object.keys(state.contextByAgent).slice(0, -MAX_REMEMBERED_CONTEXTS)) {
      delete state.contextByAgent[old];
    }
  }

  async function send(host: Host, agentId: string, title: string, text: string): Promise<void> {
    try {
      await host.send(agentId, text);
    } catch (error) {
      log(`could not send to ${agentId}: ${String(error)}`);
      await store.update((state) => queue.hold(state, agentId));
      await host.notify("Wake Queue could not resume a session", title, agentId);
    }
  }

  /** Why this session must not be written to, or null when it is safe. */
  function blocker(agent: AgentSnapshot | null, entry: queue.Entry): string | null {
    if (!agent || agent.archived) return "archived or deleted";
    if (agent.status === "running" || agent.status === "initializing") return "already working";
    if (agent.pendingPermissions > 0) return "waiting for your answer";
    // A held session is only sent to on your click, and its last message may be our own /compact.
    if (entry.status !== "held" && agent.userMessageAt !== entry.seenUserMessageAt) return "a newer message arrived";
    return null;
  }

  /** Checks the session, saves the claim, then sends. Returns why nothing was sent, if so. */
  async function wake(
    host: Host,
    agentId: string,
    options: Settings,
    pick: (state: queue.State) => queue.Action | string,
  ): Promise<string | null> {
    const agent = await host.read(agentId);
    const claimed = await store.update((state) => {
      const action = pick(state);
      if (typeof action === "string") return action;
      const reason = blocker(agent, action.entry);
      if (reason) {
        queue.remove(state, agentId);
        log(`skipped ${agentId}: ${reason}`);
        return `Removed: ${reason}`;
      }
      queue.claim(state, action, now());
      log(`${action.kind} ${agentId}`);
      return { kind: action.kind, title: action.entry.title };
    });
    if (typeof claimed === "string") return claimed;
    await send(host, agentId, claimed.title, claimed.kind === "compact" ? "/compact" : options.prompt);
    return null;
  }

  async function tick(host: Host): Promise<void> {
    const options = await settings();
    if (!options?.enabled) return;
    const due = await store.update((state) => queue.dueActions(state, options, now()).map((a) => a.entry.agentId));
    for (const agentId of due) {
      const pick = (state: queue.State) =>
        queue.dueActions(state, options, now()).find((a) => a.entry.agentId === agentId) ?? "not due";
      // One unreadable session must not stall the other accounts.
      await wake(host, agentId, options, pick).catch((error) => log(`could not wake ${agentId}: ${String(error)}`));
    }
  }

  async function wakeNow(host: Host, agentId: string): Promise<string | null> {
    const options = await settings();
    if (!options) return "Settings could not be read";
    return wake(host, agentId, options, (state) => {
      const entry = state.entries[agentId];
      if (!entry) return "This session is no longer queued";
      if (entry.status === "running" || entry.status === "compacting") return "This session is already waking";
      const compact = entry.status !== "held" && queue.needsCompaction(entry, options);
      return { entry, kind: compact ? "compact" : "continue" };
    });
  }

  return {
    onTurnEnded,
    tick,
    wakeNow,
    recover: () => store.update(queue.recover),
    forget: (agentId: string) => store.update((state) => queue.remove(state, agentId)),
    /** Moves a waiting session one step earlier or later within its group. */
    async move(agentId: string, step: -1 | 1): Promise<void> {
      const options = await settings();
      if (!options) return;
      await store.update((state) => {
        const entry = state.entries[agentId];
        if (!entry) return;
        const ordered = queue.orderGroup(state, entry.group, options);
        const from = ordered.indexOf(entry);
        const to = from + step;
        if (from < 0 || to < 0 || to >= ordered.length) return;
        [ordered[from], ordered[to]] = [ordered[to], ordered[from]];
        ordered.forEach((item, index) => (item.rank = index));
      });
    },
    async list() {
      const options = await settings();
      return store.update((state) => {
        const fallback = { gapMs: 0, compactAboveTokens: 0 };
        const groups = [...new Set(Object.values(state.entries).map((entry) => entry.group))];
        return groups.flatMap((group) => {
          const ordered = queue.orderGroup(state, group, options ?? fallback);
          const rest = Object.values(state.entries).filter((e) => e.group === group && !ordered.includes(e));
          return [...rest, ...ordered].map((entry) => ({
            agentId: entry.agentId,
            title: entry.title,
            provider: entry.provider,
            status: entry.status,
            resetAt: entry.resetAt,
            contextTokens: entry.contextTokens,
            willCompact: queue.needsCompaction(entry, options ?? fallback),
          }));
        });
      });
    },
  };
}
