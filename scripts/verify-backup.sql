-- Checks a restored Progoti database. Run by scripts/restore.sh; fails (non-zero exit) on any problem.
\pset footer off

-- What was restored.
select
  (select count(*) from organizations)       as organizations,
  (select count(*) from branches)            as branches,
  (select count(*) from users)               as users,
  (select count(*) from members)             as members,
  (select count(*) from loans)               as loans,
  (select count(*) from journal_entries)     as journal_entries,
  (select max(entry_date) from journal_entries) as last_posting_date,
  (select count(*) from drizzle.__drizzle_migrations) as migrations;

do $$
declare
  bad int;
  dr bigint;
  cr bigint;
begin
  -- Every journal entry must balance, and so must the books as a whole.
  select count(*) into bad from (
    select entry_id from journal_lines group by entry_id having sum(debit) <> sum(credit)
  ) x;
  if bad > 0 then
    raise exception 'backup check failed: % journal entries do not balance', bad;
  end if;
  select coalesce(sum(debit), 0), coalesce(sum(credit), 0) into dr, cr from journal_lines;
  if dr <> cr then
    raise exception 'backup check failed: total debits % <> total credits %', dr, cr;
  end if;
  -- Entries without lines would mean a partial restore.
  select count(*) into bad from journal_entries e where not exists (select 1 from journal_lines l where l.entry_id = e.id);
  if bad > 0 then
    raise exception 'backup check failed: % journal entries have no lines', bad;
  end if;
  raise notice 'backup check ok: books balance (% debit = % credit)', dr, cr;
end $$;
