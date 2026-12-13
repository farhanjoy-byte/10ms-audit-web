/*
 * 10MS API access.
 *
 * Token problem solved here: the server logs in to 10MS with the service
 * account (TENMS_SERVICE_EMAIL / TENMS_SERVICE_PASSWORD) whenever the token is
 * missing, about to expire, or rejected (401/403). The token is cached in
 * memory AND written to the hidden "_WebApp State" tab of the audit sheet, so
 *   - every serverless instance reuses it (no login storm that could kick the
 *     team's browser sessions out), and
 *   - the old Apps Script can read the same fresh token (see APPS_SCRIPT_PATCH.md).
 *
 * If automatic login is not configured / not possible, an admin can paste a
 * token in Settings — it is stored the same way.
 */
import { readState, writeState } from "./sheets.js";

export const BASE_URL =
  process.env.TENMS_API_BASE ||
  "https://api.10minuteschool.com/k12-course-service/api/v2";

const EXPIRY_MARGIN_MS = 60 * 60 * 1000; // renew 1 hour before expiry

let memToken = null; // { token, exp, source }
let loginInFlight = null;

export function decodeJwtExp(token) {
  try {
    const part = String(token).split(".")[1];
    const json = JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return json.exp ? json.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

export function decodeJwtPayload(token) {
  try {
    const part = String(token).split(".")[1];
    return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
  } catch {
    return null;
  }
}

function cleanToken(t) {
  return String(t || "").trim().replace(/^Bearer\s+/i, "");
}

function usable(t) {
  return t && t.token && (!t.exp || t.exp - Date.now() > EXPIRY_MARGIN_MS);
}

/* ---------------- 10MS login (email + password) ----------------
 * The exact login endpoint is configured with env vars because 10MS does not
 * publish it. Copy it once from the browser (see README: "Finding the 10MS
 * login request"). Defaults are a best guess and can be overridden:
 *   TENMS_LOGIN_URL      e.g. https://api.10minuteschool.com/auth/v1/login
 *   TENMS_LOGIN_BODY     JSON template, {{email}} and {{password}} replaced
 *   TENMS_LOGIN_HEADERS  extra headers as JSON
 * The token is found anywhere in the JSON response (any JWT-shaped string).
 */
// Copied from the browser's real login request (DevTools → Copy as cURL).
const DEFAULT_LOGIN_URL = "https://api.10minuteschool.com/auth/v1/login";
const DEFAULT_LOGIN_BODY = '{"username":"{{email}}","loginType":"email","password":"{{password}}"}';
const DEFAULT_LOGIN_HEADERS = {
  "x-tenms-source-platform": "web",
  "x-tenms-source-lang": "bn",
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"
};
const loginUrl = () => process.env.TENMS_LOGIN_URL || DEFAULT_LOGIN_URL;

export function loginConfigured() {
  return Boolean(loginUrl());
}

function findJwt(obj, depth = 0) {
  if (depth > 6 || obj == null) return "";
  if (typeof obj === "string") {
    const s = cleanToken(obj);
    return /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(s) ? s : "";
  }
  if (typeof obj !== "object") return "";
  const preferred = ["access_token", "accessToken", "token", "jwt", "id_token"];
  for (const k of preferred) {
    const f = findJwt(obj[k], depth + 1);
    if (f) return f;
  }
  for (const k of Object.keys(obj)) {
    const f = findJwt(obj[k], depth + 1);
    if (f) return f;
  }
  return "";
}

export async function tenmsLogin(email, password) {
  const url = loginUrl();
  if (!url) {
    const err = new Error("10MS login is not configured yet (TENMS_LOGIN_URL).");
    err.code = "LOGIN_NOT_CONFIGURED";
    throw err;
  }
  const esc = (v) => JSON.stringify(String(v)).slice(1, -1);
  const template = process.env.TENMS_LOGIN_BODY || DEFAULT_LOGIN_BODY;
  const body = template
    .replace(/\{\{email\}\}/g, esc(email))
    .replace(/\{\{password\}\}/g, esc(password));
  let extra = { ...DEFAULT_LOGIN_HEADERS };
  try {
    Object.assign(extra, JSON.parse(process.env.TENMS_LOGIN_HEADERS || "{}"));
  } catch {}

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/plain, */*",
      Origin: "https://10minuteschool.com",
      Referer: "https://10minuteschool.com/",
      ...extra
    },
    body
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  const token = json ? findJwt(json) : "";
  if (!res.ok || !token) {
    const err = new Error(
      (json && (json.message || json.error || (json.errors && JSON.stringify(json.errors)))) ||
        "10MS login failed (HTTP " + res.status + ")"
    );
    err.code = "LOGIN_FAILED";
    err.status = res.status;
    throw err;
  }
  return { token, exp: decodeJwtExp(token), payload: decodeJwtPayload(token) };
}

/* ---------------- service token ---------------- */
export async function getServiceToken({ forceRenew = false } = {}) {
  if (!forceRenew && usable(memToken)) return memToken.token;

  if (!forceRenew) {
    // Shared store (sheet) — another instance may already have renewed.
    try {
      const st = await readState();
      const t = cleanToken(st.token);
      if (t) {
        const cand = { token: t, exp: decodeJwtExp(t), source: st.source || "sheet" };
        if (usable(cand)) {
          memToken = cand;
          return t;
        }
      }
    } catch (e) {
      console.warn("readState failed:", e.message);
    }
    // Env fallback (TEN_MS_AUTH_TOKEN, same name as the Apps Script property)
    const envTok = cleanToken(process.env.TEN_MS_AUTH_TOKEN || process.env.TENMS_AUTH_TOKEN);
    if (envTok) {
      const cand = { token: envTok, exp: decodeJwtExp(envTok), source: "env" };
      if (usable(cand)) {
        memToken = cand;
        return envTok;
      }
    }
  }

  // Renew by logging in with the service account.
  if (loginConfigured() && process.env.TENMS_SERVICE_EMAIL && process.env.TENMS_SERVICE_PASSWORD) {
    if (!loginInFlight) {
      loginInFlight = (async () => {
        const r = await tenmsLogin(process.env.TENMS_SERVICE_EMAIL, process.env.TENMS_SERVICE_PASSWORD);
        memToken = { token: r.token, exp: r.exp, source: "auto-login" };
        try {
          await writeState({ token: r.token, source: "auto-login", updatedBy: "web app" });
        } catch (e) {
          console.warn("writeState failed:", e.message);
        }
        return r.token;
      })().finally(() => {
        setTimeout(() => (loginInFlight = null), 0);
      });
    }
    return loginInFlight;
  }

  if (memToken && memToken.token) return memToken.token; // expired-ish, still try
  const err = new Error(
    "No valid 10MS token. Configure auto-login (TENMS_LOGIN_URL + service credentials) or paste a token in Settings."
  );
  err.code = "NO_TOKEN";
  throw err;
}

export async function setManualToken(token, by) {
  const t = cleanToken(token);
  if (!/^eyJ/.test(t)) throw new Error("That does not look like a 10MS token (should start with eyJ...).");
  memToken = { token: t, exp: decodeJwtExp(t), source: "manual" };
  await writeState({ token: t, source: "manual", updatedBy: by || "" });
  return tokenStatus();
}

export async function tokenStatus() {
  let st = {};
  try {
    st = await readState();
  } catch {}
  const t = cleanToken(st.token) || (memToken && memToken.token) || "";
  const exp = decodeJwtExp(t);
  const p = decodeJwtPayload(t) || {};
  return {
    hasToken: Boolean(t),
    source: st.source || (memToken && memToken.source) || (process.env.TEN_MS_AUTH_TOKEN ? "env" : ""),
    account: p.email || "",
    expiresAt: exp ? new Date(exp).toISOString() : null,
    expired: exp ? exp < Date.now() : null,
    updatedAt: st.updatedAt || null,
    updatedBy: st.updatedBy || null,
    autoLogin: loginConfigured() && Boolean(process.env.TENMS_SERVICE_EMAIL && process.env.TENMS_SERVICE_PASSWORD)
  };
}

/* ---------------- concurrency-limited, cached GET ---------------- */
const MAX_CONCURRENT = Number(process.env.TENMS_MAX_CONCURRENCY || 8);
let active = 0;
const queue = [];
function limit(fn) {
  return new Promise((resolve, reject) => {
    const run = () => {
      active++;
      fn().then(resolve, reject).finally(() => {
        active--;
        if (queue.length) queue.shift()();
      });
    };
    if (active < MAX_CONCURRENT) run();
    else queue.push(run);
  });
}

const CACHE_TTL_MS = Number(process.env.TENMS_CACHE_SECONDS || 180) * 1000;
const cache = new Map(); // url -> { at, promise }

export function clearApiCache() {
  cache.clear();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rawGet(url) {
  // Test hook: tests/run.js serves a fake 10MS API here.
  if (globalThis.__TENMS_FIXTURE__) return globalThis.__TENMS_FIXTURE__(url);
  let renewed = false;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const token = await getServiceToken();
    let res;
    try {
      res = await fetch(url, {
        headers: {
          Authorization: "Bearer " + token,
          Accept: "application/json",
          "Content-Type": "application/json"
        }
      });
    } catch (e) {
      if (attempt >= 3) throw e;
      await sleep(2 ** attempt * 400);
      continue;
    }
    if (res.ok) return res.json();
    if ((res.status === 401 || res.status === 403) && !renewed) {
      renewed = true;
      memToken = null;
      try {
        await getServiceToken({ forceRenew: loginConfigured() });
        continue;
      } catch (e) {
        throw new Error("HTTP " + res.status + " and token renewal failed: " + e.message);
      }
    }
    if ([429, 500, 502, 503, 504].includes(res.status) && attempt < 3) {
      await sleep(2 ** attempt * 600);
      continue;
    }
    const body = await res.text();
    throw new Error("HTTP " + res.status + ": " + body.slice(0, 300));
  }
  throw new Error("API request failed: " + url);
}

export function apiGet(endpoint) {
  const url = /^https?:\/\//i.test(endpoint) ? endpoint : BASE_URL + endpoint;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.promise;
  const promise = limit(() => rawGet(url));
  cache.set(url, { at: Date.now(), promise });
  promise.catch(() => cache.delete(url)); // never cache failures
  return promise;
}
