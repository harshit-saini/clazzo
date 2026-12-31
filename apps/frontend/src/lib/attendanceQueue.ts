import { useMemo, useSyncExternalStore } from "react";
import { api, ApiError } from "./api";

/**
 * Attendance is kept on this device as it is marked, and sent from here.
 *
 * Pressing Save queues the sheet, and it stays queued until the server has it,
 * so a class isn't lost when the connection drops, the page is closed or the
 * sign-in expires. The class page, the app-wide sync and other tabs all send
 * through `sendSheet`, one at a time for each class.
 */

export type Status = "PRESENT" | "ABSENT" | "LATE" | "EXCUSED";
export type Marks = Record<string, Status>;
/** Null for a student nobody has marked. */
export type ServerMarks = Record<string, Status | null>;

export interface Sheet {
  statuses: Marks;
  /** Save was pressed, and as far as we know the server doesn't have it yet. */
  queued: boolean;
  /** What the server had when these marks were made. */
  base: ServerMarks;
  /** What was last sent, in case it arrived but the reply didn't. */
  attempted?: Marks;
  /** Why the server wouldn't take it. It isn't sent again until someone has looked. */
  refused?: string;
}

export type SendResult =
  /** The server has it. */
  | { state: "sent" }
  /** Nothing was waiting: another tab, or the app-wide sync, got there first. */
  | { state: "gone" }
  /** Still queued: no connection, the server is having trouble, or signed out. */
  | { state: "waiting"; error: unknown }
  /** Kept, but no longer queued. The sheet says why. */
  | { state: "refused" };

const PREFIX = "clazzo_att_draft_";
const EVENT = "clazzo:attendance-queue";

const CHANGED_ELSEWHERE =
  "This class's attendance was changed after you marked it here. Save to use your marks, or discard them to keep what's there.";

/** Sheets belong to whoever marked them, so nobody else's sign-in sends or shows them. */
export function sheetKey(userId: string, sessionId: string) {
  return `${PREFIX}${userId}_${sessionId}`;
}

function parse(raw: string | null): Sheet | null {
  try {
    const sheet = JSON.parse(raw ?? "null") as Sheet | null;
    return sheet && { ...sheet, base: sheet.base ?? {} };
  } catch {
    return null;
  }
}

function readSheet(key: string) {
  return parse(localStorage.getItem(key));
}

/** Stores a sheet, or removes it when there's nothing left to keep. */
export function writeSheet(key: string, sheet: Sheet | null) {
  if (sheet) localStorage.setItem(key, JSON.stringify(sheet));
  else localStorage.removeItem(key);
  window.dispatchEvent(new Event(EVENT));
}

/** Changes a stored sheet without losing marks made in the meantime. */
function updateSheet(key: string, changes: Partial<Sheet>) {
  const sheet = readSheet(key);
  if (sheet) writeSheet(key, { ...sheet, ...changes });
}

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** The sheet kept for a class, updated as it is marked, sent or refused. */
export function useSheet(key: string) {
  const raw = useSyncExternalStore(subscribe, () => localStorage.getItem(key));
  return useMemo(() => parse(raw), [raw]);
}

export function isQueued(key: string) {
  return readSheet(key)?.queued ?? false;
}

function queuedSessions(userId: string) {
  const prefix = sheetKey(userId, "");
  return Object.keys(localStorage)
    .filter((key) => key.startsWith(prefix) && isQueued(key))
    .map((key) => key.slice(prefix.length));
}

/**
 * What the server had when a sheet was last checked or sent, for a page that
 * loaded its roster before that.
 */
const seen = new Map<string, ServerMarks>();

export function useSeenMarks(sessionId: string) {
  return useSyncExternalStore(subscribe, () => seen.get(sessionId));
}

export function forgetSeenMarks(sessionId: string) {
  seen.delete(sessionId);
}

// Classes being saved right now. They aren't "waiting" unless that fails, so
// the banner doesn't flash up on every save.
const saving = new Set<string>();

/** How many sheets are waiting on this device to be sent. */
export function useQueuedCount(userId: string | null) {
  return useSyncExternalStore(subscribe, () =>
    userId ? queuedSessions(userId).filter((sessionId) => !saving.has(sheetKey(userId, sessionId))).length : 0
  );
}

