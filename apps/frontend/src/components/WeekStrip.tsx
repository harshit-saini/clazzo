import { useRef } from "react";

const DAY = 86400000;

function addDays(iso: string, n: number) {
  return new Date(new Date(`${iso}T00:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);
}

/**
 * A row of day pills (Sun 17, Mon 18 …) around `value`. The selected day is
 * a solid ink pill and today carries a small dot. Works as a radio group:
 * arrow keys move the selection.
 */
export function WeekStrip({
  value,
  onChange,
  today,
  before = 3,
  after = 3,
  label = "Choose a day",
}: {
  value: string;
  onChange: (iso: string) => void;
  today: string;
  before?: number;
  after?: number;
  label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const days = Array.from({ length: before + after + 1 }, (_, i) => addDays(today, i - before));

  function onKeyDown(e: React.KeyboardEvent) {
    const idx = days.indexOf(value);
    let next = idx;
    if (e.key === "ArrowRight") next = Math.min(days.length - 1, idx + 1);
    else if (e.key === "ArrowLeft") next = Math.max(0, idx - 1);
    else return;
    e.preventDefault();
    onChange(days[next]);
    requestAnimationFrame(() => ref.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus());
  }

  return (
    <div ref={ref} className="week-strip" role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
      {days.map((iso) => {
        const d = new Date(`${iso}T00:00:00Z`);
        const selected = iso === value;
        return (
          <button
            key={iso}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            className={`week-day${iso === today ? " week-day-today" : ""}`}
            onClick={() => onChange(iso)}
            aria-label={d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }) + (iso === today ? " (today)" : "")}
          >
            <span className="week-day-name">{d.toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" })}</span>
            <span className="week-day-num">{d.getUTCDate()}</span>
          </button>
        );
      })}
    </div>
  );
}
