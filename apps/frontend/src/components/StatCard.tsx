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
}: {
  label: string;
  value: string | number;
  /** Kept for older call sites; the tile colour now comes from its position. */
  accent?: "accent" | "accent-2";
  sentiment?: Sentiment;
}) {
  return (
    <div className={`stat-card${sentiment ? ` stat-${sentiment}` : ""}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
    </div>
  );
}
