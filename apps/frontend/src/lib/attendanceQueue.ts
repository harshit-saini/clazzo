import { useMemo, useSyncExternalStore } from "react";
import { api, ApiError, tokenUserId } from "./api";
import { formatDate, formatTimeRange } from "./format";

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

/** A mark the server has. */
export interface SavedMark {
  status: Status;
  /** When it was made, which also tells it apart from the marks before and after it. */
  markedAt: string;
  /** Made by whoever is signed in. */
  mine: boolean;
}
/** Null for a student nobody has marked. */
export type ServerMarks = Record<string, SavedMark | null>;

export interface RosterRow {
  studentId: string;
  studentName: string;
  status: Status | null;
  markedAt: string | null;
  mine: boolean;
}

export interface AttendanceReply {
  session: {
    date: string;
    startTime: string;
    endTime: string;
    orgUnit: { id: string; name: string };
    course: { id: string; name: string } | null;
  };
  roster: RosterRow[];
}

export interface Sheet {
  /** Which class it's for, in words. */
  title?: string;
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
  /** The server has it, but for the marks of this many students who aren't in the class any more. */
  | { state: "sent"; left: number }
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

const ALREADY_SAVED = "Different marks are already saved for this class.";
const NOBODY_LEFT = "None of the students you marked are in this class any more.";

/** Sheets belong to whoever marked them, so nobody else's sign-in sends or shows them. */
export function sheetKey(userId: string, sessionId: string) {
  return `${PREFIX}${userId}_${sessionId}`;
}

const pathFor = (sessionId: string) => `/api/sessions/${sessionId}/attendance`;

export function loadAttendance(sessionId: string, timeoutMs?: number) {
  return api.get<AttendanceReply>(pathFor(sessionId), { timeoutMs });
}

export function classTitle({ course, orgUnit, date, startTime, endTime }: AttendanceReply["session"]) {
  return `${course?.name ?? "Whole group"} · ${orgUnit.name} · ${formatDate(date)} · ${formatTimeRange(startTime, endTime)}`;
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
function writeSheet(key: string, sheet: Sheet | null) {
  overflow.delete(key);
  if (sheet) {
    noteMarks(key, sheet.base);
    try {
      localStorage.setItem(key, JSON.stringify(sheet));
    } catch {
      localStorage.removeItem(key);
      overflow.set(key, JSON.stringify(sheet));
    }
  } else {
    localStorage.removeItem(key);
  }
  changed();
}

/** Removes a sheet that's done with, or that nobody wants. Other tabs learn from it what the server has. */
export function removeSheet(key: string) {
  writeSheet(key, { statuses: {}, queued: false, base: seen.get(key) ?? {} });
  writeSheet(key, null);
}

/** Changes a stored sheet without losing marks made in the meantime. */
function updateSheet(key: string, changes: Partial<Sheet>) {
  const sheet = readSheet(key);
  if (sheet) writeSheet(key, { ...sheet, ...changes });
}

function changed() {
  window.dispatchEvent(new Event(EVENT));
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
  return useMemo(() => {
    const sheet = parse(raw);
    // An empty one is on its way out: see `removeSheet`.
    return sheet && Object.keys(sheet.statuses).length > 0 ? sheet : null;
  }, [raw]);
}

function isQueued(key: string) {
  return readSheet(key)?.queued ?? false;
}

function sheetsOf(userId: string) {
  const prefix = sheetKey(userId, "");
  return [...new Set([...Object.keys(localStorage), ...overflow.keys()])]
    .filter((key) => key.startsWith(prefix))
    .map((key) => ({ key, sessionId: key.slice(prefix.length), sheet: readSheet(key) }));
}

// ── What the server has ──────────────────────────────────────────────────

/**
 * The newest mark this tab knows of for each student. They come from loading a
 * class and from sending one, here or in another tab, and can arrive in any
 * order.
 */
const seen = new Map<string, ServerMarks>();

function newest(a: SavedMark | null | undefined, b: SavedMark | null | undefined) {
  return (b?.markedAt ?? "") > (a?.markedAt ?? "") ? (b ?? null) : (a ?? null);
}

function noteMarks(key: string, marks: ServerMarks) {
  const known = seen.get(key) ?? {};
  const news = Object.entries(marks).filter(([id, mark]) => !(id in known) || newest(known[id], mark) !== known[id]);
  if (news.length) seen.set(key, { ...known, ...Object.fromEntries(news) });
}

// Before any `subscribe`, so that it has run by the time they look.
window.addEventListener("storage", (e) => {
  if (e.key?.startsWith(PREFIX)) noteMarks(e.key, parse(e.newValue)?.base ?? {});
});

function serverMarks(roster: RosterRow[]): ServerMarks {
  return Object.fromEntries(
    roster.map(({ studentId, status, markedAt, mine }) => [studentId, status && markedAt ? { status, markedAt, mine } : null])
  );
}

/** What the server has for everyone on a roster, which may have been loaded a while ago. */
export function useServerMarks(key: string, roster: RosterRow[]): ServerMarks {
  const known = useSyncExternalStore(subscribe, () => seen.get(key));
  return useMemo(() => {
    const loaded = serverMarks(roster);
    return Object.fromEntries(Object.keys(loaded).map((id) => [id, newest(loaded[id], known?.[id])]));
  }, [roster, known]);
}

function sameMarks(a: Marks = {}, b: Marks) {
  const ids = Object.keys(a);
  return ids.length === Object.keys(b).length && ids.every((id) => a[id] === b[id]);
}

/** Ends "Attendance saved…" when some of it had nobody to go to. */
export function exceptLeft(left: number) {
  return left ? `, except for ${left} student${left === 1 ? " who isn't" : "s who aren't"} in the class any more` : "";
}

/** Whether marks are no different from how the class page would start out. */
function isUnchanged(statuses: Marks, server: ServerMarks) {
  return Object.entries(statuses).every(([id, status]) => id in server && status === (server[id]?.status ?? "PRESENT"));
}

// ── Marking ──────────────────────────────────────────────────────────────

/** Brings what's kept for a class up to date when its page has loaded it. */
export function classLoaded(userId: string, sessionId: string, { session, roster }: AttendanceReply) {
  const key = sheetKey(userId, sessionId);
  noteMarks(key, serverMarks(roster));
  adoptOldSheet(userId, sessionId, classTitle(session));
  const sheet = readSheet(key);
  if (sheet?.refused) updateSheet(key, { base: seen.get(key) });
  else if (sheet && !sheet.queued) {
    // Marks that weren't saved, but are what the class has now anyway.
    const inClass = Object.fromEntries(roster.flatMap(({ studentId: id }) => (sheet.statuses[id] ? [[id, sheet.statuses[id]]] : [])));
    if (isUnchanged(inClass, seen.get(key) ?? {})) removeSheet(key);
  }
  changed();
}

/** Keeps marks as they're made, along with any another tab has for students who aren't on this one's roster. */
export function keepMarks(key: string, title: string, marks: Marks) {
  const sheet = readSheet(key);
  const server = seen.get(key) ?? {};
  const statuses = { ...sheet?.statuses, ...marks };
  // Nothing left to keep once they're back to how they were. A sheet that's
  // waiting always is: everyone present looks unchanged on an unmarked class.
  if (!sheet?.queued && !sheet?.refused && isUnchanged(statuses, server)) removeSheet(key);
  else writeSheet(key, { queued: false, base: server, ...sheet, title, statuses });
}

// ── Waiting and refused ──────────────────────────────────────────────────

// Classes being saved right now. They aren't "waiting" unless that fails, so
// the banner doesn't flash up on every save.
const saving = new Set<string>();

/** How many sheets are waiting on this device to be sent. */
export function useQueuedCount(userId: string | null) {
  return useSyncExternalStore(subscribe, () =>
    userId ? sheetsOf(userId).filter(({ key, sheet }) => sheet?.queued && !saving.has(key)).length + oldSheetsFor(userId).length : 0
  );
}

/** The class whose page is showing its marks, and why they were refused if they were. */
let openKey: string | null = null;

export function setOpenClass(key: string | null) {
  openKey = key;
  changed();
}

export interface RefusedSheet {
  key: string;
  sessionId: string;
  title?: string;
  reason: string;
}

function refusedSheets(userId: string): RefusedSheet[] {
  const refused = sheetsOf(userId).flatMap(({ key, sessionId, sheet }) =>
    sheet?.refused && key !== openKey ? [{ key, sessionId, title: sheet.title, reason: sheet.refused }] : []
  );
  const old = oldSheets().flatMap((sessionId) => {
    const reason = cantOpen.get(sheetKey(userId, sessionId));
    return reason ? [{ key: OLD_PREFIX + sessionId, sessionId, reason }] : [];
  });
  return [...refused, ...old];
}

/** Sheets the server wouldn't take, except on the class page that's already showing it. */
export function useRefusedSheets(userId: string | null): RefusedSheet[] {
  const json = useSyncExternalStore(subscribe, () => JSON.stringify(userId ? refusedSheets(userId) : []));
  return useMemo(() => JSON.parse(json), [json]);
}

// ── Sending ──────────────────────────────────────────────────────────────

/** Queues marks and sends them. Carries on if the page is closed meanwhile. */
export async function saveMarks(userId: string, sessionId: string, title: string, marks: Marks): Promise<SendResult> {
  const key = sheetKey(userId, sessionId);
  saving.add(key);
  try {
    const sheet = readSheet(key);
    // What they were refused over counts as seen now, if this page shows it.
    const shown = Object.entries(sheet?.base ?? {}).filter(([id]) => id in marks || !sheet?.refused);
    writeSheet(key, {
      ...sheet,
      base: sheet ? Object.fromEntries(shown) : (seen.get(key) ?? {}),
      title,
      statuses: { ...sheet?.statuses, ...marks },
      queued: true,
      refused: undefined,
    });
    return await sendSheet(userId, sessionId);
  } finally {
    saving.delete(key);
    changed();
  }
}

let flushing = false;

/** Sends every sheet this person has waiting. Says how many went, and how many students' marks couldn't. */
export async function flushAttendanceQueue(userId: string) {
  let sent = 0;
  let left = 0;
  if (flushing || !navigator.onLine) return { sent, left };
  flushing = true;
  try {
    await adoptOldSheets(userId);
    for (const { sessionId, sheet } of sheetsOf(userId)) {
      if (!sheet?.queued) continue;
      const result = await sendSheet(userId, sessionId);
      if (result.state !== "sent") continue;
      sent += 1;
      left += result.left;
    }
  } finally {
    flushing = false;
  }
  return { sent, left };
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
  let left = 0;
  let beaten = false;
  let roster: RosterRow[] | undefined;
  try {
    // More than once if more is marked while a sheet is on its way.
    while (isQueued(key)) {
      checkSignedInAs(userId);
      roster ??= (await loadAttendance(sessionId, TIMEOUT_MS)).roster;
      const server = serverMarks(roster);

      // Read now, not before: it may have been changed or discarded meanwhile.
      const sheet = readSheet(key);
      if (!sheet?.queued) break;
      const { statuses, base, attempted } = sheet;
      // Only for students still in the class; the server refuses the rest.
      const marked = Object.keys(statuses).filter((id) => id in server);
      const different = marked.filter((id) => server[id]?.status !== statuses[id]);
      // Not what these marks were made on top of, nor what was sent from here.
      const unseen = different.some((id) => {
        const mark = server[id];
        return mark && mark.markedAt !== base[id]?.markedAt && !(mark.mine && mark.status === attempted?.[id]);
      });
      updateSheet(key, { base: server });
      if (marked.length === 0) return refuse(NOBODY_LEFT);
      if (unseen) return refuse(ALREADY_SAVED);
      if (different.length > 0) {
        updateSheet(key, { attempted: statuses });
        checkSignedInAs(userId);
        const records = marked.map((studentId) => ({
          studentId,
          status: statuses[studentId],
          replaces: server[studentId]?.markedAt ?? null,
        }));
        try {
          const reply = await api.post<Partial<AttendanceReply>>(pathFor(sessionId), { records }, { timeoutMs: TIMEOUT_MS });
          roster = reply.roster;
        } catch (error) {
          // Someone saved the class just before this. Look at what they saved.
          if (beaten || !(error instanceof ApiError) || error.status !== 409) throw error;
          beaten = true;
          roster = undefined;
          continue;
        }
        // The previous version of the server doesn't say how the class is now.
        roster ??= (await loadAttendance(sessionId, TIMEOUT_MS)).roster;
      }
      sent = true;
      left = Object.keys(statuses).length - marked.length;

      const now = serverMarks(roster);
      noteMarks(key, now);
      const latest = readSheet(key);
      if (!latest || sameMarks(latest.statuses, statuses)) {
        removeSheet(key);
        break;
      }
      // The marks made meanwhile were made on top of what was just sent, but
      // not on top of anything someone else saved at the same time.
      const theirs = (id: string) => now[id]?.mine === false && now[id]?.markedAt !== server[id]?.markedAt;
      updateSheet(key, { base: Object.fromEntries(Object.keys(now).map((id) => [id, theirs(id) ? (server[id] ?? null) : now[id]])) });
      roster = undefined;
    }
  } catch (error) {
    if (!(error instanceof ApiError) || isTemporary(error)) return { state: "waiting", error };
    return refuse(error.message);
  }
  if (sent) return { state: "sent", left };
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

// ── Sheets from the previous version ─────────────────────────────────────

/** Why someone can't open a class with an old sheet. It's kept, as it may be someone else's. */
const cantOpen = new Map<string, string>();

/** Classes with an old sheet waiting to be sent. They don't say whose they are. */
function oldSheets() {
  return Object.keys(localStorage)
    .filter((key) => key.startsWith(OLD_PREFIX) && isQueued(key))
    .map((key) => key.slice(OLD_PREFIX.length));
}

function oldSheetsFor(userId: string) {
  return oldSheets().filter((sessionId) => !cantOpen.has(sheetKey(userId, sessionId)));
}

/** They go to the first person to sign in who can open the class. */
async function adoptOldSheets(userId: string) {
  for (const sessionId of oldSheetsFor(userId)) {
    if (readSheet(sheetKey(userId, sessionId))) continue;
    try {
      checkSignedInAs(userId);
      const { session } = await loadAttendance(sessionId, TIMEOUT_MS);
      adoptOldSheet(userId, sessionId, classTitle(session));
    } catch (error) {
      if (error instanceof ApiError && !isTemporary(error)) {
        cantOpen.set(sheetKey(userId, sessionId), error.message);
        changed();
      }
    }
  }
}

function adoptOldSheet(userId: string, sessionId: string, title: string) {
  const key = sheetKey(userId, sessionId);
  const old = OLD_PREFIX + sessionId;
  const sheet = readSheet(old);
  // One that's there already goes first.
  if (!sheet || readSheet(key)) return;
  localStorage.removeItem(old);
  writeSheet(key, { ...sheet, title });
}
