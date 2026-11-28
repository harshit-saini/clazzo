import { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import { api } from "../../lib/api";
import { useApiData } from "../../lib/useApiData";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { formatTimeRange, formatWeekday, isoDay, rupees } from "../../lib/format";
import { AsyncState } from "../../components/AsyncState";
import { StatCard } from "../../components/StatCard";
import { EmptyState } from "../../components/EmptyState";
import { SubjectIcon } from "../../components/SubjectIcon";
import { WeekStrip } from "../../components/WeekStrip";
import { PageHeader, SectionHeader } from "../../components/PageHeader";

interface Summary {
  activeStudentCount: number;
  activeUnitCount: number;
  activeCourseCount: number;
  todaysSessionCount: number;
  unmarkedSessionCount: number;
  // Fee totals are null for a TEACHER — the API withholds them.
  outstandingInvoiceCount: number | null;
  outstandingInvoiceTotal: string | null;
  overdueInvoiceCount: number | null;
  overdueInvoiceTotal: string | null;
  collectedThisMonthTotal: string | null;
}

interface SessionRow {
  id: string;
  date: string;
  orgUnit: { id: string; name: string };
  course: { id: string; name: string; teacher: { id: string; name: string } | null } | null;
  startTime: string;
  endTime: string;
  enrolledCount: number;
  markedCount: number;
}

// For a class today, comparing HH:mm against the clock is enough to tell
// whether an unmarked slot has already passed; earlier days are always late.
function nowHHMM() {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

function isLate(session: SessionRow) {
  if (session.markedCount >= session.enrolledCount) return false;
  const today = isoDay(0);
  const day = session.date.slice(0, 10);
  if (day < today) return true;
  if (day > today) return false;
  return session.endTime < nowHHMM();
}

function minutesUntil(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  const now = new Date();
  return h * 60 + m - (now.getHours() * 60 + now.getMinutes());
}

function untilLabel(mins: number) {
  if (mins < 60) return `in ${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `in ${h} hr${h === 1 ? "" : "s"}${m ? ` ${m} min` : ""}`;
}

/** The class worth putting front and centre today: one happening now, else
 * the next one to start, else the earliest one still waiting to be marked. */
function pickFeatured(sessions: SessionRow[]) {
  const now = nowHHMM();
  const live = sessions.find((s) => s.startTime <= now && s.endTime >= now);
  if (live) return { session: live, state: "live" as const };
  const next = sessions.find((s) => s.startTime > now);
  if (next) return { session: next, state: "next" as const };
  const unmarked = sessions.find((s) => s.markedCount < s.enrolledCount);
  if (unmarked) return { session: unmarked, state: "late" as const };
  return null;
}

function TodayHero({ sessions }: { sessions: SessionRow[] }) {
  const featured = pickFeatured(sessions);
  if (!featured) return null;
  const { session: s, state } = featured;
  const pct = s.enrolledCount > 0 ? Math.round((s.markedCount / s.enrolledCount) * 100) : 0;
  const marked = s.markedCount >= s.enrolledCount && s.enrolledCount > 0;
  const subject = s.course?.name ?? "Whole group";
  return (
    <section className="hero-card" aria-labelledby="hero-title">
      <span className={`hero-live${state === "late" ? " hero-live-late" : ""}`}>
        {state === "live" ? "Happening now" : state === "next" ? `Starts ${untilLabel(minutesUntil(s.startTime))}` : "Waiting to be marked"}
      </span>
      <h2 className="hero-title" id="hero-title">{subject}</h2>
      <p className="hero-meta">
        <span>{s.orgUnit.name}</span>
        <span>{formatTimeRange(s.startTime, s.endTime)}</span>
        {s.course?.teacher && <span>{s.course.teacher.name}</span>}
      </p>
      <div className="hero-progress" role="img" aria-label={`${s.markedCount} of ${s.enrolledCount} marked`}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <p className="hero-meta" style={{ fontSize: 13 }}>
        {s.markedCount} of {s.enrolledCount} marked
      </p>
      <div className="hero-actions">
        <Link to={`/dashboard/attendance/${s.id}`} className="btn btn-primary">
          {marked ? "View attendance" : "Mark attendance"}
        </Link>
      </div>
      <div className="hero-art">
        <SubjectIcon name={subject} size={112} />
      </div>
    </section>
  );
}

export function DashboardHome() {
  useDocumentTitle("Dashboard");
  const { identity } = useAuth();
  const role = identity?.kind === "STAFF" ? identity.role : null;
  const firstName = identity?.name?.split(" ")[0];

  const { data: summary, loading, error, reload } = useApiData<Summary>(() => api.get<Summary>("/api/dashboard/summary"));

  return (
    <div>
      <PageHeader
        title={firstName ? `Hello, ${firstName}` : "Dashboard"}
        subtitle={role === "TEACHER" ? "Your classes and who still needs marking." : role === "ACCOUNTANT" ? "Fees at a glance." : "How the institute is doing today."}
      />

      <AsyncState loading={loading} error={error} data={summary} onRetry={reload}>
        {(summary) =>
          role === "ACCOUNTANT" ? (
            <AccountantView summary={summary} />
          ) : summary.activeUnitCount === 0 && summary.activeStudentCount === 0 ? (
            <SetupChecklist isOwner={role === "OWNER"} />
          ) : (
            <>
              <div className="stat-grid" style={{ marginBottom: 28 }}>
                <StatCard
                  label="Not yet marked today"
                  value={summary.unmarkedSessionCount}
                  sentiment={summary.unmarkedSessionCount > 0 ? "bad" : "good"}
                />
                <StatCard label="Active students" value={summary.activeStudentCount} />
                <StatCard label="Subjects" value={summary.activeCourseCount} accent="accent-2" />
                {summary.overdueInvoiceTotal !== null && (
                  <StatCard
                    label="Overdue fees"
                    value={rupees(summary.overdueInvoiceTotal)}
                    sentiment={Number(summary.overdueInvoiceTotal) > 0 ? "bad" : "good"}
                  />
                )}
                {summary.outstandingInvoiceTotal !== null && <StatCard label="Outstanding fees" value={rupees(summary.outstandingInvoiceTotal)} />}
                {summary.collectedThisMonthTotal !== null && (
                  <StatCard label="Collected this month" value={rupees(summary.collectedThisMonthTotal)} accent="accent-2" />
                )}
              </div>
              <ClassesSection isTeacher={role === "TEACHER"} />
            </>
          )
        }
      </AsyncState>
    </div>
  );
}

function ClassesSection({ isTeacher }: { isTeacher: boolean }) {
  const today = isoDay(0);
  const [day, setDay] = useState(today);
  const [unmarkedOnly, setUnmarkedOnly] = useState(false);
  const url = unmarkedOnly
    ? `/api/dashboard/today?from=${isoDay(-7)}&to=${today}&unmarked=1`
    : day === today
      ? "/api/dashboard/today"
      : `/api/dashboard/today?date=${day}`;
  const { data, loading, error, reload } = useApiData<SessionRow[]>(() => api.get<SessionRow[]>(url), [url]);
  const dayName = day === today ? "today" : day === isoDay(-1) ? "yesterday" : day === isoDay(1) ? "tomorrow" : `on ${formatWeekday(day)}`;

  return (
    <section aria-labelledby="classes-heading">
      <SectionHeader
        title={<span id="classes-heading">{isTeacher ? "My classes" : "Class schedule"}</span>}
        actions={
          <button type="button" className="chip" aria-pressed={unmarkedOnly} onClick={() => setUnmarkedOnly((v) => !v)}>
            Unmarked, last 7 days
          </button>
        }
      />
      {!unmarkedOnly && <WeekStrip value={day} onChange={setDay} today={today} label="Show classes for" />}

      <AsyncState loading={loading} error={error} data={data} onRetry={reload}>
        {(sessions) => (
          <>
            {!unmarkedOnly && day === today && <TodayHero sessions={sessions} />}
            {sessions.length === 0 ? (
              <EmptyState
                title={
                  unmarkedOnly
                    ? "Nothing outstanding — every class from the last 7 days has attendance marked."
                    : `No classes scheduled ${dayName}.`
                }
              />
            ) : (
              <ul className="lesson-list" aria-label="Classes">
                {sessions.map((s) => {
                  const subject = s.course?.name ?? "Whole group";
                  const done = s.markedCount >= s.enrolledCount && s.enrolledCount > 0;
                  return (
                    <li key={s.id} className="lesson">
                      <SubjectIcon name={subject} />
                      <div className="lesson-main">
                        <span className="lesson-title">{subject}</span>
                        <span className="lesson-sub">
                          {[s.orgUnit.name, isTeacher ? null : s.course?.teacher?.name].filter(Boolean).join(" · ")}
                        </span>
                      </div>
                      <div className="lesson-meta">
                        {unmarkedOnly && <span className="meta-pill">{formatWeekday(s.date)}</span>}
                        <span className="meta-pill">{formatTimeRange(s.startTime, s.endTime)}</span>
                        <span className={`tag ${done ? "tag-accent-2" : isLate(s) ? "tag-danger" : "tag-neutral"}`}>
                          {done ? "Marked" : isLate(s) ? `Overdue · ${s.markedCount}/${s.enrolledCount}` : `${s.markedCount}/${s.enrolledCount} marked`}
                        </span>
                        <Link
                          to={`/dashboard/attendance/${s.id}`}
                          className={`btn btn-sm ${done ? "btn-secondary" : "btn-primary"}`}
                          aria-label={`${done ? "View" : "Mark"} attendance, ${s.orgUnit.name} ${s.course?.name ?? ""}`.trim()}
                        >
                          {done ? "View" : "Mark"}
                        </Link>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </AsyncState>
    </section>
  );
}

function AccountantView({ summary }: { summary: Summary }) {
  return (
    <>
      <div className="stat-grid" style={{ marginBottom: 24 }}>
        <StatCard
          label="Overdue"
          value={rupees(summary.overdueInvoiceTotal ?? 0)}
          sentiment={Number(summary.overdueInvoiceTotal ?? 0) > 0 ? "bad" : "good"}
        />
        <StatCard label="Outstanding" value={rupees(summary.outstandingInvoiceTotal ?? 0)} />
        <StatCard label="Collected this month" value={rupees(summary.collectedThisMonthTotal ?? 0)} accent="accent-2" />
      </div>
      <div className="row">
        <Link to="/dashboard/fees?status=OVERDUE" className="btn btn-primary">
          See overdue invoices ({summary.overdueInvoiceCount ?? 0})
        </Link>
        <Link to="/dashboard/fees" className="btn btn-secondary">
          All invoices
        </Link>
      </div>
    </>
  );
}

const SETUP_STEPS = [
  {
    title: "Set up your structure",
    body: "Define how your institute is arranged — classes, batches, sections, whatever fits.",
    to: "/dashboard/structure",
    label: "Go to Structure",
    ownerOnly: true,
  },
  {
    title: "Add your students",
    body: "Add students one at a time, or paste a whole class from a spreadsheet.",
    to: "/dashboard/students",
    label: "Go to Students",
  },
  {
    title: "Add subjects and a timetable",
    body: "Attach subjects to a group and assign a teacher, so schedules and attendance have something to track.",
    to: "/dashboard/courses",
    label: "Go to Subjects",
  },
];

/** A brand-new institute would otherwise see four zero-value stat cards and
 * "No classes scheduled," which reads like a quiet day rather than "nothing
 * is set up yet." This is a concrete first-run checklist instead. */
function SetupChecklist({ isOwner }: { isOwner: boolean }) {
  const steps = SETUP_STEPS.filter((s) => isOwner || !s.ownerOnly);
  return (
    <div>
      <p className="text-muted" style={{ marginBottom: 24, maxWidth: 520 }}>
        Welcome to Clazzo! Here's the order that gets you up and running fastest.
      </p>
      <ol className="stack" style={{ listStyle: "none", padding: 0, margin: 0, maxWidth: 560 }}>
        {steps.map((step, i) => (
          <li key={step.to} className="card card-md list-row">
            <span className="step-dot" aria-hidden="true">{i + 1}</span>
            <div style={{ flex: 1 }}>
              <div style={{ fontFamily: "var(--font-heading)", fontSize: 16.5, marginBottom: 2 }}>{step.title}</div>
              <p className="text-muted" style={{ margin: 0, fontSize: 13 }}>{step.body}</p>
            </div>
            <Link to={step.to} className="btn btn-secondary" style={{ flexShrink: 0 }}>
              {step.label}
            </Link>
          </li>
        ))}
      </ol>
    </div>
  );
}
