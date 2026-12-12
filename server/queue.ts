// The queue's rules as pure functions over plain state. No timers, files or Paseo calls here.

export const RESET_BUFFER_MS = 2 * 60_000;
export const STUCK_AFTER_MS = 30 * 60_000;
export const MAX_ATTEMPTS = 3;

export type EntryStatus =
  | "waiting" // will be woken
  | "manual" // no reset time known: only "Wake now" sends
  | "held" // compaction failed: only "Wake now" sends
  | "compacting"
  | "running"; // the continue prompt is out

export interface Entry {
  agentId: string;
  title: string;
  provider: string;
  parentAgentId: string | null;
  group: string;
  resetAt: number | null;
  stoppedAt: number;
  status: EntryStatus;
  attempts: number;
  contextTokens: number | null;
  /** The agent's lastUserMessageAt after our latest knowledge; a change means someone else wrote. */
  seenUserMessageAt: string | null;
  compacted: boolean;
  canCompact: boolean;
  /** Position set by the user, lower first. */
  rank: number | null;
  sentAt: number | null;
}

export interface Group {
  lastStartedAt: number | null;
  activeAgentId: string | null;
}

export interface State {
  entries: Record<string, Entry>;
  groups: Record<string, Group>;
  contextByAgent: Record<string, number>;
}

export interface Options {
  gapMs: number;
  /** Compact before continuing when the context is larger than this; 0 turns it off. */
  compactAboveTokens: number;
}

export const emptyState = (): State => ({ entries: {}, groups: {}, contextByAgent: {} });

/** One account renews at one instant, so the provider and that instant stand in for the account. */
export function groupKey(provider: string, resetAt: number | null): string {
  return `${provider}@${resetAt === null ? "unknown" : Math.round(resetAt / 60_000)}`;
}

export interface StoppedAgent {
  agentId: string;
  title: string;
  provider: string;
  parentAgentId: string | null;
  contextTokens: number | null;
  userMessageAt: string | null;
  canCompact: boolean;
}

/** Adds a limit stop, or moves an already queued one (and its group) to the new reset time. */
export function addStop(state: State, agent: StoppedAgent, resetAt: number | null, now: number): Entry | "gave-up" {
  const previous = state.entries[agent.agentId];
  const sent = previous && (previous.status === "running" || previous.status === "compacting");
  // A send before the reset (your "Wake now") cannot have worked, so it is not one of the tries.
  const afterReset = !previous || previous.resetAt === null || (previous.sentAt ?? 0) >= previous.resetAt;
  const attempts = (previous?.attempts ?? 0) + (sent && afterReset ? 1 : 0);
  if (previous) releaseGroup(state, previous);
  if (attempts >= MAX_ATTEMPTS) {
    delete state.entries[agent.agentId];
    return "gave-up";
  }
  const group = groupKey(agent.provider, resetAt);
  // The group's remaining sessions share the account, so they would hit the same wall.
  if (previous && previous.group !== group && resetAt !== null) {
    for (const peer of Object.values(state.entries)) {
      if (peer.group === previous.group && peer.status === "waiting") Object.assign(peer, { group, resetAt });
    }
    const left = Object.values(state.entries).some((e) => e.group === previous.group && e !== previous);
    if (!left) delete state.groups[previous.group];
  }
  const entry: Entry = {
    agentId: agent.agentId,
    title: agent.title,
    provider: agent.provider,
    parentAgentId: agent.parentAgentId,
    group,
    resetAt,
    stoppedAt: now,
    status: resetAt === null ? "manual" : "waiting",
    attempts,
    contextTokens: agent.contextTokens ?? state.contextByAgent[agent.agentId] ?? null,
    seenUserMessageAt: agent.userMessageAt,
    compacted: previous?.compacted ?? false,
    canCompact: agent.canCompact,
    rank: previous?.rank ?? null,
    sentAt: null,
  };
  state.entries[agent.agentId] = entry;
  return entry;
}

function releaseGroup(state: State, entry: Entry): void {
  const group = state.groups[entry.group];
  if (group?.activeAgentId === entry.agentId) group.activeAgentId = null;
}

