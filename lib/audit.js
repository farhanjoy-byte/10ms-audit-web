/*
 * Async audit engine.
 *
 * The decision logic is the Apps Script logic (core.js). What changed is HOW
 * data is fetched:
 *   1. "prewarm": every steps/contents request a row can possibly need is
 *      started at once (limited to TENMS_MAX_CONCURRENCY in flight),
 *   2. then the original sequential algorithm runs, awaiting those already
 *      in-flight promises in exactly the original order.
 * Because step 2 is the unchanged algorithm in the unchanged order, results
 * (including which link wins when several are Listed) match the sheet.
 */
import * as C from "./core.js";
import { apiGet, clearApiCache } from "./tenms.js";
import { readSchedule, readMappingSheet, readOverrideSheet } from "./sheets.js";

export const TZ = process.env.APP_TIMEZONE || "Asia/Dhaka";
const FALLBACK_STEP_SCAN_LIMIT_ = 80;

const stepsCache = new Map();
const contentsCache = new Map();
const poolCache = new Map();

export function clearAuditCaches() {
  stepsCache.clear();
  contentsCache.clear();
  poolCache.clear();
  clearApiCache();
}

/* ================= fetch layer (mirrors getCachedSteps_/getCachedContents_) ================= */
function getSteps(programId, courseId, tagId) {
  const activeTagId = C.normalizeTagId_(tagId);
  const key = [programId, courseId, activeTagId].join("_");
  if (!stepsCache.has(key)) {
    const endpoint =
      "/programs/" + encodeURIComponent(programId) +
      "/courses/" + encodeURIComponent(courseId) +
      "/steps?limit=-1&tag_id=" + encodeURIComponent(activeTagId);
    const p = apiGet(endpoint).then((response) => {
      const data = response && response.data !== undefined ? response.data : response;
      return C.arrayFromApi_(data, ["steps", "items", "results"])
        .map((step) => {
          const names = C.localizedVariants_(step.name || step.title || step.step_name || step.stepName);
          return {
            id: String(step.step_id || step.stepId || step.id || ""),
            name: names.all,
            nameBn: names.bn,
            nameEn: names.en,
            language: C.normalizeLanguage_(step.language || step.lang || step.locale)
          };
        })
        .filter((s) => Boolean(s.id));
    });
    p.catch(() => stepsCache.delete(key));
    stepsCache.set(key, p);
  }
  return stepsCache.get(key);
}

function getContents(programId, courseId, stepId, productId, courseTitle, tagId) {
  const activeTagId = C.normalizeTagId_(tagId);
  const key = [programId, courseId, stepId, productId || "", activeTagId].join("_");
  if (!contentsCache.has(key)) {
    const endpoint =
      "/programs/" + encodeURIComponent(programId) +
      "/steps/" + encodeURIComponent(stepId) +
      "/contents?tag_id=" + encodeURIComponent(activeTagId);
    const p = apiGet(endpoint).then((response) => {
      const data = response && response.data !== undefined ? response.data : response;
      const raw = C.arrayFromApi_(data, ["contents", "items", "results"]);
      return raw.map((content) => {
        const type = String(content.type || content.content_type || content.contentType || content.resource_type || "");
        const names = C.localizedVariants_(content.name || content.title || content.content_name || content.contentName);
        const linkData = C.getContentLinkData_(content, type);
        const directUrl = C.extractUrl_(content);
        return {
          type,
          name: names.all,
          nameBn: names.bn,
          nameEn: names.en,
          language: C.normalizeLanguage_(content.language || content.lang || content.locale || content.content_language),
          status: String(content.status || content.state || ""),
          contentId: linkData.contentId,
          url: directUrl || C.buildContentUrl_(programId, courseId, stepId, productId, courseTitle, type, linkData, activeTagId)
        };
      });
    });
    p.catch(() => contentsCache.delete(key));
    contentsCache.set(key, p);
  }
  return contentsCache.get(key);
}

