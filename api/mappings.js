import { requireAdmin, send, readBody } from "../lib/auth.js";
import { listMappings, addMapping, updateMapping, deleteMapping } from "../lib/store.js";

export default async function handler(req, res) {
  try {
    if (req.method === "GET") {
      const user = await requireAdmin(req, res);
      if (!user) return;
      return send(res, 200, { mappings: await listMappings() });
    }
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const body = await readBody(req);
    if (req.method === "POST") {
      await addMapping(body.mapping || {});
    } else if (req.method === "PUT") {
      await updateMapping(Number(body.sheetRow), body.mapping || {});
    } else if (req.method === "DELETE") {
      await deleteMapping(Number(body.sheetRow));
    } else {
      return send(res, 405, { error: "Method not allowed" });
    }
    send(res, 200, { ok: true, mappings: await listMappings() });
  } catch (e) {
    send(res, 400, { error: e.message });
  }
}