/** Queues a sheet and sends it. Carries on if the page is closed meanwhile. */
export async function saveSheet(userId: string, sessionId: string, sheet: Pick<Sheet, "statuses" | "base">): Promise<SendResult> {
  const key = sheetKey(userId, sessionId);
  saving.add(key);
  try {
    writeSheet(key, { ...sheet, attempted: readSheet(key)?.attempted, queued: true });
    return await sendSheet(key, sessionId);
  } finally {
    saving.delete(key);
    window.dispatchEvent(new Event(EVENT));
  }
}

let flushing = false;

/** Sends every sheet this person has waiting, and says which went and which were refused. */
export async function flushAttendanceQueue(userId: string) {
  const sent: string[] = [];
  const refused: string[] = [];
  if (flushing || !navigator.onLine) return { sent, refused };
  flushing = true;
  try {
    for (const sessionId of queuedSessions(userId)) {
      const { state } = await sendSheet(sheetKey(userId, sessionId), sessionId);
      if (state === "sent") sent.push(sessionId);
      if (state === "refused") refused.push(sessionId);
    }
  } finally {
    flushing = false;
  }
  return { sent, refused };
}

const turns = new Map<string, Promise<unknown>>();

/** Runs one send at a time for a sheet, across tabs where the browser can. */
function inTurn<T>(key: string, run: () => Promise<T>): Promise<T> {
  if (navigator.locks) return navigator.locks.request(key, run) as Promise<T>;
  const turn = (turns.get(key) ?? Promise.resolve()).catch(() => {}).then(run);
  turns.set(key, turn);
  return turn;
}

function sendSheet(key: string, sessionId: string) {
  return inTurn(key, () => deliver(key, sessionId));
}

async function deliver(key: string, sessionId: string): Promise<SendResult> {
  const path = `/api/sessions/${sessionId}/attendance`;
  let result: SendResult = { state: "gone" };
  // Read afresh each time: it may have been sent, changed or discarded while
  // waiting for this turn. Marks made while it is on its way are sent next.
  for (let sheet = readSheet(key); sheet?.queued; sheet = readSheet(key)) {
    const { statuses, base, attempted } = sheet;
    try {
      const { roster } = await api.get<{ roster: { studentId: string; status: Status | null }[] }>(path);
      const server: ServerMarks = Object.fromEntries(roster.map((r) => [r.studentId, r.status]));
      // Only for students still in the class; the server refuses the rest.
      const marks: Marks = Object.fromEntries(Object.entries(statuses).filter(([id]) => id in server));

      const changedElsewhere = Object.keys(marks).some(
        (id) => server[id] !== (base[id] ?? null) && server[id] !== marks[id] && server[id] !== attempted?.[id]
      );
      if (changedElsewhere) {
        seen.set(sessionId, server);
        updateSheet(key, { queued: false, base: server, attempted: undefined, refused: CHANGED_ELSEWHERE });
        return { state: "refused" };
      }

      if (Object.keys(marks).some((id) => server[id] !== marks[id])) {
        updateSheet(key, { attempted: marks });
        await api.post(path, { records: Object.entries(marks).map(([studentId, status]) => ({ studentId, status })) });
      }

      const now = { ...server, ...marks };
      seen.set(sessionId, now);
      const latest = readSheet(key);
      if (latest && !sameMarks(latest.statuses, statuses)) updateSheet(key, { base: now, attempted: undefined });
      else writeSheet(key, null);
      result = { state: "sent" };
    } catch (error) {
      if (!(error instanceof ApiError) || isTemporary(error)) return { state: "waiting", error };
      updateSheet(key, { queued: false, refused: error.message });
      return { state: "refused" };
    }
  }
  return result;
}

/** Worth sending again as it is, later or once signed in again. */
function isTemporary({ status }: ApiError) {
  return status === 0 || status === 401 || status === 408 || status === 429 || status >= 500;
}

export function sameMarks(a: ServerMarks, b: ServerMarks) {
  const ids = Object.keys(a);
  return ids.length === Object.keys(b).length && ids.every((id) => a[id] === b[id]);
}

/** Sheets saved before they carried an owner go to whoever signs in first, as they used to. */
export function adoptOldSheets(userId: string) {
  for (const old of Object.keys(localStorage)) {
    if (!old.startsWith(PREFIX) || old.slice(PREFIX.length).includes("_")) continue;
    const key = sheetKey(userId, old.slice(PREFIX.length));
    const sheet = readSheet(old);
    localStorage.removeItem(old);
    if (sheet && !readSheet(key)) writeSheet(key, sheet);
  }
}
