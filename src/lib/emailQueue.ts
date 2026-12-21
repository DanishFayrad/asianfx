import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
    buildResendMessages,
    getBatchDelayMs,
    getBatchSize,
    isAllBulkEmailsPaused,
    isSignalEmailsPaused,
    postResendBatch,
    sendMail,
    signalMailConfig,
    type BulkResult,
} from '@/lib/mailer';
import { interleaveByDomain, normalizeRecipients, type CleanRecipient } from '@/lib/emailAddress';
import { buildFreeCreditEmail } from '@/lib/emailTemplates';
import { mergeEmailStatus } from '@/lib/resendWebhook';

export type EmailKind = 'signal' | 'coming_soon' | 'free_credit';

export interface EmailSummary {
    /** Resend accepted these, or a webhook later marked them sent or delivered. */
    sent: number;
    failed: number;
    unknown: number;
    /** Still queued or claimed. A later worker run sends them. */
    pending: number;
    paused?: boolean;
    error?: string;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface EmailJob {
    id: number;
    kind: EmailKind;
    idempotency_key: string;
    status: string;
    subject: string;
    html: string;
    template_data: { amount?: number } | null;
}

interface ClaimedRecipient {
    id: number;
    email: string;
    name: string | null;
    batch_key: string;
    attempts: number;
}

type Service = SupabaseClient;

export const emailService = () => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) return null;
    return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
};

const missingTable = (error: { code?: string; message?: string } | null) => {
    if (!error) return false;
    const msg = error.message || '';
    return error.code === '42P01'
        || error.code === 'PGRST205'
        || error.code === 'PGRST202'
        || (/email_jobs|email_recipients|claim_email_recipients|record_email_results/i.test(msg)
            && /does not exist|schema cache|could not find/i.test(msg));
};

const siteUrl = () => (process.env.SITE_URL || 'https://www.asianfxsignals.com').replace(/\/$/, '');

export async function enqueueEmail(
    service: Service,
    input: {
        kind: EmailKind;
        idempotencyKey: string;
        subject: string;
        html: string;
        templateData?: Record<string, unknown>;
        signalId?: number | null;
        createdBy?: string | null;
        recipients: { email?: string | null; name?: string | null }[];
    },
): Promise<{ ok: true; jobId: number; created: boolean } | { ok: false; missing: boolean; error: string }> {
    const recipients = interleaveByDomain(normalizeRecipients(input.recipients));
    if (!recipients.length) return { ok: false, missing: false, error: 'No valid email addresses' };

    const inserted = await service.from('email_jobs').insert({
        kind: input.kind,
        idempotency_key: input.idempotencyKey,
        status: 'queued',
        subject: input.subject,
        html: input.html,
        template_data: input.templateData || {},
        signal_id: input.signalId || null,
        created_by: input.createdBy || null,
    }).select('id').single();

    let jobId = inserted.data?.id as number | undefined;
    let created = true;
    if (inserted.error) {
        if (missingTable(inserted.error)) return { ok: false, missing: true, error: inserted.error.message };
        if (inserted.error.code !== '23505') return { ok: false, missing: false, error: inserted.error.message };
        const existing = await service.from('email_jobs').select('id').eq('idempotency_key', input.idempotencyKey).single();
        if (existing.error || !existing.data) return { ok: false, missing: false, error: existing.error?.message || 'Could not save the email job' };
        jobId = existing.data.id;
        created = false;
    }
    if (!jobId) return { ok: false, missing: false, error: 'Could not save the email job' };

    const saved = await insertRecipients(service, jobId, recipients);
    if (!saved.ok) return saved;
    return { ok: true, jobId, created };
}

async function insertRecipients(service: Service, jobId: number, recipients: CleanRecipient[]) {
    for (let i = 0; i < recipients.length; i += 400) {
        const chunk = recipients.slice(i, i + 400).map((r) => ({ job_id: jobId, email: r.email, name: r.name }));
        const { error } = await service.from('email_recipients').upsert(chunk, { onConflict: 'job_id,email', ignoreDuplicates: true });
        if (error) {
            if (missingTable(error)) return { ok: false as const, missing: true, error: error.message };
            return { ok: false as const, missing: false, error: error.message };
        }
    }
    return { ok: true as const };
}

/** True if an email job of `kind` (with a different idempotency key) was created recently. */
export async function hasRecentEmailJob(
    service: Service,
    kind: EmailKind,
    withinSeconds: number,
    excludeIdempotencyKey?: string,
): Promise<boolean> {
    if (withinSeconds <= 0) return false;
    const cutoff = new Date(Date.now() - withinSeconds * 1000).toISOString();
    let query = service
        .from('email_jobs')
        .select('id, idempotency_key')
        .eq('kind', kind)
        .gte('created_at', cutoff)
        .order('id', { ascending: false })
        .limit(5);
    if (excludeIdempotencyKey) query = query.neq('idempotency_key', excludeIdempotencyKey);
    const { data, error } = await query;
    if (error) {
        if (missingTable(error)) return false;
        return false;
    }
    return Array.isArray(data) && data.length > 0;
}

