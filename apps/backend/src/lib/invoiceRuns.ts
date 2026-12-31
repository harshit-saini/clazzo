import { Prisma, type BillingCycle } from "@prisma/client";
import { prisma } from "../db.js";
import { lineageIds } from "./orgStructure.js";

type DbClient = typeof prisma | Prisma.TransactionClient;

const DEFAULT_DUE_DAY = 5;
const NO_FEE = "";

interface Fee {
  /** The group the invoice is filed under. */
  fileUnder: string;
  /** The group the fee is set on. */
  setOn: { id: string; name: string };
  amount: Prisma.Decimal;
  billingCycle: BillingCycle | null;
  dueDate: Date;
}

/** Everyone in a run who is charged the same fee. */
export interface RunFee {
  /** The group the fee is set on. */
  orgUnitId: string;
  group: string;
  amount: string;
  /** Null when the amount was entered for this run only. */
  billingCycle: BillingCycle | null;
  dueDate: Date;
  count: number;
  total: string;
}

export interface InvoiceRunPlan {
  /** False when no fee is set on the group, above it or inside it. */
  hasFee: boolean;
  invoices: Prisma.FeeInvoiceCreateManyInput[];
  summary: {
    period: string;
    studentCount: number;
    toCreate: number;
    /** Students already billed for the month. */
    skipped: number;
    /** Students no fee applies to, so they can't be billed. */
    withoutFee: number;
    /** Students in groups with different fees, who get an invoice for each. */
    withSeveral: number;
    total: string;
    fees: RunFee[];
    /** Set only when every invoice has the same amount and due date. */
    amountEach: string | null;
    dueDate: Date | null;
  };
}

/**
 * Works out the invoices for billing a group, and everyone in the groups
 * inside it, for one month. Writes nothing.
 *
 * Each student is charged the fee nearest to the group they are enrolled in:
 * that group's own, or the closest parent's. An invoice at a sub-group's own
 * fee is filed under that sub-group, any other under the group being billed,
 * so billing a batch and billing its parent recognise each other's invoices.
 *
 * A student is already billed when a live invoice for the month came from the
 * group they are enrolled in or any group above it, or from a group in this
 * run they have since left. Groups outside this run don't count: a student
 * taking both JEE and NEET pays for both.
 */
