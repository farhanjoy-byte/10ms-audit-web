import { clearSession, send } from "../lib/auth.js";

export default async function handler(req, res) {
  clearSession(res);
  send(res, 200, { ok: true });
}
