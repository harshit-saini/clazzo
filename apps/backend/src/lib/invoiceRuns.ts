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
  setOn: { id: string; name: string; path: string };
  /** When it was first set; null for an amount entered for this run. */
  setAt: Date | null;
  amount: Prisma.Decimal;
  billingCycle: BillingCycle | null;
  dueDate: Date;
}

/** Everyone in a run who is charged the same fee. */
export interface RunFee {
  /** The group the fee is set on. */
  orgUnitId: string;
  /** Its name, led by its parents' where two fees would read the same. */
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
    /** Students left out because their only groups here are archived. They aren't in `studentCount`. */
    onlyArchived: number;
    total: string;
    fees: RunFee[];
    /** Set only when every invoice has the same amount and due date. */
    amountEach: string | null;
    dueDate: Date | null;
  };
}

/** A group a student is in, and when they joined it. */
interface Membership {
  path: string;
  since: Date;
}

/**
 * Works out the invoices for billing a group, and everyone in the groups
 * inside it, for one month. Writes nothing.
 *
 * Each student is charged the fee nearest to each group they are in: that
 * group's own, or the closest parent's. Two batches on the parent's fee cost
 * it once; two with their own fees cost both. An invoice at a sub-group's own
 * fee is filed under that sub-group, any other under the group being billed.
 *
 * What a student owes and has been billed is worked out over all their groups,
 * so it makes no difference which of them is billed first. An invoice pays for
 *  - the fee it charged, wherever it is filed;
 *  - any group that was on that fee when it was made, or when they joined it
 *    later, if the group's fee has been changed since;
 *  - otherwise, one group they have joined since, in place of one they've left.
 * One that doesn't record a fee (an amount entered by hand, or an invoice from
 * before fees were recorded) counts as the fee its group was on, and also pays
 * for everything inside that group.
 *
 * So someone taking both JEE and NEET pays for both, and someone who swaps one
 * for the other pays once. Archived groups are left out, but what was billed
 * there still counts.
 */
