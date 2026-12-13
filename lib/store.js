/*
 * Admin writes. Everything is written to the SAME Google Sheet tabs the
 * Apps Script uses (Prog+Course, Manual Overrides), so the sheet, the web
 * app and the Chat snapshots always agree.
 */
import * as C from "./core.js";
import {
  readMappingSheet, readOverrideSheet, getValues, updateValues, appendValues,
  sheetExists, addSheet, deleteRow, invalidate, MAPPING_SHEET_NAME, OVERRIDE_SHEET_NAME
} from "./sheets.js";
import { TZ } from "./audit.js";

const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const ID = () => process.env.AUDIT_SPREADSHEET_ID;

function colLetter(n) {
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

const FIELD_HEADERS = {
  programName: ["Program Name", "Program", "Course"],
  courseName: ["Course Name", "Subject"],
  programId: ["Program ID", "ProgramID"],
  productId: ["Product ID", "ProductID"],
  courseId: ["Course ID", "CourseID"],
  subjectId: ["SubjectId", "Subject ID"],
  classCode: ["Class"],
  tagId: ["Tag ID", "TagID", "Tag Id"],
  scheduleProgram: ["Schedule Program", "Schedule Program Name", "Program Alias", "Dashboard Program"]
};
export const MAPPING_FIELDS = Object.keys(FIELD_HEADERS);

function pad(values) {
  const w = values.reduce((m, r) => Math.max(m, r.length), 0);
  return values.map((r) => {
    const o = r.slice();
    while (o.length < w) o.push("");
    return o.map((v) => (v == null ? "" : v));
  });
}

async function mappingLayout(fresh = true) {
  const values = pad(await readMappingSheet(fresh));
  const headerRow = C.findMappingHeaderRow_(values);
  if (headerRow < 0) throw new Error("Could not find the header row in Prog+Course.");
  const headers = values[headerRow].map((h) => String(h || "").trim());
  const col = {};
  for (const [field, names] of Object.entries(FIELD_HEADERS)) {
    const idx = headers.findIndex((h) => names.some((n) => n.toLowerCase() === h.toLowerCase()));
    col[field] = idx;
  }
  return { values, headerRow, headers, col };
}

/* List with carried-forward Program/Class shown explicitly. */
export async function listMappings() {
  const { values, headerRow, col } = await mappingLayout(false);
  const out = [];
  let carriedProgram = "";
  let carriedClass = "";
  for (let i = headerRow + 1; i < values.length; i++) {
    const r = values[i];
    const get = (f) => (col[f] >= 0 ? r[col[f]] : "");
    const rawProgram = get("programName");
    const rawClass = get("classCode");
    if (rawProgram) carriedProgram = rawProgram;
    if (rawClass) carriedClass = rawClass;
    if (r.every((c) => c === "")) continue;
    const item = { sheetRow: i + 1 };
    for (const f of MAPPING_FIELDS) item[f] = String(get(f) ?? "");
    item.programName = String(rawProgram || carriedProgram || "");
    item.classCode = String(rawClass || carriedClass || "");
    item.inherited = !rawProgram || !rawClass;
    item.usable = Boolean(item.courseName && item.programId && item.courseId);
    out.push(item);
  }
  return out;
}

function clean(v) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim();
}

function validate(m) {
  const errs = [];
  if (!clean(m.programName)) errs.push("Program Name is required");
  if (!clean(m.courseName)) errs.push("Course Name is required");
  if (!/^\d+([,;/|]\s*\d+)*$/.test(clean(m.programId))) errs.push("Program ID must be a number (or a list)");
  if (!/^\d+([,;/|]\s*\d+)*$/.test(clean(m.courseId))) errs.push("Course ID must be a number (or a list)");
  if (clean(m.productId) && !/^\d+([,;/|]\s*\d+)*$/.test(clean(m.productId))) errs.push("Product ID must be numeric");
  if (clean(m.tagId) && !/^\d+([,;/|]\s*\d+)*$/.test(clean(m.tagId))) errs.push("Tag ID must be numeric");
  if (errs.length) throw new Error(errs.join("; "));
}

// IDs written as text-safe values; a single number stays a number.
function cellFor(field, v) {
  const s = clean(v);
  if (!s) return "";
  if (/Id$/.test(field) && /^\d+$/.test(s)) return Number(s);
  return "'" + s; // literal text (no formula injection, no auto-format)
}

async function ensureScheduleColumn(layout) {
  if (layout.col.scheduleProgram >= 0) return layout;
  const newIdx = layout.headers.length;
  await updateValues(
    ID(),
    q(MAPPING_SHEET_NAME) + "!" + colLetter(newIdx + 1) + (layout.headerRow + 1),
    [["Schedule Program"]]
  );
  invalidate("mappings");
  return mappingLayout(true);
}

function buildRow(layout, m) {
  const width = Math.max(layout.headers.length, ...Object.values(layout.col).map((c) => c + 1));
  const row = new Array(width).fill(null);
  for (const f of MAPPING_FIELDS) {
    const c = layout.col[f];
    if (c >= 0) row[c] = cellFor(f, m[f]);
  }
  return row;
}

export async function addMapping(m) {
  validate(m);
  let layout = await mappingLayout(true);
  if (clean(m.scheduleProgram)) layout = await ensureScheduleColumn(layout);
  const row = buildRow(layout, m).map((v) => (v === null ? "" : v));
  await appendValues(ID(), q(MAPPING_SHEET_NAME) + "!A:" + colLetter(row.length), [row]);
  invalidate("mappings");
}

