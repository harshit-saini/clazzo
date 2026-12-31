import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import {
  exceptLeft,
  flushAttendanceQueue,
  removeSheet,
  useQueuedCount,
  useRefusedSheets,
  type RefusedSheet,
} from "../lib/attendanceQueue";
import { ConfirmModal } from "./ConfirmModal";
import { useToast } from "./ToastContext";

/** How often waiting sheets are tried again, in case it's the server that's down and not the connection. */
const RETRY_MS = 20_000;

/**
 * Mounted once for staff: sends attendance waiting on this device as soon as
 * the server can be reached, and says so for as long as any of it can't be sent.
 */
export function AttendanceSync() {
  const { identity } = useAuth();
  const showToast = useToast();
  const userId = identity?.kind === "STAFF" ? identity.id : null;
  const waiting = useQueuedCount(userId);
  const refused = useRefusedSheets(userId);
  const anyWaiting = waiting > 0;

  const send = useCallback(async () => {
    if (!userId) return;
    const { sent, left } = await flushAttendanceQueue(userId);
    if (sent) showToast(`Attendance saved on this device for ${sent} class${sent === 1 ? "" : "es"} has now been sent${exceptLeft(left)}.`);
  }, [userId, showToast]);

  useEffect(() => {
    if (!userId) return;
    send();
    window.addEventListener("online", send);
    return () => window.removeEventListener("online", send);
  }, [userId, send]);

  useEffect(() => {
    if (!anyWaiting) return;
    const timer = window.setInterval(send, RETRY_MS);
    return () => window.clearInterval(timer);
  }, [anyWaiting, send]);

  return (
    <>
      {anyWaiting && (
        <div className="offline-banner sync-banner" role="status">
          {waiting} attendance sheet{waiting === 1 ? " is" : "s are"} saved on this device and will be sent when you're online.
        </div>
      )}
      {refused.map((sheet) => (
        <RefusedNotice key={sheet.key} sheet={sheet} />
      ))}
    </>
  );
}

function RefusedNotice({ sheet }: { sheet: RefusedSheet }) {
  const [confirming, setConfirming] = useState(false);
  // Only sheets from the previous version have no title, and they may be someone else's.
  const marks = sheet.title ? `Attendance you marked (${sheet.title})` : "Attendance marked on this device for a class";
  return (
    <>
      <div className="banner banner-warning" role="status" style={{ alignItems: "center", marginBottom: 16 }}>
        <span style={{ flex: "1 1 260px" }}>
          <strong>{marks} couldn't be saved.</strong> {sheet.reason}
        </span>
        <Link className="btn btn-secondary btn-sm" to={`/dashboard/attendance/${sheet.sessionId}`}>
          Open the class
        </Link>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirming(true)}>
          Discard the marks
        </button>
      </div>
      {confirming && (
        <ConfirmModal
          title="Discard these marks?"
          body={`${marks} will be deleted from this device. Whatever is already saved for the class stays as it is.`}
          confirmLabel="Discard them"
          variant="danger"
          onConfirm={() => removeSheet(sheet.key)}
          onClose={() => setConfirming(false)}
        />
      )}
    </>
  );
}
