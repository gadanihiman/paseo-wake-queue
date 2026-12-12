import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner, type AgentSnapshot, type Host, type Settings } from "./runner.ts";
import { createStore } from "./store.ts";

const MINUTE = 60_000;
const T0 = Date.parse("2026-12-09T10:00:00Z");
const RESET = Date.parse("2026-12-09T12:40:00Z");
const NOTICE = { kind: "failed", error: { message: "You've hit your 5-hour limit · resets 12:40pm (UTC)" } } as const;
const LATER = { kind: "failed", error: { message: "You've hit your 5-hour limit · resets 6pm (UTC)" } } as const;
const DONE = { kind: "completed" } as const;

async function setup(overrides: Partial<Settings> = {}) {
  const path = join(await mkdtemp(join(tmpdir(), "wake-queue-")), "state.json");
  const world = { now: T0, agents: new Map<string, AgentSnapshot>(), sent: [] as string[], notes: [] as string[] };
  const control = {
    compactionWorks: true,
    sendFails: false,
    turn: { notices: [] as string[], worked: true },
  };
  const settings: Settings = { enabled: true, gapMs: 10 * MINUTE, compactAboveTokens: 200_000, prompt: "go", ...overrides };
  const host: Host = {
    read: async (id) => (world.agents.has(id) ? { ...world.agents.get(id)! } : null),
    async send(id, text) {
      // What was saved before sending is what a restarted plugin would see.
      const saved = JSON.parse(await readFile(path, "utf8"));
      assert.ok(["running", "compacting"].includes(saved.entries[id].status), "claim saved before send");
      if (control.sendFails) throw new Error("offline");
      world.sent.push(`${id}:${text}`);
      world.agents.get(id)!.userMessageAt = new Date(world.now).toISOString();
    },
    turn: async () => control.turn,
    compacted: async (id) => control.compactionWorks && world.sent.at(-1) === `${id}:/compact`,
    notify: async (title) => void world.notes.push(title),
  };
  const make = () => createRunner({ store: createStore(path), settings: async () => settings, now: () => world.now, log: () => {} });
  const runner = make();
  const agent = (id: string, extra: Partial<AgentSnapshot> = {}) =>
    world.agents.set(id, {
      title: id,
      provider: "claude",
      parentAgentId: null,
      status: "idle",
      archived: false,
      ignored: false,
      pendingPermissions: 0,
      userMessageAt: "2026-12-09T09:00:00Z",
      contextTokens: 50_000,
      canCompact: true,
      ...extra,
    });
  const stop = (id: string, outcome: typeof NOTICE | typeof LATER = NOTICE) => runner.onTurnEnded(host, id, "t", outcome);
  const end = (id: string) => runner.onTurnEnded(host, id, "t", DONE);
  const tickAt = async (time: number) => {
    world.now = time;
    await runner.tick(host);
  };
  const queued = async () => (await runner.list()).map((s) => s.agentId);
  return { world, control, runner, host, agent, stop, end, tickAt, queued, make };
}

const due = RESET + 2 * MINUTE;

test("waits for the reset, then wakes the smallest first, one at a time", async () => {
  const t = await setup();
  t.agent("big", { contextTokens: 150_000 });
  t.agent("small", { contextTokens: 20_000 });
  await t.stop("big");
  await t.stop("small");
  await t.tickAt(due - 1);
  assert.deepEqual(t.world.sent, []);
  await t.tickAt(due);
  assert.deepEqual(t.world.sent, ["small:go"]);
  await t.tickAt(due + 11 * MINUTE); // previous turn still running
  assert.equal(t.world.sent.length, 1);
  await t.end("small");
  await t.tickAt(due + 12 * MINUTE);
  assert.deepEqual(t.world.sent, ["small:go", "big:go"]);
  await t.end("big");
  assert.deepEqual(await t.queued(), []);
  assert.deepEqual(t.world.notes, ["Usage limit reached", "Wake Queue finished"]);
});

test("keeps the gap even when the previous turn ended quickly, and moves on from a stuck one", async () => {
  const t = await setup();
  t.agent("a", { contextTokens: 1 });
  t.agent("b", { contextTokens: 2 });
  t.agent("c", { contextTokens: 3 });
  for (const id of ["a", "b", "c"]) await t.stop(id);
  await t.tickAt(due);
  await t.end("a");
  await t.tickAt(due + 9 * MINUTE);
  assert.equal(t.world.sent.length, 1);
  await t.tickAt(due + 10 * MINUTE);
  await t.tickAt(due + 39 * MINUTE);
  assert.equal(t.world.sent.length, 2);
  await t.tickAt(due + 40 * MINUTE);
  assert.equal(t.world.sent.length, 3);
});

test("compacts a large session, then continues it", async () => {
  const t = await setup();
  t.agent("large", { contextTokens: 500_000 });
  await t.stop("large");
  await t.tickAt(due);
  assert.deepEqual(t.world.sent, ["large:/compact"]);
  await t.end("large");
  assert.deepEqual(t.world.sent, ["large:/compact", "large:go"]);
});

test("holds a session whose compaction failed", async () => {
  const t = await setup();
  t.control.compactionWorks = false;
  t.agent("large", { contextTokens: 500_000 });
  await t.stop("large");
  await t.tickAt(due);
  await t.end("large");
  await t.tickAt(due + 60 * MINUTE);
  assert.deepEqual(t.world.sent, ["large:/compact"]);
  assert.equal((await t.runner.list())[0].status, "held");
  assert.equal(await t.runner.wakeNow(t.host, "large"), null);
  assert.equal(t.world.sent.at(-1), "large:go");
});

