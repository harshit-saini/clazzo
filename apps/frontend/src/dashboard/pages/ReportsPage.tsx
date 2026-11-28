import { useState, type ReactNode } from "react";
import { useAuth } from "../../auth/AuthContext";
import { api, ApiError } from "../../lib/api";
import { isoDay, isoMonth } from "../../lib/format";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { FormField, TextInput } from "../../components/FormField";
import { GroupSelect } from "../../components/GroupSelect";
import { PageHeader } from "../../components/PageHeader";
import { useToast } from "../../components/ToastContext";

/** Runs one download with a busy flag and an error toast. */
function useDownload() {
  const showToast = useToast();
  const [busy, setBusy] = useState(false);
  async function run(path: string, fallbackName: string) {
    setBusy(true);
    try {
      await api.download(path, fallbackName);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not download the report.", "error");
    } finally {
      setBusy(false);
    }
  }
  return { busy, run };
}

function ReportCard({
  title,
  description,
  busy,
  disabled,
  onDownload,
  children,
}: {
  title: string;
  description: ReactNode;
  busy: boolean;
  disabled?: boolean;
  onDownload: () => void;
  children: ReactNode;
}) {
  return (
    <form
      className="card card-md"
      aria-label={title}
      onSubmit={(e) => {
        e.preventDefault();
        onDownload();
      }}
    >
      <h2 className="section-title" style={{ margin: 0 }}>
        {title}
      </h2>
      <p className="text-muted" style={{ margin: 0, fontSize: 13.5 }}>
        {description}
      </p>
      {children}
      <div>
        <button type="submit" className="btn btn-primary" disabled={busy || disabled}>
          {busy ? "Preparing…" : "Download CSV"}
        </button>
      </div>
    </form>
  );
}

function AttendanceReport() {
  const { busy, run } = useDownload();
  const [orgUnitId, setOrgUnitId] = useState("");
  const [month, setMonth] = useState(isoMonth());
  return (
    <ReportCard
      title="Attendance register"
      description="One row per student and one column per class in the month, with P / A / L / E in each cell, totals and an attendance percentage."
      busy={busy}
      disabled={!orgUnitId || !month}
      onDownload={() =>
        run(`/api/reports/attendance?${new URLSearchParams({ orgUnitId, month })}`, `attendance-${month}.csv`)
      }
    >
      <FormField label="Group" required>
        <GroupSelect value={orgUnitId} onChange={setOrgUnitId} emptyLabel="Choose a group…" required />
      </FormField>
      <FormField label="Month" required>
        <TextInput type="month" required value={month} onChange={(e) => setMonth(e.target.value)} />
      </FormField>
    </ReportCard>
  );
}

function CollectionsReport() {
  const { busy, run } = useDownload();
  const [from, setFrom] = useState(`${isoMonth()}-01`);
  const [to, setTo] = useState(isoDay(0));
  const invalid = !from || !to || from > to;
  return (
    <ReportCard
      title="Fee collections"
      description="Every payment received in the date range: date, receipt number, student, group, method, amount and who recorded it, with a total."
      busy={busy}
      disabled={invalid}
      onDownload={() => run(`/api/reports/collections?${new URLSearchParams({ from, to })}`, `collections-${from}-to-${to}.csv`)}
    >
      <div className="row" style={{ alignItems: "flex-start" }}>
        <div style={{ flex: "1 1 160px" }}>
          <FormField label="From" required>
            <TextInput type="date" required value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </FormField>
        </div>
        <div style={{ flex: "1 1 160px" }}>
          <FormField label="To" required error={from && to && from > to ? "The end date is before the start date." : undefined}>
            <TextInput type="date" required value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </FormField>
        </div>
      </div>
    </ReportCard>
  );
}

function DuesReport() {
  const { busy, run } = useDownload();
  const [orgUnitId, setOrgUnitId] = useState("");
  return (
    <ReportCard
      title="Outstanding dues"
      description="Every unpaid or partly paid invoice as of today, with the guardian's contact, due date, balance and whether it is overdue."
      busy={busy}
      onDownload={() => run(`/api/reports/dues?${new URLSearchParams({ orgUnitId })}`, `dues-${isoDay(0)}.csv`)}
    >
      <FormField label="Group (optional)">
        <GroupSelect value={orgUnitId} onChange={setOrgUnitId} emptyLabel="All groups" />
      </FormField>
    </ReportCard>
  );
}

export function ReportsPage() {
  useDocumentTitle("Reports");
  const { identity } = useAuth();
  const role = identity?.kind === "STAFF" ? identity.role : null;
  const canAttendance = role === "OWNER" || role === "TEACHER";
  const canFees = role === "OWNER" || role === "ACCOUNTANT";

  return (
    <div>
      <PageHeader
        title="Reports"
        subtitle="Download spreadsheets of your attendance and fees. Files are CSV, which open directly in Excel or Google Sheets."
      />
      <div className="stack-lg" style={{ maxWidth: 640 }}>
        {canAttendance && <AttendanceReport />}
        {canFees && <CollectionsReport />}
        {canFees && <DuesReport />}
        {canFees && (
          <p className="text-muted" style={{ margin: 0, fontSize: 13.5 }}>
            Need a receipt for one payment? Open the student's page and use the Receipt link next to the payment. Receipts
            are ready to print or save as PDF.
          </p>
        )}
        {!canAttendance && !canFees && <p className="text-muted">There are no reports for your role.</p>}
      </div>
    </div>
  );
}
