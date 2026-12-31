import type { Attendance } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { asStaff } from "../auth/identity.js";
import { logAudit } from "../lib/audit.js";
import { findOrgUnit, rosterForSession, studentIdsVisibleToTeacher } from "../lib/orgStructure.js";
import { toDateOnly } from "../lib/dates.js";
import { instituteToday } from "../lib/institute.js";
import { inBackground, notifyAbsences } from "../lib/notify.js";

const markAttendanceSchema = z.object({
  records: z
    .array(
      z.object({
        studentId: z.string(),
        status: z.enum(["PRESENT", "ABSENT", "LATE", "EXCUSED"]),
        /** `markedAt` of the mark this one replaces, as last seen by whoever is saving, or null for
         * none. It isn't replaced if it has changed since. Older versions of the app don't say. */
        replaces: z.string().nullable().optional(),
      })
    )
    .min(1),
});

/// A TEACHER may only touch a session tied to a course they teach.
/// Course-less (homeroom/daily-attendance) sessions have no per-teacher
/// owner in the schema — until a unit-level teacher assignment exists,
/// only OWNER can mark/view those rather than opening them to every
/// teacher institute-wide.
function staffCanAccessSession(
  staff: { role: string; userId: string },
  session: { course: { teacherId: string | null } | null }
): boolean {
  if (staff.role === "OWNER") return true;
  if (staff.role !== "TEACHER") return false;
  return session.course?.teacherId === staff.userId;
}

/** One row per student on a class's roster, with a null status for anyone not marked yet. */
function rosterRows(roster: { id: string; name: string }[], marks: Attendance[], userId: string) {
  const marked = new Map(marks.map((a) => [a.studentId, a] as const));
  return roster.map((student) => {
    const mark = marked.get(student.id);
    return {
      studentId: student.id,
      studentName: student.name,
      status: mark?.status ?? null,
      markedAt: mark?.markedAt ?? null,
      /** Whether the person asking made this mark. */
      mine: mark?.markedById === userId,
    };
  });
}

