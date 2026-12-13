/*
 * Google Sheets access. Two ways, pick one:
 *
 *  A) Apps Script bridge (simplest, no Google Cloud):
 *       SHEETS_BRIDGE_URL     the /exec URL of WebAppBridge.gs deployed as a web app
 *       SHEETS_BRIDGE_SECRET  the same secret written at the top of WebAppBridge.gs
 *
 *  B) Service account (plain REST + a JWT signed with jose):
 *   GOOGLE_SERVICE_ACCOUNT_EMAIL   xxx@yyy.iam.gserviceaccount.com
 *   GOOGLE_PRIVATE_KEY             the "private_key" from the JSON key file
 *   AUDIT_SPREADSHEET_ID           the "Project Tracking Automation" sheet
 *                                  (Prog+Course, Manual Overrides, _WebApp State)
 *   SOURCE_SPREADSHEET_ID          optional — read Dashboard_ClassMat straight
 *                                  from the original schedule sheet. If empty,
 *                                  the Dashboard_ClassMat tab of the audit sheet
 *                                  (the IMPORTRANGE copy) is read instead.
 */
import { SignJWT, importPKCS8 } from "jose";

export const SOURCE_SHEET_NAME = process.env.SOURCE_SHEET_NAME || "Dashboard_ClassMat";
export const MAPPING_SHEET_NAME = "Prog+Course";
export const OVERRIDE_SHEET_NAME = "Manual Overrides";
export const STATE_SHEET_NAME = "_WebApp State";

const SCOPE = "https://www.googleapis.com/auth/spreadsheets";
let accessToken = null; // { token, exp }

const bridgeUrl = () => process.env.SHEETS_BRIDGE_URL || "";
export function usingBridge() {
  return Boolean(bridgeUrl()) && !globalThis.__SHEETS_FIXTURE__;
}

async function bridge(action, payload = {}) {
  const res = await fetch(bridgeUrl(), {
    method: "POST",
    redirect: "follow",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ secret: process.env.SHEETS_BRIDGE_SECRET || "", action, ...payload })
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("Sheet bridge returned non-JSON (HTTP " + res.status + "). Check the web app deployment access: " + text.slice(0, 120));
  }
  if (!json.ok) throw new Error("Sheet bridge: " + (json.error || "failed"));
  return json.result;
}

export function sheetsConfigured() {
  if (globalThis.__SHEETS_FIXTURE__) return true;
  if (bridgeUrl()) return Boolean(process.env.SHEETS_BRIDGE_SECRET);
  return Boolean(
    process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL &&
      process.env.GOOGLE_PRIVATE_KEY &&
      process.env.AUDIT_SPREADSHEET_ID
  );
}

async function getAccessToken() {
  if (accessToken && accessToken.exp - Date.now() > 120000) return accessToken.token;
  if (!sheetsConfigured()) throw new Error("Google service account env vars are missing.");
  const pem = process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, "\n");
  const key = await importPKCS8(pem, "RS256");
  const now = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({ scope: SCOPE })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL)
    .setAudience("https://oauth2.googleapis.com/token")
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(key);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  const json = await res.json();
  if (!res.ok) throw new Error("Google auth failed: " + (json.error_description || json.error));
  accessToken = { token: json.access_token, exp: Date.now() + json.expires_in * 1000 };
  return accessToken.token;
}

