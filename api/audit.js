import { requireUser, send, readBody } from "../lib/auth.js";
import { auditRow, loadMappings, clearAuditCaches } from "../lib/audit.js";

let lastNonce = "";

export default async function handler(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;
  if (req.method !== "POST") return send(res, 405, { error: "POST only" });
  const body = await readBody(req);
  const rows = Array.isArray(body.rows) ? body.rows.slice(0, 40) : [];

  // A new "Refresh" click carries a new nonce: drop cached 10MS answers once.
  if (body.nonce && body.nonce !== lastNonce) {
    lastNonce = body.nonce;
    if (body.fresh) clearAuditCaches();
  }

  try {
    const mappings = await loadMappings(false);
    const results = {};
    await Promise.all(
      rows.map(async (r) => {
        try {
          results[r.id] = await auditRow(
            {
              program: r.program, klass: r.klass, subject: r.subject,
              chapter: r.chapter, title: r.title, language: r.language
            },
            mappings
          );
        } catch (e) {
          const err = { text: "API Error", url: "", detail: e.message };
          results[r.id] = { exam: err, recorded: err, slide: err, sheet: err };
        }
      })
    );
    send(res, 200, { results });
  } catch (e) {
    send(res, 500, { error: e.message });
  }
}
