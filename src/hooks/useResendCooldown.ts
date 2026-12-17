'use client';

import { useCallback, useEffect, useState } from 'react';
import {
    cooldownKey,
    cooldownSecondsLeft,
    OTP_RESEND_COOLDOWN_MS,
    readCooldownUntil,
    writeCooldownUntil,
} from '@/lib/otpCooldown';

/**
 * Shared resend cooldown hook for OTP and password-reset forms.
 * Persists the cooldown timestamp in sessionStorage per email/scope so reloads don't bypass it.
 */
export function useResendCooldown(
    scope: 'signup' | 'recovery',
    email: string | null | undefined,
    startImmediately = false,
) {
    const key = cooldownKey(scope, email);
    const [untilMs, setUntilMs] = useState<number>(() => {
        if (!email) return 0;
        const stored = readCooldownUntil(key);
        if (stored > Date.now()) return stored;
        return startImmediately ? writeCooldownUntil(key, Date.now() + OTP_RESEND_COOLDOWN_MS) : 0;
    });
    const [now, setNow] = useState(() => Date.now());

    const activeUntil = email ? Math.max(untilMs, readCooldownUntil(key)) : 0;
    const secondsLeft = cooldownSecondsLeft(activeUntil, now);

    useEffect(() => {
        if (secondsLeft <= 0) return;
        const id = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(id);
    }, [secondsLeft]);

    const triggerCooldown = useCallback((durationMs = OTP_RESEND_COOLDOWN_MS) => {
        const next = writeCooldownUntil(key, Date.now() + durationMs);
        setUntilMs(next);
        setNow(Date.now());
        return next;
    }, [key]);

    return { secondsLeft, coolingDown: secondsLeft > 0, triggerCooldown };
}
