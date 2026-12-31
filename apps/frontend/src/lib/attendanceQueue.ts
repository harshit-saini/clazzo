import { api, ApiError } from "./api";

/**
 * Attendance marked without a connection is kept in localStorage under
 * `clazzo_att_draft_<sessionId>` with `queued: true`. The mark page sends it
 * when the network returns *while it is open*; this module does the same
 * from anywhere in the app, so a teacher who saved offline and moved on to
 * another page (or closed and reopened the app) still gets it delivered.
 */

const PREFIX = "clazzo_att_draft_";
const EVENT = "clazzo:attendance-queue";

interface StoredDraft {
  statuses: Record<string, string>;
  queued: boolean;
}

export function draftKey(sessionId: string) {
  return `${PREFIX}${sessionId}`;
}

function readAll(): { sessionId: string; draft: StoredDraft }[] {
  const out: { sessionId: string; draft: StoredDraft }[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(PREFIX)) continue;
      const draft = JSON.parse(localStorage.getItem(key) ?? "null") as StoredDraft | null;
      if (draft?.queued) out.push({ sessionId: key.slice(PREFIX.length), draft });
    }
  } catch {
    /* storage unavailable */
  }
  return out;
}

export function queuedCount(): number {
  return readAll().length;
}

/** Let the UI (badge, toasts) know the queue changed. */
export function announceQueueChange() {
  window.dispatchEvent(new Event(EVENT));
}

export function onQueueChange(fn: () => void) {
  window.addEventListener(EVENT, fn);
  window.addEventListener("storage", fn);
  return () => {
    window.removeEventListener(EVENT, fn);
    window.removeEventListener("storage", fn);
  };
}

// A roster whose mark page is open is that page's to send (it holds the
// live edits); the background sync leaves it alone until the page closes.
const openSessions = new Set<string>();

export function claimSession(sessionId: string) {
  openSessions.add(sessionId);
  return () => {
    openSessions.delete(sessionId);
    // Leaving the page with a queued roster: try to deliver it right away.
    void flushAttendanceQueue();
  };
}

let flushing = false;

/**
 * Sends every queued roster. A draft is removed only once the server has
 * accepted it; a network failure or an expired sign-in leaves it queued for
 * next time, and a rejection (e.g. the student list changed) un-queues it so the teacher can
 * fix it on the page instead of it retrying forever.
 */
export async function flushAttendanceQueue(): Promise<{ sent: number; failed: number }> {
  if (flushing || !navigator.onLine) return { sent: 0, failed: 0 };
  flushing = true;
  let sent = 0;
  let failed = 0;
  try {
    for (const { sessionId, draft } of readAll()) {
      if (openSessions.has(sessionId)) continue;
      try {
        await api.post(`/api/sessions/${sessionId}/attendance`, {
          records: Object.entries(draft.statuses).map(([studentId, status]) => ({ studentId, status })),
        });
        localStorage.removeItem(draftKey(sessionId));
        sent += 1;
      } catch (err) {
        // Offline, or signed out meanwhile: keep it queued for next time.
        if (err instanceof ApiError && (err.isNetworkError || err.status === 401)) break;
        localStorage.setItem(draftKey(sessionId), JSON.stringify({ ...draft, queued: false }));
        failed += 1;
      }
    }
  } finally {
    flushing = false;
    if (sent || failed) announceQueueChange();
  }
  return { sent, failed };
}
