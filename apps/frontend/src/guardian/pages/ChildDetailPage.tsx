import { useRef, useState, type KeyboardEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, apiUrl, ApiError } from "../../lib/api";
import { useApiData } from "../../lib/useApiData";
import { AsyncState } from "../../components/AsyncState";
import { TabList } from "../../components/TabList";
import { AttendanceTag, InvoiceStatusTag } from "../../components/StatusTag";
import { EmptyState } from "../../components/EmptyState";
import { SubjectIcon } from "../../components/SubjectIcon";
import { ConfirmModal } from "../../components/ConfirmModal";
import { AttendanceCalendar } from "../../components/AttendanceCalendar";
import { PayButton } from "../../components/PayButton";
import { useToast } from "../../components/ToastContext";
import { PageHeader, SectionHeader } from "../../components/PageHeader";
import { WEEKDAYS, formatDate, formatTimeRange, rupees } from "../../lib/format";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { ConsentBadge, LessonDays, type ConsentStatus, type GuardianInstitute, type UpcomingSession } from "./GuardianHome";

interface Course {
  courseId: string;
  name: string;
  teacher: { id: string; name: string } | null;
  group: { id: string; name: string };
  schedule: { dayOfWeek: number; startTime: string; endTime: string }[];
  attendance: { present: number; total: number };
}

interface Payment {
  id: string;
  amount: string;
  method: string;
  paidAt: string;
}

interface Invoice {
  id: string;
  amount: string;
  dueDate: string;
  /** Effective status — an unpaid invoice past its due date arrives as OVERDUE. */
  status: string;
  period: string | null;
  notes: string | null;
  remaining: string;
  payments: Payment[];
}

interface ChildDetail {
  student: { id: string; name: string; consentStatus: ConsentStatus };
  institute: GuardianInstitute;
  groups: { id: string; name: string }[];
  courses: Course[];
  invoices: Invoice[];
}

const TAB_KEYS = ["overview", "attendance", "fees", "access"] as const;
type TabKey = (typeof TAB_KEYS)[number];

const TAB_LABELS: Record<TabKey, string> = {
  overview: "Overview",
  attendance: "Attendance",
  fees: "Fees",
  access: "Portal access",
};

/** Monday first — the week a timetable is read in. */
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

const METHOD_LABEL: Record<string, string> = { CASH: "Cash", UPI: "UPI", CARD: "Card", BANK_TRANSFER: "Bank transfer", CHEQUE: "Cheque", ONLINE: "Online", OTHER: "Other" };

