import { getUser, send } from "../lib/auth.js";

export default async function handler(req, res) {
  const user = await getUser(req);
  if (!user) return send(res, 401, { error: "Not signed in" });
  send(res, 200, { user });
}
