// Highway Service Desk: ticket folders in OneDrive.
// Every ticket gets a folder inside the customer's folder under "Client Folders" (found by name, or created):
//   Client Folders/<customer>/<ticket number>-<model>-<serial>-<summary>
// A copy of the ticket (HTML) is saved there, and ticket photos/videos upload into the same folder.
// Ops (reached only through fbw.call(), which holds the bridge key; media_chunk stays in the "freshbooks" bridge):
//   ticket_folder {ref, customer, label, folderId?}  -> {folderId, folderUrl, name, customerFolder}
//   ticket_copy   {folderId, name, html}             -> {itemId, webUrl}
//   ticket_folder_rename {folderId, ref, label}      -> folder renamed to "<num>-<label>" (machine corrected on the ticket)
//   folder_list   {folderId}                         -> files in the ticket folder
//   mimaki_pack   {folderId, ref, files:[{itemId, role}]} -> "<num> Mimaki files" sub folder: latest log, parameter file and
//                 before/after nozzle prints (photos shrunk so the folder stays under 5 MB) + one zip of them, with share links
//   receipts_scan {q, limit}                         -> text of supplier invoice PDFs in OneDrive (SI*.pdf) into fbw.supplier_docs
//   media_start   {ticket, name, size, folderId?}    -> {upload, folderId, folderUrl}
//   media_folder_link {ticket, folderId?}            -> view-only share link of the folder
//   media_delete  {itemId}                           -> recycle bin (only items in Client Folders or the old media folder)
//   estimate_file {estimateId, number, folderId? | ref+customer+label} -> PDF of the FreshBooks estimate saved in the
//                 ticket folder as "Estimate <number>.pdf", plus a view-only share link to it (for Mimaki PO requests)
// Deployed with verify_jwt=false (the x-hsd-key check below is the auth).
import postgres from "npm:postgres@3.4.4";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });
const env = (k: string) => Deno.env.get(k) ?? "";
const MS_ID = env("MS_CLIENT_ID"), MS_SECRET = env("MS_CLIENT_SECRET"), MS_TENANT = env("MS_TENANT_ID") || "organizations";
const MS_REDIRECT = "https://sfuuzcgwbbhdjqzrchvv.supabase.co/functions/v1/freshbooks/ms-callback";
const MS_SCOPE = "offline_access User.Read Files.ReadWrite";
const GRAPH = "https://graph.microsoft.com/v1.0";
const CLIENT_ROOT = "Client Folders";
const OLD_MEDIA_ROOT = "Highway Service Desk/Ticket media";
const FB_ID = env("FRESHBOOKS_CLIENT_ID"), FB_SECRET = env("FRESHBOOKS_CLIENT_SECRET");
const FB_REDIRECT = "https://sfuuzcgwbbhdjqzrchvv.supabase.co/functions/v1/freshbooks/callback";
const FB_API = "https://api.freshbooks.com";
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