export function ChildDetailPage() {
  const { id = "" } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const query = useApiData<ChildDetail>(() => api.get<ChildDetail>(`/api/guardian/children/${id}`), [id]);
  useDocumentTitle(query.data?.student.name ?? "Child");

  const requested = searchParams.get("tab");
  const active: TabKey = TAB_KEYS.find((t) => t === requested) ?? "overview";
  const tabRefs = useRef<Partial<Record<TabKey, HTMLButtonElement | null>>>({});

  function selectTab(key: TabKey, focus = false) {
    const next = new URLSearchParams(searchParams);
    if (key === "overview") next.delete("tab");
    else next.set("tab", key);
    setSearchParams(next, { replace: true });
    if (focus) tabRefs.current[key]?.focus();
  }

  function onTabKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const index = TAB_KEYS.indexOf(active);
    let nextIndex = -1;
    if (e.key === "ArrowRight") nextIndex = (index + 1) % TAB_KEYS.length;
    else if (e.key === "ArrowLeft") nextIndex = (index - 1 + TAB_KEYS.length) % TAB_KEYS.length;
    else if (e.key === "Home") nextIndex = 0;
    else if (e.key === "End") nextIndex = TAB_KEYS.length - 1;
    if (nextIndex < 0) return;
    e.preventDefault();
    selectTab(TAB_KEYS[nextIndex], true);
  }

  return (
    <AsyncState
      loading={query.loading}
      error={query.error}
      data={query.data}
      onRetry={query.reload}
      backTo="/guardian"
      backLabel="Back to my children"
    >
      {(detail) => (
        <div>
          <PageHeader
            breadcrumbs={[{ label: "My children", to: "/guardian" }, { label: detail.student.name }]}
            title={detail.student.name}
            subtitle={
              <span className="row" style={{ gap: 8 }}>
                {detail.institute.logoUrl && <img src={apiUrl(detail.institute.logoUrl)} alt="" className="gp-logo" />}
                <span>
                  {detail.institute.name}
                  {detail.groups.length > 0 && ` · ${detail.groups.map((g) => g.name).join(", ")}`}
                </span>
              </span>
            }
          />

          <TabList label={`${detail.student.name} sections`} active={active} onKeyDown={onTabKeyDown}>
            {TAB_KEYS.map((key) => (
              <button
                key={key}
                ref={(el) => {
                  tabRefs.current[key] = el;
                }}
                type="button"
                role="tab"
                className="tab"
                id={`child-tab-${key}`}
                aria-selected={active === key}
                aria-controls={`child-panel-${key}`}
                tabIndex={active === key ? 0 : -1}
                onClick={() => selectTab(key)}
              >
                {TAB_LABELS[key]}
              </button>
            ))}
          </TabList>

          <div role="tabpanel" id={`child-panel-${active}`} aria-labelledby={`child-tab-${active}`} tabIndex={0}>
            {active === "overview" && <OverviewTab detail={detail} />}
            {active === "attendance" && (
              <AttendanceCalendar endpoint={`/api/guardian/children/${detail.student.id}/calendar`} title={`${detail.student.name}'s attendance`} />
            )}
            {active === "fees" && <FeesTab detail={detail} />}
            {active === "access" && <AccessTab detail={detail} onChanged={query.reload} />}
          </div>
        </div>
      )}
    </AsyncState>
  );
}

// ─── Overview ──────────────────────────────────────────────────────────────