async function gfetch(url, opts = {}) {
  // Test hook: tests/fixture.js emulates writes in memory.
  if (globalThis.__SHEETS_WRITE__) return globalThis.__SHEETS_WRITE__(url, opts);
  const token = await getAccessToken();
  const res = await fetch(url, {
    ...opts,
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", ...(opts.headers || {}) }
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new Error("Sheets API " + res.status + ": " + ((json.error && json.error.message) || text.slice(0, 200)));
  }
  return json;
}

const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const base = (id) => "https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(id);

export async function getValues(spreadsheetId, range, render = "UNFORMATTED_VALUE") {
  // Test hook: tests/run.js injects sheet contents here.
  if (globalThis.__SHEETS_FIXTURE__) return globalThis.__SHEETS_FIXTURE__(range, render);
  if (usingBridge()) return bridge("get", { range, render });
  const url =
    base(spreadsheetId) +
    "/values/" +
    encodeURIComponent(range) +
    "?valueRenderOption=" +
    render +
    "&dateTimeRenderOption=SERIAL_NUMBER&majorDimension=ROWS";
  const json = await gfetch(url);
  return json.values || [];
}

export async function updateValues(spreadsheetId, range, values) {
  if (usingBridge()) return bridge("update", { range, values });
  const url = base(spreadsheetId) + "/values/" + encodeURIComponent(range) + "?valueInputOption=USER_ENTERED";
  return gfetch(url, { method: "PUT", body: JSON.stringify({ range, majorDimension: "ROWS", values }) });
}

export async function appendValues(spreadsheetId, range, values) {
  if (usingBridge()) return bridge("append", { range, values });
  const url =
    base(spreadsheetId) +
    "/values/" +
    encodeURIComponent(range) +
    ":append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS";
  return gfetch(url, { method: "POST", body: JSON.stringify({ values }) });
}

export async function clearValues(spreadsheetId, range) {
  const url = base(spreadsheetId) + "/values/" + encodeURIComponent(range) + ":clear";
  return gfetch(url, { method: "POST", body: "{}" });
}

export async function batchUpdate(spreadsheetId, requests) {
  return gfetch(base(spreadsheetId) + ":batchUpdate", { method: "POST", body: JSON.stringify({ requests }) });
}

const sheetIdCache = {};
export async function getSheetId(spreadsheetId, title) {
  const ck = spreadsheetId + "|" + title;
  if (ck in sheetIdCache) return sheetIdCache[ck];
  const json = await gfetch(base(spreadsheetId) + "?fields=sheets.properties(sheetId,title)");
  for (const s of json.sheets || []) sheetIdCache[spreadsheetId + "|" + s.properties.title] = s.properties.sheetId;
  return ck in sheetIdCache ? sheetIdCache[ck] : null;
}

/* ---------- tab-level helpers (work in both modes) ---------- */
export async function sheetExists(title) {
  if (usingBridge()) return bridge("exists", { title });
  const sid = await getSheetId(process.env.AUDIT_SPREADSHEET_ID, title);
  return sid !== null && sid !== undefined;
}

export async function addSheet(title, hidden = false) {
  if (usingBridge()) return bridge("addSheet", { title, hidden });
  const id = process.env.AUDIT_SPREADSHEET_ID;
  await batchUpdate(id, [{ addSheet: { properties: { title, hidden } } }]);
  delete sheetIdCache[id + "|" + title];
}

/* Delete one row (1-based). */
export async function deleteRow(title, rowNumber) {
  if (usingBridge()) return bridge("deleteRow", { title, row: rowNumber });
  const id = process.env.AUDIT_SPREADSHEET_ID;
  const sheetId = await getSheetId(id, title);
  await batchUpdate(id, [
    { deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: rowNumber - 1, endIndex: rowNumber } } }
  ]);
}

/* ---------- small TTL cache for reads ---------- */
const readCache = new Map();
export async function cachedRead(key, ttlMs, loader, fresh = false) {
  const hit = readCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < ttlMs) return hit.promise;
  const promise = loader();
  readCache.set(key, { at: Date.now(), promise });
  promise.catch(() => readCache.delete(key));
  return promise;
}
export function invalidate(key) {
  readCache.delete(key);
}

/* ---------- the three tabs ---------- */
export function readSchedule(fresh) {
  // The bridge reads the Dashboard_ClassMat tab of the bound sheet (the IMPORTRANGE copy).
  const id = usingBridge() ? "" : process.env.SOURCE_SPREADSHEET_ID || process.env.AUDIT_SPREADSHEET_ID;
  return cachedRead("schedule", 90000, () => getValues(id, q(SOURCE_SHEET_NAME) + "!A:Z"), fresh);
}

export function readMappingSheet(fresh) {
  return cachedRead(
    "mappings",
    60000,
    () => getValues(process.env.AUDIT_SPREADSHEET_ID, q(MAPPING_SHEET_NAME) + "!A:Z"),
    fresh
  );
}

export function readOverrideSheet(fresh) {
  return cachedRead(
    "overrides",
    20000,
    () => getValues(process.env.AUDIT_SPREADSHEET_ID, q(OVERRIDE_SHEET_NAME) + "!A:J", "FORMULA"),
    fresh
  );
}

/* ---------- shared state tab (10MS token) ----------
 * _WebApp State!A1:B4
 *   10MS Token     | eyJ...
 *   Source         | auto-login / manual
 *   Updated At     | 2026-12-14T...
 *   Updated By     | ...
 */
async function ensureStateSheet() {
  if (await sheetExists(STATE_SHEET_NAME)) return;
  await addSheet(STATE_SHEET_NAME, true);
}

export async function readState() {
  if (!sheetsConfigured()) return {};
  return cachedRead("state", 30000, async () => {
    const rows = await getValues(process.env.AUDIT_SPREADSHEET_ID, q(STATE_SHEET_NAME) + "!A1:B4").catch(() => []);
    const get = (i) => (rows[i] && rows[i][1] != null ? String(rows[i][1]) : "");
    return { token: get(0), source: get(1), updatedAt: get(2), updatedBy: get(3) };
  });
}

export async function writeState({ token, source, updatedBy }) {
  if (!sheetsConfigured()) return;
  await ensureStateSheet();
  const now = new Date().toISOString();
  // Leading apostrophe keeps Sheets from interpreting the values.
  await updateValues(process.env.AUDIT_SPREADSHEET_ID, q(STATE_SHEET_NAME) + "!A1:B4", [
    ["10MS Token", "'" + token],
    ["Source", "'" + (source || "")],
    ["Updated At", "'" + now],
    ["Updated By", "'" + (updatedBy || "")]
  ]);
  invalidate("state");
}
