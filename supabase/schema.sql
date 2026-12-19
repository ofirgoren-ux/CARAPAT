-- =====================================================================
-- CARAPAT – מערכת ניהול רכב משותף
-- סקריפט בסיס הנתונים ל-Supabase (להרצה פעם אחת ב-SQL Editor)
-- מבוסס על docs/PRD.md גרסה 3
--
-- עקרונות:
--  * כל הכתיבה לבסיס הנתונים נעשית דרך פונקציות (RPC) שאוכפות את כללי
--    האפיון. למשתמשים אין הרשאת כתיבה ישירה לטבלאות.
--  * מספרי טלפון ומיילים לא ניתנים לקריאה ישירה; טלפון נמסר רק ברגע
--    החיוג דרך הפונקציה get_phone.
-- =====================================================================

create extension if not exists btree_gist;

-- ---------------------------------------------------------------------
-- טבלאות
-- ---------------------------------------------------------------------

create table if not exists public.profiles (
  id                   uuid primary key references auth.users(id) on delete cascade,
  first_name           text not null check (length(btrim(first_name)) > 0),
  last_name            text not null check (length(btrim(last_name)) > 0),
  phone                text not null unique check (phone ~ '^0[0-9]{8,9}$'),
  email                text,
  is_driver            boolean not null default false,
  is_approver          boolean not null default false,
  driver_updated_by    text check (driver_updated_by in ('user','admin')),
  notify_driver_needed boolean not null default true,
  created_at           timestamptz not null default now()
);

create table if not exists public.bookings (
  id                  uuid primary key default gen_random_uuid(),
  vehicle_id          text not null default 'main_car',
  requester_id        uuid not null references public.profiles(id),
  driver_id           uuid references public.profiles(id),
  requested_driver_id uuid references public.profiles(id),
  approver_id         uuid references public.profiles(id),
  start_time          timestamptz not null,
  end_time            timestamptz not null,
  classification      text not null check (classification in ('operational','personal','unplanned')),
  urgency             text not null default 'low' check (urgency in ('low','high')),
  status              text not null check (status in ('confirmed','needs_driver','pending_admin','rejected','cancelled')),
  conflicts_with_id   uuid references public.bookings(id),
  cancelled_by        text check (cancelled_by in ('user','admin','system')),
  original_start_time timestamptz,
  original_end_time   timestamptz,
  checked_out_at      timestamptz,
  checked_in_at       timestamptz,
  purpose_title       text not null check (length(btrim(purpose_title)) between 1 and 150),
  calendar_event_id   text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  check (end_time > start_time),
  check (classification <> 'unplanned' or urgency = 'high')
);

-- חוק האפיון: שתי הזמנות שתופסות את הרכב (מאושר / ממתין לנהג) לא יחפפו לעולם,
-- גם אם נשלחו באותו רגע.
do $$ begin
  alter table public.bookings add constraint bookings_no_overlap
    exclude using gist (vehicle_id with =, tstzrange(start_time, end_time) with &&)
    where (status in ('confirmed','needs_driver'));
exception when duplicate_object or duplicate_table then null; end $$;

create index if not exists bookings_time_idx on public.bookings (start_time, end_time);
create index if not exists bookings_status_idx on public.bookings (status);

create table if not exists public.vehicle_state (
  vehicle_id       text primary key default 'main_car',
  parking_location text not null default 'חניה ראשית',
  fuel_level       text not null default '3/4',
  has_open_issue   boolean not null default false,
  updated_at       timestamptz not null default now()
);
insert into public.vehicle_state (vehicle_id) values ('main_car') on conflict do nothing;

create table if not exists public.trip_logs (
  id                uuid primary key default gen_random_uuid(),
  booking_id        uuid references public.bookings(id),
  driver_id         uuid not null references public.profiles(id),
  action_type       text not null check (action_type in ('check_out','check_in','issue_report')),
  parking_reported  text,
  fuel_reported     text,
  issue_description text,
  logged_at         timestamptz not null default now()
);

create table if not exists public.notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles(id) on delete cascade,
  booking_id uuid references public.bookings(id),
  message    text not null,
  read_at    timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);

-- ---------------------------------------------------------------------
-- הרשאות קריאה (Row Level Security)
-- ---------------------------------------------------------------------

