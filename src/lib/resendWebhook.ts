import { createHmac, timingSafeEqual } from 'crypto';

const STATUS_ORDER = ['queued', 'sending', 'unknown', 'accepted', 'sent', 'delivered'] as const;

/** Map a Resend webhook type onto a recipient status. Unrelated events (opens, clicks) return null. */
export const mapResendEventType = (type: string): string | null => {
    switch (type) {
        case 'email.sent': return 'sent';
        case 'email.delivered': return 'delivered';
        case 'email.bounced': return 'bounced';
        case 'email.complained': return 'complained';
        case 'email.failed': return 'failed';
        default: return null;
    }
};

/**
 * Move a recipient forward. Delivery never falls back to "sent" or "accepted".
 * A bounce or complaint replaces the current status. A hard failure does not erase a delivery.
 */
export const mergeEmailStatus = (current: string, incoming: string): string => {
    if (incoming === 'bounced' || incoming === 'complained') return incoming;
    if (current === 'bounced' || current === 'complained') return current;
    if (incoming === 'failed') return current === 'delivered' ? current : 'failed';
    if (current === 'failed') return current;
    const currentRank = STATUS_ORDER.indexOf(current as (typeof STATUS_ORDER)[number]);
    const incomingRank = STATUS_ORDER.indexOf(incoming as (typeof STATUS_ORDER)[number]);
    if (incomingRank < 0) return current;
    if (currentRank < 0) return incoming;
    return incomingRank >= currentRank ? incoming : current;
};

const decodeSecret = (secret: string) =>
    Buffer.from(secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret, 'base64');

/** Svix signature used by Resend webhooks. Rejects missing headers, stale timestamps, and bad signatures. */
export const verifyResendWebhook = (payload: string, headers: Headers, secret: string): boolean => {
    const id = headers.get('svix-id');
    const timestamp = headers.get('svix-timestamp');
    const signature = headers.get('svix-signature');
    if (!id || !timestamp || !signature || !secret) return false;
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 5 * 60) return false;

    const expected = createHmac('sha256', decodeSecret(secret)).update(`${id}.${timestamp}.${payload}`).digest('base64');
    return signature.split(' ').some((part) => {
        const value = part.startsWith('v1,') ? part.slice(3) : '';
        if (!value) return false;
        const got = Buffer.from(value);
        const want = Buffer.from(expected);
        return got.length === want.length && timingSafeEqual(got, want);
    });
};
