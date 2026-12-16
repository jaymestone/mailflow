/** The roster the booking sheet tracks, as the summariser may name it.
 *
 * Kavita Shah is deliberately absent: Jayme no longer represents her
 * (2026-10-08). "Sam Reider & the Human Hands" is "Sam Reider". */
export const SHEET_ROSTER = [
  "The Little Mercies",
  "Rakish",
  "Amanda Pascali",
  "Sam Reider",
  "Jorge Glem & Sam Reider",
  "Lily Henley",
  "Samir Langus",
  "Charlie & The Tropicales",
  "Summer Camargo",
  "Bonnie Paine",
] as const;

export type RosterArtist = (typeof SHEET_ROSTER)[number];

/** Each artist's workbook tab in [MASTER] Tour Dates, by year. */
export function workbookTab(artist: string, year: number | string): string {
  return `${artist.replace(/^The\s+/, "")} ${year} Workbook`;
}

export const MASTER_SPREADSHEET_ID = "1xcDRCQt0jsh2zq9UCO2ujltM8kVaFZ5rBJFQ3oty7Sc";

/** Each artist's own "<Artist> / Tour Dates" file, where they read their
 * Day by day copy and type into "My dates". */
export const ARTIST_FILES: Record<string, string> = {
  "The Little Mercies": "1zsQW0WO3_xkMfCz6Lhgya5pa0hOAmtRNOOy7sNAtB_w",
  Rakish: "1LJOOpCNRn4m4rMWVj1MXoiTBdQSzX76D7pb9RC6M7n8",
  "Amanda Pascali": "1Xy86N5ct-dD4BGOGsug3hmRfrv39LRmqAGDWveRUuSE",
  "Charlie & The Tropicales": "1LD-coW8p4JmgRmg0M6KiZftwy56VBQug3tbc37uBouM",
  "Sam Reider": "1ruGBXfqIM20rBhd4fIIAjG57L-J1s2Be2rlJelaPSD8",
  "Jorge Glem & Sam Reider": "194eQFDZcG1gWUa7IzLxn9MgsuJKERK8ddkcxgC6C3rk",
  "Lily Henley": "1MSEUF4L6dINI5q4TsFSEY_03PATPLFoqS9b82UzdjXk",
  "Samir Langus": "1_1FTIj6TE14KSjKK4-_j0I4m3UdGv-9JWg_cykLsRDc",
  "Summer Camargo": "1BK1K2iPX_N7WN5MpSoVdOzJs-ATfMuefvztW9PTuuBM",
  "Bonnie Paine": "1PzCEq5rRVsG2NVOttf9k_3hVD_1xzvjul7EcvoF0Qao",
};
