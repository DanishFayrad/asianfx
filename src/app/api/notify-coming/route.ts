import { MAIL_NOT_CONFIGURED, mailConfig, sendBulk } from '@/lib/mailer';
import { isAdminResponse, requireAdmin } from '@/lib/adminAuth';
import { getSignalRecipients } from '@/lib/signalRecipients';
import { drainEmailQueue, emailJobResponse, emailService, enqueueEmail, legacyBulkResponse } from '@/lib/emailQueue';
import { buildComingSoonEmail } from '@/lib/emailTemplates';

// Admin "coming soon" alert. Same audience rules as a signal email.
// attempt_id makes a retry of the same click continue the saved job.

export const maxDuration = 60;

export async function POST(request: Request) {
    if (!mailConfig()) return Response.json({ message: MAIL_NOT_CONFIGURED }, { status: 503 });
    const admin = await requireAdmin(request);
    if (isAdminResponse(admin)) return admin;

    const body = await request.json().catch(() => ({}));
    const symbol = typeof body.symbol === 'string' ? body.symbol : undefined;
    const audience = body.audience === 'deposited' || body.audience === 'not_deposited' ? body.audience : 'all';
    const attempt = typeof body.attempt_id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(body.attempt_id) ? body.attempt_id : crypto.randomUUID();

    const { recipients: members, error: recipientsError } = await getSignalRecipients(admin.supabase, { target_user_id: null, audience });
    if (recipientsError) return Response.json({ message: recipientsError }, { status: 500 });
    if (!members.some((m) => m.email)) {
        const who = audience === 'deposited' ? 'members who deposited' : audience === 'not_deposited' ? 'members without a deposit' : 'members';
        return Response.json({ sent: 0, failed: 0, pending: 0, message: `No ${who} to email.` }, { status: 400 });
    }

    const siteUrl = (process.env.SITE_URL || 'https://www.asianfxsignals.com').replace(/\/$/, '');
    const { subject, html } = buildComingSoonEmail({ siteUrl, symbol });
    const idempotencyKey = `coming-${admin.userId}/${attempt}`;

    const addressed = members.filter((r) => r.email);
    const service = emailService();
    if (!service) return legacyBulkResponse(await sendBulk(addressed.map((r) => ({ email: String(r.email), name: r.name })), { subject, html, idempotencyKey }));

    const queued = await enqueueEmail(service, {
        kind: 'coming_soon',
        idempotencyKey,
        subject,
        html,
        createdBy: admin.userId,
        recipients: members,
    });
    if (!queued.ok) {
        if (queued.missing) return legacyBulkResponse(await sendBulk(addressed.map((r) => ({ email: String(r.email), name: r.name })), { subject, html, idempotencyKey }));
        if (queued.error === 'No valid email addresses') {
            return Response.json({ sent: 0, failed: 0, pending: 0, message: 'No active members with a valid email.' }, { status: 400 });
        }
        return Response.json({ message: queued.error }, { status: 500 });
    }

    const summary = await drainEmailQueue(service, { jobId: queued.jobId, budgetMs: 45_000 });
    return emailJobResponse(summary, queued.jobId);
}
