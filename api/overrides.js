import { requireAdmin, send, readBody } from "../lib/auth.js";
import { setOverride, clearOverride, listOverrides } from "../lib/store.js";

export default async function handler(req, res) {
  try {
    if (req.method === "GET") {
      const user = await requireAdmin(req, res);
      if (!user) return;
      return send(res, 200, { overrides: await listOverrides() });
    }
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const body = await readBody(req);
    if (req.method === "POST") {
      await setOverride(body, admin.email);
      return send(res, 200, { ok: true });
    }
    if (req.method === "DELETE") {
      const removed = await clearOverride(body);
      return send(res, 200, { ok: true, removed });
    }
    send(res, 405, { error: "Method not allowed" });
  } catch (e) {
    send(res, 400, { error: e.message });
  }
}
