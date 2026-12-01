-- Supplier invoice text (Mimaki SI*.pdf from OneDrive Receipts), extracted by od-tickets op receipts_scan,
-- and a view of parsed line items for checking purchased part codes against Warehousing (po_parts).
create table if not exists fbw.supplier_docs (
  name text primary key, source text not null default 'onedrive', item_id text, path text, doc_date date,
  text text, error text, scanned_at timestamptz not null default now()
);
alter table fbw.supplier_docs enable row level security;
-- fbw.call routes receipts_scan to od-tickets with the long timeout (see 20261201100000_mimaki_pack_route.sql for the rest).
create or replace function fbw.sl_clean(p text) returns text language sql immutable as $$
  select regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
    regexp_replace(btrim(p), '^(?:(?:\d{2}/\d{2}/\d{2}|\d+) )+', ''),
    '^(\S*-) (\S)', '\1\2'), '^(\S*-) (\S)', '\1\2'), '^(\S*-) (\S)', '\1\2'), '^(\S+) (-\S)', '\1\2'), '^(\S*-) (\S)', '\1\2')
$$;
create or replace view fbw.supplier_lines as
with r as (
  select name, doc_date, substring(text from 'Invoice No:\s*(\S+)') inv, substring(text from 'Amount \$ \$ (.*) Invoice To:') reg
  from fbw.supplier_docs where error is null),
pc as (select r.name, r.doc_date, r.inv, fbw.sl_clean(t.piece) piece, t.ord from r, regexp_split_to_table(r.reg, ' \$[\d,]+\.\d\d(?: [\d.]+%?)? \$[\d,]+\.\d\d(?: \d+(?:\.\d+)?(?= ))? ?') with ordinality t(piece, ord)),
pr as (select r.name, m.ord, m.v from r, regexp_matches(r.reg, '\$([\d,]+\.\d\d)(?: ([\d.]+)%?)? \$([\d,]+\.\d\d)', 'g') with ordinality m(v, ord))
select pc.name, pc.inv, pc.doc_date, split_part(pc.piece,' ',1) code,
  btrim(regexp_replace(regexp_replace(pc.piece, '^\S+\s*', ''), '\s+\d+(?:\.\d+)?\s+[A-Z]{2,6}\s*$', '')) descr,
  (regexp_match(pc.piece, '(\d+(?:\.\d+)?)\s+[A-Z]{2,6}\s*$'))[1]::numeric qty,
  replace(pr.v[1],',','')::numeric price, nullif(pr.v[2],'')::numeric disc, replace(pr.v[3],',','')::numeric amount
from pc join pr on pr.name=pc.name and pr.ord=pc.ord;
