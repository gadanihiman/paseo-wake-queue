// Recognizes a provider's "you ran out of usage" notice and reads when it renews.

const LIMIT_PATTERNS = [
  /you(?:'|’)?ve (?:hit|reached) your (?:[\w-]+ ){0,2}limit/i,
  /(?:usage|session|5-hour|five-hour|weekly|monthly) limit (?:has been )?(?:reached|exceeded)/i,
];

// These do not renew on a clock, so waiting would not help.
const NOT_RENEWABLE = [/spend(?:ing)? (?:limit|cap)/i, /context (?:window|length)/i, /credit balance|billing/i];

// A provider notice is short. Longer text that mentions a limit is ordinary output.
const MAX_NOTICE_CHARS = 800;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export interface LimitStop {
  /** When the notice says the limit renews, or null when it does not say. */
  resetAt: number | null;
}

export function detectLimit(message: string, observedAt: number): LimitStop | null {
  const text = message.trim();
  if (!text || text.length > MAX_NOTICE_CHARS) return null;
  if (NOT_RENEWABLE.some((pattern) => pattern.test(text))) return null;
  if (!LIMIT_PATTERNS.some((pattern) => pattern.test(text))) return null;
  return { resetAt: parseResetAt(text, observedAt) };
}

function offsetMs(timeZone: string, at: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return wall - Math.floor(at / 1000) * 1000;
}

function fromWallClock(wall: number, timeZone: string): number {
  const first = wall - offsetMs(timeZone, wall);
  return wall - offsetMs(timeZone, first);
}

/** Handles "resets 12:40pm (UTC)", "resets Dec 6, 4am (Asia/Jakarta)" and "try again in 2 hours 5 minutes". */
export function parseResetAt(text: string, observedAt: number): number | null {
  const relative = /(?:try again|resets?) in ((?:\d+\s*(?:days?|hours?|hrs?|minutes?|mins?)[\s,and]*)+)/i.exec(text);
  if (relative) {
    let total = 0;
    for (const [, amount, unit] of relative[1].matchAll(/(\d+)\s*(d|h|m)/gi)) {
      const size = { d: 86_400_000, h: 3_600_000, m: 60_000 }[unit.toLowerCase() as "d" | "h" | "m"];
      total += Number(amount) * size;
    }
    return total > 0 ? observedAt + total : null;
  }

  const clock =
    /resets?(?: at)? (?:([A-Za-z]{3,9}) (\d{1,2}),? (?:at )?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(([^)]+)\)/i.exec(text);
  if (!clock) return null;
  const [, monthName, day, hourText, minuteText, half, timeZone] = clock;
  const hour = (Number(hourText) % 12) + (half.toLowerCase() === "pm" ? 12 : 0);
  const minute = Number(minuteText ?? 0);
  try {
    const today = new Date(observedAt + offsetMs(timeZone, observedAt));
    const month = monthName ? MONTHS.indexOf(monthName.slice(0, 3).toLowerCase()) : today.getUTCMonth();
    if (month < 0) return null;
    const date = day ? Number(day) : today.getUTCDate();
    let year = today.getUTCFullYear();
    let at = fromWallClock(Date.UTC(year, month, date, hour, minute), timeZone);
    if (monthName) {
      // "Jan 2" seen in late December belongs to next year.
      if (at < observedAt - 86_400_000) at = fromWallClock(Date.UTC(year + 1, month, date, hour, minute), timeZone);
    } else if (at < observedAt - 5 * 60_000) {
      at = fromWallClock(Date.UTC(year, month, date + 1, hour, minute), timeZone);
    }
    return at;
  } catch {
    return null; // Unknown time zone name.
  }
}
