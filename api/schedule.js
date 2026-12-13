import { requireUser, send } from "../lib/auth.js";
import { loadScheduleRows, todayKey } from "../lib/audit.js";

const isKey = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));

export default async function handler(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;
  const url = new URL(req.url, "http://x");
  let from = url.searchParams.get("from");
  let to = url.searchParams.get("to");
  if (!isKey(from)) from = todayKey(-7);
  if (!isKey(to)) to = todayKey(7);
  if (from > to) [from, to] = [to, from];
  const fresh = url.searchParams.get("fresh") === "1";
  try {
    const t0 = Date.now();
    const rows = await loadScheduleRows({ from, to, fresh });
    send(res, 200, { from, to, today: todayKey(0), rows, ms: Date.now() - t0 });
  } catch (e) {
    send(res, 500, { error: e.message });
  }
}