export async function planInvoiceRun(
  unit: { id: string; name: string; path: string },
  options: { period: string; amount?: number; dueDayOfMonth?: number },
  db: DbClient = prisma
): Promise<InvoiceRunPlan> {
  const { period } = options;
  // The group itself and everything above it.
  const above = lineageIds(unit.path);
  const inside = await db.orgUnit.findMany({ where: { path: { startsWith: unit.path } }, select: { id: true } });
  const unitIds = [...new Set([...above, ...inside.map((u) => u.id)])];

  const enrollments = await db.enrollment.findMany({
    where: { status: "ACTIVE", student: { isActive: true }, orgUnit: { path: { startsWith: unit.path } } },
    select: { studentId: true, orgUnit: { select: { path: true } } },
    orderBy: { student: { name: "asc" } },
  });
  const structures = await db.feeStructure.findMany({
    where: { orgUnitId: { in: unitIds } },
    include: { orgUnit: { select: { id: true, name: true } } },
  });
  const existing = await db.feeInvoice.findMany({
    where: { orgUnitId: { in: unitIds }, period, status: { not: "CANCELLED" } },
    select: { studentId: true, orgUnitId: true },
  });

  const structureOn = new Map(structures.map((s) => [s.orgUnitId, s]));
  const nearestStructure = (path: string) => {
    const id = lineageIds(path).reverse().find((x) => structureOn.has(x));
    return id ? structureOn.get(id) : undefined;
  };
  const [year, month] = period.split("-").map(Number);
  const dueOn = (day: number | null | undefined) =>
    new Date(Date.UTC(year, month - 1, options.dueDayOfMonth ?? day ?? DEFAULT_DUE_DAY));

  /** The fee for someone enrolled at `path`, and the group to file it under. */
  const feeAt = (path: string): Fee | null => {
    // An amount entered for this run applies to everyone in it.
    if (options.amount !== undefined) {
      const dueDate = dueOn(nearestStructure(unit.path)?.dueDayOfMonth);
      return { fileUnder: unit.id, setOn: unit, amount: new Prisma.Decimal(options.amount), billingCycle: null, dueDate };
    }
    const structure = nearestStructure(path);
    if (!structure) return null;
    return {
      fileUnder: above.includes(structure.orgUnitId) ? unit.id : structure.orgUnitId,
      setOn: structure.orgUnit,
      amount: structure.amount,
      billingCycle: structure.billingCycle,
      dueDate: dueOn(structure.dueDayOfMonth),
    };
  };

  const pathsByStudent = groupValues(enrollments, (e) => e.studentId, (e) => e.orgUnit.path);
  const billedFrom = groupValues(existing, (i) => i.studentId, (i) => i.orgUnitId as string);

  const invoices: Prisma.FeeInvoiceCreateManyInput[] = [];
  const charged = new Map<string, { fee: Fee; count: number }>();
  let skipped = 0;
  let withoutFee = 0;
  let withSeveral = 0;

  for (const [studentId, paths] of pathsByStudent) {
    const invoicedUnits = billedFrom.get(studentId) ?? [];
    const enrolledLineage = new Set(paths.flatMap(lineageIds));
    const billedInGroupTheyLeft = invoicedUnits.some((id) => !enrolledLineage.has(id));

    // Someone enrolled in both a program and one of its batches is charged
    // for the batch, not for each.
    const deepest = paths.filter((p) => !paths.some((other) => other !== p && other.startsWith(p)));
    // One charge per fee: two batches on the parent's fee cost it once.
    const charges = groupValues(deepest, (p) => feeAt(p)?.fileUnder ?? NO_FEE, (p) => p);

    let created = 0;
    let alreadyBilled = false;
    for (const chargePaths of charges.values()) {
      const lineage = new Set(chargePaths.flatMap(lineageIds));
      if (billedInGroupTheyLeft || invoicedUnits.some((id) => lineage.has(id))) {
        alreadyBilled = true;
        continue;
      }

      const fee = feeAt(chargePaths[0]);
      if (!fee) continue;
      invoices.push({ studentId, orgUnitId: fee.fileUnder, amount: fee.amount, dueDate: fee.dueDate, period });
      charged.set(fee.fileUnder, { fee, count: (charged.get(fee.fileUnder)?.count ?? 0) + 1 });
      created += 1;
    }

    if (created > 1) withSeveral += 1;
    if (created === 0) {
      if (alreadyBilled) skipped += 1;
      else withoutFee += 1;
    }
  }

  const fees = [...charged.values()]
    .map(
      ({ fee, count }): RunFee => ({
        orgUnitId: fee.setOn.id,
        group: fee.setOn.name,
        amount: fee.amount.toFixed(2),
        billingCycle: fee.billingCycle,
        dueDate: fee.dueDate,
        count,
        total: fee.amount.times(count).toFixed(2),
      })
    )
    .sort((a, b) => a.group.localeCompare(b.group));
  const first = fees.at(0);
  const uniform = fees.every((f) => f.amount === first?.amount && f.dueDate.getTime() === first.dueDate.getTime());

  return {
    hasFee: options.amount !== undefined || structures.length > 0,
    invoices,
    summary: {
      period,
      studentCount: pathsByStudent.size,
      toCreate: invoices.length,
      skipped,
      withoutFee,
      withSeveral,
      total: fees.reduce((sum, f) => sum.plus(f.total), new Prisma.Decimal(0)).toFixed(2),
      fees,
      amountEach: first && uniform ? first.amount : null,
      dueDate: first && uniform ? first.dueDate : null,
    },
  };
}

function groupValues<T, V>(items: T[], keyOf: (item: T) => string, valueOf: (item: T) => V) {
  const groups = new Map<string, V[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(valueOf(item));
    else groups.set(key, [valueOf(item)]);
  }
  return groups;
}

/**
 * Makes invoice runs for one institute take turns until the transaction ends.
 * Two people pressing "Create" together would otherwise both see the same
 * students as unbilled and bill them twice.
 */
export async function lockInvoiceRuns(instituteId: string, tx: Prisma.TransactionClient) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`invoice-run:${instituteId}`}))`;
}
