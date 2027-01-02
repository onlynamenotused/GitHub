import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const cfg = window.PORTAL_CONFIG || {};
const sb = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce" }
});

const $ = (s) => document.querySelector(s);
const views = ["loading", "login", "view-machines", "view-machine", "view-add", "view-reports", "view-kb", "view-tickets", "view-contact", "view-customers", "view-book", "view-kits"];
const state = { user: null, clients: [], machines: [], kb: null, resources: null, kbAccess: false, intranet: false, staff: false, access: null };

// ---------- helpers ----------
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) n.append(k instanceof Node ? k : String(k));
  return n;
}
function show(id) { for (const v of views) $("#" + v).hidden = v !== id; }
function fmtDate(d) {
  if (!d) return "—";
  const x = new Date(d + "T00:00:00");
  return isNaN(x) ? d : x.toLocaleDateString("en-AU", { day: "2-digit", month: "2-digit", year: "numeric" });
}
function pmStatus(m) {
  if (state.hideSchedule) return { cls: "none", label: "" };   // vendor logins: service schedules aren't set up for them yet
  if (m.managed_by) return { cls: "managed", label: "Service arranged by " + m.managed_by };   // MANAGED: vendor arranges service, no schedule tracked
  if (!m.pm_next_due) return { cls: "none", label: "No service schedule" };
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const due = new Date(m.pm_next_due + "T00:00:00");
  const days = Math.round((due - today) / 86400000);
  if (days < 0) return { cls: "over", label: "Service overdue" };
  if (days <= 30) return { cls: "soon", label: "Service due soon" };
  return { cls: "ok", label: "Service up to date" };
}
function machineName(m) { return [m.brand, m.model].filter(Boolean).join(" ") || "Machine"; }
function norm(s) { return String(s || "").toLowerCase(); }

// ---------- auth ----------
$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("#email").value.trim();
  const msg = $("#loginMsg");
  const btn = e.target.querySelector("button");
  btn.disabled = true; msg.className = "msg"; msg.textContent = "Sending…";
  sb.rpc("portal_log_attempt", { p_email: email }).then(() => {}, () => {});   // portal activity: sign-in attempt
  const { error } = await sb.auth.signInWithOtp({
    email, options: { emailRedirectTo: location.origin + location.pathname }
  });
  btn.disabled = false;
  if (error) { msg.className = "msg err"; msg.textContent = "Couldn't send the link: " + error.message; return; }
  msg.className = "msg ok";
  msg.textContent = "Check your inbox for an email from Highway Digital (it can take a minute to arrive). Press Sign in in the email, or type the code from it below.";
  $("#codeForm").hidden = false; $("#codeMsg").textContent = ""; $("#otp").value = ""; $("#otp").focus();
});
// The sign-in email also carries a one-time code, so the email can be read on one device and the code typed on another.
$("#codeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("#email").value.trim(), token = $("#otp").value.replace(/\D/g, "");
  const msg = $("#codeMsg"), btn = e.target.querySelector("button");
  if (!email) { msg.className = "msg err"; msg.textContent = "Enter your email address above first."; return; }
  if (token.length < 6) { msg.className = "msg err"; msg.textContent = "Type the code from the email (numbers only)."; return; }
  btn.disabled = true; msg.className = "msg"; msg.textContent = "Checking the code…";
  const { error } = await sb.auth.verifyOtp({ email, token, type: "email" });
  btn.disabled = false;
  if (error) { msg.className = "msg err"; msg.textContent = /expired|invalid/i.test(error.message) ? "That code is wrong or has expired. Check the latest email, or send a new one." : "Couldn't sign in: " + error.message; return; }
  msg.className = "msg ok"; msg.textContent = "Signed in.";
});
async function signOut() { await sb.auth.signOut(); setAccessCookie(null); history.replaceState(null, "", location.pathname); location.reload(); }

// ---------- shared menu (nav.js) ----------
const navHost = () => $("#hd-nav");
function drawNav(active) {
  window.HDNav?.render(navHost(), state.user
    ? { signedIn: true, email: state.user.email, staff: state.staff, intranet: state.intranet, kb: state.kbAccess || isSupervisor(), cat: state.catAccess, vector: state.vectorAccess, flute: state.fluteAccess, appsOnly: state.appsOnly, supervisor: isSupervisor(), reports: !!state.reportsAccess, radio: !!state.radioAccess, logreview: !!state.logReview, active }
    : { signedIn: false });
}

// The KB and catalogue pages are checked by the server (_worker.js) using this cookie.
function setAccessCookie(session) {
  if (session?.access_token) {
    document.cookie = `hd_at=${encodeURIComponent(session.access_token)}; Path=/; Max-Age=${session.expires_in || 3600}; Secure; SameSite=Lax`;
  } else {
    document.cookie = "hd_at=; Path=/; Max-Age=0; Secure; SameSite=Lax";
  }
}
const okNext = (p) => typeof p === "string" && /^\/(kb|catalogue|vector|flute|warehousing)(\/[A-Za-z0-9._\-\/]*)?$/.test(p);
{
  const nx = new URLSearchParams(location.search).get("next");
  if (okNext(nx)) { try { localStorage.setItem("hd_next", nx); } catch (e) {} history.replaceState(null, "", location.pathname + location.hash); }
}

sb.auth.onAuthStateChange((evt, session) => {
  setAccessCookie(session);
  if (evt !== "SIGNED_IN" && evt !== "SIGNED_OUT") return;
  const was = state.user?.id;
  state.user = session?.user || null;
  if (state.user?.id !== was) boot();
});

// ---------- data ----------
async function loadCore() {
  const [c, m, k, s, g, it, ...rest] = await Promise.all([
    sb.from("clients").select("id,name,kb_access,vector_access,flute_access,apps_only,reports_access,radio_access,catalogue_access,catalogue_brands").order("name"),
    sb.from("machines").select("*").eq("status", "active").order("brand").order("model"),
    sb.rpc("has_kb_access"),
    sb.rpc("is_staff"),
    sb.rpc("has_catalogue_access"),
    sb.rpc("is_intranet"),
    sb.from("machine_files").select("id,kind,name,machine_id,param_date,modified,size,fw").order("param_date", { ascending: false }),
    sb.from("fb_invoices").select("*").order("issued", { ascending: false }).limit(60),
    sb.from("fb_estimates").select("*").order("issued", { ascending: false }).limit(60),
    sb.from("supervisors").select("id,name,bill_to,scope"),
    sb.rpc("has_vector_access"),
    sb.rpc("has_flute_access"),
    sb.rpc("is_apps_only"),
    sb.rpc("has_reports_access"),
    sb.rpc("my_hide_prices"),
    sb.rpc("has_radio_access"),
    sb.rpc("has_warranty_returns"),
    sb.rpc("has_log_review")
  ]);
  const [mf, inv, est, sv, va, fa, ao, ra, hp, rda, wrr, lrv] = rest;
  state.logReview = lrv?.data === true;
  state.warReturns = wrr?.data === true;
  state.radioAccess = rda?.data === true;
  state.hidePrices = hp?.data === true;   // vendor login with "Hide prices" ticked
  state.reportsAccess = ra?.data === true;
  state.vectorAccess = va?.data === true;
  state.fluteAccess = fa?.data === true;
  state.appsOnly = ao?.data === true;
  state.supervisors = sv?.data || [];
  if (c.error) throw c.error;
  if (m.error) throw m.error;
  state.clients = c.data; state.machines = m.data;
  // Vendor logins (e.g. Mimaki) don't see service schedule dates: they aren't set up correctly for vendors yet.
  state.hideSchedule = !s.data && (state.supervisors || []).length > 0 && state.supervisors.every((x) => x.scope === "invoiced");
  if (state.hideSchedule) for (const x of state.machines) { x.pm_next_due = null; x.pm_last_done = null; x.pm_interval_months = null; }
  if (!state.staff && s.data !== true) for (const x of state.machines) if (x.managed_by) { x.pm_next_due = null; x.pm_interval_months = null; }   // MANAGED: the vendor arranges service
  state.kbAccess = k.data === true; state.staff = s.data === true;
  state.catAccess = g.data === true;
  state.intranet = it.data === true;
  state.files = mf.data || []; state.invoices = inv.data || []; state.estimates = est.data || [];
  state.kits = {}; state.ownClients = new Set();
  // Clients this login is a customer of. A login can also be a vendor/supervisor, and still gets quotes for its own machines.
  if (!state.staff) { const oc = await sb.rpc("my_customer_client_ids"); state.ownClients = new Set(((oc && oc.data) || []).map((x) => Number(typeof x === "object" && x ? Object.values(x)[0] : x))); }
  if (canQuote()) {
    const [kq, cq] = await Promise.all([sb.rpc("my_service_kits"), sb.rpc("my_contact")]);
    state.kits = (kq && kq.data) || {}; state.contact = (cq && cq.data) || {};
  }
  drawNav();
}
async function loadKb() {
  if (state.kb) return state.kb;
  const { data, error } = await sb.from("kb_public").select("*").order("brand").order("fault");
  if (error) throw error;
  return (state.kb = data);
}
async function loadResources() {
  if (state.resources) return state.resources;
  const { data, error } = await sb.from("machine_resources").select("*").order("sort").order("title");
  if (error) throw error;
  return (state.resources = data);
}
function kbForMachine(kb, m) {
  const model = norm(m.model);
  return kb.filter((a) =>
    norm(a.brand) === norm(m.brand) &&
    ((a.models || []).some((x) => model.includes(norm(x)) || norm(x).includes(model)) ||
     (a.family && model.includes(norm(a.family))))
  );
}
// model_match holds "|"-separated keys (letters and digits only). The most specific
// (longest) matching key wins, so a CJV300 doesn't also get the JV300's links.
const nz = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
function resourcesForMachine(res, m) {
  const model = nz(m.model);
  let best = 0;
  const scored = [];
  for (const r of res) {
    if (norm(r.brand) !== norm(m.brand)) continue;
    if (!r.model_match) { scored.push([r, 0]); continue; }
    const s = Math.max(0, ...r.model_match.split("|").filter((k) => k && model.includes(k)).map((k) => k.length));
    if (s > 0) { scored.push([r, s]); best = Math.max(best, s); }
  }
  const seen = new Set();
  return scored.filter(([, s]) => s === 0 || s === best).map(([r]) => r)
    .filter((r) => !seen.has(r.url) && seen.add(r.url));
}

// ---------- views ----------
/* Machine filters: customer, brand, model (model choices follow the brand), plus the search box. */
function machineFilters() {
  const cs = $("#mfCust"), bs = $("#mfBrand"), ms = $("#mfModel");
  const cv = cs.value, bv = bs.value, mv = ms.value;
  const opt = (v, l, cur) => el("option", { value: v, selected: v === cur }, l);
  const custIds = [...new Set(state.machines.map((m) => m.client_id).filter(Boolean))];
  const cnames = custIds.map((id) => [String(id), state.clients.find((c) => c.id === id)?.name || "Customer " + id]).sort((a, b) => a[1].localeCompare(b[1]));
  cs.replaceChildren(opt("", "All customers (" + cnames.length + ")", cv), ...cnames.map(([id, n]) => opt(id, n, cv)));
  cs.hidden = cnames.length < 2;
  const inCust = state.machines.filter((m) => !cs.value || String(m.client_id) === cs.value);
  const brands = [...new Set(inCust.map((m) => m.brand).filter(Boolean))].sort();
  bs.replaceChildren(opt("", "All brands", bv), ...brands.map((b) => opt(b, b, bv)));
  if (bv && !brands.includes(bv)) bs.value = "";
  const models = [...new Set(inCust.filter((m) => !bs.value || m.brand === bs.value).map((m) => m.model).filter(Boolean))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  ms.replaceChildren(opt("", "All models", mv), ...models.map((x) => opt(x, x, mv)));
  if (mv && !models.includes(mv)) ms.value = "";
  [cs, bs, ms].forEach((x) => x.classList.toggle("on", !!x.value));
}
function renderMachines() {
  machineFilters();
  const q = norm($("#machineSearch").value), fc = $("#mfCust").value, fb = $("#mfBrand").value, fm = $("#mfModel").value;
  const cnm = (id) => state.clients.find((c) => c.id === id)?.name || "";
  const list = state.machines.filter((m) => (!fc || String(m.client_id) === fc) && (!fb || m.brand === fb) && (!fm || m.model === fm) &&
    (!q || [m.brand, m.model, m.serial, m.site, m.location, m.sub_category, cnm(m.client_id), machineName(m)].some((v) => norm(v).includes(q))));
  const filtered = !!(q || fc || fb || fm);
  $("#mfClear").hidden = !filtered;
  $("#mfCount").textContent = filtered ? list.length + " of " + state.machines.length + " machines" : state.machines.length + " machines";
  $("#clientTitle").textContent = state.staff ? "Assets" : isSupervisor() ? supName() + (isVendorOnly() ? " jobs" : " fleet") : state.clients.length === 1 ? state.clients[0].name : "My machines";

  const counts = { over: 0, soon: 0, ok: 0 };
  for (const m of state.machines) { const s = pmStatus(m).cls; if (s in counts) counts[s]++; }
  $("#stats").replaceChildren(...[
    el("div", { class: "stat" }, el("div", { class: "n" }, state.machines.length), el("div", { class: "l" }, "Machines")),
    state.hideSchedule ? null : el("div", { class: "stat" }, el("div", { class: "n" }, counts.over), el("div", { class: "l" }, "Service overdue")),
    state.hideSchedule ? null : el("div", { class: "stat" }, el("div", { class: "n" }, counts.soon), el("div", { class: "l" }, "Due in the next 30 days"))
  ].filter(Boolean));

  const box = $("#machineList");
  $("#addMachineBtn").hidden = !isCustomer();
  const xh = $("#exportHost"); if (xh && !xh.firstChild && state.machines.length) xh.append(exportMenu());
  renderOpenJobs();
  let pa = $("#portalActivity");
  if (state.staff) { if (!pa) { pa = el("div", { id: "portalActivity" }, portalActivityCard()); $("#stats").after(pa); } }
  else if (pa) pa.remove();
  if (!state.machines.length) {
    box.replaceChildren(el("div", { class: "card empty" },
      ...(isCustomer() ? ["No machines on your account yet. ", el("a", { href: "#add-machine" }, "Add your first machine"), " (you can scan its serial plate), or contact "]
        : ["No machines are linked to this email address yet. Contact "]),
      el("a", { href: "mailto:" + cfg.contactEmail }, cfg.contactEmail), " and we'll set it up."));
    return;
  }
  if (!list.length) { $("#machineHint").hidden = true; box.replaceChildren(el("div", { class: "empty" }, "No machines match that search.")); return; }
  renderBilling();
  $("#machineHint").hidden = true;   // the hint now lives in the (i) on each machine card
  let qb = $("#quoteBar");
  if (!qb) { qb = el("div", { id: "quoteBar", class: "quotebar" }); $("#machineHint").before(qb); }
  qb.hidden = !(canQuote() && state.machines.some(isOwnMachine));
  let pc = $("#prepayCard");
  if (!pc) { pc = el("div", { id: "prepayCard", class: "prepay" }); qb.after(pc); }
  pc.hidden = !(canQuote() && state.machines.some((m) => isOwnMachine(m) && kitFor(m)));
  if (!pc.hidden) pc.replaceChildren(
    el("div", {}, el("b", { class: "pp-tag" }, "Prepay and Save " + PREPAY_PCT + "%"), " ", el("span", { class: "pp-limited" }, "Limited time only"),
      el("p", {}, el("b", {}, "For a limited time only: "), "pay for your annual or 6-month service in advance and save " + PREPAY_PCT + "% on the labour and PM parts. Book it for a date at least 3 months from today and pay the invoice now; the callout is at the normal rate.")),
    el("span", { class: "qbtns" }, el("a", { class: "btn small primary", href: "#prepay/annual" }, "Prepay annual service"), el("a", { class: "btn small", href: "#prepay/six" }, "Prepay 6-month service")));
  if (!qb.hidden) qb.replaceChildren(
    el("span", {}, el("b", {}, "Get a service quote"), " for your machines' service and PM parts, emailed to you straight away:"),
    el("span", { class: "qbtns" }, el("a", { class: "btn small primary", href: "#quote/annual" }, "Annual service"), el("a", { class: "btn small", href: "#quote/six" }, "6-month service")));
  const tipFor = (m) => state.staff ? "Tap a machine to see its details, service history and files."
    : (isVendorOnly() && !isOwnMachine(m)) ? "Tap a machine to see its details and service history."
    : isVendorOnly() ? "Tap a machine to see its details and service history. Press Book to book a service or log a job for it."
    : "Tap a machine to see its details, service history, manuals and parts. Press Book to book a service or log a job for it, or Quote me to get a service quote emailed to you straight away (tick more machines to service them on one callout).";
  box.replaceChildren(...list.map((m) => {
    const s = pmStatus(m);
    return el("button", { class: "mcard", onclick: () => (location.hash = "#machine/" + encodeURIComponent(m.id)) },
      el("span", { class: "model" }, machineName(m)),
      el("span", { class: "muted small" }, [m.cust_ref && "Ref " + m.cust_ref, m.sub_category || m.category, m.serial && "SN " + m.serial].filter(Boolean).join(" · ")),
      (state.clients.length > 1 || state.staff) ? el("span", { class: "small cust" }, clientName(m.client_id)) : null,
      el("span", { class: "muted small" }, m.location || m.site || ""),
      s.label ? el("span", { class: "pill " + s.cls }, s.label + (m.pm_next_due ? " · " + fmtDate(m.pm_next_due) : "")) : null,
      !state.hideSchedule && !state.staff ? intervalChip(m) : null,
      m.added_via === "portal" && m.desk_seen === false ? el("span", { class: "muted small" }, "Added by you · we'll check the details") : null,
      filesFor(m).length ? el("span", { class: "muted small" }, "📄 " + filesFor(m).length + " parameter/log file" + (filesFor(m).length > 1 ? "s" : "")) : null,
      state.staff || (isVendorOnly() && !isOwnMachine(m)) ? null : el("span", { class: "mbook", role: "link", title: "Book a service or log a job for this machine",
        onclick: (e) => { e.stopPropagation(); location.hash = "#book/" + encodeURIComponent(m.id); } }, "Book"),
      el("span", { class: "minfo", role: "note", tabindex: 0, "aria-label": tipFor(m), "data-tip": tipFor(m),
        onclick: (e) => { e.stopPropagation(); e.preventDefault(); e.currentTarget.focus(); },
        onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); } } }, "i"),
      isOwnMachine(m) ? el("span", { class: "mquote", role: "button", tabindex: 0, title: kitFor(m) ? "Get a quote for this machine's service and PM parts, emailed to you now" : "Get a quote for a service visit, emailed to you now",
        onclick: (e) => { e.stopPropagation(); openServiceQuote(m.id); },
        onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); openServiceQuote(m.id); } } }, "Quote me") : null
    );
  }));
}

// ---------- parameter file counters (latest Mimaki parameter backup on file) ----------
function parseParamText(text) {
  const sec = {}; let cur = null, fw = null;
  for (const l of String(text || "").split(/\r?\n/)) {
    const t = l.trim(); if (!t || t.startsWith(";")) continue;
    if (t.includes("FW Ver")) fw = t.split(/[,\t]/).pop().trim();
    const p = t.split(/[,\t]/).map((x) => x.trim());
    if (p.length === 1 && /^[A-Za-z][\w ]*$/.test(p[0])) { cur = p[0]; sec[cur] = sec[cur] || {}; continue; }
    if (cur && p.length >= 3 && /^\d+$/.test(p[0])) { const n = parseInt(p[2].replace("+", ""), 10); let k = p[1], i = 2; while (k in sec[cur]) k = p[1] + "#" + i++; sec[cur][k] = isNaN(n) ? p[2] : n; }
  }
  const k = sec.Ink1 || {};
  const hl = (H, L) => (typeof k[H] === "number" && typeof k[L] === "number" ? k[H] * 65536 + (k[L] & 0xffff) : undefined);
  return { fw, clean_normal: k.ClnCntN, clean_hard: k.ClnCntH, clean_soft: k.ClnCntS, wipe_count: k.WipeCnt,
    print_length: hl("LengthH", "LengthL"), print_area: hl("PtAreaH", "PtAreaL"), power_on_time: hl("PonTimH", "PonTimL") };
}
const PARAM_ROWS = [["fw", "Firmware"], ["clean_normal", "Cleanings (normal)"], ["clean_hard", "Cleanings (hard)"], ["clean_soft", "Cleanings (soft)"],
  ["wipe_count", "Wiper count"], ["print_length", "Print length counter"], ["print_area", "Print area counter"], ["power_on_time", "Power-on time counter"]];
function paramCountersCard(m) {
  const card = el("div", { class: "card", style: "margin-top:14px", hidden: true });
  const params = filesFor(m).filter((f) => f.kind !== "log")
    .sort((a, b) => String(b.param_date || "").localeCompare(String(a.param_date || "")) || String(b.modified || "").localeCompare(String(a.modified || "")));
  if (!params.length) return card;
  (async () => {
    const ids = params.slice(0, 2).map((f) => f.id);
    const { data, error } = await sb.from("machine_files").select("id,content").in("id", ids);
    if (error || !data) return;
    const byId = Object.fromEntries(data.map((r) => [r.id, parseParamText(r.content)]));
    const cur = byId[params[0].id], prev = params[1] ? byId[params[1].id] : null;
    if (!cur || PARAM_ROWS.every(([k]) => cur[k] == null)) return;
    const num = (v) => (typeof v === "number" ? v.toLocaleString("en-AU") : v ?? "—");
    const rows = PARAM_ROWS.filter(([k]) => cur[k] != null).map(([k, label]) => {
      const v = cur[k], pv = prev ? prev[k] : undefined;
      let ch = "";
      if (k === "fw") ch = pv && pv !== v ? "was " + pv : "";
      else if (typeof v === "number" && typeof pv === "number") ch = v < pv ? "reset" : v === pv ? "no change" : "+" + (v - pv).toLocaleString("en-AU");
      const extra = k === "power_on_time" && typeof v === "number" ? el("div", { class: "muted small" }, "about " + Math.round(v / 3600).toLocaleString("en-AU") + " hours") : null;
      return el("tr", {}, el("td", {}, label), el("td", { class: "n" }, num(v), extra), el("td", { class: "n muted" }, ch));
    });
    card.replaceChildren(
      el("h2", {}, "Parameter file counters"),
      el("p", { class: "muted small" }, "From the latest parameter backup on file: " + params[0].name + (params[0].param_date ? ", saved " + fmtDate(params[0].param_date) : "") +
        (prev ? ". Changes are since the previous backup" + (params[1].param_date ? " (" + fmtDate(params[1].param_date) + ")" : "") + "." : ".")),
      el("div", { class: "tscroll" }, el("table", { class: "tbl" },
        el("thead", {}, el("tr", {}, el("th", {}, "Counter"), el("th", { class: "n" }, "Value"), el("th", { class: "n" }, prev ? "Change since previous backup" : ""))),
        el("tbody", {}, ...rows))));
    card.hidden = false;
  })();
  return card;
}

// ---------- cleaning products for this machine (from the Parts Catalogue) ----------
let CAT_DATA = null;
async function loadCatData() {
  if (CAT_DATA) return CAT_DATA;
  try {
    const t = await (await fetch("/catalogue/", { credentials: "same-origin" })).text();
    const a = t.indexOf("const JVCJV="), b = t.indexOf("\n];\nconst BUY", a);
    if (a < 0 || b < 0) throw new Error("no data");
    CAT_DATA = new Function(t.slice(a, b) + "\n];\nreturn DATA;")();   // the catalogue's own item list (same origin)
  } catch (e) { CAT_DATA = []; }
  return CAT_DATA;
}
const CLEAN_RX = /\b(swabs?|cleaning|cleaner|clean stick|sticks?|wipes|bemcot|maintenance liquid|maintenance kit|washing liquid|flushing liquid|cleaning liquid)\b/i;
// Does a catalogue "fits" tag apply to this machine?
function catFitFn(m) {
  const brand = qnorm(m.brand), model = qnorm(m.model).replace(/plus$/, "");
  return (f) => {
    const raw = String(f || "");
    if (/^all /i.test(raw)) return qnorm(raw).includes(brand.slice(0, 4));
    if (/^confirm/i.test(raw)) return false;
    const base = qnorm(raw.split("/")[0].replace(/ series$/i, "")).replace(/plus$/, "");
    return base.length >= 3 && model.length >= 3 && (model.startsWith(base) || base.startsWith(model));
  };
}
// Boxes / kits of replacement wipers that fit this machine (suggested with annual and 6-month services).
function wiperBoxesFor(m, data) {
  const fit = catFitFn(m), brand = qnorm(m.brand).slice(0, 4), out = [];
  for (const f of data || []) {
    if (qnorm(f.brand).slice(0, 4) !== brand) continue;
    for (const it of f.items || []) {
      const [pn, name, ic, ex, , fits] = it;
      if (ex == null || !/wiper/i.test(name) || !/(box|kit|\d+ ?pcs)/i.test(name) || /assy|cleaner|slider|holder\b(?! )/i.test(name)) continue;
      if (!(fits || []).some(fit) || out.some((x) => x.pn === pn)) continue;
      out.push({ brand: f.brand, key: pn, pn, name, ex, fam: f.family });
    }
  }
  return out;
}
function cleaningFor(m, data) {
  const brand = qnorm(m.brand), model = qnorm(m.model).replace(/plus$/, "");
  const fitOne = (f) => {
    const raw = String(f || "");
    if (/^all /i.test(raw)) return qnorm(raw).includes(brand.slice(0, 4));
    if (/^confirm/i.test(raw)) return false;
    const base = qnorm(raw.split("/")[0]).replace(/plus$/, "");
    return base.length >= 3 && model.length >= 3 && (model.startsWith(base) || base.startsWith(model));
  };
  const out = [], seen = new Set();
  for (const f of data) {
    const famBrand = qnorm(f.brand);
    const brandOk = famBrand.slice(0, 4) === brand.slice(0, 4) || /swab/.test(famBrand);
    if (!brandOk) continue;
    for (const it of f.items || []) {
      const [pn, name, ic, ex, , fits, note] = it;
      if (!(ic === "liquid" || CLEAN_RX.test(name)) || /\b(assy|periodic|wiper)\b/i.test(name) && !/stick|swab|wiper cleaner$/i.test(name)) continue;
      if (!(fits || []).some(fitOne)) continue;
      const id = f.brand + "|" + (pn && pn !== "—" ? pn : name), dk = pn && pn !== "—" ? pn : name;
      if (seen.has(dk)) continue; seen.add(dk);
      out.push({ id, pn, name, ex, note: note || "", fam: f.family });
    }
  }
  return out;
}
function cleaningCard(m) {
  const card = el("div", { class: "card", style: "margin-top:14px", hidden: true });
  if (state.staff || !state.catAccess || !isOwnMachine(m)) return card;
  loadCatData().then((data) => {
    const list = cleaningFor(m, data);
    if (!list.length) return;
    const qty = new Map(list.filter((p) => p.ex != null).map((p) => [p.id, 0]));
    const msg = el("p", { class: "muted small", role: "status" });
    const go = el("button", { class: "btn primary", type: "button" }, "Create a quote for these");
    const sync = () => { const n = [...qty.values()].reduce((a, b) => a + b, 0); go.disabled = !n; go.textContent = n ? "Create a quote for " + n + " item" + (n > 1 ? "s" : "") : "Tick the products you need"; };
    const rows = list.map((p) => {
      const can = p.ex != null;
      const q = el("input", { class: "field", type: "number", min: 0, max: 99, value: 0, style: "width:64px", "aria-label": "Quantity of " + p.name, disabled: !can,
        oninput: () => { qty.set(p.id, Math.max(0, Math.min(99, Math.round(+q.value || 0)))); sync(); } });
      return el("tr", {},
        el("td", {}, el("b", {}, p.name), el("div", { class: "muted small" }, [p.pn && p.pn !== "—" ? p.pn : "", p.note].filter(Boolean).join(" · "))),
        el("td", { class: "n" }, can ? money2(p.ex) : el("span", { class: "muted small" }, "Ask us")),
        el("td", {}, can ? q : null));
    });
    go.addEventListener("click", () => {
      const items = [...qty].filter(([, n]) => n > 0).map(([id, n]) => ({ id, qty: n }));
      if (!items.length) return;
      try { localStorage.setItem("hd_quote_handoff", JSON.stringify({ items, note: "Cleaning products for " + machineName(m) + (m.serial ? " (SN " + m.serial + ")" : "") })); }
      catch (e) { msg.className = "msg small err"; msg.textContent = "Your browser blocked this. Open the Parts Catalogue and add the items there."; return; }
      location.href = "/catalogue/#quote";
    });
    sync();
    card.replaceChildren(
      el("div", { class: "bhead" }, el("h2", {}, "Cleaning products for this machine"), el("a", { class: "btn small", href: "/catalogue/" }, "Parts Catalogue")),
      el("p", { class: "muted small" }, "Maintenance liquids, cleaners and swabs that suit your " + machineName(m) + ". Choose quantities and create a quote; it's emailed to you straight away."),
      el("div", { class: "tscroll" }, el("table", { class: "tbl" }, el("thead", {}, el("tr", {}, el("th", {}, "Product"), el("th", { class: "n" }, "Ex GST"), el("th", {}, "Qty"))), el("tbody", {}, ...rows))),
      el("div", { class: "sq-approve", style: "margin-top:10px" }, el("b", {}, "Your order is processed once you approve the quote"),
        "Creating a quote doesn't place an order. Open the quote email and press Accept (or accept it under Estimates), and we'll then process and send your order."),
      el("div", { class: "acts", style: "display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px" }, go, msg));
    card.hidden = false;
  });
  return card;
}

// ---------- service interval (customer can change it) ----------
function ivText(n) { n = +n; return n === 12 ? "12 months (annual)" : n === 6 ? "6 months" : n === 1 ? "month" : n + " months"; }
function canSetInterval(m) { return !state.staff && !state.hideSchedule && isOwnMachine(m) && m.status === "active"; }
function intervalChip(m) {
  if (m.managed_by) return el("span", { class: "ivchip none", title: "Service for this machine is arranged by " + m.managed_by }, "Service arranged by " + m.managed_by);
  const can = canSetInterval(m);
  const txt = m.pm_interval_months ? "Service every " + ivText(m.pm_interval_months) : "No service interval set";
  const go = (e) => { e.preventDefault(); e.stopPropagation(); openIntervalWindow(m); };
  return el("span", { class: "ivchip" + (m.pm_interval_months ? "" : " none"), role: can ? "button" : null, tabindex: can ? 0 : null,
    title: can ? "Change how often this machine is serviced" : null,
    onclick: can ? go : null, onkeydown: can ? (e) => { if (e.key === "Enter" || e.key === " ") go(e); } : null },
    "⟳ " + txt, can ? el("span", { class: "ivedit" }, m.pm_interval_months ? "Change" : "Set") : null);
}
// Machine page: highlighted value + button that opens the Service interval window.
function intervalEditor(m) {
  return el("dd", {}, el("span", { class: "ivrow" },
    el("span", { class: "ivchip" + (m.pm_interval_months ? "" : " none") }, "⟳ " + (m.pm_interval_months ? "Every " + ivText(m.pm_interval_months) : "Not set")),
    el("button", { class: "btn small", type: "button", onclick: () => openIntervalWindow(m) }, m.pm_interval_months ? "Change interval" : "Set interval")));
}
function closeIntervalWindow() { document.body.classList.remove("sq-lock"); $("#ivLayer")?.remove(); }
function openIntervalWindow(m) {
  closeIntervalWindow();
  const cur = m.pm_interval_months || "";
  const inp = el("input", { class: "field", type: "number", min: 1, max: 120, step: 1, value: cur, inputmode: "numeric", "aria-label": "Service interval in months", style: "width:96px" });
  const msg = el("p", { class: "muted small", role: "status" });
  const save = el("button", { class: "btn primary", type: "submit" }, "Save interval");
  const presets = el("div", { class: "ivpresets" });
  const preview = () => {
    const n = parseInt(inp.value, 10);
    presets.querySelectorAll("button").forEach((b) => b.classList.toggle("on", +b.dataset.n === n));
    if (!n || n < 1 || n > 120) { msg.className = "msg small err"; msg.textContent = inp.value ? "Enter 1 to 120 months." : "Enter how many months between services."; save.disabled = true; return; }
    save.disabled = n === +cur; msg.className = "muted small";
    const due = addMonths(m.pm_last_done || new Date().toISOString().slice(0, 10), n);
    msg.textContent = n === +cur ? "This is the current interval." : "Next service would be due " + fmtDate(due) + (m.pm_last_done ? " (" + n + " months after the last service on " + fmtDate(m.pm_last_done) + ")." : " (" + n + " months from today).");
  };
  presets.append(...[3, 6, 12, 18, 24].map((n) => el("button", { class: "btn small", type: "button", "data-n": n, onclick: () => { inp.value = n; preview(); } }, n === 12 ? "12 mo (annual)" : n + " mo")));
  inp.addEventListener("input", preview);
  const form = el("form", { class: "iv-win", role: "dialog", "aria-modal": "true", "aria-labelledby": "ivTitle", onsubmit: async (e) => {
    e.preventDefault();
    const n = parseInt(inp.value, 10); save.disabled = true; msg.className = "muted small"; msg.textContent = "Saving…";
    const { data, error } = await sb.rpc("portal_set_interval", { p_machine: m.id, p_months: n });
    if (error) { msg.className = "msg small err"; msg.textContent = error.message; save.disabled = false; return; }
    Object.assign(m, data); const x = state.machines.find((y) => y.id === m.id); if (x && x !== m) Object.assign(x, data);
    closeIntervalWindow();
    if (location.hash.startsWith("#machine/")) state.flash = "Service interval for " + machineName(m) + " changed to every " + ivText(n) + ". Next service due " + fmtDate(data.pm_next_due) + ".";
    route();
  } },
    el("div", { class: "sq-headrow" }, el("h2", { id: "ivTitle" }, "Service interval"),
      el("button", { class: "btn small", type: "button", "aria-label": "Close", onclick: closeIntervalWindow }, "Close")),
    el("p", { class: "small" }, el("b", {}, machineName(m)), m.serial ? " · SN " + m.serial : ""),
    el("dl", { class: "kv" },
      el("dt", {}, "Current interval"), el("dd", {}, m.pm_interval_months ? "Every " + ivText(m.pm_interval_months) : "Not set"),
      el("dt", {}, "Last service"), el("dd", {}, m.pm_last_done ? fmtDate(m.pm_last_done) : "—"),
      el("dt", {}, "Next service due"), el("dd", {}, m.pm_next_due ? fmtDate(m.pm_next_due) : "—")),
    el("div", { class: "ivbox" },
      el("div", { class: "ivrow" }, el("span", {}, "Service every"), inp, el("span", {}, "months")),
      presets, msg),
    el("p", { class: "muted small" }, "Choose any interval that suits how hard the machine works. The next due date is worked out from the last service."),
    el("div", { class: "acts" }, save, el("button", { class: "btn", type: "button", onclick: closeIntervalWindow }, "Cancel")));
  const layer = el("div", { id: "ivLayer", class: "iv-layer", onclick: (e) => { if (e.target === layer) closeIntervalWindow(); } }, form);
  document.body.append(layer); document.body.classList.add("sq-lock");
  document.addEventListener("keydown", function esc(e) { if (e.key === "Escape") { closeIntervalWindow(); document.removeEventListener("keydown", esc); } });
  preview(); setTimeout(() => inp.focus(), 30);
}

