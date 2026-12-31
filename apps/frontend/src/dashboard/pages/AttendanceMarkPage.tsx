import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ApiError } from "../../lib/api";
import { useAuth } from "../../auth/AuthContext";
import { useApiData } from "../../lib/useApiData";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { AsyncState } from "../../components/AsyncState";
import { PageHeader } from "../../components/PageHeader";
import { useToast } from "../../components/ToastContext";
import {
  classLoaded,
  classTitle,
  exceptLeft,
  keepMarks,
  loadAttendance,
  removeSheet,
  saveMarks,
  setOpenClass,
  sheetKey,
  useServerMarks,
  useSheet,
  type AttendanceReply,
  type Marks,
  type Status,
} from "../../lib/attendanceQueue";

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
  const { data, loading, error, reload } = useApiData(async () => ({ sessionId, ...(await loadAttendance(sessionId)) }), [sessionId, userId]);
  const loaded = data?.sessionId === sessionId ? data : null;
  // It may be about someone who joined since this page loaded.
  const refused = Boolean(useSheet(sheetKey(userId, sessionId))?.refused);
  useEffect(() => {
    if (refused) reload();
  }, [refused, reload]);
  useDocumentTitle(loaded ? `Attendance — ${loaded.session.orgUnit.name}` : "Attendance");

  return (
    // Failing to refresh doesn't take away a class that's already open.
    <AsyncState loading={loading} error={loaded ? null : error} data={loaded} onRetry={reload} backTo="/dashboard" backLabel="Back to dashboard">
      {(d) => <MarkSheet key={sessionId} userId={userId} sessionId={sessionId} data={d} />}
    </AsyncState>
  );
}

function MarkSheet({ userId, sessionId, data }: { userId: string; sessionId: string; data: AttendanceReply }) {
  const { session, roster } = data;
  const navigate = useNavigate();
  const showToast = useToast();
  const key = sheetKey(userId, sessionId);
  const title = classTitle(session);

  useLayoutEffect(() => classLoaded(userId, sessionId, data), [userId, sessionId, data]);
  // While this page shows a sheet that was refused, the notice above it needn't.
  useLayoutEffect(() => {
    setOpenClass(key);
    return () => setOpenClass(null);
  }, [key]);

  // What the server has, and what's marked here on top of it.
  const sheet = useSheet(key);
  const server = useServerMarks(key, roster);
  const draft = useMemo<Marks>(
    () => Object.fromEntries(roster.map(({ studentId: id }) => [id, sheet?.statuses[id] ?? server[id]?.status ?? "PRESENT"])),
    [roster, sheet, server]
  );
  const alreadyMarked = Object.values(server).some(Boolean);
  // Someone who joined the class after it was marked, say.
  const anyUnmarked = !Object.values(server).every(Boolean);
  const dirty = roster.some(({ studentId: id }) => draft[id] !== (server[id]?.status ?? "PRESENT"));
  const queued = sheet?.queued ?? false;
  const refused = sheet?.refused;
  const conflict = refused && roster.some(({ studentId: id }) => server[id] && server[id]?.status !== draft[id]);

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
    const result = await saveMarks(userId, sessionId, title, draft);
    if (result.state === "sent") {
      showToast(`Attendance saved${exceptLeft(result.left)}.`);
      if (open.current) navigate("/dashboard");
      return;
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

  function mark(marks: Marks) {
    setTouched(true);
    keepMarks(key, title, marks);
  }

  function set(studentId: string, status: Status) {
    mark({ ...draft, [studentId]: status });
  }

  function markAll(status: Status) {
    mark(Object.fromEntries(roster.map((r) => [r.studentId, status])));
  }

  function discardDraft() {
    removeSheet(key);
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
        subtitle={title}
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
              ? // The bar says why, but isn't there without a roster.
                `These marks couldn't be saved.${roster.length === 0 ? ` ${refused}` : ""}`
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
                  {server[row.studentId]?.status === draft[row.studentId] && <span className="tag tag-outline">Saved</span>}
                  {alreadyMarked && !server[row.studentId] && <span className="tag tag-outline">Not marked yet</span>}
                  {refused && server[row.studentId] && server[row.studentId]?.status !== draft[row.studentId] && (
                    <span className="tag tag-warning">
                      Saved as {STATUSES.find((s) => s.status === server[row.studentId]?.status)?.label.toLowerCase()}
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
            {refused && (
              <p className="form-error" role="alert">
                {refused}
                {conflict && " Save to use the marks shown here, or discard them to keep what's there."}
              </p>
            )}
            {queued && saveError && <p className="form-error" role="alert">{saveError}</p>}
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
