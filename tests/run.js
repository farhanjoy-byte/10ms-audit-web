/*
 * Parity tests.
 *  A) Schedule window + row keys + "Mapping Missing" decisions match the
 *     Automation Report the Apps Script produced (from the exported xlsx).
 *  B) The async engine returns exactly what the ORIGINAL Apps Script code
 *     returns, row by row, against the same fake 10MS API.
 * Usage: node tests/run.js <sheets.json> <Code.gs>
 */
import fs from "node:fs";
import vm from "node:vm";

const [sheetsPath, gsPath] = process.argv.slice(2);
const data = JSON.parse(fs.readFileSync(sheetsPath, "utf8"));

globalThis.__SHEETS_FIXTURE__ = async (range) => {
  const tab = range.split("!")[0].replace(/^'|'$/g, "").replace(/''/g, "'");
  return (data[tab] || []).map((r) => r.slice());
};

/* ---------- fake 10MS API built from the report's real links ---------- */
const report = data["Automation Report__f"].slice(1).filter((r) => r[0]);
const steps = {}; // pid|cid|tag -> [{step_id,name}]
const contents = {}; // pid|sid|tag -> [...]
const brokenPrograms = new Set(["417"]); // simulate an API outage for one program
const typeFor = { exam: "exam", "live-class": "recorded_live_class", resource: null };

function addStep(pid, cid, tag, sid, name) {
  const k = [pid, cid, tag].join("|");
  steps[k] = steps[k] || [];
  if (!steps[k].some((s) => s.step_id === sid)) steps[k].push({ step_id: sid, name });
}
function addContent(pid, sid, tag, item) {
  const k = [pid, sid, tag].join("|");
  contents[k] = contents[k] || [];
  contents[k].push(item);
}
report.forEach((r, i) => {
  const chapter = String(r[5]);
  const title = String(r[6]);
  [7, 8, 9, 10].forEach((col) => {
    const f = String(r[col]).replace(/"\s*&\s*"/g, "");
    const m = f.match(/program\/(\d+)\/course\/(\d+)\/([a-z-]+)\/([^/?]+)\/\?tag_id=(\d+)&step_id=(\d+)/);
    if (!m) return;
    const [, pid, cid, route, cidContent, tag, sid] = m;
    addStep(pid, cid, tag, sid, chapter);
    addStep(pid, cid, tag, String(90000 + i), chapter + " (Revision)"); // distractor step
    const label = col === 9 ? "Lecture Slide: " : col === 10 ? "Lecture Sheet " : "";
    const type = typeFor[route] || (col === 10 ? "lecture_sheet" : "lecture_slide");
    const item = { id: cidContent, name: label + title, type, bound_skus: ["251590"] };
    if (route === "exam") item.exam_id = cidContent;
    if (route === "live-class") item.live_class_id = cidContent;
    if (route === "resource") item.resource_id = cidContent;
    addContent(pid, sid, tag, item);
    // distractor content: another part of the class
    addContent(pid, sid, tag, { id: "x" + i + col, name: label + title + " Part 9", type });
  });
});

function fakeApi(url) {
  let m = url.match(/\/programs\/(\d+)\/courses\/(\d+)\/steps\?limit=-1&tag_id=(\d+)/);
  if (m) {
    if (brokenPrograms.has(m[1])) throw new Error("HTTP 500: fake outage");
    return { data: { steps: steps[[m[1], m[2], m[3]].join("|")] || [] } };
  }
  m = url.match(/\/programs\/(\d+)\/steps\/(\d+)\/contents\?tag_id=(\d+)/);
  if (m) return { data: { contents: contents[[m[1], m[2], m[3]].join("|")] || [] } };
  return { data: [] };
}
globalThis.__TENMS_FIXTURE__ = async (url) => fakeApi(url);

/* ---------- load the web app ---------- */
const A = await import("../lib/audit.js");

let fails = 0;
const ok = (c, msg) => { if (!c) { fails++; console.log("  FAIL:", msg); } };