alter table public.profiles      enable row level security;
alter table public.bookings      enable row level security;
alter table public.vehicle_state enable row level security;
alter table public.trip_logs     enable row level security;
alter table public.notifications enable row level security;

revoke all on public.profiles, public.bookings, public.vehicle_state,
              public.trip_logs, public.notifications from anon, authenticated;

-- פרופילים: שם ותפקידים גלויים לכל משתמש מחובר. טלפון ומייל – לא.
grant select (id, first_name, last_name, is_driver, is_approver) on public.profiles to authenticated;
grant select on public.bookings, public.vehicle_state, public.notifications to authenticated;

drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated using (true);
drop policy if exists bookings_read on public.bookings;
create policy bookings_read on public.bookings for select to authenticated using (true);
drop policy if exists vehicle_read on public.vehicle_state;
create policy vehicle_read on public.vehicle_state for select to authenticated using (true);
drop policy if exists notifications_own on public.notifications;
create policy notifications_own on public.notifications for select to authenticated
  using (user_id = auth.uid());

-- ---------------------------------------------------------------------
-- פונקציות עזר פנימיות
-- ---------------------------------------------------------------------

create or replace function public._me() returns public.profiles
language plpgsql stable security definer set search_path = public as $$
declare p public.profiles;
begin
  select * into p from public.profiles where id = auth.uid();
  if p.id is null then raise exception 'NOT_REGISTERED'; end if;
  return p;
end $$;

create or replace function public._require_approver() returns public.profiles
language plpgsql stable security definer set search_path = public as $$
declare p public.profiles := public._me();
begin
  if not p.is_approver then raise exception 'NOT_APPROVER'; end if;
  return p;
end $$;

create or replace function public._full_name(uid uuid) returns text
language sql stable security definer set search_path = public as $$
  select first_name || ' ' || last_name from public.profiles where id = uid
$$;

create or replace function public._hm(t timestamptz) returns text
language sql immutable as $$
  select to_char(t at time zone 'Asia/Jerusalem', 'HH24:MI')
$$;

create or replace function public._notify(uid uuid, b uuid, msg text) returns void
language sql security definer set search_path = public as $$
  insert into public.notifications (user_id, booking_id, message)
  select uid, b, msg where uid is not null
$$;

create or replace function public._notify_booking(b public.bookings, msg text, skip uuid default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if b.requester_id is distinct from skip then perform public._notify(b.requester_id, b.id, msg); end if;
  if b.driver_id is not null and b.driver_id <> b.requester_id and b.driver_id is distinct from skip then
    perform public._notify(b.driver_id, b.id, msg);
  end if;
end $$;

create or replace function public._notify_approvers(b uuid, msg text, skip uuid default null)
returns void language sql security definer set search_path = public as $$
  insert into public.notifications (user_id, booking_id, message)
  select id, b, msg from public.profiles where is_approver and id is distinct from skip
$$;

create or replace function public._normalize_phone(raw text) returns text
language plpgsql immutable as $$
declare d text := regexp_replace(coalesce(raw,''), '[^0-9]', '', 'g');
begin
  if d like '972%' then d := '0' || substr(d, 4); end if;
  return d;
end $$;

-- ---------------------------------------------------------------------
-- הרשמה ופרופיל (סעיף 2.1)
-- ---------------------------------------------------------------------

create or replace function public.register_profile(p_first text, p_last text, p_phone text, p_has_license boolean)
returns void language plpgsql security definer set search_path = public as $$
declare ph text := public._normalize_phone(p_phone);
begin
  if auth.uid() is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if ph !~ '^0[0-9]{8,9}$' then raise exception 'PHONE_INVALID'; end if;
  begin
    -- המשתמש הראשון שנרשם הופך אוטומטית לבעל התפקיד הראשון (סעיף 2.1)
    insert into public.profiles (id, first_name, last_name, phone, email, is_driver, driver_updated_by, is_approver)
    values (auth.uid(), btrim(p_first), btrim(p_last), ph,
            (select email from auth.users where id = auth.uid()),
            coalesce(p_has_license,false), 'user',
            not exists (select 1 from public.profiles where is_approver));
  exception when unique_violation then
    if exists (select 1 from public.profiles where id = auth.uid()) then raise exception 'ALREADY_REGISTERED'; end if;
    raise exception 'PHONE_TAKEN';
  end;
end $$;

create or replace function public.update_my_profile(p_first text, p_last text, p_phone text,
                                                    p_has_license boolean, p_notify boolean)
returns void language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); ph text := public._normalize_phone(p_phone);
begin
  if ph !~ '^0[0-9]{8,9}$' then raise exception 'PHONE_INVALID'; end if;
  begin
    update public.profiles set
      first_name = btrim(p_first), last_name = btrim(p_last), phone = ph,
      notify_driver_needed = coalesce(p_notify, notify_driver_needed),
      driver_updated_by = case when is_driver is distinct from p_has_license then 'user' else driver_updated_by end,
      is_driver = coalesce(p_has_license, is_driver)
    where id = me.id;
  exception when unique_violation then raise exception 'PHONE_TAKEN';
  end;
