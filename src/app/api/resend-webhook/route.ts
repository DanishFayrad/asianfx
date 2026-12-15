import { applyResendEvent } from '@/lib/emailQueue';
import { mapResendEventType, verifyResendWebhook } from '@/lib/resendWebhook';

// Resend delivery events. "accepted" is recorded when the batch API returns an id.
// This route moves a recipient to sent, delivered, bounced, complained, or failed.
// The same Svix event id is stored once and ignored after that.

export async function POST(request: Request) {
    const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
    if (!secret) return Response.json({ message: 'RESEND_WEBHOOK_SECRET is not configured.' }, { status: 503 });

    const payload = await request.text();
    if (!verifyResendWebhook(payload, request.headers, secret)) {
        return Response.json({ message: 'Invalid signature' }, { status: 401 });
    }

    let event: { type?: string; data?: { email_id?: string } };
    try {
        event = JSON.parse(payload);
    } catch {
        return Response.json({ message: 'Invalid payload' }, { status: 400 });
    }

    const eventId = request.headers.get('svix-id') || '';
    if (!eventId) return Response.json({ message: 'Missing event id' }, { status: 400 });

    const result = await applyResendEvent({
        eventId,
        eventType: String(event.type || ''),
        resendId: typeof event.data?.email_id === 'string' ? event.data.email_id : null,
        status: mapResendEventType(String(event.type || '')),
    });
    if (!result.ok) return Response.json({ message: result.message }, { status: result.status });
    return Response.json({ ok: true, duplicate: result.duplicate });
}
