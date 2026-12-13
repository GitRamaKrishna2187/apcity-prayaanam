-- Migration "ad_applications" — applied to Supabase project cestbejutcylclapdqqy on 13 Dec 2026
-- (supabase_migrations version 20261213114223). Kept here for the record; do not run it twice.
--
-- In-bus advertising applications: anyone may apply from the app's Advertise screen;
-- only depot staff (is_staff()) read and decide, in the authority portal's Advertisements page.

create table public.ad_applications (
  id                uuid primary key default gen_random_uuid(),
  ad_id             text not null unique check (ad_id ~ '^ADV-[0-9]{2}-[0-9A-Z]{8}$'),
  owner_name        text not null check (char_length(btrim(owner_name)) between 2 and 120),
  firm_name         text not null check (char_length(btrim(firm_name)) between 2 and 160),
  business_type     text not null check (char_length(btrim(business_type)) between 2 and 80),
  ad_period         text not null check (ad_period in ('1_week', '1_month', '3_months')),
  business_location text not null check (char_length(btrim(business_location)) between 3 and 300),
  other_details     text check (other_details is null or char_length(other_details) <= 1500),
  mobile            text not null check (mobile ~ '^[6-9][0-9]{9}$'),
  city              text check (city is null or char_length(city) <= 40),
  -- section -> storage path in the private ad-docs bucket, e.g. {"owner": "ADV-26-XXXX/owner.pdf"}
  attachments       jsonb not null default '{}'::jsonb check (jsonb_typeof(attachments) = 'object'),
  status            text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  rejection_reason  text check (rejection_reason is null or char_length(rejection_reason) <= 500),
  reviewed_by       text,
  reviewed_at       timestamptz,
  access_token      uuid not null default gen_random_uuid(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index ad_applications_status_created_idx on public.ad_applications (status, created_at desc);
comment on table public.ad_applications is 'Applications to advertise inside APSRTC buses (APCityPrayaanam app). Approved by depot staff in the authority portal.';

-- New rows: the server owns status, review fields and the token; attachment paths must sit under this ad_id
create or replace function public.enforce_ad_application()
returns trigger language plpgsql set search_path = '' as $$
declare k text; v text;
begin
  new.status := 'pending';
  new.rejection_reason := null; new.reviewed_by := null; new.reviewed_at := null;
  new.access_token := gen_random_uuid();
  new.created_at := now(); new.updated_at := now();
  for k, v in select key, value #>> '{}' from jsonb_each(new.attachments) loop
    if k not in ('owner', 'firm', 'business_type', 'period', 'location', 'other') then
      raise exception 'unknown attachment section %', k;
    end if;
    if v is null or v !~ ('^' || new.ad_id || '/[a-z_]+\.(pdf|jpg)$') then
      raise exception 'attachment path for % must be inside %/', k, new.ad_id;
    end if;
  end loop;
  return new;
end $$;
create trigger trg_ad_application before insert on public.ad_applications
  for each row execute function public.enforce_ad_application();

create or replace function public.touch_ad_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;
create trigger trg_ad_updated_at before update on public.ad_applications
  for each row execute function public.touch_ad_updated_at();

alter table public.ad_applications enable row level security;
create policy ad_apply on public.ad_applications for insert to anon, authenticated with check (true);
create policy ad_staff_read on public.ad_applications for select to authenticated using ((select public.is_staff()));
create policy ad_staff_update on public.ad_applications for update to authenticated
  using ((select public.is_staff())) with check ((select public.is_staff()));
revoke delete, truncate on public.ad_applications from anon, authenticated;

-- The applicant's phone gets its private token once, right after submitting (same as ePass)
create or replace function public.claim_ad_token(p_ad_id text, p_mobile text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  select a.access_token into v from public.ad_applications a
   where a.ad_id = p_ad_id and a.mobile = p_mobile and a.created_at > now() - interval '10 minutes';
  return v;
end $$;

-- The applicant reads only their own application's status
create or replace function public.get_my_ad(p_ad_id text, p_token uuid)
returns table (ad_id text, owner_name text, firm_name text, business_type text, ad_period text,
               business_location text, status text, rejection_reason text, created_at timestamptz, reviewed_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select a.ad_id, a.owner_name, a.firm_name, a.business_type, a.ad_period, a.business_location,
         a.status, a.rejection_reason, a.created_at, a.reviewed_at
  from public.ad_applications a
  where a.ad_id = p_ad_id and a.access_token = p_token
$$;
revoke all on function public.claim_ad_token(text, text) from public;
revoke all on function public.get_my_ad(text, uuid) from public;
grant execute on function public.claim_ad_token(text, text) to anon, authenticated;
grant execute on function public.get_my_ad(text, uuid) to anon, authenticated;
revoke all on function public.enforce_ad_application() from public, anon, authenticated;
revoke all on function public.touch_ad_updated_at() from public, anon, authenticated;

-- Private bucket for the uploaded PDFs / photos (3 MB each)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ad-docs', 'ad-docs', false, 3145728, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do nothing;
create policy ad_docs_insert on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'ad-docs');
create policy ad_docs_staff_read on storage.objects for select to authenticated
  using (bucket_id = 'ad-docs' and (select public.is_staff()));
