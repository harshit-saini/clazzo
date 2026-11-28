import { useEffect, useState } from "react";
import { useAuth } from "../auth/AuthContext";
import { flushAttendanceQueue, onQueueChange, queuedCount } from "../lib/attendanceQueue";
import { useToast } from "./ToastContext";

/** Mounted once for staff: sends offline-saved attendance as soon as the device is back online. */
export function AttendanceSync() {
  const { identity } = useAuth();
  const showToast = useToast();
  const isStaff = identity?.kind === "STAFF";
  const [waiting, setWaiting] = useState(() => queuedCount());

  useEffect(() => onQueueChange(() => setWaiting(queuedCount())), []);

  useEffect(() => {
    if (!isStaff) return;
    let cancelled = false;
    async function run() {
      const { sent, failed } = await flushAttendanceQueue();
      if (cancelled) return;
      if (sent) showToast(`Attendance saved offline for ${sent} class${sent === 1 ? "" : "es"} has now been sent.`);
      if (failed) showToast(`${failed} offline attendance sheet${failed === 1 ? "" : "s"} couldn't be sent — open the class to check it.`, "error");
    }
    run();
    window.addEventListener("online", run);
    const timer = window.setInterval(run, 60_000);
    return () => {
      cancelled = true;
      window.removeEventListener("online", run);
      window.clearInterval(timer);
    };
  }, [isStaff, showToast]);

  if (!isStaff || waiting === 0) return null;
  return (
    <div className="offline-banner sync-banner" role="status">
      {waiting} attendance sheet{waiting === 1 ? " is" : "s are"} saved on this device and will be sent when you're online.
    </div>
  );
}
