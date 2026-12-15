-- Email jobs: signal, coming-soon, and free-credit mail is saved here before it is sent.
-- Run once in Supabase → SQL Editor (local, then live). Safe to re-run.
-- Adds tables and replaces grant_free_credit() so the $5 and the email job commit together.
-- Does not change existing balances, signals, or profiles.

create table if not exists public.email_jobs (
    id               bigint generated always as identity primary key,
    kind             text not null check (kind in ('signal', 'coming_soon', 'free_credit')),
    idempotency_key  text not null unique,
    status           text not null default 'queued' check (status in ('queued', 'sending', 'completed')),
    subject          text not null default '',
    html             text not null default '',
    template_data    jsonb not null default '{}'::jsonb,
    signal_id        bigint,
    created_by       uuid,
    created_at       timestamptz not null default now(),
    updated_at       timestamptz not null default now()
);

create table if not exists public.email_recipients (
    id          bigint generated always as identity primary key,
    job_id      bigint not null references public.email_jobs(id) on delete cascade,
    email       text not null,
    name        text,
    resend_id   text,
    status      text not null default 'queued' check (status in (
                    'queued', 'sending', 'accepted', 'sent', 'delivered',
                    'bounced', 'complained', 'failed', 'unknown'
                )),
    attempts    integer not null default 0,
    last_error  text,
    batch_key   text,
    locked_at   timestamptz,
    locked_by   text,
    updated_at  timestamptz not null default now(),
    unique (job_id, email)
);

create table if not exists public.email_events (
    id          bigint generated always as identity primary key,
    event_id    text not null unique,
    event_type  text not null,
    resend_id   text,
    created_at  timestamptz not null default now()
);

create index if not exists email_recipients_job_status_idx on public.email_recipients (job_id, status, id);
create index if not exists email_recipients_batch_idx on public.email_recipients (job_id, batch_key);
create index if not exists email_recipients_resend_idx on public.email_recipients (resend_id) where resend_id is not null;
create index if not exists email_jobs_status_idx on public.email_jobs (status, id);

alter table public.email_jobs enable row level security;
alter table public.email_recipients enable row level security;
alter table public.email_events enable row level security;

revoke all on public.email_jobs from public, anon, authenticated;
revoke all on public.email_recipients from public, anon, authenticated;
revoke all on public.email_events from public, anon, authenticated;
grant all on public.email_jobs to service_role;
grant all on public.email_recipients to service_role;
grant all on public.email_events to service_role;
grant usage, select on sequence public.email_jobs_id_seq to service_role;
grant usage, select on sequence public.email_recipients_id_seq to service_role;
grant usage, select on sequence public.email_events_id_seq to service_role;

