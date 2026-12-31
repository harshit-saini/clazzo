import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api, ApiError } from "../../lib/api";
import { useAuth } from "../../auth/AuthContext";
import { useApiData } from "../../lib/useApiData";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { formatDate, formatTimeRange } from "../../lib/format";
import { AsyncState } from "../../components/AsyncState";
import { PageHeader } from "../../components/PageHeader";
import { useToast } from "../../components/ToastContext";
import {
  isQueued,
  rosterLoaded,
  sameMarks,
  saveSheet,
  sheetKey,
  useSeenMarks,
  useSheet,
  writeSheet,
  type Marks,
  type ServerMarks,
  type Status,
} from "../../lib/attendanceQueue";

interface RosterRow {
  studentId: string;
  studentName: string;
  status: Status | null;
  markedAt: string | null;
}

interface SessionInfo {
  date: string;
  startTime: string;
  endTime: string;
  orgUnit: { id: string; name: string };
  course: { id: string; name: string } | null;
}

interface AttendanceData {
  sessionId: string;
  session: SessionInfo;
  roster: RosterRow[];
}

const STATUSES: { status: Status; label: string; short: string; key: string }[] = [
  { status: "PRESENT", label: "Present", short: "P", key: "p" },
  { status: "ABSENT", label: "Absent", short: "A", key: "a" },
  { status: "LATE", label: "Late", short: "L", key: "l" },
  { status: "EXCUSED", label: "Excused", short: "E", key: "e" },
];

export function AttendanceMarkPage() {
  const { sessionId = "" } = useParams<{ sessionId: string }>();
  const { identity } = useAuth();
  const userId = identity?.id ?? "";
  const key = sheetKey(userId, sessionId);

  const { data, loading, error, reload } = useApiData(async () => {
    const load = () => api.get<Omit<AttendanceData, "sessionId">>(`/api/sessions/${sessionId}/attendance`);
    const wasQueued = isQueued(key);
    let result = await load();
    // A waiting sheet was sent while this loaded, so this may be from before it.
    if (wasQueued && !isQueued(key)) result = await load();
    rosterLoaded(key, Object.fromEntries(result.roster.map((r) => [r.studentId, r.status])));
    return { sessionId, ...result };
  }, [sessionId, key]);
  const loaded = data?.sessionId === sessionId ? data : null;
  useDocumentTitle(loaded ? `Attendance — ${loaded.session.orgUnit.name}` : "Attendance");

  return (
    // Failing to refresh doesn't take away a class that's already open.
    <AsyncState loading={loading} error={loaded ? null : error} data={loaded} onRetry={reload} backTo="/dashboard" backLabel="Back to dashboard">
      {(d) => <MarkSheet key={sessionId} userId={userId} sessionId={sessionId} data={d} onSent={reload} />}
    </AsyncState>
  );
}

