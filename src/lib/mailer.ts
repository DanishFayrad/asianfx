import nodemailer, { type Transporter } from 'nodemailer';
import { interleaveByDomain } from '@/lib/emailAddress';
import {
    EXPECTED_SIGNAL_FROM_EMAIL,
    getBatchConcurrency,
    getBatchDelayMs,
    getBatchSize,
    getRequestsPerSecond,
    isAllBulkEmailsPaused,
    isSignalEmailsPaused,
    isValidSignalFromEmail,
} from '@/lib/emailPolicy';

export {
    EXPECTED_SIGNAL_FROM_EMAIL,
    getBatchConcurrency,
    getBatchDelayMs,
    getBatchSize,
    getRequestsPerSecond,
    isAllBulkEmailsPaused,
    isSignalEmailsPaused,
    isValidSignalFromEmail,
};

// Sends email through Resend (smtp.resend.com). Bulk sends (signal / coming-soon emails) use
// Resend's batch API with the same key, paced safely so bursts don't trigger Gmail delays.
// Server-only env vars (set in Vercel / .env, NEVER prefixed with NEXT_PUBLIC_):
//   SMTP_HOST                 smtp.resend.com (any other SMTP server also works, sent one by one)
//   SMTP_PORT                 465 for Resend, defaults to 587
//   SMTP_USER                 "resend"
//   SMTP_PASS                 the Resend API key
//   MAIL_FROM_EMAIL           default sender on the verified domain (e.g. signals@send.asianfxsignals.com)
//   MAIL_FROM_NAME            optional, defaults to "AsianFX"
//   MAIL_REPLY_TO             optional, where member replies go — defaults to info@asianfxsignals.com
//   SIGNAL_FROM_EMAIL         optional dedicated override for signal/batch emails (must be signals@send.asianfxsignals.com)
//   SIGNAL_EMAILS_PAUSED      "true" to pause signal & coming-soon sending (jobs stay queued in DB)
//   EMAIL_SENDING_PAUSED      "true" to pause all bulk/queue sending
//   MAIL_BATCH_SIZE           optional, recipients per Resend batch call (1–100, default 25)
//   MAIL_BATCH_DELAY_MS       optional, pause between batch calls in ms (0–30000, default 1500)
//   MAIL_BATCH_CONCURRENCY    optional, Resend batch calls in flight at once (1–10, default 1)
//   MAIL_REQUESTS_PER_SECOND  optional, Resend API request rate cap (1–10, default 2)

export const MAIL_NOT_CONFIGURED = 'Email is not configured (SMTP_HOST / SMTP_USER / SMTP_PASS / MAIL_FROM_EMAIL missing).';
export const SIGNAL_SENDER_INVALID = `Signal emails must send from ${EXPECTED_SIGNAL_FROM_EMAIL} (never info@ or otp@). Check SIGNAL_FROM_EMAIL / MAIL_FROM_EMAIL.`;

export interface MailOptions {
    to: { email: string; name?: string | null };
    subject: string;
    html: string;
    replyTo?: string;
}

export interface ResolvedMailConfig {
    host: string;
    user: string;
    pass: string;
    port: number;
    from: { email: string; name: string };
    replyTo?: string;
}

/** Returns the settings when email is configured, otherwise null. */
export const mailConfig = (): ResolvedMailConfig | null => {
    const host = process.env.SMTP_HOST?.trim();
    const user = process.env.SMTP_USER?.trim();
    const pass = process.env.SMTP_PASS?.trim();
    const email = process.env.MAIL_FROM_EMAIL?.trim();
    if (!host || !user || !pass || !email) return null;
    return { host, user, pass, port: Number(process.env.SMTP_PORT) || 587, from: { email, name: process.env.MAIL_FROM_NAME || 'AsianFX' } };
};

/**
 * Mail configuration for signal & bulk alerts.
 * Strictly requires the sender address to be signals@send.asianfxsignals.com.
 */
