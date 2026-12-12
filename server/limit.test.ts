import assert from "node:assert/strict";
import { test } from "node:test";
import { detectLimit } from "./limit.ts";

const at = (iso: string) => Date.parse(iso);
const reset = (message: string, observed: string) => {
  const stop = detectLimit(message, at(observed));
  return stop?.resetAt == null ? stop : new Date(stop.resetAt).toISOString();
};

test("reads the Claude 5-hour notice", () => {
  assert.equal(reset("You've hit your 5-hour limit · resets 12:40pm (UTC)", "2026-12-09T10:33:30Z"), "2026-12-09T12:40:00.000Z");
  assert.equal(reset("You've hit your 5-hour limit · resets 6pm (UTC)", "2026-12-09T14:52:19Z"), "2026-12-09T18:00:00.000Z");
});

test("rolls over to the next day", () => {
  assert.equal(reset("You've hit your 5-hour limit · resets 1am (UTC)", "2026-12-09T22:00:00Z"), "2026-12-10T01:00:00.000Z");
});

test("keeps a reset that just passed", () => {
  assert.equal(reset("You've hit your 5-hour limit · resets 6pm (UTC)", "2026-12-09T18:01:00Z"), "2026-12-09T18:00:00.000Z");
});

test("reads a dated weekly notice, also across the new year", () => {
  assert.equal(reset("You've hit your weekly limit · resets Dec 6, 4am (UTC)", "2026-12-04T09:36:56Z"), "2026-12-06T04:00:00.000Z");
  assert.equal(reset("You've hit your weekly limit · resets Jan 2, 4am (UTC)", "2026-12-30T09:00:00Z"), "2027-01-02T04:00:00.000Z");
});

test("converts a named time zone", () => {
  assert.equal(
    reset("You've hit your session limit · resets 5:20pm (Asia/Singapore)", "2026-12-09T06:00:00Z"),
    "2026-12-09T09:20:00.000Z",
  );
  assert.equal(reset("You've hit your 5-hour limit · resets 9am (America/New_York)", "2026-12-09T12:00:00Z"), "2026-12-09T14:00:00.000Z");
});

test("reads a relative wait", () => {
  assert.equal(reset("You've hit your usage limit. Try again in 2 hours 5 minutes.", "2026-12-09T10:00:00Z"), "2026-12-09T12:05:00.000Z");
});

test("reports a limit without a time as unknown", () => {
  assert.deepEqual(detectLimit("API Error: 429 · The Token Plan usage limit has been reached.", 0), { resetAt: null });
  assert.deepEqual(detectLimit("You've hit your 5-hour limit · resets 6pm (Mars/Olympus)", 0), { resetAt: null });
});

test("ignores other failures", () => {
  for (const message of [
    "API Error: Connection lost mid-response.",
    "You've hit your monthly spend limit",
    "API Error: 529 Overloaded",
    "prompt is too long for the context window",
    "Failed to authenticate. API Error: 403",
    `${"x".repeat(900)} you've hit your 5-hour limit`,
  ]) {
    assert.equal(detectLimit(message, 0), null, message.slice(0, 40));
  }
});
