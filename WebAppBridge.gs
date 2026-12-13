/* ============================================================
 * WEB APP BRIDGE — lets the 10MS Audit website (Vercel) read and
 * write this spreadsheet without any Google Cloud setup.
 *
 * SETUP (once):
 * 1. Apps Script editor -> "+" next to Files -> Script -> name it
 *    WebAppBridge -> paste this whole file -> Save.
 * 2. Deploy -> New deployment -> type "Web app"
 *      Execute as:      Me
 *      Who has access:  Anyone
 *    -> Deploy -> authorize -> copy the Web app URL (ends with /exec).
 * 3. Put that URL in Vercel as SHEETS_BRIDGE_URL.
 *
 * "Anyone" only means the URL is reachable; every call must carry the
 * secret below, which only the Vercel server knows. Nothing else in
 * this project is changed by this file.
 * ============================================================ */
const WEBAPP_BRIDGE_SECRET = "PASTE_THE_SAME_SECRET_AS_SHEETS_BRIDGE_SECRET";

function doGet() {
  return bridgeJson_({ ok: true, result: "10MS Audit bridge is running." });
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || "{}");
  } catch (error) {
    return bridgeJson_({ ok: false, error: "Bad JSON" });
  }
  if (req.secret !== WEBAPP_BRIDGE_SECRET) {
    return bridgeJson_({ ok: false, error: "Unauthorized" });
  }
  try {
    return bridgeJson_({ ok: true, result: bridgeAction_(req) });
  } catch (error) {
    return bridgeJson_({ ok: false, error: error.message });
  }
}

function bridgeAction_(req) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const tz = ss.getSpreadsheetTimeZone();

  if (req.action === "get") return bridgeRead_(ss, tz, req.range, req.render);
  if (req.action === "exists") return Boolean(ss.getSheetByName(req.title));

  const lock = LockService.getDocumentLock();
  lock.waitLock(20000);
  try {
    if (req.action === "update") {
      const start = ss.getRange(req.range);
      const values = req.values || [];
      if (!values.length) return 0;
      start.getSheet()
        .getRange(start.getRow(), start.getColumn(), values.length, values[0].length)
        .setValues(values);
      return values.length;
    }
    if (req.action === "append") {
      const sheet = bridgeSheetOf_(ss, req.range);
      const values = req.values || [];
      if (!values.length) return 0;
      sheet.getRange(sheet.getLastRow() + 1, 1, values.length, values[0].length).setValues(values);
      return values.length;
    }
    if (req.action === "addSheet") {
      if (ss.getSheetByName(req.title)) return true;
      const sheet = ss.insertSheet(req.title);
      if (req.hidden) sheet.hideSheet();
      return true;
    }
    if (req.action === "deleteRow") {
      const sheet = ss.getSheetByName(req.title);
      if (!sheet) throw new Error("No tab " + req.title);
      sheet.deleteRow(Number(req.row));
      return true;
    }
  } finally {
    lock.releaseLock();
  }
  throw new Error("Unknown action " + req.action);
}

function bridgeSheetOf_(ss, a1) {
  const name = String(a1).split("!")[0].replace(/^'|'$/g, "").replace(/''/g, "'");
  const sheet = ss.getSheetByName(name);
  if (!sheet) throw new Error("No tab " + name);
  return sheet;
}

// Same shape as the Sheets API: UNFORMATTED_VALUE + SERIAL_NUMBER dates,
// or FORMULA (formula text where there is one, else the value).
function bridgeRead_(ss, tz, a1, render) {
  const sheet = bridgeSheetOf_(ss, a1);
  const lastRow = sheet.getLastRow();
  if (lastRow < 1) return [];
  let range = ss.getRange(a1);
  const rows = Math.min(range.getNumRows(), lastRow - range.getRow() + 1);
  const cols = Math.min(range.getNumColumns(), Math.max(1, sheet.getLastColumn() - range.getColumn() + 1));
  if (rows < 1 || cols < 1) return [];
  range = sheet.getRange(range.getRow(), range.getColumn(), rows, cols);

  const values = range.getValues();
  const formulas = render === "FORMULA" ? range.getFormulas() : null;
  const epoch = Date.UTC(1899, 11, 30);

  const out = values.map(function(row, r) {
    const line = row.map(function(v, c) {
      if (formulas && formulas[r][c]) return formulas[r][c];
      if (v instanceof Date) {
        const p = Utilities.formatDate(v, tz, "yyyy-MM-dd-HH-mm-ss").split("-").map(Number);
        return (Date.UTC(p[0], p[1] - 1, p[2], p[3], p[4], p[5]) - epoch) / 86400000;
      }
      return v;
    });
    while (line.length && line[line.length - 1] === "") line.pop();
    return line;
  });
  while (out.length && !out[out.length - 1].length) out.pop();
  return out;
}

function bridgeJson_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
