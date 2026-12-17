import { isAllBulkEmailsPaused, sendBulk, signalMailConfig } from '@/lib/mailer';
import { isAdminResponse, requireAdmin } from '@/lib/adminAuth';
import { drainEmailQueue, emailJobResponse, emailService, enqueueEmail, legacyBulkResponse } from '@/lib/emailQueue';
import { buildFreeCreditEmail } from '@/lib/emailTemplates';

// Admin "Give $5 free": grant_free_credit pays each member once. After migrate_email_jobs.sql
// the database also saves the email job in that same transaction, so a retry sends the mail
// without paying anyone again.

export const maxDuration = 60;

export async function POST(request: Request) {
    const mail = signalMailConfig();
    if (!mail.ok) return Response.json({ message: mail.error }, { status: 503 });
    const admin = await requireAdmin(request, { superOnly: true });
    if (isAdminResponse(admin)) return admin;

    const service = emailService();
    if (!service) return Response.json({ message: 'Server is not configured.' }, { status: 503 });

    const { data, error } = await service.rpc('grant_free_credit');
    if (error) return Response.json({ message: `Nothing was given: ${error.message}` }, { status: 500 });

    const amount = Number(data?.amount) || 5;
    const members: { email: string | null; name: string | null }[] = Array.isArray(data?.members) ? data.members : [];
    const jobId = Number(data?.job_id) || 0;
    const siteUrl = (process.env.SITE_URL || 'https://www.asianfxsignals.com').replace(/\/$/, '');
    const { subject, html } = buildFreeCreditEmail(siteUrl, amount);

    if (jobId) {
        await service.from('email_jobs').update({ subject, html, updated_at: new Date().toISOString() }).eq('id', jobId).eq('html', '');
        const summary = await drainEmailQueue(service, { jobId, budgetMs: 45_000 });
        const response = emailJobResponse(summary, jobId);
        const body = await response.json();
        return Response.json({ credited: members.length, ...body }, { status: response.status });
    }

    if (members.length) {
        const queued = await enqueueEmail(service, {
            kind: 'free_credit',
            idempotencyKey: `free-credit/${crypto.randomUUID()}`,
            subject,
            html,
            templateData: { amount },
            createdBy: admin.userId,
            recipients: members,
        });
        if (!queued.ok) {
            if (queued.missing) {
                if (isAllBulkEmailsPaused()) {
                    return Response.json({ credited: members.length, sent: 0, failed: 0, unknown: 0, pending: 0, paused: true, message: 'Email sending is paused (EMAIL_SENDING_PAUSED=true).' }, { status: 503 });
                }
                const valid = members.filter((m) => m.email);
                const result = valid.length
                    ? await sendBulk(valid.map((m) => ({ email: String(m.email).trim(), name: m.name })), { subject, html })
                    : { sent: 0, failed: 0, unknown: 0, ids: [] };
                const response = legacyBulkResponse(result);
                const body = await response.json();
                return Response.json({ credited: members.length, ...body }, { status: response.status });
            }
            return Response.json({ message: queued.error }, { status: 500 });
        }
        const summary = await drainEmailQueue(service, { jobId: queued.jobId, budgetMs: 45_000 });
        const response = emailJobResponse(summary, queued.jobId);
        const body = await response.json();
        return Response.json({ credited: members.length, ...body }, { status: response.status });
    }

    // Nobody new to pay. Finish a job that was saved but not fully sent (a previous click crashed).
    const summary = await drainEmailQueue(service, { kind: 'free_credit', budgetMs: 45_000 });
    if (summary.missing) return Response.json({ credited: 0, sent: 0, failed: 0, unknown: 0, pending: 0 });
    return Response.json({ credited: 0, sent: summary.sent, failed: summary.failed, unknown: summary.unknown, pending: summary.pending });
}
