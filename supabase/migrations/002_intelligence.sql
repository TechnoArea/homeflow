begin;

alter table public.products
  add column open_food_facts jsonb,
  add column nutrition_label jsonb check (jsonb_typeof(nutrition_label) = 'object');

alter publication supabase_realtime add table public.products, public.product_barcodes;

-- Confirm the product, barcode, stock row and optional shelf price together.
create function public.hf_scan_product(p_product jsonb, p_barcode jsonb, p_inventory jsonb, p_price jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  p public.products := jsonb_populate_record(null::public.products, p_product);
  b public.product_barcodes := jsonb_populate_record(null::public.product_barcodes, p_barcode);
  i public.inventory := jsonb_populate_record(null::public.inventory, p_inventory);
  v public.price_observations := jsonb_populate_record(null::public.price_observations, p_price);
  normalized text;
  existing uuid;
begin
  if not public.is_member(p.household_id) or p.id is null or p.household_id is distinct from b.household_id
    or b.code is null or b.code !~ '^[0-9]{6,14}$' then
    raise exception 'Invalid product confirmation' using errcode = '42501';
  end if;
  if p.default_store_id is not null and not exists (
    select 1 from public.stores where id = p.default_store_id and household_id = p.household_id
  ) then raise exception 'Store is outside the household' using errcode = '42501'; end if;
  normalized := regexp_replace(b.code, '^0+(?=[0-9]{6})', '');
  perform pg_advisory_xact_lock(hashtextextended(p.household_id::text || ':' || normalized, 729));
  select product_id into existing from public.product_barcodes where household_id = p.household_id
    and regexp_replace(code, '^0+(?=[0-9]{6})', '') = normalized
    order by (code = b.code) desc, code limit 1;
  if existing = p.id then return; end if;
  if existing is not null then
    raise exception 'Barcode already belongs to another product' using errcode = '23505';
  end if;
  insert into public.products(id, household_id, name, brand, category, package_label, package_size, package_unit,
    default_store_id, tax_category, budget_category, is_staple, default_qty, storage_location, sort_order, open_food_facts, nutrition_label)
  values (p.id, p.household_id, p.name, p.brand, p.category, p.package_label, p.package_size, p.package_unit,
    p.default_store_id, p.tax_category, p.budget_category, p.is_staple, p.default_qty, p.storage_location, p.sort_order, p.open_food_facts, p.nutrition_label);
  insert into public.product_barcodes(id, household_id, product_id, code) values (b.id, p.household_id, p.id, b.code);
  insert into public.inventory(id, household_id, product_id, location, status, updated_by)
    values (i.id, p.household_id, p.id, p.storage_location, 'unknown', auth.uid());
  if v.id is not null then
    insert into public.price_observations(id, household_id, product_id, store_id, price, source, observed_on, created_by)
      values (v.id, p.household_id, p.id, p.default_store_id, v.price, 'shelf', v.observed_on, auth.uid());
  end if;
end;
$$;
revoke all on function public.hf_scan_product(jsonb, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.hf_scan_product(jsonb, jsonb, jsonb, jsonb) to authenticated;

create table public.hf_meals (
  household_id uuid not null references public.households(id) on delete cascade,
  meal_date date not null,
  slot text not null check (slot in ('breakfast','lunch','dinner','lunchbox_1','lunchbox_2')),
  revision uuid not null,
  recipe jsonb not null check (jsonb_typeof(recipe) = 'object'),
  approved_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (household_id, meal_date, slot)
);
alter table public.hf_meals enable row level security;
revoke all on public.hf_meals from public, anon, authenticated;
grant select on public.hf_meals to authenticated, service_role;
create policy hf_meals_read on public.hf_meals for select to authenticated
  using (public.is_member(household_id));
alter publication supabase_realtime add table public.hf_meals;

-- Each period is funded by an independently verified, remaining OpenAI grant.
-- Values are millionths of a USD. With no active period, generation is disabled.
create table public.hf_credit_periods (
  id uuid primary key default gen_random_uuid(),
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  verified_credit_micros integer not null check (verified_credit_micros between 1 and 40000000),
  allowance_micros integer not null check (allowance_micros > 0 and allowance_micros <= verified_credit_micros),
  daily_requests integer not null default 30 check (daily_requests between 1 and 1000),
  exclude using gist (tstzrange(starts_at, ends_at, '[)') with &&)
);
create table public.hf_ai_usage (
  id uuid primary key,
  credit_period_id uuid not null references public.hf_credit_periods(id),
  household_id uuid not null references public.households(id),
  user_id uuid not null,
  max_cost_micros integer not null check (max_cost_micros > 0),
  billed_micros integer check (billed_micros between 0 and max_cost_micros),
  input_tokens integer check (input_tokens >= 0),
  output_tokens integer check (output_tokens >= 0),
  status text not null default 'reserved' check (status in ('reserved','completed','failed')),
  created_at timestamptz not null default now()
);
create index hf_ai_usage_period_idx on public.hf_ai_usage (credit_period_id, created_at);
create index hf_ai_usage_household_idx on public.hf_ai_usage (household_id, created_at desc);
alter table public.hf_credit_periods enable row level security;
alter table public.hf_ai_usage enable row level security;
revoke all on public.hf_credit_periods, public.hf_ai_usage from public, anon, authenticated;
grant select, update on public.hf_ai_usage to service_role;

create function public.hf_reserve_ai(
  p_id uuid, p_household uuid, p_user uuid, p_max_cost integer
) returns text language plpgsql security definer set search_path = '' as $$
declare
  credit public.hf_credit_periods%rowtype;
  spent bigint;
  daily bigint;
begin
  if not exists (select 1 from public.household_members where household_id = p_household and user_id = p_user)
    then return 'forbidden'; end if;
  select * into credit from public.hf_credit_periods
    where tstzrange(starts_at, ends_at, '[)') @> now() for update;
  if not found then return 'credits_inactive'; end if;
  if exists (select 1 from public.hf_ai_usage where id = p_id) then return 'duplicate'; end if;
  if exists (select 1 from public.hf_ai_usage where household_id = p_household
      and status = 'reserved' and created_at > now() - interval '2 minutes')
    then return 'busy'; end if;
  select coalesce(sum(coalesce(billed_micros, max_cost_micros)), 0),
         count(*) filter (where created_at > now() - interval '24 hours')
    into spent, daily from public.hf_ai_usage where credit_period_id = credit.id;
  if p_max_cost <= 0 or spent + p_max_cost > credit.allowance_micros then return 'credits_limit'; end if;
  if daily >= credit.daily_requests then return 'rate_limit'; end if;
  insert into public.hf_ai_usage(id, credit_period_id, household_id, user_id, max_cost_micros)
    values (p_id, credit.id, p_household, p_user, p_max_cost);
  return 'ok';
end;
$$;

create function public.hf_save_meals(p_request uuid, p_meals jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare usage_row public.hf_ai_usage%rowtype;
begin
  select * into usage_row from public.hf_ai_usage where id = p_request for update;
  if not found or usage_row.status <> 'reserved' or usage_row.created_at <= now() - interval '2 minutes'
    then raise exception 'Inactive generation'; end if;
  if not exists (select 1 from public.household_members
                 where household_id = usage_row.household_id and user_id = usage_row.user_id)
    then raise exception 'Membership revoked'; end if;
  insert into public.hf_meals as saved(household_id, meal_date, slot, revision, recipe)
    select usage_row.household_id, x.meal_date, x.slot, p_request, x.recipe
    from jsonb_to_recordset(p_meals) as x(meal_date date, slot text, recipe jsonb)
    on conflict (household_id, meal_date, slot) do update
      set revision = excluded.revision, recipe = excluded.recipe, updated_at = now()
      where saved.approved_at is null;
  update public.hf_ai_usage set status = 'completed' where id = p_request;
end;
$$;

create function public.hf_approve_meal(p_household uuid, p_date date, p_slot text, p_revision uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_member(p_household) then return false; end if;
  update public.hf_meals set approved_at = coalesce(approved_at, now()), updated_at = now()
    where household_id = p_household and meal_date = p_date and slot = p_slot and revision = p_revision;
  return found;
end;
$$;

revoke all on function public.hf_reserve_ai(uuid, uuid, uuid, integer),
  public.hf_save_meals(uuid, jsonb), public.hf_approve_meal(uuid, date, text, uuid)
  from public, anon, authenticated;
grant execute on function public.hf_reserve_ai(uuid, uuid, uuid, integer),
  public.hf_save_meals(uuid, jsonb) to service_role;
grant execute on function public.hf_approve_meal(uuid, date, text, uuid) to authenticated;

-- Protect new estimates across devices without rewriting existing receipts or historical rows.
create function public.hf_one_shopping_estimate() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.shopping_item_id::text, 728));
  if exists (select 1 from public.expense_transactions
    where household_id = new.household_id and shopping_item_id = new.shopping_item_id
      and kind = 'estimated' and superseded_by is null) then return null; end if;
  return new;
end;
$$;
create trigger hf_one_shopping_estimate before insert on public.expense_transactions
  for each row when (new.kind = 'estimated' and new.shopping_item_id is not null and new.superseded_by is null)
  execute function public.hf_one_shopping_estimate();
revoke all on function public.hf_one_shopping_estimate() from public, anon, authenticated;

commit;
