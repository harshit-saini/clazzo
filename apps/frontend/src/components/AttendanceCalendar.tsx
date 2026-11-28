import { useMemo, useState } from "react";
import { api } from "../lib/api";
import { useApiData } from "../lib/useApiData";
import { formatTimeRange, isoDay, isoMonth } from "../lib/format";
import { AsyncState } from "./AsyncState";

export interface CalendarItem {
  date: string; // YYYY-MM-DD
  status: "PRESENT" | "ABSENT" | "LATE" | "EXCUSED";
  sessionStatus: string;
  subject: string;
  startTime: string;
  endTime: string;
}

const STATUS_LABEL: Record<CalendarItem["status"], string> = {
  PRESENT: "Present",
  ABSENT: "Absent",
  LATE: "Late",
  EXCUSED: "Excused",
};

// When a day has several classes, the "worst" mark colours the day.
const SEVERITY: CalendarItem["status"][] = ["ABSENT", "LATE", "EXCUSED", "PRESENT"];

function shiftMonth(month: string, by: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}

/**
 * A month grid of one student's attendance: each day tinted by its mark
 * (present mint, absent pink, late lemon, excused lavender), with the day's
 * classes listed when a day is selected. `endpoint` is the month API —
 * staff, student and guardian each have their own — called with ?month=.
 */
export function AttendanceCalendar({ endpoint, title = "Attendance calendar" }: { endpoint: string; title?: string }) {
  const [month, setMonth] = useState(isoMonth());
  const [selected, setSelected] = useState<string | null>(null);
  const sep = endpoint.includes("?") ? "&" : "?";
  const { data, loading, error, reload } = useApiData(
    () => api.get<{ month: string; items: CalendarItem[] }>(`${endpoint}${sep}month=${month}`),
    [endpoint, month]
  );

  const byDay = useMemo(() => {
    const map = new Map<string, CalendarItem[]>();
    for (const item of data?.items ?? []) map.set(item.date, [...(map.get(item.date) ?? []), item]);
    return map;
  }, [data]);

  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = first.getUTCDay(); // Sunday-first grid
  const today = isoDay(0);
  const monthLabel = first.toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });

  const counts = { PRESENT: 0, ABSENT: 0, LATE: 0, EXCUSED: 0 } as Record<CalendarItem["status"], number>;
  for (const it of data?.items ?? []) counts[it.status] += 1;
  const marked = counts.PRESENT + counts.ABSENT + counts.LATE + counts.EXCUSED;
  const pct = marked ? Math.round(((counts.PRESENT + counts.LATE) / marked) * 100) : null;

  const selectedItems = selected ? byDay.get(selected) ?? [] : [];

  return (
    <section className="cal" aria-label={title}>
      <div className="cal-head">
        <button type="button" className="btn btn-secondary btn-icon" aria-label="Previous month" onClick={() => { setMonth(shiftMonth(month, -1)); setSelected(null); }}>
          ‹
        </button>
        <h3 className="cal-title" aria-live="polite">{monthLabel}</h3>
        <button
          type="button"
          className="btn btn-secondary btn-icon"
          aria-label="Next month"
          disabled={month >= isoMonth()}
          onClick={() => { setMonth(shiftMonth(month, 1)); setSelected(null); }}
        >
          ›
        </button>
      </div>

      <AsyncState loading={loading} error={error} data={data} onRetry={reload}>
        {() => (
          <>
            <div className="cal-grid" role="grid" aria-label={`${monthLabel} attendance`}>
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                <div key={d} className="cal-dow" role="columnheader">{d}</div>
              ))}
              {Array.from({ length: lead }, (_, i) => <div key={`pad-${i}`} className="cal-pad" />)}
              {Array.from({ length: daysInMonth }, (_, i) => {
                const iso = `${month}-${String(i + 1).padStart(2, "0")}`;
                const items = byDay.get(iso) ?? [];
                const worst = SEVERITY.find((s) => items.some((it) => it.status === s));
                const label = items.length
                  ? `${i + 1}: ${items.map((it) => `${it.subject} ${STATUS_LABEL[it.status]}`).join(", ")}`
                  : `${i + 1}: no classes marked`;
                return (
                  <button
                    key={iso}
                    type="button"
                    role="gridcell"
                    className={`cal-day${worst ? ` cal-${worst.toLowerCase()}` : ""}${iso === today ? " cal-today" : ""}${selected === iso ? " cal-selected" : ""}`}
                    aria-label={label}
                    aria-pressed={selected === iso}
                    disabled={items.length === 0}
                    onClick={() => setSelected(selected === iso ? null : iso)}
                  >
                    <span className="cal-num">{i + 1}</span>
                    {items.length > 1 && <span className="cal-count">{items.length}</span>}
                  </button>
                );
              })}
            </div>

            <div className="cal-legend">
              {(["PRESENT", "ABSENT", "LATE", "EXCUSED"] as const).map((s) => (
                <span key={s} className="cal-key">
                  <span className={`cal-swatch cal-${s.toLowerCase()}`} aria-hidden="true" />
                  {STATUS_LABEL[s]} <strong>{counts[s]}</strong>
                </span>
              ))}
              {pct !== null && <span className="cal-key cal-pct">{pct}% this month</span>}
            </div>
            <p className="text-muted" style={{ fontSize: 12.5, margin: "6px 0 0" }}>Late counts as present. Tap a day to see its classes.</p>

            {selected && (
              <ul className="lesson-list" style={{ marginTop: 12 }} aria-label={`Classes on ${selected}`}>
                {selectedItems.map((it, idx) => (
                  <li key={idx} className="lesson">
                    <div className="lesson-main">
                      <span className="lesson-title">{it.subject}</span>
                      <span className="lesson-sub">{formatTimeRange(it.startTime, it.endTime)}</span>
                    </div>
                    <span className={`tag ${it.status === "PRESENT" ? "tag-accent-2" : it.status === "ABSENT" ? "tag-danger" : it.status === "LATE" ? "tag-warning" : "tag-accent"}`}>
                      {STATUS_LABEL[it.status]}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </AsyncState>
    </section>
  );
}
