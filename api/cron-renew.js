// Daily Vercel Cron (see vercel.json): keeps the shared 10MS token fresh even if
// nobody opens the dashboard, so the Apps Script Chat snapshots never hit an
// expired token. Renews when less than 30 hours are left.
import { send } from "../lib/auth.js";
import { getServiceToken, decodeJwtExp, tokenStatus, loginConfigured } from "../lib/tenms.js";

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== "Bearer " + secret) return send(res, 401, { error: "unauthorized" });
  try {
    const token = await getServiceToken();
    const left = decodeJwtExp(token) - Date.now();
    if (loginConfigured() && left < 30 * 3600 * 1000) await getServiceToken({ forceRenew: true });
    send(res, 200, { ok: true, token: await tokenStatus() });
  } catch (e) {
    send(res, 500, { error: e.message });
  }
}
