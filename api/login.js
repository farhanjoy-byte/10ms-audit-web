import {
  send, readBody, createSession, isAllowedEmail, isAdminEmail,
  checkAdminPassword, verifyGoogleCredential, tooManyAttempts
} from "../lib/auth.js";
import { tenmsLogin } from "../lib/tenms.js";
import { writeState } from "../lib/sheets.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "POST only" });
  if (tooManyAttempts(req)) return send(res, 429, { error: "অনেকবার চেষ্টা হয়ে গেছে। ১৫ মিনিট পর আবার চেষ্টা করুন।" });
  const body = await readBody(req);

  try {
    if (body.method === "google") {
      const g = await verifyGoogleCredential(body.credential);
      if (!isAllowedEmail(g.email)) {
        return send(res, 403, { error: g.email + " দিয়ে ঢোকা যাবে না। অফিসের @10minuteschool.com অ্যাকাউন্ট ব্যবহার করুন।" });
      }
      const user = await createSession(res, { email: g.email, name: g.name, method: "google" });
      return send(res, 200, { user });
    }

    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    if (!email || !password) return send(res, 400, { error: "ইমেইল আর পাসওয়ার্ড দুটোই দিন।" });
    if (!isAllowedEmail(email)) {
      return send(res, 403, { error: "শুধু অফিসের @10minuteschool.com অ্যাকাউন্ট দিয়ে ঢোকা যাবে।" });
    }

    // Admin password from env (works without 10MS login being configured).
    if (isAdminEmail(email) && checkAdminPassword(email, password)) {
      const user = await createSession(res, { email, name: "Administrator", method: "admin-password" });
      return send(res, 200, { user });
    }

    // Everyone else: the 10MS account itself decides.
    const r = await tenmsLogin(email, password);
    // Logging in as the service account doubles as a token refresh.
    if (process.env.TENMS_SERVICE_EMAIL && email === process.env.TENMS_SERVICE_EMAIL.toLowerCase()) {
      writeState({ token: r.token, source: "login:" + email, updatedBy: email }).catch(() => {});
    }
    const name = (r.payload && r.payload.name) || "";
    const user = await createSession(res, { email, name, method: "10ms" });
    return send(res, 200, { user });
  } catch (e) {
    const status = e.code === "LOGIN_NOT_CONFIGURED" ? 503 : 401;
    return send(res, status, { error: e.code === "LOGIN_FAILED" && e.status && e.status < 500 ? "ইমেইল বা পাসওয়ার্ড মেলেনি। আবার দেখে দিন।" : e.message || "লগইন হলো না।" });
  }
}