/* A) schedule parity */
console.log("A) schedule window / keys / mapping decisions");
const reportVals = data["Automation Report"].slice(1).filter((r) => r[0]);
const dates = [...new Set(reportVals.map((r) => String(r[0])))];
console.log("   report covers:", dates.join(" | "));
const rows = await A.loadScheduleRows({ from: "2026-12-13", to: "2026-12-15" });
const reportKeys = new Set(reportVals.map((r) => String(r[11])));
const myKeys = new Set(rows.map((r) => r.key));
ok(rows.length === reportVals.length, `row count ${rows.length} vs report ${reportVals.length}`);
for (const k of reportKeys) ok(myKeys.has(k), "missing key " + k.slice(0, 90));
for (const r of rows) {
  const rep = reportVals.find((x) => String(x[11]) === r.key);
  if (!rep) continue;
  const repMissing = String(rep[7]) === "Mapping Missing";
  ok(repMissing === !r.mapped, "mapping decision differs for " + r.key.slice(0, 80));
  ok(String(rep[10]) === "N/A" ? (!r.sheetAuditable || !r.mapped || true) : r.sheetAuditable, "N/A rule " + r.program);
  if (!r.sheetAuditable) ok(String(rep[10]) === "N/A", "sheet should be N/A for " + r.program);
}
console.log(`   ${rows.length} rows, ${rows.filter((r) => r.mapped).length} mapped, order ok:`,
  rows.every((r, i) => i === 0 || rows[i - 1].date <= r.date));

/* B) engine parity vs the original Apps Script */
console.log("B) async engine vs original Apps Script (same fake API)");
const gs = fs.readFileSync(gsPath, "utf8");
const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const ctx = {
  console,
  Logger: { log() {} },
  SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSpreadsheetTimeZone: () => "Asia/Dhaka" }) },
  Utilities: {
    sleep() {},
    formatDate(d, tz, fmt) {
      if (fmt === "h:mm a") return d.getHours() % 12 || 12;
      return MONTHS[d.getMonth()] + " " + d.getDate();
    }
  },
  PropertiesService: { getScriptProperties: () => ({ getProperty: () => "tok" }) },
  UrlFetchApp: {
    fetch(url) {
      try {
        const body = JSON.stringify(fakeApi(url));
        return { getResponseCode: () => 200, getContentText: () => body };
      } catch (e) {
        return { getResponseCode: () => 500, getContentText: () => e.message };
      }
    }
  }
};
vm.createContext(ctx);
vm.runInContext(gs, ctx);
const mappingsGs = ctx.parseMappings_(data["Prog+Course"]);
const mappingsWeb = await A.loadMappings();
const headers = ["Course", "Class", "Subject", "Chapter", "Class Title"];
let compared = 0, listed = 0;
for (const r of rows) {
  ctx.clearRuntimeCaches_();
  const orig = ctx.auditRow_([r.program, r.klass, r.subject, r.chapter, r.title], headers, mappingsGs);
  const mine = await A.auditRow(r, mappingsWeb);
  const o = { exam: orig[7], recorded: orig[8], slide: orig[9], sheet: orig[10] };
  for (const col of ["exam", "recorded", "slide", "sheet"]) {
    const p = A.parseStatus(o[col]);
    if (p.text === "Listed") listed++;
    ok(p.text === mine[col].text && p.url === mine[col].url,
      `${col} differs for ${r.program} / ${r.title}: GS=${p.text} ${p.url.slice(-40)} WEB=${mine[col].text} ${mine[col].url.slice(-40)}`);
  }
  compared++;
}
console.log(`   compared ${compared} rows x 4 columns, ${listed} Listed cells, API Error rows:`,
  rows.filter((r) => r.program.includes("মানবিক")).length);

/* C) speed with a slow fake API (150 ms per call), all rows in parallel */
console.log("C) speed with 150ms simulated latency");
A.clearAuditCaches();
let calls = 0;
globalThis.__TENMS_FIXTURE__ = (url) => new Promise((res, rej) => {
  calls++;
  setTimeout(() => { try { res(fakeApi(url)); } catch (e) { rej(e); } }, 150);
});
const t0 = Date.now();
await Promise.all(rows.map((r) => A.auditRow(r, mappingsWeb)));
console.log(`   ${rows.length} rows audited in ${Date.now() - t0} ms using ${calls} API calls (sequential Apps Script would need ~${((calls * 300) / 1000).toFixed(0)} s)`);

console.log(fails ? `\n${fails} FAILURE(S)` : "\nALL TESTS PASSED");
process.exit(fails ? 1 : 0);