const COMING_SOON_MAX_AGE_MS = 15 * 60 * 1000;
const JOB_PRIORITY: Record<EmailKind, number> = { signal: 0, coming_soon: 1, free_credit: 2 };

/**
 * Cancel unfinished jobs of a given kind (e.g. stale `coming_soon` alerts when a real
 * signal is published or after 15 minutes), so outdated alerts are never sent late.
 */
export async function cancelPendingEmailJobs(
    service: Service,
    kind: EmailKind,
    reason: string,
    opts?: { olderThanMs?: number },
): Promise<void> {
    try {
        let query = service
            .from('email_jobs')
            .select('id')
            .eq('kind', kind)
            .in('status', ['queued', 'sending']);
        if (opts?.olderThanMs && opts.olderThanMs > 0) {
            query = query.lt('created_at', new Date(Date.now() - opts.olderThanMs).toISOString());
        }
        const { data, error } = await query;
        if (error || !data?.length) return;
        const jobIds = data.map((j: { id: number }) => j.id);
        const now = new Date().toISOString();
        await service
            .from('email_recipients')
            .update({ status: 'failed', last_error: reason, locked_at: null, updated_at: now })
            .in('job_id', jobIds)
            .in('status', ['queued', 'unknown']);
        await service
            .from('email_jobs')
            .update({ status: 'completed', updated_at: now })
            .in('id', jobIds);
    } catch {
        // Non-fatal: never block a signal email because cleanup failed.
    }
}

export async function drainEmailQueue(
    service: Service,
    opts: { jobId?: number; kind?: EmailKind; budgetMs?: number; batchSize?: number; batchDelayMs?: number },
): Promise<EmailSummary & { missing?: boolean }> {
    const budgetMs = opts.budgetMs ?? 45_000;
    const deadline = Date.now() + budgetMs;

    if (!opts.jobId && (!opts.kind || opts.kind === 'coming_soon')) {
        await cancelPendingEmailJobs(service, 'coming_soon', 'Expired: coming-soon alert timed out', {
            olderThanMs: COMING_SOON_MAX_AGE_MS,
        });
    }

    let query = service.from('email_jobs').select('*').order('id', { ascending: true }).limit(20);
    if (opts.jobId) query = query.eq('id', opts.jobId);
    else query = query.in('status', ['queued', 'sending']);
    if (opts.kind) query = query.eq('kind', opts.kind);

    const { data, error } = await query;
    if (error) {
        if (missingTable(error)) return { sent: 0, failed: 0, unknown: 0, pending: 0, missing: true, error: error.message };
        return { sent: 0, failed: 0, unknown: 0, pending: 0, error: error.message };
    }

    const jobs = ((data || []) as EmailJob[]).sort(
        (a, b) => (JOB_PRIORITY[a.kind] ?? 9) - (JOB_PRIORITY[b.kind] ?? 9) || a.id - b.id,
    );
    let lastError: string | undefined;
    let paused = false;
    for (const job of jobs) {
        if (Date.now() >= deadline) break;
        const jobPaused = isAllBulkEmailsPaused()
            || ((job.kind === 'signal' || job.kind === 'coming_soon') && isSignalEmailsPaused());
        if (jobPaused) {
            paused = true;
            lastError = 'Email sending is paused via environment configuration. Job remains queued.';
            continue;
        }
        const outcome = await drainJob(service, job, deadline, opts);
        if (outcome) lastError = outcome;
    }

    if (opts.jobId) return { ...(await summarize(service, opts.jobId)), paused: paused || undefined, error: lastError };
    const totals: EmailSummary = { sent: 0, failed: 0, unknown: 0, pending: 0, paused: paused || undefined, error: lastError };
    for (const job of jobs) {
        const one = await summarize(service, job.id);
        totals.sent += one.sent;
        totals.failed += one.failed;
        totals.unknown += one.unknown;
        totals.pending += one.pending;
    }
    return totals;
}

