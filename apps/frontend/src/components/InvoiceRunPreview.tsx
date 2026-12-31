import { formatDate, rupees } from "../lib/format";

/** What `POST /units/:id/invoices/generate` reports, previewing or creating. */
export interface InvoiceRun {
  period: string;
  studentCount: number;
  toCreate: number;
  /** Students already billed for the month. */
  skipped: number;
  /** Students no fee applies to. */
  withoutFee: number;
  /** Students who get more than one invoice, for groups with different fees. */
  withSeveral: number;
  /** Students left out because their only groups here are archived. Missing from older backends. */
  onlyArchived?: number;
  total: string;
  /** One entry for each fee charged in this run. Missing from older backends. */
  fees?: {
    /** The group the fee is set on. */
    orgUnitId: string;
    group: string;
    amount: string;
    billingCycle: "ONE_TIME" | "MONTHLY" | "QUARTERLY" | null;
    dueDate: string;
    count: number;
    total: string;
  }[];
  created: number;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The preview both "Generate invoices" dialogs show before creating anything. */
export function InvoiceRunPreview({ run }: { run: InvoiceRun }) {
  const fees = run.fees ?? [];
  const archived = run.onlyArchived ?? 0;
  const others = [
    run.skipped > 0 && `${count(run.skipped, "student is", "students are")} already billed and will be skipped.`,
    run.withoutFee > 0 && `${count(run.withoutFee, "student has", "students have")} no fee set for their group and won't be billed.`,
    run.withSeveral > 0 &&
      `${count(run.withSeveral, "student is", "students are")} in groups with different fees and will get an invoice for each.`,
    archived > 0 &&
      `${count(archived, "student is", "students are")} only in ${archived === 1 ? "an archived group" : "archived groups"} and won't be billed.`,
  ].filter(Boolean);
  // A run charges the full fee, however often it is meant to be paid.
  const notMonthly = fees.filter((f) => f.billingCycle === "ONE_TIME" || f.billingCycle === "QUARTERLY");

  return (
    <div className="banner banner-info invoice-run" role="status">
      {run.toCreate === 0 ? (
        <strong>
          {run.studentCount === 0
            ? "This group has no active students."
            : run.skipped === run.studentCount
              ? `Nothing to create. Everyone is already billed for ${run.period}.`
              : `Nothing to create for ${run.period}.`}
        </strong>
      ) : (
        <>
          <strong>
            {count(run.toCreate, "invoice")} for {run.period}, {rupees(run.total)} in total
          </strong>
          <ul>
            {fees.map((f) => (
              <li key={f.orgUnitId}>
                {f.group}: {f.count} × {rupees(f.amount)}, due {formatDate(f.dueDate)}
              </li>
            ))}
          </ul>
        </>
      )}
      {(run.skipped < run.studentCount || archived > 0) && others.length > 0 && <p>{others.join(" ")}</p>}
      {notMonthly.map((f) => (
        <p key={f.orgUnitId}>
          The {f.group} fee is {f.billingCycle === "QUARTERLY" ? "quarterly" : "one-time"}, and this run charges all of it.
        </p>
      ))}
    </div>
  );
}
