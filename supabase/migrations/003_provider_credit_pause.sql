begin;

alter table public.hf_ai_usage
  add column provider_credit_exhausted boolean not null default false;

-- Flag only a failed provider call. The pause is scoped to its credit period.
alter table public.hf_ai_usage
  add constraint hf_ai_usage_provider_credit_failed
  check (not provider_credit_exhausted or status = 'failed');

create or replace function public.hf_reserve_ai(
  p_id uuid, p_household uuid, p_user uuid, p_max_cost integer
) returns text language plpgsql security definer set search_path = '' as $$
declare
  credit public.hf_credit_periods%rowtype;
  spent bigint;
  daily bigint;
  provider_exhausted boolean;
begin
  if not exists (select 1 from public.household_members where household_id = p_household and user_id = p_user)
    then return 'forbidden'; end if;
  select * into credit from public.hf_credit_periods
    where tstzrange(starts_at, ends_at, '[)') @> now() for update;
  if not found then return 'credits_inactive'; end if;
  if exists (select 1 from public.hf_ai_usage where id = p_id) then return 'duplicate'; end if;
  select coalesce(sum(coalesce(billed_micros, max_cost_micros)), 0),
         count(*) filter (where created_at > now() - interval '24 hours'),
         coalesce(bool_or(provider_credit_exhausted), false)
    into spent, daily, provider_exhausted from public.hf_ai_usage where credit_period_id = credit.id;
  if provider_exhausted then return 'provider_credit'; end if;
  -- Serialize outbound calls against the shared grant so another household
  -- cannot dispatch while a provider credit response is being recorded.
  if exists (select 1 from public.hf_ai_usage where credit_period_id = credit.id
      and status = 'reserved' and created_at > now() - interval '2 minutes')
    then return 'busy'; end if;
  if p_max_cost <= 0 or spent + p_max_cost > credit.allowance_micros then return 'credits_limit'; end if;
  if daily >= credit.daily_requests then return 'rate_limit'; end if;
  insert into public.hf_ai_usage(id, credit_period_id, household_id, user_id, max_cost_micros)
    values (p_id, credit.id, p_household, p_user, p_max_cost);
  return 'ok';
end;
$$;

commit;
