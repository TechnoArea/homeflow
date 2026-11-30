-- =====================================================================
--  HOMEFLOW · Migración 001 · Núcleo (fase 1)
--  Powered by TECHNO AREA
--
--  Cómo correrla: Supabase → SQL Editor → New query → pegar → Run.
--  Se corre UNA sola vez, en un proyecto vacío. Después va 001_seed.sql.
--
--  Reglas del modelo:
--    · UUID en todo, household_id en cada tabla privada, RLS en todas.
--    · Dinero en NUMERIC (nunca float).
--    · El inventario NO se reinicia al cerrar la semana.
--    · Un gasto es "estimated" (modo tienda) o "confirmed" (recibo);
--      el recibo concilia lo estimado, no lo suma otra vez.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- 1. HOGAR Y MIEMBROS
-- ---------------------------------------------------------------------
create table public.households (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  currency    text not null default 'USD',
  timezone    text not null default 'America/Chicago',
  language    text not null default 'es' check (language in ('es','en')),
  ai_monthly_cap numeric(10,2) not null default 10.00,
  created_at  timestamptz not null default now()
);

create table public.household_members (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  role         text not null default 'member' check (role in ('owner','member')),
  display_name text,
  language     text not null default 'es' check (language in ('es','en')),   -- cada persona escoge su idioma
  created_at   timestamptz not null default now(),
  unique (household_id, user_id)
);

-- Invitaciones por correo: el adulto crea su usuario y la app llama accept_invites()
create table public.household_invites (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  email        text not null,
  role         text not null default 'member' check (role in ('owner','member')),
  display_name text,
  accepted_at  timestamptz,
  created_at   timestamptz not null default now(),
  unique (household_id, email)
);

-- Perfiles infantiles: sin cuenta, administrados por un adulto, con alias (nunca el nombre real)
create table public.household_profiles (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  alias        text not null,
  kind         text not null default 'child' check (kind in ('child','adult')),
  managed_by   uuid references auth.users(id) on delete set null,
  notes        text,
  created_at   timestamptz not null default now(),
  unique (household_id, alias)
);

-- ---------------------------------------------------------------------
-- 2. FUNCIONES DE PERMISO (se usan en todas las reglas RLS)
-- ---------------------------------------------------------------------
create or replace function public.is_member(hid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.household_members
                 where household_id = hid and user_id = auth.uid());
$$;

create or replace function public.is_owner(hid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.household_members
                 where household_id = hid and user_id = auth.uid() and role = 'owner');
$$;

create or replace function public.my_household()
returns uuid language sql stable security definer set search_path = public as $$
  select household_id from public.household_members
  where user_id = auth.uid() order by created_at limit 1;
$$;

-- La app la llama después de iniciar sesión: convierte invitaciones del correo en membresía
create or replace function public.accept_invites()
returns int language plpgsql security definer set search_path = public as $$
declare n int := 0; r record;
begin
  if auth.uid() is null then return 0; end if;
  for r in select * from public.household_invites
           where lower(email) = lower(auth.jwt() ->> 'email') and accepted_at is null loop
    insert into public.household_members (household_id, user_id, role, display_name)
    values (r.household_id, auth.uid(), r.role, r.display_name)
    on conflict (household_id, user_id) do nothing;
    update public.household_invites set accepted_at = now() where id = r.id;
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------
-- 3. TIENDAS E IMPUESTOS
-- ---------------------------------------------------------------------
create table public.stores (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  name         text not null,
  branch       text,
  address      text,
  sort_order   int not null default 0,
  active       boolean not null default true,
  created_at   timestamptz not null default now(),
  unique (household_id, name, branch)
);

