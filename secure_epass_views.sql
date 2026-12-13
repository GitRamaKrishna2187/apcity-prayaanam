-- Migration "secure_epass_views" — applied to Supabase project cestbejutcylclapdqqy on 13 Dec 2026.
-- Kept here for the record; do not run it twice.
--
-- These two views ran with the owner's rights, so anyone holding the public anon key could read
-- e-Pass applicants' names, mobiles, dates of birth, Aadhaar last 4 and document paths.
-- security_invoker makes them obey the base tables' row-level security (epasses and pass_scans:
-- staff-only read), so only signed-in depot staff see rows. The portal signs in as staff.
-- Undo: alter view ... set (security_invoker = off); grant select on ... to anon;
alter view public.epass_review_queue   set (security_invoker = on);
alter view public.pass_sharing_signals set (security_invoker = on);
revoke select on public.epass_review_queue   from anon;
revoke select on public.pass_sharing_signals from anon;
