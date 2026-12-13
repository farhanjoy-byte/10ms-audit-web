/*
 * Offline fixture: an in-memory copy of the spreadsheet (from an xlsx export
 * converted to JSON) + a fake 10MS API built from the report's real links.
 * Used by `DEV_FIXTURE=... npm run dev` and by the tests. Never loaded in production.
 */
import fs from "node:fs";

export function buildFakeApi(data, { latency = 0 } = {}) {
  const report = (data["Automation Report__f"] || []).slice(1).filter((r) => r[0]);
  const steps = {}, contents = {};
  const add = (o, k, v, uniq) => { o[k] = o[k] || []; if (!uniq || !o[k].some(uniq)) o[k].push(v); };
  report.forEach((r, i) => {
    [7, 8, 9, 10].forEach((col) => {
      const f = String(r[col]).replace(/"\s*&\s*"/g, "");
      const m = f.match(/program\/(\d+)\/course\/(\d+)\/([a-z-]+)\/([^/?]+)\/\?tag_id=(\d+)&step_id=(\d+)/);
      if (!m) return;
      const [, pid, cid, route, id, tag, sid] = m;
      add(steps, [pid, cid, tag].join("|"), { step_id: sid, name: String(r[5]) }, (s) => s.step_id === sid);
      const label = col === 9 ? "Lecture Slide: " : col === 10 ? "Lecture Sheet " : "";
      const type = route === "exam" ? "exam" : route === "live-class" ? "recorded_live_class" : col === 10 ? "lecture_sheet" : "lecture_slide";
      const item = { id, name: label + String(r[6]), type, bound_skus: ["251590"] };
      if (route === "exam") item.exam_id = id;
      if (route === "live-class") item.live_class_id = id;
      if (route === "resource") item.resource_id = id;
      add(contents, [pid, sid, tag].join("|"), item);
    });
  });
  const answer = (url) => {
    let m = url.match(/\/programs\/(\d+)\/courses\/(\d+)\/steps\?limit=-?1&tag_id=(\d+)/);
    if (m) return { data: { steps: steps[[m[1], m[2], m[3]].join("|")] || [] } };
    m = url.match(/\/programs\/(\d+)\/steps\/(\d+)\/contents\?tag_id=(\d+)/);
    if (m) return { data: { contents: contents[[m[1], m[2], m[3]].join("|")] || [] } };
    return { data: [] };
  };
  return (url) => new Promise((res) => setTimeout(() => res(answer(url)), latency));
}

function colNum(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

export function memorySheets(data) {
  const tabs = {};
  for (const [k, v] of Object.entries(data)) if (!k.endsWith("__f")) tabs[k] = v.map((r) => r.slice());
  const parse = (range) => {
    const m = decodeURIComponent(range).match(/^'?((?:[^']|'')+?)'?!([A-Z]*)(\d*)(?::([A-Z]*)(\d*))?$/);
    if (!m) throw new Error("bad range " + range);
    const tab = m[1].replace(/''/g, "'");
    return { tab, c1: m[2] ? colNum(m[2]) : 1, r1: m[3] ? +m[3] : 1, c2: m[4] ? colNum(m[4]) : m[2] ? colNum(m[2]) : 26, r2: m[5] ? +m[5] : m[3] && !m[4] ? +m[3] : null };
  };
  const userEntered = (v) => (typeof v === "string" && v.startsWith("'") ? v.slice(1) : v);
  const read = (range) => {
    const { tab, c1, r1, c2, r2 } = parse(range);
    const t = tabs[tab];
    if (!t) throw new Error("Unable to parse range: " + range);
    const end = r2 || t.length;
    const out = [];
    for (let r = r1; r <= end && r <= t.length; r++) {
      const row = (t[r - 1] || []).slice(c1 - 1, c2).map((v) => (v == null ? "" : v));
      while (row.length && row[row.length - 1] === "") row.pop();
      out.push(row);
    }
    while (out.length && !out[out.length - 1].length) out.pop();
    return out;
  };
  const write = (range, values) => {
    const { tab, c1, r1 } = parse(range);
    const t = (tabs[tab] = tabs[tab] || []);
    values.forEach((row, i) => {
      const rr = (t[r1 - 1 + i] = t[r1 - 1 + i] || []);
      row.forEach((v, j) => (rr[c1 - 1 + j] = userEntered(v)));
    });
  };
  const titles = () => Object.keys(tabs);
  return {
    tabs,
    read: async (range) => read(range),
    write: async (url, opts) => {
      const body = opts.body ? JSON.parse(opts.body) : {};
      let m;
      if ((m = url.match(/\/values\/([^?:]+):append/))) {
        const { tab } = parse(m[1]);
        const t = (tabs[tab] = tabs[tab] || []);
        let last = t.length;
        while (last > 0 && (t[last - 1] || []).every((v) => v === "" || v == null)) last--;
        body.values.forEach((row, i) => (t[last + i] = row.map(userEntered)));
        return {};
      }
      if ((m = url.match(/\/values\/([^?:]+):clear/))) return {};
      if ((m = url.match(/\/values\/([^?:]+)\?/)) && opts.method === "PUT") { write(m[1], body.values); return {}; }
      if (url.includes("?fields=sheets.properties")) return { sheets: titles().map((title, i) => ({ properties: { title, sheetId: i } })) };
      if (url.endsWith(":batchUpdate")) {
        for (const r of body.requests) {
          if (r.addSheet) tabs[r.addSheet.properties.title] = [];
          if (r.deleteDimension) {
            const { sheetId, startIndex, endIndex } = r.deleteDimension.range;
            tabs[titles()[sheetId]].splice(startIndex, endIndex - startIndex);
          }
        }
        return {};
      }
      throw new Error("fixture: unhandled " + url);
    }
  };
}

export async function install(jsonPath, { latency = 150 } = {}) {
  const data = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  const mem = memorySheets(data);
  globalThis.__SHEETS_FIXTURE__ = (range) => mem.read(range).catch(() => []);
  globalThis.__SHEETS_WRITE__ = mem.write;
  globalThis.__TENMS_FIXTURE__ = buildFakeApi(data, { latency });
  return mem;
}