test("compacts a large parent before its child, and continues the parent last", async () => {
  const t = await setup();
  t.agent("parent", { contextTokens: 600_000 });
  t.agent("child", { parentAgentId: "parent" });
  await t.stop("parent");
  await t.stop("child");
  await t.tickAt(due);
  await t.end("parent");
  assert.deepEqual(t.world.sent, ["parent:/compact"]);
  await t.tickAt(due + 10 * MINUTE);
  await t.end("child");
  await t.tickAt(due + 20 * MINUTE);
  assert.deepEqual(t.world.sent, ["parent:/compact", "child:go", "parent:go"]);
});

test("moves the whole group when the limit is hit again, and gives up after three tries", async () => {
  const t = await setup();
  t.agent("a", { contextTokens: 1 });
  t.agent("b", { contextTokens: 2 });
  await t.stop("a");
  await t.stop("b");
  await t.tickAt(due);
  await t.stop("a", LATER);
  const sessions = await t.runner.list();
  assert.deepEqual(new Set(sessions.map((s) => s.resetAt)), new Set([Date.parse("2026-12-09T18:00:00Z")]));
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await t.tickAt(t.world.now + 24 * 60 * MINUTE);
    await t.stop("a", LATER);
  }
  assert.deepEqual(await t.queued(), ["b"]);
  assert.ok(t.world.notes.includes("Wake Queue gave up"));
});

for (const [name, change] of [
  ["you wrote to it", { userMessageAt: "2026-12-09T11:00:00Z" }],
  ["it was archived", { archived: true }],
  ["it is working", { status: "running" }],
  ["it asks for permission", { pendingPermissions: 1 }],
] as const) {
  test(`drops a session when ${name}`, async () => {
    const t = await setup();
    t.agent("a");
    await t.stop("a");
    Object.assign(t.world.agents.get("a")!, change);
    await t.tickAt(due);
    assert.deepEqual(t.world.sent, []);
    assert.deepEqual(await t.queued(), []);
  });
}

test("ignores helpers and scheduled runs, and does nothing when turned off", async () => {
  const t = await setup();
  t.agent("scheduled", { ignored: true });
  await t.stop("scheduled");
  assert.deepEqual(await t.queued(), []);
  const off = await setup({ enabled: false });
  off.agent("a");
  await off.stop("a");
  assert.deepEqual(await off.queued(), []);
});

test("holds a session when sending fails", async () => {
  const t = await setup();
  t.control.sendFails = true;
  t.agent("a");
  await t.stop("a");
  await t.tickAt(due);
  assert.equal((await t.runner.list())[0].status, "held");
});

test("survives a restart without sending twice", async () => {
  const t = await setup();
  t.agent("a", { contextTokens: 1 });
  t.agent("b", { contextTokens: 2 });
  await t.stop("a");
  await t.stop("b");
  await t.tickAt(due);
  const restarted = t.make();
  await restarted.recover();
  t.world.now = due + 60 * MINUTE;
  await restarted.tick(t.host);
  await restarted.tick(t.host);
  assert.deepEqual(t.world.sent, ["a:go", "b:go"]);
});

test("lets you reorder within a group", async () => {
  const t = await setup();
  t.agent("a", { contextTokens: 1 });
  t.agent("b", { contextTokens: 2 });
  await t.stop("a");
  await t.stop("b");
  await t.runner.move("b", -1);
  await t.tickAt(due);
  assert.deepEqual(t.world.sent, ["b:go"]);
});

test("one unreadable session does not stall another account", async () => {
  const t = await setup();
  t.agent("broken");
  t.agent("fine", { provider: "codex" });
  await t.stop("broken");
  await t.stop("fine");
  const read = t.host.read;
  t.host.read = async (id) => {
    if (id === "broken") throw new Error("daemon hiccup");
    return read(id);
  };
  await t.tickAt(due);
  assert.deepEqual(t.world.sent, ["fine:go"]);
});

test("keeps a stopped session when a notification turn finishes without doing any work", async () => {
  const t = await setup();
  t.agent("a");
  await t.stop("a");
  t.control.turn = { notices: [], worked: false };
  await t.end("a");
  assert.deepEqual(await t.queued(), ["a"]);
  await t.tickAt(due);
  assert.deepEqual(t.world.sent, ["a:go"]);
});

test("a turn that finishes normally but ends on a limit notice keeps the session queued", async () => {
  const t = await setup();
  t.agent("a");
  await t.stop("a");
  t.control.turn = { notices: ["You've hit your 5-hour limit · resets 6pm (UTC)"], worked: true };
  await t.end("a");
  const [session] = await t.runner.list();
  assert.equal(session.resetAt, Date.parse("2026-12-09T18:00:00Z"));
});

test("a turn that did real work takes the session out of the queue", async () => {
  const t = await setup();
  t.agent("a");
  await t.stop("a");
  await t.end("a");
  assert.deepEqual(await t.queued(), []);
});

test("our continue ending on a limit notice counts as a failed try", async () => {
  const t = await setup();
  t.agent("a");
  await t.stop("a");
  await t.tickAt(due);
  t.control.turn = { notices: ["You've hit your 5-hour limit · resets 6pm (UTC)"], worked: false };
  await t.end("a");
  assert.deepEqual(await t.queued(), ["a"]);
  assert.equal((await t.runner.list())[0].status, "waiting");
});

test("a Wake now before the reset that hits the limit again is not one of the three tries", async () => {
  const t = await setup();
  t.agent("a");
  await t.stop("a");
  for (let i = 0; i < 5; i += 1) {
    assert.equal(await t.runner.wakeNow(t.host, "a"), null);
    await t.stop("a"); // same limit again, reset still ahead
  }
  assert.deepEqual(await t.queued(), ["a"]);
  assert.equal((await t.runner.list())[0].status, "waiting");
});
