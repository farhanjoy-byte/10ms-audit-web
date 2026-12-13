import { send } from "../lib/auth.js";
import { loginConfigured } from "../lib/tenms.js";
import { sheetsConfigured } from "../lib/sheets.js";

export default async function handler(req, res) {
  send(res, 200, {
    googleClientId: process.env.GOOGLE_CLIENT_ID || "",
    tenmsLogin: loginConfigured(),
    adminPassword: Boolean(process.env.ADMIN_PASSWORD),
    sheetsReady: sheetsConfigured(),
    timezone: process.env.APP_TIMEZONE || "Asia/Dhaka"
  });
}
