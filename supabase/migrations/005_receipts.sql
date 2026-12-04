begin;

alter table public.receipts
  add column store_label text check (char_length(store_label) <= 100),
  add column line_items jsonb not null default '[]'::jsonb
    check (jsonb_typeof(line_items) = 'array' and jsonb_array_length(line_items) <= 60);

create index receipts_household_period_idx on public.receipts (household_id, period_id, purchased_at desc);

create function public.hf_record_receipt(
  p_id uuid, p_period uuid, p_store uuid, p_store_label text, p_date date,
  p_total_cents integer, p_reference text, p_file_hash text, p_lines jsonb, p_estimates uuid[]
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  period public.budget_periods;
  existing public.receipts;
  expense_id uuid;
  store_name text;
  receipt_label text;
  estimates uuid[] := coalesce(p_estimates, '{}'::uuid[]);
  matched_estimates integer;
begin
  select * into period from public.budget_periods where id = p_period;
  if actor is null or period.id is null or not public.is_member(period.household_id) then
    raise exception using message = 'receipt_forbidden';
  end if;

  select * into period from public.budget_periods where id = p_period for update;
  if not found or not public.is_member(period.household_id) then
    raise exception using message = 'receipt_forbidden';
  end if;

  select * into existing from public.receipts where id = p_id;
  if found then
    if existing.household_id is distinct from period.household_id
      or existing.period_id is distinct from p_period or existing.created_by is distinct from actor
      or existing.total is distinct from p_total_cents::numeric / 100
      or existing.file_hash is distinct from p_file_hash then
      raise exception using message = 'receipt_conflict';
    end if;
    return existing.id;
  end if;

  if p_id is null or period.status <> 'open' then
    raise exception using message = 'receipt_period_closed';
  end if;
  if p_date is null or p_date not between period.starts_on and period.ends_on
    or p_date > (now() at time zone 'America/Chicago')::date then
    raise exception using message = 'receipt_date_outside_period';
  end if;
  if p_total_cents is null or p_total_cents not between 1 and 99999999
    or char_length(p_store_label) > 100 or char_length(p_reference) > 60
    or (p_file_hash is not null and p_file_hash !~ '^[0-9a-f]{64}$')
    or p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) > 60
    or cardinality(estimates) > 100 then
    raise exception using message = 'receipt_invalid';
  end if;
  if p_store is not null then
    select name into store_name from public.stores
      where id = p_store and household_id = period.household_id;
    if not found then raise exception using message = 'receipt_invalid'; end if;
  end if;
  receipt_label := coalesce(nullif(trim(p_store_label), ''), store_name);
  if receipt_label is null then raise exception using message = 'receipt_invalid'; end if;

  select * into existing from public.receipts
    where household_id = period.household_id and (
      (p_file_hash is not null and file_hash = p_file_hash)
      or (p_store is not null and nullif(trim(p_reference), '') is not null
        and store_id = p_store and transaction_ref = nullif(trim(p_reference), ''))
    ) limit 1;
  if found then raise exception using message = 'receipt_duplicate'; end if;

  if exists (
    select from jsonb_to_recordset(p_lines) as line(description text, price_cents integer, product_id uuid)
    left join public.products p on p.id = line.product_id and p.household_id = period.household_id and p.deleted_at is null
    where nullif(trim(line.description), '') is null or char_length(line.description) > 120
      or line.price_cents not between 0 and 99999999
      or (line.product_id is not null and (p.id is null or line.price_cents is null))
  ) then raise exception using message = 'receipt_invalid'; end if;

  select count(*) into matched_estimates from (
    select id from public.expense_transactions
    where id=any(estimates) and household_id=period.household_id and period_id=p_period
      and store_id=p_store and kind='estimated' and superseded_by is null and not exclude_from_household
    for update
  ) matches;
  if matched_estimates <> cardinality(estimates) then
    raise exception using message = 'receipt_estimates_changed';
  end if;

  insert into public.receipts (
    id, household_id, period_id, store_id, store_label, purchased_at, transaction_ref,
    total, file_path, file_hash, line_items, status, created_by
  ) values (
    p_id, period.household_id, p_period, p_store, receipt_label,
    (p_date::timestamp + interval '12 hours') at time zone 'America/Chicago', nullif(trim(p_reference), ''),
    p_total_cents::numeric / 100,
    case when p_file_hash is not null then period.household_id::text || '/' || p_id::text || '.jpg' end,
    p_file_hash, p_lines, 'reconciled', actor
  );
  insert into public.expense_transactions (
    household_id, period_id, receipt_id, store_id, description, unit_price, kind, op_id, created_by
  ) values (
    period.household_id, p_period, p_id, p_store, receipt_label,
    p_total_cents::numeric / 100, 'confirmed', p_id, actor
  ) returning id into expense_id;
  update public.expense_transactions set superseded_by=expense_id where id=any(estimates);

  if p_store is not null then
    insert into public.price_observations (
      household_id, product_id, store_id, price, pack_qty, pack_unit, source, observed_on, receipt_id, created_by
    )
    select distinct on (p.id) period.household_id, p.id, p_store, line.price_cents::numeric/100,
      p.package_size, p.package_unit, 'receipt', p_date, p_id, actor
    from jsonb_to_recordset(p_lines) as line(description text, price_cents integer, product_id uuid)
    join public.products p on p.id=line.product_id and p.household_id=period.household_id and p.deleted_at is null
    order by p.id, line.price_cents desc;
  end if;
  return p_id;
end;
$$;
revoke all on function public.hf_record_receipt(uuid,uuid,uuid,text,date,integer,text,text,jsonb,uuid[]) from public, anon;
grant execute on function public.hf_record_receipt(uuid,uuid,uuid,text,date,integer,text,text,jsonb,uuid[]) to authenticated;

alter publication supabase_realtime add table public.receipts;

commit;
