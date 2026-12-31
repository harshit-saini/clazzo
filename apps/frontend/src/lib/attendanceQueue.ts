import { useMemo, useSyncExternalStore } from "react";
import { api, ApiError, tokenUserId } from "./api";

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
  /** What the server had when it was last compared with these marks. */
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

const PREFIX = "clazzo_att_sheet_";
/** Where sheets were kept before they had an owner. */
const OLD_PREFIX = "clazzo_att_draft_";
const EVENT = "clazzo:attendance-queue";
/** A request that hangs would hold up every other try for its class. */
const TIMEOUT_MS = 30_000;

const ALREADY_SAVED =
  "Different marks are already saved for this class. Save to use yours instead, or discard them to keep what's there.";
const NOBODY_LEFT = "None of the students you marked are in this class any more.";

/** Sheets belong to whoever marked them, so nobody else's sign-in sends or shows them. */
export function sheetKey(userId: string, sessionId: string) {
  return `${PREFIX}${userId}_${sessionId}`;
}

const pathFor = (sessionId: string) => `/api/sessions/${sessionId}/attendance`;

interface RosterReply {
  roster: { studentId: string; status: Status | null }[];
}

// ── Storage ──────────────────────────────────────────────────────────────

/** Sheets that didn't fit in localStorage. They last as long as this tab. */
const overflow = new Map<string, string>();
window.addEventListener("beforeunload", (e) => {
  if (overflow.size > 0) e.preventDefault();
});

function read(key: string) {
  return overflow.get(key) ?? localStorage.getItem(key);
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
  return parse(read(key));
}

/** Stores a sheet, or removes it when there's nothing left to keep. */
export function writeSheet(key: string, sheet: Sheet | null) {
  overflow.delete(key);
  if (sheet) {
    try {
      localStorage.setItem(key, JSON.stringify(sheet));
    } catch {
      localStorage.removeItem(key);
      overflow.set(key, JSON.stringify(sheet));
    }
  } else {
    localStorage.removeItem(key);
  }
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
  const raw = useSyncExternalStore(subscribe, () => read(key));
  return useMemo(() => parse(raw), [raw]);
}

export function isQueued(key: string) {
  return readSheet(key)?.queued ?? false;
}

function queuedSessions(userId: string) {
  const prefix = sheetKey(userId, "");
  return [...new Set([...Object.keys(localStorage), ...overflow.keys()])]
    .filter((key) => key.startsWith(prefix) && isQueued(key))
    .map((key) => key.slice(prefix.length));
}

export function sameMarks(a: ServerMarks, b: ServerMarks) {
  const ids = Object.keys(a);
  return ids.length === Object.keys(b).length && ids.every((id) => a[id] === b[id]);
}

/** Brings a sheet up to date with a class that has just been loaded. */
export function rosterLoaded(key: string, server: ServerMarks) {
  seen.delete(key);
  const sheet = readSheet(key);
  if (!sheet || sheet.queued) return;
  if (sheet.refused) updateSheet(key, { base: server });
  // Marks that weren't saved but are what the class has now anyway.
  else if (Object.keys(server).every((id) => (sheet.statuses[id] ?? server[id]) === (server[id] ?? "PRESENT"))) writeSheet(key, null);
}

/** What the server had when a sheet was last sent, for a page that loaded before that. */
const seen = new Map<string, ServerMarks>();

export function useSeenMarks(key: string) {
  return useSyncExternalStore(subscribe, () => seen.get(key));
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

// ── Sending ──────────────────────────────────────────────────────────────

/** Queues a sheet and sends it. Carries on if the page is closed meanwhile. */
export async function saveSheet(userId: string, sessionId: string, sheet: Pick<Sheet, "statuses" | "base">): Promise<SendResult> {
  const key = sheetKey(userId, sessionId);
  saving.add(key);
  try {
    writeSheet(key, { ...sheet, attempted: readSheet(key)?.attempted, queued: true });
    return await sendSheet(userId, sessionId);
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
    await adoptOldSheets(userId);
    for (const sessionId of queuedSessions(userId)) {
      const { state } = await sendSheet(userId, sessionId);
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

function sendSheet(userId: string, sessionId: string) {
  return inTurn(sheetKey(userId, sessionId), () => deliver(userId, sessionId));
}

async function deliver(userId: string, sessionId: string): Promise<SendResult> {
  const key = sheetKey(userId, sessionId);
  const refuse = (refused: string): SendResult => {
    updateSheet(key, { queued: false, attempted: undefined, refused });
    return { state: "refused" };
  };
  let sent = false;
  try {
    // Marks made while a sheet is on its way are sent after it.
    while (isQueued(key)) {
      checkSignedInAs(userId);
      const { roster } = await api.get<RosterReply>(pathFor(sessionId), { timeoutMs: TIMEOUT_MS });
      const server: ServerMarks = Object.fromEntries(roster.map((r) => [r.studentId, r.status]));

      // Read now, not before: it may have been changed or discarded meanwhile.
      const sheet = readSheet(key);
      if (!sheet?.queued) break;
      const { statuses, base, attempted } = sheet;
      // Only for students still in the class; the server refuses the rest.
      const marks: Marks = Object.fromEntries(Object.entries(statuses).filter(([id]) => id in server));
      const marked = Object.keys(marks);
      if (marked.length === 0) return refuse(NOBODY_LEFT);

      // From here on, only marks other than these can be someone else's.
      updateSheet(key, { base: server });
      if (marked.some((id) => server[id] !== (base[id] ?? null) && server[id] !== marks[id] && server[id] !== attempted?.[id])) {
        return refuse(ALREADY_SAVED);
      }

      if (marked.some((id) => server[id] !== marks[id])) {
        updateSheet(key, { attempted: marks });
        checkSignedInAs(userId);
        const records = marked.map((studentId) => ({ studentId, status: marks[studentId] }));
        await api.post(pathFor(sessionId), { records }, { timeoutMs: TIMEOUT_MS });
      }

      const now = { ...server, ...marks };
      seen.set(key, now);
      const latest = readSheet(key);
      if (latest && !sameMarks(latest.statuses, statuses)) updateSheet(key, { base: now, attempted: undefined });
      else writeSheet(key, null);
      sent = true;
    }
  } catch (error) {
    if (!(error instanceof ApiError) || isTemporary(error)) return { state: "waiting", error };
    return refuse(error.message);
  }
  if (sent) return { state: "sent" };
  // Whoever had the turn before this one may have been refused.
  return { state: readSheet(key)?.refused ? "refused" : "gone" };
}

/** Someone else may have signed in, here or in another tab. Their name mustn't go on these marks. */
function checkSignedInAs(userId: string) {
  if (tokenUserId() !== userId) throw new ApiError(401, "Please log in again to send this.");
}

/** Worth sending again as it is, later or once signed in again. */
function isTemporary({ status }: ApiError) {
  return status === 0 || status === 401 || status === 408 || status === 429 || status >= 500;
}

/**
 * Sheets saved by the previous version don't say whose they are. They go to
 * the first person to sign in who can open the class.
 */
async function adoptOldSheets(userId: string) {
  for (const old of Object.keys(localStorage).filter((key) => key.startsWith(OLD_PREFIX))) {
    const sessionId = old.slice(OLD_PREFIX.length);
    try {
      checkSignedInAs(userId);
      await api.get(pathFor(sessionId), { timeoutMs: TIMEOUT_MS });
    } catch {
      continue;
    }
    const key = sheetKey(userId, sessionId);
    const sheet = readSheet(old);
    if (sheet && !readSheet(key)) writeSheet(key, sheet);
    localStorage.removeItem(old);
  }
}
