import { Link, useParams } from "react-router-dom";
import { api, apiUrl } from "../lib/api";
import { useApiData } from "../lib/useApiData";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { formatDate, rupees } from "../lib/format";
import { AsyncState } from "../components/AsyncState";

interface Receipt {
  receiptNumber: string;
  payment: { id: string; amount: string; method: string; paidAt: string; notes: string | null; recordedBy: string | null };
  invoice: { id: string; amount: string; dueDate: string; period: string | null; group: string | null; paidToDate: string; remaining: string };
  student: { id: string; name: string; guardianName: string | null };
  institute: { id: string; name: string; logoUrl: string | null };
}

const METHOD: Record<string, string> = {
  CASH: "Cash",
  UPI: "UPI",
  CARD: "Card",
  BANK_TRANSFER: "Bank transfer",
  CHEQUE: "Cheque",
  OTHER: "Other",
  ONLINE: "Online payment",
};

const API_FOR = {
  STAFF: (id: string) => `/api/payments/${id}/receipt`,
  STUDENT: (id: string) => `/api/student/payments/${id}/receipt`,
  GUARDIAN: (id: string) => `/api/guardian/payments/${id}/receipt`,
};

/** A printable fee receipt — "Print / Save as PDF" uses the browser's print dialog. */
export function ReceiptPage({ kind, backTo }: { kind: keyof typeof API_FOR; backTo: string }) {
  const { paymentId = "" } = useParams<{ paymentId: string }>();
  const { data, loading, error, reload } = useApiData(() => api.get<Receipt>(API_FOR[kind](paymentId)), [paymentId, kind]);
  useDocumentTitle(data ? `Receipt ${data.receiptNumber}` : "Receipt");

  return (
    <AsyncState loading={loading} error={error} data={data} onRetry={reload} backTo={backTo}>
      {(r) => (
        <div>
          <div className="row no-print" style={{ marginBottom: 16 }}>
            <Link to={backTo} className="btn btn-secondary btn-sm">
              Back
            </Link>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => window.print()}>
              Print / Save as PDF
            </button>
          </div>
          <article className="receipt" aria-label={`Receipt ${r.receiptNumber}`}>
            <header className="receipt-head">
              <div className="row" style={{ gap: 12, flexWrap: "nowrap" }}>
                {r.institute.logoUrl && <img src={apiUrl(r.institute.logoUrl)} alt="" className="receipt-logo" />}
                <div>
                  <h1 className="receipt-inst">{r.institute.name}</h1>
                  <div className="text-muted" style={{ fontSize: 13 }}>Fee receipt</div>
                </div>
              </div>
              <div className="receipt-no">
                <div className="text-muted" style={{ fontSize: 12 }}>Receipt no.</div>
                <strong>{r.receiptNumber}</strong>
              </div>
            </header>

            <div className="receipt-amount">
              <span className="text-muted">Amount received</span>
              <strong>{rupees(r.payment.amount)}</strong>
            </div>

            <dl className="receipt-dl">
              <dt>Student</dt>
              <dd>{r.student.name}</dd>
              {r.student.guardianName && (
                <>
                  <dt>Guardian</dt>
                  <dd>{r.student.guardianName}</dd>
                </>
              )}
              {r.invoice.group && (
                <>
                  <dt>Group</dt>
                  <dd>{r.invoice.group}</dd>
                </>
              )}
              <dt>For</dt>
              <dd>{r.invoice.period ? `Fees for ${r.invoice.period}` : `Invoice due ${formatDate(r.invoice.dueDate)}`}</dd>
              <dt>Paid on</dt>
              <dd>{new Date(r.payment.paidAt).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}</dd>
              <dt>Method</dt>
              <dd>{METHOD[r.payment.method] ?? r.payment.method}</dd>
              {r.payment.notes && (
                <>
                  <dt>Reference</dt>
                  <dd>{r.payment.notes}</dd>
                </>
              )}
              <dt>Invoice total</dt>
              <dd>{rupees(r.invoice.amount)}</dd>
              <dt>Paid so far</dt>
              <dd>{rupees(r.invoice.paidToDate)}</dd>
              <dt>Balance</dt>
              <dd>{Number(r.invoice.remaining) > 0 ? rupees(r.invoice.remaining) : "Nil — fully paid"}</dd>
            </dl>
            <footer className="receipt-foot text-muted">
              {r.payment.recordedBy ? `Received by ${r.payment.recordedBy}. ` : ""}This is a computer-generated receipt from Clazzo.
            </footer>
          </article>
        </div>
      )}
    </AsyncState>
  );
}