export async function planInvoiceRun(
  unit: { id: string; instituteId: string; name: string; path: string },
  options: { period: string; amount?: number; dueDayOfMonth?: number },
  db: DbClient = prisma
): Promise<InvoiceRunPlan> {
  const { period } = options;
  // Before anything is read, so whatever changes meanwhile counts as later.
  const createdAt = new Date();
  // The group itself and everything above it.
  const above = lineageIds(unit.path);
  const inside = await db.orgUnit.findMany({ where: { path: { startsWith: unit.path } }, select: { id: true, name: true } });

  // Every group these students are in, here or not.
  const active = { status: "ACTIVE", orgUnit: { isActive: true, path: { startsWith: unit.path } } } as const;
  const enrollments = await db.enrollment.findMany({
    where: { status: "ACTIVE", orgUnit: { isActive: true }, student: { isActive: true, enrollments: { some: active } } },
    select: { studentId: true, enrolledAt: true, orgUnit: { select: { path: true } } },
    orderBy: { student: { name: "asc" } },
  });
  const onlyArchived = await db.student.count({
    where: {
      isActive: true,
      enrollments: { some: { status: "ACTIVE", orgUnit: { isActive: false, path: { startsWith: unit.path } } }, none: active },
    },
  });
  const structures = await db.feeStructure.findMany({
    where: { orgUnit: { instituteId: unit.instituteId } },
    include: { orgUnit: { select: { id: true, name: true, path: true } } },
  });
  const existing = await db.feeInvoice.findMany({
    where: {
      orgUnit: { instituteId: unit.instituteId },
      period,
      status: { not: "CANCELLED" },
      student: { isActive: true, enrollments: { some: active } },
    },
    select: { studentId: true, orgUnit: { select: { id: true, path: true } }, feeOrgUnitId: true, createdAt: true },
  });

  const structureOn = new Map(structures.map((s) => [s.orgUnitId, s]));
  /** The fee for a group, now or as it was at an earlier time. */
  const nearestStructure = (path: string, at?: Date) =>
    lineageIds(path)
      .reverse()
      .map((id) => structureOn.get(id))
      .find((structure) => structure && (!at || structure.createdAt <= at));
  const [year, month] = period.split("-").map(Number);
  const dueOn = (day: number | null | undefined) =>
    new Date(Date.UTC(year, month - 1, options.dueDayOfMonth ?? day ?? DEFAULT_DUE_DAY));

  /** The fee for someone enrolled at `path`, and the group to file it under. */
  const feeAt = (path: string): Fee | null => {
    // An amount entered for this run applies to everyone in it.
    if (options.amount !== undefined && path.startsWith(unit.path)) {
      const dueDate = dueOn(nearestStructure(unit.path)?.dueDayOfMonth);
      return { fileUnder: unit.id, setOn: unit, setAt: null, amount: new Prisma.Decimal(options.amount), billingCycle: null, dueDate };
    }
    const structure = nearestStructure(path);
    if (!structure) return null;
    return {
      fileUnder: above.includes(structure.orgUnitId) ? unit.id : structure.orgUnitId,
      setOn: structure.orgUnit,
      setAt: structure.createdAt,
      amount: structure.amount,
      billingCycle: structure.billingCycle,
      dueDate: dueOn(structure.dueDayOfMonth),
    };
  };

  const byStudent = groupValues(enrollments, (e) => e.studentId, (e): Membership => ({ path: e.orgUnit.path, since: e.enrolledAt }));
  const billed = groupValues(existing, (i) => i.studentId, (i) => i);

  const invoices: Prisma.FeeInvoiceCreateManyInput[] = [];
  const charged = new Map<string, { fee: Fee; count: number }>();
  let skipped = 0;
  let withoutFee = 0;
  let withSeveral = 0;

  for (const [studentId, memberships] of byStudent) {
    const groups = deepest(memberships);
    const history = billed.get(studentId) ?? [];

    // One charge per fee: two batches on the parent's fee cost it once.
    const charges = [...groupValues(groups, (g) => feeAt(g.path)?.setOn.id ?? NO_FEE, (g) => g).values()].map((chargeGroups) => ({
      fee: feeAt(chargeGroups[0].path),
      groups: chargeGroups,
    }));

    const paysFor = (invoice: (typeof existing)[number], { fee, groups }: (typeof charges)[number]) => {
      const filedUnder = invoice.orgUnit!.path;
      const feeCharged = invoice.feeOrgUnitId ?? nearestStructure(filedUnder, invoice.createdAt)?.orgUnitId;
      if (fee?.setAt && fee.setOn.id === feeCharged) return true;
      // An amount entered for this run is for anyone not billed here yet.
      if (fee && !fee.setAt && filedUnder.startsWith(unit.path)) return true;
      return groups.some(({ path, since }) => {
        const joinedAfter = since > invoice.createdAt;
        return invoice.feeOrgUnitId
          ? nearestStructure(path, joinedAfter ? since : invoice.createdAt)?.orgUnitId === invoice.feeOrgUnitId
          : !joinedAfter && path.startsWith(filedUnder);
      });
    };
    const paid = new Set(charges.filter((charge) => history.some((invoice) => paysFor(invoice, charge))));

    // What they were billed for groups they've left goes to the ones they
    // joined instead, first come first served.
    const spare = history.filter((invoice) => !charges.some((charge) => paysFor(invoice, charge)));
    const joined = ({ groups }: (typeof charges)[number]) => Math.min(...groups.map((g) => g.since.getTime()));
    const unpaid = charges.filter((charge) => charge.fee && !paid.has(charge)).sort((a, b) => joined(a) - joined(b));
    for (const charge of unpaid) {
      const index = spare.findIndex((invoice) =>
        // Or left a batch, and stayed in the group around it.
        charge.groups.every(({ path, since }) => since > invoice.createdAt || invoice.orgUnit!.path.startsWith(path))
      );
      if (index === -1) continue;
      spare.splice(index, 1);
      paid.add(charge);
    }

    let created = 0;
    let alreadyBilled = false;
    for (const charge of charges) {
      if (!charge.groups.some((g) => g.path.startsWith(unit.path))) continue;
      if (paid.has(charge)) {
        alreadyBilled = true;
        continue;
      }
      const { fee } = charge;
      if (!fee) continue;
      invoices.push({
        studentId,
        orgUnitId: fee.fileUnder,
        feeOrgUnitId: fee.setAt && fee.setOn.id,
        amount: fee.amount,
        dueDate: fee.dueDate,
        period,
        createdAt,
      });
      charged.set(fee.fileUnder, { fee, count: (charged.get(fee.fileUnder)?.count ?? 0) + 1 });
      created += 1;
    }

    if (created > 1) withSeveral += 1;
    if (created === 0) {
      if (alreadyBilled) skipped += 1;
      else withoutFee += 1;
    }
  }

  const nameOf = new Map(inside.map((u) => [u.id, u.name]));
  const names = [...charged.values()].map(({ fee }) => fee.setOn.name);
  const label = ({ setOn }: Fee) =>
    names.indexOf(setOn.name) === names.lastIndexOf(setOn.name)
      ? setOn.name
      : lineageIds(setOn.path)
          .flatMap((id) => nameOf.get(id) ?? [])
          .join(" › ") || setOn.name;

  const fees = [...charged.values()]
    .map(
      ({ fee, count }): RunFee => ({
        orgUnitId: fee.setOn.id,
        group: label(fee),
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
    hasFee: options.amount !== undefined || [...above, ...inside.map((u) => u.id)].some((id) => structureOn.has(id)),
    invoices,
    summary: {
      period,
      studentCount: byStudent.size,
      toCreate: invoices.length,
      skipped,
      withoutFee,
      withSeveral,
      onlyArchived,
      total: fees.reduce((sum, f) => sum.plus(f.total), new Prisma.Decimal(0)).toFixed(2),
      fees,
      amountEach: first && uniform ? first.amount : null,
      dueDate: first && uniform ? first.dueDate : null,
    },
  };
}

/**
 * Someone enrolled in both a program and one of its batches is charged for
 * the batch, not for each, so the program is left out.
 */
function deepest(memberships: Membership[]) {
  return memberships.filter(({ path }) => !memberships.some((other) => other.path !== path && other.path.startsWith(path)));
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