-- Take the next batch for one job. One claim at a time per job.
-- A batch that already has a key is retried with that same key (crash recovery).
-- A fresh batch (no key yet) is stamped with p_new_key before anyone sends it.
create or replace function public.claim_email_recipients(
    p_job_id bigint,
    p_worker text,
    p_new_key text,
    p_limit integer default 100
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_key text;
    v_result jsonb;
begin
    if p_limit is null or p_limit < 1 then p_limit := 100; end if;
    if p_limit > 100 then p_limit := 100; end if;

    perform pg_advisory_xact_lock(hashtext('email-job-' || p_job_id::text));

    select r.batch_key into v_key
    from public.email_recipients r
    where r.job_id = p_job_id
      and r.batch_key is not null
      and r.attempts < 5
      and (
            r.status in ('queued', 'unknown')
            or (r.status = 'sending' and r.locked_at < now() - interval '2 minutes')
          )
      and not exists (
            select 1 from public.email_recipients done
            where done.job_id = r.job_id
              and done.batch_key = r.batch_key
              and done.status in ('accepted', 'sent', 'delivered', 'bounced', 'complained', 'failed')
          )
    order by r.id
    limit 1;

    if v_key is not null then
        with updated as (
            update public.email_recipients r
            set status = 'sending',
                locked_at = now(),
                locked_by = p_worker,
                attempts = r.attempts + 1,
                updated_at = now()
            where r.job_id = p_job_id
              and r.batch_key = v_key
              and r.attempts < 5
              and (
                    r.status in ('queued', 'unknown')
                    or (r.status = 'sending' and r.locked_at < now() - interval '2 minutes')
                  )
            returning r.id, r.email, r.name, r.batch_key, r.attempts
        )
        select coalesce(jsonb_agg(jsonb_build_object(
            'id', id, 'email', email, 'name', name, 'batch_key', batch_key, 'attempts', attempts
        ) order by id), '[]'::jsonb) into v_result
        from updated;
        return v_result;
    end if;

    with updated as (
        update public.email_recipients r
        set status = 'sending',
            locked_at = now(),
            locked_by = p_worker,
            attempts = r.attempts + 1,
            batch_key = p_new_key,
            updated_at = now()
        where r.id in (
            select id from public.email_recipients
            where job_id = p_job_id
              and batch_key is null
              and status = 'queued'
              and attempts < 5
            order by id
            limit p_limit
        )
        returning r.id, r.email, r.name, r.batch_key, r.attempts
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', id, 'email', email, 'name', name, 'batch_key', batch_key, 'attempts', attempts
    ) order by id), '[]'::jsonb) into v_result
    from updated;
    return v_result;
end $$;

revoke all on function public.claim_email_recipients(bigint, text, text, integer) from public, anon, authenticated;
grant execute on function public.claim_email_recipients(bigint, text, text, integer) to service_role;

-- Write the outcome of one batch. Does not overwrite a status a webhook already advanced.
create or replace function public.record_email_results(p_rows jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    update public.email_recipients r
    set status = x.status,
        resend_id = coalesce(nullif(x.resend_id, ''), r.resend_id),
        last_error = x.error,
        attempts = coalesce(x.attempts, r.attempts),
        locked_at = null,
        updated_at = now()
    from jsonb_to_recordset(p_rows) as x(id bigint, status text, resend_id text, error text, attempts integer)
    where r.id = x.id
      and x.status in ('queued', 'sending', 'accepted', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'unknown')
      and r.status in ('sending', 'queued', 'unknown');
end $$;

revoke all on function public.record_email_results(jsonb) from public, anon, authenticated;
grant execute on function public.record_email_results(jsonb) to service_role;

-- Same credit as before, plus an email job in the same transaction.
-- A crash after the money is granted still leaves a job the worker can send.
create or replace function public.grant_free_credit()
returns json language plpgsql security definer set search_path = public as $$
declare
    v_amount numeric := 5;
    v_members json;
    v_job_id bigint;
    v_count integer := 0;
begin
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

    if json_array_length(v_members) > 0 then
        insert into public.email_jobs (kind, idempotency_key, status, template_data)
        values ('free_credit', 'free-credit/' || gen_random_uuid()::text, 'queued', jsonb_build_object('amount', v_amount))
        returning id into v_job_id;

        insert into public.email_recipients (job_id, email, name)
        select v_job_id, lower(trim(m.email)), nullif(trim(coalesce(m.name, '')), '')
        from (
            select distinct on (lower(trim(email))) email, name
            from json_to_recordset(v_members) as m(id uuid, email text, name text)
            where email is not null
              and lower(trim(email)) ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
            order by lower(trim(email))
        ) m;
        get diagnostics v_count = row_count;
        if v_count = 0 then
            delete from public.email_jobs where id = v_job_id;
            v_job_id := null;
        end if;
    end if;

    return json_build_object('amount', v_amount, 'members', v_members, 'job_id', v_job_id);
end $$;

revoke all on function public.grant_free_credit() from public, anon, authenticated;
grant execute on function public.grant_free_credit() to service_role;