create table public.tax_rules (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  store_id     uuid references public.stores(id) on delete cascade,   -- null = todas las tiendas
  tax_category text not null check (tax_category in ('food','general')),
  rate_pct     numeric(6,3) not null check (rate_pct >= 0 and rate_pct < 100),
  valid_from   date not null default '2026-01-01',
  valid_to     date,
  note         text,
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 4. PRODUCTOS (comercial) E INGREDIENTES (culinario)
-- ---------------------------------------------------------------------
create table public.ingredients (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  name         text not null,
  created_at   timestamptz not null default now()
);
create unique index ingredients_name_uq on public.ingredients (household_id, lower(name));

create table public.products (
  id               uuid primary key default gen_random_uuid(),
  household_id     uuid not null references public.households(id) on delete cascade,
  name             text not null,
  brand            text,
  category         text not null,
  subcategory      text,
  package_label    text,                         -- "Caja 15 docenas (180)"
  package_size     numeric(12,3),                -- 180
  package_unit     text check (package_unit in ('lb','oz','kg','g','l','ml','fl_oz','gal','unit','pack')),
  default_store_id uuid references public.stores(id) on delete set null,
  alt_store_id     uuid references public.stores(id) on delete set null,
  tax_category     text not null default 'food' check (tax_category in ('food','general')),
  budget_category  text not null default 'food'
                   check (budget_category in ('food','cleaning','hygiene','home','stock_up','personal','business')),
  is_staple        boolean not null default true,  -- true = lista semanal · false = catálogo
  default_qty      numeric(10,2) not null default 1,
  storage_location text check (storage_location in ('fridge','freezer','pantry','kitchen','cleaning','other')),
  ingredient_id    uuid references public.ingredients(id) on delete set null,
  photo_path       text,
  sort_order       int not null default 0,
  notes            text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  deleted_at       timestamptz                    -- borrado lógico
);
create index products_household_idx on public.products (household_id) where deleted_at is null;
create index products_name_idx on public.products (household_id, lower(name));

create table public.product_barcodes (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  product_id   uuid not null references public.products(id) on delete cascade,
  code         text not null check (code ~ '^[0-9]{6,14}$'),
  created_at   timestamptz not null default now(),
  unique (household_id, code)
);

-- Nombres del recibo ("CHKN BRST", "GR-A/LG/15DZ") que ya sabemos qué producto son
create table public.product_aliases (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  product_id   uuid not null references public.products(id) on delete cascade,
  store_id     uuid references public.stores(id) on delete cascade,
  alias        text not null,
  sku          text,
  created_at   timestamptz not null default now()
);
create unique index product_aliases_uq on public.product_aliases
  (household_id, coalesce(store_id, '00000000-0000-0000-0000-000000000000'::uuid), upper(alias));

-- ---------------------------------------------------------------------
-- 5. INVENTARIO (persistente: nunca se reinicia con la semana)
-- ---------------------------------------------------------------------
create table public.inventory (
  id             uuid primary key default gen_random_uuid(),
  household_id   uuid not null references public.households(id) on delete cascade,
  product_id     uuid not null references public.products(id) on delete cascade,
  location       text not null default 'pantry'
                 check (location in ('fridge','freezer','pantry','kitchen','cleaning','other')),
  status         text not null default 'unknown'
                 check (status in ('unknown','available','low','out','reserved','pending_storage','expiring')),
  quantity       numeric(12,3),                  -- null = no sabemos cuánto
  unit           text check (unit in ('lb','oz','kg','g','l','ml','fl_oz','gal','unit','pack')),
  quantity_known boolean not null default false,
  expires_on     date,
  expires_source text check (expires_source in ('manufacturer','estimate')),
  opened_on      date,
  updated_by     uuid references auth.users(id) on delete set null,
  updated_at     timestamptz not null default now(),
  unique (product_id, location)
);
create index inventory_household_idx on public.inventory (household_id, status);

create table public.inventory_movements (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  product_id   uuid not null references public.products(id) on delete cascade,
  kind         text not null check (kind in ('purchase','consume','adjust','waste','return','transfer','recipe','ran_out')),
  quantity     numeric(12,3),
  unit         text,
  reason       text,
  op_id        uuid unique,                      -- idempotencia: la misma operación offline no se aplica dos veces
  created_by   uuid references auth.users(id) on delete set null,
  created_at   timestamptz not null default now()
);
create index inventory_movements_product_idx on public.inventory_movements (product_id, created_at desc);

-- ---------------------------------------------------------------------
-- 6. PRESUPUESTO, LISTA, PRECIOS, RECIBOS Y GASTOS
-- ---------------------------------------------------------------------
create table public.budget_periods (
  id              uuid primary key default gen_random_uuid(),
  household_id    uuid not null references public.households(id) on delete cascade,
  starts_on       date not null,
  ends_on         date not null,
  budget          numeric(12,2) not null default 300 check (budget >= 0),
  status          text not null default 'open' check (status in ('open','closed')),
  confirmed_total numeric(12,2),                 -- gasto real conciliado al cerrar
  notes           text,
  closed_at       timestamptz,
  closed_by       uuid references auth.users(id) on delete set null,
  created_at      timestamptz not null default now(),
  check (ends_on >= starts_on),
  unique (household_id, starts_on)
);
create unique index budget_periods_one_open on public.budget_periods (household_id) where status = 'open';

create table public.receipts (
  id             uuid primary key default gen_random_uuid(),
  household_id   uuid not null references public.households(id) on delete cascade,
  period_id      uuid references public.budget_periods(id) on delete set null,
  store_id       uuid references public.stores(id) on delete set null,
  purchased_at   timestamptz,
  transaction_ref text,
  subtotal       numeric(12,2),
  tax            numeric(12,2),
  total          numeric(12,2),
  file_path      text,
  file_hash      text,
  status         text not null default 'pending' check (status in ('pending','reviewed','reconciled')),
  created_by     uuid references auth.users(id) on delete set null,
  created_at     timestamptz not null default now()
);
create unique index receipts_hash_uq on public.receipts (household_id, file_hash) where file_hash is not null;
create unique index receipts_txn_uq on public.receipts (household_id, store_id, transaction_ref) where transaction_ref is not null;

create table public.shopping_list_items (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  period_id    uuid not null references public.budget_periods(id) on delete cascade,
  product_id   uuid not null references public.products(id) on delete cascade,
  store_id     uuid references public.stores(id) on delete set null,
  quantity     numeric(10,2) not null default 1 check (quantity > 0),
  status       text not null default 'needed' check (status in ('needed','in_cart','bought','skipped')),
  priority     text not null default 'essential' check (priority in ('essential','convenient','optional')),
  planned      boolean not null default true,    -- false = compra no planificada
  source       text not null default 'manual' check (source in ('manual','ran_out','kitchen','scan','menu','request')),
  claimed_by   uuid references auth.users(id) on delete set null,   -- quién lo está comprando
  claimed_at   timestamptz,
  requested_by uuid references auth.users(id) on delete set null,
  op_id        uuid unique,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (period_id, product_id)                 -- el mismo producto no se repite en la lista de la semana
);

create table public.price_observations (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  product_id   uuid not null references public.products(id) on delete cascade,
  store_id     uuid references public.stores(id) on delete set null,
  price        numeric(12,2) not null check (price >= 0),
  pack_qty     numeric(12,3),                    -- cantidad del paquete (180 huevos, 3.77 lb)
  pack_unit    text check (pack_unit in ('lb','oz','kg','g','l','ml','fl_oz','gal','unit','pack')),
  unit_price   numeric(12,4) generated always as (case when pack_qty > 0 then round(price / pack_qty, 4) end) stored,
  discount     numeric(12,2),
  source       text not null check (source in ('shelf','receipt','estimate','web')),
  observed_on  date not null default current_date,
  receipt_id   uuid references public.receipts(id) on delete set null,
  created_by   uuid references auth.users(id) on delete set null,
  created_at   timestamptz not null default now()
);
create index price_obs_product_idx on public.price_observations (product_id, observed_on desc);

create table public.expense_transactions (
  id               uuid primary key default gen_random_uuid(),
  household_id     uuid not null references public.households(id) on delete cascade,
  period_id        uuid not null references public.budget_periods(id) on delete cascade,
  product_id       uuid references public.products(id) on delete set null,
  shopping_item_id uuid references public.shopping_list_items(id) on delete set null,
  receipt_id       uuid references public.receipts(id) on delete set null,
  store_id         uuid references public.stores(id) on delete set null,
  description      text not null,
  quantity         numeric(10,2) not null default 1,
  unit_price       numeric(12,2) not null check (unit_price >= 0),
  tax_rate_pct     numeric(6,3) not null default 0,
  amount           numeric(12,2) generated always as (round(quantity * unit_price * (1 + tax_rate_pct / 100), 2)) stored,
  kind             text not null check (kind in ('estimated','confirmed')),
  budget_category  text not null default 'food'
                   check (budget_category in ('food','cleaning','hygiene','home','stock_up','personal','business')),
  exclude_from_household boolean not null default false,   -- compras del negocio: se registran pero no cuentan
  superseded_by    uuid references public.expense_transactions(id) on delete set null,  -- lo estimado que un recibo ya concilió
  op_id            uuid unique,
  created_by       uuid references auth.users(id) on delete set null,
  created_at       timestamptz not null default now()
);
create index expense_period_idx on public.expense_transactions (period_id, kind);

-- ---------------------------------------------------------------------
-- 7. CONTROL TÉCNICO
-- ---------------------------------------------------------------------
create table public.sync_operations (
  op_id        uuid primary key,                 -- lo genera el teléfono
  household_id uuid not null references public.households(id) on delete cascade,
  user_id      uuid references auth.users(id) on delete set null,
  entity       text not null,
  action       text not null,
  payload      jsonb not null default '{}'::jsonb,
  client_at    timestamptz,
  received_at  timestamptz not null default now()
);

create table public.audit_log (
  id           bigint generated always as identity primary key,
  household_id uuid not null,                    -- sin llave foránea: la bitácora sobrevive aunque se borre el registro
  user_id      uuid,
  action       text not null,
  entity       text not null,
  entity_id    uuid,
  detail       jsonb,
  at           timestamptz not null default now()
);
create index audit_household_idx on public.audit_log (household_id, at desc);

-- ---------------------------------------------------------------------
-- 8. TRIGGERS: updated_at y bitácora de cambios
-- ---------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

create trigger products_touch before update on public.products
  for each row execute function public.touch_updated_at();
create trigger inventory_touch before update on public.inventory
  for each row execute function public.touch_updated_at();
create trigger shopping_touch before update on public.shopping_list_items
  for each row execute function public.touch_updated_at();

create or replace function public.log_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare rec jsonb;
begin
  rec := to_jsonb(coalesce(new, old));
  insert into public.audit_log (household_id, user_id, action, entity, entity_id, detail)
  values ((rec ->> 'household_id')::uuid, auth.uid(), lower(tg_op), tg_table_name,
          (rec ->> 'id')::uuid,
          case when tg_op = 'UPDATE' then jsonb_build_object('before', to_jsonb(old), 'after', to_jsonb(new))
               else rec end);
  return coalesce(new, old);
end $$;

create trigger audit_shopping  after insert or update or delete on public.shopping_list_items for each row execute function public.log_change();
create trigger audit_inventory after insert or update or delete on public.inventory           for each row execute function public.log_change();
create trigger audit_expenses  after insert or update or delete on public.expense_transactions for each row execute function public.log_change();
create trigger audit_prices    after insert or update or delete on public.price_observations   for each row execute function public.log_change();
create trigger audit_periods   after insert or update or delete on public.budget_periods       for each row execute function public.log_change();

-- ---------------------------------------------------------------------
-- 9. VISTAS (con los permisos del usuario que consulta)
-- ---------------------------------------------------------------------
-- Último precio conocido por producto y tienda
create view public.v_latest_prices with (security_invoker = true) as
select distinct on (po.product_id, po.store_id)
       po.household_id, po.product_id, po.store_id, po.price, po.pack_qty, po.pack_unit,
       po.unit_price, po.source, po.observed_on
from public.price_observations po
order by po.product_id, po.store_id, po.observed_on desc, po.created_at desc;

-- Resumen de cada semana: lo confirmado y lo estimado van por separado
create view public.v_period_summary with (security_invoker = true) as
select bp.id as period_id, bp.household_id, bp.starts_on, bp.ends_on, bp.budget, bp.status,
       coalesce(sum(et.amount) filter (where et.kind = 'confirmed' and not et.exclude_from_household), 0) as confirmed_spent,
       coalesce(sum(et.amount) filter (where et.kind = 'estimated' and et.superseded_by is null
                                         and not et.exclude_from_household), 0) as estimated_pending,
       bp.budget
         - coalesce(sum(et.amount) filter (where et.kind = 'confirmed' and not et.exclude_from_household), 0)
         - coalesce(sum(et.amount) filter (where et.kind = 'estimated' and et.superseded_by is null
                                             and not et.exclude_from_household), 0) as remaining
from public.budget_periods bp
left join public.expense_transactions et on et.period_id = bp.id
group by bp.id;

-- ---------------------------------------------------------------------
-- 10. CIERRE DE SEMANA (atómico; no toca el inventario)
-- ---------------------------------------------------------------------
create or replace function public.close_week(p_period uuid, p_confirmed_total numeric default null,
                                             p_next_budget numeric default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare per public.budget_periods; next_id uuid;
begin
  select * into per from public.budget_periods where id = p_period for update;
  if per.id is null then raise exception 'Semana no encontrada'; end if;
  if not public.is_owner(per.household_id) then raise exception 'Solo el administrador cierra la semana'; end if;
  if per.status = 'closed' then raise exception 'La semana ya está cerrada'; end if;

  update public.budget_periods
     set status = 'closed', closed_at = now(), closed_by = auth.uid(),
         confirmed_total = coalesce(p_confirmed_total,
           (select confirmed_spent + estimated_pending from public.v_period_summary where period_id = per.id))
   where id = per.id;

  insert into public.budget_periods (household_id, starts_on, ends_on, budget)
  values (per.household_id, per.ends_on + 1, per.ends_on + 7, coalesce(p_next_budget, per.budget))
  returning id into next_id;

  -- Lo que quedó pendiente pasa a la semana nueva; lo comprado se queda en la vieja
  insert into public.shopping_list_items (household_id, period_id, product_id, store_id, quantity, priority, planned, source)
  select household_id, next_id, product_id, store_id, quantity, priority, true, source
    from public.shopping_list_items
   where period_id = per.id and status in ('needed','in_cart')
  on conflict (period_id, product_id) do nothing;

  return next_id;
end $$;

-- ---------------------------------------------------------------------
-- 11. SEGURIDAD (RLS) — solo los miembros del hogar ven y cambian sus datos
-- ---------------------------------------------------------------------
alter table public.households          enable row level security;
alter table public.household_members   enable row level security;
alter table public.household_invites   enable row level security;
alter table public.household_profiles  enable row level security;
alter table public.stores              enable row level security;
alter table public.tax_rules           enable row level security;
alter table public.ingredients         enable row level security;
alter table public.products            enable row level security;
alter table public.product_barcodes    enable row level security;
alter table public.product_aliases     enable row level security;
alter table public.inventory           enable row level security;
alter table public.inventory_movements enable row level security;
alter table public.budget_periods      enable row level security;
alter table public.receipts            enable row level security;
alter table public.shopping_list_items enable row level security;
alter table public.price_observations  enable row level security;
alter table public.expense_transactions enable row level security;
alter table public.sync_operations     enable row level security;
alter table public.audit_log           enable row level security;

-- Hogar: los miembros lo ven, solo el dueño lo cambia
create policy households_select on public.households for select to authenticated using (public.is_member(id));
create policy households_update on public.households for update to authenticated
  using (public.is_owner(id)) with check (public.is_owner(id));

-- Miembros e invitaciones: los miembros ven, el dueño administra
create policy members_select on public.household_members for select to authenticated using (public.is_member(household_id));
create policy members_owner  on public.household_members for all to authenticated
  using (public.is_owner(household_id)) with check (public.is_owner(household_id));
create policy invites_owner  on public.household_invites for all to authenticated
  using (public.is_owner(household_id)) with check (public.is_owner(household_id));

-- Tablas de configuración: miembros leen, dueño escribe
do $$
declare t text;
begin
  foreach t in array array['household_profiles','stores','tax_rules'] loop
    execute format('create policy %1$s_select on public.%1$I for select to authenticated using (public.is_member(household_id))', t);
    execute format('create policy %1$s_owner on public.%1$I for all to authenticated using (public.is_owner(household_id)) with check (public.is_owner(household_id))', t);
  end loop;
end $$;

-- Tablas del día a día: cualquier miembro lee y escribe
do $$
declare t text;
begin
  foreach t in array array['ingredients','products','product_barcodes','product_aliases','inventory',
                           'inventory_movements','receipts','shopping_list_items','price_observations',
                           'expense_transactions','sync_operations'] loop
    execute format('create policy %1$s_member on public.%1$I for all to authenticated using (public.is_member(household_id)) with check (public.is_member(household_id))', t);
  end loop;
end $$;

-- Semanas: miembros leen; solo el dueño crea o cambia el presupuesto (cerrar va por close_week)
create policy periods_select on public.budget_periods for select to authenticated using (public.is_member(household_id));
create policy periods_owner  on public.budget_periods for all to authenticated
  using (public.is_owner(household_id)) with check (public.is_owner(household_id));

-- Bitácora: solo lectura para miembros (la escriben los triggers)
create policy audit_select on public.audit_log for select to authenticated using (public.is_member(household_id));

-- ---------------------------------------------------------------------
-- 12. PERMISOS (la opción automática está desactivada a propósito)
-- ---------------------------------------------------------------------
grant usage on schema public to authenticated;
grant select, insert, update, delete on
  public.household_members, public.household_invites, public.household_profiles, public.stores,
  public.tax_rules, public.ingredients, public.products, public.product_barcodes, public.product_aliases,
  public.inventory, public.inventory_movements, public.budget_periods, public.receipts,
  public.shopping_list_items, public.price_observations, public.expense_transactions, public.sync_operations
  to authenticated;
grant select, update on public.households to authenticated;
grant select on public.audit_log, public.v_latest_prices, public.v_period_summary to authenticated;
grant execute on function public.is_member(uuid), public.is_owner(uuid), public.my_household(),
  public.accept_invites(), public.close_week(uuid, numeric, numeric) to authenticated;
revoke execute on function public.log_change() from public;

-- ---------------------------------------------------------------------
-- 13. TIEMPO REAL (los 3 iPhone se actualizan solos)
-- ---------------------------------------------------------------------
alter publication supabase_realtime add table
  public.shopping_list_items, public.inventory, public.expense_transactions,
  public.price_observations, public.budget_periods;

-- ---------------------------------------------------------------------
-- 14. ARCHIVOS PRIVADOS (fotos y recibos). Ruta: <household_id>/<archivo>
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('product-photos', 'product-photos', false, 2097152,  array['image/jpeg','image/png','image/webp','image/heic']),
  ('receipts',       'receipts',       false, 10485760, array['image/jpeg','image/png','image/webp','image/heic','application/pdf'])
on conflict (id) do nothing;

create policy files_select on storage.objects for select to authenticated
  using (bucket_id in ('product-photos','receipts')
         and public.is_member(((storage.foldername(name))[1])::uuid));
create policy files_insert on storage.objects for insert to authenticated
  with check (bucket_id in ('product-photos','receipts')
              and public.is_member(((storage.foldername(name))[1])::uuid));
create policy files_update on storage.objects for update to authenticated
  using (bucket_id in ('product-photos','receipts')
         and public.is_member(((storage.foldername(name))[1])::uuid));
create policy files_delete on storage.objects for delete to authenticated
  using (bucket_id in ('product-photos','receipts')
         and public.is_owner(((storage.foldername(name))[1])::uuid));

-- Fin de la migración 001 ✔