end $$;

create or replace function public.my_profile() returns json
language sql stable security definer set search_path = public as $$
  select row_to_json(p) from public.profiles p where id = auth.uid()
$$;

-- טלפון נמסר רק ברגע החיוג (סעיף 5)
create or replace function public.get_phone(p_user uuid) returns text
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return (select phone from public.profiles where id = p_user);
end $$;

-- ניהול משתמשים (בעל תפקיד בלבד)
create or replace function public.admin_list_users() returns table
  (id uuid, first_name text, last_name text, email text, is_driver boolean, is_approver boolean, driver_updated_by text)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_approver();
  return query select p.id, p.first_name, p.last_name, p.email, p.is_driver, p.is_approver, p.driver_updated_by
               from public.profiles p order by p.first_name, p.last_name;
end $$;

create or replace function public.admin_set_roles(p_user uuid, p_is_driver boolean, p_is_approver boolean)
returns void language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._require_approver(); old public.profiles;
begin
  select * into old from public.profiles where id = p_user;
  if old.id is null then raise exception 'USER_NOT_FOUND'; end if;
  if old.is_approver and not p_is_approver
     and (select count(*) from public.profiles where is_approver) <= 1 then
    raise exception 'LAST_APPROVER';
  end if;
  update public.profiles set
    driver_updated_by = case when is_driver is distinct from p_is_driver then 'admin' else driver_updated_by end,
    is_driver = p_is_driver, is_approver = p_is_approver
  where id = p_user;
  if old.is_driver is distinct from p_is_driver then
    perform public._notify(p_user, null, case when p_is_driver then 'בעל תפקיד סימן אותך כנהג מורשה'
                                              else 'בעל תפקיד הסיר את סימון הנהג המורשה שלך' end);
  end if;
  if old.is_approver is distinct from p_is_approver then
    perform public._notify(p_user, null, case when p_is_approver then 'מונית לבעל תפקיד (מנהל)'
                                              else 'הוסר מינוי בעל התפקיד שלך' end);
  end if;
end $$;

-- ---------------------------------------------------------------------
-- תחזוקה: ביטול אוטומטי של "ממתין לנהג" שהגיע זמנה (סעיף 3.2)
-- ---------------------------------------------------------------------

create or replace function public.expire_stale() returns integer
language plpgsql security definer set search_path = public as $$
declare b public.bookings; n integer := 0;
begin
  for b in update public.bookings
             set status = 'cancelled', cancelled_by = 'system', updated_at = now()
           where status = 'needs_driver'
             and ( (classification <> 'unplanned' and start_time <= now())
                -- בלת"מ מתחיל מיד, ולכן מתבטל רק אם לא נמצא נהג עד סוף הזמן שהוזמן
                or (classification = 'unplanned' and end_time <= now()) )
           returning * loop
    perform public._notify(b.requester_id, b.id,
      'הנסיעה "' || b.purpose_title || '" בוטלה אוטומטית כי אף נהג לא אישר אותה עד שעת ההתחלה');
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------
-- קיצור או ביטול של הזמנה שחופפת לזמן [s,e) – בשימוש בבלת"מ ובהחלטת מנהל
-- ---------------------------------------------------------------------

