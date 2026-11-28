/** Normalizes a Date to midnight UTC so it can be used as a calendar-date key. */
export function toDateOnly(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/** Every calendar date in [from, to] (inclusive), as date-only UTC dates. */
export function eachDateInRange(from: Date, to: Date): Date[] {
  const dates: Date[] = [];
  const cursor = toDateOnly(from);
  const end = toDateOnly(to);
  while (cursor <= end) {
    dates.push(new Date(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

// ── Institute-local time ─────────────────────────────────────────────
// Calendar dates are stored as UTC midnight ("2026-11-28T00:00:00Z" means
// the 28th), but *which* date is today depends on where the institute is:
// at 2 AM in India it is already the 28th while UTC is still on the 27th.
// Everything that asks "what is today?" goes through these helpers with the
// institute's IANA time zone instead of reading the server clock directly.

export const DEFAULT_TIMEZONE = process.env.DEFAULT_TIMEZONE || "Asia/Kolkata";

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function partsIn(tz: string, at: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute") };
}

/** Today's calendar date in `tz`, as a UTC-midnight date key. */
export function todayIn(tz: string = DEFAULT_TIMEZONE, at: Date = new Date()): Date {
  const { year, month, day } = partsIn(tz, at);
  return new Date(Date.UTC(year, month - 1, day));
}

/** Today in `tz` as "YYYY-MM-DD". */
export function isoToday(tz: string = DEFAULT_TIMEZONE, at: Date = new Date()): string {
  return todayIn(tz, at).toISOString().slice(0, 10);
}

/** The wall-clock time in `tz` as "HH:mm" (24-hour), matching how class times are stored. */
export function nowHHMMIn(tz: string = DEFAULT_TIMEZONE, at: Date = new Date()): string {
  const { hour, minute } = partsIn(tz, at);
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** The hour (0–23) in `tz`. */
export function hourIn(tz: string = DEFAULT_TIMEZONE, at: Date = new Date()): number {
  return partsIn(tz, at).hour;
}

/** A date key `days` after `date`. */
export function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}
