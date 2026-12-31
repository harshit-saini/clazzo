import { useCallback, useEffect } from "react";
import { useAuth } from "../auth/AuthContext";
import { adoptOldSheets, flushAttendanceQueue, useQueuedCount } from "../lib/attendanceQueue";
import { useToast } from "./ToastContext";

/** How often waiting sheets are tried again, in case it's the server that's down and not the connection. */
const RETRY_MS = 20_000;

/** Mounted once for staff: sends attendance waiting on this device as soon as the server can be reached. */
export function AttendanceSync() {
  const { identity } = useAuth();
  const showToast = useToast();
  const userId = identity?.kind === "STAFF" ? identity.id : null;
  const waiting = useQueuedCount(userId);
  const anyWaiting = waiting > 0;

  const send = useCallback(async () => {
    if (!userId) return;
    const { sent, refused } = await flushAttendanceQueue(userId);
    if (sent.length) showToast(`Attendance saved on this device for ${sent.length} class${sent.length === 1 ? "" : "es"} has now been sent.`);
    // The class's own page says why.
    const elsewhere = refused.filter((sessionId) => !window.location.pathname.endsWith(`/${sessionId}`)).length;
    if (elsewhere) showToast(`${elsewhere} attendance sheet${elsewhere === 1 ? "" : "s"} couldn't be sent — open the class to check it.`, "error");
  }, [userId, showToast]);

  useEffect(() => {
    if (!userId) return;
    adoptOldSheets(userId);
    send();
    window.addEventListener("online", send);
    return () => window.removeEventListener("online", send);
  }, [userId, send]);

  useEffect(() => {
    if (!anyWaiting) return;
    const timer = window.setInterval(send, RETRY_MS);
    return () => window.clearInterval(timer);
  }, [anyWaiting, send]);

  if (!anyWaiting) return null;
  return (
    <div className="offline-banner sync-banner" role="status">
      {waiting} attendance sheet{waiting === 1 ? " is" : "s are"} saved on this device and will be sent when you're online.
    </div>
  );
}
