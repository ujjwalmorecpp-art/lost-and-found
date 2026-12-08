-- ============================================================================
-- Lost & Found Station — Hardened Supabase database setup
-- Paste this whole file into Supabase -> SQL Editor -> Run.
-- Includes:
--   - Explicit staff allowlist (public.staff_users) so arbitrary authenticated
--     accounts CANNOT access Library Desk or read private records.
--   - Strict validation on photo size/format and item/claim/lost inputs.
--   - Lost Item Reports + Library Response two-way messaging tables and RPCs.
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- Sequences & Tables
-- ----------------------------------------------------------------------------

create sequence if not exists public.item_ref_seq start with 1 increment by 1;
create sequence if not exists public.lost_ref_seq start with 1 increment by 1;

create table if not exists public.staff_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  display_name text not null default 'Library Staff',
  role text not null default 'staff' check (role in ('admin', 'staff')),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),
  ref text not null unique,
  category text not null,
  title text not null,
  description text not null,
  found_location text not null,
  found_date date not null,
  status text not null default 'pending_dropoff',
  finder_name text,
  finder_contact text,
  staff_notes text,
  photo text,
  created_at timestamptz not null default now(),
  received_at timestamptz,
  returned_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.items drop constraint if exists items_category_check;
alter table public.items add constraint items_category_check
  check (category in ('id-card','bottle','calculator','umbrella','lab-coat','electronics','stationery','other'));

alter table public.items drop constraint if exists items_status_check;
alter table public.items add constraint items_status_check
  check (status in ('pending_dropoff','available','claim_pending','ready','returned','archived'));

alter table public.items drop constraint if exists items_photo_check;
alter table public.items add constraint items_photo_check
  check (photo is null or (length(photo) <= 2097152 and photo ~* '^data:image/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$'));

create table if not exists public.claims (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.items(id) on delete cascade,
  claim_code text not null unique,
  claimant_name text not null,
  claimant_contact text not null,
  proof text not null,
  status text not null default 'pending',
  staff_response text,
  responded_by text,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  updated_at timestamptz not null default now(),
  collected_at timestamptz
);

alter table public.claims drop constraint if exists claims_status_check;
alter table public.claims add constraint claims_status_check
  check (status in ('pending','approved','rejected','collected'));

