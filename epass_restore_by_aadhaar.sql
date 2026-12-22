-- Migration: epass_restore_by_aadhaar  (applied live 2026-12-22)
--
-- Restore an ePass with the 12-digit Aadhaar number alone.
--
-- The raw Aadhaar number is never stored. The app sends it once in the
-- application insert; a BEFORE INSERT trigger turns it into an HMAC-SHA256
-- (keyed with a secret kept in Supabase Vault), takes the last 4 digits, and
-- clears the raw value. A CHECK constraint guarantees the raw column stays
-- empty. Restore hashes what the passenger types and looks for that hash.
--
-- Passes applied before this change have no hash, so they cannot be restored
-- this way.

-- 1. Columns
alter table public.epasses
  add column if not exists aadhaar_number text,      -- write-only: always cleared by the trigger
  add column if not exists aadhaar_hmac   text;
alter table public.epasses
  add constraint epasses_aadhaar_number_never_stored check (aadhaar_number is null);
create index if not exists epasses_aadhaar_hmac_idx on public.epasses (aadhaar_hmac)
  where aadhaar_hmac is not null;

alter table public.epass_recovery_attempts
  add column if not exists aadhaar_hmac text,
  add column if not exists client_key   text;
create index if not exists epass_recovery_attempts_recent_idx
  on public.epass_recovery_attempts (attempted_at desc);

-- The attempts table is only touched by SECURITY DEFINER functions.
revoke all on public.epass_recovery_attempts from anon, authenticated;
grant select on public.epass_recovery_attempts to authenticated;   -- RLS: staff only

-- 2. HMAC key, generated inside the database and kept in Vault
select vault.create_secret(
  encode(extensions.gen_random_bytes(32), 'hex'),
  'aadhaar_hmac_key',
  'Key for hashing Aadhaar numbers on ePasses. Rotating it breaks restore for every existing pass.'
)
where not exists (select 1 from vault.secrets where name = 'aadhaar_hmac_key');

-- 3. Hash helper: not callable by app users
create or replace function public.aadhaar_hmac(p_aadhaar text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select encode(extensions.hmac(p_aadhaar, s.decrypted_secret, 'sha256'), 'hex')
    from vault.decrypted_secrets s
   where s.name = 'aadhaar_hmac_key'
$$;
revoke all on function public.aadhaar_hmac(text) from public, anon, authenticated;

-- 4. Trigger: hash, keep last 4, drop the raw number
create or replace function public.hash_epass_aadhaar()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.aadhaar_number is null then
    new.aadhaar_hmac := null;            -- a client cannot plant its own hash
    return new;
  end if;
  if new.aadhaar_number !~ '^[2-9][0-9]{11}$' then
    raise exception 'Aadhaar number must be 12 digits.' using errcode = '22023';
  end if;
  new.aadhaar_hmac   := public.aadhaar_hmac(new.aadhaar_number);
  new.aadhaar_last4  := right(new.aadhaar_number, 4);
  new.aadhaar_number := null;
  return new;
end $$;
revoke all on function public.hash_epass_aadhaar() from public, anon, authenticated;

drop trigger if exists trg_epass_hash_aadhaar on public.epasses;
create trigger trg_epass_hash_aadhaar
  before insert on public.epasses
  for each row execute function public.hash_epass_aadhaar();

-- 5. Restore by Aadhaar
create or replace function public.recover_epass_by_aadhaar(p_aadhaar text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash   text;
  v_client text;
  v_pass   text;
  v_token  uuid;
begin
  if p_aadhaar is null or p_aadhaar !~ '^[2-9][0-9]{11}$' then
    return null;
  end if;

  v_hash   := public.aadhaar_hmac(p_aadhaar);
  v_client := md5(coalesce(
                split_part(current_setting('request.headers', true)::json->>'x-forwarded-for', ',', 1),
                'unknown'));

  -- Twenty wrong tries per connection per hour.
  if (select count(*) from public.epass_recovery_attempts
       where client_key = v_client and not succeeded
         and attempted_at > now() - interval '1 hour') >= 20 then
    raise exception 'Too many attempts. Try again in an hour or visit the depot.' using errcode = '22023';
  end if;
  -- Five restores of the same pass holder per hour.
  if (select count(*) from public.epass_recovery_attempts
       where aadhaar_hmac = v_hash
         and attempted_at > now() - interval '1 hour') >= 5 then
    raise exception 'Too many attempts for this Aadhaar. Try again in an hour or visit the depot.' using errcode = '22023';
  end if;

  -- The newest live pass for this Aadhaar.
  update public.epasses e
     set access_token = gen_random_uuid()
   where e.pass_id = (select pass_id from public.epasses
                       where aadhaar_hmac = v_hash and status in ('active', 'pending')
                       order by created_at desc limit 1)
  returning e.pass_id, e.access_token into v_pass, v_token;

  insert into public.epass_recovery_attempts (pass_id, aadhaar_hmac, client_key, succeeded)
  values (v_pass, v_hash, v_client, v_pass is not null);

  if v_pass is null then
    return null;     -- one generic message on the client for every failure
  end if;
  return json_build_object('pass_id', v_pass, 'token', v_token);
end $$;
revoke all on function public.recover_epass_by_aadhaar(text) from public;
grant execute on function public.recover_epass_by_aadhaar(text) to anon, authenticated;