// ---------- parameter & log files ----------
function filesFor(m) { return (state.files || []).filter((f) => f.machine_id === m.id); }
function fmtSize(n) { return !n ? "" : n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(0) + " KB" : (n / 1048576).toFixed(1) + " MB"; }
async function downloadFile(f, btn) {
  btn.disabled = true; const was = btn.textContent; btn.textContent = "Preparing…";
  try {
    const { data, error } = await sb.from("machine_files").select("content").eq("id", f.id).single();
    if (error || !data) throw error || new Error("missing");
    const url = URL.createObjectURL(new Blob([data.content || ""], { type: "text/csv" }));
    const a = el("a", { href: url, download: f.name || "parameters.csv" }); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    btn.textContent = was;
  } catch (e) { btn.textContent = "Download failed"; }
  btn.disabled = false;
}
function filesCard(m) {
  const files = filesFor(m);
  const group = (kind, title) => {
    const fs = files.filter((f) => (kind === "log" ? f.kind === "log" : f.kind !== "log"));
    if (!fs.length) return null;
    return el("div", {}, el("h3", { class: "fhead" }, title),
      el("ul", { class: "files" }, ...fs.map((f) => {
        const b = el("button", { class: "btn small", onclick: () => downloadFile(f, b) }, "Download");
        return el("li", {},
          el("span", { class: "fname" }, el("b", {}, fmtDate(f.param_date || f.modified)), " ", el("span", { class: "muted small" }, [f.fw && "FW " + f.fw, fmtSize(f.size)].filter(Boolean).join(" · ")),
            el("br"), el("span", { class: "muted small" }, f.name)),
          b);
      })));
  };
  return el("div", { class: "card", style: "margin-top:14px" }, el("h2", {}, "Parameter & log files"),
    files.length ? el("div", { class: "stack" }, group("parameter", "Parameter backups"), group("log", "Logs"))
      : el("p", { class: "muted small" }, "No parameter or log files saved for this machine yet. We save a copy at each service."));
}

// ---------- invoices & estimates ----------
const INV_LABEL = { paid: "Paid", unpaid: "Unpaid", partial: "Part paid", overdue: "Overdue", disputed: "Disputed" };
const INV_CLS = { paid: "ok", unpaid: "soon", partial: "soon", overdue: "over", disputed: "over" };
const EST_LABEL = { sent: "Sent", viewed: "Viewed", replied: "Replied", accepted: "Accepted", invoiced: "Invoiced", declined: "Declined" };
const EST_CLS = { sent: "soon", viewed: "soon", replied: "soon", accepted: "ok", invoiced: "ok", declined: "over" };
function clientName(id) { return state.clients.find((c) => c.id === id)?.name || ""; }
function billingTable(rows, kind) {
  const isInv = kind === "inv", portal = cfg.freshbooksPortal || "https://my.freshbooks.com/";
  const multi = state.staff || state.clients.length > 1;
  return el("table", { class: "billing" },
    el("thead", {}, el("tr", {}, el("th", {}, "Date"), el("th", {}, isInv ? "Invoice" : "Estimate"), multi ? el("th", {}, "Customer") : null, el("th", {}, "Reference"), el("th", {}, "Status"), el("th", {}, ""))),
    el("tbody", {}, ...rows.map((r) => {
      const st = r.status, open = isInv ? st !== "paid" : ["sent", "viewed", "replied"].includes(st);
      return el("tr", {},
        el("td", { "data-l": "Date" }, fmtDate(r.issued)),
        el("td", { "data-l": isInv ? "Invoice" : "Estimate" }, el("b", {}, r.number)),
        multi ? el("td", { "data-l": "Customer" }, clientName(r.client_id)) : null,
        el("td", { "data-l": "Reference" }, r.reference || "—"),
        el("td", { "data-l": "Status" }, el("span", { class: "pill " + ((isInv ? INV_CLS : EST_CLS)[st] || "") }, (isInv ? INV_LABEL : EST_LABEL)[st] || st)),
        el("td", { class: "act" }, el("a", { class: "btn small" + (open && isInv ? " primary" : ""), href: portal, target: "_blank", rel: "noopener" },
          isInv ? (open ? "Pay now" : "View") : (open ? "Review & accept" : "View"))));
    })));
}
async function vendorInvoiceRows() {
  const ids = (state.supervisors || []).map((x) => x.id);
  const { data, error } = await allRows(() => sb.from(SR()).select("id,client_id,machine_id,number,issued,status,kind,po,total_ex,total_inc,lines").in("supervisor_id", ids).order("issued", { ascending: false }).order("id"));
  if (error) throw error;
  const head = ["Date", "Invoice", "Customer", "Machine", "Serial", "PO / reference", "Type", "Status", "Reported issue", "Parts", "Ex GST", "Inc GST"];
  return [head, (data || []).map((r) => { const m = state.machines.find((x) => x.id === r.machine_id); const lab = (r.lines || []).find((l) => /labou?r|day rate|hourly/i.test(l.code || ""));
    return [r.issued || "", r.number, state.clients.find((c) => c.id === r.client_id)?.name || "", m ? machineName(m) : "", m?.serial || "", r.po || "", KIND_NAMES[r.kind] || r.kind || "", r.status || "",
      (String((lab && lab.desc) || "").match(/reported issue:\s*([^\n]+)/i) || [])[1] || "", (r.lines || []).filter(isPart).map((l) => (Number(l.qty) || 1) + " x " + l.code).join("; "),
      (Number(r.total_ex) || 0).toFixed(2), (Number(r.total_inc) || 0).toFixed(2)]; })];
}
/* Vendor / supervisor logins: their own invoices from us (billed to the vendor), newest first. */
function vendorInvoicesCard() {
  const name = supName();
  const card = el("div", { class: "card vinv" }, el("div", { class: "bhead" }, el("h2", {}, "Recent invoices to " + name), el("a", { class: "btn small", href: "#reports" }, "All in Reports")),
    el("p", { class: "muted small" }, "Loading…"));
  (async () => {
    if (!state.vendorInv) {
      const ids = (state.supervisors || []).map((x) => x.id);
      const { data, error } = await sb.from(SR()).select("id,client_id,machine_id,number,issued,status,kind,po,total_ex,total_inc,lines")
        .in("supervisor_id", ids).order("issued", { ascending: false }).limit(15);
      if (error) { card.lastChild.replaceWith(el("p", { class: "msg err" }, "Couldn't load invoices.")); return; }
      state.vendorInv = data || [];
    }
    const rows = state.vendorInv;
    const total = rows.reduce((a, r) => a + (Number(r.total_ex) || 0), 0);
    const mOfId = (id) => state.machines.find((m) => m.id === id);
    const custOf = (id) => state.clients.find((c) => c.id === id)?.name || "Not matched to a customer";
    card.lastChild.replaceWith(rows.length ? el("div", { class: "tscroll" }, el("table", { class: "tbl rtbl" },
      el("thead", {}, el("tr", {}, ...["Date", "Invoice", "Customer", "Machine", "PO / reference", "Status", ...(state.hidePrices ? [] : ["Ex GST"]), ""].map((h) => el("th", { class: h === "Ex GST" ? "num" : null }, h)))),
      el("tbody", {}, ...rows.map((r) => { const m = mOfId(r.machine_id); const lab = (r.lines || []).find((l) => /labou?r|day rate|hourly/i.test(l.code || ""));
        return el("tr", { class: "rrow", tabindex: 0, title: lab ? String(lab.desc || "").split("\n").slice(0, 4).join(" · ") : "", onclick: () => { rep.f.q = r.number; rep.f.tab = "jobs"; location.hash = "#reports"; } },
          el("td", { "data-l": "Date" }, fmtDate(r.issued)), el("td", { class: "mono", "data-l": "Invoice" }, r.number), el("td", { "data-l": "Customer" }, custOf(r.client_id)),
          el("td", { "data-l": "Machine" }, m ? machineName(m) + (m.serial ? " · SN " + m.serial : "") : "—"), el("td", { "data-l": "PO" }, r.po || "—"),
          el("td", { "data-l": "Status" }, el("span", { class: "pill " + (r.status === "paid" ? "ok" : "soon") }, r.status || "")),
          state.hidePrices ? null : el("td", { class: "num", "data-l": "Ex GST" }, money(r.total_ex)), el("td", { class: "act" }, pdfBtn(r.id, r.number))); }))),
      el("p", { class: "muted small" }, rows.length + " most recent" + (state.hidePrices ? "" : " · " + money(total) + " ex GST") + ". PDF downloads the invoice from FreshBooks. Click a row to open it in Reports with its full job notes and parts."))
      : el("p", { class: "muted small" }, "No invoices to " + name + " yet."));
  })();
  return card;
}
/* Warranty parts returns: faulty parts claimed under warranty that go back to the maker, and where each one is up to. */
const WR_STATUS = { due: ["Due for return", "soon"], sent: ["Sent", "none"], received: ["Received by maker", "ok"], not_required: ["Not required", "ok"], cancelled: ["Claim cancelled", "none"] };
const wrOverdue = (r) => r.status === "due" && r.due_by && r.due_by < localIso();
function warrantyReturnsCard() {
  const body = el("div", {}, el("p", { class: "muted small" }, "Loading…"));
  const note = el("span", { class: "saved" });
  const card = el("div", { class: "card wret" }, el("div", { class: "bhead" }, el("h2", {}, "Warranty parts returns"), note), body);
  const f = (state.wrF = state.wrF || { show: "open" });
  const load = async () => {
    const { data, error } = await sb.from("warranty_returns").select("*").order("claimed_at", { ascending: false }).order("id");
    if (error) { body.replaceChildren(el("p", { class: "msg err" }, "Couldn't load warranty returns.")); return; }
    state.wrRows = data || []; draw();
  };
  const rowsFor = () => (state.wrRows || []).filter((r) => f.show === "all" || ["due", "sent"].includes(r.status));
  const exportRows = () => [["Claimed", "Ticket", "Warranty PO", "Maker", "Customer", "Machine", "Serial", "Part", "Description", "Qty", "Due by", "Status", "Sent on", "Carrier", "Tracking", "Note", "Updated"],
    ...rowsFor().map((r) => [String(r.claimed_at || "").slice(0, 10), r.ticket_num || "", r.po_number || "", r.vendor || "", r.customer || "", r.model || "", r.serial || "", r.part_code || "", r.part_desc || "", r.qty,
      r.due_by || "", (wrOverdue(r) ? "Overdue · " : "") + (WR_STATUS[r.status] || [r.status])[0], r.sent_on || "", r.carrier || "", r.tracking || "", r.note || "", String(r.updated_at || "").slice(0, 10)])];
  const vendorBtn = (r, st, label) => el("button", { class: "btn small" + (st === "received" ? " primary" : ""), type: "button", onclick: async (e) => {
    e.currentTarget.disabled = true;
    const { data, error } = await sb.rpc("vendor_return_update", { p_id: r.id, p_status: st, p_note: null });
    if (error || !data?.ok) { flash(note, "Not saved", false); e.currentTarget.disabled = false; return; }
    flash(note, r.part_code + ": " + WR_STATUS[st][0].toLowerCase(), true); load(); } }, label);
  const staffEdit = (r, cell) => {
    const stSel = el("select", { class: "field" }, ...Object.entries(WR_STATUS).map(([k, [l]]) => el("option", { value: k, selected: r.status === k }, l)));
    const due = el("input", { class: "field", type: "date", value: r.due_by || "" }), sent = el("input", { class: "field", type: "date", value: r.sent_on || "" });
    const car = el("input", { class: "field", value: r.carrier || "", placeholder: "Carrier, e.g. StarTrack" }), trk = el("input", { class: "field", value: r.tracking || "", placeholder: "Tracking / con note" });
    const nt = el("input", { class: "field", value: r.note || "", placeholder: "Note" });
    stSel.onchange = () => { if (stSel.value === "sent" && !sent.value) sent.value = localIso(); };
    cell.replaceChildren(el("div", { class: "stack", style: "gap:6px;min-width:220px" },
      el("label", { class: "small" }, "Status ", stSel), el("label", { class: "small" }, "Due by ", due), el("label", { class: "small" }, "Sent on ", sent), car, trk, nt,
      el("span", { style: "display:flex;gap:6px" },
        el("button", { class: "btn small primary", type: "button", onclick: async () => {
          const { error } = await sb.from("warranty_returns").update({ status: stSel.value, due_by: due.value || null, sent_on: sent.value || null, carrier: car.value.trim() || null,
            tracking: trk.value.trim() || null, note: nt.value.trim() || null, updated_at: new Date().toISOString(), updated_by: state.user?.email || null }).eq("id", r.id);
          if (error) return flash(note, "Not saved", false); flash(note, "Saved", true); load(); } }, "Save"),
        el("button", { class: "btn small ghost", type: "button", onclick: draw }, "Cancel"))));
  };
  const draw = () => {
    const all = state.wrRows || [], rows = rowsFor();
    const n = (fn) => all.filter(fn).length;
    const stats = el("div", { class: "stats" }, ...[[n((r) => r.status === "due"), "Due for return"], [n(wrOverdue), "Overdue"], [n((r) => r.status === "sent"), "Sent, awaiting receipt"],
      [n((r) => r.status === "received"), "Received by maker"]].map(([v, l]) => el("div", { class: "stat" }, el("div", { class: "n" }, v), el("div", { class: "l" }, l))));
    const tabs = el("div", { class: "rtabs" }, ...[["open", "Open returns"], ["all", "All"]].map(([k, l]) =>
      el("button", { type: "button", class: "chipbtn", "aria-selected": String(f.show === k), onclick: () => { f.show = k; draw(); } }, l)), dlMenu("Warranty parts returns", exportRows));
    const table = rows.length ? el("div", { class: "tscroll" }, el("table", { class: "tbl rtbl" },
      el("thead", {}, el("tr", {}, ...["Claimed", "Ticket / PO", "Customer & machine", "Part", "Qty", "Due by", "Status", "Shipping", ""].map((h) => el("th", { class: h === "Qty" ? "num" : null }, h)))),
      el("tbody", {}, ...rows.map((r) => {
        const [lb, cl] = WR_STATUS[r.status] || [r.status, "none"], od = wrOverdue(r);
        const act = el("td", { class: "act" });
        if (state.staff) act.append(el("button", { class: "btn small", type: "button", onclick: () => staffEdit(r, act) }, "Update"));
        else if (r.status === "due" || r.status === "sent") act.append(el("span", { style: "display:inline-flex;gap:6px;flex-wrap:wrap" }, vendorBtn(r, "received", "Mark received"), vendorBtn(r, "not_required", "Not required")));
        else if (r.status === "received" || r.status === "not_required") act.append(vendorBtn(r, "sent", "Undo"));
        return el("tr", {},
          el("td", { "data-l": "Claimed" }, fmtDate(String(r.claimed_at || "").slice(0, 10))),
          el("td", { "data-l": "Ticket / PO" }, r.ticket_num || "—", r.po_number ? el("div", { class: "muted small mono" }, r.po_number) : null),
          el("td", { "data-l": "Customer" }, r.customer || "—", el("div", { class: "muted small" }, [r.model, r.serial && "SN " + r.serial].filter(Boolean).join(" · "))),
          el("td", { "data-l": "Part" }, el("span", { class: "mono" }, r.part_code || ""), el("div", { class: "muted small" }, r.part_desc || "")),
          el("td", { class: "num", "data-l": "Qty" }, r.qty),
          el("td", { "data-l": "Due by" }, r.due_by ? fmtDate(r.due_by) : "—"),
          el("td", { "data-l": "Status" }, el("span", { class: "pill " + (od ? "over" : cl) }, od ? "Overdue" : lb), r.note ? el("div", { class: "muted small" }, r.note) : null),
          el("td", { "data-l": "Shipping" }, [r.sent_on && "Sent " + fmtDate(r.sent_on), r.carrier, r.tracking].filter(Boolean).join(" · ") || "—"),
          act); }))))
      : el("p", { class: "muted small" }, f.show === "open" ? "No warranty parts waiting to go back." : "No warranty claims with parts yet.");
    body.replaceChildren(stats, tabs, table,
      el("p", { class: "muted small" }, state.staff
        ? "Every part claimed on a warranty PO is listed here, due back 30 days after the claim. Update a row when it's sent (carrier and tracking) or when the maker says it isn't needed."
        : "Faulty parts from warranty claims on your machines, and where each return is up to. Mark a part received when it arrives, or not required if you don't need it back."));
  };
  if (state.wrRows) draw(); else load();   // the dashboard redraws on every search keystroke: load once
  return card;
}
function renderBilling() {
  const box = $("#billing"); if (!box) return;
  const inv = (state.invoices || []).slice(0, 12), est = (state.estimates || []).slice(0, 12);
  const owing = (state.invoices || []).filter((r) => r.status !== "paid").length;
  const parts = [];
  if (isSupervisor() && !state.staff) parts.push(vendorInvoicesCard());   // vendor / supervisor: invoices billed to them
  if (state.warReturns && (state.staff || isSupervisor())) parts.push(warrantyReturnsCard());   // faulty parts due back to the maker
  if (state.logReview && isSupervisor() && !state.staff) parts.push(el("div", { class: "card" },
    el("div", { class: "bhead" }, el("h2", {}, "Log Analysis"), el("a", { class: "btn small primary", href: "/logreview/" }, "Open Log Analysis")),
    el("p", { class: "muted small" }, "Daily maintenance compliance, possible service visits and parameter changes, read from the log and parameter files saved at each visit, for the machines in your dashboard. You can also analyse a log or parameter file yourself; nothing you analyse is saved.")));
  if (!isVendorOnly()) parts.push(
    el("div", { class: "card" },
      el("div", { class: "bhead" }, el("h2", {}, "Recent invoices"), owing ? el("span", { class: "pill over" }, owing + " outstanding") : null),
      inv.length ? billingTable(inv, "inv") : el("p", { class: "muted small" }, "No invoices yet."),
      el("p", { class: "muted small" }, "Pay now and View open your FreshBooks client area. Sign in there with this email address to see the full invoice and pay by card.")),
    el("div", { class: "card" },
      el("h2", {}, "Estimates"),
      est.length ? billingTable(est, "est") : el("p", { class: "muted small" }, "No estimates have been sent to you yet.")));
  box.replaceChildren(...parts);
}

/* The customer's own name or tag for a machine ("Printer 2", "HD-0042"). Customers and fleet supervisors can edit it;
   the service desk picks the change up on its next sync. */
function custRefCell(m) {
  const dd = el("dd", {});
  const canEdit = !state.staff && !isVendorOnly();
  const show = () => dd.replaceChildren(
    m.cust_ref ? el("span", {}, m.cust_ref) : el("span", { class: "muted" }, canEdit ? "None yet" : "—"),
    canEdit ? el("button", { class: "btn ghost small", type: "button", style: "margin-left:8px", title: "Give this machine your own name or asset tag", onclick: edit }, m.cust_ref ? "Edit" : "Add") : "");
  const edit = () => {
    const inp = el("input", { class: "field", maxlength: "60", value: m.cust_ref || "", placeholder: "e.g. Printer 2, HD-0042", "aria-label": "Your reference for this machine", style: "max-width:240px" });
    const msg = el("span", { class: "small", role: "status" });
    const save = el("button", { class: "btn primary small", type: "submit" }, "Save");
    const f = el("form", { style: "display:flex;gap:6px;flex-wrap:wrap;align-items:center", onsubmit: async (e) => {
      e.preventDefault(); save.disabled = true; msg.textContent = "";
      const { data, error } = await sb.rpc("portal_set_cust_ref", { p_machine: m.id, p_ref: inp.value });
      save.disabled = false;
      if (error) { msg.className = "small msg err"; msg.textContent = error.message; return; }
      m.cust_ref = data || null; const sm = state.machines.find((x) => x.id === m.id); if (sm) sm.cust_ref = m.cust_ref;
      show(); dd.append(el("span", { class: "small muted", style: "margin-left:8px" }, "Saved"));
    } }, inp, save, el("button", { class: "btn ghost small", type: "button", onclick: show }, "Cancel"), msg);
    dd.replaceChildren(f); inp.focus(); inp.select();
  };
  show();
  return dd;
}

async function renderMachine(id) {
  const m = state.machines.find((x) => x.id === id);
  const v = $("#view-machine");
  if (!m) { v.replaceChildren(el("div", { class: "card empty" }, "Machine not found.")); return; }
  const s = pmStatus(m);
  const client = state.clients.find((c) => c.id === m.client_id);
  const relKb = el("div", { class: "stack" }, el("p", { class: "muted small" }, "Loading…"));
  const relRes = el("ul", { class: "links" }, el("li", { class: "muted small" }, "Loading…"));

  const flashMsg = state.flash; state.flash = "";
  v.replaceChildren(
    el("button", { class: "btn back", onclick: () => (location.hash = "#machines") }, "← All machines"),
    flashMsg ? el("p", { class: "msg ok", role: "status" }, flashMsg) : "",
    el("div", { class: "detail" },
      el("div", { class: "card" },
        el("h1", {}, machineName(m)),
        s.label ? el("p", {}, el("span", { class: "pill " + s.cls }, s.label)) : null,
        el("dl", { class: "kv" },
          el("dt", {}, "Customer"), el("dd", {}, client?.name || "—"),
          el("dt", {}, "Serial"), el("dd", {}, m.serial || "—"),
          el("dt", {}, "Your reference"), custRefCell(m),
          el("dt", {}, "Type"), el("dd", {}, [m.category, m.sub_category].filter(Boolean).join(" · ") || "—"),
          m.ink_set && el("dt", {}, "Ink set"), m.ink_set && el("dd", {}, m.ink_set),
          el("dt", {}, "Location"), el("dd", {}, m.location || m.site || "—"),
          !state.hideSchedule && el("dt", {}, "Last service"), !state.hideSchedule && lastServiceCell(m),
          !state.hideSchedule && el("dt", {}, "Next service due"), !state.hideSchedule && el("dd", {}, fmtDate(m.pm_next_due)),
          (m.pm_interval_months || canSetInterval(m)) && el("dt", {}, "Service interval"),
          (m.pm_interval_months || canSetInterval(m)) && (canSetInterval(m) ? intervalEditor(m) : el("dd", {}, el("span", { class: "ivchip" }, "Every " + ivText(m.pm_interval_months)))),
          m.warranty_end && el("dt", {}, "Warranty until"), m.warranty_end && el("dd", {}, fmtDate(m.warranty_end)),
          m.added_via === "portal" && el("dt", {}, "Added"), m.added_via === "portal" && el("dd", {}, m.desk_seen === false ? "By you, waiting for us to check" : "By you, checked by Highway Digital")
        ),
        el("p", { style: "display:flex;gap:8px;flex-wrap:wrap" }, el("a", { class: "btn primary", href: state.staff ? cfg.bookingUrl : "#book/" + encodeURIComponent(m.id), target: state.staff ? "_blank" : null, rel: state.staff ? "noopener" : null }, "Book a service"), el("a", { class: "btn", href: mailtoFor(m) }, "Email us about this machine")),
        !state.staff && isOwnMachine(m) && kitFor(m) ? el("div", { class: "prepay mprepay" },
          el("div", {}, el("b", { class: "pp-tag" }, "Prepay and Save " + PREPAY_PCT + "%"), " ", el("span", { class: "pp-limited" }, "Limited time only"),
            el("p", {}, "Pay for this machine's service in advance, booked at least 3 months ahead, and save " + PREPAY_PCT + "% on the labour and PM parts.")),
          el("span", { class: "qbtns" },
            el("button", { class: "btn small primary", type: "button", onclick: () => openPrepay("annual", m.id) }, "Prepay annual service"),
            kitFor(m).six_fee != null ? el("button", { class: "btn small", type: "button", onclick: () => openPrepay("six", m.id) }, "Prepay 6-month service") : null)) : null
      ),
      el("div", { class: "card" }, el("h2", {}, "Manuals, drivers & software"), relRes)
    ),
    paramCountersCard(m),
    cleaningCard(m),
    machineHistoryCard(m),
    filesCard(m),
    el("div", { id: "mExtras" }),
    ...(state.intranet ? [el("div", { class: "card", style: "margin-top:14px" }, el("h2", {}, "Intranet Knowledge for this machine"), relKb)] : [])
  );

  machineExtras(m, $("#mExtras"));
  try {
    const [kb, res] = await Promise.all([state.intranet ? loadKb() : Promise.resolve([]), loadResources()]);
    const arts = kbForMachine(kb, m);
    relKb.replaceChildren(...(arts.length ? arts.map(kbItem) : [el("p", { class: "muted small" }, "No articles for this model yet.")]));
    const links = resourcesForMachine(res, m);
    relRes.replaceChildren(...(links.length
      ? links.map((r) => el("li", {}, el("span", { class: "kind" }, r.kind), el("a", { href: r.url, target: "_blank", rel: "noopener" }, r.title)))
      : [el("li", { class: "muted small" }, "Links for this model are coming soon.")]));
  } catch (e) { relKb.replaceChildren(el("p", { class: "msg err" }, "Couldn't load articles.")); }
}

/* Machine page: open and recent service desk tickets for this machine, and its FreshBooks invoices.
   What each login sees is limited by the database (customers: theirs; vendors: billed to them; staff: all). */
const T_STATUS = { new: ["New", "soon"], scheduled: ["Scheduled", "soon"], "in-progress": ["In progress", "soon"], waiting: ["Waiting on parts", "soon"], hold: ["On hold", "soon"], quote: ["Quote", "soon"], completed: ["Completed", "ok"], invoiced: ["Invoiced", "ok"], closed: ["Closed", "none"] };
/* Open an invoice in FreshBooks: staff go straight to it; customers and vendors to their FreshBooks client area. */
function fbInvLink(x) {
  const fid = String(x.id || "").replace(/^fbinv-/, "");
  const owing = !["paid", "draft"].includes(String(x.status || ""));
  const href = state.staff && /^\d+$/.test(fid) ? "https://my.freshbooks.com/#/invoice/" + fid : (cfg.freshbooksPortal || "https://my.freshbooks.com/");
  return el("a", { class: "btn small" + (owing && !state.staff ? " primary" : ""), href, target: "_blank", rel: "noopener",
    title: state.staff ? "Open this invoice in FreshBooks" : "Opens your FreshBooks client area: sign in with this email address to see the full invoice" + (owing ? " and pay by card" : "") },
    owing && !state.staff ? "Pay now" : "View");
}
// Last service: the latest of the recorded service date, the last visit, and the latest service invoice for this machine.
function lastServiceCell(m) {
  const best = [m.pm_last_done, m.last_visit].filter(Boolean).sort().pop() || "";
  const dd = el("dd", {}, best ? fmtDate(best) : "Not recorded yet");
  (async () => {
    const { data } = await sb.from(SR()).select("number,issued,kind,lines").eq("machine_id", m.id).neq("status", "draft").order("issued", { ascending: false }).limit(15);
    const svc = (data || []).find((x) => x.kind === "service" || (x.lines || []).some((l) => /labou?r|hourly|day rate|service/i.test(String(l.code || ""))));
    if (svc && svc.issued && String(svc.issued).slice(0, 10) >= best)
      dd.replaceChildren(fmtDate(String(svc.issued).slice(0, 10)), el("span", { class: "muted small" }, " · invoice " + svc.number));
  })().catch(() => {});
  return dd;
}
// ---------- portal activity (staff dashboard) ----------
let lastView = "";
function logView(page) {
  if (!state.user || state.staff || page === lastView) return;
  lastView = page;
  sb.rpc("portal_log_view", { p_page: page }).then(() => {}, () => {});
}
// Pages outside this app (Parts Catalogue, Knowledge Base, Vector Converter...): log the click before the browser leaves.
document.addEventListener("click", async (e) => {
  const a = e.target.closest && e.target.closest("a[href]");
  if (!a || !state.user || state.staff) return;
  const mm = (a.getAttribute("href") || "").match(/^\/(kb|catalogue|vector|flute|warehousing|radio|weather|logreview)(\/|$)/);
  if (!mm) return;
  try {
    const { data } = await sb.auth.getSession(); const tok = data.session?.access_token; if (!tok) return;
    fetch(cfg.supabaseUrl + "/rest/v1/rpc/portal_log_view", { method: "POST", keepalive: true,
      headers: { apikey: cfg.supabaseAnonKey, authorization: "Bearer " + tok, "content-type": "application/json" }, body: JSON.stringify({ p_page: mm[1] }) }).catch(() => {});
  } catch (x) {}
}, true);
const TAB_NAMES = { machines: "My machines", machine: "Machine page", book: "Book / log a job", contact: "Contact & booking", reports: "Reports", "add-machine": "Add a machine",
  quote: "Service quote", prepay: "Prepay and Save", catalogue: "Parts Catalogue", kb: "Knowledge Base", vector: "Vector Converter", flute: "Flute", radio: "Radio", weather: "Weather", logreview: "Log Analysis", tickets: "Tickets" };
function portalActivityCard() {
  const box = el("div", { class: "stack" }, el("p", { class: "muted small" }, "Loading…"));
  const sel = el("select", { class: "field pa-days", "aria-label": "Period" }, ...[[7, "Last 7 days"], [30, "Last 30 days"], [90, "Last 90 days"], [365, "Last 12 months"]].map(([v, l]) => el("option", { value: v, selected: v === 30 }, l)));
  const load = async () => {
    box.replaceChildren(el("p", { class: "muted small" }, "Loading…"));
    const { data: d, error } = await sb.rpc("staff_portal_activity", { p_days: +sel.value });
    if (error || !d) { box.replaceChildren(el("p", { class: "msg err" }, "Couldn't load portal activity.")); return; }
    const stat = (n, l, sub) => el("div", { class: "stat" }, el("div", { class: "n" }, n), el("div", { class: "l" }, l), sub ? el("div", { class: "muted small" }, sub) : null);
    const when = (t) => t ? new Date(t).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—";
    box.replaceChildren(
      el("div", { class: "stats" },
        stat(d.attempt_people, "Tried to sign in", d.attempts + " link/code requests" + (d.attempt_unknown ? " · " + d.attempt_unknown + " unknown email" + (d.attempt_unknown > 1 ? "s" : "") : "")),
        stat(d.signin_people, "Signed in", d.signins + " successful sign-ins"),
        stat(d.accounts_signed_in_ever + " / " + d.accounts_total, "Accounts ever signed in", "all time")),
      (d.tabs || []).length ? el("div", {}, el("h3", {}, "Tabs visited"),
        el("div", { class: "pa-tabs" }, ...d.tabs.map((t) => el("span", { class: "pill none" }, (TAB_NAMES[t.page] || t.page) + " · " + t.views + " (" + t.people + " " + (t.people === 1 ? "person" : "people") + ")"))))
        : el("p", { class: "muted small" }, "No tab visits recorded yet in this period."),
      (d.people || []).length ? el("div", { class: "tscroll" }, el("table", { class: "tbl" },
        el("thead", {}, el("tr", {}, ...["Customer", "Login", "Attempts", "Sign-ins", "Last activity", "Tabs"].map((h) => el("th", {}, h)))),
        el("tbody", {}, ...d.people.map((p) => el("tr", {},
          el("td", {}, p.company || (p.known ? "—" : el("span", { class: "pill soon" }, "Not a portal login"))),
          el("td", { class: "small" }, p.email),
          el("td", { class: "n" }, p.attempts), el("td", { class: "n" }, p.signins),
          el("td", { class: "small" }, when(p.last)),
          el("td", { class: "small" }, (p.tabs || []).map((t) => TAB_NAMES[t] || t).join(", ") || "—")))))) : el("p", { class: "muted small" }, "No customer activity in this period."),
      el("p", { class: "muted small" }, "Staff logins are left out. Sign-in attempts and tab visits are recorded from " + (d.tracking_since ? new Date(d.tracking_since).toLocaleDateString("en-AU") : "now") + "; earlier sign-ins show each account's most recent one only."));
  };
  sel.addEventListener("change", load); load();
  return el("details", { class: "card pa-card", open: true }, el("summary", {}, el("b", {}, "Portal activity"), " ", sel), box);
}
function machineHistoryCard(m) {
  const tBox = el("div", { class: "stack" }, el("p", { class: "muted small" }, "Loading…"));
  const iBox = el("div", {}, el("p", { class: "muted small" }, "Loading…"));
  (async () => {
    const [t, r] = await Promise.all([
      sb.from("tickets").select("num,type,subtype,status,summary,created,sched_date,sched_time").eq("machine_id", m.id).eq("sample", false).order("num", { ascending: false }).limit(25),
      sb.from(SR()).select("id,number,issued,status,kind,po,total_ex,lines").eq("machine_id", m.id).neq("status", "draft").order("issued", { ascending: false }).limit(25)]);
    if (t.error) tBox.replaceChildren(el("p", { class: "msg err" }, "Couldn't load tickets."));
    else {
      const done = (x) => ["completed", "invoiced"].includes(x.status);
      const list = [...t.data.filter((x) => !done(x)), ...t.data.filter(done).slice(0, 8)];
      tBox.replaceChildren(...(list.length ? list.map((x) => { const [lb, cl] = T_STATUS[x.status] || [x.status, "none"];
        return el("div", { class: "bkitem" + (done(x) ? "" : " open") },
          el("b", {}, "Job " + x.num + " · " + fmtDate(x.created)),
          el("div", { class: "muted small" }, String(x.summary || "").replace(/^[^/]*\/\s*/, "")),
          el("span", { class: "pill " + cl }, lb + (x.sched_date && !done(x) ? " · booked " + fmtDate(x.sched_date) + (x.sched_time ? " " + String(x.sched_time).slice(0, 5) : "") : ""))); })
        : [el("p", { class: "muted small" }, "No service desk tickets for this machine.")]));
    }
    if (r.error) iBox.replaceChildren(el("p", { class: "msg err" }, "Couldn't load invoices."));
    else iBox.replaceChildren(r.data.length ? el("div", { class: "tscroll" }, el("table", { class: "tbl rtbl" },
      el("thead", {}, el("tr", {}, ...["Date", "Invoice", "Work", "Status", ...(state.hidePrices ? [] : ["Ex GST"]), ""].map((h) => el("th", { class: h === "Ex GST" ? "num" : null }, h)))),
      el("tbody", {}, ...r.data.map((x) => { const lab = (x.lines || []).find((l) => /labou?r|day rate|hourly/i.test(l.code || ""));
        const ld = String((lab && lab.desc) || "");
        const issue = (ld.match(/reported issue:\s*([^\n]+)/i) || [])[1] || ld.split("\n").map((s) => s.trim()).filter((s) => s && !/^(date|model|job|serial|end user|install|work outstanding)/i.test(s))[0] || "";
        const work = [issue.replace(/^work performed:\s*/i, "").slice(0, 140), x.po && "PO " + x.po.replace(/^po\s*/i, "")].filter(Boolean).join(" · ") || ({ service: "Service", install: "Installation", parts: "Parts" }[x.kind] || "");
        const parts = (x.lines || []).filter(isPart).map((l) => (Number(l.qty) || 1) + "× " + l.code).slice(0, 4).join(", ");
        return el("tr", {}, el("td", { "data-l": "Date" }, fmtDate(x.issued)), el("td", { class: "mono", "data-l": "Invoice" }, x.number),
          el("td", { "data-l": "Work" }, work || "—", parts ? el("div", { class: "muted small" }, parts) : null),
          el("td", { "data-l": "Status" }, el("span", { class: "pill " + (x.status === "paid" ? "ok" : "soon") }, x.status || "")),
          state.hidePrices ? null : el("td", { class: "num", "data-l": "Ex GST" }, money(x.total_ex)),
          el("td", { class: "act" }, state.staff ? fbInvLink(x) : el("span", { style: "display:inline-flex;gap:6px" }, pdfBtn(x.id, x.number), isVendorOnly() ? null : fbInvLink(x)))); }))))
      : el("p", { class: "muted small" }, "No FreshBooks invoices matched to this machine yet."));
  })();
  return el("div", { class: "card", style: "margin-top:14px" },
    el("h2", {}, "Tickets"), tBox,
    el("h2", { style: "margin-top:16px" }, "FreshBooks invoices"), iBox,
    el("p", { class: "muted small" }, (state.staff ? "" : "View and Pay now open your FreshBooks client area; sign in there with this email address to see the full invoice. ") +
      "Invoices are matched to a machine by its serial number or model on the invoice; some older invoices only show under the customer."));
}
function mailtoFor(m) {
  const subj = `Service request: ${machineName(m)}${m.serial ? " SN " + m.serial : ""}`;
  const body = `Machine: ${machineName(m)}\nSerial: ${m.serial || ""}\nLocation: ${m.location || ""}\n\nIssue:\n`;
  return `mailto:${cfg.contactEmail}?subject=${encodeURIComponent(subj)}&body=${encodeURIComponent(body)}`;
}

