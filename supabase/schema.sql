-- =====================================================================
-- AsianFX — Supabase schema
-- Run this whole file once in: Supabase Dashboard → SQL Editor → New query
-- It is safe to re-run (uses IF NOT EXISTS / CREATE OR REPLACE).
-- =====================================================================

-- ---------------------------------------------------------------------
-- TABLES
-- ---------------------------------------------------------------------

create table if not exists public.profiles (
    id                      uuid primary key references auth.users(id) on delete cascade,
    user_id                 bigint generated always as identity unique,
    name                    text,
    email                   text,
    phone                   text,
    country                 text,
    referral_code           text unique,
    referred_by             uuid references public.profiles(id) on delete set null,
    wallet_balance          numeric(14,2) not null default 0,
    affiliate_balance       numeric(14,2) not null default 0,
    referral_count          integer       not null default 0,
    total_referral_deposits numeric(14,2) not null default 0,
    is_admin                boolean       not null default false,
    is_active               boolean       not null default false,
    profile_image           text,
    created_at              timestamptz   not null default now()
);
-- Set when an admin deletes the member (soft delete: data is kept, login is blocked, can be restored).
alter table public.profiles add column if not exists deleted_at timestamptz;


create table if not exists public.signals (
    id             bigint generated always as identity primary key,
    symbol         text not null,
    type           text not null,                 -- Buy / Sell
    entry_price    numeric,
    target_price   numeric,
    stop_loss      numeric,
    signal_type    text not null default 'free',  -- free / premium
    description    text,
    status         text not null default 'Active',-- Active / TP Hit / Stop Loss / Closed
    target_user_id uuid references public.profiles(id) on delete cascade, -- null = broadcast to everyone
    release_at     timestamptz,                   -- locked until this time
    total_taken    integer not null default 0,
    created_by     uuid default auth.uid(),
    created_at     timestamptz not null default now()
);

create table if not exists public.user_signals (
    id              bigint generated always as identity primary key,
    user_id         uuid not null references public.profiles(id) on delete cascade,
    signal_id       bigint references public.signals(id) on delete set null,
    taken_price     numeric,
    invested_amount numeric(14,2) not null default 1,
    result          text not null default 'pending', -- pending / win / loss
    profit          numeric(14,2) not null default 0,
    taken_at        timestamptz not null default now(),
    unique (user_id, signal_id)
);

create table if not exists public.transactions (
    id             bigint generated always as identity primary key,
    user_id        uuid not null references public.profiles(id) on delete cascade,
    type           text not null,                    -- deposit / withdrawal / signal_fee / signal_refund / commission
    amount         numeric(14,2) not null default 0,
    status         text not null default 'pending',  -- pending / approved / rejected
    payment_method text,
    proof_image    text,                             -- path inside the deposit-proofs bucket
    tx_id          text check (tx_id is null or tx_id ~ '^[0-9]{12}$'), -- member's 12-digit transaction ID
    auto_approved  boolean not null default false,
    processed_at   timestamptz,
    created_at     timestamptz not null default now()
);

create table if not exists public.notifications (
    id         bigint generated always as identity primary key,
    user_id    uuid not null references public.profiles(id) on delete cascade,
    type       text not null,     -- signal / payment_approval / signal_access / info
    title      text,
    message    text,
    data       jsonb,
    is_read    boolean not null default false,
    created_at timestamptz not null default now()
);

create table if not exists public.signal_requests (
    id         bigint generated always as identity primary key,
    user_id    uuid not null references public.profiles(id) on delete cascade,
    status     text not null default 'pending',  -- pending / approved
    created_at timestamptz not null default now()
);

create table if not exists public.app_settings (
    key        text primary key,
    value      jsonb,
    updated_at timestamptz not null default now()
);

create table if not exists public.contact_messages (
    id         bigint generated always as identity primary key,
    full_name  text,
    email      text,
    message    text,
    created_at timestamptz not null default now()
);

-- Signals a member removed from their own dashboard (live list + purchased history).
-- Only hides them for that member — the signal and its win/loss record stay.
create table if not exists public.hidden_signals (
    user_id    uuid   not null references public.profiles(id) on delete cascade,
    signal_id  bigint not null references public.signals(id)  on delete cascade,
    created_at timestamptz not null default now(),
    primary key (user_id, signal_id)
);

-- Free signal credits: one is granted for every taken signal that closes at Stop Loss.
alter table public.profiles add column if not exists free_signals integer not null default 0;

-- Optional auto-close time set by the admin ("Close after N minutes").
alter table public.signals add column if not exists close_at timestamptz;
-- Price where the admin closed a signal early in profit (status 'Early TP Hit' - counted as a win, like 'TP Hit').
alter table public.signals add column if not exists closed_price numeric;
-- When the signal was closed (stamped by on_signal_closed_stamp); members see it in history 1 hour later.
alter table public.signals add column if not exists closed_at timestamptz;

-- Influencer programme: only approved influencers get a referral commission, at their own rate.
alter table public.profiles add column if not exists is_influencer boolean not null default false;
alter table public.profiles add column if not exists commission_percent numeric(5,2) not null default 0;

create table if not exists public.influencer_applications (
    id            bigint generated always as identity primary key,
    user_id       uuid not null references public.profiles(id) on delete cascade,
    full_name     text not null,
    platform      text not null,              -- Instagram / YouTube / TikTok / Facebook / Telegram / Other
    profile_url   text not null,
    followers     integer,
    phone         text,
    message       text,
    status        text not null default 'pending',  -- pending / approved / rejected
    commission_percent numeric(5,2),             -- set by the admin on approval
    created_at    timestamptz not null default now(),
    reviewed_at   timestamptz
);
create index if not exists idx_influencer_apps_user on public.influencer_applications(user_id, created_at desc);
alter table public.influencer_applications enable row level security;

-- Admin check (defined here because the policy below already uses it).
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
    select coalesce((select is_admin from public.profiles where id = auth.uid()), false);
$$;