create table if not exists public.lost_reports (
  id uuid primary key default gen_random_uuid(),
  lost_ref text not null unique,
  track_code text not null unique,
  category text not null,
  title text not null,
  description text not null,
  lost_location text not null,
  lost_date date not null,
  urgency text not null default 'normal' check (urgency in ('normal', 'urgent')),
  photo text,
  reporter_name text not null,
  reporter_contact text not null,
  status text not null default 'open' check (status in ('open','investigating','matched','resolved','closed')),
  matched_item_ref text,
  staff_response text,
  responded_by text,
  responded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.lost_reports drop constraint if exists lost_reports_category_check;
alter table public.lost_reports add constraint lost_reports_category_check
  check (category in ('id-card','bottle','calculator','umbrella','lab-coat','electronics','stationery','other'));

alter table public.lost_reports drop constraint if exists lost_reports_photo_check;
alter table public.lost_reports add constraint lost_reports_photo_check
  check (photo is null or (length(photo) <= 2097152 and photo ~* '^data:image/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$'));

create table if not exists public.lost_messages (
  id uuid primary key default gen_random_uuid(),
  lost_report_id uuid not null references public.lost_reports(id) on delete cascade,
  sender_role text not null check (sender_role in ('library','owner')),
  sender_name text not null,
  message text not null,
  created_at timestamptz not null default now()
);

create index if not exists items_status_idx on public.items (status);
create index if not exists items_created_idx on public.items (created_at desc);
create index if not exists claims_item_idx on public.claims (item_id);
create index if not exists claims_status_idx on public.claims (status);
create index if not exists lost_reports_status_idx on public.lost_reports (status);
create index if not exists lost_reports_created_idx on public.lost_reports (created_at desc);
create index if not exists lost_messages_report_idx on public.lost_messages (lost_report_id, created_at asc);

-- Keep updated_at accurate on edits.
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists items_touch_updated_at on public.items;
create trigger items_touch_updated_at
before update on public.items
for each row execute function public.touch_updated_at();

drop trigger if exists claims_touch_updated_at on public.claims;
create trigger claims_touch_updated_at
before update on public.claims
for each row execute function public.touch_updated_at();

drop trigger if exists lost_reports_touch_updated_at on public.lost_reports;
create trigger lost_reports_touch_updated_at
before update on public.lost_reports
for each row execute function public.touch_updated_at();

-- ----------------------------------------------------------------------------
-- Staff allowlist verification helper (prevents non-staff auth users entering)
-- ----------------------------------------------------------------------------

create or replace function public.is_library_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    coalesce(auth.role(), '') = 'authenticated'
    and exists (
      select 1
      from public.staff_users su
      where su.user_id = auth.uid()
        and su.is_active = true
    );
$$;

-- ----------------------------------------------------------------------------
-- Reference + code helpers
-- ----------------------------------------------------------------------------

create or replace function public.next_item_ref()
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  return 'LF-' || lpad(nextval('public.item_ref_seq')::text, 3, '0');
end;
$$;

create or replace function public.next_lost_ref()
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  return 'LR-' || lpad(nextval('public.lost_ref_seq')::text, 3, '0');
end;
$$;

create or replace function public.generate_safe_code(p_len integer default 8)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  code text;
  i integer;
begin
  loop
    code := '';
    for i in 1..greatest(6, least(p_len, 12)) loop
      code := code || substr(alphabet, 1 + floor(random() * length(alphabet))::integer, 1);
    end loop;
    exit when not exists (select 1 from public.claims where claim_code = code)
          and not exists (select 1 from public.lost_reports where track_code = code);
  end loop;
  return code;
end;
$$;

create or replace function public.is_valid_photo_data_url(p_photo text)
returns boolean
language sql
immutable
as $$
  select p_photo is null
    or trim(p_photo) = ''
    or (
      length(p_photo) <= 2097152
      and p_photo ~* '^data:image/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$'
    );
$$;

-- ----------------------------------------------------------------------------
-- Public views (only safe, non-sensitive columns)
-- ----------------------------------------------------------------------------

create or replace view public.public_items as
select
  id, ref, category, title, description, photo,
  found_location, found_date, status,
  created_at, received_at, returned_at
from public.items
where status not in ('pending_dropoff', 'archived');

create or replace view public.public_lost_reports as
select
  id, lost_ref, category, title, description,
  lost_location, lost_date, urgency, photo, status,
  matched_item_ref, staff_response, responded_at,
  created_at, updated_at
from public.lost_reports
where status <> 'closed';

-- ----------------------------------------------------------------------------
-- Public RPCs
-- ----------------------------------------------------------------------------

create or replace function public.report_found_item(
  p_category text,
  p_title text,
  p_description text,
  p_location text,
  p_found_date date,
  p_finder_name text default null,
  p_finder_contact text default null,
  p_photo text default null
)
returns table (item_id uuid, ref text)
language plpgsql
security definer
set search_path = public
as $$
declare
  new_id uuid;
  new_ref text;
begin
  if p_category is null or p_category not in ('id-card','bottle','calculator','umbrella','lab-coat','electronics','stationery','other') then
    raise exception 'INVALID_CATEGORY';
  end if;
  if length(trim(coalesce(p_title, ''))) < 3 then
    raise exception 'INVALID_TITLE';
  end if;
  if length(trim(coalesce(p_description, ''))) < 8 then
    raise exception 'INVALID_DESCRIPTION';
  end if;
  if p_location is null or length(trim(p_location)) = 0 then
    raise exception 'INVALID_LOCATION';
  end if;
  if p_found_date is null or p_found_date > current_date then
    raise exception 'INVALID_DATE';
  end if;
  if not public.is_valid_photo_data_url(p_photo) then
    raise exception 'INVALID_PHOTO';
  end if;

  new_ref := public.next_item_ref();

  insert into public.items (
    ref, category, title, description, found_location, found_date,
    status, finder_name, finder_contact, photo
  ) values (
    new_ref, p_category, left(trim(p_title), 90), left(trim(p_description), 300),
    left(trim(p_location), 60), p_found_date, 'pending_dropoff',
    nullif(left(trim(coalesce(p_finder_name, '')), 80), ''),
    nullif(left(trim(coalesce(p_finder_contact, '')), 20), ''),
    nullif(trim(coalesce(p_photo, '')), '')
  )
  returning id into new_id;

  return query select new_id, new_ref;
end;
$$;

create or replace function public.submit_claim(
  p_ref text,
  p_name text,
  p_contact text,
  p_proof text
)
returns table (claim_code text, claim_id uuid, item_ref text, item_title text)
language plpgsql
security definer
set search_path = public
as $$
declare
  target public.items;
  new_code text;
  new_claim_id uuid;
begin
  if length(trim(coalesce(p_name, ''))) < 2 then
    raise exception 'INVALID_NAME';
  end if;
  if length(trim(coalesce(p_contact, ''))) < 7 then
    raise exception 'INVALID_CONTACT';
  end if;
  if length(trim(coalesce(p_proof, ''))) < 12 then
    raise exception 'INVALID_PROOF';
  end if;

  select * into target
  from public.items
  where upper(ref) = upper(trim(coalesce(p_ref, '')))
  for update;

  if not found then
    raise exception 'ITEM_NOT_FOUND';
  end if;
  if target.status <> 'available' then
    raise exception 'ITEM_NOT_AVAILABLE';
  end if;

  new_code := public.generate_safe_code(8);

  insert into public.claims (item_id, claim_code, claimant_name, claimant_contact, proof, status)
  values (target.id, new_code, left(trim(p_name), 80), left(trim(p_contact), 20), left(trim(p_proof), 400), 'pending')
  returning id into new_claim_id;

  update public.items
  set status = 'claim_pending'
  where id = target.id;

  return query select new_code, new_claim_id, target.ref, target.title;
end;
$$;

create or replace function public.get_claim_status(p_code text)
returns table (
  claim_code text,
  claim_status text,
  staff_response text,
  responded_by text,
  item_ref text,
  item_title text,
  found_location text,
  submitted_at timestamptz,
  reviewed_at timestamptz,
  updated_at timestamptz,
  collected_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  select
    c.claim_code,
    c.status,
    c.staff_response,
    c.responded_by,
    i.ref,
    i.title,
    i.found_location,
    c.created_at,
    c.reviewed_at,
    c.updated_at,
    c.collected_at
  from public.claims c
  join public.items i on i.id = c.item_id
  where upper(c.claim_code) = upper(trim(coalesce(p_code, '')))
  limit 1;
end;
$$;

create or replace function public.post_lost_report(
  p_category text,
  p_title text,
  p_description text,
  p_location text,
  p_lost_date date,
  p_urgency text,
  p_name text,
  p_contact text,
  p_photo text default null
)
returns table (id uuid, lost_ref text, track_code text, title text)
language plpgsql
security definer
set search_path = public
as $$
declare
  new_id uuid;
  new_ref text;
  new_code text;
  clean_urgency text := case when p_urgency = 'urgent' then 'urgent' else 'normal' end;
begin
  if p_category is null or p_category not in ('id-card','bottle','calculator','umbrella','lab-coat','electronics','stationery','other') then
    raise exception 'INVALID_CATEGORY';
  end if;
  if length(trim(coalesce(p_title, ''))) < 3 then
    raise exception 'INVALID_TITLE';
  end if;
  if length(trim(coalesce(p_description, ''))) < 8 then
    raise exception 'INVALID_DESCRIPTION';
  end if;
  if p_location is null or length(trim(p_location)) = 0 then
    raise exception 'INVALID_LOCATION';
  end if;
  if p_lost_date is null or p_lost_date > current_date then
    raise exception 'INVALID_DATE';
  end if;
  if length(trim(coalesce(p_name, ''))) < 2 then
    raise exception 'INVALID_NAME';
  end if;
  if length(trim(coalesce(p_contact, ''))) < 7 then
    raise exception 'INVALID_CONTACT';
  end if;
  if not public.is_valid_photo_data_url(p_photo) then
    raise exception 'INVALID_PHOTO';
  end if;

  new_ref := public.next_lost_ref();
  new_code := public.generate_safe_code(8);

  insert into public.lost_reports (
    lost_ref, track_code, category, title, description, lost_location, lost_date,
    urgency, photo, reporter_name, reporter_contact, status
  ) values (
    new_ref, new_code, p_category, left(trim(p_title), 90), left(trim(p_description), 400),
    left(trim(p_location), 60), p_lost_date, clean_urgency,
    nullif(trim(coalesce(p_photo, '')), ''),
    left(trim(p_name), 80), left(trim(p_contact), 20), 'open'
  )
  returning lost_reports.id into new_id;

  return query select new_id, new_ref, new_code, left(trim(p_title), 90);
end;
$$;

create or replace function public.get_lost_report_status(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  rep public.lost_reports;
  clean text := upper(trim(coalesce(p_code, '')));
  unlocked boolean;
  msgs jsonb;
begin
  select * into rep
  from public.lost_reports
  where upper(track_code) = clean or upper(lost_ref) = clean
  limit 1;

  if not found then
    return null;
  end if;

  unlocked := (upper(rep.track_code) = clean);

  if unlocked then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id,
      'sender_role', m.sender_role,
      'sender_name', m.sender_name,
      'message', m.message,
      'created_at', m.created_at
    ) order by m.created_at asc), '[]'::jsonb)
    into msgs
    from public.lost_messages m
    where m.lost_report_id = rep.id;
  else
    msgs := '[]'::jsonb;
  end if;

  return jsonb_build_object(
    'kind', 'lost',
    'unlocked', unlocked,
    'lost_ref', rep.lost_ref,
    'track_code', case when unlocked then rep.track_code else null end,
    'category', rep.category,
    'title', rep.title,
    'description', rep.description,
    'lost_location', rep.lost_location,
    'lost_date', rep.lost_date,
    'urgency', rep.urgency,
    'status', rep.status,
    'matched_item_ref', rep.matched_item_ref,
    'staff_response', rep.staff_response,
    'responded_by', rep.responded_by,
    'responded_at', rep.responded_at,
    'messages', msgs,
    'created_at', rep.created_at,
    'updated_at', rep.updated_at
  );
