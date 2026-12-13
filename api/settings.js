import { requireAdmin, send, readBody } from "../lib/auth.js";
import { tokenStatus, setManualToken, getServiceToken, apiGet } from "../lib/tenms.js";
import { clearAuditCaches } from "../lib/audit.js";

export default async function handler(req, res) {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  try {
    if (req.method === "GET") return send(res, 200, { token: await tokenStatus() });
    const body = await readBody(req);
    if (body.action === "set-token") {
      const status = await setManualToken(body.token, admin.email);
      clearAuditCaches();
      return send(res, 200, { token: status });
    }
    if (body.action === "renew") {
      await getServiceToken({ forceRenew: true });
      clearAuditCaches();
      return send(res, 200, { token: await tokenStatus() });
    }
    if (body.action === "test") {
      const t0 = Date.now();
      // Light call against a known program/course (any 200 means the token works).
      const pid = body.programId || "370";
      const cid = body.courseId || "1854";
      const r = await apiGet(`/programs/${pid}/courses/${cid}/steps?limit=1&tag_id=0`);
      return send(res, 200, { ok: true, ms: Date.now() - t0, sample: JSON.stringify(r).slice(0, 160) });
    }
    send(res, 400, { error: "Unknown action" });
  } catch (e) {
    send(res, 400, { error: e.message });
  }
}