function kbItem(a) {
  return el("details", { class: "kb" },
    el("summary", {}, a.fault),
    el("div", { class: "meta" }, [a.brand, (a.models || []).join(", ")].filter(Boolean).join(" · ")),
    el("p", {}, a.resolution),
    (a.parts || []).length ? el("div", { class: "parts" }, "Parts: " + a.parts.map((p) => `${p.desc} (${p.code})`).join("; ")) : null
  );
}

/* ---------- Tickets (intranet account only): every service desk ticket, as synced from the desk. Read-only. ---------- */
let tkCache = null, tkAt = 0;
async function loadTickets(force) {
  if (tkCache && !force && Date.now() - tkAt < 60e3) return tkCache;
  const [t, p] = await Promise.all([
    sb.from("tickets").select("num,client_id,customer_name,machine_id,type,subtype,status,summary,model,created,sched_date,sched_time,sched_hours,sample,updated_at").eq("sample", false).order("num", { ascending: false }).limit(5000),
    sb.from("ticket_private").select("num,data").limit(5000)]);
  if (t.error) throw new Error(t.error.message);
  const priv = new Map(((p && p.data) || []).map((x) => [x.num, x.data || {}]));
  tkCache = (t.data || []).map((x) => Object.assign(x, { d: priv.get(x.num) || {} }));
  tkAt = Date.now();
  return tkCache;
}
const TK_SUB = { pm: "PM service", installation: "Installation", repair: "Repair", software: "Software", "it-hardware": "I.T hardware" };
const tkType = (t) => (t.type === "incident" ? "Incident" : "Request") + (t.subtype ? " · " + (TK_SUB[t.subtype] || t.subtype) : "");
const tkOpen = (t) => !["completed", "invoiced"].includes(t.status);
const tkMoney = (n) => "$" + (Number(n) || 0).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
async function renderTickets(openNum) {
  const box = $("#tkList");
  if (!tkCache) box.replaceChildren(el("p", { class: "muted" }, "Loading tickets…"));
  let all;
  try { all = await loadTickets(); } catch (e) { box.replaceChildren(el("p", { class: "msg err" }, "Couldn't load tickets: " + e.message)); return; }
  const bar = document.querySelector("#view-tickets .tkbar"), head = document.querySelector("#view-tickets .head");
  if (openNum) { const t = all.find((x) => String(x.num) === String(openNum).replace(/\D/g, "")); if (t) { bar.hidden = true; head.hidden = true; renderTicket(t); return; } }
  bar.hidden = false; head.hidden = false;
  const q = norm($("#tkSearch").value), st = $("#tkStatus").value, ty = $("#tkType").value, so = $("#tkSort").value;
  const mById = new Map(state.machines.map((m) => [m.id, m]));
  let list = all.filter((t) => (st === "all" || (st === "open" ? tkOpen(t) : t.status === st)) && (!ty || t.type === ty));
  if (q) list = list.filter((t) => { const m = mById.get(t.machine_id) || {}; return norm(["HSD-" + t.num, t.num, t.customer_name, t.summary, t.model, m.serial, m.brand, t.d.description, t.d.errorCode, t.d.notes].join(" ")).includes(q); });
  const ts = (t) => Date.parse(t.created || 0) || 0;
  const cmp = { created: (a, b) => ts(b) - ts(a) || b.num - a.num, old: (a, b) => ts(a) - ts(b) || a.num - b.num, num: (a, b) => b.num - a.num,
    sched: (a, b) => (a.sched_date ? Date.parse(a.sched_date + "T" + (a.sched_time || "00:00")) : 9e15) - (b.sched_date ? Date.parse(b.sched_date + "T" + (b.sched_time || "00:00")) : 9e15) }[so];
  list.sort(cmp);
  $("#tkCount").textContent = list.length + " ticket" + (list.length === 1 ? "" : "s");
  box.replaceChildren(list.length ? el("div", { class: "card", style: "padding:0" }, el("div", { class: "tscroll" }, el("table", { class: "tbl rtbl tktbl" },
    el("thead", {}, el("tr", {}, ...["Ticket", "Logged", "Customer", "Job", "Type", "Booked", "Status"].map((h) => el("th", {}, h)))),
    el("tbody", {}, ...list.slice(0, 400).map((t) => { const [lab, cls] = T_STATUS[t.status] || [t.status, "none"]; const m = mById.get(t.machine_id);
      return el("tr", { class: "tkrow", tabindex: 0, onclick: () => (location.hash = "#tickets/" + t.num), onkeydown: (e) => { if (e.key === "Enter") location.hash = "#tickets/" + t.num; } },
        el("td", { class: "mono", "data-l": "Ticket" }, "HSD-" + t.num),
        el("td", { "data-l": "Logged" }, fmtDate(t.created)),
        el("td", { "data-l": "Customer" }, t.customer_name || "—"),
        el("td", { "data-l": "Job" }, String(t.summary || "").replace(/^[^/]*\/\s*/, "") || "—", m && m.serial ? el("div", { class: "muted small mono" }, "SN " + m.serial) : null),
        el("td", { "data-l": "Type" }, tkType(t)),
        el("td", { "data-l": "Booked" }, t.sched_date ? fmtDate(t.sched_date) + (t.sched_time ? " " + t.sched_time : "") : "—"),
        el("td", { "data-l": "Status" }, el("span", { class: "pill " + cls }, lab))); }))))) : el("div", { class: "card empty" }, q ? "No tickets match that search." : "No tickets here."),
    list.length > 400 ? el("p", { class: "muted small" }, "Showing the first 400. Search or filter to narrow it down.") : "");
}
function renderTicket(t) {
  const d = t.d || {}, m = state.machines.find((x) => x.id === t.machine_id), [lab, cls] = T_STATUS[t.status] || [t.status, "none"];
  const lines = (d.lines || []).filter((l) => l.code || l.desc);
  const tot = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.unit) || 0), 0);
  const kv = (k, v) => (v ? [el("dt", {}, k), el("dd", {}, v)] : []);
  const c = d.contactInfo || {};
  const od = d.odFolder && (d.odFolder.url || d.odFolder.shareUrl);
  $("#tkList").replaceChildren(
    el("button", { class: "btn back", onclick: () => (location.hash = "#tickets") }, "← All tickets"),
    el("div", { class: "detail" },
      el("div", { class: "card" },
        el("h1", {}, "HSD-" + t.num),
        el("p", {}, el("span", { class: "pill " + cls }, lab), " ", el("span", { class: "muted small" }, tkType(t))),
        el("h2", { style: "margin-top:4px" }, t.summary || ""),
        el("dl", { class: "kv" },
          ...kv("Customer", t.customer_name), ...kv("Bill to", d.billTo && d.billTo !== "Customer" ? d.billTo : ""),
          ...kv("Machine", m ? [m.brand, m.model].filter(Boolean).join(" ") + (m.serial ? " · SN " + m.serial : "") : [d.brand, t.model].filter(Boolean).join(" ")),
          ...kv("PO / reference", d.customerPo), ...kv("Logged", fmtDate(t.created) + (d.channel ? " · " + d.channel : "")),
          ...kv("Booked", t.sched_date ? fmtDate(t.sched_date) + (t.sched_time ? " at " + t.sched_time : "") + (t.sched_hours ? " · " + t.sched_hours + " h" : "") : ""),
          ...kv("Contact", [c.contact, c.phone, c.email].filter(Boolean).join(" · ")), ...kv("Error code", d.errorCode),
          ...kv("Site", d.dist && d.dist.addr)),
        el("p", { style: "display:flex;gap:8px;flex-wrap:wrap" },
          m ? el("a", { class: "btn", href: "#machine/" + encodeURIComponent(m.id) }, "Machine record") : null,
          od ? el("a", { class: "btn", href: od, target: "_blank", rel: "noopener" }, "OneDrive folder ↗") : null,
          d.calLink ? el("a", { class: "btn", href: d.calLink, target: "_blank", rel: "noopener" }, "Outlook booking ↗") : null)),
      el("div", { class: "card" },
        el("h2", {}, "Details"), el("p", { style: "white-space:pre-wrap" }, d.description || "No details."),
        el("h2", {}, "Work notes"), el("p", { style: "white-space:pre-wrap" }, d.notes || "No work notes yet."))),
    el("div", { class: "card", style: "margin-top:14px" }, el("h2", {}, (["completed", "invoiced"].includes(t.status) ? "Invoice" : "Estimate") + " lines"),
      lines.length ? el("div", { class: "tscroll" }, el("table", { class: "tbl sub" },
        el("thead", {}, el("tr", {}, el("th", {}, "Item"), el("th", {}, "Description"), el("th", { class: "num" }, "Qty"), el("th", { class: "num" }, "Rate"), el("th", { class: "num" }, "Amount"))),
        el("tbody", {}, ...lines.map((l) => el("tr", {}, el("td", { class: "mono" }, l.code || ""), el("td", {}, l.desc || ""), el("td", { class: "num" }, String(l.qty ?? "")), el("td", { class: "num" }, tkMoney(l.unit)), el("td", { class: "num" }, tkMoney((Number(l.qty) || 0) * (Number(l.unit) || 0)))))),
        el("tfoot", {}, el("tr", {}, el("td", { colspan: 4 }, "Total ex GST"), el("td", { class: "num" }, tkMoney(tot))))))
        : el("p", { class: "muted small" }, "No lines yet."),
      (d.fbDrafts || []).length ? el("p", { class: "muted small" }, "FreshBooks: " + d.fbDrafts.map((x) => x.kind + " " + (x.number || x.id)).join(", ")) : ""),
    el("p", { class: "muted small", style: "margin-top:10px" }, "Read-only copy from the service desk, updated each time the desk syncs. Make changes in the Highway Service Desk."));
  window.scrollTo(0, 0);
}

async function renderKb() {
  const box = $("#kbList");
  if (!state.kb) box.replaceChildren(el("p", { class: "muted" }, "Loading…"));
  try {
    const kb = await loadKb();
    const q = norm($("#kbSearch").value);
    const brands = new Set(state.machines.map((m) => norm(m.brand)));
    const list = kb
      .filter((a) => !q || [a.fault, a.resolution, a.brand, a.family, ...(a.models || []), ...(a.keywords || [])].some((v) => norm(v).includes(q)))
      .sort((x, y) => (brands.has(norm(y.brand)) - brands.has(norm(x.brand))));
    box.replaceChildren(...(list.length ? list.map(kbItem) : [el("div", { class: "empty" }, q ? "No articles match that search." : "No articles published yet.")]));
  } catch (e) { box.replaceChildren(el("p", { class: "msg err" }, "Couldn't load articles.")); }
}

async function renderCustomers() {
  const body = $("#custRows");
  if (!state.staff) { body.replaceChildren(); return; }
  if (!renderCustomers.tabs) {
    renderCustomers.tabs = true;
    const showTab = (k) => {
      document.querySelectorAll("#custTabs [data-ctab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.ctab === k)));
      $("#custPanel").hidden = k !== "list"; $("#supAdmin").hidden = k !== "vendors"; $("#custSearch").hidden = k !== "list";
      if (k === "vendors" && !renderCustomers.sup) { renderCustomers.sup = true; renderSupervisorsAdmin($("#supAdmin")); }
      try { sessionStorage.setItem("hd-ctab", k); } catch (_) {}
    };
    document.querySelectorAll("#custTabs [data-ctab]").forEach((b) => { b.onclick = () => showTab(b.dataset.ctab); });
    let k0 = "list"; try { k0 = sessionStorage.getItem("hd-ctab") || "list"; } catch (_) {}
    showTab(k0 === "vendors" ? "vendors" : "list");
  }
  if (!state.access) {
    body.replaceChildren(el("tr", {}, el("td", { colspan: "11", class: "muted" }, "Loading…")));
    const [{ data, error }, vx] = await Promise.all([sb.from("portal_access").select("client_id,email"), sb.rpc("vector_export_counts")]);
    state.vexp = (vx && vx.data) || {};
    if (error) { body.replaceChildren(el("tr", {}, el("td", { colspan: "11", class: "msg err" }, "Couldn't load customers."))); return; }
    state.access = data;
  }
  const q = norm($("#custSearch").value);
  const mcount = {}, acount = {};
  for (const m of state.machines) if (m.client_id) mcount[m.client_id] = (mcount[m.client_id] || 0) + 1;
  for (const a of state.access) acount[a.client_id] = (acount[a.client_id] || 0) + 1;
  const list = state.clients.filter((c) => !q || norm(c.name).includes(q));
  const rows = [];
  for (const c of list) {
    const tick = (field, label) => {
      const note = el("span", { class: "saved" });
      const box = el("input", { type: "checkbox", "aria-label": label + " for " + c.name });
      box.checked = !!c[field];
      box.addEventListener("change", async () => {
        box.disabled = true; note.textContent = "";
        const { error } = await sb.from("clients").update({ [field]: box.checked }).eq("id", c.id);
        box.disabled = false;
        if (error) { box.checked = !box.checked; note.className = "saved msg err"; note.textContent = "Not saved"; return; }
        c[field] = box.checked; note.className = "saved"; note.textContent = "Saved";
        setTimeout(() => (note.textContent = ""), 2000);
      });
      return el("td", {}, el("label", {}, box, note));
    };
    const open = state.openClient === c.id;
    const btn = el("button", { class: "btn ghost small manage", type: "button", "aria-expanded": open ? "true" : "false",
      onclick: () => { state.openClient = open ? null : c.id; renderCustomers(); } }, open ? "Close" : "Manage");
    rows.push(el("tr", { class: open ? "openrow" : null },
      el("td", {}, el("div", { class: "cname" }, el("span", {}, c.name), btn)),
      el("td", {}, mcount[c.id] || 0),
      el("td", {}, acount[c.id] || 0),
      tick("kb_access", "Knowledge Base"),
      tick("vector_access", "Vector Converter"),
      tick("flute_access", "Flute Practice"),
      tick("apps_only", "Apps only"),
      tick("reports_access", "Reports"),
      tick("radio_access", "Radio"),
      el("td", { class: "num", title: vexpTitle(c.id) }, String(((state.vexp || {})[c.id] || {}).n || 0)),
      el("td", {}, catPicker(c, "clients", c.name))));
    if (open) {
      const cell = el("td", { colspan: "11", class: "panelcell" }, el("p", { class: "muted small" }, "Loading…"));
      rows.push(el("tr", { class: "panelrow" }, cell));
      renderManage(c, cell);
    }
  }
  body.replaceChildren(...rows);
}

function vexpTitle(id) {
  const v = (state.vexp || {})[id]; if (!v) return "No Vector Converter exports yet";
  const kinds = Object.entries(v.kinds || {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => n + " " + k.replace(/^studio-/, "").toUpperCase()).join(", ");
  return v.n + " export" + (v.n === 1 ? "" : "s") + (kinds ? ": " + kinds : "") + (v.last ? ". Last on " + new Date(v.last).toLocaleDateString("en-AU") : "");
}
// ---------- staff: Parts Catalogue access by brand group ----------
const CAT_GROUPS = ["Mimaki", "Mutoh", "Brother", "Epilog", "Others"];
const CAT_HINT = { Epilog: "includes laser accessories", Others: "Kyocera, PC sales, network gear" };
function catPicker(row, table, label, onSaved) {
  const note = el("span", { class: "saved" });
  const boxes = CAT_GROUPS.map((g) => {
    const b = el("input", { type: "checkbox", "aria-label": g + " catalogue for " + label });
    b.checked = (row.catalogue_brands || []).includes(g);
    b.addEventListener("change", async () => {
      const want = CAT_GROUPS.filter((x, i) => boxes[i].checked);
      boxes.forEach((x) => (x.disabled = true)); note.textContent = "";
      const { data, error } = await sb.from(table).update({ catalogue_brands: want }).eq("id", row.id).select("catalogue_access,catalogue_brands").single();
      boxes.forEach((x) => (x.disabled = false));
      if (error) { b.checked = !b.checked; note.className = "saved msg err"; note.textContent = "Not saved"; return; }
      row.catalogue_brands = data.catalogue_brands; row.catalogue_access = data.catalogue_access;
      note.className = "saved"; note.textContent = "Saved"; setTimeout(() => (note.textContent = ""), 2000);
      if (onSaved) onSaved(row);
    });
    return b;
  });
  return el("div", { class: "catpick" }, ...CAT_GROUPS.map((g, i) => el("label", { title: CAT_HINT[g] || g }, boxes[i], el("span", {}, g))), note);
}

// ---------- staff: manage a customer's logins and machines ----------
const BRANDS = ["Mimaki", "Mutoh", "Roland", "Epilog", "Brother", "Kyocera", "Other"];
const MFIELDS = [
  ["brand", "Brand", "text"], ["model", "Model", "text"], ["serial", "Serial number", "text"],
  ["category", "Category", "text"], ["sub_category", "Sub-category", "text"], ["site", "Site", "text"],
  ["location", "Location / address", "text"], ["status", "Status", "status"],
  ["pm_interval_months", "Service every (months)", "number"], ["pm_last_done", "Last service", "date"],
  ["pm_next_due", "Next service due", "date"], ["install_date", "Install date", "date"], ["warranty_end", "Warranty ends", "date"],
  ["supervisor_id", "Vendor supervisor", "supervisor"]
];
const localIso = (d = new Date()) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
function addMonths(iso, n) {
  const d = new Date(iso + "T00:00:00"); if (isNaN(d) || !n) return null;
  d.setMonth(d.getMonth() + Number(n));
  return localIso(d);
}
function flash(node, text, ok = true) {
  node.className = ok ? "saved" : "saved msg err"; node.textContent = text;
  if (ok) setTimeout(() => { if (node.textContent === text) node.textContent = ""; }, 2500);
}
async function refreshAfterEdit() {
  const [m, a] = await Promise.all([
    sb.from("machines").select("*").eq("status", "active").order("brand").order("model"),
    sb.from("portal_access").select("client_id,email")
  ]);
  if (!m.error) state.machines = m.data;
  if (!a.error) state.access = a.data;
  const sel = $("#cfMachine"); if (sel) delete sel.dataset.ready;
}

async function renderManage(c, cell) {
  const [la, lm] = await Promise.all([
    sb.from("portal_access").select("email,full_name,role,created_at").eq("client_id", c.id).order("email"),
    sb.from("machines").select("*").eq("client_id", c.id).order("status").order("brand").order("model")
  ]);
  if (la.error || lm.error) { cell.replaceChildren(el("p", { class: "msg err" }, "Couldn't load this customer.")); return; }
  const note = el("span", { class: "saved" });
  // Flute Practice: which of these logins may invite/remove flute players (off unless ticked here).
  const emails = la.data.map((u) => String(u.email || "").toLowerCase());
  const fa = emails.length ? await sb.from("flute_admins").select("email,can_invite").in("email", emails) : { data: [] };
  const fluteInv = new Map((fa.data || []).map((r) => [r.email, !!r.can_invite]));
  const fluteTick = (u) => {
    const em = String(u.email || "").toLowerCase();
    const box = el("input", { type: "checkbox", "aria-label": "Can invite Flute Practice players: " + em });
    box.checked = !!fluteInv.get(em);
    box.addEventListener("change", async () => {
      box.disabled = true;
      const { error } = fluteInv.has(em)
        ? await sb.from("flute_admins").update({ can_invite: box.checked }).eq("email", em)
        : await sb.from("flute_admins").insert({ email: em, can_invite: box.checked });
      box.disabled = false;
      if (error) { box.checked = !box.checked; return flash(note, "Flute invite setting not saved", false); }
      fluteInv.set(em, box.checked);
      flash(note, box.checked ? "Can now invite flute players" : "Flute invites turned off");
    });
    return el("td", {}, el("label", { title: "Lets this login invite and remove Flute Practice players" }, box));
  };

  // customer name
  const nameIn = el("input", { class: "field", value: c.name, "aria-label": "Customer name" });
  const nameForm = el("form", { class: "inline", onsubmit: async (e) => {
    e.preventDefault(); const v = nameIn.value.trim(); if (!v || v === c.name) return;
    const { error } = await sb.from("clients").update({ name: v }).eq("id", c.id);
    if (error) return flash(note, "Name not saved", false);
    c.name = v; state.clients.sort((x, y) => x.name.localeCompare(y.name)); flash(note, "Name saved");
  } }, el("label", { class: "lbl" }, "Customer name"), nameIn, el("button", { class: "btn", type: "submit" }, "Save name"),
     el("span", { class: "muted small" }, "ID " + c.id));

  // logins
  const loginRows = la.data.map((u) => {
    const rm = el("button", { class: "btn ghost small", type: "button", onclick: async () => {
      if (rm.dataset.sure !== "1") { rm.dataset.sure = "1"; rm.textContent = "Confirm remove"; rm.classList.add("danger"); return; }
      const { error } = await sb.from("portal_access").delete().eq("client_id", c.id).eq("email", u.email);
      if (error) return flash(note, "Login not removed", false);
      await refreshAfterEdit(); renderCustomers();
    } }, "Remove");
    return el("tr", {}, el("td", {}, u.email), el("td", {}, u.full_name || ""), el("td", {}, u.role === "subcontractor" ? "Sub-contractor" : "Customer"), fluteTick(u), el("td", {}, rm));
  });
  const em = el("input", { class: "field", type: "email", required: true, placeholder: "email@company.com.au", "aria-label": "Login email" });
  const fn = el("input", { class: "field", placeholder: "Name (optional)", "aria-label": "Login name" });
  const rl = el("select", { class: "field", "aria-label": "Login type" }, el("option", { value: "customer" }, "Customer"), el("option", { value: "subcontractor" }, "Sub-contractor"));
  const loginForm = el("form", { class: "inline", onsubmit: async (e) => {
    e.preventDefault();
    const email = em.value.trim().toLowerCase(); if (!email) return;
    const { error } = await sb.from("portal_access").insert({ email, client_id: c.id, full_name: fn.value.trim() || null, role: rl.value });
    if (error) return flash(note, error.code === "23505" ? "That email already has a login for this customer" : "Login not added: check the email address", false);
    await refreshAfterEdit(); renderCustomers();
  } }, em, fn, rl, el("button", { class: "btn primary", type: "submit" }, "Add login"));

  // machines
  const mForm = el("div", { class: "mform", hidden: true });
  const openMachineForm = (m) => {
    const ins = {};
    const grid = el("div", { class: "fgrid" }, ...MFIELDS.map(([k, label, type]) => {
      let input;
      if (type === "status") input = el("select", { class: "field" }, el("option", { value: "active" }, "Active"), el("option", { value: "inactive" }, "Inactive"));
      else if (type === "supervisor") input = el("select", { class: "field" }, el("option", { value: "" }, "None"), ...(state.supervisors || []).map((x) => el("option", { value: x.id }, x.name)));
      else input = el("input", { class: "field", type, min: type === "number" ? "1" : null, max: type === "number" ? "60" : null, list: k === "brand" ? "brandList" : null });
      input.value = m?.[k] ?? (k === "status" ? "active" : "");
      if (k === "model" || k === "brand") input.required = true;
      ins[k] = input;
      return el("label", { class: "f" }, el("span", {}, label), input);
    }));
    const save = el("button", { class: "btn primary", type: "submit" }, m ? "Save machine" : "Add machine");
    const cancel = el("button", { class: "btn ghost", type: "button", onclick: () => { mForm.hidden = true; mForm.replaceChildren(); } }, "Cancel");
    const f = el("form", { onsubmit: async (e) => {
      e.preventDefault();
      const row = { client_id: c.id };
      for (const [k, , type] of MFIELDS) { const v = ins[k].value.trim(); row[k] = v === "" ? null : type === "number" || type === "supervisor" ? Number(v) : v; }
      if (!row.pm_next_due && row.pm_last_done && row.pm_interval_months) row.pm_next_due = addMonths(row.pm_last_done, row.pm_interval_months);
      save.disabled = true;
      const { error } = m ? await sb.from("machines").update(row).eq("id", m.id) : await sb.from("machines").insert(row);
      save.disabled = false;
      if (error) return flash(note, "Machine not saved", false);
      await refreshAfterEdit(); renderCustomers();
    } }, el("h3", {}, m ? "Edit " + machineName(m) : "New machine"), grid,
       el("p", { class: "muted small" }, "Leave 'Next service due' empty to work it out from the last service and the interval."),
       el("div", { class: "acts" }, save, cancel));
    mForm.replaceChildren(f); mForm.hidden = false; ins.brand.focus();
  };
  const mRows = lm.data.map((m) => {
    const pm = pmStatus(m);
    return el("tr", { class: m.status === "active" ? null : "dim" },
      el("td", {}, machineName(m)), el("td", {}, m.serial || ""), el("td", {}, [m.site, m.location].filter(Boolean).join(" · ")),
      el("td", {}, m.status === "active" ? el("span", { class: "pill " + pm.cls }, m.pm_next_due ? pm.label + " · " + m.pm_next_due : pm.label) : "Inactive"),
      el("td", {}, el("button", { class: "btn ghost small", type: "button", onclick: () => openMachineForm(m) }, "Edit")));
  });

  cell.replaceChildren(el("div", { class: "manage" },
    el("datalist", { id: "brandList" }, ...BRANDS.map((b) => el("option", { value: b }))),
    nameForm, note,
    el("h3", {}, "Portal logins (" + la.data.length + ")"),
    el("p", { class: "muted small" }, "Adding a login sends nothing. The person signs in at portal.highwaydigital.com.au with this email when you tell them to."),
    la.data.length ? el("table", { class: "tbl sub" }, el("thead", {}, el("tr", {}, el("th", {}, "Email"), el("th", {}, "Name"), el("th", {}, "Type"), el("th", { title: "Can invite and remove Flute Practice players" }, "Flute invites"), el("th", {}))), el("tbody", {}, ...loginRows)) : el("p", { class: "muted small" }, "No logins yet."),
    loginForm,
    el("h3", {}, "Machines (" + lm.data.length + ")"),
    lm.data.length ? el("table", { class: "tbl sub" }, el("thead", {}, el("tr", {}, el("th", {}, "Machine"), el("th", {}, "Serial"), el("th", {}, "Site"), el("th", {}, "Service"), el("th", {}))), el("tbody", {}, ...mRows)) : el("p", { class: "muted small" }, "No machines yet."),
    el("p", {}, el("button", { class: "btn", type: "button", onclick: () => openMachineForm(null) }, "+ Add machine")),
    mForm));
}

$("#addCustForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("#newCustName").value.trim(); if (!name) return;
  const msg = $("#addCustMsg");
  const { data, error } = await sb.from("clients").insert({ name }).select("id,name,kb_access,vector_access,flute_access,apps_only,reports_access,radio_access,catalogue_access,catalogue_brands").single();
  if (error) return flash(msg, "Customer not added", false);
  state.clients.push(data); state.clients.sort((x, y) => x.name.localeCompare(y.name));
  $("#newCustName").value = ""; $("#custSearch").value = name; state.openClient = data.id;
  flash(msg, "Added"); renderCustomers();
});

function renderContact() {
  const bl = $("#bookingLink");
  if (state.staff) { bl.href = cfg.bookingUrl; bl.target = "_blank"; }
  else { bl.href = "#book"; bl.removeAttribute("target"); }
  const sel = $("#cfMachine");
  if (!sel.dataset.ready) {
    for (const m of state.machines) sel.append(el("option", { value: m.id }, machineName(m) + (m.serial ? " · SN " + m.serial : "") + (m.site ? " · " + m.site : "")));
    sel.hidden = !state.machines.length;
    sel.dataset.ready = "1";
  }
  if (!$("#cfEmail").value && state.user) $("#cfEmail").value = state.user.email || "";
  if (!$("#cfCompany").value && state.clients.length === 1) $("#cfCompany").value = state.clients[0].name;
}

$("#cfMachine").addEventListener("change", (e) => {
  const m = state.machines.find((x) => String(x.id) === e.target.value);
  if (!m) return;
  $("#cfModel").value = machineName(m);
  $("#cfSerial").value = m.serial || "";
  const c = state.clients.find((x) => x.id === m.client_id);
  if (c) $("#cfCompany").value = c.name;
});

$("#contactForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = (id) => $("#" + id).value.trim();
  const subj = "Service enquiry" + (v("cfModel") ? ": " + v("cfModel") : "") + (v("cfSerial") ? " SN " + v("cfSerial") : "");
  const body = [
    ["Company", v("cfCompany")], ["Contact name", v("cfName")], ["Phone", v("cfPhone")], ["Email", v("cfEmail")],
    ["Equipment model", v("cfModel")], ["Serial number", v("cfSerial")], ["Fault", v("cfFault")], ["Address", v("cfAddress")]
  ].filter(([, x]) => x).map(([k, x]) => k + ": " + x).join("\n") + "\n\n" + v("cfMessage") + "\n\n(Sent from the Highway Service Desk)";
  location.href = `mailto:${cfg.contactEmail}?subject=${encodeURIComponent(subj)}&body=${encodeURIComponent(body)}`;
});


// ---------- book a service: pick a real free time; the service desk turns it into a job ----------
const KIND_HOURS = { service: 4.5, install: 4.5, fault: 2 };
const KIND_LABEL = { service: "Scheduled service", install: "Installation", fault: "Fault or repair" };
const PERTH = "Australia/Perth";
const fmtWhen = (iso, o) => new Date(iso).toLocaleString("en-AU", { timeZone: PERTH, ...o });
const dayKey = (iso) => fmtWhen(iso, { year: "numeric", month: "2-digit", day: "2-digit" });
const timeLbl = (iso) => fmtWhen(iso, { hour: "numeric", minute: "2-digit" }).replace(" ", "").toLowerCase();
const bk = { slot: null, ready: false, moving: null, earliest: null };
const perthDate = (iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: PERTH });   // YYYY-MM-DD
/* Scheduled services need 5 business days' notice (parts): the database works out the first day that's allowed. */
async function earliestService() {
  const today = perthDate(new Date().toISOString());
  if (bk.earliest && bk.earliest.today === today) return bk.earliest.date;
  const { data, error } = await sb.rpc("earliest_service_date");
  if (error || !data) return null;
  bk.earliest = { today, date: String(data).slice(0, 10) };
  return bk.earliest.date;
}

