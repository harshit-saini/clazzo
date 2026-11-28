import { Prisma, type NotificationKind } from "@prisma/client";
import { prisma } from "../db.js";
import { sendMessage, toE164 } from "../messaging/twilio.js";
import { addDays, hourIn, todayIn } from "./dates.js";
import { remainingOf } from "./invoices.js";
import { ensurePaymentLink, onlinePaymentsAvailable } from "./payments.js";

function fmtDate(d: Date) {
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

function fmtTime(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
}

const rupees = (v: Prisma.Decimal | number | string) => `₹${Number(v).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/**
 * Sends one message to a student's guardian and records it. The dedupe key
 * is claimed *before* sending (unique column), so concurrent or repeated
 * triggers for the same event can never send it twice.
 */
export async function notifyGuardian(input: {
  instituteId: string;
  studentId: string;
  kind: NotificationKind;
  body: string;
  templateVars?: string[];
  dedupeKey?: string;
  /** Override the recipient (used by "send a test message"). */
  toOverride?: string;
}): Promise<{ status: string; error?: string }> {
  const [institute, student] = await Promise.all([
    prisma.institute.findUniqueOrThrow({ where: { id: input.instituteId }, select: { notifyChannel: true } }),
    input.toOverride ? null : prisma.student.findUnique({ where: { id: input.studentId }, select: { guardianPhone: true } }),
  ]);
  const to = toE164(input.toOverride ?? student?.guardianPhone);
  const channel = institute.notifyChannel;

  let row;
  try {
    row = await prisma.notification.create({
      data: {
        instituteId: input.instituteId,
        studentId: input.toOverride ? null : input.studentId,
        channel,
        kind: input.kind,
        to: to ?? (input.toOverride ?? student?.guardianPhone ?? ""),
        body: input.body,
        status: to ? "LOGGED" : "SKIPPED",
        error: to ? null : "No valid guardian phone number on file",
        dedupeKey: input.dedupeKey,
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return { status: "DUPLICATE" };
    throw err;
  }
  if (!to) return { status: "SKIPPED", error: row.error ?? undefined };

  const result = await sendMessage({ channel, to, body: input.body, kind: input.kind, templateVars: input.templateVars });
  await prisma.notification.update({
    where: { id: row.id },
    data:
      result.status === "SENT"
        ? { status: "SENT", providerId: result.providerId }
        : result.status === "FAILED"
          ? { status: "FAILED", error: result.error }
          : { status: "LOGGED" },
  });
  return { status: result.status, error: result.status === "FAILED" ? result.error : undefined };
}

/** Never let a notification problem fail (or slow down) the request that triggered it. */
export function inBackground(task: () => Promise<unknown>) {
  setImmediate(() => {
    task().catch((err) => console.error("[notify] background task failed:", err));
  });
}

/** After attendance is saved: tell the guardian of each student newly marked absent. */
export async function notifyAbsences(sessionId: string, studentIds: string[]) {
  if (studentIds.length === 0) return;
  const session = await prisma.classSession.findUniqueOrThrow({
    where: { id: sessionId },
    include: { orgUnit: { include: { institute: true } }, course: { select: { name: true } } },
  });
  const institute = session.orgUnit.institute;
  if (!institute.notifyAbsence) return;
  const students = await prisma.student.findMany({ where: { id: { in: studentIds } }, select: { id: true, name: true } });
  const subject = session.course?.name ?? "class";
  for (const s of students) {
    await notifyGuardian({
      instituteId: institute.id,
      studentId: s.id,
      kind: "ABSENCE",
      body: `${institute.name}: ${s.name} was marked absent from ${subject} (${session.orgUnit.name}) on ${fmtDate(session.date)} at ${fmtTime(session.startTime)}. Please contact the institute if this is a mistake.`,
      templateVars: [s.name, subject, `${fmtDate(session.date)} ${fmtTime(session.startTime)}`, institute.name],
      dedupeKey: `absence:${sessionId}:${s.id}`,
    });
  }
}

/** After classes are cancelled (one session, or a holiday): tell each affected guardian once per day. */
export async function notifyCancellations(sessionIds: string[]) {
  if (sessionIds.length === 0) return;
  const { rosterForSession } = await import("./orgStructure.js");
  const sessions = await prisma.classSession.findMany({
    where: { id: { in: sessionIds } },
    include: { orgUnit: { include: { institute: true } }, course: { select: { name: true } } },
    orderBy: { startTime: "asc" },
  });
  // studentId+date → the cancelled classes, so a holiday is one message, not five.
  const perStudentDay = new Map<string, { instituteId: string; instituteName: string; studentId: string; name: string; date: Date; classes: string[] }>();
  for (const session of sessions) {
    const institute = session.orgUnit.institute;
    if (!institute.notifyCancellations) continue;
    const roster = await rosterForSession(session);
    for (const st of roster) {
      const key = `${st.id}:${session.date.toISOString().slice(0, 10)}`;
      const entry = perStudentDay.get(key) ?? {
        instituteId: institute.id,
        instituteName: institute.name,
        studentId: st.id,
        name: st.name,
        date: session.date,
        classes: [],
      };
      entry.classes.push(`${session.course?.name ?? "Class"} ${fmtTime(session.startTime)}`);
      perStudentDay.set(key, entry);
    }
  }
  for (const [key, e] of perStudentDay) {
    await notifyGuardian({
      instituteId: e.instituteId,
      studentId: e.studentId,
      kind: "CANCELLATION",
      body: `${e.instituteName}: ${e.name}'s ${e.classes.length === 1 ? "class" : "classes"} on ${fmtDate(e.date)} ${e.classes.length === 1 ? "is" : "are"} cancelled (${e.classes.join(", ")}).`,
      templateVars: [e.name, fmtDate(e.date), e.classes.join(", "), e.instituteName],
      dedupeKey: `cancel:${key}:${e.classes.join("|")}`,
    });
  }
}

