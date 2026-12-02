// Highway Service Desk: email one FreshBooks estimate (PDF attached) when staff choose "Email to customer" (op estimate_send),
// and set the discount % on a just-created draft invoice/estimate (op doc_discount).
// Reached only through fbw.call() (op estimate_send), which holds the bridge key. Shares the FreshBooks
// connection (fbw.conn) with the "freshbooks" bridge function and refreshes it the same way.
// Deployed with verify_jwt=false (the x-hsd-key check below is the auth).
import postgres from "npm:postgres@3.4.4";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });
const env = (k: string) => Deno.env.get(k) ?? "";
const FB_ID = env("FRESHBOOKS_CLIENT_ID"), FB_SECRET = env("FRESHBOOKS_CLIENT_SECRET");
const FB_REDIRECT = "https://sfuuzcgwbbhdjqzrchvv.supabase.co/functions/v1/freshbooks/callback";
const FB_API = "https://api.freshbooks.com";
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

async function fbToken(body: Record<string, string>) {
  const r = await fetch(FB_API + "/auth/oauth/token", {
    method: "POST", headers: { "content-type": "application/json", "Api-Version": "alpha" },
    body: JSON.stringify({ client_id: FB_ID, client_secret: FB_SECRET, redirect_uri: FB_REDIRECT, ...body }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("FreshBooks token error: " + (j.error_description || j.error || r.status));
  return j;
}
async function token() {
  return await sql.begin(async (tx) => {
    const [c] = await tx`select * from fbw.conn where provider='freshbooks' for update`;
    if (!c || !c.refresh_token) throw new Error("not_connected:freshbooks");
    if (c.access_token && c.expires_at && new Date(c.expires_at).getTime() - Date.now() > 120000) return c;
    const t = await fbToken({ grant_type: "refresh_token", refresh_token: c.refresh_token });
    const [n] = await tx`update fbw.conn set access_token=${t.access_token}, refresh_token=${t.refresh_token || c.refresh_token},
      expires_at=${new Date(Date.now() + (t.expires_in || 3600) * 1000)}, last_error=null where provider='freshbooks' returning *`;
    return n;
  });
}
async function sendEstimate(d: any) {
  const id = parseInt(d.id, 10); if (!id) throw new Error("No estimate to send");
  const to = [].concat(d.to || []).map((x: any) => String(x).trim()).filter((x: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)).slice(0, 5);
  if (!to.length) return { ok: false, error: "No valid email address" };
  const c = await token();
  const r = await fetch(`${FB_API}/accounting/account/${c.account_id}/estimates/estimates/${id}`, {
    method: "PUT", headers: { "content-type": "application/json", "Api-Version": "alpha", authorization: "Bearer " + c.access_token },
    body: JSON.stringify({ estimate: { action_email: true, email_recipients: to, email_include_pdf: true } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const errs = j?.response?.errors || j?.errors;
    throw new Error(`FreshBooks ${r.status}: ` + (Array.isArray(errs) ? errs.map((e: any) => e.message || e.errno).join("; ") : (j.message || r.statusText)));
  }
  const x = j?.response?.result?.estimate || {};
  await sql`insert into fbw.log(op,ref,ok,fb_id,fb_number,detail) values ('estimate_send',${d.ref || null},true,${String(id)},${String(x.estimate_number ?? "")},${sql.json({ to })})`;
  return { ok: true, id: String(id), number: String(x.estimate_number ?? ""), status: x.v3_status || x.ui_status || null, sentTo: to };
}

/* Discount % on a FreshBooks draft invoice or estimate (FreshBooks applies it to the subtotal, before tax).
   Called right after the service desk creates the draft; never sends anything. */
async function docDiscount(d: any) {
  const kind = d.kind === "invoice" ? "invoice" : d.kind === "estimate" ? "estimate" : "";
  const id = parseInt(d.id, 10); if (!kind || !id) throw new Error("No draft to discount");
  const pct = Math.round(Math.min(100, Math.max(0, +d.pct || 0)) * 100) / 100;
  const c = await token();
  const path = kind === "invoice" ? "invoices/invoices" : "estimates/estimates";
  const r = await fetch(`${FB_API}/accounting/account/${c.account_id}/${path}/${id}`, {
    method: "PUT", headers: { "content-type": "application/json", "Api-Version": "alpha", authorization: "Bearer " + c.access_token },
    body: JSON.stringify({ [kind]: { discount_value: String(pct) } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const errs = j?.response?.errors || j?.errors;
    throw new Error(`FreshBooks ${r.status}: ` + (Array.isArray(errs) ? errs.map((e: any) => e.message || e.errno).join("; ") : (j.message || r.statusText)));
  }
  const x = j?.response?.result?.[kind] || {};
  await sql`insert into fbw.log(op,ref,ok,fb_id,fb_number,total,detail) values ('doc_discount',${d.ref || null},true,${String(id)},${String(x.invoice_number ?? x.estimate_number ?? "")},${x.amount?.amount ?? null},${sql.json({ kind, pct })})`;
  return { ok: true, id: String(id), pct, total: x.amount?.amount ?? null };
}

/* Invoice number = the service desk ticket number (HSD-1001052), the customer's PO in Reference, and the due date
   from the client's payment terms (public.invoice_terms; 7 days for a new client; Avery: last day of next month).
   Called right after the desk creates a draft invoice. If FreshBooks already has that number, the next free
   "-2", "-3"… is used. Never sends anything. */
async function docNumber(d: any) {
  const kind = d.kind === "estimate" ? "estimate" : "invoice";
  const id = parseInt(d.id, 10); if (!id) throw new Error("No draft to number");
  const base = String(d.number || "").trim().slice(0, 22); if (!base) throw new Error("No ticket number");
  const c = await token();
  const path = kind === "invoice" ? "invoices/invoices" : "estimates/estimates";
  const field = kind === "invoice" ? "invoice_number" : "estimate_number";
  const start = Math.max(1, parseInt(d.start, 10) || 1);
  const extra: Record<string, unknown> = {};
  if (d.po != null && String(d.po).trim()) extra.po_number = String(d.po).trim().slice(0, 30);
  const cid = parseInt(d.clientId, 10);
  if (kind === "invoice" && cid) { const [t] = await sql`select public.invoice_due_days(${cid}) as n`; if (t && t.n != null) extra.due_offset_days = Number(t.n); }
  // Standard payment terms and bank details on every invoice (FreshBooks "Terms"); text kept in fbw.settings.invoice_terms.
  if (kind === "invoice") { const [w] = await sql`select v from fbw.settings where k='invoice_terms'`; if (w && String(w.v || "").trim()) extra.terms = String(w.v).slice(0, 4000); }
  const put = async (body: Record<string, unknown>) => {
    const r = await fetch(`${FB_API}/accounting/account/${c.account_id}/${path}/${id}`, {
      method: "PUT", headers: { "content-type": "application/json", "Api-Version": "alpha", authorization: "Bearer " + c.access_token },
      body: JSON.stringify({ [kind]: body }),
    });
    const j = await r.json().catch(() => ({}));
    const errs = j?.response?.errors || j?.errors;
    return { ok: r.ok, x: j?.response?.result?.[kind] || {}, err: r.ok ? "" : `FreshBooks ${r.status}: ` + (Array.isArray(errs) ? errs.map((e: any) => e.message || e.errno).join("; ") : (j.message || r.statusText)) };
  };
  const done = async (x: any, numErr: string) => {
    const got = String(x[field] ?? "");
    await sql`insert into fbw.log(op,ref,ok,fb_id,fb_number,detail) values ('doc_number',${d.ref || null},${!numErr},${String(id)},${got},${sql.json({ kind, po: x.po_number ?? null, due: x.due_date ?? null, due_days: x.due_offset_days ?? null, numErr: numErr || null })})`;
    return { ok: true, id: String(id), number: got, po: x.po_number ?? null, due: x.due_date ?? null, dueDays: x.due_offset_days ?? extra.due_offset_days ?? null, numberError: numErr || undefined };
  };
  let last = "";
  for (let n = start; n < start + 6; n++) {
    const num = n === 1 ? base : `${base}-${n}`;
    const r = await put({ ...extra, [field]: num });
    if (r.ok) return await done(r.x, "");
    last = r.err;
    if (!/number|exist|unique|taken|duplicate/i.test(last)) break;   // only retry when the number is the problem
  }
  // The number wasn't taken: still set the PO and due date.
  if (Object.keys(extra).length) { const r = await put(extra); if (r.ok) return await done(r.x, last || "number not accepted"); }
  throw new Error(last || "FreshBooks didn't take the number");
}

/* Set the rate of a FreshBooks item/service, found by its exact name (e.g. "Professional Services").
   Only the unit cost changes; name, description and taxes stay as they are. */
async function itemRate(d: any) {
  const name = String(d.name || "").trim(); const rate = Math.round((+d.rate || 0) * 100) / 100;
  if (!name || !(rate > 0)) throw new Error("Need an item name and a rate above zero");
  const c = await token();
  const h = { "content-type": "application/json", "Api-Version": "alpha", authorization: "Bearer " + c.access_token };
  // FreshBooks ignores a name search on items, so read the catalogue page by page and match the exact name.
  const items: any[] = [];
  for (let page = 1; page <= 30; page++) {
    const s = await fetch(`${FB_API}/accounting/account/${c.account_id}/items/items?per_page=100&page=${page}`, { headers: h });
    const res = (await s.json().catch(() => ({})))?.response?.result || {};
    for (const x of res.items || []) if (String(x.name || "").trim().toLowerCase() === name.toLowerCase() && !x.vis_state) items.push(x);
    if (!res.pages || page >= res.pages) break;
  }
  if (!items.length) return await serviceRate(c, h, name, rate);   // "Professional Services" etc. are FreshBooks services, not items
  if (items.length !== 1) throw new Error(`${items.length} FreshBooks items are called "${name}"`);
  const it = items[0], was = it.unit_cost?.amount ?? null;
  const r = await fetch(`${FB_API}/accounting/account/${c.account_id}/items/items/${it.id}`, {
    method: "PUT", headers: h, body: JSON.stringify({ item: { unit_cost: { amount: rate.toFixed(2), code: it.unit_cost?.code || "AUD" } } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const errs = j?.response?.errors || j?.errors; throw new Error(`FreshBooks ${r.status}: ` + (Array.isArray(errs) ? errs.map((e: any) => e.message || e.errno).join("; ") : (j.message || r.statusText))); }
  const x = j?.response?.result?.item || {};
  await sql`insert into fbw.log(op,ref,ok,fb_id,detail) values ('item_rate',${name},true,${String(it.id)},${sql.json({ was, now: x.unit_cost?.amount ?? rate })})`;
  return { ok: true, id: String(it.id), name: x.name || name, was, rate: x.unit_cost?.amount ?? String(rate) };
}

/* FreshBooks services (item_type "service", e.g. Professional Services) keep their hourly rate on the service,
   under the business id (not the accounting account id). */
async function serviceRate(c: any, h: Record<string, string>, name: string, rate: number) {
  const me = await (await fetch(`${FB_API}/auth/api/v1/users/me`, { headers: h })).json().catch(() => ({}));
  const bm = (me?.response?.business_memberships || []).find((m: any) => m?.business?.account_id === c.account_id) || (me?.response?.business_memberships || [])[0];
  const bid = bm?.business?.id; if (!bid) throw new Error("Couldn't find the FreshBooks business");
  const svc: any[] = []; let seen = 0, keys = "";
  for (let page = 1; page <= 20; page++) {
    const raw = await (await fetch(`${FB_API}/comments/business/${bid}/services?per_page=100&page=${page}`, { headers: h })).json().catch(() => ({}));
    const res = raw?.result || raw || {}, list = Object.values(res.services || {}) as any[], pages = res.meta?.pages || res.pages || raw?.meta?.pages;
    seen += list.length; if (page === 1) keys = Object.keys(raw || {}).join(",");
    for (const x of list) if (String(x.name || "").trim().toLowerCase() === name.toLowerCase() && !x.vis_state) svc.push(x);
    if (!pages || page >= pages) break;
  }
  if (svc.length !== 1) throw new Error(svc.length ? `${svc.length} FreshBooks services are called "${name}"` : `No FreshBooks item or service called "${name}" (${seen} services checked; ${keys})`);
  const sid = svc[0].id, url = `${FB_API}/comments/business/${bid}/service/${sid}/rate`;
  const cur = await (await fetch(url, { headers: h })).json().catch(() => ({}));
  const was = (cur?.result || cur)?.service_rate?.rate ?? null;
  const body = JSON.stringify({ service_rate: { rate: rate.toFixed(2) } });
  let r = await fetch(url, { method: was == null ? "POST" : "PUT", headers: h, body });
  if (!r.ok && was != null) r = await fetch(url, { method: "POST", headers: h, body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`FreshBooks ${r.status}: ` + (j?.message || JSON.stringify(j?.errors || j).slice(0, 200)));
  const now = (j?.result || j)?.service_rate?.rate ?? rate.toFixed(2);
  await sql`insert into fbw.log(op,ref,ok,fb_id,detail) values ('item_rate',${name},true,${"service:" + sid},${sql.json({ was, now })})`;
  return { ok: true, id: String(sid), kind: "service", name: svc[0].name, was, rate: now };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  const [k] = await sql`select v from fbw.settings where k='bridge_key'`;
  if (!k || req.headers.get("x-hsd-key") !== k.v) return json({ ok: false, error: "forbidden" }, 403);
  const b = await req.json().catch(() => ({}));
  if (!["estimate_send", "doc_discount", "doc_number", "item_rate"].includes(b.op)) return json({ ok: false, error: "unknown op" }, 400);
  try { return json(b.op === "doc_discount" ? await docDiscount(b) : b.op === "doc_number" ? await docNumber(b) : b.op === "item_rate" ? await itemRate(b) : await sendEstimate(b)); }
  catch (e) {
    const msg = (e as Error).message || String(e);
    await sql`insert into fbw.log(op,ref,ok,detail) values (${b.op},${b.ref || null},false,${sql.json({ error: msg })})`.catch(() => {});
    return json({ ok: false, error: msg });
  }
});
