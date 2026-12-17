import { createHash, timingSafeEqual } from 'crypto';
import { isAdminResponse, requireAdmin } from '@/lib/adminAuth';
import { drainEmailQueue, emailService } from '@/lib/emailQueue';

// Finishes email jobs that a publish request did not get through (timeout, crash, closed tab).
// Vercel Cron calls GET with Authorization: Bearer CRON_SECRET.
// An admin can also POST. Inline sends from the publish routes still run; this picks up the rest.

export const maxDuration = 60;

const sameSecret = (given: string, expected: string) =>
    timingSafeEqual(createHash('sha256').update(given).digest(), createHash('sha256').update(expected).digest());

async function run(request: Request) {
    const service = emailService();
    if (!service) return Response.json({ message: 'Server is not configured.' }, { status: 503 });

    const secret = process.env.CRON_SECRET?.trim();
    const header = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || '';
    const cronOk = !!secret && !!header && sameSecret(header, secret);
    if (!cronOk) {
        const admin = await requireAdmin(request);
        if (isAdminResponse(admin)) return admin;
    }

    const summary = await drainEmailQueue(service, { budgetMs: 50_000 });
    if (summary.missing) return Response.json({ message: 'Run supabase/migrate_email_jobs.sql first.' }, { status: 503 });
    return Response.json({
        sent: summary.sent,
        failed: summary.failed,
        unknown: summary.unknown,
        pending: summary.pending,
        paused: summary.paused || undefined,
        message: summary.paused ? summary.error : undefined,
    });
}

export async function GET(request: Request) {
    return run(request);
}

export async function POST(request: Request) {
    return run(request);
}