/** Reminders go out once the institute's local clock reaches this hour. */
const REMINDER_HOUR = 9;
const DUE_SOON_DAYS = 3;
const OVERDUE_DAYS = [1, 7];

/**
 * Fee reminders: 3 days before the due date, then 1 and 7 days after it is
 * missed. Each (invoice, stage) is sent once — the dedupe key guarantees it
 * even though this runs every half hour.
 */
export async function runFeeReminders(now = new Date()) {
  const institutes = await prisma.institute.findMany({ where: { notifyFeeReminders: true } });
  let sent = 0;
  for (const institute of institutes) {
    if (hourIn(institute.timezone, now) < REMINDER_HOUR) continue;
    const today = todayIn(institute.timezone, now);
    const stages: { kind: NotificationKind; date: Date; key: string }[] = [
      { kind: "FEE_DUE", date: addDays(today, DUE_SOON_DAYS), key: "due" },
      ...OVERDUE_DAYS.map((n) => ({ kind: "FEE_OVERDUE" as const, date: addDays(today, -n), key: `overdue${n}` })),
    ];
    for (const stage of stages) {
      const invoices = await prisma.feeInvoice.findMany({
        where: {
          dueDate: stage.date,
          status: { in: ["PENDING", "PARTIAL", "OVERDUE"] },
          student: { instituteId: institute.id, isActive: true },
        },
        include: { payments: true, student: { select: { id: true, name: true } } },
      });
      for (const inv of invoices) {
        const owed = remainingOf(inv);
        if (owed.lte(0)) continue;
        let link = "";
        if (onlinePaymentsAvailable(institute)) {
          try {
            link = (await ensurePaymentLink(inv.id)).url;
          } catch (err) {
            console.error("[notify] could not create payment link:", err);
          }
        }
        const when = fmtDate(inv.dueDate);
        const body =
          stage.kind === "FEE_DUE"
            ? `${institute.name}: ${rupees(owed)} fee for ${inv.student.name} is due on ${when}.${link ? ` Pay online: ${link}` : ""}`
            : `${institute.name}: ${rupees(owed)} fee for ${inv.student.name} was due on ${when} and is now overdue.${link ? ` Pay online: ${link}` : ""}`;
        const result = await notifyGuardian({
          instituteId: institute.id,
          studentId: inv.student.id,
          kind: stage.kind,
          body,
          templateVars: [inv.student.name, rupees(owed), when, link || institute.name],
          dedupeKey: `fee:${stage.key}:${inv.id}`,
        });
        if (result.status !== "DUPLICATE") sent += 1;
      }
    }
  }
  return sent;
}

let timer: NodeJS.Timeout | null = null;

/** Runs the fee-reminder sweep every 30 minutes in this process. */
export function startNotificationScheduler() {
  if (timer || process.env.DISABLE_SCHEDULER === "1") return;
  const tick = () => runFeeReminders().catch((err) => console.error("[notify] fee reminder sweep failed:", err));
  timer = setInterval(tick, 30 * 60 * 1000);
  timer.unref();
  setTimeout(tick, 15_000).unref();
}
