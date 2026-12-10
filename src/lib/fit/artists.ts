// Which roster artists an email names, so the fit check can judge each
// venue × artist pairing before it goes out (src/lib/fit/fitCheck.ts).

export const FIT_ARTISTS = [
  "Summer Camargo",
  "Samir Langus",
  "The Little Mercies",
  "Rakish",
  "Charlie & The Tropicales",
  "Amanda Pascali",
  "Bonnie Paine",
  "Jorge Glem & Sam Reider",
  "Sam Reider & The Human Hands",
  "Lily Henley",
] as const;
export type FitArtist = (typeof FIT_ARTISTS)[number];

// Longest, most specific first: "Jorge Glem & Sam Reider" must win over the
// bare "Sam Reider" that otherwise means the Human Hands.
const PATTERNS: [FitArtist, RegExp][] = [
  ["Jorge Glem & Sam Reider", /jorge[\s-]+glem[\s-]+(?:&|and|&amp;)[\s-]+sam[\s-]+reider/gi],
  ["Sam Reider & The Human Hands", /sam[\s-]+reider(?:[\s-]+(?:&|and|&amp;)[\s-]+the[\s-]+human[\s-]+hands)?/gi],
  ["Summer Camargo", /summer[\s-]+camargo/gi],
  ["Samir Langus", /samir[\s-]+lang[ui]s/gi],
  ["The Little Mercies", /(?:the[\s-]+)?little[\s-]+mercies/gi],
  ["Rakish", /\brakish\b/gi],
  ["Charlie & The Tropicales", /charlie[\s-]+(?:&|and|&amp;)[\s-]+the[\s-]+tropicales/gi],
  ["Amanda Pascali", /amanda[\s-]+pascali/gi],
  ["Bonnie Paine", /bonnie[\s-]+paine/gi],
  ["Lily Henley", /lily[\s-]+henley/gi],
];

/** Roster artists named in an email (names or /agency/<slug> links), in roster order. */
export function artistsIn(text: string): FitArtist[] {
  let t = text;
  const found = new Set<FitArtist>();
  for (const [artist, re] of PATTERNS) {
    if (re.test(t)) found.add(artist);
    re.lastIndex = 0;
    t = t.replace(re, " ");
  }
  return FIT_ARTISTS.filter((a) => found.has(a));
}
