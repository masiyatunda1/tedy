-- Claim required signup phone numbers privately and reject duplicates atomically.
begin;

create or replace function public.mw_claim_signup_phone()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  metadata jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  raw_phone text;
  digits text;
begin
  raw_phone := coalesce(
    nullif(btrim(metadata->>'mw_phone'), ''),
    nullif(btrim(metadata->>'whatsapp_phone'), '')
  );
  digits := regexp_replace(coalesce(raw_phone, ''), '\D', '', 'g');

  if raw_phone is null or raw_phone !~ '^\+?[1-9][0-9]{7,14}$' then
    raise exception 'MW_PHONE_INVALID' using errcode = '22023';
  end if;
  if nullif(metadata->>'phone_digits', '') is not null
    and regexp_replace(metadata->>'phone_digits', '\D', '', 'g') <> digits then
    raise exception 'MW_PHONE_INVALID' using errcode = '22023';
  end if;

  if exists (
    select 1
    from public.mw_account_private account
    where account.phone_digits = digits
      and account.user_id <> new.id
    union all
    select 1
    from auth.users existing
    where existing.id <> new.id
      and (
        regexp_replace(coalesce(existing.phone, ''), '\D', '', 'g') = digits
        or regexp_replace(coalesce(existing.raw_user_meta_data->>'phone_digits', ''), '\D', '', 'g') = digits
        or regexp_replace(coalesce(existing.raw_user_meta_data->>'mw_phone', ''), '\D', '', 'g') = digits
        or regexp_replace(coalesce(existing.raw_user_meta_data->>'whatsapp_phone', ''), '\D', '', 'g') = digits
      )
  ) then
    raise exception 'MW_PHONE_ALREADY_REGISTERED'
      using errcode = '23505', constraint = 'mw_account_private_phone_idx';
  end if;

  insert into public.mw_account_private (user_id, phone, phone_digits, updated_at)
  values (new.id, '+' || digits, digits, now())
  on conflict (user_id) do update set
    phone = excluded.phone,
    phone_digits = excluded.phone_digits,
    updated_at = excluded.updated_at;
  return new;
end;
$$;

revoke all on function public.mw_claim_signup_phone() from public, anon, authenticated;
drop trigger if exists mw_claim_signup_phone on auth.users;
create trigger mw_claim_signup_phone
  after insert on auth.users
  for each row execute function public.mw_claim_signup_phone();

commit;