function OverviewTab({ detail }: { detail: ChildDetail }) {
  const childId = detail.student.id;
  const upcoming = useApiData(() => api.get<UpcomingSession[]>(`/api/guardian/children/${childId}/upcoming`), [childId]);

  const byDay = new Map<number, { key: string; start: string; end: string; subject: string; teacher: string | null }[]>();
  for (const c of detail.courses) {
    for (const s of c.schedule) {
      const list = byDay.get(s.dayOfWeek) ?? [];
      list.push({ key: `${c.courseId}-${s.dayOfWeek}-${s.startTime}`, start: s.startTime, end: s.endTime, subject: c.name, teacher: c.teacher?.name ?? null });
      byDay.set(s.dayOfWeek, list);
    }
  }
  const scheduleDays = DAY_ORDER.filter((d) => byDay.has(d));

  return (
    <div>
      <section className="gp-section" aria-labelledby="gp-child-week">
        <SectionHeader title={<span id="gp-child-week">This week</span>} />
        <AsyncState loading={upcoming.loading} error={upcoming.error} data={upcoming.data} onRetry={upcoming.reload}>
          {(sessions) =>
            sessions.length === 0 ? (
              <EmptyState title="No classes scheduled in the next 7 days." />
            ) : (
              <LessonDays sessions={sessions} showChild={false} showInstitute={false} />
            )
          }
        </AsyncState>
      </section>

      <section className="gp-section" aria-labelledby="gp-child-subjects">
        <SectionHeader title={<span id="gp-child-subjects">Subjects</span>} />
        {detail.courses.length === 0 ? (
          <EmptyState title="No subjects have been set up for this child's group yet." />
        ) : (
          <div className="stack">
            {detail.courses.map((c) => {
              const pct = c.attendance.total > 0 ? Math.round((c.attendance.present / c.attendance.total) * 100) : null;
              return (
                <div key={c.courseId} className="card card-md elev-sm">
                  <div className="row-between">
                    <span className="row" style={{ gap: 12 }}>
                      <SubjectIcon name={c.name} size={36} />
                      <span style={{ fontFamily: "var(--font-heading)", fontSize: 17 }}>{c.name}</span>
                    </span>
                    {pct !== null ? (
                      <span className="row" style={{ gap: 6 }}>
                        <AttendanceTag pct={pct} />
                        <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
                          ({c.attendance.present}/{c.attendance.total})
                        </span>
                      </span>
                    ) : (
                      <span style={{ fontSize: 12.5, color: "var(--color-text-muted)" }}>No attendance yet</span>
                    )}
                  </div>
                  <p style={{ fontSize: 13.5, margin: 0, color: "var(--color-text-muted)" }}>
                    {c.teacher?.name ?? "No teacher assigned"} · {c.group.name}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="gp-section" aria-labelledby="gp-child-timetable">
        <SectionHeader title={<span id="gp-child-timetable">Weekly timetable</span>} />
        {scheduleDays.length === 0 ? (
          <EmptyState title="No class times have been set yet." />
        ) : (
          <div className="stack-lg">
            {scheduleDays.map((d) => (
              <div key={d}>
                <h3 className="portal-day" style={{ marginTop: 0 }}>
                  {WEEKDAYS[d]}
                </h3>
                <ul className="stack" style={{ listStyle: "none", margin: 0, padding: 0 }}>
                  {[...(byDay.get(d) ?? [])]
                    .sort((a, b) => a.start.localeCompare(b.start))
                    .map((s) => (
                      <li key={s.key} className="list-row">
                        <div>
                          <div style={{ fontWeight: 600 }}>{s.subject}</div>
                          {s.teacher && <div style={{ fontSize: 13, color: "var(--color-text-muted)" }}>{s.teacher}</div>}
                        </div>
                        <span style={{ fontSize: 14 }}>{formatTimeRange(s.start, s.end)}</span>
                      </li>
                    ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ─── Fees ──────────────────────────────────────────────────────────────────

function FeesTab({ detail }: { detail: ChildDetail }) {
  const { invoices, institute } = detail;
  const due = invoices.filter((i) => i.status !== "PAID").reduce((s, i) => s + Number(i.remaining), 0);
  const overdue = invoices.filter((i) => i.status === "OVERDUE").reduce((s, i) => s + Number(i.remaining), 0);
  const paid = invoices.reduce((s, i) => s + i.payments.reduce((p, x) => p + Number(x.amount), 0), 0);

  if (invoices.length === 0) return <EmptyState title={`No invoices yet from ${institute.name}.`} />;

  return (
    <div>
      <div className="stat-grid" style={{ marginBottom: 20 }}>
        <div className={`stat-card${overdue > 0 ? " stat-bad" : ""}`}>
          <span className="stat-label">Overdue</span>
          <span className="stat-value">{rupees(overdue)}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Still to pay</span>
          <span className="stat-value">{rupees(due)}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Paid so far</span>
          <span className="stat-value">{rupees(paid)}</span>
        </div>
      </div>

      {!institute.onlinePayments && due > 0 && (
        <div className="banner banner-info" style={{ marginBottom: 16 }}>
          {institute.name} doesn't take online payments here yet. Please pay the institute directly.
        </div>
      )}

      <ul className="stack" style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label="Invoices">
        {invoices.map((inv) => {
          const unpaid = inv.status !== "PAID" && Number(inv.remaining) > 0;
          return (
            <li key={inv.id} className="card card-md elev-sm">
              <div className="row-between">
                <div>
                  <div style={{ fontWeight: 700, fontSize: 15.5 }}>
                    {rupees(inv.amount)}
                    {inv.period && <span style={{ fontWeight: 500, color: "var(--color-text-muted)" }}> · {inv.period}</span>}
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--color-text-muted)" }}>
                    Due {formatDate(inv.dueDate)}
                    {unpaid && ` · ${rupees(inv.remaining)} remaining`}
                  </div>
                  {inv.notes && <div style={{ fontSize: 13, marginTop: 4 }}>{inv.notes}</div>}
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <InvoiceStatusTag status={inv.status} />
                  {unpaid && institute.onlinePayments && (
                    <PayButton endpoint={`/api/guardian/invoices/${inv.id}/pay`} amount={inv.remaining} />
                  )}
                </div>
              </div>
              {inv.payments.length > 0 && (
                <ul className="gp-payments" aria-label="Payments">
                  {inv.payments.map((p) => (
                    <li key={p.id}>
                      <span>
                        Paid {rupees(p.amount)} on {formatDate(p.paidAt)} · {METHOD_LABEL[p.method] ?? p.method}
                      </span>
                      <Link to={`/guardian/receipts/${p.id}`} aria-label={`Receipt for ${rupees(p.amount)} paid on ${formatDate(p.paidAt)}`}>
                        Receipt
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ─── Portal access ─────────────────────────────────────────────────────────

function AccessTab({ detail, onChanged }: { detail: ChildDetail; onChanged: () => void }) {
  const showToast = useToast();
  const [busy, setBusy] = useState(false);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const { student, institute } = detail;
  const firstName = student.name.trim().split(/\s+/)[0];
  const status = student.consentStatus;

  async function setConsent(grant: boolean) {
    setBusy(true);
    try {
      await api.post<{ consentStatus: ConsentStatus }>(`/api/guardian/children/${student.id}/consent`, { grant });
      showToast(grant ? `${firstName} can now use their portal at ${institute.name}.` : `${firstName}'s portal access has been withdrawn.`);
      setConfirmWithdraw(false);
      onChanged();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Couldn't update portal access. Please try again.", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card card-md elev-sm gp-access-card">
      <SectionHeader title={`${firstName}'s own portal login`} />
      <p>
        {firstName} can sign in to Clazzo with their own email to see their classes, attendance and fees at {institute.name}. For students under 18,
        the institute asks a guardian to allow this first. You can always see everything here, whatever you choose.
      </p>

      {status === "NOT_REQUIRED" ? (
        <p>
          <span className="tag tag-neutral">No consent needed</span>{" "}
          <span style={{ color: "var(--color-text-muted)" }}>
            {institute.name} hasn't asked for guardian consent for {firstName}, so their portal works without it.
          </span>
        </p>
      ) : (
        <>
          <div className="row" style={{ gap: 8 }}>
            <span style={{ fontSize: 14, color: "var(--color-text-muted)" }}>Current status:</span>
            <ConsentBadge status={status} />
          </div>
          <p style={{ color: "var(--color-text-muted)" }}>
            {status === "CONFIRMED" && `${firstName} can see their classes, attendance and fees. You can withdraw this at any time.`}
            {status === "PENDING" && `${firstName}'s portal is waiting for you. Until you allow it, they can't see their classes, attendance or fees.`}
            {status === "REVOKED" && `You withdrew access, so ${firstName}'s portal is hidden. You can allow it again whenever you like.`}
          </p>
          <div className="row">
            {status === "CONFIRMED" ? (
              <button type="button" className="btn btn-secondary" onClick={() => setConfirmWithdraw(true)} disabled={busy}>
                Withdraw access
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => setConsent(true)} disabled={busy}>
                {busy ? "Saving…" : `Allow ${firstName}'s access`}
              </button>
            )}
          </div>
        </>
      )}

      {confirmWithdraw && (
        <ConfirmModal
          title={`Withdraw ${firstName}'s portal access?`}
          body={`${firstName} will no longer be able to see their classes, attendance or fees at ${institute.name}. You'll still see everything here, and you can allow access again at any time.`}
          confirmLabel="Withdraw access"
          variant="danger"
          busy={busy}
          onConfirm={() => setConsent(false)}
          onClose={() => setConfirmWithdraw(false)}
        />
      )}
    </div>
  );
}