create or replace function public._yield_to(c public.bookings, s timestamptz, e timestamptz, mode text, actor text)
returns void language plpgsql security definer set search_path = public as $$
begin
  -- mode: 'trim' = קיצור לחלק שאינו חופף (החלטת מנהל) | 'trim_end' = קיצור עד ההתחלה בלבד (בלת"מ) | 'cancel'
  if mode = 'cancel' or (c.start_time >= s and c.end_time <= e)
     or (mode = 'trim_end' and c.start_time >= s) then
    update public.bookings set status = 'cancelled', cancelled_by = actor, updated_at = now() where id = c.id;
    if actor = 'admin' then
      perform public._notify(c.requester_id, c.id,
        'המנהל ביטל את הזמנתך "' || c.purpose_title || '" בעקבות דחיפות לנושא אחר');
    else
      perform public._notify(c.requester_id, c.id,
        'הזמנתך "' || c.purpose_title || '" בוטלה בעקבות בלת"מ');
    end if;
    if c.driver_id is not null and c.driver_id <> c.requester_id then
      perform public._notify(c.driver_id, c.id,
        'הנסיעה "' || c.purpose_title || '" בוטלה – מישהו אחר מחכה לרכב');
    end if;
  elsif c.start_time < s then
    update public.bookings set original_end_time = coalesce(original_end_time, end_time),
                               end_time = s, updated_at = now() where id = c.id;
    perform public._notify_booking(c, 'יש להחזיר את הרכב עד השעה ' || public._hm(s) ||
                                      ' – מישהו אחר מחכה לרכב ("' || c.purpose_title || '")');
  else
    update public.bookings set original_start_time = coalesce(original_start_time, start_time),
                               start_time = e, updated_at = now() where id = c.id;
    perform public._notify_booking(c, 'הנסיעה "' || c.purpose_title || '" תתחיל רק בשעה ' || public._hm(e));
  end if;
end $$;

-- ---------------------------------------------------------------------
-- יצירת הזמנה (סעיפים 3.2, 3.4, 3.6)
-- p_driver_mode: 'self' = אני הנהג | 'specific' = נהג מסוים | 'pool' = חפש נהג פנוי
-- מחזיר: id, status, holder_id (מי שהרכב אצלו כרגע – לבלת"מ)
-- ---------------------------------------------------------------------

create or replace function public.create_booking(
  p_start timestamptz, p_end timestamptz, p_classification text, p_urgency text,
  p_purpose text, p_driver_mode text, p_driver uuid default null)
returns json language plpgsql security definer set search_path = public as $$
declare
  me public.profiles := public._me();
  v_urgency text := case when p_classification = 'unplanned' then 'high' else coalesce(p_urgency,'low') end;
  v_driver uuid; v_requested uuid; v_status text; v_id uuid;
  c public.bookings; v_conflict uuid; v_holder uuid; attempt int := 0;
begin
  perform public.expire_stale();
  if p_end <= p_start then raise exception 'BAD_TIME'; end if;
  if p_start < now() - interval '15 minutes' then raise exception 'IN_PAST'; end if;
  if p_classification not in ('operational','personal','unplanned') then raise exception 'BAD_CLASSIFICATION'; end if;

  if p_driver_mode = 'self' then
    if not me.is_driver then raise exception 'NOT_A_DRIVER'; end if;
    v_driver := me.id;
  elsif p_driver_mode = 'specific' then
    if not exists (select 1 from public.profiles where id = p_driver and is_driver) then raise exception 'DRIVER_INVALID'; end if;
    if p_driver = me.id then v_driver := me.id; else v_requested := p_driver; end if;
  elsif p_driver_mode <> 'pool' then raise exception 'BAD_DRIVER_MODE';
  end if;
  v_status := case when v_driver is not null then 'confirmed' else 'needs_driver' end;

  -- מי מחזיק ברכב כרגע (לכפתור החיוג בבלת"מ)
  select coalesce(driver_id, requester_id) into v_holder from public.current_vehicle_booking();

  loop
    attempt := attempt + 1;
    begin
      if p_classification = 'unplanned' then
        -- בלת"מ תופס את המשבצת מיד; הזמנות חופפות מתקצרות או מתבטלות
        for c in select * from public.bookings
                 where status in ('confirmed','needs_driver')
                   and tstzrange(start_time,end_time) && tstzrange(p_start,p_end)
                 for update loop
          perform public._yield_to(c, p_start, p_end, 'trim_end', 'system');
        end loop;
      else
        select id into v_conflict from public.bookings
         where status in ('confirmed','needs_driver')
           and tstzrange(start_time,end_time) && tstzrange(p_start,p_end)
         order by start_time limit 1;
      end if;

      insert into public.bookings (requester_id, driver_id, requested_driver_id, start_time, end_time,
                                   classification, urgency, status, conflicts_with_id, purpose_title)
      values (me.id, v_driver, v_requested, p_start, p_end, p_classification, v_urgency,
              case when v_conflict is not null then 'pending_admin' else v_status end,
              v_conflict, btrim(p_purpose))
      returning id into v_id;
      exit;
    exception when exclusion_violation then
      -- הזמנה אחרת נכנסה באותו רגע – מטפלים בה כחפיפה
      if attempt >= 3 then raise; end if;
      v_conflict := null;
    end;
  end loop;

  select * into c from public.bookings where id = v_id;
  if c.status = 'pending_admin' then
    perform public._notify(me.id, v_id, 'קיימת חפיפה עם הזמנה אחרת – הבקשה "' || c.purpose_title || '" נשלחה לאישור מנהל');
    perform public._notify_approvers(v_id, 'בקשה חופפת ממתינה להחלטתך: "' || c.purpose_title || '" של ' ||
                                     public._full_name(me.id) || ' (' || public._hm(p_start) || '-' || public._hm(p_end) || ')');
  else
    if p_classification = 'unplanned' then
      perform public._notify_approvers(v_id, 'בלת"מ חדש: "' || c.purpose_title || '" של ' || public._full_name(me.id) ||
                                       ' (' || public._hm(p_start) || '-' || public._hm(p_end) || ')', me.id);
    end if;
    if c.status = 'needs_driver' then
      if v_requested is not null then
        perform public._notify(v_requested, v_id, public._full_name(me.id) || ' מבקש/ת שתנהג/י: "' || c.purpose_title ||
                               '" (' || public._hm(p_start) || '-' || public._hm(p_end) || ')');
      else
        insert into public.notifications (user_id, booking_id, message)
        select id, v_id, case when p_classification = 'unplanned' then '🔥 בלת"מ מחפש נהג: "' else 'נסיעה חדשה מחפשת נהג: "' end
                         || c.purpose_title || '" (' || public._hm(p_start) || '-' || public._hm(p_end) || ')'
          from public.profiles where is_driver and notify_driver_needed and id <> me.id;
      end if;
    end if;
  end if;

  return json_build_object('id', v_id, 'status', c.status,
                           'holder_id', case when v_holder is distinct from me.id then v_holder end);
end $$;

-- ---------------------------------------------------------------------
-- פעולות על הזמנה
-- ---------------------------------------------------------------------

create or replace function public.cancel_booking(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); b public.bookings;
begin
  select * into b from public.bookings where id = p_id for update;
  if b.id is null then raise exception 'NOT_FOUND'; end if;
  if b.status in ('cancelled','rejected') then return; end if;
  if b.requester_id <> me.id and not me.is_approver then raise exception 'FORBIDDEN'; end if;
  update public.bookings set status = 'cancelled', updated_at = now(),
         cancelled_by = case when b.requester_id = me.id then 'user' else 'admin' end
   where id = p_id;
  if b.requester_id = me.id then
    if b.driver_id is not null and b.driver_id <> me.id then
      perform public._notify(b.driver_id, b.id, public._full_name(me.id) || ' ביטל/ה את הנסיעה "' || b.purpose_title || '"');
    end if;
  else
    perform public._notify_booking(b, 'המנהל ביטל את הנסיעה "' || b.purpose_title || '"', me.id);
  end if;
end $$;

create or replace function public.volunteer_driver(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); b public.bookings;
begin
  perform public.expire_stale();
  if not me.is_driver then raise exception 'NOT_A_DRIVER'; end if;
  select * into b from public.bookings where id = p_id for update;
  if b.id is null or b.status <> 'needs_driver' then raise exception 'NOT_AVAILABLE'; end if;
  update public.bookings set driver_id = me.id, status = 'confirmed', updated_at = now() where id = p_id;
  perform public._notify(b.requester_id, b.id, public._full_name(me.id) || ' ינהג/תנהג בנסיעה "' || b.purpose_title || '"');
end $$;

create or replace function public.decline_driver_request(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); b public.bookings;
begin
  select * into b from public.bookings where id = p_id for update;
  if b.requested_driver_id is distinct from me.id then raise exception 'FORBIDDEN'; end if;
  update public.bookings set requested_driver_id = null, updated_at = now() where id = p_id;
  perform public._notify(b.requester_id, b.id, public._full_name(me.id) || ' לא יכול/ה לנהוג ב"' || b.purpose_title ||
                         '" – הבקשה הועברה ללוח "מחפשות נהג"');
  insert into public.notifications (user_id, booking_id, message)
  select id, b.id, 'נסיעה מחפשת נהג: "' || b.purpose_title || '" (' || public._hm(b.start_time) || '-' || public._hm(b.end_time) || ')'
    from public.profiles where is_driver and notify_driver_needed and id not in (me.id, b.requester_id);
end $$;

-- החלטת מנהל על חפיפה (סעיף 3.3)
-- p_decision: 'trim' = אשר וקצר את הקודמת | 'cancel_other' = אשר ובטל את הקודמת | 'reject' = דחה
create or replace function public.admin_decide(p_id uuid, p_decision text) returns text
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._require_approver(); b public.bookings; c public.bookings; v_new text;
begin
  perform public.expire_stale();
  select * into b from public.bookings where id = p_id for update;
  if b.id is null or b.status <> 'pending_admin' then raise exception 'NOT_PENDING'; end if;

  if p_decision = 'reject' then
    update public.bookings set status = 'rejected', approver_id = me.id, updated_at = now() where id = p_id;
    perform public._notify(b.requester_id, b.id, 'הבקשה "' || b.purpose_title || '" לא אושרה על ידי המנהל');
    return 'rejected';
  elsif p_decision not in ('trim','cancel_other') then raise exception 'BAD_DECISION';
  end if;

  for c in select * from public.bookings
           where status in ('confirmed','needs_driver') and id <> b.id
             and tstzrange(start_time,end_time) && tstzrange(b.start_time,b.end_time)
           for update loop
    perform public._yield_to(c, b.start_time, b.end_time,
                             case when p_decision = 'trim' then 'trim' else 'cancel' end, 'admin');
  end loop;

  v_new := case when b.driver_id is not null then 'confirmed' else 'needs_driver' end;
  update public.bookings set status = v_new, approver_id = me.id, conflicts_with_id = null, updated_at = now()
   where id = p_id;
  perform public._notify(b.requester_id, b.id, 'המנהל אישר את הבקשה "' || b.purpose_title || '"' ||
                         case when v_new = 'needs_driver' then ' – ממתינה לנהג' else '' end);
  if v_new = 'needs_driver' then
    insert into public.notifications (user_id, booking_id, message)
    select id, b.id, 'נסיעה מחפשת נהג: "' || b.purpose_title || '" (' || public._hm(b.start_time) || '-' || public._hm(b.end_time) || ')'
      from public.profiles where is_driver and notify_driver_needed and id <> b.requester_id;
  end if;
  return v_new;
end $$;

-- ---------------------------------------------------------------------
-- מצב הרכב (סעיף 3.9)
-- ---------------------------------------------------------------------

-- ההזמנה שמחזיקה כרגע ברכב:
--  * בתוך שעות ההזמנה, או
--  * לחץ "יצאתי" ועדיין לא לחץ "חזרתי" (גם לפני ההתחלה וגם אחרי הסיום).
create or replace function public.current_vehicle_booking() returns setof public.bookings
language sql stable security definer set search_path = public as $$
  select * from public.bookings b
   where b.status = 'confirmed' and b.checked_in_at is null
     and ( (b.checked_out_at is not null)
        or (b.start_time <= now() and b.end_time > now()) )
   order by (b.checked_out_at is not null) desc, b.start_time
   limit 1
$$;

create or replace function public.vehicle_status() returns json
language plpgsql stable security definer set search_path = public as $$
declare b public.bookings; v public.vehicle_state;
begin
  perform public._me();
  select * into v from public.vehicle_state where vehicle_id = 'main_car';
  select * into b from public.current_vehicle_booking();
  return json_build_object(
    'in_use', b.id is not null,
    'booking_id', b.id,
    'purpose_title', b.purpose_title,
    'classification', b.classification,
    'holder_id', coalesce(b.driver_id, b.requester_id),
    'holder_name', public._full_name(coalesce(b.driver_id, b.requester_id)),
    'expected_return', b.end_time,
    'overdue', b.id is not null and b.end_time <= now(),
    'parking_location', v.parking_location,
    'fuel_level', v.fuel_level,
    'has_open_issue', v.has_open_issue);
end $$;

create or replace function public.check_out(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); b public.bookings; cur public.bookings;
begin
  select * into b from public.bookings where id = p_id for update;
  if b.id is null or b.status <> 'confirmed' then raise exception 'NOT_AVAILABLE'; end if;
  if b.driver_id is distinct from me.id then raise exception 'FORBIDDEN'; end if;
  if b.checked_out_at is not null then return; end if;
  select * into cur from public.current_vehicle_booking();
  if cur.id is not null and cur.id <> b.id then raise exception 'VEHICLE_BUSY'; end if;
  update public.bookings set checked_out_at = now(), updated_at = now() where id = p_id;
  insert into public.trip_logs (booking_id, driver_id, action_type) values (p_id, me.id, 'check_out');
end $$;

create or replace function public.check_in(p_id uuid, p_parking text, p_fuel text) returns void
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); b public.bookings;
begin
  select * into b from public.bookings where id = p_id for update;
  if b.id is null or b.status <> 'confirmed' then raise exception 'NOT_AVAILABLE'; end if;
  if b.driver_id is distinct from me.id then raise exception 'FORBIDDEN'; end if;
  if b.checked_in_at is not null then return; end if;
  -- "חזרתי" לפני הסוף משחרר את הזמן שנותר
  update public.bookings set
    checked_in_at = now(),
    start_time = case when now() <= start_time then now() - interval '1 minute' else start_time end,
    original_end_time = case when end_time > now() then coalesce(original_end_time, end_time) else original_end_time end,
    end_time = case when end_time > now() then now() else end_time end,
    updated_at = now()
  where id = p_id;
  update public.vehicle_state set
    parking_location = coalesce(nullif(btrim(p_parking),''), parking_location),
    fuel_level = coalesce(nullif(btrim(p_fuel),''), fuel_level),
    updated_at = now()
  where vehicle_id = b.vehicle_id;
  insert into public.trip_logs (booking_id, driver_id, action_type, parking_reported, fuel_reported)
  values (p_id, me.id, 'check_in', p_parking, p_fuel);
end $$;

create or replace function public.report_issue(p_description text) returns void
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); cur public.bookings;
begin
  if length(btrim(coalesce(p_description,''))) = 0 then raise exception 'EMPTY'; end if;
  select * into cur from public.current_vehicle_booking();
  insert into public.trip_logs (booking_id, driver_id, action_type, issue_description)
  values (cur.id, me.id, 'issue_report', btrim(p_description));
  update public.vehicle_state set has_open_issue = true, updated_at = now() where vehicle_id = 'main_car';
  perform public._notify_approvers(null, 'דיווח תקלה ברכב מאת ' || public._full_name(me.id) || ': ' || btrim(p_description), me.id);
end $$;

create or replace function public.admin_clear_issue() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_approver();
  update public.vehicle_state set has_open_issue = false, updated_at = now() where vehicle_id = 'main_car';
end $$;

-- ---------------------------------------------------------------------
-- התראות
-- ---------------------------------------------------------------------

create or replace function public.mark_notifications_read() returns void
language sql security definer set search_path = public as $$
  update public.notifications set read_at = now() where user_id = auth.uid() and read_at is null
$$;

-- ---------------------------------------------------------------------
-- הרשאות הרצה לפונקציות
-- ---------------------------------------------------------------------

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.register_profile(text,text,text,boolean),
  public.update_my_profile(text,text,text,boolean,boolean),
  public.my_profile(), public.get_phone(uuid),
  public.admin_list_users(), public.admin_set_roles(uuid,boolean,boolean),
  public.expire_stale(),
  public.create_booking(timestamptz,timestamptz,text,text,text,text,uuid),
  public.cancel_booking(uuid), public.volunteer_driver(uuid), public.decline_driver_request(uuid),
  public.admin_decide(uuid,text),
  public.vehicle_status(), public.check_out(uuid), public.check_in(uuid,text,text),
  public.report_issue(text), public.admin_clear_issue(),
  public.mark_notifications_read()
to authenticated;

-- ---------------------------------------------------------------------
-- עדכונים בזמן אמת (Realtime)
-- ---------------------------------------------------------------------
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.bookings;      exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.vehicle_state; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.notifications; exception when duplicate_object then null; end;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- המנהל הראשון: המשתמש הראשון שנרשם לאפליקציה מקבל אוטומטית תפקיד
-- "בעל תפקיד". לכן חשוב שהמנהל יירשם ראשון, לפני שמשתפים את הקישור.
-- ---------------------------------------------------------------------
