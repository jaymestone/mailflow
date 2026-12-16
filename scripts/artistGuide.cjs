// Puts a "Start here" guide tab at the front of each artist's
// "<Artist> / Tour Dates" file: how to read Confirmed Dates and Offers &
// Inquiries, and how to add blackout dates and shows they booked
// themselves. Locked so only Jayme and Anya can edit it.
//   node scripts/artistGuide.cjs ["Artist Name"]   (no name = every artist)
const { sheets } = require("./sheetGoogle.cjs");

const FILES = {
  "The Little Mercies": "1zsQW0WO3_xkMfCz6Lhgya5pa0hOAmtRNOOy7sNAtB_w",
  Rakish: "1LJOOpCNRn4m4rMWVj1MXoiTBdQSzX76D7pb9RC6M7n8",
  "Amanda Pascali": "1Xy86N5ct-dD4BGOGsug3hmRfrv39LRmqAGDWveRUuSE",
  "Sam Reider": "1ruGBXfqIM20rBhd4fIIAjG57L-J1s2Be2rlJelaPSD8",
  "Jorge Glem & Sam Reider": "194eQFDZcG1gWUa7IzLxn9MgsuJKERK8ddkcxgC6C3rk",
  "Lily Henley": "1MSEUF4L6dINI5q4TsFSEY_03PATPLFoqS9b82UzdjXk",
  "Samir Langus": "1_1FTIj6TE14KSjKK4-_j0I4m3UdGv-9JWg_cykLsRDc",
  "Charlie & The Tropicales": "1LD-coW8p4JmgRmg0M6KiZftwy56VBQug3tbc37uBouM",
  "Summer Camargo": "1BK1K2iPX_N7WN5MpSoVdOzJs-ATfMuefvztW9PTuuBM",
  "Bonnie Paine": "1PzCEq5rRVsG2NVOttf9k_3hVD_1xzvjul7EcvoF0Qao",
};
const TITLE = "Start here";
const C = (r, g, b) => ({ red: r, green: g, blue: b });

const content = (artist) => [
  ["title", `${artist}: your tour dates`],
  ["note", "This file stays up to date from Jayme's booking sheet, every 15 minutes. Read Day by day; add your own dates on My dates."],
  ["blank"],
  ["bar", "DAY BY DAY"],
  ["row", "What it is", "Every day from today on, in order, with every venue talking about that day on its own line, then the venues in touch with no date yet at the bottom. Many of these won't pan out. Nothing is booked until it says Confirmed."],
  ["swatch", "Own show", "A show you booked yourself (from My dates).", C(0.937, 0.898, 0.969)],
  ["swatch", "Unavailable", "A day you can't play (from My dates).", C(0.878, 0.878, 0.878)],
  ["swatch", "Confirmed", "Booked.", C(0.867, 0.945, 0.886)],
  ["swatch", "Hold", "The venue is holding the date. There may or may not be an offer yet.", C(0.867, 0.914, 0.984)],
  ["swatch", "Offer", "The venue has made a formal offer with a fee.", C(0.992, 0.941, 0.835)],
  ["swatch", "Asked", "A conversation about the date: we asked, or they asked, but no offer yet.", C(0.945, 0.953, 0.957)],
  ["row", "Orange edge", "Two or more venues are in play for the same day."],
  ["row", "Editing", "Read-only. If something looks wrong, let Jayme know."],
  ["blank"],
  ["bar", "MY DATES (YOURS TO EDIT)"],
  ["row", "What it is", "A plain list of your own shows and days you can't play. Add a line at the bottom; it shows up on Day by day (yours and Jayme's) within 15 minutes."],
  ["row", "Date / End date", "The day, e.g. Mar 5, 2027. For a run of days, fill in End date too; otherwise leave it blank."],
  ["row", "Type", "Own show, Unavailable, Tentative (a show of yours that isn't firm yet), or Available (a window you'd especially like gigs in; it doesn't block anything)."],
  ["row", "Venue, City, Notes", "For your own shows: the venue and city (e.g. Asheville, NC), plus anything Jayme should know."],
  ["row", "Changing or removing", "Edit or delete the line. The day frees up on the next update."],
  ["blank"],
  ["bar", "CONFIRMED DATES"],
  ["row", "What it is", "Every contracted show, with venue, fee, schedule and contacts. Read-only."],
  ["blank"],
  ["note", "Questions? Email Jayme at jayme@jaymestone.com."],
];