async function drainJob(
    service: Service,
    job: EmailJob,
    deadline: number,
    opts?: { batchSize?: number; batchDelayMs?: number },
): Promise<string | undefined> {
    const ready = await ensureRendered(service, job);
    if (!ready.subject || !ready.html) return 'Email content is missing';
    await service.from('email_jobs').update({ status: 'sending', updated_at: new Date().toISOString() }).eq('id', job.id).neq('status', 'completed');

    const worker = crypto.randomUUID();
    const rawLimit = opts?.batchSize ?? getBatchSize();
    const batchLimit = Math.min(Math.max(Math.floor(rawLimit), 1), 100);
    const batchDelayMs = Math.max(opts?.batchDelayMs ?? getBatchDelayMs(), 0);
    let batchCount = 0;
    let lastError: string | undefined;
    while (Date.now() < deadline) {
        if (batchCount > 0 && batchDelayMs > 0) {
            if (Date.now() + batchDelayMs >= deadline) break;
            await wait(batchDelayMs);
        }
        const batchKey = `${job.idempotency_key}/b${crypto.randomUUID()}`.slice(0, 200);
        const { data, error } = await service.rpc('claim_email_recipients', {
            p_job_id: job.id,
            p_worker: worker,
            p_new_key: batchKey,
            p_limit: batchLimit,
        });
        if (error) {
            if (missingTable(error)) return error.message;
            return error.message;
        }
        const claimed = (Array.isArray(data) ? data : []) as ClaimedRecipient[];
        if (!claimed.length) break;
        batchCount += 1;
        try {
            const problem = await sendClaimed(service, ready.subject, ready.html, claimed);
            if (problem) lastError = problem;
        } catch (e) {
            lastError = (e as Error).message || 'Send failed';
            await record(service, claimed.map((r) => ({ id: r.id, status: 'unknown', error: lastError })));
            break;
        }
    }

    const summary = await summarize(service, job.id);
    await service.from('email_jobs').update({
        status: summary.pending === 0 ? 'completed' : 'sending',
        updated_at: new Date().toISOString(),
    }).eq('id', job.id);
    return lastError;
}

async function ensureRendered(service: Service, job: EmailJob): Promise<EmailJob> {
    if (job.subject && job.html) return job;
    if (job.kind !== 'free_credit') return job;
    const amount = Number(job.template_data?.amount) || 5;
    const rendered = buildFreeCreditEmail(siteUrl(), amount);
    await service.from('email_jobs').update({
        subject: rendered.subject,
        html: rendered.html,
        updated_at: new Date().toISOString(),
    }).eq('id', job.id);
    return { ...job, subject: rendered.subject, html: rendered.html };
}

async function sendClaimed(service: Service, subject: string, html: string, rows: ClaimedRecipient[]): Promise<string | undefined> {
    const groups = new Map<string, ClaimedRecipient[]>();
    for (const row of rows) {
        if (!row.batch_key) continue;
        const list = groups.get(row.batch_key) || [];
        list.push(row);
        groups.set(row.batch_key, list);
    }
    let lastError: string | undefined;
    for (const group of groups.values()) {
        const problem = await sendGroup(service, subject, html, group);
        if (problem) lastError = problem;
    }
    return lastError;
}

async function sendGroup(service: Service, subject: string, html: string, rows: ClaimedRecipient[]): Promise<string | undefined> {
    if (!rows.length) return undefined;
    const key = rows[0].batch_key.slice(0, 256);
    const checked = signalMailConfig();
    if (!checked.ok) {
        await record(service, rows.map((r) => ({ id: r.id, status: 'failed', error: checked.error })));
        return checked.error;
    }
    const config = checked.config;

    if (config.host.toLowerCase() !== 'smtp.resend.com') {
        const failed: ClaimedRecipient[] = [];
        const accepted: ClaimedRecipient[] = [];
        for (const row of rows) {
            const res = await sendMail({ to: { email: row.email, name: row.name }, subject, html, replyTo: config.replyTo });
            (res.ok ? accepted : failed).push(row);
        }
        if (accepted.length) await record(service, accepted.map((r) => ({ id: r.id, status: 'accepted', error: null })));
        if (failed.length) await record(service, failed.map((r) => ({ id: r.id, status: 'unknown', error: 'SMTP send failed' })));
        return failed.length ? 'SMTP send failed' : undefined;
    }

    const outcome = await postResendBatch(config.pass, buildResendMessages(config, rows, { subject, html }), key);
    if (outcome.kind === 'accepted') {
        await record(service, rows.map((row, i) => {
            const resendId = outcome.ids[i];
            return resendId
                ? { id: row.id, status: 'accepted', resend_id: resendId, error: null }
                : { id: row.id, status: 'unknown', error: 'Resend returned no email id' };
        }));
        return outcome.ids.some((id) => !id) ? 'Resend returned no email id' : undefined;
    }
    if (outcome.kind === 'rejected' && rows.length > 1) {
        const mid = Math.ceil(rows.length / 2);
        const leftKey = `${key}.0`.slice(0, 256);
        const rightKey = `${key}.1`.slice(0, 256);
        const left = rows.slice(0, mid).map((r) => ({ ...r, batch_key: leftKey }));
        const right = rows.slice(mid).map((r) => ({ ...r, batch_key: rightKey }));
        await retag(service, left.map((r) => r.id), leftKey);
        await retag(service, right.map((r) => r.id), rightKey);
        const leftError = await sendGroup(service, subject, html, left);
        const rightError = await sendGroup(service, subject, html, right);
        return rightError || leftError;
    }
    if (outcome.kind === 'rejected') {
        await record(service, rows.map((r) => ({ id: r.id, status: 'failed', error: outcome.error })));
        return outcome.error;
    }
    if (outcome.kind === 'duplicate') {
        await record(service, rows.map((r) => ({ id: r.id, status: 'unknown', error: outcome.error, attempts: 5 })));
        return outcome.error;
    }
    await record(service, rows.map((r) => ({ id: r.id, status: 'unknown', error: outcome.error })));
    return outcome.error;
}

