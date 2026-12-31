import type { CSSProperties } from "react";

type Sentiment = "good" | "neutral" | "bad";

/**
 * A soft pastel tile with a label and a big number. The tile colour cycles
 * by position in `.stat-grid` purely for variety; meaning is carried by
 * `sentiment` (bad = red number, good = green), never by the tile colour.
 */
export function StatCard({
  label,
  value,
  sentiment,
  note,
}: {
  label: string;
  value: string | number;
  /** Kept for older call sites; the tile colour now comes from its position. */
  accent?: "accent" | "accent-2";
  sentiment?: Sentiment;
  /** A short line under the number, e.g. where the value comes from. */
  note?: string;
}) {
  // The value may wrap between words but not inside a figure, so the longest
  // single word decides how large the text can be (see .stat-value). Commas
  // and points take well under half the width of a digit.
  const digits = Math.max(...String(value).split(/\s+/).map((w) => w.length - 0.6 * (w.match(/[.,]/g)?.length ?? 0)));
  return (
    <div className={`stat-card${sentiment ? ` stat-${sentiment}` : ""}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value" style={{ "--stat-digits": digits } as CSSProperties}>
        {value}
      </div>
      {note && <div className="stat-note">{note}</div>}
    </div>
  );
}