async function build(artist, id) {
  const meta = await sheets.spreadsheets.get({ spreadsheetId: id, fields: "sheets(properties(title,sheetId),protectedRanges(protectedRangeId))" });
  let tab = meta.data.sheets.find((s) => s.properties.title === TITLE);
  let sid = tab?.properties.sheetId;
  if (sid === undefined) {
    const r = await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: [{ addSheet: { properties: { title: TITLE, index: 0, gridProperties: { rowCount: 60, columnCount: 3, hideGridlines: true } } } }] } });
    sid = r.data.replies[0].addSheet.properties.sheetId;
  }
  const S = content(artist);
  const values = S.map((e) => (e[0] === "row" || e[0] === "swatch" ? [e[1], e[2]] : e[0] === "blank" ? [""] : [e[1]]));
  await sheets.spreadsheets.values.clear({ spreadsheetId: id, range: `'${TITLE}'!A1:C60` });
  await sheets.spreadsheets.values.update({ spreadsheetId: id, range: `'${TITLE}'!A1`, valueInputOption: "RAW", requestBody: { values } });
  const rr = (i, c0 = 0, c1 = 2) => ({ sheetId: sid, startRowIndex: i, endRowIndex: i + 1, startColumnIndex: c0, endColumnIndex: c1 });
  const all = { sheetId: sid, startRowIndex: 0, endRowIndex: 60, startColumnIndex: 0, endColumnIndex: 3 };
  const reqs = [
    ...((tab && tab.protectedRanges) || []).map((p) => ({ deleteProtectedRange: { protectedRangeId: p.protectedRangeId } })),
    { unmergeCells: { range: all } },
    { repeatCell: { range: all, cell: { userEnteredFormat: { wrapStrategy: "WRAP", verticalAlignment: "TOP", padding: { top: 4, bottom: 4, left: 8, right: 8 }, textFormat: { fontFamily: "Arial", fontSize: 10 } } }, fields: "userEnteredFormat" } },
    { updateDimensionProperties: { range: { sheetId: sid, dimension: "COLUMNS", startIndex: 0, endIndex: 1 }, properties: { pixelSize: 250 }, fields: "pixelSize" } },
    { updateDimensionProperties: { range: { sheetId: sid, dimension: "COLUMNS", startIndex: 1, endIndex: 2 }, properties: { pixelSize: 680 }, fields: "pixelSize" } },
    { updateSheetProperties: { properties: { sheetId: sid, index: 0, gridProperties: { hideGridlines: true } }, fields: "index,gridProperties.hideGridlines" } },
  ];
  S.forEach((e, i) => {
    if (e[0] === "title") reqs.push({ mergeCells: { range: rr(i), mergeType: "MERGE_ALL" } }, { repeatCell: { range: rr(i), cell: { userEnteredFormat: { textFormat: { bold: true, fontSize: 16, foregroundColor: C(0.11, 0.27, 0.53) }, padding: { top: 10, bottom: 6, left: 8, right: 8 } } }, fields: "userEnteredFormat(textFormat,padding)" } });
    if (e[0] === "note") reqs.push({ mergeCells: { range: rr(i), mergeType: "MERGE_ALL" } }, { repeatCell: { range: rr(i), cell: { userEnteredFormat: { textFormat: { fontSize: 10, foregroundColor: C(0.25, 0.25, 0.25) } } }, fields: "userEnteredFormat.textFormat" } });
    if (e[0] === "bar") reqs.push({ mergeCells: { range: rr(i), mergeType: "MERGE_ALL" } }, { repeatCell: { range: rr(i), cell: { userEnteredFormat: { backgroundColor: C(0.11, 0.27, 0.53), textFormat: { bold: true, fontSize: 11, foregroundColor: C(1, 1, 1) }, padding: { top: 6, bottom: 6, left: 8, right: 8 }, verticalAlignment: "MIDDLE" } }, fields: "userEnteredFormat(backgroundColor,textFormat,padding,verticalAlignment)" } });
    if (e[0] === "row" || e[0] === "swatch")
      reqs.push(
        { repeatCell: { range: rr(i, 0, 1), cell: { userEnteredFormat: { textFormat: { bold: true, fontSize: 10 }, ...(e[0] === "swatch" ? { backgroundColor: e[3] } : {}) } }, fields: "userEnteredFormat(textFormat" + (e[0] === "swatch" ? ",backgroundColor)" : ")") } },
        { updateBorders: { range: rr(i), bottom: { style: "SOLID", color: C(0.88, 0.88, 0.88) } } },
      );
  });
  reqs.push({ autoResizeDimensions: { dimensions: { sheetId: sid, dimension: "ROWS", startIndex: 0, endIndex: 60 } } });
  S.forEach((e, i) => { if (e[0] === "blank") reqs.push({ updateDimensionProperties: { range: { sheetId: sid, dimension: "ROWS", startIndex: i, endIndex: i + 1 }, properties: { pixelSize: 12 }, fields: "pixelSize" } }); });
  reqs.push({ addProtectedRange: { protectedRange: { range: { sheetId: sid }, description: "Guide -- edited by Jayme", editors: { users: ["jayme@jaymestone.com", "admin@jaymestone.com"] } } } });
  await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: reqs } });
}

(async () => {
  const only = process.argv[2];
  for (const [artist, id] of Object.entries(FILES)) {
    if (only && artist !== only) continue;
    await build(artist, id);
    console.log(artist, "done");
    await new Promise((r) => setTimeout(r, 2500));
  }
})().catch((e) => {
  console.error("ERR", e.message);
  process.exit(1);
});
