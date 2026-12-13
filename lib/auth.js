/*
 * Sessions + who-may-do-what.
 *
 * Three ways in (all end in the same signed, HttpOnly session cookie):
 *   1. 10MS account   — email + password checked against 10MS itself.
 *   2. Google         — "Sign in with Google", @10minuteschool.com only (configurable).
 *   3. Admin password — ADMIN_EMAILS + ADMIN_PASSWORD from env (works even if
 *                       10MS login is not configured).
 *
 * Roles: admin if the email is in ADMIN_EMAILS, otherwise viewer.
 * Viewers see reports. Only admins edit Prog+Course, overrides and settings.
 */
import { SignJWT, jwtVerify, createRemoteJWKSet } from "jose";
import { createHash, timingSafeEqual } from "node:crypto";

const COOKIE = "tms_session";
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 7);

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set (32+ random characters).");
  return new TextEncoder().encode(s);
}

const list = (v) =>
  String(v || "")
    .split(/[,;\s]+/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);

export const adminEmails = () => list(process.env.ADMIN_EMAILS || "farhan.joy@10minuteschool.com");
export const allowedDomains = () => list(process.env.ALLOWED_DOMAINS || "10minuteschool.com");
export const allowedEmails = () => list(process.env.ALLOWED_EMAILS);

export function isAdminEmail(email) {
  return adminEmails().includes(String(email || "").toLowerCase());
}

export function isAllowedEmail(email) {
  const e = String(email || "").toLowerCase();
  if (!e.includes("@")) return false;
  if (isAdminEmail(e) || allowedEmails().includes(e)) return true;
  const domain = e.split("@")[1];
  return allowedDomains().includes(domain);
}

export async function createSession(res, { email, name, method }) {
  const role = isAdminEmail(email) ? "admin" : "viewer";
  const token = await new SignJWT({ email: email.toLowerCase(), name: name || "", role, method })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(SESSION_DAYS + "d")
    .sign(secret());
  const secure = process.env.NODE_ENV === "production" || process.env.VERCEL ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`
  );
  return { email: email.toLowerCase(), name: name || "", role, method };
}

export function clearSession(res) {
  res.setHeader("Set-Cookie", `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function readCookie(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return "";
}

export async function getUser(req) {
  const token = readCookie(req, COOKIE);
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret());
    // Role is re-derived from env each request, so removing someone from
    // ADMIN_EMAILS takes effect immediately.
    return {
      email: payload.email,
      name: payload.name,
      method: payload.method,
      role: isAdminEmail(payload.email) ? "admin" : "viewer"
    };
  } catch {
    return null;
  }
}

/* ---------- helpers for handlers ---------- */
export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

export async function requireUser(req, res) {
  const user = await getUser(req);
  if (!user) {
    send(res, 401, { error: "আগে লগইন করুন।" });
    return null;
  }
  return user;
}

export async function requireAdmin(req, res) {
  const user = await requireUser(req, res);
  if (!user) return null;
  if (user.role !== "admin") {
    send(res, 403, { error: "এটা শুধু অ্যাডমিন করতে পারবেন।" });
    return null;
  }
  return user;
}

export async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    return {};
  }
}

/* ---------- admin password (env) ---------- */
export function checkAdminPassword(email, password) {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected || !isAdminEmail(email)) return false;
  const a = createHash("sha256").update(String(password)).digest();
  const b = createHash("sha256").update(String(expected)).digest();
  return timingSafeEqual(a, b);
}

/* ---------- Google ID token ---------- */
const googleJwks = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

export async function verifyGoogleCredential(credential) {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) throw new Error("Google sign-in is not configured (GOOGLE_CLIENT_ID).");
  const { payload } = await jwtVerify(credential, googleJwks, {
    audience: clientId,
    issuer: ["https://accounts.google.com", "accounts.google.com"]
  });
  if (!payload.email_verified) throw new Error("Google account email is not verified.");
  return { email: String(payload.email), name: String(payload.name || "") };
}

/* ---------- naive brute-force guard (per instance) ---------- */
const attempts = new Map();
export function tooManyAttempts(req) {
  const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "?").split(",")[0].trim();
  const now = Date.now();
  const rec = attempts.get(ip) || { n: 0, at: now };
  if (now - rec.at > 15 * 60 * 1000) { rec.n = 0; rec.at = now; }
  rec.n++;
  attempts.set(ip, rec);
  return rec.n > 20;
}
