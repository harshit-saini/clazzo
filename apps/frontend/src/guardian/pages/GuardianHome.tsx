import { Link } from "react-router-dom";
import { api, apiUrl } from "../../lib/api";
import { useApiData, type UseApiDataResult } from "../../lib/useApiData";
import { useAuth } from "../../auth/AuthContext";
import { AsyncState } from "../../components/AsyncState";
import { AttendanceTag } from "../../components/StatusTag";
import { EmptyState } from "../../components/EmptyState";
import { Avatar, SubjectIcon } from "../../components/SubjectIcon";
import { PageHeader, SectionHeader } from "../../components/PageHeader";
import { formatTimeRange, formatWeekday, isoDay, nowHHMM, rupees } from "../../lib/format";
import { useDocumentTitle } from "../../lib/useDocumentTitle";

export type ConsentStatus = "NOT_REQUIRED" | "PENDING" | "CONFIRMED" | "REVOKED";

export interface GuardianInstitute {
  id: string;
  name: string;
  type: string;
  timezone: string;
  logoUrl: string | null;
  onlinePayments: boolean;
}

interface ChildSummary {
  id: string;
  name: string;
  institute: GuardianInstitute;
  groups: { id: string; name: string }[];
  consentStatus: ConsentStatus;
  overdueAmount: string;
  dueAmount: string;
  attendancePercent: number | null;
}

export interface UpcomingSession {
  id: string;
  date: string;
  startTime: string;
  endTime: string;
  status: string;
  subject: string;
  teacher: string | null;
  group: string;
  institute: { id: string; name: string };
  child?: { id: string; name: string };
}

const LOW_ATTENDANCE_BELOW = 75;

/** A short badge for the child's own portal access. */
export function ConsentBadge({ status }: { status: ConsentStatus }) {
  switch (status) {
    case "CONFIRMED":
      return <span className="tag tag-accent-2">Portal access allowed</span>;
    case "PENDING":
      return <span className="tag tag-warning">Portal access waiting for you</span>;
    case "REVOKED":
      return <span className="tag tag-neutral">Portal access withdrawn</span>;
    default:
      return null;
  }
}

export function dayLabel(iso: string): string {
  const key = iso.slice(0, 10);
  if (key === isoDay(0)) return `Today · ${formatWeekday(iso)}`;
  if (key === isoDay(1)) return `Tomorrow · ${formatWeekday(iso)}`;
  return formatWeekday(iso);
}

export function groupByDay(sessions: UpcomingSession[]) {
  const days: { key: string; date: string; items: UpcomingSession[] }[] = [];
  for (const s of sessions) {
    const key = s.date.slice(0, 10);
    const last = days[days.length - 1];
    if (last && last.key === key) last.items.push(s);
    else days.push({ key, date: s.date, items: [s] });
  }
  return days;
}