export const signalMailConfig = (): { ok: true; config: ResolvedMailConfig } | { ok: false; error: string } => {
    const host = process.env.SMTP_HOST?.trim();
    const user = process.env.SMTP_USER?.trim();
    const pass = process.env.SMTP_PASS?.trim();
    const email = (process.env.SIGNAL_FROM_EMAIL || process.env.MAIL_FROM_EMAIL || '').trim();
    if (!host || !user || !pass || !email) return { ok: false, error: MAIL_NOT_CONFIGURED };
    if (!isValidSignalFromEmail(email)) return { ok: false, error: SIGNAL_SENDER_INVALID };
    const name = (process.env.SIGNAL_FROM_NAME || process.env.MAIL_FROM_NAME || 'AsianFX').trim() || 'AsianFX';
    const replyTo = (process.env.SIGNAL_REPLY_TO || process.env.MAIL_REPLY_TO || 'info@asianfxsignals.com').trim();
    return {
        ok: true,
        config: { host, user, pass, port: Number(process.env.SMTP_PORT) || 587, from: { email, name }, replyTo },
    };
};

// One pooled connection set per server instance, reused across sends.
let transporter: Transporter | null = null;
const getTransporter = (c: NonNullable<ReturnType<typeof mailConfig>>) => {
    transporter ??= nodemailer.createTransport({
        host: c.host,
        port: c.port,
        secure: c.port === 465,
        auth: { user: c.user, pass: c.pass },
        pool: true,
        maxConnections: 5,
    });
    return transporter;
};

/** Plain-text copy of an HTML email. Gmail/Outlook trust mails that carry both versions more. */
const htmlToText = (html: string) =>
    html
        .replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '$2: $1\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/[ \t]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

/** Send one email. Never throws — returns the error text when it fails. */
export const sendMail = async (opts: MailOptions): Promise<{ ok: boolean; error?: string }> => {
    const config = mailConfig();
    if (!config) return { ok: false, error: MAIL_NOT_CONFIGURED };
    try {
        await getTransporter(config).sendMail({
            from: { address: config.from.email, name: config.from.name },
            to: opts.to.name ? { address: opts.to.email.trim(), name: opts.to.name } : opts.to.email.trim(),
            replyTo: opts.replyTo || process.env.MAIL_REPLY_TO || 'info@asianfxsignals.com',
            subject: opts.subject,
            html: opts.html,
            text: htmlToText(opts.html),
        });
        return { ok: true };
    } catch (e) {
        const error = (e as Error).message || 'Send failed';
        console.error('Email send failed', error);
        return { ok: false, error };
    }
};

export interface BulkRecipient {
    email: string;
    name?: string | null;
}

export interface BulkResult {
    /** Resend accepted these (it returned an email id). Acceptance is not inbox delivery. */
    sent: number;
    /** Resend refused these for good (bad address, quota, …) — retrying would not help. */
    failed: number;
    /** No clear answer after every retry (timeouts / network) — Resend may or may not have them. */
    unknown: number;
    /** Resend email ids of the accepted emails. */
    ids: string[];
    /** The last error text, when something went wrong. */
    error?: string;
}

const MAX_TRIES = 5;
const REQUEST_TIMEOUT_MS = 15_000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Exponential backoff with jitter; Resend's Retry-After wins when it sends one. */
const backoffMs = (attempt: number, retryAfterSec?: number) => {
    if (retryAfterSec && retryAfterSec > 0) return retryAfterSec * 1000 + Math.random() * 250;
    const ceiling = Math.min(500 * 2 ** (attempt - 1), 8000);
    return ceiling / 2 + Math.random() * (ceiling / 2);
};

