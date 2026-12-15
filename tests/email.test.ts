import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import { normalizeRecipients } from '../src/lib/emailAddress.ts';
import { mapAuthEmailError } from '../src/lib/authEmailError.ts';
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