async function renderBook(machineId) {
  const sel = $("#bkMachine");
  if (state.staff) {
    $("#bookForm").replaceChildren(el("p", {}, "Bookings are made by customer logins. Use the service desk to book jobs, or ",
      el("a", { href: cfg.bookingUrl, target: "_blank", rel: "noopener" }, "the website booking page"), "."));
  }
  if (!bk.ready && !state.staff) {
    sel.replaceChildren(...state.machines.map((m) => el("option", { value: m.id }, machineName(m) + (m.serial ? " · SN " + m.serial : "") + (m.site ? " · " + m.site : ""))));
    for (const r of document.querySelectorAll('input[name="bkKind"]')) r.addEventListener("change", loadSlots);
    sel.addEventListener("change", () => {});
    bk.ready = true;
  }
  if (!state.staff) {
    if (machineId && state.machines.some((m) => m.id === machineId)) sel.value = machineId;
    prefillContact($("#bkName"), $("#bkPhone"));
    if (!state.machines.length) { $("#bkMsg").className = "msg err"; $("#bkMsg").textContent = "There are no machines on your account yet, so online booking isn't available. Please call 1300 880 815."; }
    loadSlots();
  }
  loadBookings();
}
const bkKind = () => bk.moving ? bk.moving.kind : (document.querySelector('input[name="bkKind"]:checked') || {}).value || "service";
/* "Consumables order" needs no visit: no time to pick, the customer just describes the items. */
function bkModeUI() {
  const cons = !bk.moving && bkKind() === "consumables";
  $("#bkTimeHd").hidden = cons; $("#bkSlots").hidden = cons; if (cons) $("#bkPicked").hidden = true;
  const svc = !bk.moving && bkKind() === "service" && canQuote();
  const tip = $("#bkConsTip");
  if (tip) {
    tip.hidden = !(cons || svc);
    if (svc) tip.replaceChildren(el("b", {}, "Want a fixed price first?"),
      el("span", {}, "Get an instant quote for an ", el("a", { href: "#quote/annual" }, "annual service"), " or a ", el("a", { href: "#quote/six" }, "6-month service"),
        ", emailed to you straight away with the labour and PM parts for your machines. Accept the quote online, then come back here to book a time. Or just pick a time below and we'll quote when we're there."));
    if (cons) tip.replaceChildren(el("b", {}, "Get a price online first"),
      state.catAccess
        ? el("span", {}, "Browse the ", el("a", { href: "/catalogue/" }, "Parts Catalogue"), " and use the Quote function to get an estimate emailed to you straight away. Or list what you need below and we'll send you a quote.")
        : el("span", {}, "The Parts Catalogue shows prices and part numbers online. Ask us to turn it on for your account, or list what you need below and we'll send you a quote."));
  }
  $("#bkDescLbl").textContent = cons ? "What items do you need? (parts, cleaning kits, wipers, blades, part numbers if you have them, and quantities)"
    : "What's happening? (error codes, symptoms, anything we should bring)";
  $("#bkDesc").placeholder = "";
  $("#bkSubmit").textContent = cons ? "Send order request" : "Book this time";
  if (cons) $("#bkSubmit").disabled = false;
  return cons;
}
/* Free times: every weekday, any half-hour start from 8:00am to 1:00pm that doesn't clash with a job or calendar entry, up to 12 months ahead. */
const BK_FIRST = 8 * 60, BK_LAST = 13 * 60, BK_STEP = 30;
const bkYmd = (d) => d.toISOString().slice(0, 10);
const bkAddD = (k, n) => { const d = new Date(k + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return bkYmd(d); };
const bkIso = (k, m) => new Date(`${k}T${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}:00+08:00`).toISOString();
const bkDow = (k) => new Date(k + "T00:00:00Z").getUTCDay();   // 0 Sun … 6 Sat
async function loadSlots() {
  if (bkModeUI()) return;
  const box = $("#bkSlots");
  bk.slot = null; bk.day = null; $("#bkSubmit").disabled = true; $("#bkPicked").hidden = true;
  box.replaceChildren(el("p", { class: "muted small" }, "Loading available times…"));
  const minStart = Date.now() + 12 * 3600e3;
  let firstDay = perthDate(new Date(minStart).toISOString()), notice = null;
  if (bkKind() === "service") {
    const first = await earliestService();
    if (first) {
      if (first > firstDay) firstDay = first;
      notice = el("p", { class: "muted small bknote" }, "Scheduled services need at least 5 business days' notice so we can have parts on hand. The first day you can book is ",
        el("b", {}, new Date(first + "T12:00:00+08:00").toLocaleDateString("en-AU", { timeZone: PERTH, weekday: "long", day: "numeric", month: "long" })), ".");
    }
  }
  const today = perthDate(new Date().toISOString());
  let lastDay = bkAddD(today, 365);
  const [meta, busyQ] = await Promise.all([
    sb.from("portal_busy_meta").select("v").eq("k", "cover_to").maybeSingle(),
    sb.from("portal_busy").select("busy_start,busy_end,booking_id").gt("busy_end", new Date().toISOString()).order("busy_start").limit(5000)
  ]);
  if (busyQ.error) { box.replaceChildren(el("p", { class: "msg err" }, "Couldn't load available times. Please try again shortly.")); return; }
  const cover = meta.data && meta.data.v;
  if (cover && cover < lastDay) lastDay = cover;
  if (!cover || lastDay < firstDay) {
    box.replaceChildren(...[notice, el("p", { class: "muted" }, "No online times are available right now. Please call ", el("a", { href: "tel:1300880815" }, "1300 880 815"),
      " or email ", el("a", { href: "mailto:" + cfg.contactEmail }, cfg.contactEmail), " and we'll find a time.")].filter(Boolean));
    return;
  }
  const mins = Math.round(KIND_HOURS[bkKind()] * 60);
  const busy = busyQ.data.filter((b) => !(bk.moving && b.booking_id === bk.moving.id)).map((b) => [Date.parse(b.busy_start), Date.parse(b.busy_end)]);
  const cache = new Map();
  const freeOn = (k) => {
    if (cache.has(k)) return cache.get(k);
    const out = [], dw = bkDow(k);
    if (dw >= 1 && dw <= 5 && k >= firstDay && k <= lastDay) {
      for (let m = BK_FIRST; m <= BK_LAST; m += BK_STEP) {
        const s = Date.parse(bkIso(k, m)), e = s + mins * 60e3;
        if (s < minStart) continue;
        if (busy.some(([a, b]) => a < e && b > s)) continue;
        out.push({ slot_start: new Date(s).toISOString(), slot_end: new Date(e).toISOString() });
      }
    }
    cache.set(k, out); return out;
  };
  // Open on the month of the first day that has a free time.
  let open = firstDay; for (let i = 0; i < 400 && open <= lastDay && !freeOn(open).length; i++) open = bkAddD(open, 1);
  if (open > lastDay) open = firstDay;
  bk.month = bk.month && bk.month >= firstDay.slice(0, 7) && bk.month <= lastDay.slice(0, 7) ? bk.month : open.slice(0, 7);

  const cal = el("div", { class: "bkcal" }), times = el("div", { class: "bktimes" });
  const pickDay = (k) => {
    bk.day = k; bk.slot = null; $("#bkSubmit").disabled = true; $("#bkPicked").hidden = true;
    for (const c of cal.querySelectorAll(".cday")) c.setAttribute("aria-pressed", c.dataset.k === k ? "true" : "false");
    const list = freeOn(k);
    const when = new Date(k + "T12:00:00+08:00").toLocaleDateString("en-AU", { timeZone: PERTH, weekday: "long", day: "numeric", month: "long" });
    const pick = (s, btn) => {
      for (const b of times.querySelectorAll(".slot")) b.setAttribute("aria-pressed", "false");
      btn.setAttribute("aria-pressed", "true");
      bk.slot = s; $("#bkSubmit").disabled = false;
      const p = $("#bkPicked"); p.hidden = false;
      p.textContent = "Selected: " + when + ", " + timeLbl(s.slot_start) + " to about " + timeLbl(s.slot_end);
    };
    const am = list.filter((s) => Date.parse(s.slot_start) < Date.parse(bkIso(k, 12 * 60))), pm = list.filter((s) => !am.includes(s));
    const grp = (lbl, l) => l.length ? el("div", { class: "tgrp" }, el("span", { class: "tlbl muted small" }, lbl),
      el("div", { class: "stimes" }, ...l.map((s) => el("button", { type: "button", class: "slot", "aria-pressed": "false", onclick: (e) => pick(s, e.currentTarget) }, timeLbl(s.slot_start))))) : null;
    times.replaceChildren(el("div", { class: "tday" }, when),
      ...(list.length ? [grp("Morning", am), grp("Midday", pm)].filter(Boolean) : [el("p", { class: "muted small" }, "No free start times on this day. Please pick another day.")]),
      el("p", { class: "muted small" }, `Start times are between 8:00am and 1:00pm. ${KIND_LABEL[bkKind()] || "The visit"} visits are allowed about ${KIND_HOURS[bkKind()]} hours.`));
  };
  const drawMonth = () => {
    const [y, mo] = bk.month.split("-").map(Number);
    const first = `${bk.month}-01`, dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    const title = new Date(Date.UTC(y, mo - 1, 15)).toLocaleDateString("en-AU", { month: "long", year: "numeric", timeZone: "UTC" });
    const prevM = bkYmd(new Date(Date.UTC(y, mo - 2, 1))).slice(0, 7), nextM = bkYmd(new Date(Date.UTC(y, mo, 1))).slice(0, 7);
    const canPrev = prevM >= firstDay.slice(0, 7), canNext = nextM <= lastDay.slice(0, 7);
    const cells = [];
    let lead = bkDow(first) - 1; if (lead < 0 || lead > 4) lead = 0;   // month starts on a weekend → first cell is Monday
    for (let i = 0; i < lead; i++) cells.push(el("span", { class: "cday blank" }));
    let freeDays = 0;
    for (let d = 1; d <= dim; d++) {
      const k = `${bk.month}-${String(d).padStart(2, "0")}`, dw = bkDow(k);
      if (dw === 0 || dw === 6) continue;
      const n = freeOn(k).length, past = k < firstDay || k > lastDay;
      if (n) freeDays++;
      cells.push(el("button", { type: "button", class: "cday" + (n ? " free" : "") + (past ? " out" : "") + (k === today ? " today" : ""), "data-k": k, disabled: !n, "aria-pressed": bk.day === k ? "true" : "false",
        title: n ? `${n} free start time${n === 1 ? "" : "s"}` : (past ? "Not bookable" : "Fully booked"), onclick: () => pickDay(k) },
        el("span", { class: "dn" }, String(d)), n ? el("span", { class: "dd" }, n >= 6 ? "●●" : "●") : null));
    }
    cal.replaceChildren(
      el("div", { class: "calhd" },
        el("button", { type: "button", class: "btn ghost small", disabled: !canPrev, "aria-label": "Previous month", onclick: () => { bk.month = prevM; drawMonth(); } }, "‹"),
        el("b", {}, title),
        el("button", { type: "button", class: "btn ghost small", disabled: !canNext, "aria-label": "Next month", onclick: () => { bk.month = nextM; drawMonth(); } }, "›")),
      el("div", { class: "calgrid" }, ...["Mon", "Tue", "Wed", "Thu", "Fri"].map((w) => el("span", { class: "cwd muted small" }, w)), ...cells),
      el("p", { class: "muted small calkey" }, freeDays ? "Days with a dot have free times. Pick a day to see them." : "No free days this month. Try the next month."));
    if (bk.day && bk.day.startsWith(bk.month)) pickDay(bk.day);
    else if (!bk.day) { const f = cells.find((c) => c.classList && c.classList.contains("free")); if (f) pickDay(f.dataset.k); else times.replaceChildren(); }
  };
  box.replaceChildren(...(notice ? [notice] : []), el("div", { class: "bkpick" }, cal, times));
  drawMonth();
}
async function loadBookings() {
  const box = $("#bkList");
  const { data, error } = await sb.from("portal_bookings").select("id,kind,slot_start,slot_end,status,ticket_num,note,machine_id,created_at").order("created_at", { ascending: false }).limit(10);
  if (error) { box.replaceChildren(el("p", { class: "msg err" }, "Couldn't load your bookings.")); return; }
  if (!data.length) { box.replaceChildren(el("p", { class: "muted small" }, "No bookings yet.")); return; }
  const lbl = { pending: ["Waiting for confirmation", "soon"], booked: ["Confirmed", "ok"], clash: ["We'll contact you to arrange a time", "over"], cancelled: ["Cancelled", "none"] };
  box.replaceChildren(...data.map((b) => {
    const m = state.machines.find((x) => x.id === b.machine_id);
    const [t, cls] = lbl[b.status] || [b.status, "none"];
    const live = ["pending", "booked", "clash"].includes(b.status);
    const changeable = !state.staff && live && (b.status === "clash" || new Date(b.slot_start).getTime() > Date.now() + 24 * 3600e3);
    return el("div", { class: "bkitem" + (bk.moving && bk.moving.id === b.id ? " moving" : "") },
      el("b", {}, fmtWhen(b.slot_start, { weekday: "short", day: "numeric", month: "short" }) + ", " + timeLbl(b.slot_start)),
      el("div", { class: "muted small" }, [KIND_LABEL[b.kind], m && machineName(m)].filter(Boolean).join(" · ")),
      el("span", { class: "pill " + cls }, t + (b.ticket_num && b.status === "booked" ? " · job " + b.ticket_num : "")),
      changeable ? el("button", { type: "button", class: "btn ghost small", onclick: () => startMove(b) }, b.status === "clash" ? "Pick a new time" : "Change date or time")
        : (live && !state.staff && new Date(b.slot_start).getTime() > Date.now() ? el("span", { class: "muted small" }, "Less than 24 hours away: call 1300 880 815 to change it.") : null));
  }));
}
/* Moving an existing booking: the same slot picker, for that booking's kind of visit. */
function startMove(b) {
  bk.moving = b;
  const m = state.machines.find((x) => x.id === b.machine_id);
  let bar = $("#bkMoving");
  if (!bar) { bar = el("div", { id: "bkMoving", class: "movebar" }); $("#bkSlots").before(bar); }
  bar.hidden = false;
  bar.replaceChildren(el("span", {}, "Changing your " + (KIND_LABEL[b.kind] || "booking").toLowerCase() + (m ? " for " + machineName(m) : "") + " on ",
    el("b", {}, fmtWhen(b.slot_start, { weekday: "long", day: "numeric", month: "long" }) + ", " + timeLbl(b.slot_start)), ". Pick a new time below."),
    el("button", { type: "button", class: "btn ghost small", onclick: endMove }, "Keep the current time"));
  for (const x of document.querySelectorAll("#bookForm .kinds, #bookForm .f, #bookForm .row2")) x.hidden = true;
  $("#bkSubmit").textContent = "Move my booking to this time";
  $("#bkMsg").textContent = ""; $("#bkMsg").className = "msg";
  loadSlots(); loadBookings();
  $("#bookForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
function endMove() {
  bk.moving = null;
  const bar = $("#bkMoving"); if (bar) bar.hidden = true;
  for (const x of document.querySelectorAll("#bookForm .kinds, #bookForm .f, #bookForm .row2")) x.hidden = false;
  $("#bkSubmit").textContent = "Book this time";
  loadSlots(); loadBookings();
}
$("#bookForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = $("#bkMsg"), btn = $("#bkSubmit");
  if (bk.moving) {
    if (!bk.slot) { msg.className = "msg err"; msg.textContent = "Pick a new time first."; return; }
    btn.disabled = true; msg.className = "msg"; msg.textContent = "Moving your booking…";
    const was = bk.moving, to = bk.slot;
    const { error } = await sb.rpc("reschedule_booking", { p_id: was.id, p_slot: to.slot_start });
    if (error) { msg.className = "msg err"; msg.textContent = error.message || "Couldn't move the booking."; btn.disabled = false; loadSlots(); return; }
    endMove();
    msg.className = "msg ok";
    msg.textContent = "Done. Your booking is now " + fmtWhen(to.slot_start, { weekday: "long", day: "numeric", month: "long" }) + " at " + timeLbl(to.slot_start) +
      (was.status === "pending" ? ". We'll confirm it shortly." : ". We've updated our calendar.");
    return;
  }
  const name = $("#bkName").value.trim(), phone = $("#bkPhone").value.trim();
  if (name && phone) try { localStorage.setItem("hd_contact", JSON.stringify({ name, phone })); } catch (e) {}
  if (bkKind() === "consumables") {
    const items = $("#bkDesc").value.trim();
    if (!items) { msg.className = "msg err"; msg.textContent = "Describe the items you need."; $("#bkDesc").focus(); return; }
    if (!name || !phone) { msg.className = "msg err"; msg.textContent = "Please add a contact name and phone number."; return; }
    btn.disabled = true; msg.className = "msg"; msg.textContent = "Sending your order request…";
    try {
      const id = await logJob($("#bkMachine").value, { kind: "consumables", desc: items, code: "", name, phone });
      msg.className = "msg ok";
      msg.textContent = "Thanks, your consumables order request is in (request " + id + "). We'll check stock and pricing and get back to you, usually with a quote or invoice.";
      $("#bkDesc").value = "";
    } catch (err) { msg.className = "msg err"; msg.textContent = err.message || "Couldn't send the order request."; }
    btn.disabled = false;
    return;
  }
  if (!bk.slot) { msg.className = "msg err"; msg.textContent = "Pick a time first."; return; }
  if (!name || !phone) { msg.className = "msg err"; msg.textContent = "Please add a contact name and phone number."; return; }
  btn.disabled = true; msg.className = "msg"; msg.textContent = "Booking…";
  const { error } = await sb.rpc("book_slot", { p_machine: $("#bkMachine").value, p_slot: bk.slot.slot_start, p_kind: bkKind(),
    p_desc: $("#bkDesc").value.trim(), p_name: name, p_phone: phone });
  if (error) { msg.className = "msg err"; msg.textContent = error.message || "Couldn't book that time."; btn.disabled = false; loadSlots(); return; }
  msg.className = "msg ok";
  msg.textContent = "Thanks, your booking for " + fmtWhen(bk.slot.slot_start, { weekday: "long", day: "numeric", month: "long" }) + " at " + timeLbl(bk.slot.slot_start) +
    " is in. We'll confirm it shortly and it will show a job number under Your bookings.";
  $("#bkDesc").value = "";
  loadSlots(); loadBookings();
});

// ---------- customers add their own machines, scan the serial plate, set a service schedule, log jobs ----------
const PLATE_BRANDS = ["Mimaki", "Mutoh", "Roland", "Epilog", "Brother", "Kyocera", "Graphtec", "Summa", "Epson", "Canon", "HP", "Ricoh", "Lanier", "Trotec", "Tajima", "Alfex", "Agfa", "Fujifilm", "Ricoh", "Gerber", "Zund", "Stika"];
const PLATE_MODELS = ["UCJV300-160", "UCJV330-160", "CJV150-160", "CJV150-130", "CJV150-107", "CJV300-160", "CJV330-160", "JV300-160", "JV330-160", "JV150-160", "JV100-160", "TS100-1600", "TS330-1600", "TS55-1800", "TxF150-75", "TxF300-75", "UJF-3042MkII", "UJF-3042MkIIe", "UJF-6042MkII", "UJF-7151plusII", "JFX200-2513", "JFX200-2513EX", "JFX600-2513", "UJV100-160", "UJV55-320", "CG-60AR", "CG-130AR", "CG-130FXII", "CG-160FXII", "CG-75FXII", "CFL-605RT", "XpertJet 1641SR", "XpertJet 1682SR", "XpertJet 1462UF", "XPJ-661", "VJ-1638", "VJ-1624X", "VJ-628", "TrueVIS VG2-540", "TrueVIS SG2-540", "VersaUV LEF2-200", "Helix 24", "Fusion Pro 32", "Fusion Pro 48", "Fusion Edge", "Zing 24", "Mini 24", "GTX-422", "GTXpro", "PR1055X", "PR680W", "PR1050X"];
const MACHINE_TYPES = ["Sign printer", "Print & cut", "Flatbed UV printer", "Direct-to-film / textile printer", "Cutter / plotter", "Laser engraver", "Embroidery machine", "CNC router", "Office printer / copier", "Other"];
const compact = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const JOB_KINDS = [["fault", "Fault or repair"], ["service", "Scheduled service"], ["install", "Installation"], ["consumables", "Consumables order"], ["other", "Something else"]];
const isCustomer = () => !state.staff && state.clients.length > 0 && !isVendorOnly();
const isOwnMachine = (m) => !state.staff && !!m && (state.ownClients || new Set()).has(Number(m.client_id));
const canQuote = () => !state.staff && (state.ownClients || new Set()).size > 0;

function knownModels() {
  return [...new Set([...PLATE_MODELS, ...state.machines.map((m) => m.model).filter(Boolean)])];
}
/* Read the plate text: brand, model and serial. Labels first (MODEL / SERIAL No. / S/N), then known model names. */
function parsePlate(text, codes = []) {
  const raw = String(text || "").replace(/[|]/g, "I");
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = { brand: "", model: "", serial: "", found: [] };
  const up = raw.toUpperCase();
  for (const b of PLATE_BRANDS) if (new RegExp("\\b" + b.toUpperCase() + "\\b").test(up)) { out.brand = b; break; }
  const clean = (v) => String(v || "").replace(/^[\s.:#=\-–]+/, "").replace(/[\s.,;:]+$/, "").trim();
  const grab = (re) => { for (const l of lines) { const m = l.match(re); if (m && clean(m[1]).length >= 3) return clean(m[1]); } return ""; };
  out.serial = grab(/(?:SERIAL\s*(?:NO|NUMBER|N[O0]\.?|#)?|S\s*\/\s*N|SER\.?\s*NO|MFG\.?\s*NO|PRODUCT\s*NO)\b\.?\s*[:.#]?\s*([A-Z0-9][A-Z0-9\-\/]{3,24})/i);
  out.model = grab(/(?:MODEL|MOD\.|TYPE)\s*(?:NO\.?|NAME|NUMBER)?\s*[:.#]?\s*([A-Z0-9][A-Z0-9\-\/+ ]{1,26}?)(?=\s{2,}|\s+(?:SERIAL|S\/N|INPUT|POWER|RATED|\d+\s*V)|$)/i);
  // A known model name anywhere on the plate beats a guess
  const cu = compact(raw);
  const hits = knownModels().filter((m) => compact(m).length >= 4 && cu.includes(compact(m))).sort((a, b) => compact(b).length - compact(a).length);
  if (hits.length && (!out.model || !compact(hits[0]).includes(compact(out.model)) || compact(hits[0]).length > compact(out.model).length)) out.model = hits[0];
  if (!out.brand && out.model) { const m = state.machines.find((x) => compact(x.model) === compact(out.model)); if (m) out.brand = m.brand || ""; }
  if (!out.brand && /^(UCJV|CJV|JV|TS\d|TXF|UJF|JFX|UJV|CG-)/i.test(out.model)) out.brand = "Mimaki";
  if (!out.brand && /^(XPERTJET|XPJ|VJ-)/i.test(out.model)) out.brand = "Mutoh";
  if (!out.brand && /^(HELIX|FUSION|ZING|MINI \d)/i.test(out.model)) out.brand = "Epilog";
  // Barcodes on the plate usually hold the serial number
  const bc = codes.map((c) => String(c).trim()).filter((c) => /^[A-Z0-9\-\/]{5,24}$/i.test(c));
  if (bc.length) {
    const s = bc.find((c) => out.serial && (compact(c).includes(compact(out.serial)) || compact(out.serial).includes(compact(c)))) || bc[0];
    if (!out.serial || compact(s).length >= compact(out.serial).length) out.serial = s;
  }
  if (out.model && out.serial && compact(out.model) === compact(out.serial)) out.serial = "";
  for (const k of ["brand", "model", "serial"]) if (out[k]) out.found.push(k);
  return out;
}
async function loadOcr() {
  if (window.Tesseract) return window.Tesseract;
  await new Promise((ok, no) => { const s = el("script", { src: "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js" }); s.onload = ok; s.onerror = no; document.head.append(s); });
  return window.Tesseract;
}
async function prepImage(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas"); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const x = c.getContext("2d"); x.drawImage(bmp, 0, 0, c.width, c.height);
  const d = x.getImageData(0, 0, c.width, c.height), p = d.data;
  for (let i = 0; i < p.length; i += 4) { const g = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]; const v = Math.max(0, Math.min(255, (g - 128) * 1.5 + 128)); p[i] = p[i + 1] = p[i + 2] = v; }
  x.putImageData(d, 0, 0);
  return { canvas: c, bmp };
}
async function readPlate(file, onStatus) {
  const { canvas, bmp } = await prepImage(file);
  let codes = [];
  if ("BarcodeDetector" in window) {
    try { const det = new window.BarcodeDetector(); codes = (await det.detect(bmp)).map((b) => b.rawValue).filter(Boolean); } catch (e) {}
  }
  onStatus("Reading the plate…");
  const T = await loadOcr();
  const r = await T.recognize(canvas, "eng", { logger: (m) => { if (m.status === "recognizing text") onStatus("Reading the plate… " + Math.round((m.progress || 0) * 100) + "%"); } });
  return { ...parsePlate(r?.data?.text || "", codes), text: r?.data?.text || "", codes };
}

function scheduleFields(m = {}) {
  const iv = el("select", { class: "field", id: "amIv" },
    el("option", { value: "" }, "Not sure yet: suggest one for me"),
    ...[3, 4, 6, 12, 24].map((n) => el("option", { value: n }, "Every " + n + " months")));
  iv.value = m.pm_interval_months || "";
  const last = el("input", { class: "field", type: "date", id: "amLast", value: m.pm_last_done || "" });
  const next = el("input", { class: "field", type: "date", id: "amNext", value: m.pm_next_due || "" });
  const hint = el("p", { class: "muted small" });
  let nextTouched = !!m.pm_next_due;
  const calc = () => {
    const n = Number(iv.value);
    if (!n) { hint.textContent = "We'll recommend a schedule for this model when we check it."; if (!nextTouched) next.value = ""; return; }
    if (!nextTouched) {
      const base = last.value || $("#amInst")?.value || localIso();
      let d = addMonths(base, n); const today = localIso();
      while (d && d < today) d = addMonths(d, n);
      next.value = d || "";
    }
    hint.textContent = next.value ? "First service due " + fmtDate(next.value) + ", then every " + n + " months. We'll remind you and you can book it here." : "";
  };
  iv.addEventListener("change", () => { nextTouched = false; calc(); }); last.addEventListener("change", () => { nextTouched = false; calc(); });
  next.addEventListener("input", () => { nextTouched = !!next.value; calc(); });
  setTimeout(calc, 0);
  return { node: el("div", { class: "stack" },
    el("div", { class: "row3" },
      el("label", { class: "f" }, el("span", {}, "How often should it be serviced?"), iv),
      el("label", { class: "f" }, el("span", {}, "Last serviced (if known)"), last),
      el("label", { class: "f" }, el("span", {}, "Next service due"), next)),
    hint), get: () => ({ pm_interval_months: iv.value || null, pm_last_done: last.value || null, pm_next_due: next.value || null }), recalc: calc };
}
// Prefill contact name / phone: what they used last time on this device, else their login name and their company's phone.
function prefillContact(nameEl, phoneEl) {
  let c = {}; try { c = JSON.parse(localStorage.getItem("hd_contact") || "{}"); } catch (e) {}
  const d = state.contact || {};
  if (nameEl && !nameEl.value.trim()) nameEl.value = c.name || d.name || "";
  if (phoneEl && !phoneEl.value.trim()) phoneEl.value = c.phone || d.phone || "";
}
function jobFields(prefix) {
  const kind = el("select", { class: "field", id: prefix + "Kind" }, ...JOB_KINDS.map(([k, l]) => el("option", { value: k }, l)));
  const desc = el("textarea", { class: "field", id: prefix + "Desc", rows: 4, placeholder: "What's happening? Symptoms, when it started, anything we should bring" });
  const code = el("input", { class: "field mono", id: prefix + "Code", placeholder: "e.g. 302 or C6600" });
  const name = el("input", { class: "field", id: prefix + "Name", autocomplete: "name" });
  const phone = el("input", { class: "field", id: prefix + "Phone", type: "tel", autocomplete: "tel" });
  prefillContact(name, phone);
  return { node: el("div", { class: "stack" },
    el("div", { class: "row2" }, el("label", { class: "f" }, el("span", {}, "What do you need?"), kind), el("label", { class: "f" }, el("span", {}, "Error code (if any)"), code)),
    el("label", { class: "f" }, el("span", {}, "Details*"), desc),
    el("div", { class: "row2" }, el("label", { class: "f" }, el("span", {}, "Contact name*"), name), el("label", { class: "f" }, el("span", {}, "Phone*"), phone))),
    get: () => ({ kind: kind.value, desc: desc.value.trim(), code: code.value.trim(), name: name.value.trim(), phone: phone.value.trim() }),
    check: () => !desc.value.trim() ? (desc.focus(), "Tell us what's happening with the machine.") : !name.value.trim() ? (name.focus(), "Add a contact name.") : !phone.value.trim() ? (phone.focus(), "Add a phone number.") : "" };
}
async function logJob(machineId, j) {
  try { localStorage.setItem("hd_contact", JSON.stringify({ name: j.name, phone: j.phone })); } catch (e) {}
  state.jobs = null;
  const { data, error } = await sb.rpc("portal_log_job", { p_machine: machineId, p_kind: j.kind, p_desc: j.desc, p_code: j.code, p_name: j.name, p_phone: j.phone });
  if (error) throw new Error(error.message || "Couldn't log the job");
  return data;
}

function renderAddMachine() {
  const v = $("#view-add");
  if (!isCustomer()) { v.replaceChildren(el("div", { class: "card empty" }, "Staff add machines from Customers.")); return; }
  const st = el("p", { class: "msg", role: "status" });
  const f = {};
  const inp = (k, attrs = {}) => (f[k] = el("input", { class: "field", id: "am_" + k, ...attrs }));
  const brandList = el("datalist", { id: "amBrands" }, ...[...new Set([...PLATE_BRANDS, ...state.machines.map((m) => m.brand).filter(Boolean)])].map((b) => el("option", { value: b })));
  const modelList = el("datalist", { id: "amModels" }, ...knownModels().map((m) => el("option", { value: m })));
  const type = (f.category = el("select", { class: "field", id: "am_category" }, el("option", { value: "" }, "Choose…"), ...MACHINE_TYPES.map((t) => el("option", { value: t }, t))));
  const acct = state.clients.length > 1 ? el("select", { class: "field", id: "amClient" }, ...state.clients.map((c) => el("option", { value: c.id }, c.name))) : null;
  const sched = scheduleFields();
  const job = jobFields("amJ");
  const jobOn = el("input", { type: "checkbox", id: "amJobOn" });
  const jobBox = el("div", { hidden: true }, job.node);
  jobOn.addEventListener("change", () => { jobBox.hidden = !jobOn.checked; });

  // Scan the serial plate
  const file = el("input", { type: "file", accept: "image/*", capture: "environment", hidden: true, id: "amPlate" });
  const prev = el("img", { class: "plateprev", alt: "Serial plate photo", hidden: true });
  const scanMsg = el("p", { class: "muted small", role: "status" }, "Take a clear, straight-on photo of the plate (usually on the back or side of the machine). We'll fill in the brand, model and serial number for you to check.");
  const scanBtn = el("button", { class: "btn primary", type: "button", onclick: () => file.click() }, "📷 Scan serial plate");
  file.addEventListener("change", async () => {
    const fl = file.files && file.files[0]; if (!fl) return;
    prev.src = URL.createObjectURL(fl); prev.hidden = false;
    scanBtn.disabled = true; scanMsg.className = "muted small"; scanMsg.textContent = "Getting the reader ready…";
    try {
      const r = await readPlate(fl, (t) => (scanMsg.textContent = t));
      const set = [];
      for (const k of ["brand", "model", "serial"]) if (r[k]) { f[k].value = r[k]; f[k].classList.add("filled"); set.push(k); }
      if (r.model && !f.category.value) { const like = state.machines.find((x) => compact(x.model) === compact(r.model)); if (like?.category) f.category.value = MACHINE_TYPES.find((t) => norm(t) === norm(like.category)) || ""; }
      scanMsg.className = set.length ? "msg ok" : "msg err";
      scanMsg.textContent = set.length ? "Filled in " + set.join(", ") + " from the plate. Please check them against the plate before saving." : "We couldn't read the plate. Try again closer, with no glare, or type the details in.";
      raw.textContent = r.text ? "Text read from the plate:\n" + r.text.trim() + (r.codes.length ? "\nBarcode: " + r.codes.join(", ") : "") : ""; rawWrap.hidden = !r.text;
    } catch (e) { scanMsg.className = "msg err"; scanMsg.textContent = "The plate reader couldn't start on this device. Type the details in instead."; }
    scanBtn.disabled = false; file.value = "";
  });
  const raw = el("pre", { class: "plateraw" }), rawWrap = el("details", { hidden: true }, el("summary", { class: "muted small" }, "What we read"), raw);
  ["brand", "model", "serial"].forEach((k) => setTimeout(() => f[k].addEventListener("input", () => f[k].classList.remove("filled")), 0));

  const save = el("button", { class: "btn primary send", type: "submit" }, "Add machine");
  const form = el("form", { class: "card bookform addm", novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    const row = { brand: f.brand.value.trim(), model: f.model.value.trim(), serial: f.serial.value.trim(), category: f.category.value,
      site: f.site.value.trim(), location: f.location.value.trim(), install_date: f.install_date.value || null, ink_set: f.ink_set.value.trim(), ...sched.get() };
    row.client_id = acct ? acct.value : state.clients[0]?.id;
    if (!row.model) { st.className = "msg err"; st.textContent = "Add the model (scan the plate or type it in)."; f.model.focus(); return; }
    let j = null;
    if (jobOn.checked) { const err = job.check(); if (err) { st.className = "msg err"; st.textContent = err; return; } j = job.get(); }
    save.disabled = true; st.className = "msg"; st.textContent = "Saving…";
    const { data: id, error } = await sb.rpc("portal_add_machine", { p: row });
    if (error) { save.disabled = false; st.className = "msg err"; st.textContent = error.message || "Couldn't add the machine."; return; }
    let jobNote = "";
    if (j) { try { await logJob(id, j); jobNote = " and your job is logged"; } catch (er) { jobNote = ", but the job didn't go through: " + er.message; } }
    const { data: ms } = await sb.from("machines").select("*").eq("status", "active").order("brand").order("model");
    if (ms) state.machines = ms;
    state.flash = "Machine added" + jobNote + ". We'll check the details and add it to your service plan.";
    location.hash = "#machine/" + encodeURIComponent(id);
  } },
    el("h2", {}, "1. Machine details"),
    el("div", { class: "scanbox" }, scanBtn, file, scanMsg, prev, rawWrap),
    acct && el("label", { class: "f" }, el("span", {}, "Account"), acct),
    el("div", { class: "row3" },
      el("label", { class: "f" }, el("span", {}, "Brand"), inp("brand", { list: "amBrands", placeholder: "e.g. Mimaki", autocomplete: "off" })),
      el("label", { class: "f" }, el("span", {}, "Model*"), inp("model", { list: "amModels", placeholder: "e.g. UCJV300-160", autocomplete: "off", required: true })),
      el("label", { class: "f" }, el("span", {}, "Serial number"), inp("serial", { class: "field mono", placeholder: "From the plate", autocomplete: "off" }))),
    brandList, modelList,
    el("div", { class: "row3" },
      el("label", { class: "f" }, el("span", {}, "Type of machine"), type),
      el("label", { class: "f" }, el("span", {}, "Installed (if known)"), inp("install_date", { type: "date", id: "amInst" })),
      el("label", { class: "f" }, el("span", {}, "Ink set (if a printer)"), inp("ink_set", { placeholder: "e.g. CMYK + White" }))),
    el("div", { class: "row2" },
      el("label", { class: "f" }, el("span", {}, "Site name"), inp("site", { placeholder: "e.g. Head office, Factory 2" })),
      el("label", { class: "f" }, el("span", {}, "Address where the machine is"), inp("location", { placeholder: "Street, suburb", autocomplete: "street-address" }))),
    el("h2", {}, "2. Service schedule"),
    sched.node,
    el("h2", {}, "3. Need a job done on it?"),
    el("label", { class: "chk" }, jobOn, " Log a job for this machine now"),
    jobBox,
    save, st);
  f.install_date.addEventListener("change", sched.recalc);
  v.replaceChildren(el("button", { class: "btn back", type: "button", onclick: () => (location.hash = "#machines") }, "← All machines"),
    el("div", { class: "head" }, el("h1", {}, "Add a machine")), form);
}

/* Machine page extras: log a job, your jobs, and the schedule for machines the customer added */
async function machineExtras(m, host) {
  if (!isCustomer()) return;
  const jobs = el("div", { class: "stack" }, el("p", { class: "muted small" }, "Loading…"));
  const job = jobFields("mj");
  const st = el("p", { class: "msg", role: "status" });
  const send = el("button", { class: "btn primary", type: "submit" }, "Log job");
  const form = el("form", { class: "bookform", hidden: true, novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); const err = job.check(); if (err) { st.className = "msg err"; st.textContent = err; return; }
    send.disabled = true; st.className = "msg"; st.textContent = "Sending…";
    try { await logJob(m.id, job.get()); st.className = "msg ok"; st.textContent = "Thanks, your job is logged. We'll call you to arrange a time, and it gets a job number below."; form.querySelector("textarea").value = ""; loadJobs(); }
    catch (er) { st.className = "msg err"; st.textContent = er.message; }
    send.disabled = false;
  } }, job.node, el("div", { class: "acts" }, send, el("a", { class: "btn ghost", href: "#book/" + encodeURIComponent(m.id) }, "Or pick a time instead")));
  const open = el("button", { class: "btn primary", type: "button", onclick: () => { form.hidden = !form.hidden; if (!form.hidden) form.querySelector("textarea").focus(); } }, "Log a job");
  const lbl = { pending: ["Waiting for us", "soon"], created: ["Job created", "ok"], cancelled: ["Cancelled", "none"] };
  async function loadJobs() {
    const { data, error } = await sb.from("portal_jobs").select("id,kind,description,status,ticket_num,created_at").eq("machine_id", m.id).order("created_at", { ascending: false }).limit(10);
    if (error) { jobs.replaceChildren(el("p", { class: "msg err" }, "Couldn't load your jobs.")); return; }
    jobs.replaceChildren(...(data.length ? data.map((j) => { const [t, c] = lbl[j.status] || [j.status, "none"];
      return el("div", { class: "bkitem" }, el("b", {}, new Date(j.created_at).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) + " · " + (Object.fromEntries(JOB_KINDS)[j.kind] || j.kind)),
        el("div", { class: "muted small" }, String(j.description || "").slice(0, 160)),
        el("span", { class: "pill " + c }, t + (j.ticket_num ? " · job " + j.ticket_num : ""))); })
      : [el("p", { class: "muted small" }, "No jobs logged from the portal for this machine yet.")]));
  }
  const cards = [el("div", { class: "card", style: "margin-top:14px" }, el("div", { class: "bhead" }, el("h2", {}, "Jobs"), open), form, st, jobs)];
  if (m.added_via === "portal") {
    const sched = scheduleFields(m), ss = el("p", { class: "msg", role: "status" });
    const sv = el("button", { class: "btn", type: "submit" }, "Save schedule");
    cards.push(el("form", { class: "card bookform", style: "margin-top:14px", onsubmit: async (e) => {
      e.preventDefault(); const s = sched.get(); sv.disabled = true;
      const { error } = await sb.rpc("portal_set_schedule", { p_machine: m.id, p_interval: s.pm_interval_months ? Number(s.pm_interval_months) : null, p_last: s.pm_last_done, p_next: s.pm_next_due });
      sv.disabled = false;
      if (error) { ss.className = "msg err"; ss.textContent = error.message; return; }
      const { data: ms } = await sb.from("machines").select("*").eq("status", "active").order("brand").order("model"); if (ms) state.machines = ms;
      state.flash = "Service schedule saved."; renderMachine(m.id);
    } }, el("h2", {}, "Service schedule"), el("p", { class: "muted small" }, "You added this machine, so you can set how often it's serviced. We'll confirm it when we check the machine."), sched.node, el("div", { class: "acts" }, sv), ss));
  }
  host.append(...cards);
  loadJobs();
}

// ---------- vendor supervisors (e.g. Avery Dennison): fleet view and fleet reports ----------
const isSupervisor = () => !state.staff && (state.supervisors || []).length > 0;
const supName = () => (state.supervisors || []).map((s) => s.name).join(", ");
// A vendor login (scope "invoiced") sees only the jobs invoiced to it; a supervisor (scope "fleet") sees whole customer fleets.
const isVendorOnly = () => isSupervisor() && state.supervisors.every((s) => s.scope === "invoiced");
const money = (n) => state.hidePrices ? "—" : "$" + (Number(n) || 0).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const moneyR = (n) => state.hidePrices ? "—" : "$" + Math.trunc(Number(n) || 0).toLocaleString("en-AU"); // whole dollars (cents dropped) on report screens; exports keep cents
const KIND_NAMES = { service: "Service visit", install: "Installation", parts: "Parts order", consumables: "Consumables order", fault: "Fault or repair", other: "Other" };
const rep = { data: null, loading: null, f: { from: "", to: "", client: "", machine: "", q: "", tab: "jobs" } };

/* Supabase returns at most 1000 rows per request: page through the rest. */
async function allRows(q) {
  const out = []; const N = 1000;
  for (let i = 0; i < 50; i++) {
    const { data, error } = await q().range(i * N, i * N + N - 1);
    if (error) return { data: null, error };
    out.push(...(data || [])); if (!data || data.length < N) break;
  }
  return { data: out, error: null };
}
async function loadReportData(force) {
  if (rep.data && !force) return rep.data;
  if (rep.loading) return rep.loading;
  rep.loading = (async () => {
    const [sr, tj, pj] = await Promise.all([
      allRows(() => sb.from(SR()).select("id,client_id,machine_id,number,issued,status,kind,po,notes,total_ex,total_inc,lines").order("issued", { ascending: false }).order("id")),
      sb.rpc("report_jobs"),
      sb.from("portal_jobs").select("id,client_id,machine_id,kind,description,error_code,status,ticket_num,created_at").order("created_at", { ascending: false })
    ]);
    if (sr.error) throw sr.error;
    if (tj.error) throw tj.error;
    const jobs = [];
    // Invoiced history (FreshBooks)
    for (const r of sr.data || []) {
      const lines = (r.lines || []).filter((l) => !/^(reports?|delivery)$/i.test(l.code || "") || Number(l.amount));
      const labour = lines.find((l) => /labou?r|day rate|hourly/i.test(l.code || ""));
      jobs.push({ key: "inv-" + r.id, ref: "Invoice " + r.number, number: r.number, date: r.issued, client_id: r.client_id, machine_id: r.machine_id, kind: r.kind,
        title: r.po || (labour ? String(labour.desc || "").split("\n")[0] : "") || KIND_NAMES[r.kind], notes: r.notes || "", po: r.po || "",
        detail: labour ? labour.desc : "", lines, amount: Number(r.total_ex) || 0, status: r.status, src: "invoice" });
    }
    // Open and recent service desk jobs (not yet on an invoice)
    const invoiced = new Set((sr.data || []).map((r) => String(r.number).replace(/^0+/, "")));
    for (const t of tj.data || []) {
      const lines = (t.lines || []).map((l) => ({ code: l.code, desc: l.desc, qty: Number(l.qty) || 0, unit: Number(l.unit) || 0, amount: (Number(l.qty) || 0) * (Number(l.unit) || 0) }));
      jobs.push({ key: "t-" + t.num, ref: "Job " + t.num, date: t.created, client_id: t.client_id, machine_id: t.machine_id,
        kind: t.subtype === "installation" ? "install" : t.subtype === "pm" ? "service" : t.type === "incident" ? "fault" : "other",
        title: t.summary || "", notes: [t.description, t.error_code && "Error " + t.error_code].filter(Boolean).join(" · "), detail: t.notes || "",
        lines, amount: lines.reduce((s, l) => s + l.amount, 0), status: t.status, src: "ticket", error: t.error_code || "",
        num: t.num, type: t.type, subtype: t.subtype, created: t.created, completed: t.completed || "", bill_to: t.bill_to || "Customer", channel: t.channel || "", warranty: !!t.warranty, customer: t.customer || "" });
    }
    for (const j of pj.data || []) if (j.status === "pending")
      jobs.push({ key: "p-" + j.id, ref: "Logged in portal", date: String(j.created_at).slice(0, 10), client_id: j.client_id, machine_id: j.machine_id,
        kind: j.kind, title: String(j.description || "").split("\n")[0], notes: j.description || "", detail: "", lines: [], amount: 0, status: "waiting", src: "portal", error: j.error_code || "" });
    jobs.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    rep.data = { jobs, invoicedCount: invoiced.size, tickets: tj.data || [] };
    return rep.data;
  })();
  try { return await rep.loading; } finally { rep.loading = null; }
}

const cName = (id) => state.clients.find((c) => c.id === id)?.name || "Not matched to a customer";
const mOf = (id) => state.machines.find((m) => m.id === id);
const mLabel = (id) => { const m = mOf(id); return m ? machineName(m) + (m.serial ? " · SN " + m.serial : "") : ""; };
function repFiltered() {
  const f = rep.f, q = norm(f.q);
  return rep.data.jobs.filter((j) => (!f.from || j.date >= f.from) && (!f.to || j.date <= f.to) &&
    (!f.client || String(j.client_id) === f.client) && (!f.machine || j.machine_id === f.machine) &&
    (!q || norm([j.ref, j.title, j.notes, j.detail, cName(j.client_id), mLabel(j.machine_id), ...j.lines.map((l) => l.code + " " + l.desc)].join(" ")).includes(q)));
}
const SR = () => (state.hidePrices ? "service_records_np" : "service_records");
/* Price columns come out of every table export for logins with prices hidden. */
const PRICE_COL = /amount|ex gst|inc gst|spend|billed|price|total|invoiced ex|lines ex/i;
function noPrice(head, rows) {
  if (!state.hidePrices) return [head, rows];
  const keep = head.map((h, i) => (PRICE_COL.test(String(h)) ? -1 : i)).filter((i) => i >= 0);
  return [keep.map((i) => head[i]), rows.map((r) => keep.map((i) => r[i]))];
}
/* The FreshBooks PDF of one invoice, for any login that can see it (prices hidden or not). */
async function downloadInvoicePdf(id, number, btn) {
  const was = btn && btn.textContent; if (btn) { btn.disabled = true; btn.textContent = "Downloading…"; }
  try {
    const { data: { session } } = await sb.auth.getSession();
    const r = await fetch(cfg.supabaseUrl + "/functions/v1/fb-invoice-pdf", { method: "POST",
      headers: { "content-type": "application/json", apikey: cfg.supabaseAnonKey, authorization: "Bearer " + (session?.access_token || "") }, body: JSON.stringify({ id }) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || "HTTP " + r.status); }
    saveBlob("Highway Digital invoice " + number + ".pdf", await r.blob());
    if (btn) btn.textContent = was;
  } catch (e) { console.error(e); if (btn) { btn.textContent = "Couldn't download"; setTimeout(() => (btn.textContent = was), 3000); } }
  finally { if (btn) btn.disabled = false; }
}
const pdfBtn = (id, number) => /^fbinv-\d+$/.test(String(id || "")) ? el("button", { class: "btn small", type: "button", title: "Download the FreshBooks invoice " + number + " as a PDF",
  onclick: (e) => { e.stopPropagation(); downloadInvoicePdf(id, number, e.currentTarget); } }, "PDF") : null;
/* Download menu for report tables: Excel, CSV or PDF (name may end in .csv; rows[0] is the header row). */
let dlCollect = null;   // while set, report builders hand their tables here instead of drawing menus (full-report export)
function dlMenu(name, getRows, detailed) {
  const base = String(name).replace(/\.csv$/i, "");
  if (dlCollect) { dlCollect.push({ title: base, getRows }); return null; }
  const go = (fmt) => async (e) => { e.preventDefault(); dd.open = false;
    try { const rows = getRows(); await exportTable(fmt, base, base, rows[0], rows.slice(1)); } catch (er) { console.error(er); } };
  // detailed: { getRows, pdf } — every job in full (work notes, each line), as a second section of the menu
  const goD = (fmt) => async (e) => { e.preventDefault(); dd.open = false;
    try { if (fmt === "pdf" && detailed.pdf) return await detailed.pdf(); const rows = detailed.getRows(); await exportTable(fmt, base + " (detailed)", base + " detailed", rows[0], rows.slice(1)); } catch (er) { console.error(er); } };
  const hd = (t) => el("div", { class: "xhd" }, t);
  const dd = el("details", { class: "xmenu" }, el("summary", { class: "btn small" }, "Download ▾"),
    el("div", { class: "xpanel" }, detailed ? hd("Summary · one line per job") : null,
      el("button", { type: "button", class: "xopt", onclick: go("xlsx") }, "Excel (.xlsx)"),
      el("button", { type: "button", class: "xopt", onclick: go("csv") }, "CSV"), el("button", { type: "button", class: "xopt", onclick: go("pdf") }, "PDF"),
      ...(detailed ? [el("hr", { style: "border:0;border-top:1px solid var(--line);margin:6px 4px" }), hd("Detailed · full work notes and every line"),
        el("button", { type: "button", class: "xopt", onclick: goD("xlsx") }, "Excel (.xlsx) · one row per line"),
        el("button", { type: "button", class: "xopt", onclick: goD("csv") }, "CSV · one row per line"),
        el("button", { type: "button", class: "xopt", onclick: goD("pdf") }, "PDF · each job in full")] : [])));
  document.addEventListener("click", (e) => { if (dd.open && !dd.contains(e.target)) dd.open = false; });
  return dd;
}
/* Whole Reports tab in one file: every section (with the current filters) as its own Excel sheet or PDF section. */
function reportSections() {
  const jobs = repFiltered(), f = rep.f;
  const fleet = state.machines.filter((m) => (!f.client || String(m.client_id) === f.client) && (!f.machine || m.id === f.machine));
  dlCollect = [];
  try {
    if (state.staff) deskReport(jobs, fleet);
    assetsReport(fleet, jobs); machineReport(jobs, fleet); jobsReport(jobs); partsReport(jobs); trendsReport(jobs);
    return dlCollect.map((x) => { const r = x.getRows(); const [head, rows] = noPrice(r[0], r.slice(1)); return { title: x.title, head, rows }; });
  } finally { dlCollect = null; }
}
function reportScope() {
  const f = rep.f, bits = [];
  if (f.client) bits.push(cName(Number(f.client)));
  if (f.machine) bits.push(mLabel(f.machine));
  bits.push(f.from || f.to ? (f.from ? fmtDate(f.from) : "start") + " to " + (f.to ? fmtDate(f.to) : "today") : "all dates");
  if (f.q) bits.push("search “" + f.q + "”");
  return bits.join(" · ");
}
async function exportReportBook(fmt) {
  const secs = reportSections(), stamp = localIso(), name = "Highway Digital report " + stamp;
  const who = state.staff ? "Whole service desk" : isSupervisor() ? supName() : state.clients.map((c) => c.name).join(", ");
  if (fmt === "xlsx") {
    await loadScript("https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js", () => window.XLSX);
    const wb = XLSX.utils.book_new(), used = new Set();
    const sum = [["Highway Digital report"], ["For", who], ["Filters", reportScope()], ["Exported", new Date().toLocaleString("en-AU")], ["Amounts", state.hidePrices ? "prices hidden for this login" : "ex GST"], [], ["Sheet", "Rows"], ...secs.map((x) => [x.title, x.rows.length])];
    const s0 = XLSX.utils.aoa_to_sheet(sum); s0["!cols"] = [{ wch: 34 }, { wch: 60 }]; XLSX.utils.book_append_sheet(wb, s0, "Summary");
    for (const x of secs) {
      let n = x.title.replace(/[\[\]:*?\/\\]/g, " ").slice(0, 31).trim() || "Sheet"; let k = 2; while (used.has(n.toLowerCase())) n = n.slice(0, 28) + " " + k++; used.add(n.toLowerCase());
      const ws = XLSX.utils.aoa_to_sheet([x.head, ...x.rows]);
      ws["!cols"] = x.head.map((h, i) => ({ wch: Math.min(60, Math.max(String(h).length, ...x.rows.map((r) => String(r[i] ?? "").split("\n")[0].length)) + 2) }));
      if (x.rows.length) ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: x.rows.length, c: x.head.length - 1 } }) };
      XLSX.utils.book_append_sheet(wb, ws, n);
    }
    return saveBlob(name + ".xlsx", new Blob([XLSX.write(wb, { bookType: "xlsx", type: "array" })], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  }
  if (fmt === "csv") {
    const esc = (c) => { c = String(c ?? ""); return /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; };
    const out = [["Highway Digital report"], ["For", who], ["Filters", reportScope()], ["Exported", new Date().toLocaleString("en-AU")], []];
    for (const x of secs) out.push([x.title + " (" + x.rows.length + ")"], x.head, ...x.rows, []);
    return saveBlob(name + ".csv", new Blob(["\ufeff" + out.map((r) => r.map(esc).join(",")).join("\r\n")], { type: "text/csv" }));
  }
  await loadScript("https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js", () => window.jspdf);
  await loadScript("https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js", () => window.jspdf && window.jspdf.jsPDF.API.autoTable);
  const doc = new window.jspdf.jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  doc.setFont("helvetica", "bold"); doc.setFontSize(16); doc.text("Highway Digital · Service report", 12, 15);
  doc.setFont("helvetica", "normal"); doc.setFontSize(9.5); doc.setTextColor(90);
  doc.text(who + "  ·  " + reportScope() + "  ·  amounts ex GST  ·  exported " + new Date().toLocaleString("en-AU"), 12, 21, { maxWidth: 270 });
  let y = 28;
  secs.forEach((x, i) => {
    if (i && y > 170) { doc.addPage(); y = 14; }
    doc.setFont("helvetica", "bold"); doc.setFontSize(12); doc.setTextColor(20); doc.text(x.title + " (" + x.rows.length + ")", 12, y);
    doc.autoTable({ startY: y + 3, head: [x.head], body: x.rows.length ? x.rows.map((r) => r.map((c) => String(c ?? ""))) : [["Nothing in this period."]], margin: { left: 10, right: 10 },
      styles: { fontSize: 7.2, cellPadding: 1.5, overflow: "linebreak", valign: "top" }, headStyles: { fillColor: [20, 20, 20], textColor: [232, 185, 35] },
      alternateRowStyles: { fillColor: [246, 246, 246] } });
    y = doc.lastAutoTable.finalY + 10;
  });
  const pages = doc.internal.getNumberOfPages();
  for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.setFontSize(8); doc.setTextColor(120); doc.text("Page " + i + " of " + pages + "  ·  portal.highwaydigital.com.au", doc.internal.pageSize.getWidth() - 70, doc.internal.pageSize.getHeight() - 6); }
  saveBlob(name + ".pdf", doc.output("blob"));
}
function fullReportMenu() {
  const msg = el("span", { class: "muted small" });
  const go = (fmt) => async (e) => { e.preventDefault(); dd.open = false; msg.textContent = "Building the report…";
    try { await exportReportBook(fmt); msg.textContent = ""; } catch (er) { console.error(er); msg.textContent = "Couldn't build the report."; } };
  const dd = el("details", { class: "xmenu" }, el("summary", { class: "btn small primary" }, "Export full report ▾"),
    el("div", { class: "xpanel" },
      el("button", { type: "button", class: "xopt", onclick: go("xlsx") }, "Excel (.xlsx) · one sheet per section"),
      el("button", { type: "button", class: "xopt", onclick: go("pdf") }, "PDF · every section"),
      el("button", { type: "button", class: "xopt", onclick: go("csv") }, "CSV · every section in one file")));
  document.addEventListener("click", (e) => { if (dd.open && !dd.contains(e.target)) dd.open = false; });
  return el("span", { style: "display:inline-flex;gap:8px;align-items:center;margin-left:auto" }, msg, dd);
}
function csvDownload(name, rows) {
  const csv = rows.map((r) => r.map((c) => { c = String(c ?? ""); return /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; }).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" }));
  const a = el("a", { href: url, download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000);
}
const isPart = (l) => /\d/.test(l.code || "") && !/\s{1,}/.test(String(l.code || "").trim()) && !/labou?r|callout|delivery|report|flight|hotel|accommodation|car hire|day rate|shipping/i.test(l.code || "");
const monthKey = (d) => String(d || "").slice(0, 7);
const monthLbl = (k) => { const [y, m] = k.split("-"); return new Date(+y, +m - 1, 1).toLocaleDateString("en-AU", { month: "short", year: "2-digit" }); };

async function renderReports() {
  const v = $("#view-reports");
  if (!state.reportsAccess) { v.replaceChildren(el("div", { class: "card empty" }, "Reports aren't turned on for your account. Contact hello@highwaydigital.com.au if you'd like them.")); return; }
  if (state.staff && rep.f.tab === "jobs" && !rep.staffTabSet) { rep.staffTabSet = true; rep.f.tab = "desk"; }
  v.replaceChildren(el("div", { class: "head" }, el("h1", {}, "Reports")), el("div", { class: "card center" }, el("span", { class: "spin" }), " Loading service history…"));
  try { await loadReportData(); } catch (e) { v.replaceChildren(el("div", { class: "card msg err" }, "Couldn't load the reports: " + (e.message || e))); return; }
  drawReports();
}
function drawReports() {
  const v = $("#view-reports"), f = rep.f;
  const jobs = repFiltered();
  const clientsUsed = [...new Set(rep.data.jobs.map((j) => j.client_id).concat(state.machines.map((m) => m.client_id)))].filter(Boolean)
    .map((id) => [String(id), cName(id)]).sort((a, b) => a[1].localeCompare(b[1]));
  const machinesUsed = state.machines.filter((m) => !f.client || String(m.client_id) === f.client);
  const ctl = (node, k, ev = "change") => { node.addEventListener(ev, () => { f[k] = node.value; if (k === "client") f.machine = ""; drawReports(); if (ev === "input") { const n = $("#rq"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }); return node; };
  const preset = (label, months) => el("button", { class: "btn small ghost", type: "button", onclick: () => { if (!months) { f.from = ""; f.to = ""; } else { const d = new Date(); d.setMonth(d.getMonth() - months); f.from = localIso(d); f.to = ""; } drawReports(); } }, label);
  const filters = el("div", { class: "card rfilters" },
    el("label", { class: "f" }, el("span", {}, "Customer"), ctl(el("select", { class: "field" }, el("option", { value: "" }, "All customers"), ...clientsUsed.map(([id, n]) => el("option", { value: id, selected: f.client === id }, n))), "client")),
    el("label", { class: "f" }, el("span", {}, "Machine"), ctl(el("select", { class: "field" }, el("option", { value: "" }, "All machines"), ...machinesUsed.map((m) => el("option", { value: m.id, selected: f.machine === m.id }, machineName(m) + (m.serial ? " · " + m.serial : "") + (f.client ? "" : " · " + cName(m.client_id))))), "machine")),
    el("label", { class: "f" }, el("span", {}, "From"), ctl(el("input", { class: "field", type: "date", value: f.from }), "from")),
    el("label", { class: "f" }, el("span", {}, "To"), ctl(el("input", { class: "field", type: "date", value: f.to }), "to")),
    el("label", { class: "f grow" }, el("span", {}, "Search"), ctl(el("input", { class: "field", id: "rq", type: "search", value: f.q, placeholder: "Part number, fault, customer…" }), "q", "input")),
    el("div", { class: "presets" }, preset("Last 3 months", 3), preset("Last 12 months", 12), preset("All time", 0)));

  const spend = jobs.reduce((s, j) => s + j.amount, 0);
  const cnt = (k) => jobs.filter((j) => j.kind === k).length;
  const fleet = state.machines.filter((m) => (!f.client || String(m.client_id) === f.client) && (!f.machine || m.id === f.machine));
  const overdue = fleet.filter((m) => pmStatus(m).cls === "over").length;
  const kpis = el("div", { class: "stats" },
    ...[[jobs.length, "Jobs"], [cnt("service") + cnt("fault"), "Service visits & repairs"], [cnt("install"), "Installations"], [cnt("parts"), "Parts orders"],
        ...(state.hidePrices ? [] : [[moneyR(spend), "Billed ex GST"]]), [fleet.length, "Machines"], ...(state.hideSchedule ? [] : [[overdue, "PM overdue"]])]
      .map(([n, l]) => el("div", { class: "stat" }, el("div", { class: "n" }, n), el("div", { class: "l" }, l))));

  const tabs = [...(state.staff ? [["desk", "Service desk overview"]] : []), ["assets", "Assets"], ["machines", "Usage by machine"], ["jobs", "Service history"], ["parts", "Parts used"], ["trends", "Trends"]];
  const tabBar = el("div", { class: "rtabs", role: "tablist" }, ...tabs.map(([k, l]) => el("button", { type: "button", role: "tab", class: "chipbtn", "aria-selected": String(f.tab === k), onclick: () => { f.tab = k; drawReports(); } }, l)));
  const body = f.tab === "parts" ? partsReport(jobs) : f.tab === "trends" ? trendsReport(jobs) : f.tab === "machines" ? machineReport(jobs, fleet)
    : f.tab === "assets" ? assetsReport(fleet, jobs) : f.tab === "desk" && state.staff ? deskReport(jobs, fleet) : jobsReport(jobs);
  v.replaceChildren(
    el("div", { class: "head", style: "display:flex;flex-wrap:wrap;gap:10px;align-items:center" }, el("h1", {}, "Reports"), el("span", { class: "muted small" }, state.staff ? "Whole service desk" : isSupervisor() ? supName() : state.clients.map((c) => c.name).join(", ")), fullReportMenu()),
    el("p", { class: "muted small" }, state.staff
      ? "Every customer, machine and job in the service desk, with invoices from FreshBooks. Export the full report (every section, with these filters), or download any single table as Excel, CSV or PDF. Amounts are ex GST."
      : isSupervisor()
        ? "Jobs billed to " + supName() + " (Bill to " + supName() + "), for any customer: invoices from our accounts and open service desk jobs, with the machines they were on. Export the full report (every section, with these filters), or download any single table as Excel, CSV or PDF. Amounts are ex GST."
        : "Your machines, their service history and usage, from our service desk and invoices. Export the full report (every section, with these filters), or download any single table as Excel, CSV or PDF. Amounts are ex GST."),
    ...[filters, f.tab === "desk" ? null : kpis, tabBar, body].filter(Boolean));
}
/* Service history in detail: one row per line on each job, with the job's full notes and work performed. */
const jobSerial = (j) => (mOf(j.machine_id) || {}).serial || "";
const jobMachine = (j) => { const m = mOf(j.machine_id); return m ? machineName(m) : ""; };
function jobsDetailedRows(jobs) {
  const head = ["Date", "Ref", "Status", "Customer", "Machine", "Serial", "Type", "Bill to", "PO / reference", "Job", "Reported issue / notes", "Work performed", "Line", "Item", "Description", "Qty", "Unit ex GST", "Line ex GST", "Job total ex GST"];
  const rows = [];
  for (const j of jobs) {
    const base = [j.date || "", j.ref, j.status || "", cName(j.client_id), jobMachine(j), jobSerial(j), KIND_NAMES[j.kind] || j.kind || "", j.bill_to || "", j.po || "", j.title || "", j.notes || "", String(j.detail || "").trim()];
    const total = (Number(j.amount) || 0).toFixed(2);
    if (!j.lines.length) { rows.push([...base, "", "", "", "", "", "", total]); continue; }
    j.lines.forEach((l, i) => { const q = Number(l.qty) || 0, a = Number(l.amount) || 0;
      rows.push([...base, i + 1, l.code || "", String(l.desc || "").trim(), q, q && a ? (a / q).toFixed(2) : "", a ? a.toFixed(2) : "", i ? "" : total]); });
  }
  return [head, ...rows];
}
async function jobsDetailedPdf(jobs) {
  await loadScript("https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js", () => window.jspdf);
  await loadScript("https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js", () => window.jspdf && window.jspdf.jsPDF.API.autoTable);
  const doc = new window.jspdf.jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), L = 12, R = W - 12, TW = R - L;
  const who = state.staff ? "Whole service desk" : isSupervisor() ? supName() : state.clients.map((c) => c.name).join(", ");
  doc.setFont("helvetica", "bold"); doc.setFontSize(15); doc.text("Highway Digital · Service history (detailed)", L, 15);
  doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(90);
  doc.text(doc.splitTextToSize(who + "  ·  " + reportScope() + "  ·  " + jobs.length + " jobs  ·  " + (state.hidePrices ? "prices hidden" : "amounts ex GST") + "  ·  exported " + new Date().toLocaleString("en-AU"), TW), L, 21);
  let y = 30;
  const need = (h) => { if (y + h > H - 14) { doc.addPage(); y = 14; } };
  const para = (label, text) => { text = String(text || "").trim(); if (!text) return;
    const lines = doc.splitTextToSize(text, TW - 4);
    doc.setFont("helvetica", "bold"); doc.setFontSize(8.5); doc.setTextColor(60); need(5); doc.text(label, L + 2, y); y += 4;
    doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(30);
    for (const ln of lines) { need(4.4); doc.text(ln, L + 2, y); y += 4.2; } y += 1.5; };
  for (const j of jobs) {
    need(22);
    doc.setFillColor(20, 20, 20); doc.rect(L, y - 4.5, TW, 7, "F");
    doc.setFont("helvetica", "bold"); doc.setFontSize(10); doc.setTextColor(232, 185, 35);
    doc.text(fmtDate(j.date) + "   " + j.ref, L + 2, y);
    doc.setTextColor(255); const amt = state.hidePrices || !j.amount ? "" : money(j.amount) + " ex GST"; if (amt) doc.text(amt, R - 2, y, { align: "right" });
    y += 6.5;
    doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(40);
    const facts = [["Customer", cName(j.client_id)], ["Machine", [jobMachine(j), jobSerial(j) && "SN " + jobSerial(j)].filter(Boolean).join(" · ")], ["Type", KIND_NAMES[j.kind] || j.kind || ""],
      ["Status", j.status || ""], ["Bill to", j.bill_to || ""], ["PO / reference", j.po || ""]].filter(([, v]) => v);
    for (let i = 0; i < facts.length; i += 2) { need(4.6); facts.slice(i, i + 2).forEach(([k, v], c) => { const x = L + 2 + c * (TW / 2);
      doc.setFont("helvetica", "bold"); doc.text(k + ":", x, y); doc.setFont("helvetica", "normal"); doc.text(doc.splitTextToSize(v, TW / 2 - 28)[0] || "", x + 24, y); }); y += 4.4; }
    y += 1.5;
    if (j.title) para("Job", j.title);
    para("Reported issue / notes", j.notes);
    para("Work performed", j.detail);
    if (j.lines.length) {
      need(12);
      const hp = state.hidePrices;
      doc.autoTable({ startY: y, margin: { left: L, right: 12 }, head: [hp ? ["Item", "Description", "Qty"] : ["Item", "Description", "Qty", "Line ex GST"]],
        body: j.lines.map((l) => { const r = [l.code || "", String(l.desc || "").split("\n")[0], String(l.qty ?? "")]; if (!hp) r.push(Number(l.amount) ? money(l.amount) : ""); return r; }),
        styles: { fontSize: 8, cellPadding: 1.3, overflow: "linebreak" }, headStyles: { fillColor: [235, 235, 235], textColor: [20, 20, 20] },
        columnStyles: hp ? { 0: { cellWidth: 34 }, 2: { cellWidth: 14, halign: "right" } } : { 0: { cellWidth: 34 }, 2: { cellWidth: 14, halign: "right" }, 3: { cellWidth: 26, halign: "right" } } });
      y = doc.lastAutoTable.finalY + 3;
    }
    y += 5;
  }
  const pages = doc.internal.getNumberOfPages();
  for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.setFontSize(8); doc.setTextColor(120); doc.text("Page " + i + " of " + pages + "  ·  portal.highwaydigital.com.au", R, H - 6, { align: "right" }); }
  saveBlob("Service history (detailed) " + localIso() + ".pdf", doc.output("blob"));
}
function jobsReport(jobs) {
  const rows = jobs.map((j) => {
    const det = el("tr", { class: "rdet", hidden: true }, el("td", { colspan: 7 },
      j.src === "invoice" ? el("p", {}, pdfBtn(j.key.slice(4), j.number), " ", el("span", { class: "muted small" }, "Invoice " + j.number + " from FreshBooks")) : null,
      j.notes ? el("p", {}, j.notes) : null, j.detail ? el("pre", { class: "rpre" }, j.detail) : null,
      j.lines.length ? el("table", { class: "tbl sub" }, el("thead", {}, el("tr", {}, el("th", {}, "Item"), el("th", {}, "Description"), el("th", { class: "num" }, "Qty"), el("th", { class: "num" }, "Amount"))),
        el("tbody", {}, ...j.lines.map((l) => el("tr", {}, el("td", { class: "mono" }, l.code), el("td", {}, String(l.desc || "").split("\n")[0]), el("td", { class: "num" }, l.qty), el("td", { class: "num" }, l.amount ? money(l.amount) : ""))))) : null));
    const tr = el("tr", { class: "rrow", tabindex: 0, onclick: () => { det.hidden = !det.hidden; } },
      el("td", { "data-l": "Date" }, fmtDate(j.date)), el("td", { "data-l": "Ref" }, j.ref), el("td", { "data-l": "Customer" }, cName(j.client_id)),
      el("td", { "data-l": "Machine" }, mLabel(j.machine_id) || "—"), el("td", { "data-l": "Type" }, KIND_NAMES[j.kind] || j.kind),
      el("td", { "data-l": "Job" }, j.title), el("td", { class: "num", "data-l": "Amount" }, j.amount ? moneyR(j.amount) : ""));
    return [tr, det];
  }).flat();
  return el("div", { class: "card" },
    el("div", { class: "bhead" }, el("h2", {}, "Service history (" + jobs.length + ")"),
      dlMenu("Service history.csv", () => [["Date", "Ref", "Customer", "Machine", "Type", "Job", "Notes", "Parts", "Amount ex GST"],
        ...jobs.map((j) => [j.date, j.ref, cName(j.client_id), mLabel(j.machine_id), KIND_NAMES[j.kind] || j.kind, j.title, j.notes, j.lines.filter(isPart).map((l) => l.qty + "x " + l.code).join("; "), j.amount.toFixed(2)])],
        { getRows: () => jobsDetailedRows(jobs), pdf: () => jobsDetailedPdf(jobs) })),
    jobs.length ? el("div", { class: "tscroll" }, el("table", { class: "tbl rtbl" }, el("thead", {}, el("tr", {}, ...["Date", "Ref", "Customer", "Machine", "Type", "Job", "Amount"].map((h) => el("th", { class: h === "Amount" ? "num" : null }, h)))), el("tbody", {}, ...rows)))
      : el("p", { class: "muted small" }, "No jobs match these filters."),
    el("p", { class: "muted small" }, "Click a job to see the work notes and every line on it."));
}
function partsReport(jobs) {
  const by = new Map();
  for (const j of jobs) for (const l of j.lines) {
    if (!isPart(l)) continue;
    const k = String(l.code).trim().toUpperCase();
    const p = by.get(k) || { code: l.code, desc: String(l.desc || "").split("\n")[0], qty: 0, orders: 0, spend: 0, customers: new Set(), machines: new Set(), last: "" };
    p.qty += Number(l.qty) || 0; p.orders++; p.spend += Number(l.amount) || 0; p.customers.add(cName(j.client_id)); if (j.machine_id) p.machines.add(mLabel(j.machine_id));
    if (j.date > p.last) p.last = j.date; by.set(k, p);
  }
  const list = [...by.values()].sort((a, b) => b.spend - a.spend || b.qty - a.qty);
  return el("div", { class: "card" },
    el("div", { class: "bhead" }, el("h2", {}, "Parts used (" + list.length + " part numbers)"),
      dlMenu("Parts used.csv", () => [["Part", "Description", "Qty", "Times supplied", "Spend ex GST", "Last supplied", "Customers", "Machines"],
        ...list.map((p) => [p.code, p.desc, p.qty, p.orders, p.spend.toFixed(2), p.last, [...p.customers].join("; "), [...p.machines].join("; ")])])),
    list.length ? el("div", { class: "tscroll" }, el("table", { class: "tbl rtbl" },
      el("thead", {}, el("tr", {}, ...["Part", "Description", "Qty", "Times", "Spend", "Last supplied", "Customers"].map((h) => el("th", { class: ["Qty", "Times", "Spend"].includes(h) ? "num" : null }, h)))),
      el("tbody", {}, ...list.map((p) => el("tr", {}, el("td", { class: "mono", "data-l": "Part" }, p.code), el("td", { "data-l": "Description" }, p.desc), el("td", { class: "num", "data-l": "Qty" }, p.qty),
        el("td", { class: "num", "data-l": "Times" }, p.orders), el("td", { class: "num", "data-l": "Spend" }, moneyR(p.spend)), el("td", { "data-l": "Last" }, fmtDate(p.last)), el("td", { "data-l": "Customers" }, [...p.customers].join(", ")))))))
      : el("p", { class: "muted small" }, "No parts in this period."));
}
function bars(series, fmt) {
  const max = Math.max(1, ...series.map((s) => s[1]));
  return el("div", { class: "rbars" }, ...series.map(([k, n]) => el("div", { class: "rbar", title: monthLbl(k) + ": " + fmt(n) },
    el("span", { class: "rv" }, n ? fmt(n) : ""), el("span", { class: "rb", style: "height:" + Math.round((n / max) * 100) + "%" }), el("span", { class: "rk" }, monthLbl(k)))));
}
function trendsReport(jobs) {
  const months = []; const dated = jobs.filter((j) => j.date);
  if (!dated.length) return el("div", { class: "card" }, el("p", { class: "muted small" }, "No jobs in this period."));
  const first = rep.f.from ? monthKey(rep.f.from) : monthKey(dated[dated.length - 1].date), last = rep.f.to ? monthKey(rep.f.to) : monthKey(localIso());
  let [y, m] = first.split("-").map(Number); const [ly, lm] = last.split("-").map(Number);
  while (y < ly || (y === ly && m <= lm)) { months.push(y + "-" + String(m).padStart(2, "0")); m++; if (m > 12) { m = 1; y++; } if (months.length > 60) break; }
  const per = (fn) => months.map((k) => [k, dated.filter((j) => monthKey(j.date) === k).reduce((s, j) => s + fn(j), 0)]);
  const visits = per((j) => (j.kind === "service" || j.kind === "fault" ? 1 : 0));
  const spend = per((j) => j.amount);
  const byCust = new Map(); for (const j of jobs) { const c = cName(j.client_id); const x = byCust.get(c) || { n: 0, s: 0 }; x.n++; x.s += j.amount; byCust.set(c, x); }
  // Most frequent issues: error codes and repeated words in job titles
  const codes = new Map(); for (const j of jobs) for (const c of String([j.error, j.title, j.notes].join(" ")).match(/\b(?:[A-Z]{1,2}\d{2,4}|\d{3,4}[A-Z]?)\b/g) || []) if (!/^(20\d\d|19\d\d)$/.test(c)) codes.set(c, (codes.get(c) || 0) + 1);
  const topCodes = [...codes.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const half = Math.floor(months.length / 2), a = visits.slice(0, half).reduce((s, x) => s + x[1], 0), b = visits.slice(half).reduce((s, x) => s + x[1], 0);
  return el("div", { class: "stack" },
    el("div", { class: "card" }, el("div", { class: "bhead" }, el("h2", {}, "Service visits and repairs per month"),
      dlMenu("Trends by month", () => [["Month", "Service visits & repairs", "Billed ex GST"], ...months.map((k, i) => [monthLbl(k), visits[i][1], spend[i][1].toFixed(2)])])),
      months.length > 1 ? el("p", { class: "muted small" }, b > a ? `Up: ${b} in the second half of this period against ${a} in the first.` : b < a ? `Down: ${b} in the second half of this period against ${a} in the first.` : "Steady across this period.") : null,
      bars(visits, (n) => String(n))),
    state.hidePrices ? null : el("div", { class: "card" }, el("h2", {}, "Billed per month (ex GST)"), bars(spend, (n) => "$" + Math.round(n).toLocaleString("en-AU"))),
    el("div", { class: "card" }, el("div", { class: "bhead" }, el("h2", {}, "By customer"),
      dlMenu("Jobs by customer", () => [["Customer", "Jobs", "Billed ex GST"], ...[...byCust.entries()].sort((a, b) => b[1].s - a[1].s).map(([c, x]) => [c, x.n, x.s.toFixed(2)])])),
      el("table", { class: "tbl rtbl" }, el("thead", {}, el("tr", {}, el("th", {}, "Customer"), el("th", { class: "num" }, "Jobs"), el("th", { class: "num" }, "Billed ex GST"))),
        el("tbody", {}, ...[...byCust.entries()].sort((a, b) => b[1].s - a[1].s).map(([c, x]) => el("tr", {}, el("td", {}, c), el("td", { class: "num" }, x.n), el("td", { class: "num" }, moneyR(x.s))))))),
    topCodes.length ? el("div", { class: "card" }, el("h2", {}, "Recurring error codes"), el("ul", { class: "links" }, ...topCodes.map(([c, n]) => el("li", {}, el("span", { class: "kind" }, n + "×"), c)))) : null);
}
/* Asset register: every machine in view with its details, warranty, service plan and job count. */
function assetsReport(fleet, jobs) {
  const today = localIso();
  const rows = fleet.slice().sort((a, b) => cName(a.client_id).localeCompare(cName(b.client_id)) || machineName(a).localeCompare(machineName(b))).map((m) => {
    const js = jobs.filter((j) => j.machine_id === m.id);
    const war = m.warranty_end ? (m.warranty_end >= today ? "In warranty to " + fmtDate(m.warranty_end) : "Ended " + fmtDate(m.warranty_end)) : "";
    return { m, n: js.length, last: js.map((j) => j.date).sort().pop() || m.last_visit || "", war, pm: pmStatus(m) };
  });
  const cols = ["Customer", "Brand", "Model", "Serial", "Category", "Location", "Installed", "Warranty", "Firmware", "Ink", "PM every", "Next PM", "PM status", "Jobs", "Last job"];
  const val = (r) => [cName(r.m.client_id), r.m.brand || "", r.m.model || "", r.m.serial || "", r.m.category || "", r.m.location || r.m.site || "", r.m.install_date || "", r.war,
    r.m.firmware || "", [r.m.ink_type, r.m.ink_set].filter(Boolean).join(" "), r.m.pm_interval_months ? r.m.pm_interval_months + " months" : "", r.m.pm_next_due || "", r.pm.label, r.n, r.last];
  return el("div", { class: "card" },
    el("div", { class: "bhead" }, el("h2", {}, "Assets (" + rows.length + ")"),
      dlMenu("Assets.csv", () => [cols, ...rows.map(val)])),
    rows.length ? el("div", { class: "tscroll" }, el("table", { class: "tbl rtbl" },
      el("thead", {}, el("tr", {}, ...["Machine", "Customer", "Location", "Installed", "Warranty", "Service plan", "Jobs", "Last job"].map((h) => el("th", { class: h === "Jobs" ? "num" : null }, h)))),
      el("tbody", {}, ...rows.map((r) => el("tr", { class: "rrow", tabindex: 0, onclick: () => (location.hash = "#machine/" + encodeURIComponent(r.m.id)) },
        el("td", { "data-l": "Machine" }, el("b", {}, machineName(r.m)), el("br"), el("span", { class: "muted small" }, [r.m.serial && "SN " + r.m.serial, r.m.firmware && "FW " + r.m.firmware].filter(Boolean).join(" · "))),
        el("td", { "data-l": "Customer" }, cName(r.m.client_id)), el("td", { "data-l": "Location" }, r.m.location || r.m.site || "—"),
        el("td", { "data-l": "Installed" }, r.m.install_date ? fmtDate(r.m.install_date) : "—"), el("td", { "data-l": "Warranty" }, r.war || "—"),
        el("td", { "data-l": "Service plan" }, r.pm.label ? el("span", { class: "pill " + r.pm.cls }, r.pm.label + (r.m.pm_next_due ? " · " + fmtDate(r.m.pm_next_due) : "")) : "—"),
        el("td", { class: "num", "data-l": "Jobs" }, r.n), el("td", { "data-l": "Last job" }, r.last ? fmtDate(r.last) : "—"))))))
      : el("p", { class: "muted small" }, "No machines match these filters."));
}
/* Staff only: the whole service desk at a glance. */
function deskReport(jobs, fleet) {
  const T = jobs.filter((j) => j.src === "ticket"), INV = jobs.filter((j) => j.src === "invoice");
  const open = T.filter((j) => !["completed", "invoiced", "closed", "cancelled"].includes(j.status));
  const days = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);
  const today = localIso();
  const done = T.filter((j) => j.completed && j.created).map((j) => days(j.created, String(j.completed).slice(0, 10))).filter((d) => d >= 0);
  const avg = done.length ? Math.round(done.reduce((s, d) => s + d, 0) / done.length) : null;
  const age = (j) => days(j.created || j.date, today);
  const count = (arr, fn) => { const m = new Map(); for (const x of arr) { const k = fn(x) || "—"; m.set(k, (m.get(k) || 0) + 1); } return [...m.entries()].sort((a, b) => b[1] - a[1]); };
  const sum = (arr, fn) => { const m = new Map(); for (const x of arr) { const k = fn(x) || "—"; const v = m.get(k) || { n: 0, s: 0 }; v.n++; v.s += x.amount; m.set(k, v); } return [...m.entries()].sort((a, b) => b[1].s - a[1].s); };
  const STN = { new: "New", scheduled: "Scheduled", "in-progress": "In progress", waiting: "Waiting on parts", hold: "On hold", quote: "Quote", completed: "Completed", invoiced: "Invoiced", closed: "Closed (quote expired)" };
  const TYN = (j) => j.subtype === "installation" ? "Installation" : j.subtype === "pm" ? "PM service" : ({ incident: "Incident", request: "Request", problem: "Problem" }[j.type] || j.type);
  const mini = (title, rows, csvName, head) => el("div", { class: "card" },
    el("div", { class: "bhead" }, el("h2", {}, title), csvName ? dlMenu(csvName, () => [head, ...rows.map((r) => r.map((c) => (c && c.textContent != null ? c.textContent : c)))]) : null),
    rows.length ? el("div", { class: "tscroll" }, el("table", { class: "tbl rtbl" }, el("thead", {}, el("tr", {}, ...head.map((h, i) => el("th", { class: i ? "num" : null }, h)))),
      el("tbody", {}, ...rows.map((r) => el("tr", {}, ...r.map((c, i) => el("td", { class: i ? "num" : null }, c))))))) : el("p", { class: "muted small" }, "Nothing in this period."));
  const fleetDue = fleet.filter((m) => ["over", "soon"].includes(pmStatus(m).cls)).sort((a, b) => String(a.pm_next_due || "").localeCompare(String(b.pm_next_due || "")));
  const warSoon = fleet.filter((m) => m.warranty_end && m.warranty_end >= today && days(today, m.warranty_end) <= 90).sort((a, b) => a.warranty_end.localeCompare(b.warranty_end));
  const kp = [[T.length, "Tickets"], [open.length, "Open now"], [open.filter((j) => age(j) > 30).length, "Open over 30 days"], [avg == null ? "—" : avg + " days", "Average time to complete"],
    [INV.length, "Invoices"], [moneyR(INV.reduce((s, j) => s + j.amount, 0)), "Invoiced ex GST"], [fleet.length, "Machines"], [fleetDue.length, "PM due or overdue"]];
  return el("div", { class: "stack" },
    el("div", { class: "stats" }, ...kp.map(([n, l]) => el("div", { class: "stat" }, el("div", { class: "n" }, n), el("div", { class: "l" }, l)))),
    el("div", { class: "rgrid" },
      mini("Tickets by status", count(T, (j) => STN[j.status] || j.status).map(([k, n]) => [k, n]), "Tickets by status.csv", ["Status", "Tickets"]),
      mini("Tickets by type", count(T, TYN).map(([k, n]) => [k, n]), "Tickets by type.csv", ["Type", "Tickets"]),
      mini("Billed to", sum(T, (j) => j.bill_to).map(([k, v]) => [k, v.n, moneyR(v.s)]), "Tickets by bill to.csv", ["Bill to", "Tickets", "Lines ex GST"]),
      mini("How jobs came in", count(T, (j) => ({ phone: "Phone", sms: "Text", email: "Email", godaddy: "GoDaddy booking", portal: "Portal" }[j.channel] || j.channel || "Service desk")).map(([k, n]) => [k, n]), "Tickets by channel.csv", ["Came in by", "Tickets"])),
    mini("Open tickets, oldest first (" + open.length + ")", open.slice().sort((a, b) => age(b) - age(a)).map((j) => [j.ref + " · " + (j.customer || cName(j.client_id)), STN[j.status] || j.status, age(j) + " days", j.bill_to]),
      "Open tickets.csv", ["Ticket", "Status", "Age", "Bill to"]),
    mini("Top customers by invoiced ex GST", sum(INV, (j) => cName(j.client_id)).slice(0, 25).map(([k, v]) => [k, v.n, moneyR(v.s)]), "Invoiced by customer.csv", ["Customer", "Invoices", "Invoiced ex GST"]),
    mini("Jobs by brand", count(jobs.filter((j) => j.machine_id), (j) => (mOf(j.machine_id) || {}).brand).map(([k, n]) => [k, n]), "Jobs by brand.csv", ["Brand", "Jobs"]),
    mini("PM due or overdue (" + fleetDue.length + ")", fleetDue.map((m) => [cName(m.client_id) + " · " + machineName(m) + (m.serial ? " · " + m.serial : ""), pmStatus(m).label, m.pm_next_due ? fmtDate(m.pm_next_due) : "—"]),
      "PM due.csv", ["Machine", "PM status", "Due"]),
    mini("Warranty ending in the next 90 days (" + warSoon.length + ")", warSoon.map((m) => [cName(m.client_id) + " · " + machineName(m) + (m.serial ? " · " + m.serial : ""), fmtDate(m.warranty_end)]),
      "Warranty ending.csv", ["Machine", "Warranty ends"]));
}
function machineReport(jobs, fleet) {
  const files = state.files || [];
  const rows = fleet.map((m) => {
    const js = jobs.filter((j) => j.machine_id === m.id).sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const visits = js.filter((j) => j.kind === "service" || j.kind === "fault");
    const gaps = []; for (let i = 1; i < visits.length; i++) gaps.push((new Date(visits[i].date) - new Date(visits[i - 1].date)) / 86400000);
    const fs = files.filter((x) => x.machine_id === m.id), fw = fs.find((x) => x.fw)?.fw || "";
    const lastLog = fs.filter((x) => x.kind === "log").map((x) => x.param_date || x.modified).sort().pop() || "";
    return { m, n: js.length, visits: visits.length, parts: js.reduce((s, j) => s + j.lines.filter(isPart).reduce((t, l) => t + (Number(l.qty) || 0), 0), 0),
      spend: js.reduce((s, j) => s + j.amount, 0), last: js.length ? js[js.length - 1].date : m.last_visit || "", gap: gaps.length ? Math.round(gaps.reduce((s, g) => s + g, 0) / gaps.length) : null,
      fw, files: fs.length, lastLog, pm: pmStatus(m) };
  }).sort((a, b) => b.spend - a.spend);
  const unmatched = jobs.filter((j) => !j.machine_id).length;
  return el("div", { class: "card" },
    el("div", { class: "bhead" }, el("h2", {}, "Usage by machine (" + rows.length + ")"),
      dlMenu("Usage by machine.csv", () => [["Customer", "Machine", "Serial", "Installed", "Jobs", "Service visits", "Avg days between visits", "Parts fitted", "Billed ex GST", "Last job", "Next PM due", "PM status", "Firmware", "Parameter/log files", "Latest log"],
        ...rows.map((r) => [cName(r.m.client_id), machineName(r.m), r.m.serial || "", r.m.install_date || "", r.n, r.visits, r.gap ?? "", r.parts, r.spend.toFixed(2), r.last, r.m.pm_next_due || "", r.pm.label, r.fw, r.files, r.lastLog])])),
    el("div", { class: "tscroll" }, el("table", { class: "tbl rtbl" },
      el("thead", {}, el("tr", {}, ...["Machine", "Customer", "Jobs", "Visits", "Avg gap", "Parts", "Billed", "Last job", "Service", "Firmware / logs"].map((h) => el("th", { class: ["Jobs", "Visits", "Avg gap", "Parts", "Billed"].includes(h) ? "num" : null }, h)))),
      el("tbody", {}, ...rows.map((r) => el("tr", { class: "rrow", tabindex: 0, onclick: () => (location.hash = "#machine/" + encodeURIComponent(r.m.id)) },
        el("td", { "data-l": "Machine" }, el("b", {}, machineName(r.m)), el("br"), el("span", { class: "muted small" }, r.m.serial ? "SN " + r.m.serial : "")),
        el("td", { "data-l": "Customer" }, cName(r.m.client_id)), el("td", { class: "num", "data-l": "Jobs" }, r.n), el("td", { class: "num", "data-l": "Visits" }, r.visits),
        el("td", { class: "num", "data-l": "Avg gap" }, r.gap == null ? "—" : r.gap + " days"), el("td", { class: "num", "data-l": "Parts" }, r.parts),
        el("td", { class: "num", "data-l": "Billed" }, moneyR(r.spend)), el("td", { "data-l": "Last job" }, fmtDate(r.last)),
        el("td", { "data-l": "Service" }, r.pm.label ? el("span", { class: "pill " + r.pm.cls }, r.pm.label + (r.m.pm_next_due ? " · " + fmtDate(r.m.pm_next_due) : "")) : "—"),
        el("td", { "data-l": "Firmware / logs" }, [r.fw && "FW " + r.fw, r.files ? r.files + " file" + (r.files > 1 ? "s" : "") : "", r.lastLog && "last log " + fmtDate(r.lastLog)].filter(Boolean).join(" · ") || "—")))))),
    el("p", { class: "muted small" }, "Usage figures (print volumes, ink use, running hours) come from the machine logs we save at each service; machines show their latest firmware and log date here. " +
      (unmatched ? unmatched + " job" + (unmatched > 1 ? "s" : "") + " in this period couldn't be tied to a specific machine and count only in the customer totals." : "")));
}

// Vendor logins: pick one or more addresses from the vendor's Outlook contacts (vendor_contacts), or type them, then add them all.
function loginPicker(sup, logins, contacts, note, done) {
  const have = new Set(logins.map((u) => u.email.toLowerCase()));
  const avail = contacts.filter((x) => !have.has(x.email.toLowerCase()));
  const staged = new Map();
  const chips = el("div", { class: "chips", style: "display:flex;flex-wrap:wrap;gap:6px;margin:6px 0" });
  const addBtn = el("button", { class: "btn small", type: "button", disabled: true }, "Add logins");
  const draw = () => {
    chips.replaceChildren(...[...staged].map(([e, n]) => el("span", { class: "pill", style: "display:inline-flex;gap:6px;align-items:center" }, n ? n + " <" + e + ">" : e,
      el("button", { class: "btn ghost small", type: "button", title: "Remove", onclick: () => { staged.delete(e); draw(); } }, "×"))));
    addBtn.disabled = !staged.size; addBtn.textContent = staged.size > 1 ? "Add " + staged.size + " logins" : "Add login";
    [...pick.options].forEach((o) => { if (o.value) o.disabled = staged.has(o.value); });
  };
  const stage = (raw) => {
    let bad = [];
    raw.split(/[\s,;]+/).map((x) => x.trim().toLowerCase().replace(/^<|>$/g, "")).filter(Boolean).forEach((e) => {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return bad.push(e);
      if (have.has(e)) return;
      staged.set(e, contacts.find((x) => x.email.toLowerCase() === e)?.name || "");
    });
    if (bad.length) flash(note, "Not an email address: " + bad.join(", "), false);
    draw();
  };
  const pick = el("select", { class: "field", style: "max-width:340px", onchange: () => { if (pick.value) stage(pick.value); pick.value = ""; } },
    el("option", { value: "" }, avail.length ? "Pick from " + sup.name + " Outlook contacts (" + avail.length + ")…" : "No more Outlook contacts on file"),
    ...avail.map((x) => el("option", { value: x.email }, (x.name ? x.name + " — " : "") + x.email)));
  const dlId = "vc-" + sup.id;
  const typed = el("input", { class: "field", type: "text", list: dlId, placeholder: "or type addresses, separated by commas", style: "max-width:340px",
    onkeydown: (e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); stage(typed.value); typed.value = ""; } },
    onchange: () => { if (/[@].+\./.test(typed.value)) { stage(typed.value); typed.value = ""; } } });
  const dl = el("datalist", { id: dlId }, ...avail.map((x) => el("option", { value: x.email }, x.name || "")));
  addBtn.onclick = async () => {
    addBtn.disabled = true;
    const rows = [...staged].map(([email, n]) => ({ supervisor_id: sup.id, email, full_name: n || null }));
    const { error } = await sb.from("supervisor_access").upsert(rows, { onConflict: "supervisor_id,email", ignoreDuplicates: true });
    if (error) { addBtn.disabled = false; return flash(note, "Logins not added: " + error.message, false); }
    const fresh = rows.filter((r) => !contacts.some((x) => x.email.toLowerCase() === r.email));
    if (fresh.length) await sb.from("vendor_contacts").upsert(fresh.map((r) => ({ supervisor_id: sup.id, email: r.email, name: null, source: "manual" })), { onConflict: "supervisor_id,email", ignoreDuplicates: true });
    done();
  };
  return el("div", {}, el("div", { style: "display:flex;flex-wrap:wrap;gap:8px" }, pick, typed, dl), chips, addBtn);
}

// ---------- staff: manage vendor supervisors ----------
async function renderSupervisorsAdmin(host) {
  const [s, a, c, vcs] = await Promise.all([
    sb.from("supervisors").select("*").order("name"), sb.from("supervisor_access").select("*").order("email"), sb.from("supervisor_clients").select("*"), sb.from("vendor_contacts").select("*").order("name")]);
  if (s.error) { host.replaceChildren(el("p", { class: "msg err" }, "Couldn't load vendor supervisors.")); return; }
  const note = el("span", { class: "saved" });
  const cards = s.data.map((sup) => {
    const logins = a.data.filter((x) => x.supervisor_id === sup.id), custs = c.data.filter((x) => x.supervisor_id === sup.id);
    const pick = el("select", { class: "field" }, el("option", { value: "" }, "Add a customer…"), ...state.clients.filter((x) => !custs.some((y) => y.client_id === x.id)).map((x) => el("option", { value: x.id }, x.name)));
    const sync = el("button", { class: "btn small", type: "button", onclick: async () => {
      sync.disabled = true; sync.textContent = "Reading FreshBooks…";
      const { data, error } = await sb.rpc("staff_sync_supervisor", { p_sup: sup.id });
      sync.disabled = false; sync.textContent = "Update service history from FreshBooks";
      flash(note, error ? "Sync failed: " + error.message : data?.ok ? data.invoices + " invoices read" : "Sync failed: " + (data?.error || ""), !error && data?.ok);
    } }, "Update service history from FreshBooks");
    const inv = sup.scope === "invoiced";
    const onBox = el("input", { type: "checkbox", checked: sup.enabled !== false, onchange: async () => {
      const { error } = await sb.from("supervisors").update({ enabled: onBox.checked }).eq("id", sup.id);
      if (error) { onBox.checked = !onBox.checked; return flash(note, "Not changed", false); }
      flash(note, onBox.checked ? sup.name + " portal access is on" : sup.name + " portal access is off", true);
      if (onBox.checked && inv && !sup.last_sync) sync.click();
    } });
    const KBB = [["mimaki", "Mimaki"], ["mutoh", "Mutoh"], ["gtx", "Brother GTX"], ["epilog", "Epilog"], ["brother", "Brother office"], ["kyocera", "Kyocera office"]];
    const kbSel = new Set(sup.kb_brands || []);
    const kbPick = el("span", { style: "display:inline-flex;flex-wrap:wrap;gap:10px" }, ...KBB.map(([k, l]) => el("label", { class: "small" }, el("input", { type: "checkbox", checked: kbSel.has(k), onchange: async (e) => {
      e.target.checked ? kbSel.add(k) : kbSel.delete(k);
      const { error } = await sb.from("supervisors").update({ kb_brands: [...kbSel] }).eq("id", sup.id);
      if (error) { e.target.checked = !e.target.checked; return flash(note, "Not saved", false); }
      flash(note, kbSel.size ? "Knowledge Base shows " + KBB.filter(([x]) => kbSel.has(x)).map(([, y]) => y).join(", ") : "Knowledge Base shows every brand", true);
    } }), " " + l)));
    const addLogins = loginPicker(sup, logins, (vcs.data || []).filter((x) => x.supervisor_id === sup.id), note, () => renderSupervisorsAdmin(host));
    return el("div", { class: "card", style: "margin-top:12px" + (sup.enabled === false ? ";opacity:.75" : "") },
      el("div", { class: "bhead" }, el("h3", {}, sup.name), el("span", { class: "muted small" }, "Bill to: " + (sup.bill_to || "—") + (sup.last_sync ? " · history updated " + new Date(sup.last_sync).toLocaleString("en-AU") : ""))),
      el("label", { class: "small", style: "display:flex;gap:8px;align-items:center;margin:4px 0 8px" }, onBox, el("b", {}, "Portal access"), el("span", { class: "muted" }, sup.enabled === false ? "off: these logins see nothing" : "on")),
      el("label", { class: "small", style: "display:flex;gap:8px;align-items:center;margin:0 0 8px" }, el("input", { type: "checkbox", checked: sup.reports_access !== false, onchange: async (e) => {
        const on = e.target.checked; const { error } = await sb.from("supervisors").update({ reports_access: on }).eq("id", sup.id);
        if (error) { e.target.checked = !on; return flash(note, "Not changed", false); } flash(note, "Reports " + (on ? "on" : "off") + " for " + sup.name, true); } }),
        el("b", {}, "Reports"), el("span", { class: "muted" }, "assets, usage and service history for jobs billed to " + (sup.bill_to || sup.name) + ", exportable as CSV")),
      el("label", { class: "small", style: "display:flex;gap:8px;align-items:center;margin:0 0 8px" }, el("input", { type: "checkbox", checked: sup.radio_access !== false, onchange: async (e) => {
        const on = e.target.checked; const { error } = await sb.from("supervisors").update({ radio_access: on }).eq("id", sup.id);
        if (error) { e.target.checked = !on; return flash(note, "Not changed", false); } flash(note, "Radio " + (on ? "on" : "off") + " for " + sup.name, true); } }),
        el("b", {}, "Radio"), el("span", { class: "muted" }, "the Radio tab (free internet radio stations)")),
      inv
        ? el("p", { class: "muted small" }, "Vendor logins see every job invoiced to " + (sup.bill_to || sup.name) + ", for any customer: invoices from FreshBooks and service desk jobs with Bill to " + (sup.bill_to || sup.name) + ". They see only those jobs' customers and machines, and get Fleet reports. Adding a login sends nothing.")
        : el("p", { class: "muted small" }, "Supervisor logins see every machine, job and service record for these customers, can log jobs and add machines for them, and get Fleet reports. Adding a login sends nothing."),
      el("h3", {}, "Knowledge Base brands"),
      el("p", { class: "muted small" }, "Brands " + sup.name + " logins see in the Knowledge Base. Untick them all to show every brand."), kbPick,
      el("h3", {}, "Parts Catalogue access"),
      el("p", { class: "muted small" }, "Brands every " + sup.name + " login can see in the Parts Catalogue. Untick them all to remove access."),
      catPicker(sup, "supervisors", sup.name),
      el("h3", {}, "Logins"),
      el("p", { class: "muted small" }, "Only the addresses listed here can sign in as " + sup.name + ". Pick them from " + sup.name + "'s Outlook contacts or type them in; add several at once."),
      el("ul", { class: "links" }, ...logins.map((u) => el("li", { style: "display:flex;flex-wrap:wrap;gap:10px;align-items:center" }, el("span", {}, u.email + (u.full_name ? " (" + u.full_name + ")" : "")),
        el("label", { class: "small", title: "Hide prices on this login's dashboard, machine pages, reports and exports. They can still download the FreshBooks invoice PDFs." },
          el("input", { type: "checkbox", checked: !!u.hide_prices, onchange: async (e) => {
            const on = e.target.checked;
            const { error } = await sb.from("supervisor_access").update({ hide_prices: on }).eq("supervisor_id", sup.id).eq("email", u.email);
            if (error) { e.target.checked = !on; return flash(note, "Not changed", false); }
            u.hide_prices = on; flash(note, (on ? "Prices hidden for " : "Prices shown for ") + u.email, true); } }), " Hide prices"),
        el("label", { class: "small", title: "Show this login the warranty parts returns (faulty parts due back to " + sup.name + " and their status) on their dashboard." },
          el("input", { type: "checkbox", checked: u.warranty_returns !== false, onchange: async (e) => {
            const on = e.target.checked;
            const { error } = await sb.from("supervisor_access").update({ warranty_returns: on }).eq("supervisor_id", sup.id).eq("email", u.email);
            if (error) { e.target.checked = !on; return flash(note, "Not changed", false); }
            u.warranty_returns = on; flash(note, "Warranty returns " + (on ? "shown to " : "hidden from ") + u.email, true); } }), " Warranty returns"),
        el("label", { class: "small", title: "Give this login Log Analysis (maintenance compliance, service visits and parameter changes from machine logs) for the machines they can see." },
          el("input", { type: "checkbox", checked: !!u.log_review, onchange: async (e) => {
            const on = e.target.checked;
            const { error } = await sb.from("supervisor_access").update({ log_review: on }).eq("supervisor_id", sup.id).eq("email", u.email);
            if (error) { e.target.checked = !on; return flash(note, "Not changed", false); }
            u.log_review = on; flash(note, "Log Analysis " + (on ? "on for " : "off for ") + u.email, true); } }), " Log Analysis"),
        el("button", { class: "btn ghost small", type: "button", onclick: async () => { await sb.from("supervisor_access").delete().eq("supervisor_id", sup.id).eq("email", u.email); renderSupervisorsAdmin(host); } }, "Remove")))),
      addLogins,
      ...(inv ? [] : [el("h3", {}, "Customers (" + custs.length + ")"),
      el("ul", { class: "links" }, ...custs.map((x) => el("li", {}, cName(x.client_id), x.match_terms?.length ? el("span", { class: "muted small" }, "  matched on invoices by: " + x.match_terms.join(", ")) : "", " ",
        el("button", { class: "btn ghost small", type: "button", onclick: async () => { await sb.from("supervisor_clients").delete().eq("supervisor_id", sup.id).eq("client_id", x.client_id); renderSupervisorsAdmin(host); } }, "Remove")))),
      el("form", { class: "inline", onsubmit: async (e) => { e.preventDefault(); if (!pick.value) return;
        const cl = state.clients.find((x) => String(x.id) === pick.value);
        const { error } = await sb.from("supervisor_clients").insert({ supervisor_id: sup.id, client_id: Number(pick.value), match_terms: [norm(cl?.name || "")] });
        if (error) return flash(note, "Customer not added", false); renderSupervisorsAdmin(host); } }, pick, el("button", { class: "btn small", type: "submit" }, "Add customer"))]),
      el("p", {}, sync, " ", note));
  });
  host.replaceChildren(el("p", { class: "muted small" }, "Vendors see jobs invoiced to them; supervisors see their contracted customers' whole fleets."), ...cards);
}

// ---------- all jobs for the account: open jobs on My machines, and exports ----------
const JOB_OPEN = (s) => !["completed", "invoiced", "cancelled"].includes(s);
const TSTAT = { new: "Logged", scheduled: "Scheduled", "in-progress": "In progress", waiting: "Waiting on parts / info", quote: "Quote sent", completed: "Completed", invoiced: "Completed", closed: "Closed" };
const jobKind = (t) => t.subtype === "installation" ? "Installation" : t.subtype === "pm" ? "Scheduled service" : t.type === "incident" ? "Fault or repair" : "Request";
const kindName = (k) => ({ service: "Service visit", install: "Installation", parts: "Parts", fault: "Fault or repair", other: "Request" }[k] || k || "");
function labourField(desc, label) {
  const m = String(desc || "").match(new RegExp("^\\s*" + label + "[^:\\n]*:[ \\t]*([\\s\\S]*?)(?=\\n\\s*[A-Z][A-Za-z /()]{2,40}:|$)", "mi"));
  return m ? m[1].trim() : "";
}
async function loadJobs(force) {
  if (state.jobs && !force) return state.jobs;
  const { data, error } = await sb.rpc("my_jobs");
  if (error) throw error;
  const jobs = [];
  const ticketNums = new Set();
  for (const t of data.tickets || []) {
    ticketNums.add(String(t.num));
    jobs.push({ ref: "Job " + t.num, date: t.created, client_id: t.client_id, machine_id: t.machine_id, type: jobKind(t), status: TSTAT[t.status] || t.status, open: JOB_OPEN(t.status),
      scheduled: t.sched_date || "", problem: [t.problem || t.summary, t.error_code && "Error " + t.error_code].filter(Boolean).join(". "),
      work: t.work || "", parts: (t.parts || []).map((p) => (Number(p.qty) || 1) + " x " + p.code + (p.desc ? " " + p.desc : "")).join("; ") });
  }
  for (const r of data.history || []) {
    const labour = (r.lines || []).find((l) => /labou?r|hourly|day rate/i.test(l.code || "")) || {};
    const job = labourField(labour.desc, "Job");
    if (job && ticketNums.has(job.replace(/\D/g, ""))) continue; // already listed from the service desk
    const problem = labourField(labour.desc, "Reported Issue") || r.po || String(labour.desc || "").split("\n")[0] || "";
    const work = labourField(labour.desc, "Work Performed") || (labour.desc && !/Reported Issue|Work Performed/i.test(labour.desc) ? labour.desc : "");
    const parts = (r.lines || []).filter((l) => /\d/.test(l.code || "") && !/\s/.test(String(l.code).trim()) && !/labou?r|callout|delivery|report|flight|hotel|accommodation|car hire|day rate|shipping/i.test(l.code))
      .map((l) => (Number(l.qty) || 1) + " x " + l.code + (l.desc ? " " + String(l.desc).split("\n")[0] : "")).join("; ");
    jobs.push({ ref: "Invoice " + r.number, date: r.issued, client_id: r.client_id, machine_id: r.machine_id, type: kindName(r.kind), status: "Completed", open: false,
      scheduled: labourField(labour.desc, "Date Scheduled"), problem, work, parts });
  }
  for (const j of data.portal || []) if (j.status === "pending")
    jobs.push({ ref: "Portal request", date: String(j.created).slice(0, 10), client_id: j.client_id, machine_id: j.machine_id, type: kindName(j.kind), status: "Waiting for us", open: true,
      scheduled: "", problem: [j.description, j.error_code && "Error " + j.error_code].filter(Boolean).join(". "), work: "", parts: "" });
  jobs.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  state.jobs = jobs;
  return jobs;
}
const machLabel = (id) => { const m = state.machines.find((x) => x.id === id); return m ? machineName(m) + (m.serial ? " (SN " + m.serial + ")" : "") : ""; };

async function renderOpenJobs() {
  const box = $("#openJobs"); if (!box) return;
  if (state.staff) { box.hidden = true; return; }
  box.hidden = false;
  if (!state.jobs) box.replaceChildren(el("h2", {}, "Open jobs"), el("p", { class: "muted small" }, "Loading…"));
  let jobs;
  try { jobs = await loadJobs(); } catch (e) { box.replaceChildren(el("h2", {}, "Open jobs"), el("p", { class: "msg err" }, "Couldn't load your jobs.")); return; }
  const open = jobs.filter((j) => j.open);
  const multi = state.clients.length > 1;
  box.replaceChildren(
    el("div", { class: "bhead" }, el("h2", {}, "Open jobs"), el("span", { class: "pill " + (open.length ? "soon" : "ok") }, open.length ? open.length + " open" : "None open")),
    open.length ? el("div", { class: "tscroll" }, el("table", { class: "tbl rtbl" },
      el("thead", {}, el("tr", {}, ...["Logged", "Job", multi ? "Customer" : null, "Machine", "Type", "Problem / request", "Status", "Scheduled"].filter(Boolean).map((h) => el("th", {}, h)))),
      el("tbody", {}, ...open.map((j) => el("tr", { class: j.machine_id ? "rrow" : null, onclick: j.machine_id ? () => (location.hash = "#machine/" + encodeURIComponent(j.machine_id)) : null },
        el("td", { "data-l": "Logged" }, fmtDate(j.date)), el("td", { "data-l": "Job" }, j.ref),
        multi ? el("td", { "data-l": "Customer" }, clientName(j.client_id)) : null,
        el("td", { "data-l": "Machine" }, machLabel(j.machine_id) || "—"), el("td", { "data-l": "Type" }, j.type),
        el("td", { "data-l": "Problem" }, j.problem || "—"), el("td", { "data-l": "Status" }, el("span", { class: "pill soon" }, j.status)),
        el("td", { "data-l": "Scheduled" }, j.scheduled ? fmtDate(j.scheduled) : "To be arranged"))))))
      : el("p", { class: "muted small" }, "No open jobs right now. Log a job from any machine's page, or book a service."));
}

/* ---------- exports: CSV, Excel, PDF ---------- */
function loadScript(src, test) {
  if (test()) return Promise.resolve();
  return new Promise((ok, no) => { const s = el("script", { src }); s.onload = ok; s.onerror = () => no(new Error("Couldn't load " + src)); document.head.append(s); });
}
function saveBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = el("a", { href: url, download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}
async function exportTable(fmt, base, title, head, rows) {
  [head, rows] = noPrice(head, rows);
  const stamp = localIso(), name = `${base} ${stamp}`;
  if (fmt === "csv") {
    const csv = [head, ...rows].map((r) => r.map((c) => { c = String(c ?? ""); return /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; }).join(",")).join("\r\n");
    return saveBlob(name + ".csv", new Blob(["﻿" + csv], { type: "text/csv" }));
  }
  if (fmt === "xlsx") {
    await loadScript("https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js", () => window.XLSX);
    const ws = XLSX.utils.aoa_to_sheet([head, ...rows]);
    ws["!cols"] = head.map((h, i) => ({ wch: Math.min(60, Math.max(String(h).length, ...rows.map((r) => String(r[i] ?? "").split("\n")[0].length)) + 2) }));
    ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: head.length - 1 } }) };
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, title.slice(0, 31));
    return saveBlob(name + ".xlsx", new Blob([XLSX.write(wb, { bookType: "xlsx", type: "array" })], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  }
  await loadScript("https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js", () => window.jspdf);
  await loadScript("https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js", () => window.jspdf && window.jspdf.jsPDF.API.autoTable);
  const doc = new window.jspdf.jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const who = state.staff ? "Assets" : isSupervisor() ? supName() + (isVendorOnly() ? " jobs" : " fleet") : state.clients.map((c) => c.name).join(", ");
  doc.setFont("helvetica", "bold"); doc.setFontSize(15); doc.text("Highway Digital · " + title, 12, 14);
  doc.setFont("helvetica", "normal"); doc.setFontSize(9.5); doc.setTextColor(90);
  doc.text(`${who}  ·  ${rows.length} rows  ·  exported ${new Date().toLocaleString("en-AU")}  ·  portal.highwaydigital.com.au`, 12, 20);
  doc.autoTable({ startY: 24, head: [head], body: rows.map((r) => r.map((c) => String(c ?? ""))), margin: { left: 10, right: 10 },
    styles: { fontSize: 7.5, cellPadding: 1.6, overflow: "linebreak", valign: "top" }, headStyles: { fillColor: [20, 20, 20], textColor: [232, 185, 35] },
    alternateRowStyles: { fillColor: [246, 246, 246] },
    didDrawPage: (d) => { doc.setFontSize(8); doc.setTextColor(120); doc.text("Page " + doc.internal.getNumberOfPages(), doc.internal.pageSize.getWidth() - 25, doc.internal.pageSize.getHeight() - 6); } });
  saveBlob(name + ".pdf", doc.output("blob"));
}
function machineExportRows() {
  const head = ["Customer", "Brand", "Model", "Serial number", "Category", "Type", "Site", "Location", "Ink set", "Installed", "Warranty ends",
    "Service every (months)", "Last service", "Next service due", "Service status", "Last visit", "Parameter/log files", "Latest firmware", "Machine ID"];
  const rows = state.machines.map((m) => { const fs = filesFor(m); return [clientName(m.client_id), m.brand || "", m.model || "", m.serial || "", m.category || "", m.sub_category || "",
    m.site || "", m.location || "", m.ink_set || "", m.install_date || "", m.warranty_end || "", m.pm_interval_months || "", m.pm_last_done || "", m.pm_next_due || "",
    pmStatus(m).label, m.last_visit || "", fs.length || "", (fs.find((f) => f.fw) || {}).fw || "", m.id]; });
  return [head, rows];
}
async function jobExportRows() {
  if (isSupervisor() && !state.staff && isVendorOnly()) {   // vendors: jobs billed to them, from the Reports data
    const d = await loadReportData();
    const head = ["Date", "Reference", "Customer", "Machine", "Type", "Status", "Job", "Notes", "Work detail", "Parts used", "Amount ex GST"];
    return [head, d.jobs.map((j) => [j.date || "", j.ref, cName(j.client_id), mLabel(j.machine_id), KIND_NAMES[j.kind] || j.kind || "", j.status || "", j.title || "", j.notes || "",
      String(j.detail || ""), j.lines.filter(isPart).map((l) => (Number(l.qty) || 1) + " x " + l.code).join("; "), (Number(j.amount) || 0).toFixed(2)])];
  }
  const jobs = await loadJobs();
  const head = ["Date", "Reference", "Customer", "Machine", "Type", "Status", "Scheduled", "Problem / request", "Work done", "Parts used"];
  return [head, jobs.map((j) => [j.date || "", j.ref, clientName(j.client_id), machLabel(j.machine_id), j.type, j.status, j.scheduled || "", j.problem, j.work, j.parts])];
}
function exportMenu() {
  const msg = el("span", { class: "muted small", role: "status" });
  const go = (what, fmt) => async (e) => {
    e.preventDefault(); dd.open = false; msg.textContent = "Preparing…";
    try {
      const [head, rows] = what === "jobs" ? await jobExportRows() : what === "vinv" ? await vendorInvoiceRows() : machineExportRows();
      const t = what === "jobs" ? ["Highway Digital jobs", "Service jobs"] : what === "vinv" ? ["Highway Digital invoices to " + supName(), "Invoices to " + supName()] : ["Highway Digital machines", "Machines"];
      await exportTable(fmt, t[0], t[1], head, rows);
      msg.textContent = "";
    } catch (er) { msg.textContent = "Export failed: " + (er.message || er); }
  };
  const item = (what, fmt, label) => el("button", { type: "button", class: "xopt", onclick: go(what, fmt) }, label);
  const dd = el("details", { class: "xmenu" }, el("summary", { class: "btn" }, "Export ▾"),
    el("div", { class: "xpanel" },
      el("div", { class: "xhd" }, "Machines (full asset details)"), item("machines", "xlsx", "Excel (.xlsx)"), item("machines", "csv", "CSV"), item("machines", "pdf", "PDF"),
      el("div", { class: "xhd" }, "All jobs (problem and work done)"), item("jobs", "xlsx", "Excel (.xlsx)"), item("jobs", "csv", "CSV"), item("jobs", "pdf", "PDF"),
      ...(isSupervisor() && !state.staff ? [el("div", { class: "xhd" }, "Invoices to " + supName()), item("vinv", "xlsx", "Excel (.xlsx)"), item("vinv", "csv", "CSV"), item("vinv", "pdf", "PDF")] : [])));
  document.addEventListener("click", (e) => { if (dd.open && !dd.contains(e.target)) dd.open = false; });
  return el("span", { class: "xwrap" }, dd, msg);
}

