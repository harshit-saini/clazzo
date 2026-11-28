import type { ReactNode } from "react";

/**
 * A round pastel badge for a subject: a recognisable glyph for common
 * subjects (maths, sciences, languages, history…) and the initials
 * otherwise. The colour is derived from the name, so "Physics" is always the
 * same colour wherever it appears.
 */
const TONES = ["lavender", "mint", "pink", "lemon", "sky", "peach"] as const;

function hash(text: string) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h;
}

export function toneFor(name: string) {
  return TONES[hash(name.trim().toLowerCase()) % TONES.length];
}

const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" } as const;

const GLYPHS: { match: RegExp; svg: ReactNode }[] = [
  {
    match: /math|algebra|geometry|calculus|arith|statistic/i,
    svg: (
      <svg viewBox="0 0 24 24" {...stroke}>
        <path d="M5 7h5M7.5 4.5v5M14 7h5M5 16.5l4 4M9 16.5l-4 4M14 16h5M14 19.5h5" />
      </svg>
    ),
  },
  {
    match: /physic|science/i,
    svg: (
      <svg viewBox="0 0 24 24" {...stroke}>
        <circle cx="12" cy="12" r="1.6" />
        <ellipse cx="12" cy="12" rx="9" ry="3.6" />
        <ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(60 12 12)" />
        <ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(120 12 12)" />
      </svg>
    ),
  },
  {
    match: /chem/i,
    svg: (
      <svg viewBox="0 0 24 24" {...stroke}>
        <path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3M7.5 14h9" />
      </svg>
    ),
  },
  {
    match: /bio|zoo|botan|life/i,
    svg: (
      <svg viewBox="0 0 24 24" {...stroke}>
        <path d="M7 3c0 6 10 6 10 12s-10 6-10 6M17 3c0 6-10 6-10 12M8 7h8M8 17h8" />
      </svg>
    ),
  },
  {
    match: /hist|civic|social|polit/i,
    svg: (
      <svg viewBox="0 0 24 24" {...stroke}>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </svg>
    ),
  },
  {
    match: /geo|environment/i,
    svg: (
      <svg viewBox="0 0 24 24" {...stroke}>
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z" />
      </svg>
    ),
  },
  {
    match: /english|hindi|language|literature|french|spanish|sanskrit|grammar|writing|reading/i,
    svg: (
      <svg viewBox="0 0 24 24" {...stroke}>
        <path d="M4 20 9.5 5h1L16 20M6.2 14.5h7.6M16 9h4M18 7v4" />
      </svg>
    ),
  },
  {
    match: /comput|coding|program|it\b|ict/i,
    svg: (
      <svg viewBox="0 0 24 24" {...stroke}>
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="m9 9-2 2 2 2M15 9l2 2-2 2M8 20h8" />
      </svg>
    ),
  },
  {
    match: /art|draw|sketch|paint|design|craft/i,
    svg: (
      <svg viewBox="0 0 24 24" {...stroke}>
        <path d="M12 3a9 9 0 1 0 0 18c1.2 0 1.8-.9 1.4-2l-.3-.8c-.4-1.1.4-2.2 1.6-2.2H17a4 4 0 0 0 4-4c0-5-4-9-9-9Z" />
        <circle cx="7.5" cy="11" r="1" />
        <circle cx="11" cy="7" r="1" />
        <circle cx="16" cy="8.5" r="1" />
      </svg>
    ),
  },
  {
    match: /music|sing|dance/i,
    svg: (
      <svg viewBox="0 0 24 24" {...stroke}>
        <path d="M9 18V5l11-2v13" />
        <circle cx="6.5" cy="18" r="2.5" />
        <circle cx="17.5" cy="16" r="2.5" />
      </svg>
    ),
  },
  {
    match: /sport|physical|pe\b|yoga|games/i,
    svg: (
      <svg viewBox="0 0 24 24" {...stroke}>
        <circle cx="12" cy="12" r="9" />
        <path d="M5.5 5.5c3 3 3 10 0 13M18.5 5.5c-3 3-3 10 0 13" />
      </svg>
    ),
  },
  {
    match: /account|commerce|econ|business|finance/i,
    svg: (
      <svg viewBox="0 0 24 24" {...stroke}>
        <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
      </svg>
    ),
  },
];

function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  return (words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0]).toUpperCase();
}

export function SubjectIcon({ name, size = 44 }: { name: string; size?: number }) {
  const glyph = GLYPHS.find((g) => g.match.test(name))?.svg;
  return (
    <span
      className={`subject-icon tone-${toneFor(name)}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.34) }}
      aria-hidden="true"
    >
      {glyph ? <span className="subject-icon-glyph">{glyph}</span> : initials(name)}
    </span>
  );
}

/** A student/teacher avatar: initials on a pastel circle. */
export function Avatar({ name, size = 40 }: { name: string; size?: number }) {
  return (
    <span
      className={`subject-icon avatar tone-${toneFor(name)}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }}
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  );
}
