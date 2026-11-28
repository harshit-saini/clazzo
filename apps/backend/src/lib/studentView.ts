import { prisma } from "../db.js";
import { lineageIds } from "./orgStructure.js";
import { remainingOf, isPastDue, withEffectiveStatus } from "./invoices.js";
import { addDays, todayIn } from "./dates.js";
import { logoUrlFor } from "./institute.js";
import { onlinePaymentsAvailable } from "./payments.js";

/// Subjects a student actually takes at one institute: every course on a
/// unit they're enrolled in or any ancestor, minus electives not opted into.
export async function coursesForStudent(studentId: string, units: { path: string }[]) {
  const applicableUnitIds = [...new Set(units.flatMap((u) => lineageIds(u.path)))];
  if (applicableUnitIds.length === 0) return [];

  const [courses, electivePicks] = await Promise.all([
    prisma.course.findMany({
      where: { orgUnitId: { in: applicableUnitIds }, isActive: true },
      include: {
        teacher: { select: { id: true, name: true } },
        orgUnit: { select: { id: true, name: true } },
        scheduleSlots: { orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }] },
      },
      orderBy: { name: "asc" },
    }),
    prisma.courseEnrollment.findMany({ where: { studentId }, select: { courseId: true } }),
  ]);

  const optedIn = new Set(electivePicks.map((p) => p.courseId));
  return courses.filter((c) => c.enrollmentMode !== "SELECTED" || optedIn.has(c.id));
}

const instituteSelect = {
  id: true,
  name: true,
  type: true,
  timezone: true,
  logoUpdatedAt: true,
  onlinePaymentsEnabled: true,
} as const;

type InstituteRow = { id: string; name: string; type: string; timezone: string; logoUpdatedAt: Date | null; onlinePaymentsEnabled: boolean };

export function publicInstitute(i: InstituteRow) {
  return { id: i.id, name: i.name, type: i.type, timezone: i.timezone, logoUrl: logoUrlFor(i), onlinePayments: onlinePaymentsAvailable(i) };
}

/** The at-a-glance card for one student: groups, overdue amount, attendance %. */
export async function studentSummary(studentId: string) {
  const s = await prisma.student.findUniqueOrThrow({
    where: { id: studentId },
    include: {
      institute: { select: instituteSelect },
      enrollments: { where: { status: "ACTIVE" }, include: { orgUnit: { select: { id: true, name: true } } } },
      invoices: { where: { status: { not: "CANCELLED" } }, include: { payments: true } },
    },
  });
  const today = todayIn(s.institute.timezone);
  const overdueAmount = s.invoices
    .filter((inv) => isPastDue(inv, today))
    .reduce((sum, inv) => sum + Number(remainingOf(inv)), 0)
    .toFixed(2);
  const dueAmount = s.invoices
    .filter((inv) => inv.status !== "PAID")
    .reduce((sum, inv) => sum + Number(remainingOf(inv)), 0)
    .toFixed(2);
  const rows = await prisma.attendance.findMany({
    where: { studentId, classSession: { status: { not: "CANCELLED" } } },
    select: { status: true },
  });
  const present = rows.filter((r) => r.status === "PRESENT" || r.status === "LATE").length;
  return {
    id: s.id,
    name: s.name,
    institute: publicInstitute(s.institute),
    groups: s.enrollments.map((e) => e.orgUnit),
    consentStatus: s.consentStatus,
    overdueAmount,
    dueAmount,
    attendancePercent: rows.length ? Math.round((present / rows.length) * 100) : null,
  };
}

/** Everything about one student at their institute: subjects, timetable, per-subject attendance, invoices. */
export async function studentDetail(studentId: string) {
  const s = await prisma.student.findUniqueOrThrow({
    where: { id: studentId },
    include: {
      institute: { select: instituteSelect },
      enrollments: { where: { status: "ACTIVE" }, include: { orgUnit: { select: { id: true, name: true, path: true } } } },
      invoices: { where: { status: { not: "CANCELLED" } }, include: { payments: true }, orderBy: { dueDate: "desc" } },
    },
  });
  const units = s.enrollments.map((e) => e.orgUnit);
  const courses = await coursesForStudent(s.id, units);
  const attendanceRows = await prisma.attendance.findMany({
    where: { studentId: s.id },
    select: { status: true, classSession: { select: { courseId: true } } },
  });
  const byCourse = new Map<string, { present: number; total: number }>();
  for (const row of attendanceRows) {
    const key = row.classSession.courseId ?? "__unsubjected__";
    const e = byCourse.get(key) ?? { present: 0, total: 0 };
    e.total += 1;
    if (row.status === "PRESENT" || row.status === "LATE") e.present += 1;
    byCourse.set(key, e);
  }
  const today = todayIn(s.institute.timezone);
  return {
    student: { id: s.id, name: s.name, consentStatus: s.consentStatus },
    institute: publicInstitute(s.institute),
    groups: units.map((u) => ({ id: u.id, name: u.name })),
    courses: courses.map((c) => ({
      courseId: c.id,
      name: c.name,
      teacher: c.teacher,
      group: c.orgUnit,
      schedule: c.scheduleSlots,
      attendance: byCourse.get(c.id) ?? { present: 0, total: 0 },
    })),
    invoices: s.invoices.map((i) => {
      const inv = withEffectiveStatus(i, today);
      return {
        id: inv.id,
        amount: inv.amount,
        dueDate: inv.dueDate,
        status: inv.status,
        period: inv.period,
        notes: inv.notes,
        remaining: remainingOf(inv).toFixed(2),
        payments: inv.payments.map((p) => ({ id: p.id, amount: p.amount, method: p.method, paidAt: p.paidAt })),
      };
    }),
  };
}

