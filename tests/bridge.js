// Runs the admin + schedule flows through the Apps Script bridge path, with a
// fake bridge (in-memory sheet) standing in for WebAppBridge.gs.
import fs from "node:fs";
import { memorySheets } from "./fixture.js";
const data = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const mem = memorySheets(data);
process.env.SHEETS_BRIDGE_URL = "https://script.google.com/macros/s/x/exec";
process.env.SHEETS_BRIDGE_SECRET = "s3cret";
const realFetch = globalThis.fetch;
let calls = 0;
globalThis.fetch = async (url, opts) => {
  if (!String(url).startsWith("https://script.google.com")) return realFetch(url, opts);
  calls++;
  const req = JSON.parse(opts.body);
  const reply = (o) => ({ status: 200, text: async () => JSON.stringify(o) });
  if (req.secret !== "s3cret") return reply({ ok: false, error: "Unauthorized" });
  const tab = (a1) => a1.split("!")[0].replace(/^'|'$/g, "").replace(/''/g, "'");
  try {
    if (req.action === "get") {
      if (!mem.tabs[tab(req.range)]) throw new Error("No tab");
      return reply({ ok: true, result: await mem.read(req.range) });
    }
    if (req.action === "exists") return reply({ ok: true, result: Boolean(mem.tabs[req.title]) });
    if (req.action === "update") { await mem.write("https://x/values/" + encodeURIComponent(req.range) + "?v", { method: "PUT", body: JSON.stringify({ values: req.values }) }); return reply({ ok: true, result: 1 }); }
    if (req.action === "append") { await mem.write("https://x/values/" + encodeURIComponent(req.range) + ":append", { method: "POST", body: JSON.stringify({ values: req.values }) }); return reply({ ok: true, result: 1 }); }
    if (req.action === "addSheet") { mem.tabs[req.title] = mem.tabs[req.title] || []; return reply({ ok: true, result: true }); }
    if (req.action === "deleteRow") { mem.tabs[req.title].splice(req.row - 1, 1); return reply({ ok: true, result: true }); }
  } catch (e) { return reply({ ok: false, error: e.message }); }
  return reply({ ok: false, error: "unknown" });
};
globalThis.__TENMS_FIXTURE__ = async () => ({ data: [] });
const A = await import("../lib/audit.js");
const S = await import("../lib/store.js");
const T = await import("../lib/tenms.js");
const SH = await import("../lib/sheets.js");
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log("FAIL", m); } else console.log("ok  ", m); };
const rows = await A.loadScheduleRows({ from: "2026-12-13", to: "2026-12-15" });
ok(rows.length === 35, "schedule via bridge: " + rows.length + " rows");
const n = (await S.listMappings()).length;
await S.addMapping({ programName: "X", courseName: "Physics 1st Paper", programId: "1", courseId: "2" });
ok((await S.listMappings()).length === n + 1, "add mapping via bridge");
await S.setOverride({ key: "k1", column: "exam", text: "N/A" }, "a@b");
ok((await A.loadOverrides(true)).k1.exam.value === "N/A", "override via bridge");
await S.clearOverride({ key: "k1", column: "exam" });
ok(!(await A.loadOverrides(true)).k1, "clear override via bridge");
await T.setManualToken("eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjE3OTc0MTE2OTgsImVtYWlsIjoibGl2ZWNsYXNzX29wc0AxMG1pbnV0ZXNjaG9vbC5jb20ifQ.x", "a@b");
const st = await T.tokenStatus();
ok(st.hasToken && st.account === "liveclass_ops@10minuteschool.com" && mem.tabs["_WebApp State"], "token stored in hidden state tab");
process.env.SHEETS_BRIDGE_SECRET = "wrong";
SH.invalidate("mappings");
let denied = false;
try { await S.listMappings(); } catch (e) { denied = /Unauthorized/.test(e.message); }
ok(denied, "wrong secret is refused");
console.log(calls, "bridge calls;", fails ? fails + " FAILED" : "BRIDGE TESTS PASSED");
process.exit(fails ? 1 : 0);
