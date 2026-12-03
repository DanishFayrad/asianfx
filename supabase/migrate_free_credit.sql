-- One-time $5 free credit for members who registered but never deposited.
-- Run once in Supabase -> SQL Editor (local first, then live). Safe to re-run.
--
-- Running this file gives NO money by itself. It only:
--   1. creates grant_free_credit(): the admin's "Give $5 free" button (Users page) runs it through
--      the server (server key only), then emails the members who got the $5;
--   2. updates approve_deposit(): a member who already got the free $5 does NOT get the
--      $5 first-deposit bonus again (only one $5 per member). Everything else is unchanged.
--
-- See preview_free_credit.sql for a read-only list of who would get it.

-- 1) Give $5 once to every member without an approved deposit, and make their account active
--    so they can use it on signals. A 'free_credit' transaction marks who got it, so pressing the
--    script again never pays anyone twice. Returns the members who got it (for the email).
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

-- 2) Same as before, except: no first-deposit bonus for a member who already got the free credit.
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