/** Spaces out request starts so all parallel workers together stay under the per-second limit. */
const createRateGate = () => {
    let nextSlot = 0;
    return async () => {
        const perSecond = getRequestsPerSecond();
        const now = Date.now();
        const slot = Math.max(now, nextSlot);
        nextSlot = slot + 1000 / perSecond;
        if (slot > now) await wait(slot - now);
    };
};

// Shared by every batch call in this server instance (signal jobs and the legacy bulk path).
const batchGate = createRateGate();

const fromHeader = (c: ResolvedMailConfig) =>
    `"${c.from.name.replace(/["\\]/g, '')}" <${c.from.email}>`;

/** One Resend batch payload. The same recipients and key must be sent again on a retry. */
export const buildResendMessages = (
    config: ResolvedMailConfig,
    recipients: BulkRecipient[],
    mail: { subject: string; html: string; replyTo?: string },
) => {
    const replyTo = mail.replyTo || config.replyTo || process.env.MAIL_REPLY_TO || 'info@asianfxsignals.com';
    const text = htmlToText(mail.html);
    return recipients.map((r) => ({
        from: fromHeader(config),
        to: [r.email.trim()],
        reply_to: replyTo,
        subject: mail.subject,
        html: mail.html,
        text,
    }));
};

export type BatchOutcome =
    | { kind: 'accepted'; ids: (string | null)[] } // ids line up with the payload; null = no id returned
    | { kind: 'rejected'; error: string }          // permanent — the same payload will always fail
    | { kind: 'duplicate'; error: string }         // this key was already used for a different payload
    | { kind: 'unknown'; error: string };          // gave up retrying without a clear answer

/**
 * One Resend batch call. Every retry sends the same Idempotency-Key and the same payload,
 * so Resend sends each email at most once even if an earlier try actually went through.
 * `idempotencyKey` must stay the same when the payload stays the same (max 256 characters).
 */
export const postResendBatch = async (
    apiKey: string,
    payload: object[],
    idempotencyKey: string,
): Promise<BatchOutcome> => {
    let error = 'Send failed';
    for (let attempt = 1; attempt <= MAX_TRIES; attempt += 1) {
        let retryAfter: number | undefined;
        await batchGate();
        try {
            const res = await fetch('https://api.resend.com/emails/batch', {
                method: 'POST',
                headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });
            const body = await res.json().catch(() => null);
            if (res.ok) {
                const data: unknown[] | null = Array.isArray(body?.data) ? body.data : null;
                if (!data) return { kind: 'unknown', error: 'Resend answered without email ids' };
                return {
                    kind: 'accepted',
                    ids: payload.map((_, i) => {
                        const id = (data[i] as { id?: unknown } | undefined)?.id;
                        return typeof id === 'string' && id ? id : null;
                    }),
                };
            }
            error = body?.message || `Resend error ${res.status}`;
            const name = String(body?.name || '');
            if (res.status === 409 && name === 'invalid_idempotent_request') return { kind: 'duplicate', error };
            // Worth another try: rate limit (not a used-up quota), "same key still in progress", server errors.
            const retryable = (res.status === 429 && !name.includes('quota')) || res.status === 409 || res.status >= 500;
            if (!retryable) return { kind: 'rejected', error };
            retryAfter = Number(res.headers.get('retry-after')) || undefined;
        } catch (e) {
            // Timeout / network drop: Resend may have taken it — the same key makes the retry safe.
            error = (e as Error).message || error;
        }
        if (attempt < MAX_TRIES) await wait(backoffMs(attempt, retryAfter));
    }
    return { kind: 'unknown', error };
};

/**
 * Send the same email to many members. Never throws.
 * Resend → batch API, paced by MAIL_BATCH_SIZE (default 25) and MAIL_BATCH_DELAY_MS (default 1500ms),
 *   each with an idempotency key `<idempotencyKey>/b<n>` so retries never double-send. A batch Resend
 *   refuses outright (usually one bad address) is split in half until the bad address is
 *   isolated, so everyone else still gets the email.
 * Other SMTP servers → one by one, 3 at a time, each retried a few times.
 *
 * `idempotencyKey` names this send attempt (e.g. `signal-42`). Calling again with the
 * same key and the same recipients within 24h sends nothing new. Leave it out for a fresh attempt.
 */