function MarkSheet({
  userId,
  sessionId,
  data,
  onSent,
}: {
  userId: string;
  sessionId: string;
  data: AttendanceData;
  /** Another tab has sent or discarded the sheet that was waiting. */
  onSent: () => void;
}) {
  const { session, roster } = data;
  const navigate = useNavigate();
  const showToast = useToast();
  const key = sheetKey(userId, sessionId);
  const sheet = useSheet(key);
  const seen = useSeenMarks(key);

  // What the server has, and what's marked here on top of it. A student who
  // has left the class since is dropped.
  const newer = sheet?.refused ? sheet.base : seen;
  const server = useMemo<ServerMarks>(
    () => Object.fromEntries(roster.map((r) => [r.studentId, newer?.[r.studentId] ?? r.status])),
    [roster, newer]
  );
  const baseline = useMemo<Marks>(() => Object.fromEntries(roster.map((r) => [r.studentId, server[r.studentId] ?? "PRESENT"])), [roster, server]);
  const draft = useMemo<Marks>(
    () => Object.fromEntries(roster.map((r) => [r.studentId, sheet?.statuses[r.studentId] ?? baseline[r.studentId]])),
    [roster, sheet, baseline]
  );
  const alreadyMarked = Object.values(server).some((status) => status !== null);
  // Someone who joined the class after it was marked, say.
  const anyUnmarked = Object.values(server).some((status) => status === null);
  const dirty = !sameMarks(draft, baseline);
  const queued = sheet?.queued ?? false;
  const refused = sheet?.refused;

  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Marks found here on opening the page, not made on it.
  const [touched, setTouched] = useState(false);
  const restored = sheet !== null && !touched;

  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  // A waiting sheet that goes without this tab having sent it.
  const before = useRef({ queued, seen });
  useEffect(() => {
    if (before.current.queued && !sheet && seen === before.current.seen) onSent();
    before.current = { queued, seen };
  }, [sheet, queued, seen, onSent]);

  // Warn before closing the tab with marks that haven't been saved.
  const unsaved = dirty && !queued;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  async function save() {
    if (busy || nothingToSave) return;
    setBusy(true);
    setTouched(true);
    setSaveError(null);
    const result = await saveSheet(userId, sessionId, { statuses: draft, base: sheet?.base ?? server });
    if (result.state === "sent") {
      showToast("Attendance saved.");
      if (open.current) navigate("/dashboard");
      return;
    }
    if (result.state === "refused" && !open.current) {
      showToast("Attendance couldn't be saved — open the class to check it.", "error");
    }
    if (result.state === "waiting") {
      const status = result.error instanceof ApiError ? result.error.status : 0;
      const problem = !navigator.onLine
        ? "You're offline."
        : status === 0
          ? "We can't reach Clazzo right now."
          : status === 401
            ? "You're not signed in any more."
            : "Clazzo couldn't save this right now.";
      const until = status === 401 ? "you sign in again" : "you're connected again, even if you leave this page";
      setSaveError(`${problem} Your marks are kept on this device and will be sent when ${until}.`);
    }
    setBusy(false);
  }

  function mark(statuses: Marks) {
    setTouched(true);
    // Nothing left to keep once they're back to how they were. A sheet that's
    // waiting always is: everyone present looks unchanged on an unmarked class.
    const unchanged = !queued && !refused && sameMarks(statuses, baseline);
    writeSheet(key, unchanged ? null : { queued: false, base: server, ...sheet, statuses });
  }

  function set(studentId: string, status: Status) {
    mark({ ...draft, [studentId]: status });
  }

  function markAll(status: Status) {
    mark(Object.fromEntries(roster.map((r) => [r.studentId, status])));
  }

  function discardDraft() {
    writeSheet(key, null);
    setSaveError(null);
  }

  const nothingToSave = !dirty && !anyUnmarked && !sheet;

  // Leaves room for the bar: its height depends on the message in it.
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => {
      root.style.setProperty("--bar-space", `${el.offsetHeight + (parseFloat(getComputedStyle(el).bottom) || 0) + 12}px`);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--bar-space");
    };
  }, []);

  const tally = STATUSES.map((s) => ({ ...s, count: Object.values(draft).filter((v) => v === s.status).length }));

  return (
    <div>
      <PageHeader
        breadcrumbs={[
          { label: "Dashboard", to: "/dashboard" },
          { label: session.orgUnit.name, to: `/dashboard/structure/${session.orgUnit.id}` },
          { label: "Attendance" },
        ]}
        title={alreadyMarked ? "Edit attendance" : "Mark attendance"}
        subtitle={`${session.course?.name ?? "Whole group"} · ${session.orgUnit.name} · ${formatDate(session.date)} · ${formatTimeRange(session.startTime, session.endTime)}`}
      />

      {alreadyMarked && !dirty && (
        <p className="banner banner-info" role="status">
          Attendance was already saved for this class. Change anyone below and save to update it.
        </p>
      )}
      {(restored || refused) && (
        <div className="banner banner-warning" role="status">
          <span>
            {refused
              ? "These marks couldn't be saved."
              : queued
                ? "These marks are waiting to be sent."
                : "We restored the marks you hadn't saved yet."}
          </span>{" "}
          <button type="button" className="btn btn-ghost btn-sm" onClick={discardDraft} disabled={busy}>
            Discard them
          </button>
        </div>
      )}

      {roster.length === 0 ? (
        <p className="banner banner-info">Nobody is on this class's roster yet. Enrol students in the group or subject first.</p>
      ) : (
        <>
          <div className="row" style={{ marginBottom: 14, flexWrap: "wrap" }}>
            <span className="text-muted" style={{ fontSize: 13 }}>Everyone starts as Present — change the exceptions. Mark all as:</span>
            {STATUSES.map((s) => (
              <button key={s.status} type="button" className="btn btn-secondary btn-sm" onClick={() => markAll(s.status)}>
                {s.label}
              </button>
            ))}
          </div>
          <p className="text-muted" style={{ fontSize: 12.5, margin: "0 0 12px" }}>
            Keyboard: focus a student and press P, A, L or E.
          </p>

          <ul className="stack" style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {roster.map((row) => (
              <li
                key={row.studentId}
                className="att-row"
                onKeyDown={(e) => {
                  if (e.ctrlKey || e.metaKey || e.altKey) return;
                  if ((e.target as HTMLElement).tagName === "INPUT" && !["p", "a", "l", "e"].includes(e.key.toLowerCase())) return;
                  const match = STATUSES.find((s) => s.key === e.key.toLowerCase());
                  if (match) {
                    e.preventDefault();
                    set(row.studentId, match.status);
                  }
                }}
              >
                <div className="att-name">
                  {row.studentName}
                  {server[row.studentId] === draft[row.studentId] && <span className="tag tag-outline">Saved</span>}
                  {alreadyMarked && server[row.studentId] === null && <span className="tag tag-outline">Not marked yet</span>}
                  {refused && server[row.studentId] && server[row.studentId] !== draft[row.studentId] && (
                    <span className="tag tag-warning">
                      Saved as {STATUSES.find((s) => s.status === server[row.studentId])?.label.toLowerCase()}
                    </span>
                  )}
                </div>
                <fieldset className="att-options">
                  <legend className="sr-only">Attendance for {row.studentName}</legend>
                  {STATUSES.map((s) => (
                    <label key={s.status} className="att-opt">
                      <input
                        type="radio"
                        name={`status-${row.studentId}`}
                        checked={draft[row.studentId] === s.status}
                        onChange={() => set(row.studentId, s.status)}
                        aria-label={`${s.label}: ${row.studentName}`}
                      />
                      <span className="att-full" aria-hidden="true">{s.label}</span>
                      <span className="att-short" aria-hidden="true">{s.short}</span>
                    </label>
                  ))}
                </fieldset>
              </li>
            ))}
          </ul>

          <div className="sticky-bar" ref={bar}>
            {/* In the bar, not below the list: the bar is on screen from
                anywhere in the roster, the end of the page usually isn't. */}
            {(refused || (queued && saveError)) && <p className="form-error" role="alert">{refused ?? saveError}</p>}
            <div role="status" aria-live="polite" style={{ fontSize: 13 }}>
              {tally.map((t) => (
                <span key={t.status} style={{ marginRight: 12 }}>
                  <strong>{t.count}</strong> {t.label.toLowerCase()}
                </span>
              ))}
              {dirty && <span className="tag tag-warning">Unsaved changes</span>}
            </div>
            {/* Not `disabled`, which would lose the keyboard's place while saving. */}
            <button type="button" className="btn btn-primary" onClick={save} aria-disabled={busy || nothingToSave}>
              {busy ? "Saving…" : queued ? "Send now" : alreadyMarked ? "Update attendance" : "Save attendance"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
