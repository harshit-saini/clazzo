/** "16:00" -> "4:00 PM". Class times are stored as 24-hour HH:mm strings. */
export function formatTime(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return hhmm;
  const suffix = h >= 12 ? "PM" : "AM";
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${String(m).padStart(2, "0")} ${suffix}`;
}

export function formatTimeRange(start: string, end: string): string {
  return `${formatTime(start)} – ${formatTime(end)}`;
}

/** Session dates are calendar dates stored at UTC midnight — format them in UTC so they never slip a day. */
export function formatDate(iso: string, options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }): string {
  return new Date(iso).toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
}

export function formatWeekday(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

// The time zone "today" is decided in. Staff use their institute's zone
// (set by AuthContext from /me); everyone else uses the device's own.
let appTimeZone: string | undefined;

export function setAppTimeZone(tz: string | undefined) {
  appTimeZone = tz || undefined;
}

export function getAppTimeZone(): string {
  return appTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function partsNow(tz = getAppTimeZone()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

/** YYYY-MM-DD for `daysFromToday` (negative = past), where "today" is in the app's time zone. */
export function isoDay(daysFromToday = 0): string {
  const d = new Date(`${partsNow().date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + daysFromToday);
  return d.toISOString().slice(0, 10);
}

/** The current wall-clock time in the app's time zone, "HH:mm" (24-hour) like stored class times. */
export function nowHHMM(): string {
  return partsNow().time;
}

/** "YYYY-MM" for this month in the app's time zone. */
export function isoMonth(): string {
  return isoDay(0).slice(0, 7);
}

export function rupees(value: string | number): string {
  return `₹${Number(value).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