drop policy if exists influencer_apps_select on public.influencer_applications;
create policy influencer_apps_select on public.influencer_applications for select to authenticated
    using (user_id = auth.uid() or public.is_admin());

create index if not exists idx_transactions_user   on public.transactions(user_id);
create index if not exists idx_transactions_status on public.transactions(type, status);
create index if not exists idx_notifications_user  on public.notifications(user_id, created_at desc);
create index if not exists idx_user_signals_user   on public.user_signals(user_id);
create index if not exists idx_signals_created     on public.signals(created_at desc);

insert into public.app_settings (key, value)
values ('global_timer', '{"expires_at": null}'::jsonb)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- HELPERS
-- ---------------------------------------------------------------------


-- Who receives BROADCAST signals: approved members who can actually pay for one right now
-- (wallet ≥ $1 signal fee) or who hold a free credit from a Stop Loss.
create or replace function public.can_receive_signals(p_user_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
    select coalesce((select not p.is_admin and p.is_active
                     from public.profiles p where p.id = p_user_id), false);
$$;
revoke execute on function public.can_receive_signals(uuid) from public, anon, authenticated;

-- Who a BROADCAST signal goes to (chosen by the admin when sending):
--   'all'           → every registered member
--   'deposited'     → members who can pay for a signal: money in the wallet (e.g. the $5 free
--                     credit) OR an approved deposit — not deposit-only anymore
--   'not_deposited' → members with no approved deposit yet (they see it, and must deposit to unlock it)
alter table public.signals add column if not exists audience text not null default 'deposited';

create or replace function public.has_deposit(p_user_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
    select exists (select 1 from public.transactions
                   where user_id = p_user_id and type = 'deposit' and status = 'approved');
$$;
revoke execute on function public.has_deposit(uuid) from public, anon, authenticated;

create or replace function public.signal_audience_match(p_audience text, p_user_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
    select coalesce((
        select not p.is_admin and case coalesce(p_audience, 'deposited')
            when 'all'           then true
            when 'not_deposited' then not public.has_deposit(p.id)
            -- 'deposited': approved deposit OR money in the wallet (can pay the $1 fee)
            else (public.has_deposit(p.id) or coalesce(p.wallet_balance, 0) > 0)
        end
        from public.profiles p where p.id = p_user_id), false);
$$;
revoke execute on function public.signal_audience_match(text, uuid) from public, anon, authenticated;

-- Create a profile row automatically when someone signs up.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
    v_ref  uuid;
    v_code text;
    v_input_code text := nullif(trim(new.raw_user_meta_data->>'referral_code'), '');
begin
    -- A member is created only once their email is verified (OTP entered), not at sign-up.
    if new.email_confirmed_at is null
       or exists (select 1 from public.profiles where id = new.id) then
        return new;
    end if;

    if v_input_code is not null then
        select id into v_ref from public.profiles where upper(referral_code) = upper(v_input_code);
    end if;

    loop
        v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
        exit when not exists (select 1 from public.profiles where referral_code = v_code);
    end loop;

    -- New members start with $0 and inactive. The $5 free credit is granted once,
    -- on their FIRST approved deposit (see approve_deposit).
    insert into public.profiles (id, email, name, phone, country, referral_code, referred_by, wallet_balance, is_active)
    values (
        new.id,
        new.email,
        coalesce(new.raw_user_meta_data->>'name', new.raw_user_meta_data->>'full_name'),
        new.raw_user_meta_data->>'phone',
        new.raw_user_meta_data->>'country',
        v_code,
        v_ref,
        0,
        false
    );

    if v_ref is not null then
        update public.profiles set referral_count = referral_count + 1 where id = v_ref;
    end if;

    return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
    after insert or update of email_confirmed_at on auth.users
    for each row execute function public.handle_new_user();

-- Fan out a notification to the right users whenever a signal is created.
create or replace function public.notify_new_signal()
returns trigger language plpgsql security definer set search_path = public as $$
begin
    insert into public.notifications (user_id, type, title, message, data)
    select p.id,
           'signal',
           case when new.target_user_id is null then 'New Signal Available!' else 'New Private Signal!' end,
           format('%s %s — open your dashboard to unlock it', upper(new.type), new.symbol),
           -- No prices here: Entry / TP / SL are only revealed after the member pays for the signal.
           jsonb_build_object('signal', jsonb_build_object(
               'id', new.id, 'symbol', new.symbol, 'type', new.type, 'signal_type', new.signal_type,
               'release_at', new.release_at, 'target_user_id', new.target_user_id, 'created_at', new.created_at))
    from public.profiles p
    where not p.is_admin
      and p.deleted_at is null
      -- Private → that member. Broadcast → only members with money (or a free credit) in their account.
      and (p.id = new.target_user_id
           or (new.target_user_id is null and public.signal_audience_match(new.audience, p.id)));
    return new;
end $$;

drop trigger if exists on_signal_created on public.signals;
create trigger on_signal_created
    after insert on public.signals
    for each row execute function public.notify_new_signal();

-- ---------------------------------------------------------------------
-- ROW LEVEL SECURITY
-- ---------------------------------------------------------------------

alter table public.profiles         enable row level security;
alter table public.signals          enable row level security;
alter table public.user_signals     enable row level security;
alter table public.transactions     enable row level security;
alter table public.notifications    enable row level security;
alter table public.signal_requests  enable row level security;
alter table public.app_settings     enable row level security;
alter table public.contact_messages enable row level security;
alter table public.hidden_signals   enable row level security;

-- hidden_signals: members read their own rows; writes go through hide_signal().
drop policy if exists hidden_signals_select on public.hidden_signals;
create policy hidden_signals_select on public.hidden_signals for select to authenticated
    using (user_id = auth.uid());

-- profiles: see yourself (admins see everyone); users may edit only harmless columns.
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
    using (id = auth.uid() or public.is_admin());

drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update to authenticated
    using (id = auth.uid() or public.is_admin())
    with check (id = auth.uid() or public.is_admin());

revoke update on public.profiles from authenticated, anon;
grant update (name, phone, country, profile_image) on public.profiles to authenticated;

-- signals: ONLY admins read the table directly. Members go through get_member_signals(),
-- which hides Entry / TP / SL until the member has paid for (taken) the signal.
drop policy if exists signals_select on public.signals;
create policy signals_select on public.signals for select to authenticated
    using (public.is_admin());

drop policy if exists signals_insert on public.signals;
create policy signals_insert on public.signals for insert to authenticated
    with check (public.is_admin());

drop policy if exists signals_update on public.signals;
create policy signals_update on public.signals for update to authenticated
    using (public.is_admin()) with check (public.is_admin());

drop policy if exists signals_delete on public.signals;
create policy signals_delete on public.signals for delete to authenticated
    using (public.is_admin());

-- user_signals: read own (writes go through take_signal()).
drop policy if exists user_signals_select on public.user_signals;
create policy user_signals_select on public.user_signals for select to authenticated
    using (user_id = auth.uid() or public.is_admin());

drop policy if exists user_signals_admin on public.user_signals;
create policy user_signals_admin on public.user_signals for update to authenticated
    using (public.is_admin()) with check (public.is_admin());

-- transactions: users read own and may only create pending deposits; admins manage all.
drop policy if exists transactions_select on public.transactions;
create policy transactions_select on public.transactions for select to authenticated
    using (user_id = auth.uid() or public.is_admin());

drop policy if exists transactions_insert on public.transactions;
create policy transactions_insert on public.transactions for insert to authenticated
    with check (
        user_id = auth.uid() and type = 'deposit' and status = 'pending' and auto_approved = false
    );

drop policy if exists transactions_update on public.transactions;
create policy transactions_update on public.transactions for update to authenticated
    using (public.is_admin()) with check (public.is_admin());

drop policy if exists transactions_delete on public.transactions;
create policy transactions_delete on public.transactions for delete to authenticated
    using (public.is_admin());

-- notifications: own only.
drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications for select to authenticated
    using (user_id = auth.uid());

drop policy if exists notifications_update on public.notifications;
create policy notifications_update on public.notifications for update to authenticated
    using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists notifications_insert on public.notifications;
create policy notifications_insert on public.notifications for insert to authenticated
    with check (public.is_admin());

-- signal_requests
drop policy if exists signal_requests_select on public.signal_requests;
create policy signal_requests_select on public.signal_requests for select to authenticated
    using (user_id = auth.uid() or public.is_admin());

-- app_settings: everyone logged in can read, only admins write (via RPC).
drop policy if exists app_settings_select on public.app_settings;
create policy app_settings_select on public.app_settings for select to authenticated
    using (true);

-- contact_messages: anyone can submit, only admins read.
drop policy if exists contact_insert on public.contact_messages;
create policy contact_insert on public.contact_messages for insert to anon, authenticated
    with check (true);

drop policy if exists contact_select on public.contact_messages;
create policy contact_select on public.contact_messages for select to authenticated
    using (public.is_admin());

-- ---------------------------------------------------------------------
-- RPC FUNCTIONS (called from the frontend via supabase.rpc)
-- ---------------------------------------------------------------------

create or replace function public.take_signal(p_signal_id bigint)
returns json language plpgsql security definer set search_path = public as $$
declare
    v_fee numeric := 1;
    v_p   public.profiles;
    v_s   public.signals;
begin
    select * into v_p from public.profiles where id = auth.uid() for update;
    if v_p.id is null then raise exception 'Not authenticated'; end if;
    if not v_p.is_active and not v_p.is_admin then
        raise exception 'Your account is not active for signals. Please complete a deposit and wait for admin approval.';
    end if;

    select * into v_s from public.signals where id = p_signal_id;
    if v_s.id is null or (v_s.target_user_id is not null and v_s.target_user_id <> v_p.id)
       or (v_s.target_user_id is null and not v_p.is_admin and not public.signal_audience_match(v_s.audience, v_p.id)) then
        raise exception 'Signal not found';
    end if;
    if v_s.release_at is not null and v_s.release_at > now() then
        raise exception 'This signal is still locked. Please wait for the countdown.';
    end if;
    -- A closed signal (TP Hit / Stop Loss / Closed, or past its close time) can no longer be taken or charged for.
    if v_s.status <> 'Active' or (v_s.close_at is not null and v_s.close_at <= now()) then
        raise exception 'This signal has already closed and can no longer be taken.';
    end if;
    if exists (select 1 from public.user_signals where user_id = v_p.id and signal_id = p_signal_id) then
        raise exception 'You have already taken this signal';
    end if;
    -- A free credit (earned from a Stop Loss) covers the fee.
    if v_p.free_signals > 0 then
        update public.profiles set free_signals = free_signals - 1 where id = v_p.id;
        insert into public.user_signals (user_id, signal_id, taken_price, invested_amount)
            values (v_p.id, p_signal_id, v_s.entry_price, 0);
        update public.signals set total_taken = total_taken + 1 where id = p_signal_id;
        return json_build_object('message', 'Signal taken using your FREE signal credit!', 'signal_id', v_s.id, 'symbol', v_s.symbol, 'type', v_s.type,
                                 'entry_price', v_s.entry_price, 'target_price', v_s.target_price, 'stop_loss', v_s.stop_loss);
    end if;

    if v_p.wallet_balance < v_fee then
        raise exception 'Insufficient wallet balance. The signal fee is $1.00';
    end if;

    update public.profiles set wallet_balance = wallet_balance - v_fee where id = v_p.id;
    insert into public.user_signals (user_id, signal_id, taken_price, invested_amount)
        values (v_p.id, p_signal_id, v_s.entry_price, v_fee);
    insert into public.transactions (user_id, type, amount, status, processed_at)
        values (v_p.id, 'signal_fee', v_fee, 'approved', now());
    update public.signals set total_taken = total_taken + 1 where id = p_signal_id;

    return json_build_object('message', 'Signal taken successfully!', 'signal_id', v_s.id, 'symbol', v_s.symbol, 'type', v_s.type,
                                 'entry_price', v_s.entry_price, 'target_price', v_s.target_price, 'stop_loss', v_s.stop_loss);
end $$;

-- 1) Give $5 once to every member without an approved deposit, and make their account active
--    so they can use it on signals. A 'free_credit' transaction marks who got it, so pressing the
--    script again never pays anyone twice. Returns the members who got it (for the email).
--    Run by the admin's "Give $5 free" button through /api/free-credit (server key only).
create or replace function public.grant_free_credit()
returns json language plpgsql security definer set search_path = public as $$
declare
    v_amount numeric := 5;
    v_members json;
begin
    -- Two runs at the same time wait for each other instead of paying twice.
    perform pg_advisory_xact_lock(hashtext('grant_free_credit'));

    with eligible as (
        select p.id from public.profiles p
        where not p.is_admin
          and p.deleted_at is null
          and not exists (select 1 from public.transactions t
                          where t.user_id = p.id and t.type = 'deposit' and t.status = 'approved')
          and not exists (select 1 from public.transactions t
                          where t.user_id = p.id and t.type = 'free_credit')
        for update of p
    ), credited as (
        update public.profiles p
            set wallet_balance = p.wallet_balance + v_amount,
                is_active = true
            from eligible e
            where p.id = e.id
            returning p.id, p.email, p.name
    ), tx as (
        insert into public.transactions (user_id, type, amount, status, processed_at)
            select id, 'free_credit', v_amount, 'approved', now() from credited
    ), note as (
        insert into public.notifications (user_id, type, title, message)
            select id, 'info', 'Free $5 credit',
                   format('Congratulations! $%s free credit has been added to your wallet. Use it to take signals.', v_amount)
            from credited
    )
    select coalesce(json_agg(json_build_object('id', id, 'email', email, 'name', name)), '[]'::json)
        into v_members from credited;

    return json_build_object('amount', v_amount, 'members', v_members);
end $$;

-- Only the server key (service_role) may run it: not members, not the admin panel.
revoke execute on function public.grant_free_credit() from public, anon, authenticated;
grant execute on function public.grant_free_credit() to service_role;

create or replace function public.approve_deposit(p_tx_id bigint, p_amount numeric)
returns json language plpgsql security definer set search_path = public as $$
declare
    v_tx  public.transactions;
    v_ref uuid;
    v_commission numeric;
    v_percent numeric;
    v_is_first boolean;
    v_give_bonus boolean;
    v_bonus numeric := 5; -- one-time free credit on first approved deposit
begin
    if not public.is_admin() then raise exception 'Admin only'; end if;
    if p_amount is null or p_amount <= 0 then raise exception 'Invalid amount'; end if;

    select * into v_tx from public.transactions where id = p_tx_id for update;
    if v_tx.id is null then raise exception 'Transaction not found'; end if;
    if v_tx.status <> 'pending' then raise exception 'Transaction already processed'; end if;

    -- First approved deposit? (check before marking this one approved)
    v_is_first := not exists (
        select 1 from public.transactions
        where user_id = v_tx.user_id and type = 'deposit' and status = 'approved'
    );
    -- Only one $5 per member: skip the bonus if they already got the free $5 credit.
    v_give_bonus := v_is_first and not exists (
        select 1 from public.transactions
        where user_id = v_tx.user_id and type = 'free_credit'
    );

    update public.transactions
        set status = 'approved', amount = p_amount, processed_at = now()
        where id = p_tx_id;

    update public.profiles
        set wallet_balance = wallet_balance + p_amount
                + case when v_give_bonus then v_bonus else 0 end,
            is_active = true
        where id = v_tx.user_id
        returning referred_by into v_ref;

    if v_give_bonus then
        insert into public.transactions (user_id, type, amount, status, processed_at)
            values (v_tx.user_id, 'bonus', v_bonus, 'approved', now());
    end if;

    -- Referral commission: only approved influencers earn it, at the percentage the admin set for them,
    -- and only on the member's FIRST approved deposit (later deposits pay no commission).
    if v_ref is not null then
        select case when is_influencer then commission_percent else 0 end
            into v_percent from public.profiles where id = v_ref;
        update public.profiles
            set total_referral_deposits = total_referral_deposits + p_amount
            where id = v_ref;
        if coalesce(v_percent, 0) > 0 and v_is_first then
            v_commission := round(p_amount * v_percent / 100, 2);
            update public.profiles
                set affiliate_balance = affiliate_balance + v_commission
                where id = v_ref;
            insert into public.transactions (user_id, type, amount, status, processed_at)
                values (v_ref, 'commission', v_commission, 'approved', now());
        end if;
    end if;

    insert into public.notifications (user_id, type, title, message)
        values (v_tx.user_id, 'payment_approval', 'Deposit Approved',
                case when v_give_bonus then
                    format('Your deposit of $%s was approved, plus a $%s first-deposit bonus. Total credited: $%s.',
                           p_amount, v_bonus, p_amount + v_bonus)
                else
                    format('Your deposit of $%s has been approved and credited to your wallet.', p_amount)
                end);

    return json_build_object('message', 'Deposit approved', 'first_deposit_bonus', case when v_give_bonus then v_bonus else 0 end);
end $$;

-- Admin adds a deposit by hand (cash / bank transfer); approved at once through approve_deposit.
create or replace function public.admin_add_deposit(p_user_id uuid, p_amount numeric, p_method text default 'manual')
returns json language plpgsql security definer set search_path = public as $$
declare v_tx bigint;
begin
    if not public.is_admin() then raise exception 'Admin only'; end if;
    if p_amount is null or p_amount <= 0 then raise exception 'Enter an amount greater than 0'; end if;
    if not exists (select 1 from public.profiles where id = p_user_id and not is_admin) then
        raise exception 'Member not found';
    end if;

    insert into public.transactions (user_id, type, amount, status, payment_method)
        values (p_user_id, 'deposit', p_amount, 'pending', coalesce(nullif(trim(p_method), ''), 'manual'))
        returning id into v_tx;
    perform public.approve_deposit(v_tx, p_amount);

    return json_build_object('message', 'Deposit added and approved', 'transaction_id', v_tx);
end $$;

-- Reject a pending deposit, with an optional reason that is saved and sent to the member.
alter table public.transactions add column if not exists reject_reason text;

drop function if exists public.reject_deposit(bigint);
create or replace function public.reject_deposit(p_tx_id bigint, p_reason text default null)
returns json language plpgsql security definer set search_path = public as $$
declare
    v_tx     public.transactions;
    v_reason text := nullif(left(trim(coalesce(p_reason, '')), 500), '');
begin
    if not public.is_admin() then raise exception 'Admin only'; end if;
    select * into v_tx from public.transactions where id = p_tx_id for update;
    if v_tx.id is null then raise exception 'Transaction not found'; end if;
    if v_tx.status <> 'pending' then raise exception 'Transaction already processed'; end if;

    update public.transactions
        set status = 'rejected', processed_at = now(), reject_reason = v_reason
        where id = p_tx_id;
    insert into public.notifications (user_id, type, title, message)
        values (v_tx.user_id, 'info', 'Deposit Rejected',
                case when v_reason is not null
                    then format('Your deposit of $%s was rejected. Reason: %s', v_tx.amount, v_reason)
                    else 'Your deposit request was rejected. Please contact support.'
                end);
    return json_build_object('message', 'Deposit rejected');
end $$;

create or replace function public.request_signal_access()
returns json language plpgsql security definer set search_path = public as $$
begin
    if auth.uid() is null then raise exception 'Not authenticated'; end if;
    if exists (select 1 from public.signal_requests where user_id = auth.uid()) then
        raise exception 'You have already requested access';
    end if;
    insert into public.signal_requests (user_id) values (auth.uid());
    return json_build_object('message', 'Request sent! Admin will review it shortly.');
end $$;

create or replace function public.approve_signal_request(p_request_id bigint)
returns json language plpgsql security definer set search_path = public as $$
declare v_user uuid;
begin
    if not public.is_admin() then raise exception 'Admin only'; end if;
    update public.signal_requests set status = 'approved' where id = p_request_id returning user_id into v_user;
    if v_user is null then raise exception 'Request not found'; end if;
    insert into public.notifications (user_id, type, title, message)
        values (v_user, 'signal_access', 'Access Granted', 'Your access to the upcoming signal has been approved.');
    return json_build_object('message', 'Request approved');
end $$;

create or replace function public.set_global_timer(p_minutes numeric)
returns json language plpgsql security definer set search_path = public as $$
declare v_exp timestamptz;
begin
    if not public.is_admin() then raise exception 'Admin only'; end if;
    if p_minutes is null or p_minutes <= 0 then raise exception 'Invalid minutes'; end if;
    v_exp := now() + make_interval(secs => p_minutes * 60);
    delete from public.signal_requests where true;  -- Supabase blocks DELETE without WHERE
    insert into public.app_settings (key, value, updated_at)
        values ('global_timer', jsonb_build_object('expires_at', v_exp), now())
        on conflict (key) do update set value = excluded.value, updated_at = now();
    return json_build_object('expires_at', v_exp);
end $$;

create or replace function public.clear_global_timer()
returns json language plpgsql security definer set search_path = public as $$
begin
    if not public.is_admin() then raise exception 'Admin only'; end if;
    delete from public.signal_requests where true;  -- Supabase blocks DELETE without WHERE
    update public.app_settings set value = '{"expires_at": null}'::jsonb, updated_at = now()
        where key = 'global_timer';
    return json_build_object('message', 'Timer cleared');
end $$;

create or replace function public.get_global_timer()
returns json language plpgsql stable security definer set search_path = public as $$
declare
    v_exp    timestamptz;
    v_status text;
begin
    select nullif(value->>'expires_at', '')::timestamptz into v_exp
        from public.app_settings where key = 'global_timer';
    if v_exp is not null and v_exp < now() then v_exp := null; end if;

    select status into v_status from public.signal_requests
        where user_id = auth.uid() order by created_at desc limit 1;

    return json_build_object(
        'expires_at',    v_exp,
        'server_time',   (extract(epoch from now()) * 1000)::bigint,
        'requestStatus', v_status
    );
end $$;

create or replace function public.extend_signal_timer(p_signal_id bigint, p_minutes numeric)
returns json language plpgsql security definer set search_path = public as $$
begin
    if not public.is_admin() then raise exception 'Admin only'; end if;
    update public.signals
        set release_at = greatest(coalesce(release_at, now()), now()) + make_interval(secs => p_minutes * 60)
        where id = p_signal_id;
    return json_build_object('message', 'Timer extended');
end $$;

-- Stats for the signals table cards — counts only the signals this member can see.
create or replace function public.get_signal_stats()
returns json language sql stable security definer set search_path = public as $$
    select json_build_object(
        'total_signals',  count(*),
        'active_signals', count(*) filter (where status = 'Active' and (release_at is null or release_at <= now())),
        'success_rate',   coalesce(round(100.0 * count(*) filter (where status ilike '%hit%')
                                 / nullif(count(*) filter (where status <> 'Active'), 0)), 0)
    )
    from public.signals
    where auth.uid() is not null
      and (target_user_id is null or target_user_id = auth.uid() or public.is_admin());
$$;

-- Signals list for the dashboard. Entry / TP / SL are returned only when the caller is an
-- admin, has taken (paid for) the signal, or the signal is already closed (public record).
create or replace function public.get_member_signals()
returns json language sql stable security definer set search_path = public as $$
    select coalesce(json_agg(x order by x.created_at desc), '[]'::json)
    from (
        select s.id, s.symbol, s.type, s.signal_type, s.description, s.status,
               s.target_user_id, s.release_at, s.close_at, s.closed_at, s.total_taken, s.created_at,
               (us.id is not null) as purchased,
               case when public.is_admin() or us.id is not null or s.status <> 'Active' then s.entry_price  end as entry_price,
               case when public.is_admin() or us.id is not null or s.status <> 'Active' then s.target_price end as target_price,
               case when public.is_admin() or us.id is not null or s.status <> 'Active' then s.stop_loss    end as stop_loss
        from public.signals s
        left join public.user_signals us on us.signal_id = s.id and us.user_id = auth.uid()
        where auth.uid() is not null
          -- Admin: everything. Member: their private signals, signals they already took, and
          -- broadcast signals only while they have money (or a free credit) in their account.
          and (public.is_admin()
               or s.target_user_id = auth.uid()
               or us.id is not null
               -- broadcast signals: only ones sent after the member joined (new members don't see old history)
               or (s.target_user_id is null and public.signal_audience_match(s.audience, auth.uid())
                   and s.created_at >= (select p.created_at from public.profiles p where p.id = auth.uid())))
          and not exists (select 1 from public.hidden_signals h where h.user_id = auth.uid() and h.signal_id = s.id)
        order by s.created_at desc
        limit 100
    ) x;
$$;

-- "Recent signals" popup: latest broadcast signals for every member. Open → pair only;
-- closed → shown 1 hour after closing, with result, direction and levels.
create or replace function public.get_recent_signals()
returns json language sql stable security definer set search_path = public as $$
    select coalesce(json_agg(x order by x.created_at desc), '[]'::json)
    from (
        select s.id, s.symbol, s.status, s.created_at, s.release_at,
               not c.open as closed,
               case when c.open then null else c.closed_time end as closed_at,
               case when c.open then null else s.type         end as type,
               case when c.open then null else s.entry_price  end as entry_price,
               case when c.open then null else s.target_price end as target_price,
               case when c.open then null else s.stop_loss    end as stop_loss
        from public.signals s
        cross join lateral (
            select s.status = 'Active' and (s.close_at is null or s.close_at > now()) as open,
                   -- closed by its timer → close_at; closed by the admin → closed_at
                   case when s.status = 'Active' then s.close_at else s.closed_at end as closed_time
        ) c
        where auth.uid() is not null
          and s.target_user_id is null
          and (c.open or c.closed_time is null or c.closed_time <= now() - interval '1 hour')
        order by s.created_at desc
        limit 50
    ) x;
$$;

revoke execute on function public.get_recent_signals() from public, anon;
grant execute on function public.get_recent_signals() to authenticated;

-- The member's purchased signals, with full levels (they paid for them).
create or replace function public.get_my_signal_history()
returns json language sql stable security definer set search_path = public as $$
    select coalesce(json_agg(h order by h.taken_at desc), '[]'::json)
    from (
        select us.id, us.signal_id, us.taken_price, us.invested_amount, us.result, us.profit, us.taken_at,
               json_build_object('symbol', s.symbol, 'type', s.type, 'status', s.status,
                                 'entry_price', s.entry_price, 'target_price', s.target_price,
                                 'stop_loss', s.stop_loss) as "Signal"
        from public.user_signals us
        left join public.signals s on s.id = us.signal_id
        where us.user_id = auth.uid()
          and not exists (select 1 from public.hidden_signals hs where hs.user_id = auth.uid() and hs.signal_id = us.signal_id)
    ) h;
$$;

-- A member removes a signal from their own dashboard (both lists). Admins delete signals instead.
create or replace function public.hide_signal(p_signal_id bigint)
returns json language plpgsql security definer set search_path = public as $$
begin
    if auth.uid() is null then raise exception 'Not authenticated'; end if;
    insert into public.hidden_signals (user_id, signal_id) values (auth.uid(), p_signal_id)
        on conflict do nothing;
    return json_build_object('message', 'Signal removed from your list');
end $$;

create or replace function public.get_wallet_stats()
returns json language sql stable security definer set search_path = public as $$
    select json_build_object(
        'balance',           (select wallet_balance from public.profiles where id = auth.uid()),
        'total_deposit',     coalesce(sum(amount) filter (where type = 'deposit'    and status = 'approved'), 0),
        'deposit_count',     count(*)             filter (where type = 'deposit'    and status = 'approved'),
        'total_withdrawal',  coalesce(sum(amount) filter (where type = 'withdrawal' and status = 'approved'), 0),
        'withdrawal_count',  count(*)             filter (where type = 'withdrawal' and status = 'approved'),
        -- Net: fees paid minus fees refunded after a Stop Loss.
        'total_signal_fees', coalesce(sum(amount) filter (where type = 'signal_fee'), 0)
                           - coalesce(sum(amount) filter (where type = 'signal_refund'), 0),
        'total_profit',      (select coalesce(sum(profit), 0) from public.user_signals where user_id = auth.uid())
    )
    from public.transactions
    where user_id = auth.uid();
$$;

create or replace function public.get_admin_stats()
returns json language plpgsql stable security definer set search_path = public as $$
begin
    if not public.is_admin() then raise exception 'Admin only'; end if;
    return (
        select json_build_object(
            'platform_balance', (select round(coalesce(sum(wallet_balance), 0), 2) from public.profiles where not is_admin and deleted_at is null),
            'total_users',      (select count(*) from public.profiles where not is_admin and deleted_at is null),
            'total_deposit',     coalesce(sum(amount) filter (where type = 'deposit'    and status = 'approved'), 0),
            'deposit_count',     count(*)             filter (where type = 'deposit'    and status = 'approved'),
            'pending_deposits',  count(*)             filter (where type = 'deposit'    and status = 'pending'),
            'total_withdrawal',  coalesce(sum(amount) filter (where type = 'withdrawal' and status = 'approved'), 0),
            'withdrawal_count',  count(*)             filter (where type = 'withdrawal' and status = 'approved'),
            'total_profit',      coalesce(sum(amount) filter (where type = 'signal_fee'), 0)
                               - coalesce(sum(amount) filter (where type = 'signal_refund'), 0),
            'total_signals',     (select count(*) from public.signals where target_user_id is null),
            'active_signals',    (select count(*) from public.signals
                                    where target_user_id is null and status = 'Active'
                                      and (close_at is null or close_at > now()))
        )
        from public.transactions
    );
end $$;

create or replace function public.get_all_users()
returns json language plpgsql stable security definer set search_path = public as $$
begin
    if not public.is_admin() then raise exception 'Admin only'; end if;
    return (
        select coalesce(json_agg(u order by u.created_at desc), '[]'::json)
        from (
            select p.*,
                   coalesce(sum(t.amount) filter (where t.type = 'deposit' and t.status = 'approved'), 0) as total_deposit,
                   count(t.id)            filter (where t.type = 'deposit' and t.status = 'approved')     as deposit_count
            from public.profiles p
            left join public.transactions t on t.user_id = p.id
            group by p.id
        ) u
    );
end $$;

-- Public track record for the landing page (anyone, even logged out).
-- Only broadcast signals; active signals are counted but never exposed.
create or replace function public.get_public_stats()
returns json language sql stable security definer set search_path = public as $$
    select json_build_object(
        'total_signals',  (select count(*) from public.signals where target_user_id is null),
        'active_signals', (select count(*) from public.signals where target_user_id is null and status = 'Active'
                              and (release_at is null or release_at <= now())),
        'closed_signals', (select count(*) from public.signals where target_user_id is null and status <> 'Active'),
        'wins',           (select count(*) from public.signals where target_user_id is null and status ilike '%hit%'),
        'recent', coalesce((
            select json_agg(r) from (
                select symbol, type, status, entry_price, target_price, stop_loss, created_at
                from public.signals
                where target_user_id is null and status <> 'Active'
                order by created_at desc
                limit 6
            ) r
        ), '[]'::json)
    );
$$;

grant execute on function public.get_public_stats() to anon, authenticated;

-- When admin closes a signal, settle everyone who took it.
create or replace function public.settle_signal_results()
returns trigger language plpgsql security definer set search_path = public as $$
begin
    if new.status is distinct from old.status then
        -- Loss → every holder gets the signal fee they paid ($1) back in their wallet.
        -- (Members who used a free credit paid $0, so nothing is refunded to them.)
        if new.status ilike '%stop%' then
            update public.profiles p
                set wallet_balance = wallet_balance + us.invested_amount
                from public.user_signals us
                where us.signal_id = new.id and us.result = 'pending' and us.user_id = p.id
                  and us.invested_amount > 0;

            insert into public.transactions (user_id, type, amount, status, processed_at)
                select us.user_id, 'signal_refund', us.invested_amount, 'approved', now()
                from public.user_signals us
                where us.signal_id = new.id and us.result = 'pending' and us.invested_amount > 0;

            insert into public.notifications (user_id, type, title, message)
                select us.user_id, 'info', 'Signal Fee Refunded',
                       format('%s hit Stop Loss — your $%s signal fee is back in your wallet.',
                              new.symbol, to_char(us.invested_amount, 'FM999990.00'))
                from public.user_signals us
                where us.signal_id = new.id and us.result = 'pending' and us.invested_amount > 0;
        end if;

        update public.user_signals
            set result = case
                when new.status ilike '%hit%'  then 'win'
                when new.status ilike '%stop%' then 'loss'
                else result end
            where signal_id = new.id and result = 'pending';
    end if;
    return new;
end $$;

-- Stamp closed_at whenever the status changes (Active again → cleared).
create or replace function public.stamp_signal_closed_at()
returns trigger language plpgsql set search_path = public as $$
begin
    if new.status is distinct from old.status then
        new.closed_at := case when new.status = 'Active' then null else now() end;
    end if;
    return new;
end $$;

drop trigger if exists on_signal_closed_stamp on public.signals;
create trigger on_signal_closed_stamp
    before update of status on public.signals
    for each row execute function public.stamp_signal_closed_at();

drop trigger if exists on_signal_status_change on public.signals;
create trigger on_signal_status_change
    after update of status on public.signals
    for each row execute function public.settle_signal_results();

-- Close every signal whose "Close after" time has passed. Safe for anyone to call (it only
-- closes what is already due); the app calls it whenever signals load, and pg_cron runs it every minute.
create or replace function public.close_expired_signals()
returns integer language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
    update public.signals set status = 'Closed'
        where status = 'Active' and close_at is not null and close_at <= now();
    get diagnostics v_count = row_count;
    return v_count;
end $$;

grant execute on function public.close_expired_signals() to authenticated;

-- Run it every minute when pg_cron is available (skipped quietly if it isn't).
do $$
begin
    create extension if not exists pg_cron;
    perform cron.schedule('close-expired-signals', '* * * * *', 'select public.close_expired_signals()');
exception when others then
    raise notice 'pg_cron not available, signals close when the app loads them: %', sqlerrm;
end $$;

-- ---------------- Influencer programme ----------------

-- Member applies to become an influencer (one open application at a time).
create or replace function public.apply_influencer(
    p_full_name text, p_platform text, p_profile_url text,
    p_followers integer default null, p_phone text default null, p_message text default null)
returns json language plpgsql security definer set search_path = public as $$
begin
    if auth.uid() is null then raise exception 'Not authenticated'; end if;
    if exists (select 1 from public.profiles where id = auth.uid() and is_influencer) then
        raise exception 'You are already an approved influencer.';
    end if;
    if exists (select 1 from public.influencer_applications where user_id = auth.uid() and status = 'pending') then
        raise exception 'Your application is already under review.';
    end if;
    if coalesce(trim(p_full_name), '') = '' or coalesce(trim(p_platform), '') = '' or coalesce(trim(p_profile_url), '') = '' then
        raise exception 'Please fill in your name, platform and profile link.';
    end if;
    insert into public.influencer_applications (user_id, full_name, platform, profile_url, followers, phone, message)
        values (auth.uid(), left(trim(p_full_name), 100), left(trim(p_platform), 40), left(trim(p_profile_url), 300),
                p_followers, left(trim(p_phone), 40), left(trim(p_message), 1000));
    return json_build_object('message', 'Application submitted! We will review it shortly.');
end $$;

-- Admin approves an application and sets that influencer's commission percentage.
create or replace function public.approve_influencer(p_application_id bigint, p_percent numeric)
returns json language plpgsql security definer set search_path = public as $$
declare v_user uuid;
begin
    if not public.is_admin() then raise exception 'Admin only'; end if;
    if p_percent is null or p_percent <= 0 or p_percent > 100 then raise exception 'Commission must be more than 0 and at most 100'; end if;
    update public.influencer_applications
        set status = 'approved', commission_percent = p_percent, reviewed_at = now()
        where id = p_application_id and status = 'pending'
        returning user_id into v_user;
    if v_user is null then raise exception 'Application not found or already reviewed'; end if;
    update public.profiles set is_influencer = true, commission_percent = p_percent where id = v_user;
    insert into public.notifications (user_id, type, title, message)
        values (v_user, 'info', 'Influencer application approved',
                'You are now an AsianFX influencer. You earn ' || p_percent || ' percent commission on the first deposit of every member you refer.');
    return json_build_object('message', 'Influencer approved');
end $$;

create or replace function public.reject_influencer(p_application_id bigint)
returns json language plpgsql security definer set search_path = public as $$
declare v_user uuid;
begin
    if not public.is_admin() then raise exception 'Admin only'; end if;
    update public.influencer_applications set status = 'rejected', reviewed_at = now()
        where id = p_application_id and status = 'pending'
        returning user_id into v_user;
    if v_user is null then raise exception 'Application not found or already reviewed'; end if;
    insert into public.notifications (user_id, type, title, message)
        values (v_user, 'info', 'Influencer application not approved',
                'Your influencer application was not approved this time. Contact support for details.');
    return json_build_object('message', 'Application rejected');
end $$;

-- Admin changes an influencer's percentage later, or removes them (p_percent = 0).
create or replace function public.set_influencer_commission(p_user_id uuid, p_percent numeric)
returns json language plpgsql security definer set search_path = public as $$
begin
    if not public.is_admin() then raise exception 'Admin only'; end if;
    if p_percent is null or p_percent < 0 or p_percent > 100 then raise exception 'Commission must be between 0 and 100'; end if;
    update public.profiles
        set commission_percent = p_percent, is_influencer = p_percent > 0
        where id = p_user_id;
    return json_build_object('message', case when p_percent > 0 then 'Commission updated' else 'Influencer removed' end);
end $$;

create or replace function public.get_global_transaction_count()
returns integer language sql stable security definer set search_path = public as $$
    select count(*)::int from public.transactions where type = 'deposit';
$$;

-- ---------------- Web push (signal alerts when the site is closed) ----------------

create table if not exists public.push_subscriptions (
    id         bigint generated always as identity primary key,
    user_id    uuid not null references public.profiles(id) on delete cascade,
    endpoint   text not null unique,       -- the browser's push address
    p256dh     text not null,              -- browser encryption keys
    auth       text not null,
    user_agent text,
    created_at timestamptz not null default now()
);
create index if not exists idx_push_subscriptions_user on public.push_subscriptions(user_id);
alter table public.push_subscriptions enable row level security;

-- Members see their own; admins read all (to send pushes) and delete dead ones.
drop policy if exists push_subscriptions_select on public.push_subscriptions;
create policy push_subscriptions_select on public.push_subscriptions for select to authenticated
    using (user_id = auth.uid() or public.is_admin());

drop policy if exists push_subscriptions_delete on public.push_subscriptions;
create policy push_subscriptions_delete on public.push_subscriptions for delete to authenticated
    using (user_id = auth.uid() or public.is_admin());

-- Save (or move to this member) the current browser's subscription.
create or replace function public.save_push_subscription(
    p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns json language plpgsql security definer set search_path = public as $$
begin
    if auth.uid() is null then raise exception 'Not authenticated'; end if;
    if coalesce(p_endpoint, '') = '' or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
        raise exception 'Invalid subscription';
    end if;
    insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
        values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
        on conflict (endpoint) do update
            set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
                user_agent = excluded.user_agent;
    return json_build_object('message', 'Signal alerts turned on');
end $$;

create or replace function public.remove_push_subscription(p_endpoint text)
returns json language plpgsql security definer set search_path = public as $$
begin
    if auth.uid() is null then raise exception 'Not authenticated'; end if;
    delete from public.push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
    return json_build_object('message', 'Signal alerts turned off');
end $$;

-- ---------------------------------------------------------------------
-- STORAGE (deposit proof screenshots — private bucket)
-- ---------------------------------------------------------------------

insert into storage.buckets (id, name, public)
values ('deposit-proofs', 'deposit-proofs', false)
on conflict (id) do nothing;

drop policy if exists "deposit proofs upload own" on storage.objects;
create policy "deposit proofs upload own" on storage.objects for insert to authenticated
    with check (bucket_id = 'deposit-proofs' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "deposit proofs read own or admin" on storage.objects;
create policy "deposit proofs read own or admin" on storage.objects for select to authenticated
    using (bucket_id = 'deposit-proofs'
           and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));

drop policy if exists "deposit proofs admin delete" on storage.objects;
create policy "deposit proofs admin delete" on storage.objects for delete to authenticated
    using (bucket_id = 'deposit-proofs' and public.is_admin());

-- ---------------------------------------------------------------------
-- REALTIME (replaces socket.io)
-- ---------------------------------------------------------------------

do $$
declare t text;
begin
    foreach t in array array['notifications', 'signals', 'transactions', 'app_settings', 'signal_requests'] loop
        if not exists (
            select 1 from pg_publication_tables
            where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
        ) then
            execute format('alter publication supabase_realtime add table public.%I', t);
        end if;
    end loop;
end $$;

-- ---------------------------------------------------------------------
-- MAKE YOURSELF ADMIN (run after you have registered your account):
--   update public.profiles set is_admin = true, is_active = true where email = 'you@example.com';
-- ---------------------------------------------------------------------

-- Referral commission is 10%: move every current influencer to 10%.
update public.profiles set commission_percent = 10 where is_influencer;