export const sendBulk = async (
    recipients: BulkRecipient[],
    mail: { subject: string; html: string; replyTo?: string; idempotencyKey?: string; strictSignalSender?: boolean; fast?: boolean },
): Promise<BulkResult> => {
    const result: BulkResult = { sent: 0, failed: 0, unknown: 0, ids: [] };
    if (isSignalEmailsPaused()) {
        return { ...result, failed: recipients.length, error: 'Signal/bulk emails are currently paused via environment configuration.' };
    }

    let config: ResolvedMailConfig;
    if (mail.strictSignalSender !== false) {
        const checked = signalMailConfig();
        if (!checked.ok) return { ...result, failed: recipients.length, error: checked.error };
        config = checked.config;
    } else {
        const general = mailConfig();
        if (!general) return { ...result, failed: recipients.length, error: MAIL_NOT_CONFIGURED };
        config = general;
    }

    const replyTo = mail.replyTo || config.replyTo || process.env.MAIL_REPLY_TO || 'info@asianfxsignals.com';
    const orderedRecipients = interleaveByDomain(recipients);

    if (config.host.toLowerCase() === 'smtp.resend.com') {
        const keyBase = (mail.idempotencyKey || `bulk-${crypto.randomUUID()}`).slice(0, 180);

        const sendChunk = async (chunk: BulkRecipient[], key: string): Promise<void> => {
            const outcome = await postResendBatch(config.pass, buildResendMessages(config, chunk, mail), key.slice(0, 256));
            if (outcome.kind === 'accepted') {
                for (const id of outcome.ids) {
                    if (id) {
                        result.sent += 1;
                        result.ids.push(id);
                    } else result.unknown += 1;
                }
                return;
            }
            result.error = outcome.error;
            if (outcome.kind === 'rejected' && chunk.length > 1) {
                // Split and retry each half under its own key, so only the bad address(es) fail.
                const half = Math.ceil(chunk.length / 2);
                await sendChunk(chunk.slice(0, half), `${key}.0`);
                await sendChunk(chunk.slice(half), `${key}.1`);
                return;
            }
            if (outcome.kind === 'rejected') result.failed += chunk.length;
            else result.unknown += chunk.length; // 'unknown' or 'duplicate' (already handled by an earlier request)
        };

        const size = mail.fast ? 100 : getBatchSize();
        const delayMs = mail.fast ? 0 : getBatchDelayMs();
        const concurrency = mail.fast ? 4 : getBatchConcurrency();
        const chunks: BulkRecipient[][] = [];
        for (let i = 0; i < orderedRecipients.length; i += size) chunks.push(orderedRecipients.slice(i, i + size));

        // Paced workers pull batches off the list — bounded parallelism and inter-batch delay.
        let next = 0;
        const worker = async () => {
            while (next < chunks.length) {
                const index = next++;
                if (index > 0 && delayMs > 0) await wait(delayMs);
                await sendChunk(chunks[index], `${keyBase}/b${index}`);
            }
        };
        await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, worker));
        return result;
    }

    const sendOne = async (r: BulkRecipient) => {
        for (let attempt = 1; attempt <= MAX_TRIES; attempt += 1) {
            const res = await sendMail({ to: r, subject: mail.subject, html: mail.html, replyTo });
            if (res.ok) return void (result.sent += 1);
            result.error = res.error;
            if (attempt < MAX_TRIES) await wait(backoffMs(attempt));
        }
        result.failed += 1;
    };
    for (let i = 0; i < orderedRecipients.length; i += 3) {
        await Promise.all(orderedRecipients.slice(i, i + 3).map(sendOne));
    }
    return result;
};
