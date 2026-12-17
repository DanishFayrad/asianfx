import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import { interleaveByDomain, normalizeRecipients } from '../src/lib/emailAddress.ts';
import { mapAuthEmailError } from '../src/lib/authEmailError.ts';
import {
    getBatchConcurrency,
    getBatchDelayMs,
    getBatchSize,
    getRequestsPerSecond,
    isAllBulkEmailsPaused,
    isSignalEmailsPaused,
    isValidSignalFromEmail,
} from '../src/lib/emailPolicy.ts';
import { cooldownKey, cooldownSecondsLeft, isCooldownErrorMessage } from '../src/lib/otpCooldown.ts';
import { mapResendEventType, mergeEmailStatus, verifyResendWebhook } from '../src/lib/resendWebhook.ts';

describe('normalizeRecipients', () => {
    it('lowercases, trims, and keeps one row per address', () => {
        const rows = normalizeRecipients([
            { email: ' A@Example.com ', name: 'Ann' },
            { email: 'a@example.com', name: 'Other' },
            { email: 'bad', name: 'No' },
            { email: null, name: 'No' },
        ]);
        assert.deepEqual(rows, [{ email: 'a@example.com', name: 'Ann' }]);
    });
});

describe('mapAuthEmailError', () => {
    it('keeps the hourly Auth cap distinct from the short cooldown', () => {
        assert.match(mapAuthEmailError({ code: 'over_email_send_rate_limit', message: 'Email rate limit exceeded' }), /Email rate limit exceeded/);
        assert.match(mapAuthEmailError({ message: 'For security purposes, you can only request this after 60 seconds.' }), /wait a moment/);
    });
});

describe('email status', () => {
    it('moves forward and does not treat acceptance as delivery', () => {
        assert.equal(mapResendEventType('email.delivered'), 'delivered');
        assert.equal(mapResendEventType('email.opened'), null);
        assert.equal(mergeEmailStatus('accepted', 'sent'), 'sent');
        assert.equal(mergeEmailStatus('delivered', 'sent'), 'delivered');
        assert.equal(mergeEmailStatus('sent', 'bounced'), 'bounced');
        assert.equal(mergeEmailStatus('delivered', 'failed'), 'delivered');
        assert.equal(mergeEmailStatus('bounced', 'delivered'), 'bounced');
    });
});

describe('verifyResendWebhook', () => {
    const raw = 'test-secret-key';
    const secret = `whsec_${Buffer.from(raw).toString('base64')}`;

    const sign = (payload: string, timestamp: string, id = 'msg_1') => {
        const sig = createHmac('sha256', Buffer.from(raw)).update(`${id}.${timestamp}.${payload}`).digest('base64');
        return new Headers({ 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': `v1,${sig}` });
    };

    it('accepts a fresh matching signature and rejects a bad one', () => {
        const payload = JSON.stringify({ type: 'email.delivered', data: { email_id: 're_1' } });
        const timestamp = String(Math.floor(Date.now() / 1000));
        assert.equal(verifyResendWebhook(payload, sign(payload, timestamp), secret), true);
        assert.equal(verifyResendWebhook(payload, sign('other', timestamp), secret), false);
        assert.equal(verifyResendWebhook(payload, sign(payload, '1'), secret), false);
    });
});

describe('interleaveByDomain', () => {
    it('spreads gmail recipients across other domains instead of clumping them', () => {
        const input = [
            { email: 'a@gmail.com' },
            { email: 'b@gmail.com' },
            { email: 'c@gmail.com' },
            { email: 'd@yahoo.com' },
            { email: 'e@outlook.com' },
        ];
        const output = interleaveByDomain(input).map((r) => r.email);
        assert.deepEqual(output, ['a@gmail.com', 'd@yahoo.com', 'e@outlook.com', 'b@gmail.com', 'c@gmail.com']);
    });
});

describe('emailPolicy', () => {
    it('strictly enforces signals@send.asianfxsignals.com for signal emails', () => {
        assert.equal(isValidSignalFromEmail('signals@send.asianfxsignals.com'), true);
        assert.equal(isValidSignalFromEmail(' SIGNALS@send.asianfxsignals.com '), true);
        assert.equal(isValidSignalFromEmail('info@asianfxsignals.com'), false);
        assert.equal(isValidSignalFromEmail('otp@send.asianfxsignals.com'), false);
        assert.equal(isValidSignalFromEmail('noreply@send.asianfxsignals.com'), false);
        assert.equal(isValidSignalFromEmail(''), false);
    });

    it('uses conservative pacing defaults and clamps overrides', () => {
        const prev = {
            MAIL_BATCH_SIZE: process.env.MAIL_BATCH_SIZE,
            MAIL_BATCH_DELAY_MS: process.env.MAIL_BATCH_DELAY_MS,
            MAIL_BATCH_CONCURRENCY: process.env.MAIL_BATCH_CONCURRENCY,
            MAIL_REQUESTS_PER_SECOND: process.env.MAIL_REQUESTS_PER_SECOND,
            SIGNAL_EMAILS_PAUSED: process.env.SIGNAL_EMAILS_PAUSED,
            EMAIL_SENDING_PAUSED: process.env.EMAIL_SENDING_PAUSED,
        };
        try {
            delete process.env.MAIL_BATCH_SIZE;
            delete process.env.MAIL_BATCH_DELAY_MS;
            delete process.env.MAIL_BATCH_CONCURRENCY;
            delete process.env.MAIL_REQUESTS_PER_SECOND;
            delete process.env.SIGNAL_EMAILS_PAUSED;
            delete process.env.EMAIL_SENDING_PAUSED;

            assert.equal(getBatchSize(), 25);
            assert.equal(getBatchDelayMs(), 1500);
            assert.equal(getBatchConcurrency(), 1);
            assert.equal(getRequestsPerSecond(), 2);
            assert.equal(isSignalEmailsPaused(), false);
            assert.equal(isAllBulkEmailsPaused(), false);

            process.env.MAIL_BATCH_SIZE = '500';
            process.env.MAIL_BATCH_DELAY_MS = '0';
            process.env.SIGNAL_EMAILS_PAUSED = 'true';
            assert.equal(getBatchSize(), 100);
            assert.equal(getBatchDelayMs(), 0);
            assert.equal(isSignalEmailsPaused(), true);
            assert.equal(isAllBulkEmailsPaused(), false);

            delete process.env.SIGNAL_EMAILS_PAUSED;
            process.env.EMAIL_SENDING_PAUSED = '1';
            assert.equal(isSignalEmailsPaused(), true);
            assert.equal(isAllBulkEmailsPaused(), true);
        } finally {
            for (const [k, v] of Object.entries(prev)) {
                if (v === undefined) delete process.env[k];
                else process.env[k] = v;
            }
        }
    });
});

describe('otpCooldown', () => {
    it('computes normalized keys, remaining seconds, and rate-limit matches', () => {
        assert.equal(cooldownKey('signup', ' Test@Gmail.com '), 'otp-cooldown:signup:test@gmail.com');
        assert.equal(cooldownSecondsLeft(10_500, 10_000), 1);
        assert.equal(cooldownSecondsLeft(9_000, 10_000), 0);
        assert.equal(isCooldownErrorMessage('Please wait a moment before requesting another code.'), true);
        assert.equal(isCooldownErrorMessage('Email rate limit exceeded.'), true);
        assert.equal(isCooldownErrorMessage('Invalid OTP'), false);
    });
});