end;
$$;

create or replace function public.add_owner_lost_reply(p_code text, p_message text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  rep public.lost_reports;
  clean text := upper(trim(coalesce(p_code, '')));
  msg text := left(trim(coalesce(p_message, '')), 400);
begin
  if length(msg) < 3 then
    raise exception 'INVALID_MESSAGE';
  end if;

  select * into rep from public.lost_reports where upper(track_code) = clean for update;
  if not found then
    raise exception 'REPORT_NOT_FOUND';
  end if;
  if rep.status = 'closed' then
    raise exception 'REPORT_CLOSED';
  end if;

  insert into public.lost_messages (lost_report_id, sender_role, sender_name, message)
  values (rep.id, 'owner', rep.reporter_name, msg);

  update public.lost_reports set updated_at = now() where id = rep.id;
  return public.get_lost_report_status(clean);
end;
$$;

-- ----------------------------------------------------------------------------
-- Staff-only RPCs (strictly enforced via public.is_library_staff())
-- ----------------------------------------------------------------------------

create or replace function public.staff_log_item(
  p_category text,
  p_title text,
  p_description text,
  p_location text,
  p_found_date date,
  p_finder_name text default null,
  p_finder_contact text default null,
  p_staff_notes text default null,
  p_photo text default null
)
returns table (item_id uuid, ref text)
language plpgsql
security definer
set search_path = public
as $$
declare
  new_id uuid;
  new_ref text;
begin
  if not public.is_library_staff() then
    raise exception 'NOT_AUTHORIZED';
  end if;
  if p_category is null or p_category not in ('id-card','bottle','calculator','umbrella','lab-coat','electronics','stationery','other') then
    raise exception 'INVALID_CATEGORY';
  end if;
  if length(trim(coalesce(p_title, ''))) < 3 then
    raise exception 'INVALID_TITLE';
  end if;
  if length(trim(coalesce(p_description, ''))) < 8 then
    raise exception 'INVALID_DESCRIPTION';
  end if;
  if p_location is null or length(trim(p_location)) = 0 then
    raise exception 'INVALID_LOCATION';
  end if;
  if p_found_date is null or p_found_date > current_date then
    raise exception 'INVALID_DATE';
  end if;
  if not public.is_valid_photo_data_url(p_photo) then
    raise exception 'INVALID_PHOTO';
  end if;

  new_ref := public.next_item_ref();

  insert into public.items (
    ref, category, title, description, found_location, found_date,
    status, finder_name, finder_contact, staff_notes, photo, received_at
  ) values (
    new_ref, p_category, left(trim(p_title), 90), left(trim(p_description), 300),
    left(trim(p_location), 60), p_found_date, 'available',
    nullif(left(trim(coalesce(p_finder_name, '')), 80), ''),
    nullif(left(trim(coalesce(p_finder_contact, '')), 20), ''),
    nullif(left(trim(coalesce(p_staff_notes, '')), 500), ''),
    nullif(trim(coalesce(p_photo, '')), ''),
    now()
  )
  returning id into new_id;

  return query select new_id, new_ref;
end;
$$;

create or replace function public.staff_update_item(
  p_item_id uuid,
  p_category text,
  p_title text,
  p_description text,
  p_location text,
  p_found_date date,
  p_finder_name text default null,
  p_finder_contact text default null,
  p_staff_notes text default null,
  p_photo text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_library_staff() then
    raise exception 'NOT_AUTHORIZED';
  end if;
  if p_category is null or p_category not in ('id-card','bottle','calculator','umbrella','lab-coat','electronics','stationery','other') then
    raise exception 'INVALID_CATEGORY';
  end if;
  if length(trim(coalesce(p_title, ''))) < 3 then
    raise exception 'INVALID_TITLE';
  end if;
  if length(trim(coalesce(p_description, ''))) < 8 then
    raise exception 'INVALID_DESCRIPTION';
  end if;
  if p_location is null or length(trim(p_location)) = 0 then
    raise exception 'INVALID_LOCATION';
  end if;
  if p_found_date is null or p_found_date > current_date then
    raise exception 'INVALID_DATE';
  end if;
  if not public.is_valid_photo_data_url(p_photo) then
    raise exception 'INVALID_PHOTO';
  end if;

  update public.items
  set
    category = p_category,
    title = left(trim(p_title), 90),
    description = left(trim(p_description), 300),
    found_location = left(trim(p_location), 60),
    found_date = p_found_date,
    finder_name = nullif(left(trim(coalesce(p_finder_name, '')), 80), ''),
    finder_contact = nullif(left(trim(coalesce(p_finder_contact, '')), 20), ''),
    staff_notes = nullif(left(trim(coalesce(p_staff_notes, '')), 500), ''),
    photo = nullif(trim(coalesce(p_photo, '')), '')
  where id = p_item_id;

  if not found then
    raise exception 'ITEM_NOT_FOUND';
  end if;
end;
$$;

create or replace function public.confirm_item_received(p_item_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_status text;
begin
  if not public.is_library_staff() then
    raise exception 'NOT_AUTHORIZED';
  end if;

  select status into current_status from public.items where id = p_item_id for update;
  if not found then raise exception 'ITEM_NOT_FOUND'; end if;
  if current_status <> 'pending_dropoff' then raise exception 'ALREADY_RECEIVED'; end if;

  update public.items set status = 'available', received_at = now() where id = p_item_id;
end;
$$;

create or replace function public.review_claim(p_claim_id uuid, p_decision text, p_response text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  target public.claims;
  staff_name text;
begin
  if not public.is_library_staff() then
    raise exception 'NOT_AUTHORIZED';
  end if;

  select display_name into staff_name from public.staff_users where user_id = auth.uid();
  select * into target from public.claims where id = p_claim_id for update;
  if not found then raise exception 'CLAIM_NOT_FOUND'; end if;
  if target.status <> 'pending' then raise exception 'ALREADY_REVIEWED'; end if;

  if p_decision = 'approved' then
    update public.claims
    set status = 'approved', staff_response = nullif(trim(coalesce(p_response, '')), ''), responded_by = staff_name, reviewed_at = now()
    where id = target.id;
    update public.claims set status = 'rejected', reviewed_at = now() where item_id = target.item_id and id <> target.id and status = 'pending';
    update public.items set status = 'ready' where id = target.item_id;
  elsif p_decision = 'rejected' then
    update public.claims
    set status = 'rejected', staff_response = nullif(trim(coalesce(p_response, '')), ''), responded_by = staff_name, reviewed_at = now()
    where id = target.id;
    if not exists (select 1 from public.claims where item_id = target.item_id and status = 'pending') then
      update public.items set status = 'available' where id = target.item_id and status = 'claim_pending';
    end if;
  else
    raise exception 'BAD_DECISION';
  end if;
end;
$$;

create or replace function public.mark_item_returned(p_item_id uuid, p_claim_code text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_status text;
  approved_code text;
begin
  if not public.is_library_staff() then
    raise exception 'NOT_AUTHORIZED';
  end if;

  select status into current_status from public.items where id = p_item_id for update;
  if not found then raise exception 'ITEM_NOT_FOUND'; end if;
  if current_status = 'claim_pending' then raise exception 'CLAIM_IN_REVIEW'; end if;
  if current_status not in ('ready', 'available') then raise exception 'NOT_RETURNABLE'; end if;

  if current_status = 'ready' then
    select claim_code into approved_code from public.claims where item_id = p_item_id and status = 'approved' limit 1;
    if approved_code is not null and upper(trim(coalesce(p_claim_code, ''))) <> upper(approved_code) then
      raise exception 'CLAIM_CODE_MISMATCH';
    end if;
  end if;

  update public.items set status = 'returned', returned_at = now() where id = p_item_id;
  update public.claims set status = 'collected', collected_at = now() where item_id = p_item_id and status = 'approved';
end;
$$;

create or replace function public.archive_item(p_item_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_status text;
begin
  if not public.is_library_staff() then
    raise exception 'NOT_AUTHORIZED';
  end if;

  select status into current_status from public.items where id = p_item_id for update;
  if not found then raise exception 'ITEM_NOT_FOUND'; end if;
  if current_status in ('claim_pending', 'ready') then raise exception 'ITEM_BUSY'; end if;

  update public.items set status = 'archived' where id = p_item_id;
end;
$$;

create or replace function public.staff_respond_lost_report(
  p_lost_id uuid,
  p_status text default null,
  p_matched_ref text default null,
  p_message text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  rep public.lost_reports;
  staff_name text;
  clean_ref text := upper(trim(coalesce(p_matched_ref, '')));
  clean_msg text := left(trim(coalesce(p_message, '')), 500);
  next_status text;
begin
  if not public.is_library_staff() then
    raise exception 'NOT_AUTHORIZED';
  end if;

  select display_name into staff_name from public.staff_users where user_id = auth.uid();
  select * into rep from public.lost_reports where id = p_lost_id for update;
  if not found then raise exception 'REPORT_NOT_FOUND'; end if;

  if clean_ref <> '' and not exists (select 1 from public.items where upper(ref) = clean_ref) then
    raise exception 'ITEM_NOT_FOUND';
  end if;

  if p_status is not null and p_status not in ('open','investigating','matched','resolved','closed') then
    raise exception 'INVALID_STATUS';
  end if;

  next_status := coalesce(
    p_status,
    case when clean_ref <> '' and rep.status = 'open' then 'matched'
         when rep.status = 'open' then 'investigating'
         else rep.status end
  );

  update public.lost_reports
  set
    status = next_status,
    matched_item_ref = coalesce(nullif(clean_ref, ''), rep.matched_item_ref),
    staff_response = coalesce(nullif(clean_msg, ''), rep.staff_response),
    responded_by = staff_name,
    responded_at = now()
  where id = p_lost_id;

  if clean_msg <> '' then
    insert into public.lost_messages (lost_report_id, sender_role, sender_name, message)
    values (p_lost_id, 'library', coalesce(staff_name, 'Library Desk'), clean_msg);
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Row-level security & strict grants
-- ----------------------------------------------------------------------------

alter table public.staff_users enable row level security;
alter table public.items enable row level security;
alter table public.claims enable row level security;
alter table public.lost_reports enable row level security;
alter table public.lost_messages enable row level security;

drop policy if exists "staff read self" on public.staff_users;
create policy "staff read self" on public.staff_users for select to authenticated using (user_id = auth.uid());

drop policy if exists "staff read items" on public.items;
create policy "staff read items" on public.items for select to authenticated using (public.is_library_staff());

drop policy if exists "staff update items" on public.items;
-- Direct updates removed; use public.staff_update_item(...) RPC instead.

drop policy if exists "staff read claims" on public.claims;
create policy "staff read claims" on public.claims for select to authenticated using (public.is_library_staff());

drop policy if exists "staff read lost" on public.lost_reports;
create policy "staff read lost" on public.lost_reports for select to authenticated using (public.is_library_staff());

drop policy if exists "staff read lost messages" on public.lost_messages;
create policy "staff read lost messages" on public.lost_messages for select to authenticated using (public.is_library_staff());

revoke all on public.staff_users from anon, authenticated;
revoke all on public.items from anon, authenticated;
revoke all on public.claims from anon, authenticated;
revoke all on public.lost_reports from anon, authenticated;
revoke all on public.lost_messages from anon, authenticated;
revoke all on public.public_items from anon, authenticated;
revoke all on public.public_lost_reports from anon, authenticated;

grant select on public.public_items to anon, authenticated;
grant select on public.public_lost_reports to anon, authenticated;
grant select on public.staff_users to authenticated;
grant select on public.items to authenticated;
grant select on public.claims to authenticated;
grant select on public.lost_reports to authenticated;
grant select on public.lost_messages to authenticated;

revoke all on sequence public.item_ref_seq from anon, authenticated;
revoke all on sequence public.lost_ref_seq from anon, authenticated;

grant execute on function public.report_found_item(text, text, text, text, date, text, text, text) to anon, authenticated;
grant execute on function public.submit_claim(text, text, text, text) to anon, authenticated;
grant execute on function public.get_claim_status(text) to anon, authenticated;
grant execute on function public.post_lost_report(text, text, text, text, date, text, text, text, text) to anon, authenticated;
grant execute on function public.get_lost_report_status(text) to anon, authenticated;
grant execute on function public.add_owner_lost_reply(text, text) to anon, authenticated;

grant execute on function public.staff_log_item(text, text, text, text, date, text, text, text, text) to authenticated;
grant execute on function public.staff_update_item(uuid, text, text, text, text, date, text, text, text, text) to authenticated;
grant execute on function public.confirm_item_received(uuid) to authenticated;
grant execute on function public.review_claim(uuid, text, text) to authenticated;
grant execute on function public.mark_item_returned(uuid, text) to authenticated;
grant execute on function public.archive_item(uuid) to authenticated;
grant execute on function public.staff_respond_lost_report(uuid, text, text, text) to authenticated;

notify pgrst, 'reload schema';
