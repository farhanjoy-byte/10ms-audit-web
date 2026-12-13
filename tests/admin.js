// Admin write paths against the in-memory sheet: mappings + overrides round-trip.
import { install } from "./fixture.js";
const mem = await install(process.argv[2], { latency: 0 });
const S = await import("../lib/store.js");
const A = await import("../lib/audit.js");
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log("FAIL", m); } else console.log("ok  ", m); };

const before = await S.listMappings();
await S.addMapping({ programName: "Test Program 2027", courseName: "Physics 1st Paper", classCode: "HSC 29", programId: "999", productId: "1", courseId: "888", tagId: "7", scheduleProgram: "HSC 29 Test Batch" });
let after = await S.listMappings();
ok(after.length === before.length + 1, "addMapping appends one row");
const added = after.find((m) => m.programId === "999");
ok(added && added.scheduleProgram === "HSC 29 Test Batch", "Schedule Program column created + filled");
const parsed = await A.loadMappings(true);
const found = A.C.findMappings_(parsed, "HSC 29 Test Batch", "HSC 29", "Physics 1st Paper");
ok(found.length === 1 && found[0].courseIds[0] === "888", "schedule alias now resolves to the new mapping");

await S.updateMapping(added.sheetRow, { ...added, courseId: "889" });
after = await S.listMappings();
ok(after.find((m) => m.sheetRow === added.sheetRow).courseId === "889", "updateMapping edits in place");

// delete a carrier row whose next row inherits Program/Class
const inh = before.find((m, i) => before[i + 1] && before[i + 1].inherited && before[i + 1].sheetRow === m.sheetRow + 1);
if (inh) {
  const nextBefore = before.find((m) => m.sheetRow === inh.sheetRow + 1);
  await S.deleteMapping(inh.sheetRow);
  after = await S.listMappings();
  const moved = after.find((m) => m.sheetRow === inh.sheetRow);
  ok(moved && moved.programName === nextBefore.programName && moved.courseId === nextBefore.courseId, "delete keeps next row's inherited program");
} else console.log("skip inherited-delete test (no such row)");
await S.deleteMapping(after.find((m) => m.programId === "999").sheetRow);
ok(!(await S.listMappings()).some((m) => m.programId === "999"), "deleteMapping removes the row");

const key = "december 13, 2026, sunday || 4:00 pm || x || y || z || c || t";
await S.setOverride({ key, column: "slide", text: "Listed", url: "https://10minuteschool.com/a?b=1", context: { dateLabel: "December 13, 2026, Sunday", time: "4:00 PM", program: "P", subject: "S", title: "T" } }, "farhan.joy@10minuteschool.com");
let ovs = await A.loadOverrides(true);
ok(ovs[key] && /^=HYPERLINK\("https:\/\/10minuteschool.com\/a\?b=1","Listed"\)$/.test(ovs[key].slide.value), "override stored in Apps Script format");
await S.setOverride({ key, column: "slide", text: "N/A" }, "farhan.joy@10minuteschool.com");
ovs = await A.loadOverrides(true);
ok(ovs[key].slide.value === "N/A", "override upserts (no duplicate row)");
ok(mem.tabs["Manual Overrides"].filter((r) => r[0] === key).length === 1, "exactly one sheet row for the key");
await S.clearOverride({ key, column: "slide" });
ovs = await A.loadOverrides(true);
ok(!ovs[key], "clearOverride removes it");
console.log(fails ? fails + " FAILED" : "ADMIN TESTS PASSED");
process.exit(fails ? 1 : 0);