// ---------- "Quote me": fixed-price service + PM kit parts, several machines on one callout ----------
const money2 = (n) => "$" + (Math.round((+n || 0) * 100) / 100).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const STD_LABOUR = 150; // standard hourly rate (ex GST); no PM kit: 1 hour, parts quoted on inspection
// Kit price = hours on site x hourly rate + the kit parts (qty x ex GST). The callout is never in it: it's added once per visit, only for on-site visits.
const kitPartsTotal = (parts) => (parts || []).reduce((s, p) => s + (p.opt || p.ex == null || p.ex === "" || isNaN(+p.ex) ? 0 : Math.max(1, Math.round(+p.qty || 1)) * +p.ex), 0);
const kitPrice = (hours, parts) => Math.round(((+hours || 0) * STD_LABOUR + kitPartsTotal(parts)) * 100) / 100;
const SQ = { open: false, sel: {}, extras: [], parts: null, note: "", onsite: true, prepay: false, date: "" };
// Prepay and Save: pay an annual / 6-month service in advance, for a weekday at least 3 months away, 10% off labour and PM parts.
const PREPAY_PCT = 10;
const ymd = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
function prepayMin() { const d = new Date(); d.setMonth(d.getMonth() + 3); while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1); return ymd(d); }
function prepayMax() { const d = new Date(); d.setMonth(d.getMonth() + 15); return ymd(d); }
function openPrepay(plan, onlyId) {
  SQ.sel = {}; SQ.notice = ""; SQ.prepay = true; SQ.onsite = true; if (!SQ.date || SQ.date < prepayMin()) SQ.date = prepayMin();
  const own = sqMachines().filter((m) => kitFor(m) && (!onlyId || m.id === onlyId));
  if (!own.length) SQ.notice = "Prepay and Save is for machines with an annual or 6-month service kit, and none of the machines on your account has one yet. Contact us and we'll set it up.";
  const noSix = [];
  for (const m of own) { const k = kitFor(m), six = plan === "six" && k.six_fee != null; if (plan === "six" && !six) noSix.push(machineName(m)); SQ.sel[m.id] = { plan: six ? "six" : "annual", remove: sqDefaultRemove(m.id, six ? "six" : "annual") }; }
  if (noSix.length) SQ.notice = "A 6-month service isn't offered for " + noSix.join(", ") + ", so the annual service is selected.";
  SQ.open = true; renderServiceQuote();
}
function kitFor(m) { return (state.kits || {})[m.id] || null; }
function sqMachines() { return state.machines.filter(isOwnMachine); }
// Links: #quote/annual or #quote/six, optionally ?b=<brand>&m=<models, e.g. "JV150 · CJV300"> (from the Parts Catalogue).
const qnorm = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
function openQuoteFromLink(h) {
  const [path, qs] = h.split("?");
  const plan = /six/.test(path) ? "six" : "annual";
  const params = new URLSearchParams(qs || ""), fam = params.get("m") || "", brand = qnorm(params.get("b")).slice(0, 4);
  history.replaceState(null, "", location.pathname + "#machines");
  if (/^prepay/.test(path)) { openPrepay(plan); return; }
  SQ.sel = {}; SQ.notice = ""; SQ.prepay = false;
  const own = sqMachines();
  if (!canQuote() || !own.length) {
    SQ.notice = state.staff ? "Service quotes are for customer logins: customers press Quote me on their machines." : "There are no machines on your account to quote yet. Add a machine first, or contact us for a quote.";
    SQ.open = true; renderServiceQuote(); return;
  }
  let pick;
  if (fam) {
    const toks = fam.split(/[·\/,|]|\band\b/i).map(qnorm).filter((t) => t.length >= 3);
    pick = own.filter((m) => { const mm = qnorm(m.model); if (brand && qnorm(m.brand).slice(0, 4) !== brand) return false;
      return mm.length >= 3 && toks.some((t) => mm.includes(t) || t.includes(mm)); });
    if (!pick.length) SQ.notice = "None of the machines on your account matches " + (params.get("b") ? params.get("b") + " " : "") + fam + ". Tick the machines you'd like quoted below, or contact us for a quote.";
  } else {
    pick = own.filter((m) => kitFor(m));
    if (!pick.length) pick = own;
  }
  const noSix = [];
  for (const m of pick) {
    const k = kitFor(m), six = plan === "six" && k && k.six_fee != null;
    if (plan === "six" && k && !six) noSix.push(machineName(m));
    SQ.sel[m.id] = { plan: six ? "six" : "annual", remove: sqDefaultRemove(m.id, six ? "six" : "annual") };
  }
  if (noSix.length) SQ.notice = (SQ.notice ? SQ.notice + " " : "") + "A 6-month service isn't offered for " + noSix.join(", ") + ", so the annual service is selected.";
  SQ.open = true; renderServiceQuote();
}
// Kit parts can be optional extras (opt: not in the kit price; pre: ticked by default) and/or limited to some models (only: "CJV").
function partFits(p, m) { return !p.only || qnorm(m && m.model).includes(qnorm(p.only)); }
function sqKitParts(mid, plan) {
  const m = state.machines.find((x) => x.id === mid), k = kitFor(m);
  if (!k) return [];   // my_service_kits sends optional extras separately (annual_opts / six_opts), already filtered to this model
  return [...((plan === "six" ? k.six_parts : k.annual_parts) || []), ...((plan === "six" ? k.six_opts : k.annual_opts) || []).map((p) => ({ ...p, opt: true }))];
}
function sqDefaultRemove(mid, plan) {
  const m = state.machines.find((x) => x.id === mid);
  return new Set(sqKitParts(mid, plan).filter((p) => !partFits(p, m) || (p.opt && !p.pre)).map((p) => p.pn));
}
function sqPartsOf(mid) {
  const s = SQ.sel[mid], m = state.machines.find((x) => x.id === mid);
  if (!s || !kitFor(m)) return [];
  return sqKitParts(mid, s.plan).filter((p) => partFits(p, m));
}
function openServiceQuote(mid) {
  if (SQ.prepay) { SQ.prepay = false; SQ.sel = {}; SQ.notice = ""; }
  if (!SQ.sel[mid]) SQ.sel[mid] = { plan: "annual", remove: sqDefaultRemove(mid, "annual") };
  SQ.open = true; renderServiceQuote();
}
function closeServiceQuote() { SQ.open = false; SQ.notice = ""; document.body.classList.remove("sq-lock"); $("#sqLayer")?.remove(); }
function sqTotals() {
  let svc = 0, parts = 0, hrs = 0, n = 0;
  for (const [mid, s] of Object.entries(SQ.sel)) {
    const k = kitFor(state.machines.find((x) => x.id === mid));
    if (!k) { n++; svc += STD_LABOUR; hrs += 1; continue; }
    const h = +(s.plan === "six" ? k.six_hours : k.annual_hours) || 0;
    n++; svc += h * STD_LABOUR; hrs += h;
    for (const p of sqPartsOf(mid)) if (!s.remove.has(p.pn) && p.ex != null) parts += (+p.ex) * (+p.qty || 1);
  }
  for (const x of SQ.extras) parts += x.ex * x.qty;
  return { svc, parts, hrs, n };
}
function renderServiceQuote() {
  let layer = $("#sqLayer");
  if (!layer) {
    layer = el("div", { id: "sqLayer", class: "sq-layer", onclick: (e) => { if (e.target === layer) closeServiceQuote(); } });
    document.body.append(layer); document.body.classList.add("sq-lock");
    document.addEventListener("keydown", function esc(e) { if (e.key === "Escape") { closeServiceQuote(); document.removeEventListener("keydown", esc); } });
  }
  const list = sqMachines();
  const machineBlock = (m) => {
    const k = kitFor(m), s = SQ.sel[m.id], on = !!s;
    const head = el("label", { class: "sq-mhead" },
      el("input", { type: "checkbox", checked: on, onchange: (e) => { if (e.target.checked) SQ.sel[m.id] = { plan: "annual", remove: sqDefaultRemove(m.id, "annual") }; else delete SQ.sel[m.id]; renderServiceQuote(); } }),
      el("span", {}, el("b", {}, machineName(m)), el("span", { class: "muted small" }, " " + [m.serial && "SN " + m.serial, m.location || m.site].filter(Boolean).join(" · "))));
    if (!on) return el("div", { class: "sq-m" }, head);
    if (!k && SQ.prepay) return el("div", { class: "sq-m on" }, head,
      el("p", { class: "sq-warn" }, el("b", {}, "Not available for Prepay and Save. "), "There's no annual or 6-month service kit for this model yet. Untick it, or use Quote me for a standard service quote."));
    if (!k) return el("div", { class: "sq-m on" }, head,
      el("p", { class: "sq-warn" }, el("b", {}, "No PM kit found for this model. "),
        "We'll quote a standard service visit: 1 hour's labour (" + money2(STD_LABOUR) + " + GST, billed hourly for the actual time) plus the callout. All parts required will be quoted on inspection."));
    const parts = sqPartsOf(m.id);
    const planBtn = (val, label, fee, hrs) => el("label", { class: "sq-plan" + (s.plan === val ? " on" : "") },
      el("input", { type: "radio", name: "plan-" + m.id, checked: s.plan === val, onchange: () => { s.plan = val; s.remove = sqDefaultRemove(m.id, val); renderServiceQuote(); } }),
      el("span", {}, el("b", {}, label), el("span", { class: "small" }, " " + money2(fee) + " incl. parts" + (+hrs ? " · " + (+hrs) + " h labour on site" : ""))));
    return el("div", { class: "sq-m on" }, head,
      el("div", { class: "sq-plans" }, planBtn("annual", "Annual service", k.annual_fee, k.annual_hours),
        k.six_fee != null ? planBtn("six", "6-month service", k.six_fee, k.six_hours) : null),
      s.plan === "six" ? el("p", { class: "sq-warn" }, el("b", {}, "Caps, wipers and absorbers only. "),
        "The 6-month service skips the annual PM parts (pumps, dampers, filters and valves). Skipping them can lead to a malfunction, so book the full annual service when you can.") : null,
      parts.length ? el("table", { class: "tbl sub sq-parts" },
        el("thead", {}, el("tr", {}, el("th", {}, ""), el("th", {}, "Part"), el("th", { class: "n" }, "Qty"), el("th", { class: "n" }, "Ex GST"))),
        el("tbody", {}, ...parts.map((p) => {
          const inc = !s.remove.has(p.pn);
          return el("tr", { class: inc ? "" : (p.opt ? "opt-off" : "off") },   // an untaken option isn't "removed", so no strike-through
            el("td", {}, el("input", { type: "checkbox", checked: inc, "aria-label": "Include " + p.name, onchange: (e) => { e.target.checked ? s.remove.delete(p.pn) : s.remove.add(p.pn); renderServiceQuote(); } })),
            el("td", {}, p.opt ? el("span", { class: "pill soon", style: "margin-right:6px" }, "Option") : null, p.name, el("div", { class: "muted small mono" }, [p.pn, p.note].filter(Boolean).join(" · "))),
            el("td", { class: "n" }, p.qty || 1),
            el("td", { class: "n" }, p.ex == null ? "On the quote" : money2(p.ex * (p.qty || 1))));
        }))) : el("p", { class: "muted small" }, "No parts in this kit."),
      parts.some((p) => p.opt) ? el("p", { class: "muted small" }, "Parts marked Option are extras you can tick to add, such as harder cutter blades for reflective, fluorescent or rubber sheet.") : null,
      parts.some((p) => !p.opt && s.remove.has(p.pn)) ? el("p", { class: "muted small" }, "Untick a part to leave it off. Leaving PM parts out can lead to a malfunction.") : null);
  };
  const t = sqTotals();
  const suggest = Object.keys(SQ.sel).length ? sqSuggestBlock() : null;
  const extras = el("div", { class: "sq-extras" },
    el("h3", {}, "Other parts"),
    state.catAccess ? el("div", {},
      el("input", { class: "field", id: "sqSearch", type: "search", placeholder: "Search parts, e.g. wiper, damper, ink filter", oninput: sqSearch }),
      el("div", { id: "sqHits", class: "sq-hits" }),
      SQ.extras.length ? el("table", { class: "tbl sub" }, el("tbody", {}, ...SQ.extras.map((x, i) => el("tr", {},
        el("td", {}, x.name, el("div", { class: "muted small mono" }, x.pn || x.brand)),
        el("td", { class: "n" }, el("input", { class: "field sq-qty", type: "number", min: 1, max: 99, value: x.qty, "aria-label": "Quantity", onchange: (e) => { x.qty = Math.max(1, Math.min(99, Math.round(+e.target.value || 1))); renderServiceQuote(); } })),
        el("td", { class: "n" }, money2(x.ex * x.qty)),
        el("td", {}, el("button", { class: "btn ghost small", type: "button", onclick: () => { SQ.extras.splice(i, 1); renderServiceQuote(); } }, "Remove")))))) : null)
      : el("p", { class: "muted small" }, "To add other parts, ask us to turn on the Parts Catalogue for your account."));
  const msg = el("p", { class: "msg", role: "status" });
  const pp = SQ.prepay, disc = pp ? Math.round((t.svc + t.parts) * PREPAY_PCT) / 100 : 0;
  const go = el("button", { class: "btn primary send", type: "button", disabled: !t.n, onclick: () => (pp ? sendPrepay(go, msg) : sendServiceQuote(go, msg)) }, pp ? "Email me the invoice" : "Email me this quote");
  const dateBox = pp ? el("label", { class: "f sq-date" }, el("span", {}, "Service date* (a weekday at least 3 months from today)"),
    el("input", { class: "field", type: "date", min: prepayMin(), max: prepayMax(), value: SQ.date, onchange: (e) => (SQ.date = e.target.value) })) : null;
  layer.replaceChildren(el("div", { class: "sq-panel", role: "dialog", "aria-modal": "true", "aria-label": "Service quote" },
    el("div", { class: "sq-headrow" }, el("h2", {}, pp ? "Prepay and Save " + PREPAY_PCT + "%" : "Service quote"),
      el("span", { class: "sq-headbtns" },
        el("button", { class: "btn primary small", type: "button", disabled: !t.n, onclick: () => { go.click(); msg.scrollIntoView({ block: "nearest", behavior: "smooth" }); } }, pp ? "Email me the invoice" : "Email me this quote"),
        el("button", { class: "btn ghost", type: "button", "aria-label": "Close", onclick: closeServiceQuote }, "✕"))),
    el("p", { class: "muted small" }, pp
      ? "Limited time offer: pay for your annual or 6-month service now, for a date at least 3 months away, and get " + PREPAY_PCT + "% off the service labour and PM parts (the callout is at the normal rate). We create a FreshBooks invoice and email it to you straight away."
      : "Each service is the labour for the job at our hourly rate plus the PM parts it needs. Tick more machines to service them on the same visit: there's one callout for the whole visit when we come to you. We create the quote and email it to you straight away."),
    dateBox,
    SQ.notice ? el("p", { class: "sq-warn" }, SQ.notice) : null,
    list.length ? el("div", { class: "sq-list" }, ...list.map(machineBlock)) : null,
    suggest,
    extras,
    el("label", { class: "f sq-note" }, el("span", { class: "small muted" }, "Anything we should know? (optional)"),
      el("textarea", { class: "field", rows: 2, maxlength: 1000, oninput: (e) => (SQ.note = e.target.value) }, SQ.note)),
    el("div", { class: "sq-sum" },
      el("div", {}, el("span", {}, "Labour" + (t.hrs ? " (" + t.hrs + " h at " + money2(STD_LABOUR) + "/h)" : "") + (t.n > 1 ? " · " + t.n + " machines" : "")), el("span", {}, money2(t.svc))),
      el("div", {}, el("span", {}, "Parts"), el("span", {}, money2(t.parts))),
      pp ? el("div", { class: "sq-save" }, el("span", {}, "Prepay and Save (" + PREPAY_PCT + "% off labour and parts)"), el("span", {}, "−" + money2(disc))) : null,
      pp ? null : el("label", { class: "chk sq-onsite" }, el("input", { type: "checkbox", checked: SQ.onsite, onchange: (e) => { SQ.onsite = e.target.checked; renderServiceQuote(); } }),
        " We come to you (adds one callout for the visit)"),
      SQ.onsite ? el("div", {}, el("span", {}, "Callout (one for the visit)"), el("span", { class: "small" }, "$80 within 30 km · $125 within 100 km"))
        : el("div", { class: "muted small" }, "No callout: you bring the machine to us, or we arrange it with you."),
      el("div", { class: "sq-tot" }, el("span", {}, pp ? "You pay, before callout" : SQ.onsite ? "Estimate before callout" : "Estimate"), el("b", {}, money2(t.svc + t.parts - disc) + " + GST")),
      t.hrs ? el("div", { class: "muted small" }, "About " + t.hrs + " hours on site in total.") : null,
      el("div", { class: "muted small" }, "Prices are ex GST. Service plan members' parts discount is applied on the quote.")),
    pp ? el("div", { class: "sq-approve" }, el("b", {}, "Pay the invoice to lock in your booking"),
        "This emails you an invoice to pay now. Your service is booked for the date you chose once the invoice is paid, and we'll contact you to confirm the time. The " + PREPAY_PCT + "% saving is already taken off the invoice.")
      : el("div", { class: "sq-approve" }, el("b", {}, "Your approval is needed to go ahead"),
        "This sends you a quote, not an order. Nothing is ordered or booked until you accept the quote, from the quote email or under Estimates on My machines. Once it's accepted we order the parts and you can book the service."),
    go, msg));
}
// Cleaning consumables to suggest alongside a service: swabs, cleaning/maintenance liquid, lint-free wipes.
const SQ_CLEAN = /\b(swabs?|cleaning|clean stick|sticks?|wipes|bemcot|maintenance liquid|flushing foam)\b/i;
const SQ_GENERIC = /\b(swabs?|sticks?|wipes|bemcot)\b/i;
async function sqLoadParts() {
  if (SQ.parts) return SQ.parts;
  try { const r = await fetch("/service/parts", { credentials: "same-origin" }); SQ.parts = (await r.json()).parts || []; } catch (x) { SQ.parts = []; }
  return SQ.parts;
}
function sqSuggestions() {
  const picked = Object.keys(SQ.sel).map((id) => state.machines.find((m) => m.id === id)).filter(Boolean);
  if (!picked.length || !Array.isArray(SQ.parts)) return [];
  const fits = (p) => picked.some((m) => {
    if (qnorm(m.brand).slice(0, 4) !== qnorm(p.brand).slice(0, 4)) return false;
    if (SQ_GENERIC.test(p.name)) return true;
    const mm = qnorm(m.model), toks = String(p.fam || "").split(/[·\/,|]|\band\b/i).map(qnorm).filter((t) => t.length >= 3);
    return mm.length >= 3 && toks.some((t) => mm.includes(t) || t.includes(mm));
  });
  const seen = new Set(), out = [];
  for (const p of SQ.parts) {
    if (!SQ_CLEAN.test(p.name) || /wiper/i.test(p.name) || p.ex == null || !fits(p)) continue;
    const k = p.brand + "|" + p.key; if (seen.has(k) || SQ.extras.some((x) => x.brand === p.brand && x.key === p.key)) continue;
    seen.add(k); out.push(p); if (out.length >= 6) break;
  }
  return out;
}
const SQ_ASK = ["Box of replacement wipers", "Cleaning swabs", "Cleaning solution / maintenance liquid", "Lint-free wipes"];
function sqSuggestBlock() {
  const title = el("h3", {}, "Add cleaning consumables?");
  const intro = el("p", { class: "muted small" }, "A spare box of wipers, swabs, cleaning solution and lint-free wipes keep the print heads and caps clean between services.");
  if (state.catAccess) {
    if (!SQ.parts || !CAT_DATA) { Promise.all([sqLoadParts(), loadCatData()]).then(() => { if (SQ.open) renderServiceQuote(); }); return el("div", { class: "sq-suggest" }, title, el("p", { class: "muted small" }, "Loading suggestions…")); }
    const picked = Object.keys(SQ.sel).map((id) => state.machines.find((m) => m.id === id)).filter(Boolean);
    const inKit = new Set(picked.flatMap((m) => sqPartsOf(m.id).map((p) => p.pn)));
    const wipers = [];
    for (const m of picked) for (const w of wiperBoxesFor(m, CAT_DATA)) {
      if (inKit.has(w.pn) || wipers.some((x) => x.pn === w.pn) || SQ.extras.some((x) => x.brand === w.brand && x.key === w.key)) continue;
      wipers.push({ ...w, forName: machineName(m) });
    }
    const list = sqSuggestions();
    if (!list.length && !wipers.length) return null;
    return el("div", { class: "sq-suggest" }, title, intro,
      wipers.length ? el("div", { class: "sq-hits" }, ...wipers.map((p) => el("button", { class: "sq-hit sq-hit-wiper", type: "button", onclick: () => { SQ.extras.push({ ...p, qty: 1 }); renderServiceQuote(); } },
        el("span", {}, el("b", {}, "Suggested: "), p.name, el("span", { class: "muted small" }, " " + [p.pn, "spare wipers for your " + p.forName].join(" · "))), el("span", { class: "small" }, money2(p.ex) + " +")))) : null,
      el("div", { class: "sq-hits" }, ...list.map((p) => el("button", { class: "sq-hit", type: "button", onclick: () => { SQ.extras.push({ ...p, qty: 1 }); renderServiceQuote(); } },
        el("span", {}, p.name, el("span", { class: "muted small" }, " " + [p.pn, p.fam].filter(Boolean).join(" · "))), el("span", { class: "small" }, money2(p.ex) + " +")))));
  }
  // No Parts Catalogue access: ask for them in the note instead.
  return el("div", { class: "sq-suggest" }, title, intro,
    ...SQ_ASK.map((a) => el("label", { class: "chk" }, el("input", { type: "checkbox", checked: SQ.note.includes(a), onchange: (e) => {
      const lines = SQ.note.split("\n").filter((l) => l.trim() && l.trim() !== "Please add: " + a);
      if (e.target.checked) lines.push("Please add: " + a);
      SQ.note = lines.join("\n"); renderServiceQuote(); } }), " " + a)));
}
async function sqSearch(e) {
  const q = norm(e.target.value).trim(), box = $("#sqHits");
  if (!q || q.length < 2) { box.replaceChildren(); return; }
  if (!SQ.parts) { box.replaceChildren(el("p", { class: "muted small" }, "Loading parts…")); await sqLoadParts(); }
  const words = q.split(/\s+/);
  const hits = SQ.parts.filter((p) => { const h = norm([p.pn, p.name, p.brand, p.fam].join(" ")); return words.every((w) => h.includes(w)); }).slice(0, 12);
  box.replaceChildren(...(hits.length ? hits.map((p) => el("button", { class: "sq-hit", type: "button", onclick: () => {
    const ex = SQ.extras.find((x) => x.brand === p.brand && x.key === p.key);
    if (ex) ex.qty++; else SQ.extras.push({ ...p, qty: 1 });
    renderServiceQuote(); } }, el("span", {}, p.name, el("span", { class: "muted small" }, " " + [p.pn, p.fam].filter(Boolean).join(" · "))), el("span", { class: "small" }, money2(p.ex) + " +"))) : [el("p", { class: "muted small" }, "No parts match.")]));
}
async function sendServiceQuote(btn, msg) {
  const machines = Object.entries(SQ.sel).map(([id, s]) => ({ id, plan: s.plan, remove: [...s.remove], add: sqPartsOf(id).filter((p) => p.opt && !s.remove.has(p.pn)).map((p) => p.pn) }));
  if (!machines.length) return;
  btn.disabled = true; msg.className = "msg"; msg.textContent = "Creating your quote…";
  try {
    const r = await fetch("/service/quote", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ machines, extras: SQ.extras.map((x) => ({ brand: x.brand, key: x.key, qty: x.qty })), note: SQ.note, onsite: SQ.onsite !== false }) });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error(j.error || "Couldn't create the quote.");
    const panel = btn.closest(".sq-panel");
    SQ.sel = {}; SQ.extras = []; SQ.note = ""; SQ.onsite = true;
    panel.replaceChildren(...[el("div", { class: "sq-headrow" }, el("h2", {}, "Quote sent"), el("button", { class: "btn ghost", type: "button", "aria-label": "Close", onclick: closeServiceQuote }, "✕")),
      el("p", {}, "Quote " + (j.number || "") + " for " + money2(j.total) + " inc GST " + (j.sent ? "has been emailed to " + j.email + "." : "has been created. " + (j.error || ""))),
      (j.skipped || []).length ? el("p", { class: "muted small" }, "Some parts couldn't be priced online, so we'll follow up on those.") : null,
      el("div", { class: "sq-approve" }, el("b", {}, "Next step: accept the quote"),
        "Your order can't go ahead until you accept this quote. Open the quote email, or go to Estimates on My machines, and press Accept. Then press Book on the machine to choose a time."),
      el("button", { class: "btn primary", type: "button", onclick: closeServiceQuote }, "Done")].filter(Boolean));
  } catch (e) {
    msg.className = "msg err"; msg.textContent = e.message; btn.disabled = false;
  }
}

