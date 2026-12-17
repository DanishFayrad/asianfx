export const EXPECTED_SIGNAL_FROM_EMAIL = 'signals@send.asianfxsignals.com';
export const DEFAULT_BATCH_SIZE = 25;
export const DEFAULT_BATCH_DELAY_MS = 1500;

export const isFlagOn = (value?: string) => /^(1|true|yes|on)$/i.test(String(value || '').trim());

export const isAllBulkEmailsPaused = () => isFlagOn(process.env.EMAIL_SENDING_PAUSED);
export const isSignalEmailsPaused = () => isAllBulkEmailsPaused() || isFlagOn(process.env.SIGNAL_EMAILS_PAUSED);

/** Validate that signal/batch sender is strictly signals@send.asianfxsignals.com. */
export const isValidSignalFromEmail = (email?: string | null): boolean =>
    String(email || '').trim().toLowerCase() === EXPECTED_SIGNAL_FROM_EMAIL;

const clampInt = (raw: string | undefined, fallback: number, min: number, max: number) => {
    if (raw === undefined || raw.trim() === '') return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(Math.max(Math.floor(parsed), min), max);
};

export const getBatchSize = () => clampInt(process.env.MAIL_BATCH_SIZE, DEFAULT_BATCH_SIZE, 1, 100);
export const getBatchDelayMs = () => clampInt(process.env.MAIL_BATCH_DELAY_MS, DEFAULT_BATCH_DELAY_MS, 0, 30_000);
export const getBatchConcurrency = () => clampInt(process.env.MAIL_BATCH_CONCURRENCY, 1, 1, 10);
export const getRequestsPerSecond = () => clampInt(process.env.MAIL_REQUESTS_PER_SECOND, 2, 1, 10);
