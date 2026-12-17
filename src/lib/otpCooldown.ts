export const OTP_RESEND_COOLDOWN_MS = 60_000;

export const cooldownKey = (scope: 'signup' | 'recovery', email?: string | null) =>
    `otp-cooldown:${scope}:${String(email || '').trim().toLowerCase()}`;

export const readCooldownUntil = (key: string): number => {
    if (typeof window === 'undefined') return 0;
    try {
        const raw = window.sessionStorage.getItem(key);
        const parsed = Number(raw);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch {
        return 0;
    }
};

export const writeCooldownUntil = (key: string, untilMs = Date.now() + OTP_RESEND_COOLDOWN_MS): number => {
    if (typeof window !== 'undefined') {
        try {
            window.sessionStorage.setItem(key, String(untilMs));
        } catch {
            /* private browsing / storage blocked */
        }
    }
    return untilMs;
};

export const cooldownSecondsLeft = (untilMs: number, now = Date.now()): number =>
    Math.max(0, Math.ceil((untilMs - now) / 1000));

export const isCooldownErrorMessage = (message: string): boolean =>
    /wait a moment|rate limit|security purposes|too many/i.test(message);