async function sendPrepay(btn, msg) {
  const machines = Object.entries(SQ.sel).map(([id, s]) => ({ id, plan: s.plan, remove: [...s.remove], add: sqPartsOf(id).filter((p) => p.opt && !s.remove.has(p.pn)).map((p) => p.pn) }));
  if (!machines.length) return;
  if (!SQ.date) { msg.className = "msg err"; msg.textContent = "Choose the date you'd like the service."; return; }
  btn.disabled = true; msg.className = "msg"; msg.textContent = "Creating your invoice…";
  try {
    const st = await sb.rpc("portal_prepay_start", { p: { machines, extras: SQ.extras.map((x) => ({ brand: x.brand, key: x.key, qty: x.qty })), note: SQ.note, service_date: SQ.date } });
    if (st.error) throw new Error(st.error.message);
    const qid = st.data.quote_id;
    // Price it exactly like "Quote me" (the FreshBooks bridge; nothing is created in FreshBooks by this step).
    await fetch(cfg.supabaseUrl + "/functions/v1/freshbooks/quote", { method: "POST", mode: "no-cors", headers: { "content-type": "text/plain" },
      body: JSON.stringify({ quote_id: qid, token: st.data.token }) }).catch(() => null);
    let inv = null;
    for (let i = 0; i < 25; i++) {
      const r = await sb.rpc("portal_prepay_invoice", { p_quote: qid });
      if (r.error) throw new Error(r.error.message);
      inv = r.data || {};
      if (!inv.pending) break;
      await new Promise((res) => setTimeout(res, 2000));
    }
    if (!inv || inv.pending) throw new Error("Pricing is taking longer than usual. Please try again in a minute, or call us on 1300 880 815.");
    if (!inv.ok) throw new Error(inv.error || "Couldn't create the invoice.");
    msg.textContent = "Emailing your invoice…";
    const f = await sb.rpc("portal_prepay_send", { p_quote: qid });
    if (f.error) throw new Error(f.error.message);
    const j = f.data || {};
    if (!j.ok) throw new Error(j.error || "Couldn't email the invoice.");
    const when = new Date(String(j.service_date) + "T00:00:00").toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    const panel = btn.closest(".sq-panel");
    SQ.sel = {}; SQ.extras = []; SQ.note = ""; SQ.prepay = false;
    panel.replaceChildren(el("div", { class: "sq-headrow" }, el("h2", {}, "Invoice sent"), el("button", { class: "btn ghost", type: "button", "aria-label": "Close", onclick: closeServiceQuote }, "✕")),
      el("p", {}, "Invoice " + (j.number || "") + " for " + money2(j.total) + " inc GST " + (j.sent ? "has been emailed to " + j.email + "." : "has been created. " + (j.error || ""))),
      el("div", { class: "sq-approve" }, el("b", {}, "Next step: pay the invoice"),
        "Pay from the invoice email (or under Invoices on My machines) to lock in your service for " + when + ". We'll contact you to confirm the time."),
      (j.skipped || []).length ? el("p", { class: "muted small" }, "Some parts couldn't be priced online, so we'll follow up on those.") : null,
      el("button", { class: "btn primary", type: "button", onclick: closeServiceQuote }, "Done"));
  } catch (e) {
    msg.className = "msg err"; msg.textContent = String(e.message || e).replace(/^.*?ERROR:\s*/, ""); btn.disabled = false;
  }
}

