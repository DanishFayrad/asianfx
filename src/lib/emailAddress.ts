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

/**
 * Spread recipients across domains (round-robin by email domain) so large providers
 * like gmail.com are not sent in one contiguous burst.
 */
export const interleaveByDomain = <T extends { email: string }>(rows: T[]): T[] => {
    if (rows.length <= 2) return rows;
    const buckets = new Map<string, T[]>();
    for (const row of rows) {
        const at = row.email.lastIndexOf('@');
        const domain = at >= 0 ? row.email.slice(at + 1).toLowerCase() : '';
        const list = buckets.get(domain);
        if (list) list.push(row);
        else buckets.set(domain, [row]);
    }
    if (buckets.size <= 1) return rows;

    const queues = [...buckets.values()];
    const out: T[] = [];
    let index = 0;
    while (out.length < rows.length) {
        let added = false;
        for (const q of queues) {
            if (index < q.length) {
                out.push(q[index]);
                added = true;
            }
        }
        if (!added) break;
        index += 1;
    }
    return out;
};