async function pooledContentsForFallback(ids, tagIds, subjectName) {
  const key = [ids.programId, ids.courseId, tagIds.join(",")].join("_");
  if (poolCache.has(key)) return poolCache.get(key);
  const p = (async () => {
    const seen = {};
    const allSteps = [];
    for (const tag of tagIds) {
      const steps = await getSteps(ids.programId, ids.courseId, tag);
      for (const s of steps) if (!seen[s.id]) { seen[s.id] = true; allSteps.push(s); }
    }
    if (allSteps.length > FALLBACK_STEP_SCAN_LIMIT_) return [];
    const jobs = [];
    for (const step of allSteps)
      for (const tag of tagIds)
        jobs.push(getContents(ids.programId, ids.courseId, step.id, ids.productId, subjectName, tag).catch(() => null));
    const lists = await Promise.all(jobs);
    const seenC = {};
    const pooled = [];
    for (const list of lists) {
      if (!list) continue;
      for (const c of list) {
        const k = c.contentId || c.url || c.type + "|" + c.name;
        if (seenC[k]) continue;
        seenC[k] = true;
        pooled.push(c);
      }
    }
    return pooled;
  })();
  p.catch(() => poolCache.delete(key));
  poolCache.set(key, p);
  return p;
}

const noop = () => {};

/* Start every request the sequential pass below may need. */
function prewarm(mappings, chapter, classTitle, lang) {
  for (const mapping of mappings) {
    const pairs = C.buildIdPairs_(mapping.programIds, mapping.courseIds, mapping.productIds, mapping.tagIds);
    for (const ids of pairs) {
      const tags = C.uniqueStrings_([ids.tagId, "0"]);
      for (const stepTag of tags) {
        getSteps(ids.programId, ids.courseId, stepTag)
          .then((steps) => {
            const matched = C.findMatchingSteps_(steps, chapter, classTitle, lang);
            for (const step of matched)
              for (const ct of C.uniqueStrings_([ids.tagId, stepTag, "0"]))
                getContents(ids.programId, ids.courseId, step.id, ids.productId, mapping.subjectName, ct).catch(noop);
          })
          .catch(noop);
      }
    }
  }
}

/* ================= auditMappedContents_ (async, same order) ================= */
async function auditMappedContents(mappings, chapter, classTitle, preferredLanguage) {
  prewarm(mappings, chapter, classTitle, preferredLanguage);

  let aggregateResult = null;
  let sawApiError = false;
  let sawStep = false;

  for (const mapping of mappings) {
    const idPairs = C.buildIdPairs_(mapping.programIds, mapping.courseIds, mapping.productIds, mapping.tagIds);
    for (const ids of idPairs) {
      try {
        const lookupTags = C.uniqueStrings_([ids.tagId, "0"]);
        let foundStepForPair = false;

        for (const stepTag of lookupTags) {
          const steps = await getSteps(ids.programId, ids.courseId, stepTag);
          const matchedSteps = C.findMatchingSteps_(steps, chapter, classTitle, preferredLanguage);
          if (!matchedSteps.length) continue;
          foundStepForPair = true;
          sawStep = true;

          for (const step of matchedSteps) {
            const contentTags = C.uniqueStrings_([ids.tagId, stepTag, "0"]);
            for (const contentTag of contentTags) {
              const contents = await getContents(
                ids.programId, ids.courseId, step.id, ids.productId, mapping.subjectName, contentTag
              );
              const evaluated = C.evaluateContents_(contents, chapter, classTitle, preferredLanguage);
              aggregateResult = C.mergeAuditResults_(aggregateResult, evaluated);
            }
          }
        }

        if (!foundStepForPair) {
          const pooled = await pooledContentsForFallback(ids, lookupTags, mapping.subjectName);
          if (pooled.length) {
            const evaluated = C.evaluateContents_(pooled, chapter, classTitle, preferredLanguage);
            if (evaluated.foundCount) {
              sawStep = true;
              aggregateResult = C.mergeAuditResults_(aggregateResult, evaluated);
            }
          }
        }
      } catch (error) {
        sawApiError = true;
        C.Logger.log("API warning for %s/%s: %s", ids.programId, ids.courseId, error.message);
        if (!auditMappedContents.lastError) auditMappedContents.lastError = error.message;
      }
    }
  }

  if (aggregateResult) return aggregateResult;
  if (sawApiError && !sawStep) return C.allStatus_("API Error");
  return C.allStatus_("Missing");
}

