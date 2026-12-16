// One-time switch from the artist workbooks to the Day by day tabs (Jayme,
// Dec 16 2026: "can these pages replace the workbooks? I don't need both").
//   - Master gets "Add a date" (Jayme's own entries: phone deals, holds).
//   - Each artist file gets "My dates", seeded with the own shows and
//     blackouts they'd marked in the workbook's H:J, as date ranges.
//   - Those H:J cells are then cleared on both sides (workbook and the
//     artist's Offers & Inquiries mirror), so My dates is the only source.
//   - The workbooks, Offers & Inquiries, Leads, Date Options, Routing and the
//     push/list tabs are hidden (never deleted).
//   node scripts/dayByDaySwitch.cjs          dry run
//   node scripts/dayByDaySwitch.cjs --apply
const { sheets, MASTER } = require("./sheetGoogle.cjs");
const APPLY = process.argv.includes("--apply");

const FILES = {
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
const ROSTER = Object.keys(FILES);
const short = (a) => a.replace(/^The\s+/, "");
const iso = (n) => new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 864e5).toISOString().slice(0, 10);
const hex = (h) => ({ red: parseInt(h.slice(1, 3), 16) / 255, green: parseInt(h.slice(3, 5), 16) / 255, blue: parseInt(h.slice(5, 7), 16) / 255 });
const EDITORS = { users: ["jayme@jaymestone.com", "admin@jaymestone.com"] };
const HIDE = /( \d{4} Workbook$|^Leads$|^Date Options$|^Routing$|^Push · |^List · |^Options · )/;

// A header row + validation + formats for a plain entry list.
function listRequests(sid, header, widths, validations, dateCols) {
  const C = (s) => ({ userEnteredValue: { stringValue: s }, userEnteredFormat: { backgroundColor: hex("#1f2a44"), horizontalAlignment: "LEFT", textFormat: { bold: true, foregroundColorStyle: { rgbColor: hex("#ffffff") } } } });
  const reqs = [
    { updateSheetProperties: { properties: { sheetId: sid, gridProperties: { frozenRowCount: 1, columnCount: header.length } }, fields: "gridProperties(frozenRowCount,columnCount)" } },
    { repeatCell: { range: { sheetId: sid, startRowIndex: 1 }, cell: { userEnteredFormat: { horizontalAlignment: "LEFT", verticalAlignment: "MIDDLE", wrapStrategy: "WRAP", textFormat: { fontFamily: "Roboto", fontSize: 10 } } }, fields: "userEnteredFormat(horizontalAlignment,verticalAlignment,wrapStrategy,textFormat)" } },
    { updateCells: { start: { sheetId: sid, rowIndex: 0, columnIndex: 0 }, rows: [{ values: header.map(C) }], fields: "userEnteredValue,userEnteredFormat" } },
    ...widths.map((px, i) => ({ updateDimensionProperties: { range: { sheetId: sid, dimension: "COLUMNS", startIndex: i, endIndex: i + 1 }, properties: { pixelSize: px }, fields: "pixelSize" } })),
    ...dateCols.map((c) => ({ repeatCell: { range: { sheetId: sid, startRowIndex: 1, startColumnIndex: c, endColumnIndex: c + 1 }, cell: { userEnteredFormat: { numberFormat: { type: "DATE", pattern: "mmm d, yyyy" } }, dataValidation: { condition: { type: "DATE_IS_VALID" }, strict: true, inputMessage: "A date, e.g. Mar 5, 2027" } }, fields: "userEnteredFormat.numberFormat,dataValidation" } })),
    ...validations.map(([c, values]) => ({ setDataValidation: { range: { sheetId: sid, startRowIndex: 1, startColumnIndex: c, endColumnIndex: c + 1 }, rule: { condition: { type: "ONE_OF_LIST", values: values.map((v) => ({ userEnteredValue: v })) }, strict: true, showCustomUi: true } } })),
    { addProtectedRange: { protectedRange: { range: { sheetId: sid, startRowIndex: 0, endRowIndex: 1 }, description: "Column headers", editors: EDITORS } } },
  ];
  return reqs;
}

async function addTab(id, title, index) {
  const meta = (await sheets.spreadsheets.get({ spreadsheetId: id, fields: "sheets.properties(title,sheetId)" })).data.sheets.map((s) => s.properties);
  const have = meta.find((p) => p.title === title);
  if (have) return { sid: have.sheetId, created: false };
  const r = await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: [{ addSheet: { properties: { title, index, gridProperties: { rowCount: 500, columnCount: 8 } } } }] } });
  return { sid: r.data.replies[0].addSheet.properties.sheetId, created: true };
}

