import { getSignalRecipients } from '@/lib/signalRecipients';
import { MAIL_NOT_CONFIGURED, mailConfig, sendBulk } from '@/lib/mailer';
import { isAdminResponse, requireAdmin } from '@/lib/adminAuth';
import { drainEmailQueue, emailJobResponse, emailService, enqueueEmail, legacyBulkResponse } from '@/lib/emailQueue';
import { buildSignalEmail } from '@/lib/emailTemplates';
import type { Signal } from '@/types';

// Emails members when an admin publishes a signal.
// The recipient list is saved first, then sent in batches. A dropped request with the same
// attempt_id continues that job instead of sending a second copy.
//   SITE_URL  optional, defaults to https://www.asianfxsignals.com

export const maxDuration = 60;

export async function POST(request: Request) {
    if (!mailConfig()) return Response.json({ message: MAIL_NOT_CONFIGURED }, { status: 503 });
    const admin = await requireAdmin(request);
    if (isAdminResponse(admin)) return admin;

    const { signal_id: signalId, attempt_id: attemptId } = await request.json().catch(() => ({}));
    if (!signalId) return Response.json({ message: 'signal_id is required' }, { status: 400 });

    const { data: signal, error: signalError } = await admin.supabase.from('signals').select('*').eq('id', signalId).single();
    if (signalError || !signal) return Response.json({ message: 'Signal not found' }, { status: 404 });

    const { recipients: members, error: recipientsError } = await getSignalRecipients(admin.supabase, signal);
    if (recipientsError) return Response.json({ message: recipientsError }, { status: 500 });

    const valid = members.filter((m) => m.email);
    if (!valid.length) {
        return Response.json({ sent: 0, failed: 0, pending: 0, message: 'No members in the chosen audience to email.' }, { status: 400 });
    }

    const siteUrl = (process.env.SITE_URL || 'https://www.asianfxsignals.com').replace(/\/$/, '');
    const { subject, html } = buildSignalEmail(signal as Signal, siteUrl);
    const attempt = typeof attemptId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(attemptId) ? attemptId : crypto.randomUUID();
    const idempotencyKey = `signal-${signal.id}/${attempt}`;

    const service = emailService();
    if (!service) return legacyBulkResponse(await sendBulk(valid.map((r) => ({ email: String(r.email), name: r.name })), { subject, html, idempotencyKey }));

    const queued = await enqueueEmail(service, {
        kind: 'signal',
        idempotencyKey,
        subject,
        html,
        signalId: Number(signal.id),
        createdBy: admin.userId,
        recipients: valid,
    });
    if (!queued.ok) {
        if (queued.missing) return legacyBulkResponse(await sendBulk(valid.map((r) => ({ email: String(r.email), name: r.name })), { subject, html, idempotencyKey }));
        if (queued.error === 'No valid email addresses') {
            return Response.json({ sent: 0, failed: 0, pending: 0, message: 'No active members with a valid email to notify.' }, { status: 400 });
        }
        return Response.json({ message: queued.error }, { status: 500 });
    }

    const summary = await drainEmailQueue(service, { jobId: queued.jobId, budgetMs: 45_000 });
    return emailJobResponse(summary, queued.jobId);
}