// ---------- staff: Service kits (annual and 6-month PM kits, fixed prices, hours) ----------
async function renderKits() {
  const v = $("#view-kits");
  if (!state.staff) { v.replaceChildren(); return; }
  v.replaceChildren(el("div", { class: "head" }, el("h1", {}, "PM Kits")), el("p", { class: "muted" }, "Loading…"));
  const [{ data, error }, cov] = await Promise.all([sb.from("service_kits").select("*").order("priority").order("id"), sb.rpc("service_kit_coverage")]);
  if (error) { v.replaceChildren(el("p", { class: "msg err" }, "Couldn't load the kits: " + error.message)); return; }
  const kits = data || [], c = cov?.data || {}, used = c.kits || {};
  const unc = (c.uncovered || []).filter((u) => /^(mim|mut|bro|epi|rol)/i.test(u.brand || ""));
  v.replaceChildren(...[
    el("div", { class: "head" }, el("h1", {}, "PM Kits"),
      el("button", { class: "btn", type: "button", onclick: async () => {
        const { error: e } = await sb.from("service_kits").insert({ name: "New kit", brand: "Mimaki", models: [], priority: 100 });
        if (e) alert(e.message); else renderKits(); } }, "+ New kit")),
    el("p", { class: "muted small" }, "Each kit is the hours on site and the parts for one model family; its price is worked out as hours × " + money2(STD_LABOUR) + " + parts (callout separate, on-site visits only). Customers see ",
      el("b", {}, "Quote me"), " on a machine only when its kit is ", el("b", {}, "approved"),
      ". The 6-month kit is the caps, wipers and absorbers only; leave its hours blank to offer annual only. Part prices are ex GST and are what the quote uses. A callout is added once per visit. Models are matched on letters and digits, so “CJV150” matches CJV150-160; lower priority numbers are checked first."),
    unc.length ? el("details", { class: "kb" }, el("summary", {}, unc.length + " customer models have no kit yet"),
      el("p", { class: "small" }, unc.map((u) => u.brand + " " + (u.model || "(no model)") + " ×" + u.n).join(" · "))) : null,
    ...kits.map((k) => kitCard(k, used[k.id] || 0))].filter(Boolean));
}
/* Parts finder for a kit: the model's parts from the Mimaki price list, a search, the OneDrive parts lists for the
   model (rank A = periodic replacement) and the Mimaki Australia supply page (consumables). Tick parts, then add them. */