/** The week's lessons grouped by day; `showChild` adds the child's name to each sub-line. */
export function LessonDays({ sessions, showChild, showInstitute }: { sessions: UpcomingSession[]; showChild: boolean; showInstitute: boolean }) {
  return (
    <div>
      {groupByDay(sessions).map((day) => (
        <div key={day.key}>
          <h3 className="portal-day">{dayLabel(day.date)}</h3>
          <ul className="lesson-list">
            {day.items.map((s) => {
              const cancelled = s.status === "CANCELLED";
              return (
                <li key={`${s.child?.id ?? ""}-${s.id}`} className={`lesson${cancelled ? " lesson-cancelled" : ""}`}>
                  <SubjectIcon name={s.subject} />
                  <div className="lesson-main">
                    <span className="lesson-title">{s.subject}</span>
                    <span className="lesson-sub">
                      {[showChild ? s.child?.name : null, showInstitute ? s.institute.name : null, s.group, s.teacher].filter(Boolean).join(" · ")}
                    </span>
                  </div>
                  <div className="lesson-meta">
                    {cancelled && <span className="tag tag-danger">Cancelled</span>}
                    <span className="meta-pill">{formatTimeRange(s.startTime, s.endTime)}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** Today's class happening now, or the next one coming up, across every child. */
function NextClassHero({ sessions }: { sessions: UpcomingSession[] }) {
  const today = isoDay(0);
  const now = nowHHMM();
  const s = sessions.find((x) => x.date.slice(0, 10) === today && x.status !== "CANCELLED" && x.endTime >= now);
  if (!s) return null;
  const live = s.startTime <= now;
  return (
    <div className="hero-card hero-card-b">
      <span className="hero-live">{live ? "Happening now" : "Up next today"}</span>
      <h2 className="hero-title">
        {s.child ? `${s.child.name.split(/\s+/)[0]}: ` : ""}
        {s.subject}
      </h2>
      <p className="hero-meta">
        <span>{formatTimeRange(s.startTime, s.endTime)}</span>
        <span>{s.group}</span>
        {s.teacher && <span>{s.teacher}</span>}
        <span>{s.institute.name}</span>
      </p>
      <div className="hero-art">
        <SubjectIcon name={s.subject} size={112} />
      </div>
    </div>
  );
}

function ChildCard({ c }: { c: ChildSummary }) {
  const overdue = Number(c.overdueAmount);
  const lowAttendance = c.attendancePercent !== null && c.attendancePercent < LOW_ATTENDANCE_BELOW;
  return (
    <Link to={`/guardian/children/${c.id}`} className="card card-link elev-sm gp-child-card">
      <div className="gp-child-head">
        <Avatar name={c.name} size={44} />
        <div style={{ minWidth: 0 }}>
          <h3 className="gp-child-name">{c.name}</h3>
          <div className="gp-child-inst">
            {c.institute.logoUrl && <img src={apiUrl(c.institute.logoUrl)} alt="" className="gp-logo" />}
            <span>{c.institute.name}</span>
          </div>
        </div>
      </div>
      {c.groups.length > 0 && (
        <div className="chips" aria-label="Groups">
          {c.groups.map((g) => (
            <span key={g.id} className="tag tag-neutral">
              {g.name}
            </span>
          ))}
        </div>
      )}
      {(overdue > 0 || lowAttendance) && (
        <div className="chips" aria-label="Needs attention">
          {overdue > 0 && <span className="tag tag-danger">{rupees(overdue)} overdue</span>}
          {lowAttendance && c.attendancePercent !== null && <AttendanceTag pct={c.attendancePercent} />}
        </div>
      )}
      {!lowAttendance && c.attendancePercent !== null && (
        <p style={{ fontSize: 13, margin: 0, color: "var(--color-text-muted)" }}>{c.attendancePercent}% attendance</p>
      )}
      {c.consentStatus !== "NOT_REQUIRED" && (
        <div>
          <ConsentBadge status={c.consentStatus} />
        </div>
      )}
    </Link>
  );
}

function WeekSection({ upcoming, showInstitute }: { upcoming: UseApiDataResult<UpcomingSession[]>; showInstitute: boolean }) {
  const { data, loading, error, reload } = upcoming;
  return (
    <section className="gp-section" aria-labelledby="gp-week-heading">
      <SectionHeader title={<span id="gp-week-heading">This week</span>} />
      <AsyncState loading={loading} error={error} data={data} onRetry={reload}>
        {(sessions) =>
          sessions.length === 0 ? (
            <EmptyState title="No classes scheduled in the next 7 days." />
          ) : (
            <LessonDays sessions={sessions} showChild showInstitute={showInstitute} />
          )
        }
      </AsyncState>
    </section>
  );
}

export function GuardianHome() {
  useDocumentTitle("My children");
  const { identity } = useAuth();
  const firstName = identity?.name?.trim().split(/\s+/)[0];
  const { data: children, loading, error, reload } = useApiData(() => api.get<ChildSummary[]>("/api/guardian/children"));
  const upcoming = useApiData(() => api.get<UpcomingSession[]>("/api/guardian/upcoming"));

  return (
    <div>
      <PageHeader title={firstName ? `Hello, ${firstName}` : "Hello"} subtitle="Classes, attendance and fees for your children." />

      <AsyncState loading={loading} error={error} data={children} onRetry={reload}>
        {(children) =>
          children.length === 0 ? (
            <EmptyState
              title={
                <>
                  <strong style={{ display: "block", color: "var(--color-text)", marginBottom: 6 }}>No children linked yet</strong>
                  <span style={{ display: "block" }}>
                    You're signed in as <strong style={{ color: "var(--color-text)" }}>{identity?.email ?? "this account"}</strong>.
                  </span>
                  <span style={{ display: "block", marginTop: 6 }}>
                    A child appears here once their school, college or coaching centre enters exactly this email address as the guardian
                    email on their record. If you use a different email with the school, sign in with that one instead.
                  </span>
                </>
              }
            />
          ) : (
            <>
              {upcoming.data && <NextClassHero sessions={upcoming.data} />}
              <section className="gp-section" aria-labelledby="gp-children-heading">
                <SectionHeader title={<span id="gp-children-heading">Your children</span>} />
                <div className="portal-grid gp-grid">
                  {children.map((c) => (
                    <ChildCard key={c.id} c={c} />
                  ))}
                </div>
              </section>
              <WeekSection upcoming={upcoming} showInstitute={new Set(children.map((c) => c.institute.id)).size > 1} />
            </>
          )
        }
      </AsyncState>
    </div>
  );
}
