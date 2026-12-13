/* 10MS Audit front end (no build step, no framework). */
  const LOGO_URL = "https://res.cloudinary.com/hbowalwl/image/upload/v1797187811/10_Minute_School_Logo.svg";
(() => {
  "use strict";

  /* ======================= state ======================= */
  const S = {
    demo: Boolean(window.__DEMO__),
    config: null,
    user: null,
    route: "report",
    preset: "pm7",
    from: "",
    to: "",
    today: "",
    rows: [],
    results: {},
    loadId: 0,
    loading: false,
    progress: { done: 0, total: 0 },
    filters: { q: "", program: "", status: "all" },
    kpiPrev: {},
    cache: {},
    mappings: null,
    mapQ: "",
    overrides: null,
    settings: null
  };

  const COLS = [
    { k: "exam", label: "Daily Exam", short: "Exam" },
    { k: "recorded", label: "Recorded Class", short: "Recorded" },
    { k: "slide", label: "Lecture Slide", short: "Slide" },
    { k: "sheet", label: "Lecture Sheet", short: "Sheet" }
  ];
  const TZ = "Asia/Dhaka";

  /* ======================= helpers ======================= */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (v) =>
    String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const bnDigits = (s) => String(s).replace(/\d/g, (d) => "০১২৩৪৫৬৭৮৯"[d]);

  function todayKey() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }
  function addDays(key, n) {
    const [y, m, d] = key.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  }
  function prettyDate(key, withYear = true) {
    const [y, m, d] = key.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}) });
  }
  function weekday(key) {
    const [y, m, d] = key.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "long" });
  }

  let toastTimer = 0;
  function toast(msg, bad = false) {
    const t = $("#toast");
    t.textContent = msg;
    t.className = "show" + (bad ? " bad" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.className = ""), 3200);
  }

  async function api(path, opts = {}) {
    if (S.demo) return Demo.handle(path, opts);
    const res = await fetch(path, {
      method: opts.method || "GET",
      headers: opts.body ? { "Content-Type": "application/json" } : {},
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: "same-origin"
    });
    let json = {};
    try { json = await res.json(); } catch {}
    if (!res.ok) {
      const err = new Error(json.error || "Request failed (" + res.status + ")");
      err.status = res.status;
      throw err;
    }
    return json;
  }

  /* ---------- status parsing (same as server) ---------- */
  function parseStatus(value) {
    const s = String(value == null ? "" : value).replace(/"\s*&\s*"/g, "");
    const m = s.match(/^=HYPERLINK\(\s*"((?:[^"]|"")*)"\s*,\s*"((?:[^"]|"")*)"\s*\)/i);
    if (m) return { text: m[2].replace(/""/g, '"'), url: m[1].replace(/""/g, '"') };
    return { text: s || "Missing", url: "" };
  }

  function eff(row, col) {
    const ov = row.overrides && row.overrides[col];
    if (ov) return { ...parseStatus(ov.value), override: ov };
    const r = S.results[row.id] || row.result;
    if (r && r[col]) return r[col];
    return { checking: true, text: "", url: "" };
  }

  function kind(st) {
    if (st.checking) return "checking";
    const t = st.text;
    if (t === "Listed") return "listed";
    if (t === "Missing") return "missing";
    if (t === "N/A") return "na";
    if (t === "Mapping Missing") return "mapmiss";
    if (t === "API Error") return "apierr";
    return "other";
  }

  function rowState(row) {
    const kinds = COLS.map((c) => kind(eff(row, c.k)));
    if (kinds.includes("checking")) return "pending";
    if (kinds.includes("mapmiss")) return "mapmiss";
    if (kinds.includes("apierr")) return "apierr";
    if (kinds.includes("missing") || kinds.includes("other")) return "missing";
    return "complete";
  }

  /* ======================= icons ======================= */
  const I = {
    report: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/></svg>',
    map: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 10h18M9 4v16"/></svg>',
    pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 3h6l-1 6 4 4H6l4-4z"/></svg>',
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
    logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M7 10l5 5 5-5M5 21h14"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    ext: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4L10 14"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/></svg>',
    pen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>',
    stack: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/></svg>',
    alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5v.5"/></svg>',
    unlink: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 15l-1.5 1.5a3.5 3.5 0 0 1-5-5L5 9M15 9l1.5-1.5a3.5 3.5 0 0 1 5 5L19 15M8 8l8 8"/></svg>',
    cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>'
  };

  /* ======================= routing ======================= */
  function parseHash() {
    const h = location.hash.replace(/^#\/?/, "");
    const [route, qs] = h.split("?");
    const p = new URLSearchParams(qs || "");
    return { route: route || "report", p };
  }

  function go(route, params) {
    const qs = params ? "?" + new URLSearchParams(params).toString() : "";
    if (location.hash !== "#" + route + qs) location.hash = route + qs;
    else onRoute();
  }

  window.addEventListener("hashchange", onRoute);

  function onRoute() {
    if (!S.user) return renderLogin();
    const { route, p } = parseHash();
    const adminOnly = ["mappings", "overrides", "setup"];
    S.route = adminOnly.includes(route) && S.user.role !== "admin" ? "report" : ["report", "mappings", "overrides", "setup"].includes(route) ? route : "report";
    if (S.route === "report") {
      const from = p.get("from");
      const to = p.get("to");
      const preset = p.get("p");
      setRange(preset || (from && to ? "custom" : "pm7"), from, to, false);
    }
    renderShell();
  }

  /* ======================= boot ======================= */
  async function boot() {
    S.today = todayKey();
    try {
      S.config = await api("/api/config");
    } catch {
      S.config = { googleClientId: "", tenmsLogin: false, adminPassword: false };
    }
    try {
      const me = await api("/api/me");
      S.user = me.user;
    } catch {
      S.user = null;
    }
    onRoute();
  }

  /* ======================= login ======================= */
  // Logo with a text fallback if the image cannot load.
  const logoImg = () =>
    `<img src="${LOGO_URL}" alt="10 Minute School" onerror="this.parentNode.classList.add('noimg')"><span class="fallback"><b>10</b> Minute School</span>`;

  let loginTab = "10ms";
  function renderLogin(error) {
    const cfg = S.config || {};
    $("#app").innerHTML = `
      <div class="login-wrap">
        <div class="card ring spin-ring login">
          <div class="logo-chip">${logoImg()}<span class="brand-tag">Audit</span></div>
          <h1 class="grad">কনটেন্ট রেডি তো?</h1>
          <p class="lead">কোন ক্লাসের এক্সাম, রেকর্ডিং, স্লাইড আর শিট আপলোড হলো, এক নজরে দেখে নিন।</p>
          <div class="tabs" role="tablist">
            <button class="${loginTab === "10ms" ? "on" : ""}" data-tab="10ms">10MS Account</button>
            <button class="${loginTab === "google" ? "on" : ""}" data-tab="google">Google</button>
          </div>
          ${error ? `<div class="err" style="margin-bottom:12px">${esc(error)}</div>` : ""}
          ${loginTab === "10ms" ? `
          <form class="form" id="loginForm" autocomplete="on">
            <label>ইমেইল<input class="input" name="email" type="email" required autocomplete="username" placeholder="name@10minuteschool.com"></label>
            <label>পাসওয়ার্ড<input class="input" name="password" type="password" required autocomplete="current-password" placeholder="••••••••"></label>
            <button class="btn green" type="submit">লগইন করুন</button>
          </form>
          <p class="note">${S.demo ? "এটা প্রিভিউ, যেকোনো পাসওয়ার্ড দিলেই হবে। farhan.joy@10minuteschool.com দিলে অ্যাডমিন ভিউ দেখবেন।" : "10 Minute School এর অফিসের ইমেইল আর পাসওয়ার্ড দিয়ে ঢুকুন।"}</p>
          ` : `
          <div class="gbtn-host" id="gbtn">${cfg.googleClientId ? '<div class="spinner"></div>' : '<p class="muted" style="text-align:center">Google দিয়ে লগইন এখনো চালু করা হয়নি। আপাতত 10MS অ্যাকাউন্ট দিয়ে ঢুকুন।</p>'}</div>
          <p class="note">অফিসের @10minuteschool.com Google অ্যাকাউন্ট দিয়ে ঢুকুন।</p>
          `}
        </div>
      </div>`;
    $$(".tabs button").forEach((b) => b.addEventListener("click", () => { loginTab = b.dataset.tab; renderLogin(); }));
    const form = $("#loginForm");
    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = form.querySelector("button");
        btn.disabled = true;
        btn.textContent = "লগইন হচ্ছে...";
        try {
          const r = await api("/api/login", { method: "POST", body: { method: "password", email: form.email.value, password: form.password.value } });
          S.user = r.user;
          onRoute();
        } catch (err) {
          renderLogin(err.message);
        }
      });
      form.email.focus();
    }
    if (loginTab === "google" && cfg.googleClientId) mountGoogle(cfg.googleClientId);
  }

  function mountGoogle(clientId) {
    const draw = () => {
      const host = $("#gbtn");
      if (!host || !window.google || !google.accounts) return;
      host.innerHTML = "";
      google.accounts.id.initialize({
        client_id: clientId,
        hd: "10minuteschool.com",
        callback: async (resp) => {
          try {
            const r = await api("/api/login", { method: "POST", body: { method: "google", credential: resp.credential } });
            S.user = r.user;
            onRoute();
          } catch (err) {
            renderLogin(err.message);
          }
        }
      });
      google.accounts.id.renderButton(host, { theme: "filled_black", size: "large", shape: "pill", text: "signin_with", width: 320 });
    };
    if (window.google && google.accounts) return draw();
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = draw;
    document.head.appendChild(s);
  }

  async function logout() {
    try { await api("/api/logout", { method: "POST" }); } catch {}
    S.user = null;
    S.cache = {};
    location.hash = "";
    renderLogin();
  }

  /* ======================= shell ======================= */
  function renderShell() {
    const u = S.user;
    const admin = u.role === "admin";
    const initials = (u.name || u.email).split(/[\s.@]+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join("");
    const nav = [
      ["report", "রিপোর্ট", I.report, true],
      ["mappings", "Prog+Course", I.map, admin],
      ["overrides", "Overrides", I.pin, admin],
      ["setup", "Settings", I.gear, admin]
    ].filter((n) => n[3]);
    $("#app").innerHTML = `
      <header class="topbar"><div class="topbar-in">
        <a class="brand" href="#report">${logoImg()}<span class="brand-tag">Audit</span></a>
        <nav class="nav">${nav.map(([r, l, ic]) => `<a href="#${r}" class="${S.route === r ? "active" : ""}">${ic}<span>${l}</span></a>`).join("")}</nav>
        <div class="top-right">
          <div class="user-chip" title="${esc(u.email)}">
            <div class="avatar">${esc(initials || "U")}</div>
            <div class="user-meta"><b>${esc(u.name || u.email)}</b><span class="role ${admin ? "admin" : ""}">${admin ? "অ্যাডমিন" : "শুধু দেখার অনুমতি"}</span></div>
            <button class="icon-btn" id="logoutBtn" title="Log out" aria-label="Log out">${I.logout}</button>
          </div>
        </div>
      </div></header>
      ${S.demo ? '<div class="demo-banner">এটা প্রিভিউ। শিডিউল আর ম্যাপিং আসল, ১৩ থেকে ১৫ ডিসেম্বরের স্ট্যাটাসও আসল রিপোর্টের। বাকি স্ট্যাটাসগুলো শুধু দেখানোর জন্য বসানো। ডিপ্লয় করলে সব লাইভ আসবে।</div>' : ""}
      <main class="page" id="page"></main>`;
    $("#logoutBtn").addEventListener("click", logout);
    if (S.route === "report") renderReportPage();
    else if (S.route === "mappings") renderMappingsPage();
    else if (S.route === "overrides") renderOverridesPage();
    else if (S.route === "setup") renderSettingsPage();
  }

  /* ======================= report ======================= */
  const PRESETS = [
    ["today", "আজ"],
    ["yesterday", "গতকাল"],
    ["tomorrow", "আগামীকাল"],
    ["last7", "গত ৭ দিন"],
    ["next7", "সামনে ৭ দিন"],
    ["pm7", "±৭ দিন"],
    ["custom", "তারিখ বাছাই"]
  ];

  function setRange(preset, from, to, navigate = true) {
    const t = S.today;
    const map = {
      today: [t, t],
      yesterday: [addDays(t, -1), addDays(t, -1)],
      tomorrow: [addDays(t, 1), addDays(t, 1)],
      last7: [addDays(t, -7), t],
      next7: [t, addDays(t, 7)],
      pm7: [addDays(t, -7), addDays(t, 7)]
    };
    if (preset === "custom") {
      const okKey = (k) => /^\d{4}-\d{2}-\d{2}$/.test(k || "");
      from = okKey(from) ? from : S.from || map.pm7[0];
      to = okKey(to) ? to : S.to || map.pm7[1];
      if (from > to) [from, to] = [to, from];
    } else {
      preset = map[preset] ? preset : "pm7";
      [from, to] = map[preset];
    }
    const changed = from !== S.from || to !== S.to;
    S.preset = preset;
    S.from = from;
    S.to = to;
    if (navigate) {
      const params = preset === "custom" ? { p: "custom", from, to } : preset === "pm7" ? null : { p: preset };
      history.replaceState(null, "", "#report" + (params ? "?" + new URLSearchParams(params) : ""));
    }
    return changed;
  }

  function renderReportPage() {
    const page = $("#page");
    page.innerHTML = `
      <section class="hero">
        <h1 class="grad">কনটেন্ট কমপ্লিটনেস রিপোর্ট</h1>
        <p>প্রতিটা ক্লাসের ডেইলি এক্সাম, রেকর্ডেড ক্লাস, লেকচার স্লাইড আর শিট ঠিকঠাক আছে কিনা, সরাসরি 10MS থেকে মিলিয়ে দেখা হচ্ছে।</p>
        <div class="range-pill">${I.cal.replace("<svg", '<svg width="15" height="15"')} <span id="rangeText"></span></div>
      </section>
      <div class="card filters" id="filters"></div>
      <div class="kpis" id="kpis"></div>
      <div id="prog"></div>
      <div class="card table-card"><div class="table-wrap" id="tableWrap"></div></div>`;
    renderFilters();
    ensureData(false);
  }

  function renderFilters() {
    const programs = [...new Set(S.rows.map((r) => String(r.program || "")))].filter(Boolean).sort();
    $("#filters").innerHTML = `
      <div class="seg" role="group" aria-label="Date range">
        ${PRESETS.map(([k, l]) => `<button data-p="${k}" class="${S.preset === k ? "on" : ""}">${l}</button>`).join("")}
      </div>
      ${S.preset === "custom" ? `
        <label class="field date">${I.cal}<input type="date" id="dFrom" value="${S.from}"></label>
        <span class="muted">→</span>
        <label class="field date"><input type="date" id="dTo" value="${S.to}"></label>` : ""}
      <label class="field search">${I.search}<input id="q" placeholder="প্রোগ্রাম, সাবজেক্ট বা টপিক লিখে খুঁজুন" value="${esc(S.filters.q)}"></label>
      <label class="field"><select id="fProgram" aria-label="Program">
        <option value="">সব প্রোগ্রাম</option>
        ${programs.map((p) => `<option ${S.filters.program === p ? "selected" : ""} value="${esc(p)}">${esc(p)}</option>`).join("")}
      </select></label>
      <label class="field"><select id="fStatus" aria-label="Status">
        ${[["all", "সব স্ট্যাটাস"], ["missing", "কিছু বাকি আছে"], ["complete", "সব রেডি"], ["mapmiss", "ম্যাপিং নেই"], ["apierr", "API Error"], ["override", "হাতে বসানো"]]
          .map(([v, l]) => `<option value="${v}" ${S.filters.status === v ? "selected" : ""}>${l}</option>`).join("")}
      </select></label>
      <button class="btn" id="refreshBtn" title="10MS থেকে সব আবার নতুন করে আনুন">${I.refresh}<span>রিফ্রেশ</span></button>
      <button class="btn ghost" id="csvBtn" title="যা দেখছেন সেটা CSV হিসেবে নামান">${I.download}<span>CSV</span></button>`;

    $$("#filters .seg button").forEach((b) =>
      b.addEventListener("click", () => {
        const changed = setRange(b.dataset.p, S.from, S.to);
        renderFilters();
        if (changed) ensureData(false);
        else paint();
      })
    );
    const onDates = () => {
      const changed = setRange("custom", $("#dFrom").value, $("#dTo").value);
      if (changed) ensureData(false);
    };
    if ($("#dFrom")) { $("#dFrom").addEventListener("change", onDates); $("#dTo").addEventListener("change", onDates); }
    let qt = 0;
    $("#q").addEventListener("input", (e) => { clearTimeout(qt); qt = setTimeout(() => { S.filters.q = e.target.value; paint(); }, 120); });
    $("#fProgram").addEventListener("change", (e) => { S.filters.program = e.target.value; paint(); });
    $("#fStatus").addEventListener("change", (e) => { S.filters.status = e.target.value; paint(); });
    $("#refreshBtn").addEventListener("click", () => ensureData(true));
    $("#csvBtn").addEventListener("click", exportCsv);
    const rt = $("#rangeText");
    if (rt) rt.textContent = S.from === S.to ? prettyDate(S.from) + " · " + weekday(S.from) : prettyDate(S.from, false) + " থেকে " + prettyDate(S.to);
  }

  /* ---------- data loading ---------- */
  async function ensureData(fresh) {
    const key = S.from + "|" + S.to;
    const hit = S.cache[key];
    if (!fresh && hit && Date.now() - hit.at < 5 * 60 * 1000) {
      S.rows = hit.rows;
      S.results = hit.results;
      S.loading = false;
      renderFilters();
      paint();
      return;
    }
    const loadId = ++S.loadId;
    S.loading = true;
    S.rows = [];
    S.results = {};
    S.progress = { done: 0, total: 0 };
    paint();
    const btn = $("#refreshBtn");
    if (btn) btn.classList.add("spin");
    try {
      const data = await api(`/api/schedule?from=${S.from}&to=${S.to}${fresh ? "&fresh=1" : ""}`);
      if (loadId !== S.loadId) return;
      if (data.today) S.today = data.today;
      S.rows = data.rows || [];
      S.results = {};
      S.cache[key] = { rows: S.rows, results: S.results, at: Date.now() };
      renderFilters();
      if ($("#refreshBtn")) $("#refreshBtn").classList.add("spin");
      paint();
      await auditAll(loadId, fresh);
    } catch (e) {
      if (loadId !== S.loadId) return;
      if (e.status === 401) { S.user = null; return renderLogin("অনেকক্ষণ কিছু করা হয়নি, তাই আবার লগইন করুন।"); }
      $("#tableWrap").innerHTML = `<div class="empty"><b>ডেটা আনা গেল না</b>${esc(e.message)}</div>`;
    } finally {
      if (loadId === S.loadId) {
        S.loading = false;
        const b = $("#refreshBtn");
        if (b) b.classList.remove("spin");
        paint();
      }
    }
  }

  async function auditAll(loadId, fresh) {
    const todo = S.rows.filter((r) => r.mapped);
    // Group by program+subject so one request warms one course's cache.
    todo.sort((a, b) => (a.program + "|" + a.subject).localeCompare(b.program + "|" + b.subject));
    const batches = [];
    for (let i = 0; i < todo.length; i += 6) batches.push(todo.slice(i, i + 6));
    S.progress = { done: 0, total: todo.length };
    const nonce = String(Date.now());
    let next = 0;
    const worker = async () => {
      while (next < batches.length) {
        const batch = batches[next++];
        if (loadId !== S.loadId) return;
        try {
          const r = await api("/api/audit", {
            method: "POST",
            body: {
              nonce, fresh,
              rows: batch.map((x) => ({ id: x.id, program: x.program, klass: x.klass, subject: x.subject, chapter: x.chapter, title: x.title, language: x.language }))
            }
          });
          if (loadId !== S.loadId) return;
          Object.assign(S.results, r.results || {});
        } catch (e) {
          if (loadId !== S.loadId) return;
          const err = { text: "API Error", url: "", detail: e.message };
          batch.forEach((x) => (S.results[x.id] = { exam: err, recorded: err, slide: err, sheet: err }));
        }
        S.progress.done += batch.length;
        schedulePaint();
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, batches.length) }, worker));
  }

  let paintQueued = false;
  function schedulePaint() {
    if (paintQueued) return;
    paintQueued = true;
    requestAnimationFrame(() => { paintQueued = false; paint(); });
  }

  /* ---------- filtering ---------- */
  function filteredRows() {
    const q = S.filters.q.trim().toLowerCase();
    return S.rows.filter((r) => {
      if (S.filters.program && String(r.program) !== S.filters.program) return false;
      if (q) {
        const hay = [r.program, r.klass, r.subject, r.chapter, r.title, r.teacher, r.classCode].join(" ").toLowerCase();
        if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
      }
      const st = S.filters.status;
      if (st !== "all") {
        if (st === "override") return r.overrides && Object.keys(r.overrides).length > 0;
        const s = rowState(r);
        if (st === "missing") return s === "missing";
        if (st !== s) return false;
      }
      return true;
    });
  }

  /* ---------- painting ---------- */
  function paint() {
    if (S.route !== "report" || !$("#tableWrap")) return;
    const rows = filteredRows();
    paintKpis();
    paintProgress();
    paintTable(rows);
  }

  function paintProgress() {
    const el = $("#prog");
    if (!el) return;
    const { done, total } = S.progress;
    if (!S.loading || (!total && S.rows.length)) { el.innerHTML = ""; return; }
    const pct = total ? Math.round((done / total) * 100) : 4;
    el.innerHTML = `<div class="progress-text"><span>${total ? `10MS থেকে মিলিয়ে দেখা হচ্ছে, ${done}/${total} ক্লাস হয়েছে` : "শিডিউল আনা হচ্ছে"}</span><span>${pct}%</span></div>
      <div class="progress"><i style="width:${pct}%"></i></div>`;
  }

  function paintKpis() {
    const el = $("#kpis");
    if (!el) return;
    const all = S.rows;
    const states = all.map(rowState);
    const n = (s) => states.filter((x) => x === s).length;
    const per = COLS.map((c) => {
      let listed = 0, applicable = 0;
      for (const r of all) {
        const k = kind(eff(r, c.k));
        if (k === "na" || k === "checking") continue;
        applicable++;
        if (k === "listed") listed++;
      }
      return { ...c, listed, applicable, pct: applicable ? Math.round((listed / applicable) * 100) : 0 };
    });
    const card = (key, label, value, sub, color, icon, extra = "") =>
      `<div class="card kpi click ${S.filters.status === key ? "on" : ""}" data-k="${key}" style="--accent:${color}">
        <div class="kpi-top"><span class="kpi-ico">${icon}</span><span class="label">${label}</span></div>
        <div class="value"><span data-to="${value}" data-key="${key}">${S.kpiPrev[key] ?? 0}</span>${extra}</div><div class="sub">${sub}</div></div>`;
    const days = S.from === S.to ? "এক দিনের হিসাব" : bnDigits(dayCount()) + " দিনের হিসাব";
    el.innerHTML =
      card("all", "মোট ক্লাস", all.length, days, "#f4f4f5", I.stack) +
      card("complete", "সব রেডি", n("complete"), n("pending") ? `আরও ${n("pending")}টা ক্লাস দেখা হচ্ছে` : "চারটা কনটেন্টই আছে", "#2ee27a", I.check) +
      card("missing", "কিছু বাকি আছে", n("missing"), "অন্তত একটা কনটেন্ট এখনো নেই", "#ff5a5f", I.alert) +
      card("mapmiss", "ম্যাপিং নেই", n("mapmiss"), n("apierr") ? `${n("apierr")}টায় API সমস্যা হয়েছে` : "Prog+Course এ যোগ করতে হবে", "#ffbe3d", I.unlink) +
      `<div class="card kpi wide" style="--accent:#2ee27a"><div class="kpi-top"><span class="kpi-ico">${I.report}</span><span class="label">কোন কনটেন্ট কতটা রেডি</span></div><div class="bars">${per
        .map((p) => `<div class="bar-row"><span>${p.short}</span><div class="bar"><i style="width:${p.pct}%"></i></div><span>${p.listed}/${p.applicable}</span></div>`)
        .join("")}</div></div>`;
    countUp(el);
    $$(".kpi.click", el).forEach((k) =>
      k.addEventListener("click", () => {
        S.filters.status = S.filters.status === k.dataset.k ? "all" : k.dataset.k;
        if ($("#fStatus")) $("#fStatus").value = S.filters.status;
        paint();
      })
    );
  }

  // Numbers roll up to their new value instead of jumping.
  function countUp(root) {
    $$("[data-to]", root).forEach((elx) => {
      const key = elx.dataset.key;
      const to = Number(elx.dataset.to);
      const from = Number(S.kpiPrev[key] ?? 0);
      S.kpiPrev[key] = to;
      if (from === to || matchMedia("(prefers-reduced-motion: reduce)").matches) { elx.textContent = to; return; }
      const t0 = performance.now();
      const step = (t) => {
        const p = Math.min(1, (t - t0) / 600);
        elx.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - p, 3)));
        if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }

  function dayCount() {
    const [a, b] = [S.from, S.to].map((k) => Date.UTC(...k.split("-").map((x, i) => (i === 1 ? x - 1 : +x))));
    return Math.round((b - a) / 86400000) + 1;
  }

  function pillHtml(st) {
    const k = kind(st);
    if (k === "checking") return `<span class="pill checking">&nbsp;</span>`;
    const ov = st.override ? `<span class="ov"></span>` : "";
    const icon = k === "listed" ? I.check : k === "missing" ? I.x : "";
    const title = st.detail ? ` title="${esc(st.detail)}"` : st.override ? ` title="হাতে বসানো${st.override.updatedBy ? ", " + esc(st.override.updatedBy) : ""}"` : "";
    if (st.url) return `<a class="pill ${k}" href="${esc(st.url)}" target="_blank" rel="noopener"${title}>${icon}${esc(st.text)}${I.ext}${ov}</a>`;
    return `<span class="pill ${k}"${title}>${icon}${esc(st.text)}${ov}</span>`;
  }

  function paintTable(rows) {
    const wrap = $("#tableWrap");
    if (S.loading && !S.rows.length) {
      wrap.innerHTML = `<div class="empty"><div class="spinner" style="margin:0 auto 14px"></div>শিডিউল আনা হচ্ছে</div>`;
      return;
    }
    if (!rows.length) {
      wrap.innerHTML = `<div class="empty"><b>${S.rows.length ? "এই ফিল্টারে কিছু পাওয়া গেল না" : "এই কয়দিনে কোনো ক্লাস নেই"}</b>${S.rows.length ? "ফিল্টারটা একটু বদলে দেখুন।" : "অন্য তারিখ বেছে দেখুন।"}</div>`;
      return;
    }
    const admin = S.user.role === "admin";
    let html = `<table class="report"><thead><tr><th>সময়</th><th>প্রোগ্রাম</th><th>সাবজেক্ট</th><th>চ্যাপ্টার ও টপিক</th>${COLS.map((c) => `<th>${c.label}</th>`).join("")}</tr></thead><tbody>`;
    let lastDate = "";
    const perDate = {};
    rows.forEach((r) => (perDate[r.date] = (perDate[r.date] || 0) + 1));
    for (const r of rows) {
      if (r.date !== lastDate) {
        lastDate = r.date;
        const tag = r.date === S.today ? '<span class="today-tag">আজ</span>' : r.date === addDays(S.today, -1) ? '<span class="today-tag dim">গতকাল</span>' : "";
        html += `<tr class="date-row"><td colspan="${4 + COLS.length}">${esc(weekday(r.date))}, ${esc(prettyDate(r.date))}${tag}<span class="count">${perDate[r.date]}টা ক্লাস</span></td></tr>`;
      }
      const chapter = String(r.chapter || "").trim();
      const title = String(r.title || "").trim();
      html += `<tr class="r" data-id="${esc(r.id)}">
        <td class="t-time">${esc(r.time)}</td>
        <td class="t-prog"><b>${esc(r.program)}</b><small>${esc(r.klass)}${r.teacher ? " · " + esc(r.teacher) : ""}</small></td>
        <td class="t-subj">${esc(r.subject)}</td>
        <td class="t-topic">${chapter && chapter !== title ? `<div class="chap">${esc(chapter)}</div>` : ""}<div class="title">${esc(title || chapter)}</div>${!r.mapped ? '<small>এই প্রোগ্রাম আর সাবজেক্ট Prog+Course এ পাওয়া যায়নি</small>' : ""}</td>
        ${COLS.map((c) => `<td class="t-stat" data-l="${c.short}"><span class="stat-cell">${pillHtml(eff(r, c.k))}${admin ? `<button class="edit-btn" data-ov="${c.k}" title="Manual override" aria-label="Override ${c.label}">${I.pen}</button>` : ""}</span></td>`).join("")}
      </tr>`;
    }
    html += "</tbody></table>";
    wrap.innerHTML = html;
    if (admin) {
      $$(".edit-btn", wrap).forEach((b) =>
        b.addEventListener("click", () => {
          const id = b.closest("tr").dataset.id;
          openOverride(S.rows.find((x) => x.id === id), b.dataset.ov);
        })
      );
    }
  }

  function exportCsv() {
    const rows = filteredRows();
    const head = ["Date", "Time", "Program", "Class", "Subject", "Chapter", "Class Title", ...COLS.map((c) => c.label), ...COLS.map((c) => c.label + " Link")];
    const q = (v) => '"' + String(v == null ? "" : v).replace(/"/g, '""').replace(/\s*\n\s*/g, " ") + '"';
    const lines = [head.map(q).join(",")];
    for (const r of rows) {
      const st = COLS.map((c) => eff(r, c.k));
      lines.push([r.dateLabel || r.date, r.time, r.program, r.klass, r.subject, r.chapter, r.title, ...st.map((s) => (s.checking ? "Checking" : s.text)), ...st.map((s) => s.url || "")].map(q).join(","));
    }
    const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `10ms-audit_${S.from}_to_${S.to}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  /* ======================= modal helpers ======================= */
  function modal(html, onMount) {
    const ov = document.createElement("div");
    ov.className = "overlay";
    ov.innerHTML = `<div class="card modal" role="dialog" aria-modal="true">${html}</div>`;
    document.body.appendChild(ov);
    const close = () => { ov.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    ov.addEventListener("mousedown", (e) => { if (e.target === ov) close(); });
    onMount && onMount(ov.firstElementChild, close);
    return close;
  }

  function confirmBox(title, text, okLabel = "মুছে ফেলুন") {
    return new Promise((resolve) => {
      modal(`<h3>${esc(title)}</h3><p class="sub">${esc(text)}</p><div class="modal-actions"><button class="btn" data-a="no">বাতিল</button><button class="btn red" data-a="yes">${esc(okLabel)}</button></div>`, (el, close) => {
        el.querySelector('[data-a="no"]').onclick = () => { close(); resolve(false); };
        el.querySelector('[data-a="yes"]').onclick = () => { close(); resolve(true); };
      });
    });
  }

  /* ======================= overrides ======================= */
  function openOverride(row, col) {
    const colInfo = COLS.find((c) => c.k === col);
    const current = row.overrides && row.overrides[col];
    const cur = current ? parseStatus(current.value) : null;
    const auto = (S.results[row.id] || row.result || {})[col];
    let choice = cur ? (["Listed", "Missing", "N/A"].includes(cur.text) ? cur.text : "custom") : "Listed";
    modal(
      `<h3>${esc(colInfo.label)} স্ট্যাটাস হাতে বসান</h3>
       <p class="sub">${esc(row.program)} · ${esc(row.subject)}<br>${esc(row.title || row.chapter)} <span class="muted">(${esc(row.dateLabel || row.date)}, ${esc(row.time)})</span></p>
       <div class="form">
         <div class="choice" id="ch">${["Listed", "Missing", "N/A", "custom"].map((c) => `<button type="button" data-c="${c}">${c === "custom" ? "নিজে লিখব" : c}</button>`).join("")}</div>
         <label id="customWrap">নিজের লেখা<input class="input" id="ovText" value="${esc(cur && choice === "custom" ? cur.text : "")}" placeholder="যেমন: লাগবে না, আপলোড হচ্ছে"></label>
         <label>লিংক (চাইলে দিন, তাহলে স্ট্যাটাসে ক্লিক করে খোলা যাবে)<input class="input" id="ovUrl" value="${esc(cur ? cur.url : "")}" placeholder="https://10minuteschool.com/..."></label>
         <p class="hint">অটোমেটিক চেকে এখন আসছে <b>${auto ? esc(auto.text) : "দেখা হচ্ছে"}</b>। আপনি যা বসাবেন সেটা শিটের Manual Overrides ট্যাবে থাকবে, রিফ্রেশ হলেও বদলাবে না। ${current && current.updatedBy ? "শেষবার বসিয়েছেন " + esc(current.updatedBy) + "।" : ""}</p>
       </div>
       <div class="modal-actions">
         ${current ? '<button class="btn" id="ovClear">আবার অটোমেটিক করুন</button>' : ""}
         <span class="spacer"></span>
         <button class="btn ghost" id="ovCancel">বাতিল</button>
         <button class="btn green" id="ovSave">সেভ করুন</button>
       </div>`,
      (el, close) => {
        const sync = () => {
          $$("#ch button", el).forEach((b) => b.classList.toggle("on", b.dataset.c === choice));
          el.querySelector("#customWrap").style.display = choice === "custom" ? "" : "none";
        };
        $$("#ch button", el).forEach((b) => (b.onclick = () => { choice = b.dataset.c; sync(); }));
        sync();
        el.querySelector("#ovCancel").onclick = close;
        el.querySelector("#ovSave").onclick = async () => {
          const text = choice === "custom" ? el.querySelector("#ovText").value.trim() : choice;
          const url = el.querySelector("#ovUrl").value.trim();
          if (!text) return toast("কিছু একটা লিখুন", true);
          const btn = el.querySelector("#ovSave");
          btn.disabled = true;
          try {
            await api("/api/overrides", {
              method: "POST",
              body: { key: row.key, column: col, text, url, context: { dateLabel: row.dateLabel, time: row.time, program: row.program, subject: row.subject, title: row.title } }
            });
            const value = url ? `=HYPERLINK("${url.replace(/"/g, '""')}","${text.replace(/"/g, '""')}")` : text;
            row.overrides = { ...(row.overrides || {}), [col]: { value, updatedBy: S.user.email, updatedAt: new Date().toISOString() } };
            S.overrides = null;
            close();
            paint();
            toast("সেভ হয়েছে");
          } catch (e) {
            btn.disabled = false;
            toast(e.message, true);
          }
        };
        const clr = el.querySelector("#ovClear");
        if (clr)
          clr.onclick = async () => {
            try {
              await api("/api/overrides", { method: "DELETE", body: { key: row.key, column: col } });
              if (row.overrides) { delete row.overrides[col]; if (!Object.keys(row.overrides).length) row.overrides = null; }
              S.overrides = null;
              close();
              paint();
              toast("আবার অটোমেটিক হয়ে গেছে");
            } catch (e) {
              toast(e.message, true);
            }
          };
      }
    );
  }

  async function renderOverridesPage() {
    const page = $("#page");
    page.innerHTML = `<div class="section-head"><div><h2>হাতে বসানো স্ট্যাটাস</h2><p>রিপোর্টে যেগুলো আপনি নিজে বসিয়েছেন। রিফ্রেশ হলেও এগুলো যেমন আছে তেমনই থাকে।</p></div></div>
      <div class="card table-card"><div class="table-wrap" id="ovWrap"><div class="empty"><div class="spinner" style="margin:auto"></div></div></div></div>`;
    try {
      if (!S.overrides) S.overrides = (await api("/api/overrides")).overrides;
      paintOverrides();
    } catch (e) {
      $("#ovWrap").innerHTML = `<div class="empty"><b>আনা গেল না</b>${esc(e.message)}</div>`;
    }
  }

  function paintOverrides() {
    const list = S.overrides || [];
    if (!list.length) return ($("#ovWrap").innerHTML = '<div class="empty"><b>এখনো কিছু বসানো হয়নি</b>রিপোর্টে কোনো স্ট্যাটাসের পাশের পেন্সিলে চাপলেই বসাতে পারবেন।</div>');
    $("#ovWrap").innerHTML = `<table class="simple"><thead><tr><th>ক্লাস</th><th>কলাম</th><th>যা বসানো</th><th>কে বসিয়েছেন</th><th></th></tr></thead><tbody>${list
      .map((o, i) => `<tr><td><b>${esc(o.program)}</b> · ${esc(o.subject)}<br><span class="muted">${esc(o.title)}</span><br><small class="muted">${esc(o.dateLabel)} ${esc(o.time)}</small></td>
        <td>${esc(o.columnName)}</td><td>${pillHtml(parseStatus(o.value))}</td>
        <td class="num">${esc(o.updatedBy)}<br><small class="muted">${esc(o.updatedAt)}</small></td>
        <td><div class="row-actions"><button class="btn small" data-i="${i}">${I.trash}সরান</button></div></td></tr>`)
      .join("")}</tbody></table>`;
    $$("#ovWrap [data-i]").forEach((b) =>
      b.addEventListener("click", async () => {
        const o = S.overrides[+b.dataset.i];
        if (!(await confirmBox("এটা সরিয়ে দেবেন?", "স্ট্যাটাসটা আবার অটোমেটিক চেক থেকে আসবে।", "সরান"))) return;
        try {
          await api("/api/overrides", { method: "DELETE", body: { key: o.key, column: o.column } });
          S.overrides.splice(+b.dataset.i, 1);
          for (const r of S.rows) if (r.key === o.key && r.overrides) delete r.overrides[o.column];
          paintOverrides();
          toast("সরানো হয়েছে");
        } catch (e) {
          toast(e.message, true);
        }
      })
    );
  }

  /* ======================= Prog+Course ======================= */
  const MFIELDS = [
    ["programName", "Program Name", "Prog+Course এ যেভাবে লেখা আছে", true],
    ["courseName", "Course Name", "শিডিউলের Subject এর সাথে মিলতে হবে", true],
    ["classCode", "Class", "e.g. HSC 27, SSC, Admission 26", false],
    ["programId", "Program ID", "e.g. 370", true],
    ["productId", "Product ID", "e.g. 11221", false],
    ["courseId", "Course ID", "e.g. 1854", true],
    ["tagId", "Tag ID", "না থাকলে খালি রাখুন", false],
    ["subjectId", "SubjectId", "", false],
    ["scheduleProgram", "Schedule Program (ঐচ্ছিক)", "শিডিউলে নামটা অন্যভাবে লেখা থাকলে সেটা দিন, একাধিক হলে ; দিয়ে", false]
  ];

  async function renderMappingsPage() {
    const admin = S.user.role === "admin";
    $("#page").innerHTML = `
      <div class="section-head">
        <div><h2>Prog+Course</h2><p>শিডিউলের কোন প্রোগ্রাম আর সাবজেক্ট 10MS এর কোন Program ID, Course ID আর Tag ID তে আছে, সেটা এখানে থাকে। এখানে যা বদলাবেন, শিটেও সেটাই বদলাবে।</p></div>
        <span class="spacer"></span>
        ${admin ? `<button class="btn green" id="addMap">${I.plus}নতুন ম্যাপিং যোগ করুন</button>` : ""}
      </div>
      <div id="unmapped"></div>
      <div class="card filters" style="position:static;margin-bottom:14px"><label class="field search">${I.search}<input id="mq" placeholder="প্রোগ্রাম বা কোর্সের নাম লিখে খুঁজুন" value="${esc(S.mapQ)}"></label><span class="muted" id="mcount"></span></div>
      <div class="card table-card"><div class="table-wrap" id="mapWrap" style="max-height:70vh"><div class="empty"><div class="spinner" style="margin:auto"></div></div></div></div>`;
    if (admin) $("#addMap").onclick = () => openMapping(null);
    $("#mq").addEventListener("input", (e) => { S.mapQ = e.target.value; paintMappings(); });
    paintUnmapped();
    try {
      if (!S.mappings) S.mappings = (await api("/api/mappings")).mappings;
      paintMappings();
    } catch (e) {
      $("#mapWrap").innerHTML = `<div class="empty"><b>আনা গেল না</b>${esc(e.message)}</div>`;
    }
  }

  function paintUnmapped() {
    const el = $("#unmapped");
    if (!el) return;
    const seen = {};
    const items = S.rows.filter((r) => !r.mapped).filter((r) => {
      const k = r.program + "|" + r.subject;
      if (seen[k]) return false;
      return (seen[k] = true);
    });
    if (!items.length) return (el.innerHTML = "");
    const admin = S.user.role === "admin";
    el.innerHTML = `<div class="card panel" style="margin-bottom:14px"><h3>এই রিপোর্টে ${items.length}টা প্রোগ্রামের ম্যাপিং নেই</h3><div class="unmapped">${items
      .map((r, i) => `<div class="u"><div><b>${esc(r.program)}</b> · ${esc(r.subject)}<small>Class: ${esc(r.klass)}</small></div>${admin ? `<button class="btn small green" data-u="${i}">${I.plus}ম্যাপ করুন</button>` : ""}</div>`)
      .join("")}</div></div>`;
    $$("[data-u]", el).forEach((b) =>
      b.addEventListener("click", () => {
        const r = items[+b.dataset.u];
        openMapping(null, { programName: r.program, courseName: r.subject, classCode: r.klass, scheduleProgram: r.program });
      })
    );
  }

  function paintMappings() {
    const admin = S.user.role === "admin";
    const q = S.mapQ.trim().toLowerCase();
    const list = (S.mappings || []).filter((m) => !q || [m.programName, m.courseName, m.classCode, m.programId, m.courseId, m.scheduleProgram].join(" ").toLowerCase().includes(q));
    $("#mcount").textContent = `${(S.mappings || []).length}টার মধ্যে ${list.length}টা`;
    if (!list.length) return ($("#mapWrap").innerHTML = '<div class="empty"><b>এই নামে কিছু পাওয়া গেল না</b></div>');
    $("#mapWrap").innerHTML = `<table class="simple"><thead><tr><th>Program Name</th><th>Course Name</th><th>Class</th><th>Program ID</th><th>Product ID</th><th>Course ID</th><th>Tag ID</th><th>Schedule Program</th>${admin ? "<th></th>" : ""}</tr></thead><tbody>${list
      .map((m) => `<tr class="${m.inherited ? "inh" : ""}" ${m.usable ? "" : 'style="opacity:.55"'}>
        <td>${esc(m.programName)}</td><td>${esc(m.courseName)}</td><td>${esc(m.classCode)}</td>
        <td class="num">${esc(m.programId)}</td><td class="num">${esc(m.productId)}</td><td class="num">${esc(m.courseId)}</td><td class="num">${esc(m.tagId)}</td>
        <td>${esc(m.scheduleProgram)}</td>
        ${admin ? `<td><div class="row-actions"><button class="btn small" data-e="${m.sheetRow}">${I.pen}Edit</button><button class="btn small ghost" data-d="${m.sheetRow}" title="Delete">${I.trash}</button></div></td>` : ""}
      </tr>`)
      .join("")}</tbody></table>`;
    $$("[data-e]").forEach((b) => b.addEventListener("click", () => openMapping(S.mappings.find((m) => m.sheetRow === +b.dataset.e))));
    $$("[data-d]").forEach((b) =>
      b.addEventListener("click", async () => {
        const m = S.mappings.find((x) => x.sheetRow === +b.dataset.d);
        if (!(await confirmBox("ম্যাপিংটা মুছে ফেলবেন?", `${m.programName}, ${m.courseName} (Course ID ${m.courseId}) শিট থেকেও মুছে যাবে।`))) return;
        try {
          S.mappings = (await api("/api/mappings", { method: "DELETE", body: { sheetRow: m.sheetRow } })).mappings;
          paintMappings();
          invalidateReport();
          toast("মুছে ফেলা হয়েছে");
        } catch (e) {
          toast(e.message, true);
        }
      })
    );
  }

  function invalidateReport() {
    S.cache = {};
  }

  function openMapping(existing, prefill) {
    const v = existing || prefill || {};
    modal(
      `<h3>${existing ? "ম্যাপিং বদলান" : "নতুন ম্যাপিং"}</h3>
       <p class="sub">${existing ? "শিটের " + existing.sheetRow + " নম্বর সারি বদলাবে।" : "শিটের Prog+Course ট্যাবের শেষে নতুন সারি বসবে।"} সবচেয়ে সহজ উপায়: 10MS এ কোর্সের যেকোনো কনটেন্ট খুলে লিংকটা নিচের ঘরে পেস্ট করুন, ID গুলো নিজেই বসে যাবে।</p>
       <form class="form-grid" id="mf">
         ${MFIELDS.map(([k, l, h, req]) => `<label class="${k === "programName" || k === "scheduleProgram" ? "full" : ""}">${l}${req ? " *" : ""}<input class="input" name="${k}" value="${esc(v[k] || "")}" ${req ? "required" : ""} placeholder="${esc(h)}"></label>`).join("")}
         <label class="full">10MS এর লিংক পেস্ট করুন<input class="input" id="fromUrl" placeholder="https://10minuteschool.com/programs/learn/program/370/course/1854/..."></label>
       </form>
       <div class="modal-actions"><button class="btn ghost" id="mc">বাতিল</button><button class="btn green" id="ms">${existing ? "সেভ করুন" : "যোগ করুন"}</button></div>`,
      (el, close) => {
        const f = el.querySelector("#mf");
        el.querySelector("#fromUrl").addEventListener("input", (e) => {
          const u = e.target.value;
          const p = u.match(/program\/(\d+)/), c = u.match(/course\/(\d+)/), t = u.match(/tag_id=(\d+)/), pr = u.match(/catalog_product_id=(\d+)/);
          if (p) f.programId.value = p[1];
          if (c) f.courseId.value = c[1];
          if (t) f.tagId.value = t[1];
          if (pr) f.productId.value = pr[1];
        });
        el.querySelector("#mc").onclick = close;
        el.querySelector("#ms").onclick = async () => {
          if (!f.reportValidity()) return;
          const mapping = Object.fromEntries(MFIELDS.map(([k]) => [k, f[k].value.trim()]));
          const btn = el.querySelector("#ms");
          btn.disabled = true;
          try {
            const r = existing
              ? await api("/api/mappings", { method: "PUT", body: { sheetRow: existing.sheetRow, mapping } })
              : await api("/api/mappings", { method: "POST", body: { mapping } });
            S.mappings = r.mappings;
            close();
            invalidateReport();
            if ($("#mapWrap")) paintMappings();
            toast(existing ? "সেভ হয়েছে" : "যোগ হয়েছে, রিপোর্ট রিফ্রেশ করলেই দেখা যাবে");
          } catch (e) {
            btn.disabled = false;
            toast(e.message, true);
          }
        };
        f.programName.focus();
      }
    );
  }

  /* ======================= settings ======================= */
  async function renderSettingsPage() {
    $("#page").innerHTML = `<div class="section-head"><div><h2>সেটিংস</h2><p>10MS এর টোকেন কেমন আছে আর সবকিছু ঠিকমতো জোড়া লেগেছে কিনা।</p></div></div><div class="grid-2" id="set"><div class="card panel"><div class="spinner"></div></div></div>`;
    try {
      const [s, cfg] = await Promise.all([api("/api/settings"), api("/api/config")]);
      S.settings = s.token;
      S.config = cfg;
      paintSettings();
    } catch (e) {
      $("#set").innerHTML = `<div class="card panel"><b>আনা গেল না</b><p class="muted">${esc(e.message)}</p></div>`;
    }
  }

  function paintSettings() {
    const t = S.settings || {};
    const cfg = S.config || {};
    const exp = t.expiresAt ? new Date(t.expiresAt) : null;
    const left = exp ? exp - Date.now() : 0;
    const leftTxt = exp ? (left > 0 ? `আরও ${Math.floor(left / 3600000)} ঘণ্টা ${Math.floor((left % 3600000) / 60000)} মিনিট` : "মেয়াদ শেষ") : "জানা নেই";
    const yes = (b, okT = "Ready", badT = "Not set") => `<span class="badge ${b ? "ok" : "bad"}">${b ? okT : badT}</span>`;
    $("#set").innerHTML = `
      <div class="card panel">
        <h3>10MS এর টোকেন</h3>
        <dl class="kv">
          <dt>অবস্থা</dt><dd>${t.hasToken ? (t.expired ? '<span class="badge bad">মেয়াদ শেষ</span>' : '<span class="badge ok">ঠিক আছে</span>') : '<span class="badge bad">টোকেন নেই</span>'}</dd>
          <dt>অ্যাকাউন্ট</dt><dd>${esc(t.account || "নেই")}</dd>
          <dt>মেয়াদ</dt><dd>${exp ? esc(exp.toLocaleString("en-GB", { timeZone: TZ })) : "জানা নেই"} <span class="muted">(${leftTxt})</span></dd>
          <dt>কোথা থেকে</dt><dd>${esc(t.source || "জানা নেই")}</dd>
          <dt>নিজে রিনিউ</dt><dd>${t.autoLogin ? '<span class="badge ok">চালু, মেয়াদ ফুরানোর আগেই নতুন টোকেন নিয়ে নেবে</span>' : '<span class="badge warn">বন্ধ, সার্ভিস অ্যাকাউন্টের পাসওয়ার্ড দিতে হবে</span>'}</dd>
          <dt>শেষ আপডেট</dt><dd>${esc(t.updatedAt || "জানা নেই")} ${t.updatedBy ? "· " + esc(t.updatedBy) : ""}</dd>
        </dl>
        <div class="modal-actions" style="justify-content:flex-start">
          ${t.autoLogin ? `<button class="btn green" id="renew">${I.refresh}এখনই নতুন টোকেন নিন</button>` : ""}
          <button class="btn" id="test">কাজ করছে কিনা দেখুন</button>
        </div>
        <h3 style="margin-top:24px">হাতে টোকেন বসানো</h3>
        <p class="hint">সাধারণত লাগবে না, কারণ টোকেন নিজেই রিনিউ হয়। কোনো কারণে আটকে গেলে এখানে একবার টোকেন বসালেই সবার জন্য কাজ করবে, Apps Script ও এটাই ব্যবহার করবে।</p>
        <textarea class="input" id="tok" placeholder="Bearer eyJhbGciOi..."></textarea>
        <div class="modal-actions" style="justify-content:flex-start"><button class="btn" id="saveTok">টোকেন সেভ করুন</button></div>
      </div>
      <div class="card panel">
        <h3>সবকিছু জোড়া লেগেছে কিনা</h3>
        <ul class="checklist">
          <li>${yes(cfg.sheetsReady, "হ্যাঁ", "না")} Google Sheet এর সাথে সংযোগ</li>
          <li>${yes(cfg.tenmsLogin, "হ্যাঁ", "না")} 10MS অ্যাকাউন্ট দিয়ে লগইন</li>
          <li>${yes(t.autoLogin, "চালু", "বন্ধ")} টোকেন নিজে রিনিউ হওয়া</li>
          <li>${yes(cfg.adminPassword, "হ্যাঁ", "না")} অ্যাডমিন পাসওয়ার্ড</li>
          <li>${yes(Boolean(cfg.googleClientId), "চালু", "বন্ধ")} Google দিয়ে লগইন</li>
        </ul>
        <h3 style="margin-top:24px">কে কী করতে পারে</h3>
        <ul class="checklist">
          <li><span class="badge ok">অ্যাডমিন</span> ${esc(S.user.email)}: সবকিছু, মানে রিপোর্ট, Prog+Course, স্ট্যাটাস বসানো আর সেটিংস</li>
          <li><span class="badge warn">বাকিরা</span> যেকোনো @10minuteschool.com অ্যাকাউন্ট: শুধু রিপোর্ট দেখতে পারবে</li>
        </ul>
      </div>`;
    const renew = $("#renew");
    if (renew) renew.onclick = async () => {
      renew.classList.add("spin");
      try { S.settings = (await api("/api/settings", { method: "POST", body: { action: "renew" } })).token; paintSettings(); toast("নতুন টোকেন নেওয়া হয়েছে"); }
      catch (e) { toast(e.message, true); renew.classList.remove("spin"); }
    };
    $("#test").onclick = async () => {
      try { const r = await api("/api/settings", { method: "POST", body: { action: "test" } }); toast(`সব ঠিক আছে, ${r.ms} ms লাগল`); }
      catch (e) { toast(e.message, true); }
    };
    $("#saveTok").onclick = async () => {
      const v = $("#tok").value.trim();
      if (!v) return toast("আগে টোকেনটা পেস্ট করুন", true);
      try { S.settings = (await api("/api/settings", { method: "POST", body: { action: "set-token", token: v } })).token; S.cache = {}; paintSettings(); toast("টোকেন সেভ হয়েছে"); }
      catch (e) { toast(e.message, true); }
    };
  }

  /* ======================= demo backend (preview only) ======================= */
  const Demo = {
    user: null,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    async handle(path, opts) {
      const D = window.__DEMO__;
      const method = opts.method || "GET";
      const body = opts.body || {};
      const url = new URL(path, "http://x");
      const fail = (status, error) => { const e = new Error(error); e.status = status; throw e; };
      await this.sleep(120);
      switch (url.pathname) {
        case "/api/config":
          return { googleClientId: "", tenmsLogin: true, adminPassword: true, sheetsReady: true };
        case "/api/me":
          return this.user ? { user: this.user } : fail(401, "Not signed in");
        case "/api/login": {
          const email = String(body.email || "").toLowerCase();
          if (!/@10minuteschool\.com$/.test(email)) fail(403, "Only 10 Minute School accounts can open this dashboard.");
          const admin = email === "farhan.joy@10minuteschool.com";
          this.user = { email, name: admin ? "Farhan Joy" : email.split("@")[0], role: admin ? "admin" : "viewer", method: "10ms" };
          return { user: this.user };
        }
        case "/api/logout":
          this.user = null;
          return { ok: true };
        case "/api/schedule": {
          const from = url.searchParams.get("from"), to = url.searchParams.get("to");
          await this.sleep(350);
          const rows = D.rows
            .filter((r) => r.date >= from && r.date <= to)
            .map((r) => ({ ...r, overrides: D.overrides[r.key] ? { ...D.overrides[r.key] } : null }));
          return { from, to, today: todayKey(), rows };
        }
        case "/api/audit": {
          await this.sleep(300 + Math.random() * 600);
          const results = {};
          for (const r of body.rows) results[r.id] = D.results[r.id];
          return { results };
        }
        case "/api/mappings": {
          if (method === "POST") D.mappings.push({ ...body.mapping, sheetRow: Math.max(...D.mappings.map((m) => m.sheetRow)) + 1, usable: true });
          if (method === "PUT") Object.assign(D.mappings.find((m) => m.sheetRow === body.sheetRow), body.mapping);
          if (method === "DELETE") D.mappings = D.mappings.filter((m) => m.sheetRow !== body.sheetRow);
          return { ok: true, mappings: D.mappings.slice() };
        }
        case "/api/overrides": {
          const names = { exam: "Daily Exam", recorded: "Recorded Classes", slide: "Lecture Slide/Slide", sheet: "Lecture Sheet" };
          if (method === "POST") {
            const value = body.url ? `=HYPERLINK("${body.url}","${body.text}")` : body.text;
            D.overrides[body.key] = { ...(D.overrides[body.key] || {}), [body.column]: { value, updatedBy: this.user.email, updatedAt: new Date().toISOString() } };
          }
          if (method === "DELETE" && D.overrides[body.key]) delete D.overrides[body.key][body.column];
          const list = [];
          for (const [key, cols] of Object.entries(D.overrides)) {
            const row = D.rows.find((r) => r.key === key) || {};
            for (const [column, o] of Object.entries(cols))
              list.push({ key, column, columnName: names[column], value: o.value, dateLabel: row.dateLabel || "", time: row.time || "", program: row.program || "", subject: row.subject || "", title: row.title || "", updatedBy: o.updatedBy, updatedAt: String(o.updatedAt).slice(0, 16).replace("T", " ") });
          }
          return { ok: true, overrides: list };
        }
        case "/api/settings":
          if (body.action === "test") return { ok: true, ms: 214 };
          return { token: { hasToken: true, expired: false, account: "liveclass_ops@10minuteschool.com", expiresAt: new Date(Date.now() + 52 * 3600000).toISOString(), source: "auto-login", autoLogin: true, updatedAt: new Date(Date.now() - 20 * 3600000).toISOString().slice(0, 16), updatedBy: "web app" } };
      }
      fail(404, "Not found");
    }
  };

  boot();
})();
