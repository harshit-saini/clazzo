import { Prisma, type FeePayment, type InvoiceStatus } from "@prisma/client";
import { prisma } from "../db.js";
import { todayIn } from "./dates.js";
import { lineageIds } from "./orgStructure.js";

type DbClient = typeof prisma | Prisma.TransactionClient;

/**
 * Which of these students are already billed for a month, as far as `unit` is
 * concerned. Billing a group bills everyone in the groups inside it, so a
 * student billed through a group above or inside this one counts as billed
 * here too. Unrelated groups don't count: a student taking both JEE and NEET
 * pays for both. One-off invoices have no period and never count.
 */
export async function billedStudentIds(
  unit: { path: string },
  period: string,
  studentIds: string[],
  db: DbClient = prisma
): Promise<Set<string>> {
  const invoices = await db.feeInvoice.findMany({
    where: {
      period,
      status: { not: "CANCELLED" },
      studentId: { in: studentIds },
      OR: [{ orgUnitId: { in: lineageIds(unit.path) } }, { orgUnit: { path: { startsWith: unit.path } } }],
    },
    select: { studentId: true },
  });
  return new Set(invoices.map((i) => i.studentId));
}

/**
 * Makes invoice runs for one institute take turns until the transaction ends.
 * Two people pressing "Create" together would otherwise both see the same
 * students as unbilled and bill them twice.
 */
export async function lockInvoiceRuns(instituteId: string, tx: Prisma.TransactionClient) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`invoice-run:${instituteId}`}))`;
}

/**
 * Recomputes an invoice's status from the sum of its payments vs. its amount
 * and due date. Accepts a transaction client so callers that create a
 * payment and recalculate status in the same request can do both atomically.
 */
export async function recalculateInvoiceStatus(invoiceId: string, db: DbClient = prisma, today: Date = todayIn()) {
  const invoice = await db.feeInvoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: { payments: true },
  });

  // A voided invoice stays voided no matter what payments/edits follow.
  if (invoice.status === "CANCELLED") return "CANCELLED" as const;

  const paid = invoice.payments.reduce(
    (sum: Prisma.Decimal, p: FeePayment) => sum.plus(p.amount),
    new Prisma.Decimal(0)
  );

  let status: "PENDING" | "PARTIAL" | "PAID" | "OVERDUE";
  if (paid.gte(invoice.amount)) {
    status = "PAID";
  } else if (paid.gt(0)) {
    status = "PARTIAL";
  } else if (invoice.dueDate < today) {
    status = "OVERDUE";
  } else {
    status = "PENDING";
  }

  if (status !== invoice.status) {
    await db.feeInvoice.update({ where: { id: invoiceId }, data: { status } });
  }

  return status;
}

/**
 * The stored `status` only changes when a payment is recorded, so an invoice
 * nobody has paid stays PENDING forever after its due date — the Overdue
 * filter, chips and tags then never showed the people who actually owe
 * money. Overdue is therefore decided at read time: anything still owing
 * (PENDING / PARTIAL / OVERDUE) whose due date is before today.
 */
/** `today` is the institute-local date key (see lib/institute.ts instituteToday). */
export function isPastDue(invoice: { status: InvoiceStatus; dueDate: Date }, today: Date): boolean {
  if (invoice.status === "PAID" || invoice.status === "CANCELLED") return false;
  return invoice.dueDate < today;
}

export function withEffectiveStatus<T extends { status: InvoiceStatus; dueDate: Date }>(invoice: T, today: Date): T {
  return isPastDue(invoice, today) ? { ...invoice, status: "OVERDUE" as const } : invoice;
}

/** Prisma `where` fragment matching the effective status above, in the DB. */
export function effectiveStatusWhere(status: string, today: Date): Prisma.FeeInvoiceWhereInput {
  switch (status) {
    case "OVERDUE":
      return { status: { in: ["PENDING", "PARTIAL", "OVERDUE"] }, dueDate: { lt: today } };
    case "PENDING":
      return { status: { in: ["PENDING", "OVERDUE"] }, dueDate: { gte: today } };
    case "PARTIAL":
      return { status: "PARTIAL", dueDate: { gte: today } };
    case "PAID":
      return { status: "PAID" };
    case "CANCELLED":
      return { status: "CANCELLED" };
    default:
      return {};
  }
}

export function remainingOf(invoice: { amount: Prisma.Decimal; payments: { amount: Prisma.Decimal }[] }): Prisma.Decimal {
  const paid = invoice.payments.reduce((s, p) => s.plus(p.amount), new Prisma.Decimal(0));
  return Prisma.Decimal.max(invoice.amount.minus(paid), 0);
}