(async () => {
  const meta = (await sheets.spreadsheets.get({ spreadsheetId: MASTER, fields: "sheets.properties(title,sheetId,hidden)" })).data.sheets.map((s) => s.properties);
  const wbTabs = meta.filter((p) => / \d{4} Workbook$/.test(p.title)).map((p) => p.title);
  const grids = (await sheets.spreadsheets.values.batchGet({ spreadsheetId: MASTER, ranges: wbTabs.map((t) => `'${t}'!A2:J400`), valueRenderOption: "UNFORMATTED_VALUE" })).data.valueRanges;

  // ---- Own shows and blackouts from H:J, as ranges -----------------------
  const seed = {}; // artist -> rows
  const clears = []; // workbook H:J ranges to clear
  wbTabs.forEach((tab, i) => {
    const artist = ROSTER.find((a) => tab.startsWith(short(a) + " ") && tab.replace(/ \d{4} Workbook$/, "") === short(a));
    if (!artist) return;
    const rows = grids[i].values || [];
    let last = 0;
    const runs = [];
    rows.forEach((r, k) => {
      if (typeof r[0] !== "number") return;
      last = k;
      const h = String(r[7] ?? "").trim(), where = String(r[8] ?? "").trim(), note = String(r[9] ?? "").trim();
      if (!h && !where && !note) return;
      const type = /^unavail/i.test(h) ? "Unavailable" : /^tentative/i.test(h) ? "Tentative" : "Own show";
      const prev = runs[runs.length - 1];
      if (prev && prev.k === k - 1 && prev.type === type && prev.where === where && prev.note === note) { prev.end = iso(r[0]); prev.k = k; return; }
      runs.push({ start: iso(r[0]), end: iso(r[0]), k, type, where, note, h });
    });
    clears.push(`'${tab}'!H2:J${last + 2}`);
    for (const x of runs) {
      const freeText = x.h && !/^(unavail|booked|tentative)/i.test(x.h) ? x.h : "";
      const notes = [freeText, x.type === "Unavailable" ? x.note : ""].filter(Boolean).join(" · ");
      (seed[artist] = seed[artist] || []).push([x.start, x.end === x.start ? "" : x.end, x.type, x.type === "Unavailable" ? "" : x.note, x.where, notes]);
    }
  });
  for (const a of ROSTER) console.log(a.padEnd(28), (seed[a] || []).length, "My dates lines");
  const hide = meta.filter((p) => HIDE.test(p.title) && !p.hidden).map((p) => p.title);
  console.log("hide in Master:", hide.length, hide.join(" | "));
  if (!APPLY) return console.log("(dry run)");

  // ---- Add a date (Master) ----------------------------------------------
  const add = await addTab(MASTER, "Add a date", 2);
  if (add.created) await sheets.spreadsheets.batchUpdate({ spreadsheetId: MASTER, requestBody: { requests: [
    ...listRequests(add.sid, ["Artist", "Date", "End date (optional)", "Status", "Venue", "City, ST", "Fee", "Notes"], [190, 110, 130, 100, 240, 140, 80, 360], [[0, ROSTER], [3, ["Confirmed", "Hold", "Offer", "Asked", "Own show", "Unavailable"]]], [1, 2]),
    { updateSheetProperties: { properties: { sheetId: add.sid, tabColor: hex("#137333") }, fields: "tabColor" } },
  ] } });
  console.log("Add a date", add.created ? "created" : "exists");

  // ---- My dates (artist files) ------------------------------------------
  for (const [artist, id] of Object.entries(FILES)) {
    const my = await addTab(id, "My dates", 2);
    if (my.created) {
      await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: [
        ...listRequests(my.sid, ["Date", "End date (optional)", "Type", "Venue", "City, ST", "Notes"], [120, 140, 110, 240, 160, 380], [[2, ["Own show", "Unavailable", "Tentative", "Available"]]], [0, 1]),
        { updateSheetProperties: { properties: { sheetId: my.sid, tabColor: hex("#6a1b9a") }, fields: "tabColor" } },
      ] } });
      if (seed[artist]?.length) await sheets.spreadsheets.values.update({ spreadsheetId: id, range: "'My dates'!A2", valueInputOption: "USER_ENTERED", requestBody: { values: seed[artist] } });
    }
    // Offers & Inquiries: clear the artist columns, then hide the tab.
    const fm = (await sheets.spreadsheets.get({ spreadsheetId: id, fields: "sheets.properties(title,sheetId,hidden)" })).data.sheets.map((s) => s.properties);
    const oi = fm.filter((p) => /^Offers & Inquiries/.test(p.title));
    if (oi.length) {
      await sheets.spreadsheets.values.batchClear({ spreadsheetId: id, requestBody: { ranges: oi.map((p) => `'${p.title}'!H2:J400`) } });
      await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: oi.map((p) => ({ updateSheetProperties: { properties: { sheetId: p.sheetId, hidden: true }, fields: "hidden" } })) } });
    }
    console.log(artist, my.created ? `My dates created (${(seed[artist] || []).length} lines)` : "My dates exists", "· Offers & Inquiries hidden");
    await new Promise((r) => setTimeout(r, 1500));
  }

  // ---- Clear workbook H:J, hide old tabs --------------------------------
  await sheets.spreadsheets.values.batchClear({ spreadsheetId: MASTER, requestBody: { ranges: clears } });
  const ids = meta.filter((p) => hide.includes(p.title)).map((p) => p.sheetId);
  await sheets.spreadsheets.batchUpdate({ spreadsheetId: MASTER, requestBody: { requests: ids.map((sheetId) => ({ updateSheetProperties: { properties: { sheetId, hidden: true }, fields: "hidden" } })) } });
  console.log("cleared", clears.length, "workbook H:J ranges; hid", ids.length, "tabs");
})().catch((e) => { console.error("ERR", e.message); process.exit(1); });