async function retag(service: Service, ids: number[], batchKey: string) {
    const { error } = await service.from('email_recipients').update({
        batch_key: batchKey,
        status: 'sending',
        locked_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
    }).in('id', ids);
    if (error) throw new Error(error.message);
}

async function record(service: Service, rows: { id: number; status: string; resend_id?: string | null; error?: string | null; attempts?: number }[]) {
    const { error } = await service.rpc('record_email_results', { p_rows: rows });
    if (error) throw new Error(error.message);
}

async function summarize(service: Service, jobId: number): Promise<EmailSummary> {
    const statuses = ['queued', 'sending', 'accepted', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'unknown'] as const;
    const counts = new Map<string, number>();
    await Promise.all(statuses.map(async (status) => {
        const { count } = await service.from('email_recipients').select('id', { count: 'exact', head: true }).eq('job_id', jobId).eq('status', status);
        counts.set(status, count ?? 0);
    }));
    const n = (status: string) => counts.get(status) ?? 0;
    let error: string | undefined;
    if (n('failed') + n('unknown') > 0) {
        const { data } = await service.from('email_recipients').select('last_error').eq('job_id', jobId).not('last_error', 'is', null).order('updated_at', { ascending: false }).limit(1).maybeSingle();
        error = data?.last_error || undefined;
    }
    return {
        sent: n('accepted') + n('sent') + n('delivered'),
        failed: n('failed') + n('bounced') + n('complained'),
        unknown: n('unknown'),
        pending: n('queued') + n('sending'),
        error,
    };
}

export const emailJobResponse = (summary: EmailSummary, jobId: number) => {
    const body = {
        sent: summary.sent,
        failed: summary.failed,
        unknown: summary.unknown,
        pending: summary.pending,
        job_id: jobId,
        paused: summary.paused || undefined,
        message: summary.paused ? summary.error : (undefined as string | undefined),
    };
    if (!summary.paused && !summary.sent && !summary.pending && (summary.failed || summary.unknown)) {
        body.message = `Email provider rejected the send: ${summary.error || 'unknown error'}`;
        return Response.json(body, { status: 502 });
    }
    return Response.json(body);
};

export const legacyBulkResponse = (result: BulkResult) => {
    if (!result.sent && (result.failed || result.unknown)) {
        return Response.json({
            sent: result.sent,
            failed: result.failed,
            unknown: result.unknown,
            pending: 0,
            message: `Email provider rejected the send: ${result.error || 'unknown error'}`,
        }, { status: 502 });
    }
    return Response.json({ sent: result.sent, failed: result.failed, unknown: result.unknown, pending: 0 });
};

/** Store a Resend webhook. The same event id is ignored the second time. */
export const applyResendEvent = async (input: { eventId: string; eventType: string; resendId: string | null; status: string | null }) => {
    const service = emailService();
    if (!service) return { ok: false as const, status: 503, message: 'Server is not configured.' };
    const { error } = await service.from('email_events').insert({
        event_id: input.eventId,
        event_type: input.eventType,
        resend_id: input.resendId,
    });
    if (error) {
        if (error.code === '23505') return { ok: true as const, duplicate: true };
        if (missingTable(error)) return { ok: false as const, status: 503, message: 'Run supabase/migrate_email_jobs.sql first.' };
        return { ok: false as const, status: 500, message: error.message };
    }
    if (input.eventType === 'email.delivery_delayed') {
        console.warn('Resend delivery delayed', { eventId: input.eventId, resendId: input.resendId });
    }
    if (!input.resendId || !input.status) return { ok: true as const, duplicate: false };

    const { data: rows } = await service.from('email_recipients').select('id, status').eq('resend_id', input.resendId);
    for (const row of rows || []) {
        const next = mergeEmailStatus(row.status, input.status);
        if (next === row.status) continue;
        await service.from('email_recipients').update({ status: next, updated_at: new Date().toISOString() }).eq('id', row.id).eq('status', row.status);
    }
    return { ok: true as const, duplicate: false };
};