export default async function attendanceRoutes(fastify: FastifyInstance) {
  fastify.addHook("preHandler", fastify.authenticate);
  fastify.addHook("preHandler", fastify.requireStaff);

  // Returns one row per student on the session's roster, defaulting to null
  // status for students who haven't been marked yet this session. The roster
  // is the subject's students when the session has a course, otherwise
  // everyone in the group (daily/homeroom attendance).
  fastify.get("/sessions/:sessionId/attendance", async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const staff = asStaff(request.user);

    const session = await prisma.classSession.findUnique({
      where: { id: sessionId },
      include: {
        orgUnit: true,
        course: { select: { id: true, name: true, teacherId: true } },
        attendance: true,
      },
    });
    if (!session || session.orgUnit.instituteId !== staff.instituteId) {
      return reply.code(404).send({ error: "Not found" });
    }
    if (!staffCanAccessSession(staff, session)) {
      return reply.code(403).send({ error: "You don't teach this class" });
    }

    return {
      session: {
        date: session.date,
        startTime: session.startTime,
        endTime: session.endTime,
        orgUnit: { id: session.orgUnit.id, name: session.orgUnit.name },
        course: session.course ? { id: session.course.id, name: session.course.name } : null,
      },
      roster: rosterRows(await rosterForSession(session), session.attendance, staff.userId),
    };
  });

  fastify.post("/sessions/:sessionId/attendance", async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const body = markAttendanceSchema.parse(request.body);
    const records = [...new Map(body.records.map((r) => [r.studentId, r])).values()];

    const staff = asStaff(request.user);
    const session = await prisma.classSession.findUnique({
      where: { id: sessionId },
      include: { orgUnit: true, course: { select: { teacherId: true } } },
    });
    if (!session || session.orgUnit.instituteId !== staff.instituteId) {
      return reply.code(404).send({ error: "Not found" });
    }
    if (!staffCanAccessSession(staff, session)) {
      return reply.code(403).send({ error: "You don't teach this class" });
    }

    const roster = await rosterForSession(session);
    const rosterIds = new Set(roster.map((s) => s.id));
    if (records.some((r) => !rosterIds.has(r.studentId))) {
      return reply.code(400).send({ error: "One or more students are not on this session's roster" });
    }

    const saved = await prisma.$transaction(async (tx) => {
      // Saves for a class take turns, so each one is checked against what is really there.
      const [locked] = await tx.$queryRaw<{ status: string }[]>`SELECT "status" FROM "ClassSession" WHERE "id" = ${sessionId} FOR UPDATE`;
      if (locked?.status === "CANCELLED") return "cancelled";
      const before = new Map(
        (await tx.attendance.findMany({ where: { classSessionId: sessionId } })).map((a) => [a.studentId, a] as const)
      );
      const changes = records.filter((r) => before.get(r.studentId)?.status !== r.status);
      const unseen = changes.some(({ studentId, replaces }) => {
        const mark = before.get(studentId);
        return mark && replaces !== undefined && mark.markedAt.toISOString() !== replaces;
      });
      if (unseen) return "changed";

      // Later than every mark before it, so `markedAt` always tells which of two is newer.
      const latest = Math.max(0, ...[...before.values()].map((a) => a.markedAt.getTime()));
      const mark = { markedById: staff.userId, markedAt: new Date(Math.max(Date.now(), latest + 1)) };
      await tx.attendance.createMany({
        data: changes
          .filter((r) => !before.has(r.studentId))
          .map((r) => ({ classSessionId: sessionId, studentId: r.studentId, status: r.status, ...mark })),
      });
      for (const status of new Set(changes.map((r) => r.status))) {
        const studentIds = changes.filter((r) => r.status === status && before.has(r.studentId)).map((r) => r.studentId);
        await tx.attendance.updateMany({ where: { classSessionId: sessionId, studentId: { in: studentIds } }, data: { status, ...mark } });
      }
      // Only a change *to* absent triggers a guardian message — re-saving a
      // roster (or correcting someone to present) must not re-notify.
      const newlyAbsent = changes.filter((r) => r.status === "ABSENT").map((r) => r.studentId);
      return { newlyAbsent, marks: await tx.attendance.findMany({ where: { classSessionId: sessionId } }) };
    });
    if (saved === "cancelled") {
      return reply.code(400).send({ error: "This class was cancelled." });
    }
    if (saved === "changed") {
      return reply.code(409).send({ error: "Someone else has changed this class's attendance since you opened it." });
    }

    await logAudit({
      actor: staff,
      instituteId: staff.instituteId,
      action: "attendance.mark",
      entityType: "ClassSession",
      entityId: sessionId,
      metadata: { count: records.length, statuses: records.map((r) => r.status) },
    });

    inBackground(() => notifyAbsences(sessionId, saved.newlyAbsent));

    return reply.send({ marked: records.length, roster: rosterRows(roster, saved.marks, staff.userId) });
  });

  // A student's attendance history across every group and subject. A
  // TEACHER only gets this for a student on the roster of a course they
  // teach. Paginated (default 50, max 500) so a student's history can't
  // grow into an unbounded response over multiple terms.
  fastify.get("/students/:studentId/attendance", async (request, reply) => {
    const { studentId } = request.params as { studentId: string };
    const staff = asStaff(request.user);
    const { take: takeRaw, skip: skipRaw } = request.query as { take?: string; skip?: string };
    const take = Math.min(Math.max(Number.parseInt(takeRaw ?? "", 10) || 50, 1), 500);
    const skip = Math.max(Number.parseInt(skipRaw ?? "", 10) || 0, 0);

    const student = await prisma.student.findFirst({
      where: { id: studentId, instituteId: staff.instituteId },
    });
    if (!student) return reply.code(404).send({ error: "Not found" });

    if (staff.role === "TEACHER") {
      const visibleIds = await studentIdsVisibleToTeacher(staff.userId, staff.instituteId);
      if (!visibleIds.has(studentId)) return reply.code(404).send({ error: "Not found" });
    }

    const where = { studentId };
    const [items, total] = await Promise.all([
      prisma.attendance.findMany({
        where,
        include: {
          classSession: {
            include: {
              orgUnit: { select: { id: true, name: true } },
              course: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: { classSession: { date: "desc" } },
        take,
        skip,
      }),
      prisma.attendance.count({ where }),
    ]);

    return { items, total };
  });

  // Roll-up of one student's attendance for the staff profile page: overall
  // %, per-subject %, so a teacher chasing an absence sees the pattern
  // without paging through every session. LATE counts as present, matching
  // the student portal. Same visibility rules as the history above, and an
  // ACCOUNTANT has no attendance role.
  fastify.get("/students/:studentId/attendance-summary", async (request, reply) => {
    const { studentId } = request.params as { studentId: string };
    const staff = asStaff(request.user);
    if (staff.role === "ACCOUNTANT") return reply.code(403).send({ error: "Not allowed" });

    const student = await prisma.student.findFirst({ where: { id: studentId, instituteId: staff.instituteId } });
    if (!student) return reply.code(404).send({ error: "Not found" });

    if (staff.role === "TEACHER") {
      const visibleIds = await studentIdsVisibleToTeacher(staff.userId, staff.instituteId);
      if (!visibleIds.has(studentId)) return reply.code(404).send({ error: "Not found" });
    }

    const rows = await prisma.attendance.findMany({
      where: { studentId, classSession: { status: { not: "CANCELLED" } } },
      select: {
        status: true,
        classSession: { select: { course: { select: { id: true, name: true } } } },
      },
    });

    const bySubject = new Map<string, { name: string; present: number; total: number }>();
    let present = 0;
    for (const row of rows) {
      const isPresent = row.status === "PRESENT" || row.status === "LATE";
      if (isPresent) present += 1;
      const key = row.classSession.course?.id ?? "__group__";
      const entry = bySubject.get(key) ?? { name: row.classSession.course?.name ?? "Whole group", present: 0, total: 0 };
      entry.total += 1;
      if (isPresent) entry.present += 1;
      bySubject.set(key, entry);
    }

    return {
      overall: { present, total: rows.length, percent: rows.length ? Math.round((present / rows.length) * 100) : null },
      subjects: [...bySubject.values()].map((e) => ({
        ...e,
        percent: e.total ? Math.round((e.present / e.total) * 100) : null,
      })),
    };
  });

  // How a group (and everything inside it) has been attending: a week-by-week
  // trend plus the students who need a conversation. A TEACHER is limited to
  // sessions of subjects they teach; homeroom sessions are owner-only, as in
  // staffCanAccessSession. An ACCOUNTANT has no attendance role.
  fastify.get("/units/:unitId/attendance-summary", async (request, reply) => {
    const { unitId } = request.params as { unitId: string };
    const staff = asStaff(request.user);
    if (staff.role === "ACCOUNTANT") return reply.code(403).send({ error: "Not allowed" });

    const unit = await findOrgUnit(unitId, staff.instituteId);
    if (!unit) return reply.code(404).send({ error: "Not found" });

    const { from, to } = request.query as { from?: string; to?: string };
    const end = to ? toDateOnly(new Date(to)) : await instituteToday(staff.instituteId);
    const start = from ? toDateOnly(new Date(from)) : new Date(end.getTime() - 55 * 24 * 60 * 60 * 1000);

    const rows = await prisma.attendance.findMany({
      where: {
        classSession: {
          status: { not: "CANCELLED" },
          date: { gte: start, lte: end },
          orgUnit: { instituteId: staff.instituteId, path: { startsWith: unit.path } },
          ...(staff.role === "TEACHER" ? { course: { teacherId: staff.userId } } : {}),
        },
      },
      select: {
        status: true,
        studentId: true,
        student: { select: { name: true } },
        classSession: { select: { date: true } },
      },
    });

    const weekStart = (d: Date) => {
      const day = d.getUTCDay();
      const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((day + 6) % 7)));
      return monday.toISOString().slice(0, 10);
    };

    const weeks = new Map<string, { present: number; total: number }>();
    const students = new Map<string, { name: string; present: number; total: number }>();
    let present = 0;
    for (const row of rows) {
      const isPresent = row.status === "PRESENT" || row.status === "LATE";
      if (isPresent) present += 1;

      const w = weeks.get(weekStart(row.classSession.date)) ?? { present: 0, total: 0 };
      w.total += 1;
      if (isPresent) w.present += 1;
      weeks.set(weekStart(row.classSession.date), w);

      const s = students.get(row.studentId) ?? { name: row.student.name, present: 0, total: 0 };
      s.total += 1;
      if (isPresent) s.present += 1;
      students.set(row.studentId, s);
    }

    const pct = (p: number, t: number) => (t ? Math.round((p / t) * 100) : null);

    return {
      from: start,
      to: end,
      overall: { present, total: rows.length, percent: pct(present, rows.length) },
      weeks: [...weeks.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([weekOf, w]) => ({ weekOf, ...w, percent: pct(w.present, w.total) })),
      lowest: [...students.entries()]
        .map(([id, s]) => ({ studentId: id, ...s, percent: pct(s.present, s.total) }))
        .filter((s) => s.total >= 3)
        .sort((a, b) => (a.percent ?? 100) - (b.percent ?? 100))
        .slice(0, 5),
    };
  });
}