/**
 * One month of a student's classes for a calendar: every non-cancelled
 * session they were on, with their mark (or null if not marked yet), plus
 * cancelled days so the calendar can show "no class".
 */
export async function attendanceMonth(studentId: string, month: string, opts: { teacherId?: string } = {}) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw Object.assign(new Error("month must be YYYY-MM"), { statusCode: 400 });
  const [y, m] = month.split("-").map(Number);
  const range = { gte: new Date(Date.UTC(y, m - 1, 1)), lt: new Date(Date.UTC(y, m, 1)) };
  const rows = await prisma.attendance.findMany({
    where: {
      studentId,
      classSession: { date: range, ...(opts.teacherId ? { course: { teacherId: opts.teacherId } } : {}) },
    },
    include: { classSession: { include: { course: { select: { id: true, name: true } } } } },
    orderBy: [{ classSession: { date: "asc" } }, { classSession: { startTime: "asc" } }],
  });
  return {
    month,
    items: rows.map((r) => ({
      date: r.classSession.date.toISOString().slice(0, 10),
      status: r.status,
      sessionStatus: r.classSession.status,
      subject: r.classSession.course?.name ?? "Class",
      startTime: r.classSession.startTime,
      endTime: r.classSession.endTime,
    })),
  };
}

/** The next 7 days of classes for one student (institute-local "today"). */
export async function upcomingForStudent(studentId: string) {
  const s = await prisma.student.findUniqueOrThrow({
    where: { id: studentId },
    include: {
      institute: { select: { id: true, name: true, timezone: true } },
      enrollments: { where: { status: "ACTIVE" }, include: { orgUnit: { select: { path: true } } } },
      courseEnrollments: { select: { courseId: true } },
    },
  });
  const unitIds = [...new Set(s.enrollments.flatMap((e) => lineageIds(e.orgUnit.path)))];
  if (unitIds.length === 0) return [];
  const today = todayIn(s.institute.timezone);
  const optedIn = new Set(s.courseEnrollments.map((c) => c.courseId));
  const sessions = await prisma.classSession.findMany({
    where: { orgUnitId: { in: unitIds }, date: { gte: today, lt: addDays(today, 7) } },
    include: {
      orgUnit: { select: { name: true } },
      course: { select: { id: true, name: true, enrollmentMode: true, teacher: { select: { name: true } } } },
    },
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });
  return sessions
    .filter((x) => !x.course || x.course.enrollmentMode !== "SELECTED" || optedIn.has(x.course.id))
    .map((x) => ({
      id: x.id,
      date: x.date,
      startTime: x.startTime,
      endTime: x.endTime,
      status: x.status,
      subject: x.course?.name ?? "Class",
      teacher: x.course?.teacher?.name ?? null,
      group: x.orgUnit.name,
      institute: { id: s.institute.id, name: s.institute.name },
    }));
}

/** A printable receipt for one payment. */
export async function receiptFor(paymentId: string) {
  const p = await prisma.feePayment.findUnique({
    where: { id: paymentId },
    include: {
      recordedBy: { select: { name: true } },
      invoice: {
        include: {
          payments: true,
          orgUnit: { select: { name: true } },
          student: { include: { institute: { select: { ...instituteSelect } } } },
        },
      },
    },
  });
  if (!p) return null;
  const inv = p.invoice;
  return {
    receiptNumber: `R-${p.paidAt.getUTCFullYear()}-${p.id.slice(-8).toUpperCase()}`,
    payment: { id: p.id, amount: p.amount, method: p.method, paidAt: p.paidAt, notes: p.notes, recordedBy: p.recordedBy?.name ?? null },
    invoice: {
      id: inv.id,
      amount: inv.amount,
      dueDate: inv.dueDate,
      period: inv.period,
      group: inv.orgUnit?.name ?? null,
      paidToDate: inv.payments.reduce((s, x) => s + Number(x.amount), 0).toFixed(2),
      remaining: remainingOf(inv).toFixed(2),
    },
    student: { id: inv.student.id, name: inv.student.name, guardianName: inv.student.guardianName },
    institute: publicInstitute(inv.student.institute),
    studentInstituteId: inv.student.instituteId,
    studentId: inv.studentId,
  };
}