async function msToken(rt: string) {
  const r = await fetch(`https://login.microsoftonline.com/${MS_TENANT}/oauth2/v2.0/token`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: MS_ID, client_secret: MS_SECRET, redirect_uri: MS_REDIRECT, scope: MS_SCOPE, grant_type: "refresh_token", refresh_token: rt }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("Microsoft token error: " + (j.error_description || j.error || r.status));
  return j;
}
async function token() {
  return await sql.begin(async (tx) => {
    const [c] = await tx`select * from fbw.conn where provider='microsoft' for update`;
    if (!c || !c.refresh_token) throw new Error("not_connected:microsoft");
    if (c.access_token && c.expires_at && new Date(c.expires_at).getTime() - Date.now() > 120000) return c;
    const t = await msToken(c.refresh_token);
    const [n] = await tx`update fbw.conn set access_token=${t.access_token}, refresh_token=${t.refresh_token || c.refresh_token},
      expires_at=${new Date(Date.now() + (t.expires_in || 3600) * 1000)}, last_error=null where provider='microsoft' returning *`;
    return n;
  });
}
async function graph(path: string, init: RequestInit = {}, raw = false) {
  const c = await token();
  const r = await fetch(path.startsWith("http") ? path : GRAPH + path, {
    ...init, headers: { ...(raw ? {} : { "content-type": "application/json" }), authorization: "Bearer " + c.access_token, ...(init.headers || {}) },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`OneDrive ${r.status}: ${j?.error?.message || r.statusText}`), { status: r.status });
  return j;
}
const cleanName = (s: string, n = 120) => String(s || "").replace(/[\\/:*?"<>|#%~&{}]+/g, "-").replace(/[\u0000-\u001f]/g, "").replace(/\s+/g, " ").replace(/^[\s.-]+|[\s.]+$/g, "").slice(0, n).trim();
const pathEnc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
const norm = (s: string) => String(s || "").toLowerCase().replace(/\b(pty|ltd|limited|the|t\/as|t\/a|co|inc|group|of|companies|company|and)\b/g, " ").replace(/[^a-z0-9]+/g, "");
const words = (s: string) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2 && !["pty", "ltd", "the", "and", "group", "limited", "company", "companies"].includes(w));
// Words that many customers share: they never make two names "the same customer" on their own
// (e.g. "Piara Waters Senior High School" is not "Newman Senior High School").
const GENERIC = new Set(["school","senior","high","primary","college","college","university","academy","signs","sign","signage","print","printing","prints","graphics","graphic","design","designs","media","services","service","solutions","australia","australian","perth","wa","west","western","north","south","east","city","shire","council","department","dept","trust","centre","center","club","church","hospital","health","group","industries","enterprises","holdings","trading","studio","studios","shop","store","workshop","office","the","and"]);
const keyWords = (s: string) => words(s).filter((w) => !GENERIC.has(w));

async function children(id: string) {
  const out: any[] = [];
  let url: string | null = `/me/drive/items/${id}/children?$select=id,name,webUrl,folder&$top=999`;
  while (url) { const j = await graph(url); out.push(...(j.value || [])); url = j["@odata.nextLink"] || null; }
  return out.filter((x) => x.folder);
}
async function rootFolder() {
  try { return await graph(`/me/drive/root:/${pathEnc(CLIENT_ROOT)}`); }
  catch (e) {
    if ((e as any).status !== 404) throw e;
    return await graph(`/me/drive/root/children`, { method: "POST", body: JSON.stringify({ name: CLIENT_ROOT, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }) });
  }
}
async function mkdir(parentId: string, name: string) {
  try { return await graph(`/me/drive/items/${parentId}/children`, { method: "POST", body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }) }); }
  catch (e) { if ((e as any).status !== 409) throw e; return await graph(`/me/drive/items/${parentId}:/${encodeURIComponent(name)}`); }
}

/* The customer's folder: remembered match, else best name match among Client Folders, else a new folder. */
async function customerFolder(customer: string) {
  const key = norm(customer);
  if (!key) throw new Error("No customer on the ticket");
  const [m] = await sql`select folder_id from fbw.client_folders where key=${key}`;
  if (m) { try { return await graph(`/me/drive/items/${m.folder_id}?$select=id,name,webUrl,folder`); } catch (_) { /* moved or deleted: look again */ } }
  const root = await rootFolder();
  const list = await children(root.id);
  // "Trading name" after T/As counts too, e.g. "RJ Parkhouse T/As AS Design & Print" -> "AS Design & Print".
  const names = [customer, ...String(customer).split(/\bt\/?as?\b/i).slice(1)].map((s) => s.trim()).filter(Boolean);
  let hit = list.find((f) => names.some((n) => norm(f.name) === norm(n)));
  if (!hit) hit = list.find((f) => names.some((n) => { const a = norm(f.name), b = norm(n); return a.length >= 5 && b.length >= 5 && (a.includes(b) || b.includes(a)); }));
  if (!hit) {
    // Only distinctive words count, and every distinctive word of the folder name must be in the customer's name.
    const cw = new Set(names.flatMap(keyWords));
    const scored = list.map((f) => { const fw = keyWords(f.name); const k = fw.filter((w) => cw.has(w)).length; return { f, s: fw.length ? k / fw.length : 0, k }; })
      .filter((x) => x.k >= 1 && x.s === 1 && (x.k >= 2 || keyWords(customer).length === 1)).sort((a, b) => b.k - a.k);
    if (scored.length && (scored.length === 1 || scored[0].s > scored[1].s)) hit = scored[0].f;
  }
  if (!hit) hit = await mkdir(root.id, cleanName(customer, 100) || "Unknown customer");
  await sql`insert into fbw.client_folders(key, folder_id, name) values (${key}, ${hit.id}, ${hit.name}) on conflict (key) do update set folder_id=excluded.folder_id, name=excluded.name, updated_at=now()`;
  return hit;
}

