import type { FastifyInstance, FastifyReply } from "fastify";
import { prisma } from "../db.js";
import { asStaff } from "../auth/identity.js";
import { findOrgUnit, rosterForUnit } from "../lib/orgStructure.js";
import { remainingOf, withEffectiveStatus } from "../lib/invoices.js";
import { instituteToday } from "../lib/institute.js";

/**
 * Spreadsheet exports as CSV (UTF-8 with a BOM, so Excel opens ₹ and Hindi
 * names correctly). Cells that start with = + - @ are prefixed with ' so a
 * student named "=HYPERLINK(...)" can't become a formula in someone's Excel.
 */
function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function sendCsv(reply: FastifyReply, filename: string, rows: unknown[][]) {
  const body = "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  return reply
    .header("Content-Type", "text/csv; charset=utf-8")
    .header("Content-Disposition", `attachment; filename="${filename.replace(/[^\w.-]+/g, "-")}"`)
    .send(body);
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const day = (d: Date) => d.toISOString().slice(0, 10);
const LETTER: Record<string, string> = { PRESENT: "P", ABSENT: "A", LATE: "L", EXCUSED: "E" };

export default async function reportRoutes(fastify: FastifyInstance) {
  fastify.addHook("preHandler", fastify.authenticate);
  fastify.addHook("preHandler", fastify.requireStaff);

  // Monthly attendance register for one group: a row per student, a column
  // per class, P/A/L/E in each cell, then totals and a percentage.
  fastify.get("/attendance", async (request, reply) => {
    const staff = asStaff(request.user);
    if (staff.role === "ACCOUNTANT") return reply.code(403).send({ error: "Not allowed" });
    const { orgUnitId, month } = request.query as { orgUnitId?: string; month?: string };
    if (!orgUnitId || !month || !MONTH.test(month)) return reply.code(400).send({ error: "Choose a group and a month." });
    const unit = await findOrgUnit(orgUnitId, staff.instituteId);
    if (!unit) return reply.code(404).send({ error: "Group not found" });

    const [y, m] = month.split("-").map(Number);
    const sessions = await prisma.classSession.findMany({
      where: {
        orgUnit: { path: { startsWith: unit.path } },
        date: { gte: new Date(Date.UTC(y, m - 1, 1)), lt: new Date(Date.UTC(y, m, 1)) },
        status: { not: "CANCELLED" },
        ...(staff.role === "TEACHER" ? { course: { teacherId: staff.userId } } : {}),
      },
      include: { course: { select: { name: true } }, attendance: { select: { studentId: true, status: true } } },
      orderBy: [{ date: "asc" }, { startTime: "asc" }],
    });
    const roster = await rosterForUnit(unit);
    const header = [
      "Student",
      ...sessions.map((s) => `${day(s.date)} ${s.startTime} ${s.course?.name ?? "Class"}`),
      "Present",
      "Absent",
      "Late",
      "Excused",
      "Attendance %",
    ];
    const rows = roster
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((st) => {
        const counts = { PRESENT: 0, ABSENT: 0, LATE: 0, EXCUSED: 0 } as Record<string, number>;
        const cells = sessions.map((s) => {
          const mark = s.attendance.find((a) => a.studentId === st.id)?.status;
          if (mark) counts[mark] += 1;
          return mark ? LETTER[mark] : "";
        });
        const marked = counts.PRESENT + counts.ABSENT + counts.LATE + counts.EXCUSED;
        const pct = marked ? Math.round(((counts.PRESENT + counts.LATE) / marked) * 100) : "";
        return [st.name, ...cells, counts.PRESENT, counts.ABSENT, counts.LATE, counts.EXCUSED, pct];
      });
    return sendCsv(reply, `attendance-${unit.name}-${month}.csv`, [header, ...rows]);
  });

  // Every payment received in a date range — the collection register.
  fastify.get("/collections", { preHandler: fastify.requireOwnerOrAccountant }, async (request, reply) => {
    const staff = asStaff(request.user);
    const { from, to } = request.query as { from?: string; to?: string };
    if (!from || !to) return reply.code(400).send({ error: "Choose a date range." });
    const payments = await prisma.feePayment.findMany({
      where: {
        invoice: { student: { instituteId: staff.instituteId } },
        paidAt: { gte: new Date(`${from}T00:00:00Z`), lt: new Date(new Date(`${to}T00:00:00Z`).getTime() + 86400000) },
      },
      include: {
        recordedBy: { select: { name: true } },
        invoice: { include: { student: { select: { name: true } }, orgUnit: { select: { name: true } } } },
      },
      orderBy: { paidAt: "asc" },
    });
    const rows = payments.map((p) => [
      day(p.paidAt),
      `R-${p.paidAt.getUTCFullYear()}-${p.id.slice(-8).toUpperCase()}`,
      p.invoice.student.name,
      p.invoice.orgUnit?.name ?? "",
      p.invoice.period ?? "",
      p.method,
      Number(p.amount).toFixed(2),
      p.recordedBy?.name ?? (p.method === "ONLINE" ? "Online" : ""),
      p.notes ?? "",
    ]);
    const total = payments.reduce((s, p) => s + Number(p.amount), 0).toFixed(2);
    return sendCsv(reply, `collections-${from}-to-${to}.csv`, [
      ["Date", "Receipt", "Student", "Group", "Period", "Method", "Amount", "Recorded by", "Notes"],
      ...rows,
      [],
      ["Total", "", "", "", "", "", total],
    ]);
  });

  // What is still owed, per invoice, with overdue worked out for today.
  fastify.get("/dues", { preHandler: fastify.requireOwnerOrAccountant }, async (request, reply) => {
    const staff = asStaff(request.user);
    const { orgUnitId } = request.query as { orgUnitId?: string };
    let pathFilter = {};
    if (orgUnitId) {
      const unit = await findOrgUnit(orgUnitId, staff.instituteId);
      if (!unit) return reply.code(404).send({ error: "Group not found" });
      pathFilter = { orgUnit: { path: { startsWith: unit.path } } };
    }
    const today = await instituteToday(staff.instituteId);
    const invoices = await prisma.feeInvoice.findMany({
      where: { student: { instituteId: staff.instituteId }, status: { in: ["PENDING", "PARTIAL", "OVERDUE"] }, ...pathFilter },
      include: { payments: true, student: { select: { name: true, guardianName: true, guardianPhone: true } }, orgUnit: { select: { name: true } } },
      orderBy: [{ dueDate: "asc" }],
    });
    const rows = invoices
      .map((i) => withEffectiveStatus(i, today))
      .map((i) => [
        i.student.name,
        i.student.guardianName ?? "",
        i.student.guardianPhone ?? "",
        i.orgUnit?.name ?? "",
        i.period ?? "",
        day(i.dueDate),
        Number(i.amount).toFixed(2),
        remainingOf(i).toFixed(2),
        i.status,
      ]);
    return sendCsv(reply, `dues-${day(today)}.csv`, [
      ["Student", "Guardian", "Guardian phone", "Group", "Period", "Due date", "Amount", "Balance", "Status"],
      ...rows,
    ]);
  });
}