/** Stops automatic sends for a session; "Wake now" still works. */
export function hold(state: State, agentId: string): void {
  const entry = state.entries[agentId];
  if (!entry) return;
  entry.status = "held";
  releaseGroup(state, entry);
}

export function remove(state: State, agentId: string): void {
  const entry = state.entries[agentId];
  if (!entry) return;
  releaseGroup(state, entry);
  delete state.entries[agentId];
  if (!Object.values(state.entries).some((other) => other.group === entry.group)) delete state.groups[entry.group];
}

export function needsCompaction(entry: Entry, options: Options): boolean {
  return (
    entry.canCompact &&
    !entry.compacted &&
    options.compactAboveTokens > 0 &&
    (entry.contextTokens ?? 0) > options.compactAboveTokens
  );
}

/** Parents that must shrink before their children report back to them. */
function isBigParent(state: State, entry: Entry, options: Options): boolean {
  return (
    needsCompaction(entry, options) &&
    Object.values(state.entries).some((child) => child.parentAgentId === entry.agentId && child.status === "waiting")
  );
}

function hasPendingChild(state: State, entry: Entry): boolean {
  return Object.values(state.entries).some(
    (child) => child.parentAgentId === entry.agentId && (child.status === "waiting" || child.status === "compacting"),
  );
}

function compare(a: Entry, b: Entry): number {
  const rank = (a.rank ?? Infinity) - (b.rank ?? Infinity);
  if (rank) return rank;
  // Smallest context first: cheap sessions get done before an expensive one spends the window.
  const size = (a.contextTokens ?? Infinity) - (b.contextTokens ?? Infinity);
  if (size) return size;
  return a.stoppedAt - b.stoppedAt;
}

/** Waiting sessions of one group in the order they will be woken. */
export function orderGroup(state: State, group: string, options: Options): Entry[] {
  const waiting = Object.values(state.entries)
    .filter((entry) => entry.group === group && entry.status === "waiting")
    .sort(compare);
  const parents = waiting.filter((entry) => isBigParent(state, entry, options));
  const ready = waiting.filter((entry) => !parents.includes(entry) && !hasPendingChild(state, entry));
  const blocked = waiting.filter((entry) => !parents.includes(entry) && !ready.includes(entry));
  return [...parents, ...ready, ...blocked];
}

export interface Action {
  entry: Entry;
  kind: "compact" | "continue";
}

/** At most one session per group, once the limit renewed and the previous one had its turn. */
export function dueActions(state: State, options: Options, now: number): Action[] {
  const actions: Action[] = [];
  for (const key of new Set(Object.values(state.entries).map((entry) => entry.group))) {
    const next = orderGroup(state, key, options)[0];
    if (!next || next.resetAt === null || now < next.resetAt + RESET_BUFFER_MS) continue;
    const group = state.groups[key];
    if (group?.lastStartedAt != null) {
      const since = now - group.lastStartedAt;
      if (since < options.gapMs) continue;
      if (group.activeAgentId && since < STUCK_AFTER_MS) continue;
    }
    actions.push({ entry: next, kind: needsCompaction(next, options) ? "compact" : "continue" });
  }
  return actions;
}

/** Records a send before it happens, so a crash can lose a prompt but never send it twice. */
export function claim(state: State, action: Action, now: number): void {
  const { entry, kind } = action;
  entry.status = kind === "compact" ? "compacting" : "running";
  entry.sentAt = now;
  state.groups[entry.group] = { lastStartedAt: now, activeAgentId: entry.agentId };
}

/** After a compaction: continue right away, unless this was a parent compacted ahead of its children. */
export function finishCompaction(state: State, agentId: string, userMessageAt: string | null): "continue" | "wait" {
  const entry = state.entries[agentId];
  entry.compacted = true;
  entry.contextTokens = null;
  entry.seenUserMessageAt = userMessageAt;
  entry.status = "waiting";
  if (!hasPendingChild(state, entry)) return "continue";
  releaseGroup(state, entry);
  return "wait";
}

/** Nothing is known about sends that were in flight when the plugin stopped. */
export function recover(state: State): void {
  for (const entry of Object.values(state.entries)) {
    if (entry.status === "running") remove(state, entry.agentId);
    else if (entry.status === "compacting") hold(state, entry.agentId);
  }
}