async function ticketFolder(d: any) {
  if (d.folderId) { try { const f = await graph(`/me/drive/items/${String(d.folderId)}?$select=id,name,webUrl,folder,parentReference`); if (f.folder) return { ok: true, folderId: f.id, folderUrl: f.webUrl, name: f.name, existing: true }; } catch (_) { /* fall through */ } }
  const ref = cleanName(d.ref, 20); if (!ref) throw new Error("No ticket number");
  const cf = await customerFolder(String(d.customer || ""));
  const num = ref.replace(/\D+/g, "");
  const kids = await children(cf.id);
  let f = kids.find((k) => num && (k.name.startsWith(ref) || k.name.startsWith(num + "-") || k.name.startsWith(num + " ") || k.name === num));
  if (!f) f = await mkdir(cf.id, cleanName([num || ref, d.label].filter(Boolean).join("-"), 120));
  return { ok: true, folderId: f.id, folderUrl: f.webUrl, name: f.name, customerFolder: cf.name, customerFolderUrl: cf.webUrl };
}
/* Rename a ticket folder after its machine changed (wrong asset picked at creation): "<num>-<model>-<serial>-<issue>". */
async function ticketFolderRename(d: any) {
  const id = String(d.folderId || ""); if (!id) throw new Error("No ticket folder");
  const num = cleanName(d.ref, 20).replace(/\D+/g, ""); if (!num) throw new Error("No ticket number");
  const name = cleanName([num, d.label].filter(Boolean).join("-"), 120);
  const cur = await graph(`/me/drive/items/${id}?$select=id,name,webUrl,folder`);
  if (!cur.folder) throw new Error("Not a folder");
  if (cur.name === name) return { ok: true, folderId: cur.id, folderUrl: cur.webUrl, name: cur.name, unchanged: true };
  const f = await graph(`/me/drive/items/${id}`, { method: "PATCH", body: JSON.stringify({ name, "@microsoft.graph.conflictBehavior": "rename" }) });
  return { ok: true, folderId: f.id, folderUrl: f.webUrl, name: f.name };
}
/* Files in a ticket folder (for picking what goes in the Mimaki file pack). */
async function folderList(d: any) {
  const id = String(d.folderId || ""); if (!id) throw new Error("No ticket folder");
  const out: any[] = [];
  let url: string | null = `/me/drive/items/${id}/children?$select=id,name,size,file,folder,image,photo,createdDateTime,lastModifiedDateTime,webUrl&$top=999`;
  while (url) { const j = await graph(url); out.push(...(j.value || [])); url = j["@odata.nextLink"] || null; }
  return { ok: true, files: out.map((x) => ({ itemId: x.id, name: x.name, size: x.size || 0, folder: !!x.folder, mime: x.file?.mimeType || "",
    image: !!(x.image || x.photo || /^image\//.test(x.file?.mimeType || "")), taken: x.photo?.takenDateTime || null,
    created: x.createdDateTime, modified: x.lastModifiedDateTime, webUrl: x.webUrl })) };
}

/* Upload bytes into a folder (simple PUT up to 4 MB, otherwise an upload session in one request). Replaces a file of the same name. */
async function putFile(parentId: string, name: string, bytes: Uint8Array, type = "application/octet-stream") {
  const c = await token();
  if (bytes.length <= 4 * 1024 * 1024) {
    const r = await fetch(`${GRAPH}/me/drive/items/${parentId}:/${encodeURIComponent(name)}:/content?@microsoft.graph.conflictBehavior=replace`,
      { method: "PUT", headers: { authorization: "Bearer " + c.access_token, "content-type": type }, body: bytes });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`OneDrive ${r.status}: ${j?.error?.message || r.statusText}`);
    return j;
  }
  const s = await graph(`/me/drive/items/${parentId}:/${encodeURIComponent(name)}:/createUploadSession`, { method: "POST", body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": "replace" } }) });
  const r = await fetch(s.uploadUrl, { method: "PUT", headers: { "content-length": String(bytes.length), "content-range": `bytes 0-${bytes.length - 1}/${bytes.length}` }, body: bytes });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`OneDrive upload ${r.status}: ${j?.error?.message || r.statusText}`);
  return j;
}
async function getBytes(itemId: string) {
  const c = await token();
  const r = await fetch(`${GRAPH}/me/drive/items/${itemId}/content`, { headers: { authorization: "Bearer " + c.access_token } });
  if (!r.ok) throw new Error("OneDrive download " + r.status);
  return new Uint8Array(await r.arrayBuffer());
}
/* A resized JPEG of a photo, made by OneDrive itself (fits inside px × px, keeps the aspect ratio). */
async function photoAt(itemId: string, px: number) {
  const c = await token();
  const r = await fetch(`${GRAPH}/me/drive/items/${itemId}/thumbnails/0/c${px}x${px}/content`, { headers: { authorization: "Bearer " + c.access_token } });
  if (!r.ok) throw new Error("OneDrive couldn't resize the photo (" + r.status + ")");
  return new Uint8Array(await r.arrayBuffer());
}

/* Mimaki file pack: a sub folder of the ticket folder holding only the latest log file, the parameter file and the before/after
   nozzle prints, with photos shrunk so the folder (files + the zip of them) stays under 5 MB, plus one zip of everything.
   files: [{itemId, role}]: documents "log" | "param" | "file" (kept as they are); photos "before" | "after" | "error" | "fault" | "serial" | "photo"
   (shrunk to fit). */
const PACK_DOC_ROLES = ["log", "param", "file"];
const PACK_PHOTO_LABEL: Record<string, string> = { before: "Before nozzle print", after: "After nozzle print", error: "Error screen", fault: "Fault photo", serial: "Serial plate", photo: "Photo" };
const PACK_LIMIT = 5_000_000, PACK_TARGET = 4_700_000;
async function mimakiPack(d: any) {
  const parent = String(d.folderId || ""); if (!parent) throw new Error("No ticket folder");
  const num = cleanName(d.ref, 20).replace(/\D+/g, ""); if (!num) throw new Error("No ticket number");
  const ref = "HSD-" + num;
  const picks = (Array.isArray(d.files) ? d.files : []).filter((f: any) => f && f.itemId && (PACK_DOC_ROLES.includes(f.role) || Object.hasOwn(PACK_PHOTO_LABEL, f.role))).slice(0, 20);
  if (!picks.length) throw new Error("Pick the files for the pack first");
  const sub = await mkdir(parent, cleanName(`${num} Mimaki files`, 120));
  // Rebuild from scratch: clear what an earlier build left in the sub folder (to the recycle bin).
  { const c = await token(); let url: string | null = `/me/drive/items/${sub.id}/children?$select=id&$top=999`;
    while (url) { const j = await graph(url); for (const x of j.value || []) await fetch(`${GRAPH}/me/drive/items/${x.id}`, { method: "DELETE", headers: { authorization: "Bearer " + c.access_token } }); url = j["@odata.nextLink"] || null; } }
  // Text/data files first (kept as they are), so the photos get whatever room is left.
  const meta = new Map<string, any>();
  for (const p of picks) meta.set(p.itemId, await graph(`/me/drive/items/${p.itemId}?$select=id,name,size,file,parentReference`));
  for (const p of picks) { const m = meta.get(p.itemId); if (!String(m?.parentReference?.id || "") || m.parentReference.id !== parent) throw new Error(`${m?.name || "A file"} isn't in this ticket's folder`); }
  const out: { name: string; bytes: Uint8Array; type: string; role: string }[] = [];
  const used = new Set<string>();
  const uniq = (n: string) => { let x = n, i = 2; while (used.has(x.toLowerCase())) { x = n.replace(/(\.[^.]+)?$/, ` (${i++})$1`); } used.add(x.toLowerCase()); return x; };
  for (const p of picks.filter((x: any) => PACK_DOC_ROLES.includes(x.role))) {
    const m = meta.get(p.itemId);
    out.push({ name: uniq(cleanName(m.name, 120)), bytes: await getBytes(p.itemId), type: m.file?.mimeType || "application/octet-stream", role: p.role });
  }
  const photos = picks.filter((x: any) => Object.hasOwn(PACK_PHOTO_LABEL, x.role));
  const { zipSync, deflateSync } = await import("npm:fflate@0.8.2");
  const textRaw = out.reduce((s, f) => s + f.bytes.length, 0);
  const textZip = out.reduce((s, f) => s + deflateSync(f.bytes, { level: 6 }).length + 120, 0);
  const warnings: string[] = [];
  // Folder total ≈ files + zip; photos are already compressed, so each one counts twice.
  const room = PACK_TARGET - textRaw - textZip - 2000;
  if (photos.length && room < photos.length * 2 * 60_000) warnings.push("The log, parameter and other files take up most of the 5 MB, so the photos are very small");
  const perPhoto = photos.length ? Math.max(60_000, Math.floor(room / (photos.length * 2))) : 0;
  const counts: Record<string, number> = {}, total: Record<string, number> = {};
  for (const p of photos) { total[p.role] = (total[p.role] || 0) + 1; counts[p.role] = 0; }
  for (const p of photos) {
    let img: Uint8Array | null = null;
    for (const px of [1600, 1280, 1024, 800, 640, 480]) { img = await photoAt(p.itemId, px); if (img.length <= perPhoto) break; }
    counts[p.role]++;
    const label = PACK_PHOTO_LABEL[p.role];
    out.push({ name: uniq(`${ref} ${label}${total[p.role] > 1 ? " " + counts[p.role] : ""}.jpg`), bytes: img!, type: "image/jpeg", role: p.role });
  }
  const zipName = `${ref} Mimaki files.zip`;
  const zip = zipSync(Object.fromEntries(out.map((f) => [f.name, [f.bytes, { level: f.type === "image/jpeg" ? 0 : 6 }]])) as any);
  const size = out.reduce((s, f) => s + f.bytes.length, 0) + zip.length;
  if (size >= PACK_LIMIT) warnings.push(`The pack is ${(size / 1e6).toFixed(1)} MB, over 5 MB (the log or parameter file is large)`);
  const saved: any[] = [];
  for (const f of out) { const j = await putFile(sub.id, f.name, f.bytes, f.type); saved.push({ name: j.name, size: j.size || f.bytes.length, role: f.role, itemId: j.id }); }
  const z = await putFile(sub.id, zipName, zip, "application/zip");
  const folderLink = await shareLink(sub.id), zipLink = await shareLink(z.id);
  await sql`insert into fbw.log(op,ref,ok,detail) values ('mimaki_pack',${ref},true,${sql.json({ files: saved.length, size, warnings })})`.catch(() => {});
  return { ok: true, folderId: sub.id, folderUrl: sub.webUrl, shareUrl: folderLink.url, shareScope: folderLink.scope, zipId: z.id, zipName: z.name,
    zipUrl: zipLink.url, zipSize: zip.length, size, files: saved, warnings };
}
/* Supplier invoices in OneDrive (e.g. Mimaki "SI227252.pdf" in Receipts/<year>/<month>): extract each PDF's text once into
   fbw.supplier_docs so purchased part codes can be checked against the Warehousing parts list. A few files per call (CPU limit). */
async function receiptsScan(d: any) {
  const q = cleanName(d.q || "SI2", 20) || "SI2";
  const re = new RegExp(String(d.pattern || "^SI\\d{5,7}\\.pdf$"), "i");
  const limit = Math.min(Math.max(+d.limit || 8, 1), 15);
  const found = new Map<string, any>();
  let url: string | null = `/me/drive/root/search(q='${encodeURIComponent(q)}')?$select=id,name,parentReference,file,lastModifiedDateTime&$top=200`;
  while (url) { const j = await graph(url); for (const x of j.value || []) if (x.file && re.test(x.name) && !found.has(x.name.toUpperCase())) found.set(x.name.toUpperCase(), x); url = j["@odata.nextLink"] || null; }
  const done = new Set((await sql`select upper(name) n from fbw.supplier_docs where source='onedrive' and error is null`).map((r: any) => r.n));
  const todo = [...found.values()].filter((x) => !done.has(x.name.toUpperCase())).slice(0, limit);
  const { extractText, getDocumentProxy } = await import("npm:unpdf@0.12.1");
  const scanned: string[] = [], failed: string[] = [];
  for (const x of todo) {
    try {
      const pdf = await getDocumentProxy(await getBytes(x.id));
      const { text } = await extractText(pdf, { mergePages: true });
      const t = String(text || "").replace(/\s+/g, " ").trim();
      const m = t.match(/Invoice No:\s*\S+\s+(\d{2})\/(\d{2})\/(\d{4})/i) || t.match(/(\d{2})\/(\d{2})\/(\d{4})/);
      const date = m ? `${m[3]}-${m[2]}-${m[1]}` : null;
      await sql`insert into fbw.supplier_docs(name,source,item_id,path,doc_date,text,error,scanned_at) values (${x.name},'onedrive',${x.id},${x.parentReference?.path || null},${date},${t},null,now())
        on conflict (name) do update set item_id=excluded.item_id, path=excluded.path, doc_date=excluded.doc_date, text=excluded.text, error=null, scanned_at=now()`;
      scanned.push(x.name);
    } catch (e) {
      await sql`insert into fbw.supplier_docs(name,source,item_id,error) values (${x.name},'onedrive',${x.id},${String((e as Error).message || e).slice(0, 300)})
        on conflict (name) do update set error=excluded.error, scanned_at=now()`.catch(() => {});
      failed.push(x.name);
    }
  }
  return { ok: true, total: found.size, scanned, failed, remaining: Math.max(0, found.size - done.size - scanned.length) };
}
async function ticketCopy(d: any) {
  const id = String(d.folderId || ""); if (!id) throw new Error("No ticket folder");
  const name = cleanName(d.name || "Ticket.html", 120) || "Ticket.html";
  const html = String(d.html || ""); if (!html || html.length > 3_000_000) throw new Error("Ticket copy is empty or too large");
  const c = await token();
  const r = await fetch(`${GRAPH}/me/drive/items/${id}:/${encodeURIComponent(name)}:/content?@microsoft.graph.conflictBehavior=replace`, {
    method: "PUT", headers: { authorization: "Bearer " + c.access_token, "content-type": "text/html; charset=utf-8" }, body: new TextEncoder().encode(html),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`OneDrive ${r.status}: ${j?.error?.message || r.statusText}`);
  return { ok: true, itemId: j.id, webUrl: j.webUrl, name: j.name };
}
async function folderFor(d: any) {
  if (d.folderId) { try { const f = await graph(`/me/drive/items/${String(d.folderId)}?$select=id,webUrl,folder`); if (f.folder) return f; } catch (_) { /* fall back */ } }
  if (d.customer) { const t = await ticketFolder({ ref: d.ticket, customer: d.customer, label: d.label }); return { id: t.folderId, webUrl: t.folderUrl }; }
  // Older tickets with no customer: the original media folder.
  let parent = (await graph(`/me/drive/root`)).id;
  for (const part of [...OLD_MEDIA_ROOT.split("/"), cleanName(d.ticket || "unfiled", 40) || "unfiled"]) parent = (await mkdir(parent, part)).id;
  return await graph(`/me/drive/items/${parent}?$select=id,webUrl`);
}
async function mediaStart(d: any) {
  const f = await folderFor(d);
  const name = cleanName(d.name || "file", 120) || "file";
  const size = +d.size || 0;
  if (!size || size > 500 * 1024 * 1024) throw new Error("File must be under 500 MB");
  const s = await graph(`/me/drive/items/${f.id}:/${encodeURIComponent(name)}:/createUploadSession`, {
    method: "POST", body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": "rename" } }),
  });
  const id = crypto.randomUUID();
  await sql`insert into fbw.uploads(id,upload_url,size,received,ticket,name,folder_id) values (${id},${s.uploadUrl},${size},0,${cleanName(d.ticket || "", 40)},${name},${f.id})`;
  return { ok: true, upload: id, folderUrl: f.webUrl, folderId: f.id };
}
async function shareLink(itemId: string) {
  try {
    const j = await graph(`/me/drive/items/${itemId}/createLink`, { method: "POST", body: JSON.stringify({ type: "view", scope: "anonymous" }) });
    return { url: j?.link?.webUrl as string, scope: "anyone" };
  } catch (e) {
    const j = await graph(`/me/drive/items/${itemId}/createLink`, { method: "POST", body: JSON.stringify({ type: "view", scope: "organization" }) });
    return { url: j?.link?.webUrl as string, scope: "organisation", note: (e as Error).message };
  }
}
async function mediaFolderLink(d: any) {
  const f = await folderFor(d);
  const link = await shareLink(f.id);
  return { ok: true, folderId: f.id, folderUrl: f.webUrl, shareUrl: link.url, shareScope: link.scope, shareNote: link.note || null };
}
async function mediaDelete(d: any) {
  const id = String(d.itemId || ""); if (!id) throw new Error("No item");
  const it = await graph(`/me/drive/items/${id}?$select=id,file,parentReference`);
  const p = decodeURIComponent(String(it?.parentReference?.path || ""));
  if (!it.file || !(p.includes("/" + CLIENT_ROOT + "/") || p.includes(OLD_MEDIA_ROOT))) throw new Error("Only ticket files can be removed from here");
  const c = await token();
  const r = await fetch(`${GRAPH}/me/drive/items/${id}`, { method: "DELETE", headers: { authorization: "Bearer " + c.access_token } });
  if (!r.ok && r.status !== 404) throw new Error("OneDrive delete " + r.status);
  return { ok: true };
}

/* FreshBooks connection (shared with the freshbooks bridge; refreshed the same way). Read-only use here. */
async function fbToken() {
  return await sql.begin(async (tx) => {
    const [c] = await tx`select * from fbw.conn where provider='freshbooks' for update`;
    if (!c || !c.refresh_token) throw new Error("FreshBooks isn't connected");
    if (c.access_token && c.expires_at && new Date(c.expires_at).getTime() - Date.now() > 120000) return c;
    const r = await fetch(FB_API + "/auth/oauth/token", { method: "POST", headers: { "content-type": "application/json", "Api-Version": "alpha" },
      body: JSON.stringify({ client_id: FB_ID, client_secret: FB_SECRET, redirect_uri: FB_REDIRECT, grant_type: "refresh_token", refresh_token: c.refresh_token }) });
    const t = await r.json().catch(() => ({}));
    if (!r.ok || !t.access_token) throw new Error("FreshBooks token error: " + (t.error_description || t.error || r.status));
    const [n] = await tx`update fbw.conn set access_token=${t.access_token}, refresh_token=${t.refresh_token || c.refresh_token},
      expires_at=${new Date(Date.now() + (t.expires_in || 3600) * 1000)}, last_error=null where provider='freshbooks' returning *`;
    return n;
  });
}
async function estimateFile(d: any) {
  const id = parseInt(d.estimateId, 10); if (!id) throw new Error("No FreshBooks estimate on this ticket");
  const f = await folderFor({ folderId: d.folderId, ticket: d.ref, customer: d.customer, label: d.label });
  const fb = await fbToken();
  const r = await fetch(`${FB_API}/accounting/account/${fb.account_id}/estimates/estimates/${id}/pdf`,
    { headers: { authorization: "Bearer " + fb.access_token, accept: "application/pdf", "Api-Version": "alpha" } });
  if (!r.ok) throw new Error("FreshBooks estimate PDF " + r.status);
  const pdf = new Uint8Array(await r.arrayBuffer());
  const name = cleanName(`Estimate ${d.number || id}.pdf`, 80);
  const c = await token();
  const u = await fetch(`${GRAPH}/me/drive/items/${f.id}:/${encodeURIComponent(name)}:/content?@microsoft.graph.conflictBehavior=replace`,
    { method: "PUT", headers: { authorization: "Bearer " + c.access_token, "content-type": "application/pdf" }, body: pdf });
  const j = await u.json().catch(() => ({}));
  if (!u.ok) throw new Error(`OneDrive ${u.status}: ${j?.error?.message || u.statusText}`);
  const link = await shareLink(j.id);
  await sql`insert into fbw.log(op,ref,ok,fb_id,fb_number,detail) values ('estimate_file',${d.ref || null},true,${String(id)},${String(d.number || "")},${sql.json({ item: j.id, scope: link.scope })})`.catch(() => {});
  return { ok: true, itemId: j.id, name: j.name, webUrl: j.webUrl, shareUrl: link.url, shareScope: link.scope, folderId: f.id, folderUrl: f.webUrl };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  const [k] = await sql`select v from fbw.settings where k='bridge_key'`;
  if (!k || req.headers.get("x-hsd-key") !== k.v) return json({ ok: false, error: "forbidden" }, 403);
  const b = await req.json().catch(() => ({}));
  try {
    switch (b.op) {
      case "ticket_folder": return json(await ticketFolder(b));
      case "ticket_copy": return json(await ticketCopy(b));
      case "ticket_folder_rename": return json(await ticketFolderRename(b));
      case "folder_list": return json(await folderList(b));
      case "mimaki_pack": return json(await mimakiPack(b));
      case "receipts_scan": return json(await receiptsScan(b));
      case "media_start": return json(await mediaStart(b));
      case "media_folder_link": return json(await mediaFolderLink(b));
      case "media_delete": return json(await mediaDelete(b));
      case "estimate_file": return json(await estimateFile(b));
      default: return json({ ok: false, error: "unknown op" }, 400);
    }
  } catch (e) {
    const msg = (e as Error).message || String(e);
    return json({ ok: false, error: msg.startsWith("not_connected") ? "OneDrive isn't connected" : msg });
  }
});