/* ================= dates / formatting ================= */
const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const DAYS = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];

export function todayKey(offsetDays = 0) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date());
  return addDays(parts, offsetDays);
}

export function addDays(key, n) {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

/* Schedule date cell -> "yyyy-MM-dd" (spreadsheet-local date). */
export function toDateKey(value) {
  if (value === "" || value == null) return "";
  if (typeof value === "number") {
    const ms = Math.round((Math.floor(value) - 25569) * 86400000);
    return new Date(ms).toISOString().slice(0, 10);
  }
  const s = String(value).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
  const parsed = new Date(s);
  if (isNaN(parsed.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(parsed);
}

/* Same output as Utilities.formatDate(d, tz, "MMMM dd, yyyy, EEEE") */
export function dateLabel(key) {
  const [y, m, d] = key.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return MONTHS[m - 1] + " " + String(d).padStart(2, "0") + ", " + y + ", " + DAYS[dow];
}

/* Same output as formatTime_ in the Apps Script */
export function formatTime(value) {
  if (value === "" || value == null) return "";
  if (typeof value === "number") {
    let mins = Math.round((value - Math.floor(value)) * 1440) % 1440;
    const h = Math.floor(mins / 60);
    const mm = mins % 60;
    return (h % 12 || 12) + ":" + String(mm).padStart(2, "0") + " " + (h >= 12 ? "PM" : "AM");
  }
  const text = String(value).trim();
  const match = text.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (!match) return text;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const meridiem = String(match[4] || "").toUpperCase();
  if (minute > 59 || hour > 23) return text;
  if (meridiem) {
    if (hour < 1 || hour > 12) return text;
    return hour + ":" + String(minute).padStart(2, "0") + " " + meridiem;
  }
  const suffix = hour >= 12 ? "PM" : "AM";
  hour = hour % 12 || 12;
  return hour + ":" + String(minute).padStart(2, "0") + " " + suffix;
}

/* ================= mappings / overrides ================= */
function padRows(values) {
  const width = values.reduce((w, r) => Math.max(w, r.length), 0);
  return values.map((r) => {
    const out = r.slice();
    while (out.length < width) out.push("");
    return out.map((v) => (v === null || v === undefined ? "" : v));
  });
}

export async function loadMappings(fresh) {
  const values = padRows(await readMappingSheet(fresh));
  return C.parseMappings_(values);
}

const STATUS_COLS = { 8: "exam", 9: "recorded", 10: "slide", 11: "sheet" };

export async function loadOverrides(fresh) {
  const values = padRows(await readOverrideSheet(fresh));
  const out = {};
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const key = String(row[0] || "").trim();
    const column = C.statusColumnIndex_(row[1]);
    const value = row[2];
    if (!key || !column || value === "" || value == null) continue;
    out[key] = out[key] || {};
    out[key][STATUS_COLS[column]] = {
      value: String(value),
      updatedAt: row[8] === "" ? "" : row[8],
      updatedBy: String(row[9] || ""),
      sheetRow: i + 1
    };
  }
  return out;
}

/* "=HYPERLINK(...)" / "Listed" / "Missing" -> { text, url } */
export function parseStatus(status) {
  const s = String(status == null ? "" : status);
  const m = s.match(/^=HYPERLINK\(\s*"((?:[^"]|"")*)"\s*,\s*"((?:[^"]|"")*)"\s*\)/i);
  if (m) {
    const url = m[1].replace(/""/g, '"').replace(/"\s*&\s*"/g, "");
    return { text: m[2].replace(/""/g, '"'), url };
  }
  // Long formulas that the sheet split into "..."&"..."
  if (/^=HYPERLINK\(/i.test(s)) {
    const joined = s.replace(/"\s*&\s*"/g, "");
    const m2 = joined.match(/^=HYPERLINK\(\s*"((?:[^"]|"")*)"\s*,\s*"((?:[^"]|"")*)"\s*\)/i);
    if (m2) return { text: m2[2].replace(/""/g, '"'), url: m2[1].replace(/""/g, '"') };
  }
  return { text: s || "Missing", url: "" };
}

/* ================= schedule (fast, no 10MS calls) ================= */
export async function loadScheduleRows({ from, to, fresh }) {
  const [rawValues, mappings, overrides] = await Promise.all([
    readSchedule(fresh),
    loadMappings(fresh),
    loadOverrides(fresh)
  ]);
  const values = padRows(rawValues);
  const headerRow = C.findSourceHeaderRow_(values);
  if (headerRow < 0) throw new Error("Could not identify schedule headers in Dashboard_ClassMat");
  const headers = values[headerRow].map((h) => String(h || "").trim());

  const rows = [];
  for (let i = headerRow + 1; i < values.length; i++) {
    const row = values[i];
    if (!row || row.every((c) => c === "")) continue;
    const windowKey = toDateKey(C.getColValue_(row, headers, ["Date", "Class Date"]));
    if (!windowKey || windowKey < from || windowKey > to) continue;

    const program = C.getColValue_(row, headers, ["Course", "Program", "Program Name"]);
    const klass = C.getColValue_(row, headers, ["Class"]);
    const subject = C.getColValue_(row, headers, ["Subject", "Course Name"]);
    if (!program && !klass && !subject) continue;

    const dateKey = toDateKey(C.getColValue_(row, headers, ["Class Date", "Date"])) || windowKey;
    const timeValue = C.getColValue_(row, headers, ["Start Time", "Time"]);
    const chapter = C.getColValue_(row, headers, ["Chapter", "Chapter Name"]);
    const title = C.getColValue_(row, headers, ["Class Title", "Topic", "Title"]);
    const language = C.getColValue_(row, headers, ["Language", "Lang", "Medium"]);

    const out = {
      id: "r" + (i + 1),
      sheetRow: i + 1,
      date: dateKey,
      dateLabel: dateLabel(dateKey),
      time: formatTime(timeValue),
      program, klass, subject, chapter, title, language,
      classCode: C.getColValue_(row, headers, ["Class Code"]),
      teacher: C.getColValue_(row, headers, ["Teacher"])
    };
    out.key = C.buildReportRowKey_([out.dateLabel, out.time, program, klass, subject, chapter, title]);
    out.sheetAuditable = C.isSheetAuditableProgram_(program);
    const matched = C.findMappings_(mappings, program, klass, subject);
    out.mapped = matched.length > 0;
    out.mappingNames = [...new Set(matched.map((m) => m.programName + " → " + m.subjectName))].slice(0, 4);
    if (!out.mapped) {
      out.result = finalize(C.allStatus_("Mapping Missing"), out.sheetAuditable);
    }
    out.overrides = overrides[out.key] || null;
    rows.push(out);
  }

  rows.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    const t = C.reportTimeValue_(a.time) - C.reportTimeValue_(b.time);
    if (t) return t;
    return String(a.program || "").localeCompare(String(b.program || ""));
  });
  return rows;
}

function finalize(result, sheetAuditable) {
  return {
    exam: parseStatus(result.exam),
    recorded: parseStatus(result.recorded),
    slide: parseStatus(result.slide),
    sheet: sheetAuditable ? parseStatus(result.sheet) : { text: "N/A", url: "" }
  };
}

/* ================= audit one row (auditRow_) ================= */
export async function auditRow(row, mappings) {
  const preferredLanguage =
    C.normalizeLanguage_(row.language) || C.detectLanguage_([row.chapter, row.title, row.subject]);
  const matched = C.findMappings_(mappings, row.program, row.klass, row.subject);
  const sheetAuditable = C.isSheetAuditableProgram_(row.program);
  let result;
  if (!matched.length) result = C.allStatus_("Mapping Missing");
  else result = await auditMappedContents(matched, row.chapter, row.title, preferredLanguage);
  return finalize(result, sheetAuditable);
}

export { C };
