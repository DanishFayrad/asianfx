const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface CleanRecipient {
    email: string;
    name: string | null;
}

/** Lowercase, trim, drop blanks and invalid addresses, and keep one row per address. */
export const normalizeRecipients = (
    rows: { email?: string | null; name?: string | null }[],
): CleanRecipient[] => {
    const map = new Map<string, CleanRecipient>();
    for (const row of rows) {
        const email = String(row.email || '').trim().toLowerCase();
        if (!EMAIL_RE.test(email)) continue;
        if (!map.has(email)) map.set(email, { email, name: row.name?.trim() || null });
    }
    return [...map.values()];
};