export async function updateMapping(sheetRow, m) {
  validate(m);
  let layout = await mappingLayout(true);
  if (clean(m.scheduleProgram)) layout = await ensureScheduleColumn(layout);
  if (sheetRow <= layout.headerRow + 1 || sheetRow > layout.values.length) throw new Error("Row not found");
  const row = buildRow(layout, m).map((v, i) => (v === null ? layout.values[sheetRow - 1][i] ?? "" : v));
  await updateValues(ID(), q(MAPPING_SHEET_NAME) + "!A" + sheetRow + ":" + colLetter(row.length) + sheetRow, [row]);
  invalidate("mappings");
}

export async function deleteMapping(sheetRow) {
  const layout = await mappingLayout(true);
  if (sheetRow <= layout.headerRow + 1 || sheetRow > layout.values.length) throw new Error("Row not found");
  // The next row may inherit Program/Class from this one — make it explicit first.
  const list = await listMappings();
  const next = list.find((x) => x.sheetRow === sheetRow + 1);
  if (next && next.inherited) {
    const nr = layout.values[sheetRow]; // 0-based index of sheetRow+1
    const updates = [];
    if (layout.col.programName >= 0 && !nr[layout.col.programName])
      updates.push({ c: layout.col.programName, v: next.programName });
    if (layout.col.classCode >= 0 && !nr[layout.col.classCode])
      updates.push({ c: layout.col.classCode, v: next.classCode });
    for (const u of updates)
      await updateValues(ID(), q(MAPPING_SHEET_NAME) + "!" + colLetter(u.c + 1) + (sheetRow + 1), [["'" + u.v]]);
  }
  await deleteRow(MAPPING_SHEET_NAME, sheetRow);
  invalidate("mappings");
}

/* ================= Manual overrides ================= */
const OVERRIDE_HEADERS = [
  "Row Key", "Column", "Override Value", "Date", "Time", "Program", "Subject", "Class Title", "Updated At", "Updated By"
];
const COLUMN_NAMES = {
  exam: "Daily Exam",
  recorded: "Recorded Classes",
  slide: "Lecture Slide/Slide",
  sheet: "Lecture Sheet"
};

async function ensureOverrideSheet() {
  if (await sheetExists(OVERRIDE_SHEET_NAME)) return;
  await addSheet(OVERRIDE_SHEET_NAME, false);
  await updateValues(ID(), q(OVERRIDE_SHEET_NAME) + "!A1:J1", [OVERRIDE_HEADERS]);
}

function nowStamp() {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
    }).formatToParts(new Date()).map((x) => [x.type, x.value])
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

export function buildOverrideValue({ text, url }) {
  const t = clean(text) || "Listed";
  const u = clean(url);
  if (u) {
    if (!/^https?:\/\//i.test(u)) throw new Error("Link must start with http:// or https://");
    return '=HYPERLINK("' + u.replace(/"/g, '""') + '","' + t.replace(/"/g, '""') + '")';
  }
  return "'" + t;
}

async function findOverrideRow(key, columnName) {
  const values = pad(await readOverrideSheet(true));
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (String(r[0] || "").trim() === key && C.statusColumnIndex_(r[1]) === C.statusColumnIndex_(columnName))
      return i + 1;
  }
  return 0;
}

export async function setOverride({ key, column, text, url, context = {} }, userEmail) {
  const columnName = COLUMN_NAMES[column];
  if (!columnName) throw new Error("Unknown column");
  if (!key) throw new Error("Missing row key");
  await ensureOverrideSheet();
  const row = [
    "'" + key,
    columnName,
    buildOverrideValue({ text, url }),
    "'" + (context.dateLabel || ""),
    "'" + (context.time || ""),
    "'" + (context.program || ""),
    "'" + (context.subject || ""),
    "'" + (context.title || ""),
    nowStamp(),
    "'" + (userEmail || "")
  ];
  const existing = await findOverrideRow(key, columnName);
  if (existing) await updateValues(ID(), q(OVERRIDE_SHEET_NAME) + "!A" + existing + ":J" + existing, [row]);
  else await appendValues(ID(), q(OVERRIDE_SHEET_NAME) + "!A:J", [row]);
  invalidate("overrides");
}

export async function clearOverride({ key, column }) {
  const columnName = COLUMN_NAMES[column];
  if (!columnName) throw new Error("Unknown column");
  const rowNo = await findOverrideRow(key, columnName);
  if (!rowNo) return false;
  await deleteRow(OVERRIDE_SHEET_NAME, rowNo);
  invalidate("overrides");
  return true;
}

export async function listOverrides() {
  const values = pad(await readOverrideSheet(true));
  const out = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (!String(r[0] || "").trim()) continue;
    const idx = C.statusColumnIndex_(r[1]);
    const column = { 8: "exam", 9: "recorded", 10: "slide", 11: "sheet" }[idx] || "";
    out.push({
      key: String(r[0]).trim(), column, columnName: String(r[1] || ""), value: String(r[2] ?? ""),
      dateLabel: String(r[3] || ""), time: String(r[4] || ""), program: String(r[5] || ""),
      subject: String(r[6] || ""), title: String(r[7] || ""),
      updatedAt: typeof r[8] === "number" ? serialToIso(r[8]) : String(r[8] || ""),
      updatedBy: String(r[9] || "")
    });
  }
  return out;
}

function serialToIso(n) {
  const ms = Math.round((n - 25569) * 86400000);
  return new Date(ms).toISOString().replace("T", " ").slice(0, 16);
}

export { getValues };