function kitFinder(d, key, onAdd) {
  const box = el("div", { class: "kit-finder", hidden: true });
  const models = () => String(Array.isArray(d.models) ? d.models.join(",") : d.models || "").split(",").map((s) => s.trim()).filter(Boolean);
  let rows = [], msg = "", sq = "";
  const status = el("p", { class: "muted small kf-msg" });
  const list = el("div", { class: "kf-list" });
  const say = (m) => { msg = m; status.textContent = m; };
  const merge = (items, src) => {
    for (const it of items) {
      if (!it.pn) continue;
      const ex = rows.find((r) => r.pn === it.pn);
      if (ex) { ex.src = [...new Set([...ex.src, src])]; if (it.rank && !ex.rank) ex.rank = it.rank; if (it.qty > ex.qty) ex.qty = it.qty; if (!ex.name && it.name) ex.name = it.name; if (it.tick) ex.tick = true; if (it.section && !ex.section) ex.section = it.section; }
      else rows.push({ pn: it.pn, name: it.name || "", qty: it.qty || 1, rank: it.rank || "", section: it.section || "", src: [src], tick: !!it.tick, ex: it.ex ?? null, cost: it.cost ?? null });
    }
  };
  const prices = async () => {
    const need = rows.filter((r) => r.ex == null).map((r) => r.pn);
    for (let i = 0; i < need.length; i += 100) {
      const { data } = await sb.from("part_prices").select("pn,name,rrp,cost").in("pn", need.slice(i, i + 100));
      for (const p of data || []) { const r = rows.find((x) => x.pn === p.pn); if (r) { r.ex = p.rrp != null && +p.rrp > 0 ? +p.rrp : null; r.cost = p.cost; if (p.name && (!r.name || r.src.includes("Parts list"))) r.name = p.name; } }
    }
  };
  const draw = () => {
    const inKit = new Set((d[key] || []).map((p) => p.pn));
    const order = (r) => (r.rank === "A" ? 0 : r.tick ? 1 : r.src.includes("Supply page") ? 2 : 3);
    // While searching: only parts that match every word (plus anything ticked), best part-number match first.
    const t = sq.trim().toLowerCase(), words = t.split(/\s+/).filter(Boolean);
    const hit = (r) => { const pn = r.pn.toLowerCase(), nm = String(r.name || "").toLowerCase();
      if (!words.every((w) => (pn + " " + nm).includes(w))) return -1;
      return pn === t ? 0 : pn.startsWith(t) ? 1 : pn.includes(t) ? 2 : nm.startsWith(t) ? 3 : 4; };
    const shown = t
      ? rows.filter((r) => r.tick || hit(r) >= 0).sort((a, b) => ((hit(a) < 0 ? 9 : hit(a)) - (hit(b) < 0 ? 9 : hit(b))) || a.pn.localeCompare(b.pn))
      : rows.slice().sort((a, b) => order(a) - order(b) || a.pn.localeCompare(b.pn));
    const hidden = rows.length - shown.length;
    list.replaceChildren(shown.length ? el("table", { class: "tbl sub kf-tbl" },
      el("thead", {}, el("tr", {}, ...["", "Part no.", "Name", "Qty", "Ex GST", "Found in"].map((h) => el("th", {}, h)))),
      el("tbody", {}, ...shown.map((r) => el("tr", { class: inKit.has(r.pn) ? "off" : "" },
        el("td", {}, inKit.has(r.pn) ? el("span", { class: "small muted" }, "in kit") : el("input", { type: "checkbox", checked: r.tick, onchange: (e) => { r.tick = e.target.checked; } })),
        el("td", { class: "mono small" }, r.pn),
        el("td", {}, r.name || "", r.rank ? el("span", { class: "pill " + (r.rank === "A" ? "ok" : "soon"), title: r.rank === "A" ? "Rank A: periodic replacement" : "Rank " + r.rank }, " " + r.rank) : null,
          r.section ? el("div", { class: "muted small" }, r.section) : null),
        el("td", {}, el("input", { class: "field n kf-qty", type: "number", min: 1, value: r.qty, oninput: (e) => (r.qty = Math.max(1, Math.round(+e.target.value || 1))) })),
        el("td", { class: "n" }, r.ex != null ? money2(r.ex) : el("span", { class: "muted small", title: r.cost != null ? "Mimaki cost " + money2(r.cost) : "" }, r.cost != null ? "cost " + money2(r.cost) : "—")),
        el("td", { class: "muted small" }, r.src.join(", ")))))) : el("p", { class: "muted small" }, t ? "No parts match “" + sq.trim() + "”." : "No parts yet. Search, or scan the parts lists."),
      t && hidden > 0 ? el("p", { class: "muted small" }, hidden + " other part" + (hidden === 1 ? "" : "s") + " hidden while searching. Clear the search to see them.") : "");
  };
  const run = async (label, fn) => { say(label); try { await fn(); await prices(); say(msg === label ? (sq.trim() ? "Showing parts matching “" + sq.trim() + "”. Tick the ones to add." : rows.length + " parts found. Tick the ones to add.") : msg); } catch (e) { say((e && e.message) || "Something went wrong"); } draw(); };
  const tool = async (p) => { const { data, error } = await sb.rpc("staff_kit_tool", { p }); if (error) throw new Error(error.message); if (!data || data.ok === false) throw new Error((data && data.error) || "The tool didn't answer"); return data; };
  const search = el("input", { class: "field", type: "search", placeholder: "Search part no. or name, e.g. wiper, damper, SPA-0271" });
  let timer = 0;
  search.oninput = () => { sq = search.value; draw(); clearTimeout(timer); if (!sq.trim()) { say(rows.length + " parts found. Tick the ones to add."); return; } timer = setTimeout(() => run("Searching…", async () => {
    const { data, error } = await sb.rpc("kit_part_search", { q: search.value, models: models(), lim: 60 });
    if (error) throw new Error(error.message);
    const mk = (p) => ({ pn: p.pn, name: p.name, ex: p.rrp != null && +p.rrp > 0 ? +p.rrp : null, cost: p.cost });
    merge((data || []).filter((p) => p.source !== "Warehousing").map(mk), "Price list");
    merge((data || []).filter((p) => p.source === "Warehousing").map(mk), "Warehousing");
  }), 300); };
  const supply = el("input", { class: "field", type: "url", placeholder: "https://www.mimakiaus.com.au/product/…/supply.html", value: d.supply_url || "", oninput: (e) => (d.supply_url = e.target.value) });
  box.load = () => run("Looking up parts for " + (models().join(", ") || "this kit") + "…", async () => {
    const { data, error } = await sb.rpc("kit_part_search", { q: "", models: models(), lim: 200 });
    if (error) throw new Error(error.message);
    merge((data || []).map((p) => ({ pn: p.pn, name: p.name, ex: p.rrp != null && +p.rrp > 0 ? +p.rrp : null, cost: p.cost })), "Price list");
  });
  box.append(
    el("div", { class: "kf-tools" },
      el("label", { class: "f" }, el("span", { class: "small muted" }, "Search the Mimaki price list and Warehousing parts"), search),
      el("div", { class: "kf-btns" },
        el("button", { class: "btn small", type: "button", onclick: () => run("Scanning OneDrive parts lists for " + models().join(", ") + "…", async () => {
          const f = await tool({ op: "kit_manuals", models: models() });
          const files = (f.files || []).filter((x) => x.score >= 2).slice(0, 3);
          if (!files.length) { msg = "No parts list found in OneDrive for " + models().join(", ") + "."; return; }
          for (const file of files) {
            say("Reading " + file.name + "…");
            const r = await tool({ op: "kit_manual_parts", itemId: file.id });
            merge((r.parts || []).filter((p) => /^(MP-|SP[ABC]?-|SP-|ML|FL)/.test(p.pn)).map((p) => {
              const q = String(p.name || "").match(/\s(\d{1,3})\s*$/);
              return { pn: p.pn, name: String(p.name || "").replace(/\s\d{1,3}\s*$/, "").replace(/\s+(JFX|UJF|UCJV|TxF|CJV|JV|\d{3}).*$/i, "").trim(), qty: q ? +q[1] : 1, rank: p.rank, tick: p.rank === "A" };
            }), "Parts list");
          }
          msg = "Read " + files.map((x) => x.name).join(", ") + ". Rank A parts (periodic replacement) are ticked.";
        }) }, "Scan OneDrive parts lists"),
      )),
    el("div", { class: "kf-tools" },
      el("label", { class: "f" }, el("span", { class: "small muted" }, "Mimaki Australia supply page (consumables)"), supply),
      el("div", { class: "kf-btns" }, el("button", { class: "btn small", type: "button", onclick: () => run("Reading the Mimaki supply page…", async () => {
        if (!/mimakiaus\.com\.au/i.test(supply.value)) throw new Error("Paste the model's supply page link from mimakiaus.com.au first.");
        const r = await tool({ op: "mimaki_supply", url: supply.value.trim() });
        merge((r.items || []).filter((x) => !/ink$|^option/i.test(x.section)).map((x) => ({ pn: x.pn, name: x.name + (x.volume ? " (" + x.volume + ")" : ""), section: x.section, tick: false })), "Supply page");
        msg = (r.items || []).length + " items on the supply page (ink and options left out). Tick the consumables to include.";
      }) }, "Get consumables"))),
    status, list,
    el("div", { class: "kf-foot" },
      el("button", { class: "btn primary small", type: "button", onclick: () => {
        const inKit = new Set((d[key] || []).map((p) => p.pn));
        const pick = rows.filter((r) => r.tick && !inKit.has(r.pn));
        if (!pick.length) { say("Tick at least one part that isn't in the kit yet."); return; }
        onAdd(pick.map((r) => ({ pn: r.pn, name: r.name, qty: r.qty, ex: r.ex, ...(r.ex == null && r.cost != null ? { note: "Mimaki cost " + money2(r.cost) + "; set the price" } : {}) })));
        pick.forEach((r) => (r.tick = false)); say(pick.length + " part" + (pick.length === 1 ? "" : "s") + " added. Save the kit to keep them."); draw();
      } }, "Add ticked parts to this kit"),
      el("button", { class: "btn ghost small", type: "button", onclick: () => (box.hidden = true) }, "Close")));
  return box;
}
function kitCard(k, nMachines) {
  const d = JSON.parse(JSON.stringify(k));
  const note = el("span", { class: "saved" });
  const priceA = el("output", { class: "kit-price" }), priceS = el("output", { class: "kit-price" });
  const recalc = () => {
    const unA = (d.annual_parts || []).filter((p) => p.ex == null || p.ex === "").length, unS = (d.six_parts || []).filter((p) => p.ex == null || p.ex === "").length;
    const show = (box, hours, parts, un, none) => box.replaceChildren(...(none ? [el("span", { class: "muted" }, none)] : [
      el("b", {}, money2(kitPrice(hours, parts))), " ",
      el("span", { class: "muted small" }, (+hours || 0) + " h × " + money2(STD_LABOUR) + " = " + money2((+hours || 0) * STD_LABOUR) + " + parts " + money2(kitPartsTotal(parts)) + (un ? " · " + un + " part" + (un === 1 ? "" : "s") + " not priced yet" : ""))]));
    show(priceA, d.annual_hours, d.annual_parts, unA, (d.annual_hours === "" || d.annual_hours == null) && !kitPartsTotal(d.annual_parts) ? "Add the hours and part prices" : null);
    show(priceS, d.six_hours, d.six_parts, unS, +d.six_hours > 0 ? null : "No 6-month service (enter 6-month hours to offer one)");
  };
  const inp = (key, attrs = {}) => el("input", { class: "field", value: d[key] ?? "", ...attrs, oninput: (e) => { d[key] = e.target.value; recalc(); } });
  const redraw = {};
  const inSix = (pn) => !!pn && (d.six_parts || []).some((x) => String(x.pn).toUpperCase() === String(pn).toUpperCase());
  const setSix = (p, on) => {
    d.six_parts = (d.six_parts || []).filter((x) => String(x.pn).toUpperCase() !== String(p.pn).toUpperCase());
    if (on) d.six_parts.push(JSON.parse(JSON.stringify(p)));
    redraw.six_parts && redraw.six_parts(); recalc();
  };
  const partsEditor = (key, title) => {
    const box = el("div", { class: "kit-pbox" });
    const isA = key === "annual_parts";
    const finder = kitFinder(d, key, (rows) => { for (const r of rows) { const ex = (d[key] = d[key] || []).find((p) => p.pn === r.pn); if (ex) ex.qty = Math.max(+ex.qty || 1, r.qty); else d[key].push(r); } draw(); recalc(); });
    const draw = () => box.replaceChildren(...[el("h4", {}, title),
      el("table", { class: "tbl sub kit-parts" },
        el("thead", {}, el("tr", {}, ...["Part no.", "Name", "Qty", "Ex GST each", "Note", "Option", ...(isA ? ["Also 6-month"] : []), ""].map((h) => el("th", {}, h)))),
        el("tbody", {}, ...(d[key] || []).map((p, i) => el("tr", {},
          el("td", {}, el("input", { class: "field", value: p.pn || "", oninput: (e) => (p.pn = e.target.value.trim()),
            // Typed a part number with no price yet: fill the price (and name) from the Mimaki price list, or Warehousing.
            onchange: async () => { if (!p.pn || (p.ex != null && p.ex !== "")) return;
              const { data } = await sb.rpc("kit_part_search", { q: p.pn, models: [], lim: 1 });
              const hit = (data || [])[0]; if (!hit || String(hit.pn).toUpperCase() !== p.pn.toUpperCase()) return;
              if (hit.rrp != null && +hit.rrp > 0) p.ex = +hit.rrp; if (!p.name && hit.name) p.name = hit.name; draw(); recalc(); } })),
          el("td", {}, el("input", { class: "field", value: p.name || "", oninput: (e) => (p.name = e.target.value) })),
          el("td", {}, el("input", { class: "field n", type: "number", min: 1, value: p.qty ?? 1, oninput: (e) => { p.qty = Math.max(1, Math.round(+e.target.value || 1)); recalc(); } })),
          el("td", {}, el("input", { class: "field n" + (p.ex == null || p.ex === "" ? " need" : ""), type: "number", step: "0.01", min: 0, value: p.ex ?? "", placeholder: "price",
            oninput: (e) => { p.ex = e.target.value === "" ? null : +e.target.value; e.target.classList.toggle("need", e.target.value === ""); recalc(); } })),
          el("td", {}, el("input", { class: "field", value: p.note || "", oninput: (e) => (p.note = e.target.value) })),
          el("td", { class: "kit-six" }, el("label", { title: "Optional extra: not in the kit price; the customer can add it to their quote" + (p.only ? " (only shown for models containing " + p.only + ")" : "") },
            el("input", { type: "checkbox", checked: !!p.opt, "aria-label": "Optional extra", onchange: (e) => { p.opt = e.target.checked; if (!p.opt) delete p.pre; recalc(); } }), " opt" + (p.only ? " · " + p.only : ""))),
          isA ? el("td", { class: "kit-six" }, el("label", { title: "Also fit this part at the 6-month service" },
            el("input", { type: "checkbox", checked: inSix(p.pn), disabled: !p.pn, "aria-label": "Also in the 6-month kit", onchange: (e) => setSix(p, e.target.checked) }), " 6-mo")) : null,
          el("td", {}, el("button", { class: "btn ghost small", type: "button", onclick: () => { d[key].splice(i, 1); draw(); if (!isA && redraw.annual_parts) redraw.annual_parts(); recalc(); } }, "Remove")))))),
      el("div", { class: "kit-addrow" },
        el("button", { class: "btn small", type: "button", onclick: () => { finder.hidden = !finder.hidden; if (!finder.hidden && !finder.dataset.loaded) { finder.dataset.loaded = "1"; finder.load(); } } }, "+ Add part"),
        el("button", { class: "btn ghost small", type: "button", onclick: () => { (d[key] = d[key] || []).push({ pn: "", name: "", qty: 1, ex: null }); draw(); } }, "Blank row")),
      finder,
      key === "six_parts" ? el("button", { class: "btn ghost small", type: "button", onclick: () => {
        const cap = (d.annual_parts || []).filter((p) => /cap|wip|absorb|pad|felt|foam|pouch/i.test(p.name || ""));
        d.six_parts = JSON.parse(JSON.stringify(cap)); draw(); redraw.annual_parts && redraw.annual_parts(); recalc(); } }, "Copy caps / wipers / absorbers from the annual kit") : null].filter(Boolean));
    redraw[key] = draw; draw(); return box;
  };
  queueMicrotask(recalc);
  const approved = el("input", { type: "checkbox", checked: !!d.approved, onchange: (e) => (d.approved = e.target.checked) });
  const save = async (btn) => {
    const num = (x) => (x === "" || x == null ? null : +x);
    const missing = [...(d.annual_parts || []), ...(d.six_parts || [])].filter((p) => !p.pn || p.ex == null || p.ex === "" || isNaN(+p.ex));
    if (d.approved && missing.length) { note.className = "saved msg err"; note.textContent = "Price every part (and give it a part number) before approving: " + missing.map((p) => p.pn || p.name || "blank row").join(", "); return; }
    if (d.approved && num(d.annual_hours) == null) { note.className = "saved msg err"; note.textContent = "Add the annual hours before approving."; return; }
    const clean = (arr) => (arr || []).filter((p) => p.pn || p.name).map((p) => ({ pn: String(p.pn || "").trim(), name: String(p.name || "").trim(), qty: Math.max(1, Math.round(+p.qty || 1)), ex: p.ex == null || p.ex === "" ? null : Math.round(+p.ex * 100) / 100, ...(p.note ? { note: String(p.note) } : {}), ...(p.opt ? { opt: true } : {}), ...(p.opt && p.pre ? { pre: true } : {}), ...(p.only ? { only: String(p.only) } : {}) }));
    const row = { name: String(d.name || "").trim() || "Kit", brand: String(d.brand || "").trim(), priority: Math.round(+d.priority || 100),
      models: String(Array.isArray(d.models) ? d.models.join(",") : d.models || "").split(",").map((s) => s.trim()).filter((s, i, a) => s || a.length === 1),
      exclude: String(Array.isArray(d.exclude) ? d.exclude.join(",") : d.exclude || "").split(",").map((s) => s.trim()).filter(Boolean),
      annual_fee: kitPrice(d.annual_hours, d.annual_parts), six_fee: +d.six_hours > 0 ? kitPrice(d.six_hours, d.six_parts) : null, // the database works these out too
      annual_hours: num(d.annual_hours), six_hours: num(d.six_hours),
      annual_parts: clean(d.annual_parts), six_parts: clean(d.six_parts), approved: !!d.approved, notes: d.notes || null, supply_url: String(d.supply_url || "").trim() || null,
      updated_at: new Date().toISOString(), updated_by: state.user?.email || null };
    if (!row.models.length) row.models = [""];
    btn.disabled = true; note.className = "saved"; note.textContent = "Saving…";
    const { error } = await sb.from("service_kits").update(row).eq("id", k.id);
    btn.disabled = false;
    if (error) { note.className = "saved msg err"; note.textContent = "Not saved: " + error.message; return; }
    const { data: fresh } = await sb.from("service_kits").select("annual_fee,six_fee").eq("id", k.id).maybeSingle();
    Object.assign(k, row, fresh || {}); note.className = "saved"; note.textContent = "Saved";
    summary.replaceChildren(...summaryBits(k, nMachines));
  };
  const summary = el("summary", {}, ...summaryBits(k, nMachines));
  const delBox = el("span", {});
  const askDelete = () => delBox.replaceChildren(el("span", { class: "small" }, "Delete this kit for good? "),
    el("button", { class: "btn danger small", type: "button", onclick: async () => { const { error } = await sb.from("service_kits").delete().eq("id", k.id); if (error) note.textContent = error.message; else renderKits(); } }, "Yes, delete"),
    el("button", { class: "btn ghost small", type: "button", onclick: () => delBox.replaceChildren() }, "No"));
  return el("details", { class: "kb kitcard" }, summary,
    el("div", { class: "fgrid kit-grid" },
      el("label", { class: "f" }, "Kit name", inp("name")),
      el("label", { class: "f" }, "Brand", inp("brand")),
      el("label", { class: "f" }, "Models (comma separated)", el("input", { class: "field", value: (d.models || []).join(", "), oninput: (e) => (d.models = e.target.value) })),
      el("label", { class: "f" }, "Not these models", el("input", { class: "field", value: (d.exclude || []).join(", "), oninput: (e) => (d.exclude = e.target.value) })),
      el("label", { class: "f" }, "Priority", inp("priority", { type: "number" })),
      el("label", { class: "f" }, "Annual service hours on site", inp("annual_hours", { type: "number", step: "0.5", min: 0, placeholder: "e.g. 3" })),
      el("div", { class: "f" }, el("span", {}, "Annual service price (ex GST, worked out)"), priceA),
      el("label", { class: "f" }, "6-month service hours on site (blank = none)", inp("six_hours", { type: "number", step: "0.5", min: 0, placeholder: "e.g. 1.5" })),
      el("div", { class: "f" }, el("span", {}, "6-month service price (ex GST, worked out)"), priceS)),
    el("p", { class: "muted small" }, "Prices are hours × " + money2(STD_LABOUR) + " per hour + the kit parts below. The callout isn't included: it's added once per visit, only when the customer wants us on site."),
    partsEditor("annual_parts", "Annual PM kit"),
    partsEditor("six_parts", "6-month kit (caps, wipers, absorbers)"),
    el("label", { class: "f" }, el("span", { class: "small muted" }, "Notes (staff only)"), el("textarea", { class: "field", rows: 2, oninput: (e) => (d.notes = e.target.value) }, d.notes || "")),
    k.source ? el("p", { class: "muted small" }, "Source: " + k.source) : null,
    el("div", { class: "kit-actions" },
      el("label", { class: "chk" }, approved, " Approved: customers can get this quote"),
      el("button", { class: "btn primary", type: "button", onclick: (e) => save(e.currentTarget) }, "Save"), note,
      el("button", { class: "btn ghost small", type: "button", onclick: askDelete }, "Delete kit"), delBox));
}
function summaryBits(k, n) {
  const priced = [...(k.annual_parts || []), ...(k.six_parts || [])].every((p) => p.ex != null);
  return [el("b", {}, k.name), " ",
    el("span", { class: "pill " + (k.approved ? "ok" : "soon") }, k.approved ? "Approved" : "Draft"), " ",
    el("span", { class: "muted small" }, [money2(k.annual_fee) + " annual" + (k.annual_hours ? " · " + k.annual_hours + " h" : " · hours not set"),
      k.six_fee != null ? money2(k.six_fee) + " 6-month" + (k.six_hours ? " · " + k.six_hours + " h" : "") : "no 6-month",
      (k.annual_parts || []).length + " annual parts", priced ? null : "some parts unpriced", n + " customer machine" + (n === 1 ? "" : "s")].filter(Boolean).join(" · "))];
}

// ---------- routing ----------
function route() {
  if (!state.user) return;
  const h = location.hash.replace(/^#/, "") || "machines";
  if (h === "signout") { signOut(); return; }
  // App-only logins have no machines or booking: send them to their first app.
  if (state.appsOnly && !state.staff && (state.fluteAccess || state.vectorAccess)) { location.replace(state.fluteAccess ? "/flute/" : "/vector/"); return; }
  const top = h.split("/")[0];
  logView(top.replace(/\?.*$/, "") || "machines");
  window.HDNav?.setActive(navHost(), top === "machine" || top === "add-machine" || top.startsWith("quote") || top.startsWith("prepay") ? "machines" : top === "reports" ? "reports" : top === "kb" ? "intranet" : top === "tickets" ? "tickets" : top === "book" ? "contact" : top);
  if (h === "book" || h.startsWith("book/")) { show("view-book"); renderBook(decodeURIComponent(h.slice(5))); }
  else if (h.startsWith("machine/")) { show("view-machine"); renderMachine(decodeURIComponent(h.slice(8))); }
  else if (h === "add-machine") { show("view-add"); renderAddMachine(); }
  else if (h === "reports") { show("view-reports"); renderReports(); }
  else if (h === "kb" && state.intranet) { show("view-kb"); renderKb(); }
  else if ((h === "tickets" || h.startsWith("tickets/")) && state.intranet) { show("view-tickets"); renderTickets(decodeURIComponent(h.slice(8))); }
  else if (h === "customers" && state.staff) { show("view-customers"); renderCustomers(); }
  else if (h === "service-kits" && state.staff) { show("view-kits"); renderKits(); }
  else if (h === "contact") { show("view-contact"); renderContact(); }
  else if (h === "quote" || h.startsWith("quote/") || h.startsWith("quote?") || h.startsWith("prepay")) { show("view-machines"); renderMachines(); openQuoteFromLink(h); }
  else { show("view-machines"); renderMachines(); }
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", route);
$("#machineSearch").addEventListener("input", renderMachines);
["#mfCust", "#mfBrand", "#mfModel"].forEach((id) => $(id).addEventListener("change", renderMachines));
$("#mfClear").addEventListener("click", () => { $("#machineSearch").value = ""; $("#mfCust").value = ""; $("#mfBrand").value = ""; $("#mfModel").value = ""; renderMachines(); $("#machineSearch").focus(); });
// keep the filter bar just under the menu: track the menu's height
{ const setNavH = () => { const n = document.getElementById("hd-nav"); document.documentElement.style.setProperty("--navh", (n && getComputedStyle(n).position === "sticky" ? n.offsetHeight : 0) + "px"); };
  addEventListener("resize", setNavH); setTimeout(setNavH, 300); setInterval(setNavH, 3000); }
$("#kbSearch").addEventListener("input", renderKb);
$("#tkSearch").addEventListener("input", () => renderTickets());
["#tkStatus", "#tkType", "#tkSort"].forEach((id) => $(id).addEventListener("change", () => renderTickets()));
$("#tkReload").addEventListener("click", async () => { tkCache = null; await renderTickets(); });
$("#custSearch").addEventListener("input", renderCustomers);

/* Vendors and supervisors: every change asks first. Clicks on action buttons and ticks of any box inside #supAdmin are held,
   a confirmation shows what's about to change, and only a "Yes" lets the original action run. Buttons that only stage
   something on screen (the × on a picked address, Cancel) are marked data-noconfirm. */
function askConfirm(title, detail, yes = "Yes, change it") {
  return new Promise((done) => {
    const dlg = el("dialog", { class: "confirm-dlg", "aria-labelledby": "cfT" });
    const close = (v) => { dlg.close(); dlg.remove(); done(v); };
    dlg.append(el("h3", { id: "cfT" }, title), detail ? el("p", { class: "muted" }, detail) : null,
      el("div", { class: "cf-btns" }, el("button", { class: "btn ghost", type: "button", onclick: () => close(false) }, "Cancel"),
        el("button", { class: "btn primary", type: "button", onclick: () => close(true) }, yes)));
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(false); });
    document.body.append(dlg); dlg.showModal(); dlg.querySelector(".btn.primary").focus();
  });
}
(() => {
  const host = $("#supAdmin"); if (!host) return;
  const pass = new WeakSet();
  const cardName = (n) => n.closest(".card")?.querySelector("h3")?.textContent || "this vendor";
  const labelOf = (n) => (n.closest("label")?.textContent || n.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
  host.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || !host.contains(b) || b.disabled || b.hasAttribute("data-noconfirm") || pass.has(b)) { if (b) pass.delete(b); return; }
    if (b.closest(".chips") || b.closest("dialog")) return;   // staging × on picked addresses
    e.preventDefault(); e.stopImmediatePropagation();
    const what = b.textContent.trim(), li = b.closest("li");
    const detail = /^remove$/i.test(what) && li ? "Remove " + li.firstChild.textContent.trim() + " from " + cardName(b) + "?"
      : what + " for " + cardName(b) + "?";
    askConfirm("Confirm change", detail, /^remove$/i.test(what) ? "Yes, remove" : "Yes, go ahead").then((ok) => { if (ok) { pass.add(b); if (b.type === "submit" && b.form) pass.add(b.form); b.click(); } });
  }, true);
  host.addEventListener("change", (e) => {
    const c = e.target;
    if (!(c instanceof HTMLInputElement) || c.type !== "checkbox" || pass.has(c)) { if (c) pass.delete(c); return; }
    e.stopImmediatePropagation();
    const on = c.checked; c.checked = !on;   // put it back until confirmed
    const lbl = labelOf(c) || "this setting";
    askConfirm("Confirm change", (on ? "Turn on " : "Turn off ") + "“" + lbl.slice(0, 120) + "” for " + cardName(c) + "?").then((ok) => {
      if (!ok) return; c.checked = on; pass.add(c); c.dispatchEvent(new Event("change", { bubbles: true })); });
  }, true);
  // Pressing Enter in a form submits without a click: hold that too.
  host.addEventListener("submit", (e) => {
    const f = e.target; if (pass.has(f)) { pass.delete(f); return; }
    e.preventDefault(); e.stopImmediatePropagation();
    askConfirm("Confirm change", "Save this change for " + cardName(f) + "?", "Yes, save").then((ok) => { if (ok) { pass.add(f); f.requestSubmit(); } });
  }, true);
})();

// ---------- view counter (one per page load, shown in the footer) ----------
sb.rpc("count_view", { p: "home" }).then(({ data }) => {
  if (typeof data !== "number" && typeof data !== "string") return;
  const v = $("#viewCount");
  v.textContent = "Views: " + Number(data).toLocaleString("en-AU");
  v.hidden = false;
});

// ---------- boot ----------
async function boot() {
  $("#contactEmail").textContent = cfg.contactEmail;
  $("#contactEmail").href = "mailto:" + cfg.contactEmail;
  $("#bookingLink").href = cfg.bookingUrl;
  $("#siteLink").href = cfg.websiteUrl;
  if (!state.user) {
    const { data } = await sb.auth.getSession();
    state.user = data.session?.user || null;
  }
  if (!state.user) {
    if (location.hash === "#signout") history.replaceState(null, "", location.pathname);
    drawNav(); show("login"); return;
  }
  drawNav(); show("loading");
  try {
    await loadCore();
    const { data: sd } = await sb.auth.getSession();
    setAccessCookie(sd.session);
    let nx = null; try { nx = localStorage.getItem("hd_next"); localStorage.removeItem("hd_next"); } catch (e) {}
    if (okNext(nx)) { location.replace(nx); return; }
    route();
  }
  catch (e) {
    show("view-machines");
    $("#machineList").replaceChildren(el("div", { class: "card empty" }, "Something went wrong loading your machines. Please try again shortly."));
  }
}
boot();
