import { prisma } from "../db.js";
import { DEFAULT_TIMEZONE, todayIn } from "./dates.js";

// Time zones change almost never, but "today" is needed on nearly every
// request — so cache them briefly instead of a query per call.
const cache = new Map<string, { tz: string; at: number }>();
const TTL_MS = 60_000;

export async function instituteTimezone(instituteId: string): Promise<string> {
  const hit = cache.get(instituteId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.tz;
  const row = await prisma.institute.findUnique({ where: { id: instituteId }, select: { timezone: true } });
  const tz = row?.timezone || DEFAULT_TIMEZONE;
  cache.set(instituteId, { tz, at: Date.now() });
  return tz;
}

export function forgetInstituteTimezone(instituteId: string) {
  cache.delete(instituteId);
}

/** Today's date key in the institute's own time zone. */
export async function instituteToday(instituteId: string): Promise<Date> {
  return todayIn(await instituteTimezone(instituteId));
}

/** Public URL path of an institute's logo (cache-busted), or null. */
export function logoUrlFor(institute: { id: string; logoUpdatedAt: Date | null }): string | null {
  return institute.logoUpdatedAt ? `/api/public/institutes/${institute.id}/logo?v=${institute.logoUpdatedAt.getTime()}` : null;
}
